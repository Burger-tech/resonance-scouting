"""Tests for the backup tool, against a small in-memory CouchDB. Run: python3 -m unittest discover -s selfhost/backup"""
import contextlib
import gzip
import io
import json
import os
import tempfile
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import resonance_backup as rb


class FakeCouch(BaseHTTPRequestHandler):
    dbs: dict = {}

    def log_message(self, *args):
        pass

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_any(self):
        url = urllib.parse.urlsplit(self.path)
        query = dict(urllib.parse.parse_qsl(url.query))
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or "null")
        parts = [urllib.parse.unquote(p) for p in url.path.strip("/").split("/")]
        if parts == ["_all_dbs"]:
            return self.reply(200, sorted(self.dbs))
        db = self.dbs.get(parts[0])
        if len(parts) == 1:
            if self.command == "PUT":
                self.dbs[parts[0]] = {"security": {}, "docs": {}, "deleted": {}}
                return self.reply(201, {"ok": True})
            return self.reply(200 if db else 404, {})
        if parts[1] == "_security":
            if self.command == "PUT":
                db["security"] = body
            return self.reply(200, db["security"])
        docs = db["docs"]
        if parts[1] == "_all_docs" and self.command == "POST":
            rows = []
            for key in body["keys"]:
                if key in docs:
                    rows.append({"key": key, "value": {"rev": docs[key]["_rev"]}})
                elif key in db["deleted"]:
                    rows.append({"key": key, "value": {"rev": db["deleted"][key], "deleted": True}, "doc": None})
                else:
                    rows.append({"key": key, "error": "not_found"})
            return self.reply(200, {"rows": rows})
        if parts[1] == "_all_docs":
            start = json.loads(query.get("startkey", '""'))
            keys = [k for k in sorted(docs) if k >= start][: int(query["limit"])]
            return self.reply(200, {"rows": [{"key": k, "doc": docs[k]} for k in keys]})
        if parts[1] == "_bulk_docs":
            out = []
            for doc in body["docs"]:
                now = docs.get(doc["_id"], {}).get("_rev")
                if doc.get("_rev") != now:
                    out.append({"id": doc["_id"], "error": "conflict", "reason": "Document update conflict."})
                    continue
                docs[doc["_id"]] = {**doc, "_rev": f"{int((now or '0').split('-')[0]) + 1}-x"}
                out.append({"id": doc["_id"], "ok": True})
            return self.reply(201, out)
        self.reply(404, {})

    do_GET = do_PUT = do_POST = handle_any


class BackupTest(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), FakeCouch)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.couch = rb.Couch(f"http://127.0.0.1:{self.server.server_port}")
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)
        self.lock = {"members": {"roles": ["team-1"]}}
        FakeCouch.dbs = {
            "scouting": {"security": {}, "docs": {f"m-{i:03}": {"_id": f"m-{i:03}", "_rev": "3-a", "type": "match", "n": i} for i in range(130)}, "deleted": {}},
            "team-1": {"security": self.lock, "docs": {"é": {"_id": "é", "_rev": "1-a", "notes": " line"}}, "deleted": {}},
            "_replicator": {"security": {}, "docs": {"x": {"_id": "x", "_rev": "1-a"}}, "deleted": {}},
        }
        self.clock = 1_800_000_000
        for name in ("time", "gmtime"):
            real = getattr(rb.time, name)
            patch = mock.patch.object(rb.time, name, (lambda: self.clock) if name == "time" else (lambda s=None, real=real: real(self.clock if s is None else s)))
            patch.start()
            self.addCleanup(patch.stop)
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)

    @property
    def docs(self):
        return FakeCouch.dbs["scouting"]["docs"]

    def save(self):
        self.clock += 1
        return rb.backup(self.couch, self.dir)

    def test_everything_comes_back(self):
        path = self.save()
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(rb.summary(path)["docs"], 131)
        before = {db: {k: {**d, "_rev": 0} for k, d in FakeCouch.dbs[db]["docs"].items()} for db in ("scouting", "team-1")}
        FakeCouch.dbs = {}
        self.assertEqual(rb.restore(self.couch, path), {"restored": 131, "kept": 0, "failed": 0})
        self.assertEqual({db: {k: {**d, "_rev": 0} for k, d in FakeCouch.dbs[db]["docs"].items()} for db in FakeCouch.dbs}, before)
        self.assertEqual(FakeCouch.dbs["team-1"]["security"], self.lock)

    def test_restore_keeps_what_changed_unless_told(self):
        path = self.save()
        self.docs["m-001"] = {"_id": "m-001", "_rev": "4-b", "n": "changed"}
        self.docs["new"] = {"_id": "new", "_rev": "1-b"}
        del self.docs["m-002"]
        FakeCouch.dbs["scouting"]["deleted"]["m-002"] = "4-d"
        self.assertEqual(rb.restore(self.couch, path, only="scouting"), {"restored": 1, "kept": 129, "failed": 0})
        self.assertEqual((self.docs["m-001"]["n"], self.docs["m-002"]["n"]), ("changed", 2))
        rb.restore(self.couch, path, only="scouting", overwrite=True)
        self.assertEqual(self.docs["m-001"]["n"], 1)
        self.assertIn("new", self.docs)

    def test_restore_beside_the_original(self):
        path = self.save()
        rb.restore(self.couch, path, only="team-1", into="look")
        self.assertEqual(list(FakeCouch.dbs["look"]["docs"]), ["é"])
        self.assertEqual(FakeCouch.dbs["look"]["security"], self.lock)
        with self.assertRaisesRegex(rb.BackupError, "no database 'nope'"):
            rb.restore(self.couch, path, only="nope")

    def test_nothing_new_makes_no_file(self):
        self.assertTrue(self.save())
        self.docs["tablet-1"] = {"_id": "tablet-1", "_rev": "9-a", "type": "tablet"}
        self.assertIsNone(self.save())
        self.docs["m-001"]["_rev"] = "4-b"
        self.assertTrue(self.save())
        self.assertEqual(len(list(self.dir.iterdir())), 2)  # no partial files either

    def test_an_empty_database_isnt_backed_up_or_restored_by_default(self):
        full = self.save()
        FakeCouch.dbs = {"scouting": {"security": {}, "docs": {"_design/x": {"_id": "_design/x", "_rev": "1-a"}}, "deleted": {}}}
        self.assertIsNone(self.save())
        self.docs["m-1"] = {"_id": "m-1", "_rev": "1-a"}
        self.assertTrue(self.save())
        with self.assertRaisesRegex(rb.BackupError, full.name):
            rb.pick(self.dir, None)
        self.assertEqual(rb.pick(self.dir, full.name), full)

    def test_a_damaged_backup_restores_nothing(self):
        path = self.save()
        lines = gzip.decompress(path.read_bytes()).splitlines(keepends=True)
        flipped = bytearray(path.read_bytes())
        flipped[len(flipped) // 2] ^= 0xFF
        cases = [bytes(flipped), path.read_bytes()[:-400], gzip.compress(b"".join(lines[:-1])), gzip.compress(b"".join(lines[:5] + lines[6:])), gzip.compress(b'{"a":1}\n'), b"hello", b""]
        FakeCouch.dbs = {}
        for data in cases:
            path.write_bytes(data)
            with self.assertRaises(rb.BackupError):
                rb.restore(self.couch, path)
        self.assertEqual(FakeCouch.dbs, {})

    def test_a_failed_backup_leaves_the_others(self):
        path = self.save()
        with mock.patch.object(rb.Couch, "docs", side_effect=rb.BackupError("gone")), self.assertRaises(rb.BackupError):
            self.save()
        self.assertEqual(list(self.dir.iterdir()), [path])

    def test_old_backups_go(self):
        names = [f"resonance-202612{d:02}-{h:02}0000Z.jsonl.gz" for d in range(20, 0, -1) for h in range(23, -1, -1)]
        gone = rb.expired(names)
        kept = [n for n in names if n not in gone]
        self.assertEqual(kept[:12], names[:12])
        self.assertEqual([n[16:18] for n in kept[12:]], [f"{d:02}" for d in range(19, 6, -1)])
        self.assertTrue(all("-230000Z" in n for n in kept[12:]))
        (self.dir / "notes.txt").write_text("mine")
        self.assertEqual(rb.backups(self.dir), [])

    def test_undoing_changes_never_deletes_the_backup_being_restored(self):
        made = []
        for i in range(rb.KEEP_NEWEST):
            self.docs["m-001"] = {"_id": "m-001", "_rev": f"{4 + i}-b", "n": i}
            made.append(self.save())
        self.docs["m-001"] = {"_id": "m-001", "_rev": "99-b", "n": "wrong"}
        self.clock += 1
        with mock.patch.dict(os.environ, {"COUCH_URL": self.couch.base, "BACKUP_DIR": str(self.dir)}):
            self.assertEqual(rb.main(["restore", made[0].name, "--overwrite"]), 0)
        self.assertEqual(self.docs["m-001"]["n"], 0)
        self.assertEqual(len(rb.backups(self.dir)), rb.KEEP_NEWEST + 1)  # the wrong state was saved too
        self.docs["m-001"] = {"_id": "m-001", "_rev": "100-b"}
        self.save()
        self.assertEqual(len(rb.backups(self.dir)), rb.KEEP_NEWEST)

    def test_odd_documents_dont_stop_backups(self):
        odd = {"list": ["tablet"], "object": {"a": 1}, "none": None, "text": "\ud800"}
        for name, kind in odd.items():
            self.docs[name] = {"_id": name, "_rev": "1-a", "type": kind}
        path = self.save()
        FakeCouch.dbs = {}
        rb.restore(self.couch, path)
        self.assertEqual({name: self.docs[name]["type"] for name in odd}, odd)

    def test_the_loop_outlives_any_error(self):
        class Stop(BaseException):
            pass

        with mock.patch.object(rb, "backup", side_effect=[RuntimeError("odd"), None]) as tries, \
                mock.patch.object(rb.time, "sleep", side_effect=[None, Stop]) as sleep, self.assertRaises(Stop):
            rb.loop(self.couch, self.dir, 3600)
        self.assertEqual(tries.call_count, 2)
        self.assertEqual([c.args[0] for c in sleep.call_args_list], [rb.RETRY_S, 3600])

    def test_a_damaged_old_backup_doesnt_block_the_newest(self):
        old = self.save()
        self.docs["m-001"]["_rev"] = "4-b"
        new = self.save()
        good = old.read_bytes()
        old.write_bytes(good[:-400])
        self.assertEqual(rb.pick(self.dir, None), new)
        old.write_bytes(good)
        new.write_bytes(good[:-400])
        with self.assertRaisesRegex(rb.BackupError, "newest backup is damaged"):
            rb.pick(self.dir, None)

    def test_the_command_line(self):
        env = {"COUCH_URL": self.couch.base, "BACKUP_DIR": str(self.dir)}
        with mock.patch.dict(os.environ, env):
            self.assertEqual(rb.main(["backup"]), 0)
            FakeCouch.dbs = {}
            self.assertEqual(rb.main(["restore"]), 0)
            self.assertEqual(len(self.docs), 130)
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(rb.main(["restore", "missing"]), 1)
                self.assertEqual(rb.main(["--url", "http://127.0.0.1:1", "backup"]), 1)


if __name__ == "__main__":
    unittest.main()
