#!/usr/bin/env python3
"""Resonance USB sync: gets reports off tablets plugged into the server computer.

For a self-hosted Resonance Scouting server. Every Android tablet connected to
this computer by USB, with USB debugging turned on, is picked up within a few
seconds:

  1. The Resonance Scouting app's report files are read over adb and every
     report the database doesn't have yet is saved to it. This works with any
     version of the app, open or not.
  2. A USB tunnel is opened (adb reverse tcp:5984), so the app itself can
     reach the server over the cable: it uploads its reports and downloads the
     team's for its team board, just as it would over Wi-Fi.

It keeps a status document ("usb-sync") in the database, which the dashboard's
Settings page shows: which tablets are plugged in, and what came off them.

The self-hosted Docker stack runs it on Linux (the "usb" service). On a Mac or
Windows computer, install adb (Android's platform tools) and run it yourself:
    python3 resonance_usb.py --couch http://localhost:5984

Standard library only, Python 3.9+. See docs/self-hosting.md.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import shlex
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Set, Tuple

APP = "org.chatfieldrobotics.scouting"
# Where the app keeps this tablet's reports: match reports here, pit reports in pit/.
REPORTS_DIR = f"/sdcard/Android/data/{APP}/files/Documents"
STATUS_ID = "usb-sync"
# The app looks for the server at http://127.0.0.1:5984 over the cable (data/UsbLink.kt).
TABLET_PORT = 5984
FILE_MARK = "::resonance-file::"
NO_FOLDER = "::resonance-no-folder::"
NO_APP = "::resonance-no-app::"

POLL_S = 2.0
REPULL_MS = 15_000
HEARTBEAT_MS = 60_000
FORGET_MS = 24 * 3600 * 1000
BATCH = 25  # files per adb shell call (old adb limits a command to 4 KB)


def now_ms() -> int:
    return int(time.time() * 1000)


def log(message: str) -> None:
    print(time.strftime("%H:%M:%S"), message, flush=True)


# Reports ------------------------------------------------------------------------
# These mirror the app (data/Reports.kt, Stats.kt loadAllMatchesLocally), so a
# report gets the same document id whether it arrives here or from the app.


def _slug(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", s.strip())[:24] or "x"


def legacy_id(match: str, robot: str, timestamp: int, file_name: str) -> str:
    """Id for a report saved before reports had ids: stable, from its file name."""
    suffix = hashlib.sha256(file_name.encode("utf-8")).digest()[:3].hex()
    return f"m-{_slug(match)}-{_slug(robot)}-{timestamp}-{suffix}"


def _text(data: dict, key: str, fallback: str) -> str:
    """org.json's optString."""
    v = data.get(key)
    if v is None:
        return fallback
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (dict, list)):
        return json.dumps(v, separators=(",", ":"))
    return str(v)


def _long(data: dict, key: str) -> int:
    """org.json's optLong."""
    v = data.get(key)
    if isinstance(v, bool):
        return 0
    if isinstance(v, (int, float)):
        return int(v)
    if isinstance(v, str):
        try:
            return int(float(v))
        except ValueError:
            return 0
    return 0


def match_doc(file_name: str, data: object, now: int) -> Optional[dict]:
    """The document the app uploads for a match report file, or None if it isn't one."""
    if not isinstance(data, dict):
        return None
    match = _text(data, "matchNumber", "N/A")
    robot = _text(data, "robotNumber", "Unknown")
    ts = _long(data, "timestamp")
    doc_id = _text(data, "id", "") or legacy_id(match, robot, ts, file_name)
    if doc_id.startswith("_"):
        return None
    return {
        "_id": doc_id,
        "type": "match",
        **({"event": data["event"]} if isinstance(data.get("event"), str) else {}),
        **({"answers": data["answers"]} if isinstance(data.get("answers"), dict) else {}),
        "source": "android",
        "matchNumber": match,
        "scouterName": _text(data, "scouterName", "Unknown"),
        "scoutingTeam": _text(data, "scoutingTeam", "Unknown"),
        "robotNumber": robot,
        "autoPerformance": _text(data, "autoPerformance", "0"),
        "pointScoring": _text(data, "pointScoring", "0"),
        "special": _text(data, "special", "None"),
        **({"defense": True} if data.get("defense") is True else {}),
        "text": _text(data, "text", ""),
        "timestamp": ts if ts > 0 else now,
    }


def pit_doc(data: object) -> Optional[dict]:
    """Pit report files are already the uploaded document."""
    if not isinstance(data, dict) or data.get("type") != "pit":
        return None
    doc_id = data.get("_id")
    if not isinstance(doc_id, str) or not doc_id or doc_id.startswith("_"):
        return None
    return {k: v for k, v in data.items() if k != "_rev"}


class Unreadable(ValueError):
    """Not JSON (yet): the app may be halfway through writing it. Try again next time."""


def report_doc(name: str, text: str, now: int) -> Optional[dict]:
    """A report file from the tablet (path relative to the reports folder) as a document.

    None for JSON that isn't a report; Unreadable for a file that isn't JSON.
    """
    try:
        data = json.loads(text)
    except ValueError:
        raise Unreadable(name)
    if name.startswith("pit/"):
        return pit_doc(data)
    return match_doc(name, data, now)


# adb --------------------------------------------------------------------------


class AdbError(Exception):
    pass


@dataclass
class Device:
    serial: str
    state: str
    model: str = ""


DEVICE_STATES = {"device", "offline", "unauthorized", "authorizing", "connecting", "no-permissions", "bootloader", "recovery", "rescue", "sideload", "host", "unknown"}


def parse_devices(output: str) -> List[Device]:
    """`adb devices -l` output."""
    devices = []
    for line in output.splitlines():
        parts = line.split()
        if len(parts) < 2 or line.startswith("List of devices") or line.startswith("*"):
            continue
        state = "no-permissions" if parts[1:3] == ["no", "permissions"] else parts[1]
        if state not in DEVICE_STATES:
            continue  # adb's own chatter, like "adb server version (41) doesn't match"
        info = dict(p.split(":", 1) for p in parts[2:] if ":" in p and not p.startswith("["))
        devices.append(Device(parts[0], state, info.get("model", "").replace("_", " ")))
    return devices


def parse_files(output: str) -> List[Tuple[str, str]]:
    """Files printed by read_script: (name, contents)."""
    files: List[Tuple[str, str]] = []
    name: Optional[str] = None
    lines: List[str] = []
    for line in output.replace("\r\n", "\n").split("\n"):
        if line.startswith(FILE_MARK):
            if name is not None:
                files.append((name, "\n".join(lines).strip()))
            name, lines = line[len(FILE_MARK) :], []
        elif name is not None:
            lines.append(line)
    if name is not None:
        files.append((name, "\n".join(lines).strip()))
    return files


def list_script() -> str:
    """Prints the report files on the tablet, one per line (or why there are none)."""
    return (
        f"cd {shlex.quote(REPORTS_DIR)} 2>/dev/null || {{ "
        f"if pm path {APP} >/dev/null 2>&1; then echo {NO_FOLDER}; else echo {NO_APP}; fi; exit 0; }}; "
        'for f in *.json pit/*.json; do [ -f "$f" ] && echo "$f"; done; exit 0'
    )


def read_script(names: List[str]) -> str:
    quoted = " ".join(shlex.quote(n) for n in names)
    return f'cd {shlex.quote(REPORTS_DIR)} && for f in {quoted}; do echo "{FILE_MARK}$f"; cat "$f"; echo; done; exit 0'


class Adb:
    def __init__(self, path: str = "adb", timeout: float = 30):
        self.path = path
        self.timeout = timeout

    def run(self, *args: str, serial: Optional[str] = None, timeout: Optional[float] = None) -> str:
        cmd = [self.path] + (["-s", serial] if serial else []) + list(args)
        try:
            p = subprocess.run(cmd, capture_output=True, timeout=timeout or self.timeout)
        except FileNotFoundError:
            raise AdbError(f"adb isn't installed (looked for {self.path})")
        except subprocess.TimeoutExpired:
            raise AdbError(f"adb {args[0]} took too long")
        out = p.stdout.decode("utf-8", "replace")
        if p.returncode != 0:
            raise AdbError((p.stderr.decode("utf-8", "replace") or out).strip() or f"adb {args[0]} failed")
        return out

    def start(self) -> None:
        self.run("start-server", timeout=60)

    def devices(self) -> List[Device]:
        return parse_devices(self.run("devices", "-l"))

    def shell(self, serial: str, script: str) -> str:
        return self.run("shell", script, serial=serial, timeout=90)

    def reverse(self, serial: str, device_port: int, local_port: int) -> None:
        self.run("reverse", f"tcp:{device_port}", f"tcp:{local_port}", serial=serial)


# CouchDB ----------------------------------------------------------------------


class CouchError(Exception):
    pass


class Couch:
    def __init__(self, url: str, db: str, timeout: float = 30):
        parts = urllib.parse.urlsplit(url.rstrip("/"))
        self.headers = {"Content-Type": "application/json", "Accept": "application/json", "User-Agent": "resonance-usb"}
        if parts.username:
            creds = f"{urllib.parse.unquote(parts.username)}:{urllib.parse.unquote(parts.password or '')}"
            self.headers["Authorization"] = "Basic " + base64.b64encode(creds.encode()).decode()
            netloc = parts.hostname + (f":{parts.port}" if parts.port else "")
            parts = parts._replace(netloc=netloc)
        self.base = urllib.parse.urlunsplit(parts)
        self.db = db
        self.timeout = timeout

    def request(self, method: str, path: str, body: object = None) -> Tuple[int, object]:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(f"{self.base}/{urllib.parse.quote(self.db, safe='')}/{path}", data=data, method=method, headers=self.headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
                return res.status, json.loads(res.read() or b"null")
        except urllib.error.HTTPError as e:
            with e:
                try:
                    return e.code, json.loads(e.read() or b"null")
                except ValueError:
                    return e.code, None
        except (urllib.error.URLError, OSError) as e:
            raise CouchError(f"can't reach the database at {self.base}: {getattr(e, 'reason', e)}")

    def known(self, ids: List[str]) -> Set[str]:
        """Which of these ids the database has, or had: a report deleted on the dashboard stays deleted."""
        status, body = self.request("POST", "_all_docs", {"keys": ids})
        if status != 200 or not isinstance(body, dict):
            raise CouchError(f"couldn't look up reports (HTTP {status})")
        return {row["key"] for row in body.get("rows", []) if isinstance(row, dict) and "value" in row and "key" in row}

    def save_new(self, docs: List[dict]) -> Dict[str, str]:
        """Saves documents the database doesn't have. By id: "added", "exists", or an error."""
        out: Dict[str, str] = {}
        if not docs:
            return out
        have = self.known([d["_id"] for d in docs])
        out.update({d["_id"]: "exists" for d in docs if d["_id"] in have})
        new = [d for d in docs if d["_id"] not in have]
        if not new:
            return out
        status, body = self.request("POST", "_bulk_docs", {"docs": new})
        if status not in (201, 202) or not isinstance(body, list):
            raise CouchError(f"the database refused the reports (HTTP {status})")
        for row in body:
            if not isinstance(row, dict) or "id" not in row:
                continue
            err = row.get("error")
            out[row["id"]] = "added" if not err else ("exists" if err == "conflict" else str(row.get("reason") or err))
        return out

    def get(self, doc_id: str) -> Optional[dict]:
        status, body = self.request("GET", urllib.parse.quote(doc_id, safe=""))
        if status == 404:
            return None
        if status != 200 or not isinstance(body, dict):
            raise CouchError(f"couldn't read {doc_id} (HTTP {status})")
        return body

    def put(self, doc_id: str, doc: dict) -> Tuple[int, object]:
        return self.request("PUT", urllib.parse.quote(doc_id, safe=""), doc)


# The tunnel -------------------------------------------------------------------


def start_tunnel(listen_port: int, target: Tuple[str, int]) -> socket.socket:
    """Forwards 127.0.0.1:listen_port to target, for adb reverse when CouchDB is in another container."""
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("127.0.0.1", listen_port))
    server.listen(64)

    def pipe(src: socket.socket, dst: socket.socket) -> None:
        try:
            while True:
                chunk = src.recv(65536)
                if not chunk:
                    break
                dst.sendall(chunk)
        except OSError:
            pass
        finally:
            for s in (src, dst):
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
            src.close()

    def accept() -> None:
        while True:
            try:
                client, _ = server.accept()
            except OSError:
                return
            try:
                upstream = socket.create_connection(target, timeout=10)
                upstream.settimeout(None)
            except OSError:
                client.close()
                continue
            threading.Thread(target=pipe, args=(client, upstream), daemon=True).start()
            threading.Thread(target=pipe, args=(upstream, client), daemon=True).start()

    threading.Thread(target=accept, daemon=True).start()
    return server


# Sync ---------------------------------------------------------------------------


@dataclass
class Tablet:
    """One tablet, as the dashboard shows it."""

    key: str
    model: str
    state: str = "connecting"
    connected: bool = True
    first_seen: int = 0
    last_seen: int = 0
    last_pull: Optional[int] = None
    reports: int = 0
    added: int = 0
    #: Reports on the tablet not in the database after the last pass.
    missing: int = 0
    message: str = ""
    tunnel: bool = False
    # Not published: files already in the database, and when to look again.
    done: Set[str] = field(default_factory=set)
    next_pull: int = 0

    def public(self) -> dict:
        return {
            "key": self.key,
            "model": self.model,
            "state": self.state,
            "connected": self.connected,
            "firstSeen": self.first_seen,
            "lastSeen": self.last_seen,
            "lastPull": self.last_pull,
            "reports": self.reports,
            "added": self.added,
            "missing": self.missing,
            "message": self.message,
            "tunnel": self.tunnel,
        }


MESSAGES = {
    "connecting": "Connecting…",
    "unauthorized": "Unlock the tablet and tap Allow on the USB debugging prompt (tick Always allow).",
    "offline": "The tablet isn't answering. Unplug it and plug it back in.",
    "no-permissions": "This computer isn't allowed to use the tablet's USB connection. On Linux, run the USB sync as root or add a udev rule.",
    "no-app": "Resonance Scouting isn't installed on this tablet.",
    "no-reports": "No reports on this tablet yet.",
}


def tablet_key(serial: str) -> str:
    return hashlib.sha256(serial.encode()).hexdigest()[:8]


class UsbSync:
    def __init__(
        self,
        adb: Adb,
        couch: Couch,
        local_port: int = TABLET_PORT,
        clock: Callable[[], int] = now_ms,
        dashboard: Optional[Tuple[int, int]] = None,
    ):
        self.adb = adb
        self.couch = couch
        self.local_port = local_port
        # (port on the device, port here): the dashboard at http://localhost:<port> in the device's browser,
        # where browsers allow keeping it for offline use (they don't over plain http on the LAN).
        self.dashboard = dashboard
        self.clock = clock
        self.tablets: Dict[str, Tablet] = {}
        self.adb_error: Optional[str] = None
        self.started = clock()
        self._published: Optional[str] = None
        self._published_at = 0
        self._rev: Optional[str] = None

    def tick(self) -> None:
        now = self.clock()
        try:
            devices = self.adb.devices()
            if self.adb_error:
                log("adb is working again")
            self.adb_error = None
        except AdbError as e:
            if self.adb_error != str(e):
                log(f"adb: {e}")
            self.adb_error = str(e)
            devices = []
        here = set()
        for d in devices:
            here.add(d.serial)
            t = self.tablets.get(d.serial)
            if t is None:
                t = self.tablets[d.serial] = Tablet(tablet_key(d.serial), d.model or "Android tablet", first_seen=now)
                before = self.tablets.pop(f"previous:{t.key}", None)
                if before:
                    t.first_seen = before.first_seen or now
                log(f"{t.model} ({t.key}) plugged in: {d.state}")
            elif not t.connected:
                t.connected, t.added, t.next_pull = True, 0, 0
                log(f"{t.model} ({t.key}) plugged in again: {d.state}")
            t.last_seen = now
            if d.model:
                t.model = d.model
            if d.state == "device":
                self._ready(d.serial, t, now)
            else:
                t.state = d.state if d.state in ("unauthorized", "offline", "no-permissions") else "connecting"
                if d.state in ("recovery", "bootloader", "sideload", "host"):
                    t.state = "offline"
                t.message = MESSAGES[t.state]
                t.tunnel = False
        for serial, t in list(self.tablets.items()):
            if serial in here:
                continue
            if t.connected:
                log(f"{t.model} ({t.key}) unplugged")
                t.connected, t.tunnel = False, False
                if t.state in ("unauthorized", "offline", "connecting", "no-permissions"):
                    t.message = ""
            if now - t.last_seen > FORGET_MS:
                del self.tablets[serial]
        self.publish(now)

    def _ready(self, serial: str, t: Tablet, now: int) -> None:
        if now < t.next_pull:
            return
        t.next_pull = now + REPULL_MS
        # Again on every pass: a restarted adb server forgets it.
        try:
            self.adb.reverse(serial, TABLET_PORT, self.local_port)
            if not t.tunnel:
                log(f"{t.model} ({t.key}): USB tunnel open; the app reaches the server at 127.0.0.1:{TABLET_PORT}")
            t.tunnel = True
        except AdbError as e:
            if t.tunnel or t.last_pull is None:
                log(f"{t.model} ({t.key}): no USB tunnel: {e}")
            t.tunnel = False
        if self.dashboard and t.tunnel:
            device_port, here = self.dashboard
            try:
                self.adb.reverse(serial, device_port, here)
            except AdbError as e:
                log(f"{t.model} ({t.key}): no dashboard over USB: {e}")
        self.pull(serial, t, now)

    def pull(self, serial: str, t: Tablet, now: int) -> None:
        """Copies the tablet's reports the database doesn't have yet."""
        try:
            listing = [line.strip() for line in self.adb.shell(serial, list_script()).splitlines() if line.strip()]
            if NO_APP in listing or NO_FOLDER in listing:
                t.state = "no-app" if NO_APP in listing else "no-reports"
                t.message, t.reports = MESSAGES[t.state], 0
                t.last_pull = now
                return
            names = [n for n in listing if n.endswith(".json") and not n.split("/")[-1].startswith(".")]
            t.reports = len(names)
            fresh = [n for n in names if n not in t.done]
            added = 0
            for i in range(0, len(fresh), BATCH):
                batch = fresh[i : i + BATCH]
                docs: Dict[str, str] = {}
                payload = []
                for name, text in parse_files(self.adb.shell(serial, read_script(batch))):
                    try:
                        doc = report_doc(name, text, now)
                    except Unreadable:
                        continue
                    if doc is None:
                        t.done.add(name)  # not a report; don't read it again
                        continue
                    docs[doc["_id"]] = name
                    payload.append(doc)
                if not payload:
                    continue
                for doc_id, result in self.couch.save_new(payload).items():
                    if result in ("added", "exists") and doc_id in docs:
                        t.done.add(docs[doc_id])
                        added += result == "added"
            t.added += added
            # "Synced" only when every report is in the database: one that couldn't be read or
            # was refused stays on the tablet, and unplugging it could lose the only copy.
            left = [n for n in names if n not in t.done]
            t.missing = len(left)
            if not names:
                t.state, t.message = "no-reports", MESSAGES["no-reports"]
            elif left:
                t.state = "partial"
                t.message = (f"{len(left)} report{'s' if len(left) != 1 else ''} couldn't be copied yet "
                             "(unreadable, or the database refused it). Keep the tablet plugged in; "
                             "it tries again. If this stays, copy the reports off another way before wiping the tablet.")
            else:
                t.state, t.message = "ready", ""
            t.last_pull = now
            if added:
                log(f"{t.model} ({t.key}): {added} new report{'s' if added != 1 else ''} saved")
        except AdbError as e:
            t.state, t.message = "error", f"Couldn't read the tablet: {e}"
            log(f"{t.model} ({t.key}): {e}")
        except CouchError as e:
            t.state, t.message = "error", f"Couldn't save to the database: {e}"
            log(f"{t.model} ({t.key}): {e}")

    def status(self, now: int) -> dict:
        tablets = sorted(self.tablets.values(), key=lambda t: (not t.connected, -t.last_seen))
        return {
            "_id": STATUS_ID,
            "type": "usb",
            "updatedAt": now,
            "startedAt": self.started,
            "intervalS": int(HEARTBEAT_MS / 1000),
            "adbError": self.adb_error,
            "dashboardPort": self.dashboard[0] if self.dashboard else None,
            "tablets": [t.public() for t in tablets],
        }

    def publish(self, now: int) -> None:
        """Writes the status document when something changed, and once a minute regardless."""
        doc = self.status(now)
        same = {k: v for k, v in doc.items() if k != "updatedAt"}
        signature = json.dumps(same, sort_keys=True)
        if signature == self._published and now - self._published_at < HEARTBEAT_MS:
            return
        try:
            for _ in range(2):
                if self._rev is None:
                    current = self.couch.get(STATUS_ID)
                    self._rev = current.get("_rev") if current else None
                body = dict(doc, _rev=self._rev) if self._rev else doc
                code, res = self.couch.put(STATUS_ID, body)
                if code in (201, 202) and isinstance(res, dict):
                    self._rev = res.get("rev")
                    self._published, self._published_at = signature, now
                    return
                self._rev = None  # someone else wrote it; read the revision again
        except CouchError as e:
            log(f"status: {e}")

    def carry_over(self) -> None:
        """Keeps the tablets from the last run on the dashboard (as unplugged)."""
        try:
            doc = self.couch.get(STATUS_ID)
        except CouchError:
            return
        if not doc:
            return
        self._rev = doc.get("_rev")
        for row in doc.get("tablets") or []:
            if not isinstance(row, dict) or not row.get("key"):
                continue
            t = Tablet(str(row["key"]), str(row.get("model") or "Android tablet"), connected=False)
            t.state = str(row.get("state") or "ready")
            t.first_seen = int(row.get("firstSeen") or 0)
            t.last_seen = int(row.get("lastSeen") or 0)
            t.last_pull = row.get("lastPull")
            t.reports = int(row.get("reports") or 0)
            t.added = int(row.get("added") or 0)
            # Keyed by the hashed serial: a real serial replaces it when the tablet comes back.
            self.tablets[f"previous:{t.key}"] = t


def tunnel_plan(couch_url: str, local_port: Optional[int], tunnel_to: Optional[str]) -> Tuple[int, Optional[Tuple[str, int]]]:
    """Which port on this computer the tablets reach, and where (if anywhere) to forward it.

    The tablets' tunnel ends on this computer. CouchDB here: point it straight at
    CouchDB's port. CouchDB elsewhere (another container, another computer):
    forward a local port to it.
    """
    if tunnel_to:
        host, _, port = tunnel_to.rpartition(":")
        return local_port or TABLET_PORT, (host or "127.0.0.1", int(port))
    parts = urllib.parse.urlsplit(couch_url)
    host = parts.hostname or "localhost"
    port = parts.port or (443 if parts.scheme == "https" else 80)
    if parts.scheme != "http":
        return local_port or TABLET_PORT, None  # the app talks plain HTTP over the cable; it can't reach this one
    if host in ("localhost", "127.0.0.1", "::1"):
        if local_port in (None, port):
            return port, None
        return local_port, ("127.0.0.1", port)
    return local_port or TABLET_PORT, (host, port)


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Copy reports off tablets plugged in by USB into a self-hosted Resonance Scouting server.")
    p.add_argument("--couch", default=os.environ.get("COUCH_URL", "http://localhost:5984"), help="CouchDB address (default %(default)s)")
    p.add_argument("--db", default=os.environ.get("DB_NAME", "scouting"), help="database (default %(default)s)")
    p.add_argument("--adb", default=os.environ.get("ADB", "adb"), help="adb command (default %(default)s)")
    p.add_argument("--local-port", type=int, help="port on this computer the tablets' USB tunnel reaches (default: CouchDB's, or 5984)")
    p.add_argument("--tunnel-to", metavar="HOST:PORT", help="forward --local-port to CouchDB here (when CouchDB runs in another container or computer)")
    p.add_argument(
        "--dashboard-to",
        metavar="HOST:PORT",
        help="also tunnel the dashboard here, so a plugged-in phone or tablet opens it at http://localhost:<--dashboard-port>",
    )
    p.add_argument("--dashboard-port", type=int, default=8080, help="the dashboard's port on the device (default %(default)s)")
    p.add_argument("--once", action="store_true", help="check once and exit")
    args = p.parse_args(argv)

    couch = Couch(args.couch, args.db)
    adb = Adb(args.adb)
    local_port, tunnel_to = tunnel_plan(args.couch, args.local_port, args.tunnel_to)
    if tunnel_to:
        start_tunnel(local_port, tunnel_to)
    try:
        adb.start()
    except AdbError:
        pass  # the first check says what's wrong
    dashboard = None
    if args.dashboard_to:
        host, _, port = args.dashboard_to.rpartition(":")
        host = host or "127.0.0.1"
        if host in ("127.0.0.1", "localhost"):
            dashboard = (args.dashboard_port, int(port))  # served on this computer: the tunnel ends there
        else:
            # In another container: forward a free port here to it.
            dashboard = (args.dashboard_port, start_tunnel(0, (host, int(port))).getsockname()[1])
    sync = UsbSync(adb, couch, local_port, dashboard=dashboard)
    sync.carry_over()
    log(f"Watching for tablets on USB; saving to {couch.base}/{args.db}")
    while True:
        sync.tick()
        if args.once:
            return 0
        time.sleep(POLL_S)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)
