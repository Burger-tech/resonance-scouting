"""Tests for resonance_usb.py: python3 -m unittest discover selfhost/usb"""
from __future__ import annotations

import json
import os
import shlex
import socket
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Dict, List, Optional

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import resonance_usb as usb  # noqa: E402


class FakeCouch:
    """Just enough CouchDB: documents with revisions, deletes, _all_docs by keys, _bulk_docs."""

    def __init__(self, db: str = "scouting"):
        self.db = db
        self.docs: Dict[str, dict] = {}
        self.deleted: Dict[str, str] = {}
        self.bulk_calls = 0
        self.down = False
        couch = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, code: int, body: object) -> None:
                data = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def body(self) -> dict:
                return json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")

            def route(self, method: str) -> None:
                if couch.down:
                    return self.reply(500, {"error": "down"})
                prefix = f"/{couch.db}/"
                if not self.path.startswith(prefix):
                    return self.reply(404, {"error": "not_found"})
                doc_id = self.path[len(prefix) :]
                if method == "POST" and doc_id == "_all_docs":
                    rows = []
                    for key in self.body()["keys"]:
                        if key in couch.docs:
                            rows.append({"id": key, "key": key, "value": {"rev": couch.docs[key]["_rev"]}})
                        elif key in couch.deleted:
                            rows.append({"id": key, "key": key, "value": {"rev": couch.deleted[key], "deleted": True}})
                        else:
                            rows.append({"key": key, "error": "not_found"})
                    return self.reply(200, {"rows": rows})
                if method == "POST" and doc_id == "_bulk_docs":
                    couch.bulk_calls += 1
                    return self.reply(201, [couch.save(d) for d in self.body()["docs"]])
                if method == "GET":
                    doc = couch.docs.get(doc_id)
                    return self.reply(200, doc) if doc else self.reply(404, {"error": "not_found"})
                if method == "PUT":
                    res = couch.save(dict(self.body(), _id=doc_id))
                    return self.reply(409 if "error" in res else 201, res)
                self.reply(405, {"error": "method_not_allowed"})

            def do_GET(self):
                self.route("GET")

            def do_PUT(self):
                self.route("PUT")

            def do_POST(self):
                self.route("POST")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def save(self, doc: dict) -> dict:
        doc_id = doc["_id"]
        current = self.docs.get(doc_id)
        if current and doc.get("_rev") != current["_rev"]:
            return {"id": doc_id, "error": "conflict", "reason": "Document update conflict."}
        n = int(current["_rev"].split("-")[0]) + 1 if current else 1
        saved = dict(doc, _rev=f"{n}-x")
        self.docs[doc_id] = saved
        return {"id": doc_id, "ok": True, "rev": saved["_rev"]}

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


class FakeAdb:
    """Tablets as {serial: {file name: contents}}; a state other than "device" for the prompts."""

    def __init__(self):
        self.files: Dict[str, Dict[str, str]] = {}
        self.states: Dict[str, str] = {}
        self.installed: Dict[str, bool] = {}
        self.reversed: List[tuple] = []
        self.reads: List[str] = []
        self.broken: Optional[str] = None

    def plug(self, serial: str, files: Optional[Dict[str, str]] = None, state: str = "device", app: bool = True) -> None:
        self.files[serial] = dict(files or {})
        self.states[serial] = state
        self.installed[serial] = app

    def unplug(self, serial: str) -> None:
        self.states.pop(serial, None)

    def devices(self) -> List[usb.Device]:
        if self.broken:
            raise usb.AdbError(self.broken)
        return [usb.Device(s, st, "SM X200") for s, st in self.states.items()]

    def reverse(self, serial: str, device_port: int, local_port: int) -> None:
        self.reversed.append((serial, device_port, local_port))

    def shell(self, serial: str, script: str) -> str:
        files = self.files[serial]
        if script == usb.list_script():
            if not self.installed[serial]:
                return usb.NO_APP + "\n"
            if files is None:
                return usb.NO_FOLDER + "\n"
            return "".join(f"{n}\r\n" for n in sorted(files))
        names = shlex.split(script.split(" for f in ", 1)[1].split("; do", 1)[0])
        self.reads.extend(names)
        return "".join(f"{usb.FILE_MARK}{n}\r\n{files.get(n, '')}\r\n" for n in names)


def match_file(robot: str, match: str = "12", **extra) -> str:
    return json.dumps(dict({"matchNumber": match, "scouterName": "Avery", "scoutingTeam": "9068", "robotNumber": robot,
                            "autoPerformance": "2", "pointScoring": "3", "special": "None", "text": "", "timestamp": 99}, **extra))


class Clock:
    def __init__(self):
        self.t = 1_000_000

    def __call__(self) -> int:
        return self.t


class ReportsTest(unittest.TestCase):
    def test_legacy_ids_match_the_app(self):
        # The same vectors are in the app's SyncLogicTest: a report gets one id however it arrives.
        self.assertEqual(usb.legacy_id("12", "9068", 99, "12_2026-01-01_Avery.json"), "m-12-9068-99-47458e")
        self.assertEqual(usb.legacy_id("SF 2-1", "254", 0, "SF 2-1_254_2026-03-14_Sam O'Neil.json"), "m-SF_2_1-254-0-4dc52b")

    def test_match_documents_get_the_apps_defaults(self):
        doc = usb.match_doc("a.json", {"robotNumber": 254, "timestamp": 0}, now=5)
        self.assertEqual(doc["_id"], usb.legacy_id("N/A", "254", 0, "a.json"))
        self.assertEqual(
            {k: doc[k] for k in ("type", "source", "matchNumber", "scouterName", "scoutingTeam", "robotNumber", "autoPerformance", "pointScoring", "special", "text", "timestamp")},
            {"type": "match", "source": "android", "matchNumber": "N/A", "scouterName": "Unknown", "scoutingTeam": "Unknown", "robotNumber": "254",
             "autoPerformance": "0", "pointScoring": "0", "special": "None", "text": "", "timestamp": 5},
        )
        self.assertNotIn("id", doc)
        self.assertEqual(usb.match_doc("b.json", {"id": "m-1-2-3-aa", "robotNumber": "2", "timestamp": "7"}, 5)["_id"], "m-1-2-3-aa")
        self.assertEqual(usb.match_doc("b.json", {"robotNumber": "2", "timestamp": 7}, 5)["timestamp"], 7)
        self.assertIsNone(usb.match_doc("c.json", [1, 2], 5))
        self.assertIsNone(usb.match_doc("d.json", {"id": "_design/x"}, 5))

    def test_match_event_and_custom_answers_survive_usb(self):
        doc = usb.match_doc("1.json", {"event": "2026test", "answers": {"Fuel": "8"}}, 5)
        self.assertEqual(doc["event"], "2026test")
        self.assertEqual(doc["answers"], {"Fuel": "8"})
        self.assertIs(usb.match_doc("2.json", {"defense": True}, 5)["defense"], True)
        self.assertNotIn("defense", usb.match_doc("3.json", {"defense": "yes"}, 5))

    def test_pit_files_are_already_documents(self):
        pit = {"_id": "pit-254-1", "_rev": "3-a", "type": "pit", "team": "254"}
        self.assertEqual(usb.report_doc("pit/pit-254-1.json", json.dumps(pit), 5), {"_id": "pit-254-1", "type": "pit", "team": "254"})
        self.assertIsNone(usb.report_doc("pit/x.json", json.dumps({"_id": "x", "type": "match"}), 5))
        self.assertIsNone(usb.report_doc("pit/x.json", json.dumps({"_id": "_users", "type": "pit"}), 5))
        with self.assertRaises(usb.Unreadable):
            usb.report_doc("12.json", '{"matchNumber": "1', 5)


class AdbOutputTest(unittest.TestCase):
    def test_devices(self):
        out = (
            "adb server version (41) doesn't match this client (39); killing...\n"
            "* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\n"
            "R52W70ABCDE            device usb:1-1 product:gta9xx model:SM_X210 device:gta9 transport_id:3\n"
            "R52W70FFFFF            unauthorized usb:1-2 transport_id:4\n"
            "0123456789AB           no permissions (missing udev rules? user is in the plugdev group); see [http://developer.android.com/tools/device.html]\n\n"
        )
        self.assertEqual(
            [(d.serial, d.state, d.model) for d in usb.parse_devices(out)],
            [("R52W70ABCDE", "device", "SM X210"), ("R52W70FFFFF", "unauthorized", ""), ("0123456789AB", "no-permissions", "")],
        )

    def test_file_dump(self):
        out = f"{usb.FILE_MARK}a b.json\r\n{{\"x\": 1}}\r\n{usb.FILE_MARK}pit/p.json\r\n{{\n\"y\": 2}}\n\n"
        self.assertEqual(usb.parse_files(out), [("a b.json", '{"x": 1}'), ("pit/p.json", '{\n"y": 2}')])

    def test_scripts_quote_file_names(self):
        script = usb.read_script(["12_254_2026_Sam O'Neil.json"])
        self.assertIn(shlex.quote("12_254_2026_Sam O'Neil.json"), script)
        self.assertIn(shlex.quote(usb.REPORTS_DIR), usb.list_script())


class TunnelPlanTest(unittest.TestCase):
    def test_plans(self):
        self.assertEqual(usb.tunnel_plan("http://localhost:5984", None, None), (5984, None))
        self.assertEqual(usb.tunnel_plan("http://127.0.0.1:6000", None, None), (6000, None))
        self.assertEqual(usb.tunnel_plan("http://localhost:6000", 5984, None), (5984, ("127.0.0.1", 6000)))
        self.assertEqual(usb.tunnel_plan("http://couchdb:5984", None, "couchdb:5984"), (5984, ("couchdb", 5984)))
        self.assertEqual(usb.tunnel_plan("http://192.168.1.20:5984", None, None), (5984, ("192.168.1.20", 5984)))
        self.assertEqual(usb.tunnel_plan("https://db.example.org", None, None), (5984, None))

    def test_tunnel_forwards(self):
        echo = socket.socket()
        echo.bind(("127.0.0.1", 0))
        echo.listen(1)

        def serve():
            conn, _ = echo.accept()
            conn.sendall(conn.recv(100).upper())
            conn.close()

        threading.Thread(target=serve, daemon=True).start()
        probe = socket.socket()
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
        probe.close()
        server = usb.start_tunnel(port, echo.getsockname())
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=5) as c:
                c.sendall(b"hello")
                self.assertEqual(c.recv(100), b"HELLO")
        finally:
            server.close()
            echo.close()


class SyncTest(unittest.TestCase):
    def setUp(self):
        self.couch = FakeCouch()
        self.adb = FakeAdb()
        self.clock = Clock()
        self.sync = usb.UsbSync(self.adb, usb.Couch(self.couch.url, "scouting"), 5984, clock=self.clock)
        usb.log = lambda message: None

    def tearDown(self):
        self.couch.close()

    def status(self) -> dict:
        return self.couch.docs[usb.STATUS_ID]

    def test_dashboard_over_usb_for_browsers(self):
        # A phone with only a browser (no app): it still gets the database and the dashboard over the cable.
        sync = usb.UsbSync(self.adb, usb.Couch(self.couch.url, "scouting"), 5984, clock=self.clock, dashboard=(8080, 8080))
        self.adb.plug("P1", app=False)
        sync.tick()
        self.assertEqual(self.adb.reversed, [("P1", 5984, 5984), ("P1", 8080, 8080)])
        self.assertEqual(self.status()["dashboardPort"], 8080)
        # Without the option, only the database.
        self.assertIsNone(usb.UsbSync(self.adb, usb.Couch(self.couch.url, "scouting"), 5984).status(0)["dashboardPort"])

    def test_copies_new_reports_and_reports_status(self):
        pit = {"_id": "pit-254-1", "type": "pit", "source": "android", "team": "254"}
        self.adb.plug("S1", {"12_254_a.json": match_file("254", id="m-12-254-99-aa"), "13_1678_b.json": match_file("1678", "13"), "pit/pit-254-1.json": json.dumps(pit)})
        self.sync.tick()
        self.assertEqual(set(self.couch.docs), {"m-12-254-99-aa", usb.legacy_id("13", "1678", 99, "13_1678_b.json"), "pit-254-1", usb.STATUS_ID})
        self.assertEqual(self.couch.docs["m-12-254-99-aa"]["scouterName"], "Avery")
        self.assertEqual(self.adb.reversed, [("S1", 5984, 5984)])
        status = self.status()
        self.assertEqual(status["type"], "usb")
        self.assertIsNone(status["adbError"])
        [tablet] = status["tablets"]
        self.assertEqual({k: tablet[k] for k in ("key", "model", "state", "connected", "reports", "added", "tunnel")},
                         {"key": usb.tablet_key("S1"), "model": "SM X200", "state": "ready", "connected": True, "reports": 3, "added": 3, "tunnel": True})
        self.assertNotIn("S1", json.dumps(status))

    def test_reads_each_file_once_and_waits_between_pulls(self):
        self.adb.plug("S1", {"1.json": match_file("1")})
        self.sync.tick()
        self.adb.files["S1"]["2.json"] = match_file("2")
        self.clock.t += 2000
        self.sync.tick()
        self.assertEqual(self.adb.reads, ["1.json"])  # too soon to look again
        self.clock.t += usb.REPULL_MS
        self.sync.tick()
        self.assertEqual(self.adb.reads, ["1.json", "2.json"])
        self.assertEqual(self.status()["tablets"][0]["added"], 2)

    def test_never_overwrites_or_brings_back_reports(self):
        self.couch.docs["m-1"] = {"_id": "m-1", "_rev": "2-x", "type": "match", "robotNumber": "1", "text": "edited on the server"}
        self.couch.deleted["m-2"] = "3-x"
        self.adb.plug("S1", {"1.json": match_file("1", id="m-1"), "2.json": match_file("2", id="m-2"), "3.json": match_file("3", id="m-3")})
        self.sync.tick()
        self.assertEqual(self.couch.docs["m-1"]["text"], "edited on the server")
        self.assertNotIn("m-2", self.couch.docs)
        self.assertIn("m-3", self.couch.docs)
        tablet = self.status()["tablets"][0]
        self.assertEqual((tablet["reports"], tablet["added"]), (3, 1))
        self.clock.t += usb.REPULL_MS
        self.sync.tick()
        self.assertEqual(self.couch.bulk_calls, 1)  # all three are done

    def test_half_written_files_are_tried_again(self):
        self.adb.plug("S1", {"1.json": '{"matchNumber": "1", "robot', "2.json": match_file("2", id="m-2")})
        self.sync.tick()
        tablet = self.status()["tablets"][0]
        self.assertEqual(tablet["added"], 1)
        # Not "ready" (the dashboard's "Synced") while a report is still only on the tablet.
        self.assertEqual((tablet["state"], tablet["missing"]), ("partial", 1))
        self.assertIn("1 report couldn't be copied", tablet["message"])
        self.adb.files["S1"]["1.json"] = match_file("1", id="m-1")
        self.clock.t += usb.REPULL_MS
        self.sync.tick()
        self.assertIn("m-1", self.couch.docs)
        tablet = self.status()["tablets"][0]
        self.assertEqual((tablet["state"], tablet["missing"]), ("ready", 0))

    def test_tablet_states(self):
        self.adb.plug("S1", {}, state="unauthorized")
        self.adb.plug("S2", {}, app=False)
        self.adb.plug("S3", None)
        self.adb.files["S3"] = None
        self.sync.tick()
        by_key = {t["key"]: t for t in self.status()["tablets"]}
        self.assertEqual(by_key[usb.tablet_key("S1")]["state"], "unauthorized")
        self.assertIn("Allow", by_key[usb.tablet_key("S1")]["message"])
        self.assertEqual(by_key[usb.tablet_key("S2")]["state"], "no-app")
        self.assertEqual(by_key[usb.tablet_key("S3")]["state"], "no-reports")
        self.assertNotIn("S1", [r[0] for r in self.adb.reversed])

        self.adb.unplug("S2")
        self.clock.t += 1000
        self.sync.tick()
        by_key = {t["key"]: t for t in self.status()["tablets"]}
        self.assertFalse(by_key[usb.tablet_key("S2")]["connected"])
        self.assertTrue(by_key[usb.tablet_key("S3")]["connected"])

        self.clock.t += usb.FORGET_MS + 1
        self.sync.tick()
        self.assertNotIn(usb.tablet_key("S2"), {t["key"] for t in self.status()["tablets"]})

    def test_status_is_written_on_change_and_once_a_minute(self):
        self.sync.tick()
        rev = self.status()["_rev"]
        self.clock.t += 5000
        self.sync.tick()
        self.assertEqual(self.status()["_rev"], rev)
        self.clock.t += usb.HEARTBEAT_MS
        self.sync.tick()
        self.assertNotEqual(self.status()["_rev"], rev)
        rev = self.status()["_rev"]
        self.adb.plug("S1", {})
        self.clock.t += 1000
        self.sync.tick()
        self.assertNotEqual(self.status()["_rev"], rev)

    def test_status_survives_someone_else_writing_it(self):
        self.sync.tick()
        self.couch.save(dict(self.status(), note="edited"))
        self.clock.t += usb.HEARTBEAT_MS
        self.sync.tick()
        self.assertEqual(self.status()["updatedAt"], self.clock.t)

    def test_adb_and_database_trouble_is_reported(self):
        self.adb.broken = "adb isn't installed (looked for adb)"
        self.sync.tick()
        self.assertEqual(self.status()["adbError"], "adb isn't installed (looked for adb)")
        self.adb.broken = None
        self.adb.plug("S1", {"1.json": match_file("1", id="m-1")})
        self.couch.down = True
        self.clock.t += 1000
        self.sync.tick()  # can't save, can't publish; no crash
        self.couch.down = False
        self.clock.t += usb.REPULL_MS
        self.sync.tick()
        self.assertIn("m-1", self.couch.docs)
        self.assertIsNone(self.status()["adbError"])
        self.assertEqual(self.status()["tablets"][0]["state"], "ready")

    def test_restarts_remember_tablets(self):
        self.adb.plug("S1", {"1.json": match_file("1", id="m-1")})
        self.sync.tick()
        later = usb.UsbSync(self.adb, usb.Couch(self.couch.url, "scouting"), 5984, clock=self.clock)
        later.carry_over()
        self.adb.unplug("S1")
        self.clock.t += 1000
        later.tick()
        [tablet] = self.status()["tablets"]
        self.assertFalse(tablet["connected"])
        self.assertEqual(tablet["reports"], 1)
        self.adb.plug("S1", {"1.json": match_file("1", id="m-1")})
        self.clock.t += 1000
        later.tick()
        [tablet] = self.status()["tablets"]
        self.assertTrue(tablet["connected"])
        self.assertEqual(tablet["firstSeen"], 1_000_000)


if __name__ == "__main__":
    unittest.main()
