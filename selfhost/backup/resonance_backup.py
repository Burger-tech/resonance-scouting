#!/usr/bin/env python3
"""Backs up a Resonance CouchDB server to files, and restores them.

    resonance_backup.py backup             back up now
    resonance_backup.py loop               back up now and every BACKUP_EVERY_MIN minutes (60)
    resonance_backup.py list               the backups there are
    resonance_backup.py restore [FILE]     put back what's missing, from FILE or the newest backup

Settings come from the environment, so the password isn't in the process list:
COUCH_URL, COUCH_USER, COUCH_PASSWORD and BACKUP_DIR (or --dir). Standard library only.

A backup is one gzipped file of JSON lines with every database: a header, then for each
database its access rules and documents, then a last line with the count, so one that was
cut short is never mistaken for a whole one. It holds everything in the database, accounts
included on the hosted site, so files are readable only by the user who runs this.
"""
import argparse
import base64
import gzip
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from pathlib import Path
from typing import Dict, Iterator, List, Optional, Tuple

FORMAT = 1
NAME = re.compile(r"^resonance-(\d{8})-\d{6}Z\.jsonl\.gz$")
# CouchDB's own bookkeeping; it makes these again.
SKIP_DBS = {"_replicator", "_global_changes"}
# Status that machines rewrite every minute. It's backed up, but isn't a reason for a new backup.
HEARTBEATS = {"tablet", "gpu", "usb"}
KEEP_NEWEST = 12
KEEP_DAYS = 14
PAGE = 50
BATCH_DOCS = 100
BATCH_BYTES = 4_000_000
RETRY_S = 300


class BackupError(Exception):
    pass


def log(message: str) -> None:
    print(time.strftime("%Y-%m-%d %H:%M:%SZ ", time.gmtime()) + message, flush=True)


class Couch:
    def __init__(self, url: str, user: str = "", password: str = "", timeout: float = 120):
        self.base = url.rstrip("/")
        self.timeout = timeout
        self.headers = {"Content-Type": "application/json", "Accept": "application/json", "User-Agent": "resonance-backup"}
        if user:
            self.headers["Authorization"] = "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()

    def call(self, method: str, path: str, body: object = None) -> Tuple[int, object]:
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(f"{self.base}/{path}", data=data, method=method, headers=self.headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
                return res.status, json.loads(res.read() or b"null")
        except urllib.error.HTTPError as e:
            with e:
                try:
                    return e.code, json.loads(e.read() or b"null")
                except ValueError:
                    return e.code, None
        except (OSError, ValueError) as e:
            raise BackupError(f"can't reach the database at {self.base}: {getattr(e, 'reason', e)}")

    def want(self, method: str, path: str, body: object = None) -> object:
        status, res = self.call(method, path, body)
        if status not in (200, 201, 202):
            reason = res.get("reason") if isinstance(res, dict) else None
            raise BackupError(f"{method} /{path.split('?')[0]} failed (HTTP {status}{': ' + str(reason) if reason else ''})")
        return res

    def databases(self) -> List[str]:
        return [d for d in self.want("GET", "_all_dbs") if d not in SKIP_DBS]

    def docs(self, db: str) -> Iterator[dict]:
        """Every document in [db], attachments included, a page at a time."""
        last: Optional[str] = None
        while True:
            query = {"include_docs": "true", "attachments": "true", "limit": str(PAGE + 1)}
            if last is not None:
                query["startkey"] = json.dumps(last)
            rows = self.want("GET", f"{quote(db)}/_all_docs?{urllib.parse.urlencode(query)}")["rows"]
            for row in rows[:PAGE]:
                if row.get("doc"):
                    yield row["doc"]
            if len(rows) <= PAGE:
                return
            last = rows[PAGE]["key"]


def quote(name: str) -> str:
    return urllib.parse.quote(name, safe="")


# Backup -----------------------------------------------------------------------


def backups(folder: Path) -> List[Path]:
    """Newest first. Anything else in the folder is left alone."""
    try:
        return sorted((p for p in folder.iterdir() if NAME.match(p.name)), key=lambda p: p.name, reverse=True)
    except FileNotFoundError:
        return []


def expired(names: List[str]) -> List[str]:
    """Which of [names] (newest first) to delete: all but the newest few and the last one of each recent day."""
    keep, days = set(names[:KEEP_NEWEST]), []
    for name in names:
        day = NAME.match(name).group(1)
        if day not in days:
            days.append(day)
            if len(days) <= KEEP_DAYS:
                keep.add(name)
    return [n for n in names if n not in keep]


def read(path: Path) -> Iterator[dict]:
    """The lines of a backup. Raises BackupError if it's damaged, cut short or not a backup."""
    docs, ended = 0, False
    try:
        with gzip.open(path, "rt", encoding="utf-8") as f:
            for number, line in enumerate(f):
                row = json.loads(line)
                if number == 0 and row.get("resonance-backup") != FORMAT:
                    raise BackupError(f"{path.name} isn't a backup this version can read")
                docs += "doc" in row
                if row.get("end"):
                    ended = row["docs"] == docs
                yield row
    except (OSError, EOFError, zlib.error, ValueError, AttributeError, KeyError, TypeError) as e:
        raise BackupError(f"{path.name} can't be read: {e}")
    if not ended:
        raise BackupError(f"{path.name} is incomplete")


def summary(path: Path) -> dict:
    """The last line of a backup, having checked all of it."""
    last: dict = {}
    for last in read(path):
        pass
    return last


def is_heartbeat(doc: dict) -> bool:
    kind = doc.get("type")  # anyone who can write to the database chooses this, so it may not be text
    return isinstance(kind, str) and kind in HEARTBEATS


def backup(couch: Couch, folder: Path, prune: bool = True) -> Optional[Path]:
    """Writes a backup and, with [prune], deletes old ones. None when there's nothing in the database yet, or nothing
    but heartbeats changed since the newest one."""
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / time.strftime("resonance-%Y%m%d-%H%M%SZ.jsonl.gz", time.gmtime())
    partial = folder / f".{path.name}.partial"
    digest, docs, worth = hashlib.sha256(), 0, False
    try:
        with os.fdopen(os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as raw:
            with gzip.open(raw, "wt", encoding="utf-8", compresslevel=6) as f:

                def put(row: dict) -> None:
                    f.write(json.dumps(row, separators=(",", ":")) + "\n")  # ASCII, so no text in a document can fail to be written

                put({"resonance-backup": FORMAT, "at": int(time.time() * 1000)})
                for db in couch.databases():
                    header = {"db": db, "security": couch.want("GET", f"{quote(db)}/_security")}
                    put(header)
                    digest.update(json.dumps(header, sort_keys=True).encode())
                    for doc in couch.docs(db):
                        put({"doc": doc})
                        docs += 1
                        if not is_heartbeat(doc):
                            digest.update(f"{doc['_id']} {doc['_rev']}\n".encode("utf-8", "surrogatepass"))
                            worth = worth or not doc["_id"].startswith("_design/")
                put({"end": True, "docs": docs, "digest": digest.hexdigest()})
            raw.flush()
            os.fsync(raw.fileno())
        if not worth:
            return None
        newest = next(iter(backups(folder)), None)
        if newest:
            try:
                if summary(newest).get("digest") == digest.hexdigest():
                    return None
            except BackupError as e:
                log(f"{e}; keeping a new one")
        os.replace(partial, path)
    finally:
        partial.unlink(missing_ok=True)
    if prune:
        for name in expired([p.name for p in backups(folder)]):
            (folder / name).unlink(missing_ok=True)
    return path


def run_backup(couch: Couch, folder: Path, prune: bool = True) -> None:
    path = backup(couch, folder, prune)
    log(f"saved {path.name} ({path.stat().st_size / 1e6:.1f} MB)" if path else "nothing new since the last backup")


def loop(couch: Couch, folder: Path, every_s: float) -> None:
    while True:
        wait = every_s
        try:
            run_backup(couch, folder)
        except Exception as e:  # whatever it is, backups have to go on
            log(f"backup failed, trying again soon: {e if isinstance(e, (BackupError, OSError)) else repr(e)}")
            wait = min(RETRY_S, every_s)
        time.sleep(wait)


# Restore ----------------------------------------------------------------------


def restore_batch(couch: Couch, db: str, docs: List[dict], overwrite: bool, counts: Dict[str, int]) -> None:
    rows = couch.want("POST", f"{quote(db)}/_all_docs", {"keys": [d["_id"] for d in docs]})["rows"]
    there = {r["key"]: r["value"]["rev"] for r in rows if r.get("value") and not r["value"].get("deleted")}
    writes = []
    for doc in docs:
        doc = {k: v for k, v in doc.items() if k != "_rev"}
        rev = there.get(doc["_id"])
        if rev and not overwrite:
            counts["kept"] += 1
            continue
        writes.append({**doc, "_rev": rev} if rev else doc)
    if not writes:
        return
    for row in couch.want("POST", f"{quote(db)}/_bulk_docs", {"docs": writes}):
        if row.get("error"):
            counts["failed"] += 1
            log(f"{db}/{row.get('id')}: {row.get('reason') or row['error']}")
        else:
            counts["restored"] += 1


def restore(couch: Couch, path: Path, only: Optional[str] = None, into: Optional[str] = None, overwrite: bool = False) -> Dict[str, int]:
    """Puts documents back: the ones the database doesn't have (deleted ones too), and with
    [overwrite] also the ones changed since. Documents newer than the backup always stay."""
    found = {row["db"] for row in read(path) if "db" in row}  # also checks all of it before writing anything
    if only and only not in found:
        raise BackupError(f"{path.name} has no database '{only}' (it has {', '.join(sorted(found))})")
    counts = {"restored": 0, "kept": 0, "failed": 0}
    db: Optional[str] = None
    batch: List[dict] = []
    size = 0

    def flush() -> None:
        nonlocal batch, size
        if batch and db:
            restore_batch(couch, db, batch, overwrite, counts)
        batch, size = [], 0

    for row in read(path):
        if "db" in row:
            flush()
            db = (into or row["db"]) if only in (None, row["db"]) else None
            if db:
                status, _ = couch.call("GET", quote(db))
                if status == 404:
                    couch.want("PUT", quote(db))
                    # Who may open it, before there's anything in it.
                    couch.want("PUT", f"{quote(db)}/_security", row["security"])
                elif status != 200:
                    raise BackupError(f"can't open '{db}' (HTTP {status})")
        elif "doc" in row and db:
            length = len(json.dumps(row["doc"]))
            if len(batch) >= BATCH_DOCS or size + length > BATCH_BYTES:
                flush()
            batch.append(row["doc"])
            size += length
    flush()
    return counts


def pick(folder: Path, name: Optional[str]) -> Path:
    if not name:
        found = backups(folder)
        if not found:
            raise BackupError(f"there are no backups in {folder}")
        # After a database is lost, the next backups hold the little that came in since. Don't guess.
        sizes = {}
        for p in found:
            try:
                sizes[p] = summary(p)["docs"]
            except BackupError as e:
                if p == found[0]:
                    raise BackupError(f"the newest backup is damaged: {e}. Add the name of the one to restore")
                log(f"ignoring a damaged backup: {e}")
        biggest = max(sizes, key=lambda p: sizes[p])
        if sizes[found[0]] < sizes[biggest] / 2:
            raise BackupError(f"the newest backup, {found[0].name}, has only {sizes[found[0]]} documents and {biggest.name} has {sizes[biggest]}. "
                              "Add the name of the one to restore")
        return found[0]
    for path in (folder / Path(name).name, Path(name)):
        if path.is_file():
            return path
    raise BackupError(f"there's no backup {name}")


def main(argv: Optional[List[str]] = None) -> int:
    env = os.environ
    parser = argparse.ArgumentParser(description="Back up and restore a Resonance CouchDB server.")
    parser.add_argument("--url", default=env.get("COUCH_URL", "http://localhost:5984"))
    parser.add_argument("--dir", type=Path, default=Path(env.get("BACKUP_DIR", "backups")))
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("backup", help="back up now")
    commands.add_parser("loop", help="back up now, then regularly")
    commands.add_parser("list", help="show the backups")
    r = commands.add_parser("restore", help="put back what's missing")
    r.add_argument("file", nargs="?", help="a backup's name (default: the newest)")
    r.add_argument("--db", help="only this database")
    r.add_argument("--into", help="restore --db into a database with this name instead")
    r.add_argument("--overwrite", action="store_true", help="also undo changes made since the backup")
    args = parser.parse_args(argv)
    couch = Couch(args.url, env.get("COUCH_USER", ""), env.get("COUCH_PASSWORD", ""))
    try:
        if args.command == "backup":
            run_backup(couch, args.dir)
        elif args.command == "loop":
            loop(couch, args.dir, max(1.0, float(env.get("BACKUP_EVERY_MIN") or 60)) * 60)
        elif args.command == "list":
            for path in backups(args.dir):
                try:
                    print(f"{path.name}  {summary(path)['docs']} documents  {path.stat().st_size / 1e6:.1f} MB")
                except BackupError as e:
                    print(f"{path.name}  UNUSABLE: {e}")
        else:
            if args.into and not args.db:
                parser.error("--into needs --db")
            path = pick(args.dir, args.file)
            if args.overwrite and not args.into:
                run_backup(couch, args.dir, prune=False)  # so this can be undone too, without deleting the one being restored
            log(f"restoring {path.name}")
            counts = restore(couch, path, args.db, args.into, args.overwrite)
            log(f"restored {counts['restored']} documents; {counts['kept']} were already there"
                + (f"; {counts['failed']} FAILED" if counts["failed"] else ""))
            return 1 if counts["failed"] else 0
    except (BackupError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main())
