#!/usr/bin/env python3
"""frc-vision-scout as a second video engine beside Parallax, on a team's own GPU (experimental, off by default).

frc-vision-scout (https://github.com/jonathannorris/frc-vision-scout) reads a 2026 match video in a
fraction of Parallax's time, but only for broadcasts it knows, and it says so when it isn't sure. So
it goes first and Parallax stays the safety net: every match it doesn't mark as OK runs through
Parallax as before.

Three parts, all standard library:

- `Engine`: parallax_runner.py's side. Installs frc-vision-scout when an admin turns it on, passes
  the choice and the camera answers from the dashboard on, and reports what happened.
- the driver, `fvs_engine.py --video ... --out ...`: Parallax's live mode starts this once per match
  instead of its own pod_job.py, with the same arguments and the same result file. It either stores
  frc-vision-scout's result as a normal Parallax replay, or becomes pod_job.py.
- `fvs_engine.py --install`: downloads the pinned version and its models.

The camera: frc-vision-scout works out where the broadcast camera is by itself, and once in a while
gets it wrong in a way only a person sees. So the first match of an event only gives a picture with
the field's lines drawn on it, an admin says on the dashboard whether they fit, and matches use
frc-vision-scout from then on.

frc-vision-scout is AGPL-3.0 as a whole (it uses Ultralytics). It's installed from its own
repository and run as a separate program; none of it is part of Resonance.
"""
from __future__ import annotations

import argparse
import base64
import fcntl
import hashlib
import json
import os
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

REPO = "https://github.com/jonathannorris/frc-vision-scout"
#: The version our trial ran. Newer ones may change its files, so it moves with a Resonance release.
COMMIT = "a88f6546c8bf9572bcbeeeca3e30cc70a9eb0fc5"
MODELS = "jonathannorris/frc-vision-scout"
MODELS_REV = "334ace6f9c37a2e45edf46409ee85c22e9b68097"
#: The general image model its robot matcher builds on.
BACKBONE, BACKBONE_REV = "facebook/dinov2-base", "f9e44c814b77203eaa57a6bdbbd535f21ede1415"
#: AMD's PyTorch build. PyPI's, which frc-vision-scout's own lock file names, is for NVIDIA only.
ROCM_INDEX = "https://download.pytorch.org/whl/rocm10.0"
ROCM_TORCH = ("torch==2.15.0+rocm10.0", "torchvision==0.29.2+rocm10.0")
ROCM_CORE = "rocm-sdk-core==10.0.0"
#: Free disk space installing needs (GB): 11 installed, 7 downloaded, and room for matches.
DISK_GB = 25
#: The only settings of this computer frc-vision-scout sees: it never gets the team's keys.
PASSED = ("HOME", "USER", "LOGNAME", "LANG", "PATH", "LD_LIBRARY_PATH", "CUDA_VISIBLE_DEVICES", "SSL_CERT_FILE", "https_proxy",
          "http_proxy", "HTTPS_PROXY", "HTTP_PROXY")
PASSED_PREFIXES = ("HSA_", "HIP_", "ROCR_")

#: The runner's folder for this module, and Parallax's own per-match driver, for the driver process.
STATE_ENV = "RESONANCE_FVS"
POD_JOB_ENV = "RESONANCE_POD_JOB"
HOME_ENV = "RESONANCE_FVS_DIR"

#: frc-vision-scout only knows this game.
YEAR = "2026"
AUTO_S, TELEOP_S = 20.0, 140.0
#: How far the score bar's periods may be from the game's before its clock isn't believed.
AUTO_SLACK_S, TELEOP_SLACK_S = 3.0, 7.0
#: Replays hold ten frames a second, like Parallax's.
REPLAY_FPS = 10.0
#: An unseen robot's estimated position is used this long; after that it's unseen.
COAST_S = 1.0
#: A match that takes longer goes to Parallax.
MATCH_TIMEOUT_S = 30 * 60
#: How long a match waits for the one before it to leave the GPU (after a Stop and a new Start).
LOCK_WAIT_S = 40 * 60
#: After this many positions refused by people, or found unusable by frc-vision-scout, the event stays on Parallax.
MAX_CAMERA_TRIES = 4
#: A failed install is tried again after this.
INSTALL_RETRY_S = 3600.0
RECENT = 12
MATCH_RE = re.compile(r"^(20\d\d[a-z0-9]{1,24})_((?:qm\d{1,3})|(?:(?:ef|qf|sf|f)\d{1,2}m\d{1,2}))$")
TBA = "https://www.thebluealliance.com/api/v3"


class Refused(Exception):
    """This match goes to Parallax; the text says why, for the dashboard."""


def default_home() -> Path:
    return Path(os.environ.get(HOME_ENV) or Path.home() / ".local" / "share" / "frc-vision-scout")


def read_json(path: Path, default: Any = None) -> Any:
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return default


def write_json(path: Path, data: Any) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, indent=1)
    os.replace(tmp, path)


class Store:
    """The files the runner and the per-match driver share, under the runner's state folder.

    One writer each: the runner writes the choice and the answers, the driver everything else."""

    def __init__(self, root: Path):
        self.root = Path(root)
        self.choice = self.root / "choice.json"
        self.answers = self.root / "answers.json"
        self.install = self.root / "install.json"
        self.recent = self.root / "recent.json"
        self.pending = self.root / "pending"
        self.lock = self.root / "gpu.lock"
        self.logs = self.root / "logs"

    def event_path(self, event: str) -> Path:
        return self.root / "events" / f"{event}.json"

    def event(self, event: str) -> Dict[str, Any]:
        data = read_json(self.event_path(event), {})
        return data if isinstance(data, dict) else {}

    def enabled(self) -> bool:
        return (read_json(self.choice, {}) or {}).get("engine") == "fvs"

    def answer(self, fit: Optional[str]) -> Optional[Dict[str, Any]]:
        found = (read_json(self.answers, {}) or {}).get(fit or "")
        return found if isinstance(found, dict) else None

    def refused_before(self, match: str) -> bool:
        return any(isinstance(r, dict) and r.get("match") == match and r.get("engine") == "parallax"
                   for r in read_json(self.recent, []) or [])

    def did(self, match: str) -> bool:
        return any(isinstance(r, dict) and r.get("match") == match and r.get("engine") == "fvs" for r in read_json(self.recent, []) or [])

    def note(self, match: str, engine: str, seconds: Optional[float], reason: Optional[str], now: float) -> None:
        rows = [r for r in read_json(self.recent, []) or [] if isinstance(r, dict) and r.get("match") != match]
        rows.append({"match": match, "engine": engine, "seconds": round(seconds) if seconds else None,
                     "reason": reason[:200] if reason else None, "at": int(now * 1000)})
        write_json(self.recent, rows[-200:])


def clean_env(home: Path) -> Dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k in PASSED or k.startswith(PASSED_PREFIXES)}
    env.setdefault("LANG", "C.UTF-8")
    # /tmp is often memory; its own caches keep Parallax's untouched.
    tmp, cache = home / "tmp", home / "cache"
    for d in (tmp, cache):
        d.mkdir(parents=True, exist_ok=True)
    env.update(TMPDIR=str(tmp), XDG_CACHE_HOME=str(cache), HF_HOME=str(home / "hf"), MPLCONFIGDIR=str(cache / "mpl"),
               YOLO_CONFIG_DIR=str(cache / "yolo"), MIOPEN_USER_DB_PATH=str(cache / "miopen-db"),
               MIOPEN_CUSTOM_CACHE_DIR=str(cache / "miopen-cache"), AMD_COMGR_CACHE_DIR=str(cache / "comgr"),
               PYTHONUNBUFFERED="1", PYTHONDONTWRITEBYTECODE="1")
    return env


def installed(home: Path) -> bool:
    return (read_json(home / "resonance-installed.json", {}) or {}).get("commit") == COMMIT


# ---------------------------------------------------------------------------------------------------------------
# frc-vision-scout's export -> a Parallax replay
# ---------------------------------------------------------------------------------------------------------------
def check_export(meta: Dict[str, Any], frames: Dict[str, Any], teams: Dict[str, List[str]]) -> None:
    """Raises Refused unless the export has a believable clock and names all six robots as this match's teams."""
    ev, fps = meta.get("events") or {}, float(frames.get("fps") or meta.get("fps") or 0)
    marks = [ev.get(k) for k in ("match_start", "auto_end", "teleop_start", "match_end")]
    if fps <= 0 or any(not isinstance(m, (int, float)) for m in marks):
        raise Refused("the match clock couldn't be read")
    start, auto_end, teleop, end = marks
    if abs((auto_end - start) / fps - AUTO_S) > AUTO_SLACK_S or abs((end - teleop) / fps - TELEOP_S) > TELEOP_SLACK_S:
        raise Refused("the match clock doesn't add up")
    robots = meta.get("robots") or {}
    for side in ("red", "blue"):
        named = sorted(str(r.get("team") or "") for r in robots.values() if r.get("alliance") == side)
        if named != sorted(teams[side]):
            raise Refused(f"the {side} robots couldn't all be named")
    doubtful = sorted(str(r.get("team")) for r in robots.values() if r.get("doubtful"))
    if doubtful:
        raise Refused(f"it isn't sure which robot is {' and '.join(doubtful)}")


def replay_frames(meta: Dict[str, Any], frames: Dict[str, Any], native_fps: float) -> List[Dict[str, Any]]:
    """The replay's frames, ten a second. Positions frc-vision-scout only estimated count for a second, and a robot
    it lost the name of is there without one, so Parallax's metrics treat both the way they treat its own."""
    fps = float(frames["fps"])
    step = native_fps / fps
    first, last = int(frames["tracks_f0"]), int(frames["tracks_f1"])
    final = meta.get("final") or {}
    scores = {"blue": int(final.get("blue_score") or 0), "red": int(final.get("red_score") or 0)}
    stride = fps / REPLAY_FPS
    slots = []
    for slot, track in sorted((frames.get("tracks") or {}).items()):
        robot = (meta.get("robots") or {}).get(slot) or {}
        slots.append((slot, robot.get("alliance"), str(robot.get("team") or "") or None, track))
    out: List[Dict[str, Any]] = []
    unseen = {slot: COAST_S + 1 for slot, *_ in slots}  # seconds since it was last seen; never yet
    n, prev = 0, first - 1
    while True:
        f = first + int(round(n * stride))
        if f > last:
            break
        robots = []
        for slot, alliance, team, t in slots:
            # The frames skipped over count too: seen in any of them is seen a moment ago.
            seen = "".join(t["pos_state"][max(0, prev + 1 - first):f - first + 1])
            if seen[-1:] in ("d", "v"):
                unseen[slot] = 0.0
            else:
                unseen[slot] = (f - prev) / fps + (0.0 if "d" in seen or "v" in seen else unseen[slot])
            k = f - first
            x, y = t["x"][k], t["y"][k]
            if x is None or y is None or seen[-1:] in ("", "-") or unseen[slot] > COAST_S:
                continue
            sure = t["id_state"][k]
            robots.append({"slot": slot, "alliance": alliance, "team_number": team if sure in ("C", "P") else None,
                           "confirmed": sure == "C", "field_pos": [float(x), float(y)],
                           "state": "coasting" if unseen[slot] else "visible", "tracker_prob": None, "det_conf": None})
        out.append({"frame_num": int(round(f * step)), "scores": scores, "robots": robots, "i": n, "t": round(n / REPLAY_FPS, 2)})
        prev = f
        n += 1
    return out


def replay_summary(meta: Dict[str, Any], native_fps: float, seconds: float, count: int) -> Dict[str, Any]:
    ev, final = meta["events"], meta.get("final") or {}
    step = native_fps / float(meta["fps"])

    def period(label: str, mark: str, length: float) -> Dict[str, Any]:
        # The frame the clock starts is known, so the end follows from the game's own length.
        start = int(round(ev[mark] * step))
        return {"label": label, "start_frame": start, "end_frame": start + int(round(length * native_fps)),
                "start_seconds": int(length), "end_seconds": 0, "true_start_frame": start, "start_method": "frc-vision-scout"}

    return {"periods": [period("auto", "match_start", AUTO_S), period("teleop", "teleop_start", TELEOP_S)],
            "blue_score": int(final.get("blue_score") or 0), "red_score": int(final.get("red_score") or 0),
            "processing_sec": round(seconds, 1), "timings": {"total": round(seconds, 1)}, "fps": REPLAY_FPS,
            "frame_count": count, "duration_sec": round(count / REPLAY_FPS, 1), "engine": "frc-vision-scout",
            # Parallax treats a replay without this as an old one with less reliable names.
            "window_labels": {"source": "frc-vision-scout", "version": COMMIT[:7]}, "stopped": False,
            "degradation_warnings": []}


def thumbnail(video: str, at_s: float, target: Path) -> None:
    """A frame from the match for Parallax's list of replays. If that fails, the replay only lacks its picture."""
    try:
        subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-ss", f"{at_s:.1f}", "-i", str(video), "-frames:v", "1",
                        "-vf", "scale=640:-2", "-y", str(target)], stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        pass


def store_replay(app: Path, *, match: str, event: str, video: str, teams: Dict[str, List[str]], meta: Dict[str, Any],
                 frames: Dict[str, Any], native_fps: float, seconds: float, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Saves the export the way Parallax saves its own replays: meta.json, then the database row, or neither."""
    rows = replay_frames(meta, frames, native_fps)
    summary = replay_summary(meta, native_fps, seconds, len(rows))
    rid = str(uuid.uuid4())
    replays = Path(app) / "web" / "replays"
    folder = replays / rid
    source = Path(video).resolve()
    shown = f"video{source.suffix.lower() or '.mp4'}"
    level = re.match(r"[a-z]+", match.split("_", 1)[1])
    row = {
        "id": rid, "created_at": (now or datetime.now()).isoformat(timespec="seconds"), "label": f"{match} (frc-vision-scout)",
        "event_key": event, "match_key": match, "comp_level": level.group(0) if level else None,
        "blue_score": summary["blue_score"], "red_score": summary["red_score"],
        "blue_teams": json.dumps(teams["blue"]), "red_teams": json.dumps(teams["red"]),
        # The match video itself plays in Parallax's app; frc-vision-scout draws no overlay on it. It has to be in the
        # replay's own folder: deleting a replay there deletes the whole folder its video_path is in.
        "video_path": str(folder / shown), "source_video_path": str(video), "meta_path": str(folder / "meta.json"),
        "thumb_path": str(folder / "thumb.jpg"), "fps": REPLAY_FPS, "frame_count": len(rows),
        "duration_sec": summary["duration_sec"], "status": "complete", "processing_sec": round(seconds, 1),
        "timings": json.dumps(summary["timings"]),
    }
    db = Path(app) / "frc_scorer.db"
    con = sqlite3.connect(f"file:{db}?mode=rw", uri=True, timeout=60)
    staged = replays / f".fvs-{rid}.tmp"
    try:
        staged.mkdir(parents=True)
        (staged / "meta.json").write_text(json.dumps({"summary": summary, "frames": rows, "events": []}))
        try:
            os.link(source, staged / shown)
        except OSError:  # another disk: deleting a link there doesn't touch the video either
            (staged / shown).symlink_to(source)
        thumbnail(video, summary["periods"][1]["start_frame"] / native_fps + 30, staged / "thumb.jpg")
        con.execute("BEGIN IMMEDIATE")
        have = {c[1] for c in con.execute("PRAGMA table_info(replays)")}
        row = {k: v for k, v in row.items() if k in have}
        con.execute(f"INSERT INTO replays ({', '.join(row)}) VALUES ({', '.join('?' * len(row))})", list(row.values()))
        os.replace(staged, folder)
        con.commit()
    except BaseException:
        con.rollback()
        shutil.rmtree(staged, ignore_errors=True)
        shutil.rmtree(folder, ignore_errors=True)
        raise
    finally:
        con.close()
    return row


# ---------------------------------------------------------------------------------------------------------------
# One match (the driver Parallax's live mode starts)
# ---------------------------------------------------------------------------------------------------------------
def dotenv(path: Path, key: str) -> str:
    try:
        lines = Path(path).read_text().splitlines()
    except OSError:
        return ""
    for line in lines:
        k, sep, v = line.strip().removeprefix("export ").partition("=")
        if sep and k.strip() == key:
            return v.strip().strip("'\"")
    return ""


def schedule(event: str, key: str, request: Callable[..., Any] = urllib.request.urlopen) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    """The event and its matches from The Blue Alliance."""
    if not key:
        raise Refused("there's no Blue Alliance key to look up its teams")
    found = []
    for path, kind in ((f"event/{event}", dict), (f"event/{event}/matches", list)):
        req = urllib.request.Request(f"{TBA}/{path}", headers={"X-TBA-Auth-Key": key, "User-Agent": "resonance-runner"})
        try:
            with request(req, timeout=30) as r:
                data = json.loads(r.read())
        except (OSError, ValueError) as e:
            raise Refused(f"The Blue Alliance didn't give its teams ({e})") from e
        found.append(data if isinstance(data, kind) else kind())
    return found[0], found[1]


def match_teams(matches: List[Dict[str, Any]], match: str) -> Dict[str, List[str]]:
    row = next((m for m in matches if isinstance(m, dict) and m.get("key") == match), None)
    teams = {side: [str(t).removeprefix("frc") for t in (((row or {}).get("alliances") or {}).get(side) or {}).get("team_keys") or []]
             for side in ("red", "blue")}
    if any(len(t) != 3 or not all(x.isdigit() for x in t) for t in teams.values()):
        raise Refused("The Blue Alliance doesn't list six numbered teams for it")
    return teams


class Scout:
    """frc-vision-scout's checkout and one event's folder in it: input files, its batch command, its results."""

    def __init__(self, home: Path, event: str, log: Path, run: Callable[..., Any] = subprocess.run):
        self.home, self.event, self.log, self.run = Path(home), event, Path(log), run
        self.root = self.home / "events" / event
        self.out, self.work = self.root / "out", self.root / "work"
        self.dash, self.videos = self.root / "dash", self.root / "videos"

    def python(self) -> str:
        return str(self.home / "venv" / "bin" / "python")

    def env(self) -> Dict[str, str]:
        # Offline: prepare() writes the schedule, so nothing here needs the internet.
        return dict(clean_env(self.home), FRC_OUT_DIR=str(self.out), FRC_WORK_DIR=str(self.work), FRC_DASH_DIR=str(self.dash),
                    FRC_VIDEO_DIR=str(self.videos), HF_HUB_OFFLINE="1", FRC_INCLUDE_OFFSEASON="1",
                    FRC_DETECT_DEVICE="cuda:0", FRC_DETECT_LAYOUT_WEIGHTS="require", FRC_ONE_PASS="1", FRC_KEEP_SIGHTINGS="1",
                    FRC_KEEP_CROPS="1", FRC_IDENTITY_ENDVIEW="1")

    def prepare(self, match: str, video: str, teams: Dict[str, List[str]], event: Dict[str, Any], matches: List[Dict[str, Any]]) -> None:
        self.clean(match)
        for d in (self.out, self.work, self.dash, self.videos):
            d.mkdir(parents=True, exist_ok=True)
        if not (self.work / "models").is_symlink():
            (self.work / "models").symlink_to(self.home / "weights")
        ext = Path(video).suffix.lower()
        (self.videos / f"{match}{ext if ext in ('.mp4', '.webm', '.mkv', '.mov') else '.mp4'}").symlink_to(Path(video).resolve())
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        tba = self.home / "repo" / "data" / "tba"
        for name, path, data in ((f"event__{self.event}", f"event/{self.event}", event),
                                 (f"event__{self.event}__matches", f"event/{self.event}/matches", matches)):
            write_json(tba / f"{name}.json", {"path": path, "fetched_at": now, "checked_at": now, "data": data})
        write_json(self.out / match / "match.json", {
            "event_key": self.event, "tba_match_key": match, "teams": {s: [int(t) for t in teams[s]] for s in ("red", "blue")}})

    def batch(self, *args: str, timeout: float = MATCH_TIMEOUT_S) -> None:
        self.log.parent.mkdir(parents=True, exist_ok=True)
        with open(self.log, "a", encoding="utf-8") as f:
            f.write(f"\n=== {datetime.now().isoformat(timespec='seconds')} batch {' '.join(args)}\n")
            f.flush()
            proc = subprocess.Popen([self.python(), "-m", "frc_vision_scout.batch", *args], cwd=str(self.home / "repo"), env=self.env(),
                                    stdin=subprocess.DEVNULL, stdout=f, stderr=subprocess.STDOUT, start_new_session=True)
            try:
                code = proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                raise Refused(f"it took more than {timeout / 60:.0f} minutes") from None
            finally:
                # Its worker processes too: the GPU has to be free for whatever runs next.
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass
                proc.wait()
        if code:
            raise Refused(f"it stopped with an error (exit code {code})")

    def status(self, match: str) -> Dict[str, Any]:
        return read_json(self.out / match / "status.json", {}) or {}

    def own_fit(self, match: str) -> bool:
        """The match has a camera position of its own, not one taken over from another match."""
        fit = read_json(self.out / match / "calibration.json")
        return isinstance(fit, dict) and not fit.get("reused_from") and (self.out / match / "reference_field.png").exists()

    def export(self, match: str) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        folder = self.dash / match
        meta, frames = read_json(folder / "meta.json"), read_json(folder / "frames.json")
        if not isinstance(meta, dict) or not isinstance(frames, dict) or not frames.get("tracks"):
            raise Refused("it gave no result")
        return meta, frames

    def overlay(self, match: str, target: Path) -> bool:
        """The camera check's picture, small enough to send to the dashboard."""
        code = ("import cv2,sys\nimg=cv2.imread(sys.argv[1])\nh,w=img.shape[:2]\ns=min(1,1920/w)\n"
                "img=cv2.resize(img,(int(w*s),int(h*s)),interpolation=cv2.INTER_AREA)\n"
                "sys.exit(0 if cv2.imwrite(sys.argv[2],img,[cv2.IMWRITE_JPEG_QUALITY,72]) else 1)")
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            res = self.run([self.python(), "-c", code, str(self.out / match / "calibration_overlay.png"), str(target)],
                           env=self.env(), capture_output=True, timeout=120)
        except (OSError, subprocess.SubprocessError):
            return False
        return res.returncode == 0 and target.exists()

    def clean(self, match: str) -> None:
        """A match's own files; its photos in the event's library stay, for naming later matches."""
        for folder in (self.work, self.dash, self.out):
            shutil.rmtree(folder / match, ignore_errors=True)
        for video in self.videos.glob(f"{match}.*"):
            video.unlink(missing_ok=True)


class Cameras:
    """An event's camera positions: found by frc-vision-scout, used once a person has said they fit.

    A position waiting for its answer is kept outside frc-vision-scout's folder, because it would
    otherwise reuse it for the next match."""

    def __init__(self, store: Store, scout: Scout, clock: Callable[[], float] = time.time):
        self.store, self.scout, self.event, self.clock = store, scout, scout.event, clock
        self.state = store.event(self.event)

    def save(self) -> None:
        write_json(self.store.event_path(self.event), self.state)

    def settle(self) -> None:
        """Takes in an answer given since the last match."""
        fit = self.state.get("pending")
        answer = self.store.answer((fit or {}).get("fit"))
        if not fit or not answer:
            return
        folder = self.store.pending / fit["match"]
        if answer.get("approve") is True and folder.is_dir():
            target = self.scout.out / fit["match"]
            shutil.rmtree(target, ignore_errors=True)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(folder), str(target))
            try:
                self.scout.batch("approve-calibration", fit["match"], "--accept-alone", "--by", "a Resonance team admin", timeout=300)
                record = read_json(target / "calibration_batch.json", {}) or {}
                if record.get("approved") is not True:
                    raise Refused("the approved camera position couldn't be saved")
            except Refused:
                # Back to waiting, so it isn't used unapproved. The answer stays, and the next match tries again.
                shutil.move(str(target), str(folder))
                raise
            self.state.setdefault("approved", []).append(fit["match"])
        else:
            shutil.rmtree(folder, ignore_errors=True)
            self.state["tries"] = int(self.state.get("tries") or 0) + 1
        self.state["pending"] = None
        self.save()

    def approved(self) -> bool:
        return any(self.scout.own_fit(m) for m in self.state.get("approved") or [])

    def propose(self, match: str) -> str:
        """Finds the camera's position in a match that's going to Parallax anyway. Returns why it is."""
        if self.state.get("pending"):
            return "someone has to check the camera position first"
        if int(self.state.get("tries") or 0) >= MAX_CAMERA_TRIES:
            return "its camera position couldn't be worked out for this event"
        try:
            self.scout.batch("run", "--workers", "3", "--until", "calibration", "--matches", match)
            why = None if self.scout.own_fit(match) else self.reason(match)
        except Refused as e:
            why = str(e)
        if why:
            self.state["tries"] = int(self.state.get("tries") or 0) + 1
            self.save()
            return why
        fit = f"{match}-{int(self.clock())}"
        if not self.scout.overlay(match, self.store.root / "pictures" / f"{fit}.jpg"):
            return "the picture for the camera check couldn't be made"
        folder = self.store.pending / match
        shutil.rmtree(folder, ignore_errors=True)
        folder.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(self.scout.out / match), str(folder))
        self.state["pending"] = {"fit": fit, "match": match, "at": int(self.clock() * 1000)}
        self.save()
        return "someone has to check the camera position first"

    def reason(self, match: str) -> str:
        return refusal(self.scout.status(match))


def refusal(status: Dict[str, Any]) -> str:
    """frc-vision-scout's verdict in the dashboard's words."""
    verdict = str(status.get("verdict") or "no verdict")
    known = {"layout_unsupported": "it doesn't know this broadcast's layout", "no_bar": "it couldn't read the score bar",
             "needs_calibration": "it couldn't place the camera", "needs_calibration_review": "someone has to check the camera position first",
             "needs_identity_check": "it isn't sure which robot is which", "ok_no_identity": "it couldn't name the robots"}
    if verdict in known:
        return known[verdict]
    kind, _, stage = verdict.partition(":")
    return f"it {'failed' if kind == 'failed' else 'stopped'} at {stage or 'an unknown step'}" if stage else f"its verdict was {verdict}"


def accept(status: Dict[str, Any]) -> None:
    """Raises Refused unless frc-vision-scout called the match OK, names included."""
    if status.get("verdict") not in ("ok", "ok_auto_identity", "ok_matcher_identity"):
        raise Refused(refusal(status))
    bar = (status.get("info") or {}).get("overlay") or {}
    if "DISAGREES" in str(bar.get("teams_check") or ""):
        raise Refused("the teams on the score bar aren't the scheduled ones")
    if bar.get("video_gaps"):
        raise Refused("the video skips part of the match")


def native_fps(status: Dict[str, Any]) -> float:
    """The video file's own frame rate, which Parallax counts frames in. The export has the rate it was analysed at."""
    video = (status.get("info") or {}).get("video") or {}
    try:
        fps = float(video.get("native_fps") or 0)
    except (TypeError, ValueError):
        fps = 0.0
    if not 20 <= fps <= 121:
        raise Refused("its video's frame rate couldn't be read")
    return fps


def analyse(a: argparse.Namespace, store: Store, scout: Scout, say: Callable[[str], None],
            get_schedule: Callable[..., Any] = schedule) -> Dict[str, Any]:
    """One match with frc-vision-scout, stored as a replay. Raises Refused when it's Parallax's."""
    started = time.time()
    match = a.match_key
    m = MATCH_RE.match(match)
    if not m or not match.startswith(YEAR):
        raise Refused(f"it only knows the {YEAR} game")
    if not installed(scout.home):
        raise Refused("it isn't installed yet")
    app = Path(a.app_dir)
    event = m.group(1)
    about, matches = get_schedule(event, os.environ.get("TBA_API_KEY") or dotenv(app / ".env", "TBA_API_KEY"))
    teams = match_teams(matches, match)
    cams = Cameras(store, scout)
    cams.settle()
    fits = cams.state.get("approved") or []
    if match in fits:
        raise Refused("the camera position came from this match")  # running it again would clear the approved position
    scout.prepare(match, a.video, teams, about, matches)
    try:
        if not cams.approved():
            say("Working out the camera position")
            raise Refused(cams.propose(match))
        say("Analysing with frc-vision-scout")
        scout.batch("run", "--identity", "--workers", "3", "--no-auto-calibration", "--matches", match)
        status = scout.status(match)
        if status.get("verdict") == "needs_calibration":
            # The camera moved, or this match shows a different one: find the new position, for the matches after this.
            say("The camera moved: working out its position")
            scout.prepare(match, a.video, teams, about, matches)
            raise Refused(f"the camera isn't where it was, and {cams.propose(match)}")
        accept(status)
        meta, frames = scout.export(match)
        check_export(meta, frames, teams)
        say("Saving the result")
        return store_replay(app, match=match, event=event, video=a.video, teams=teams, meta=meta, frames=frames,
                            native_fps=native_fps(status), seconds=time.time() - started)
    finally:
        scout.clean(match)


def acquire(path: Path, wait_s: float, say: Callable[[str], None], sleep: Callable[[float], None] = time.sleep) -> Any:
    """One match on the GPU at a time. Parallax's app can't see frc-vision-scout working, so a match started right
    after a Stop would otherwise run beside the one that's finishing."""
    path.parent.mkdir(parents=True, exist_ok=True)
    f = open(path, "a")
    deadline = time.monotonic() + wait_s
    while True:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return f
        except BlockingIOError:
            if time.monotonic() > deadline:
                raise Refused("the match before it never finished") from None
            say("Waiting for the match before it")
            sleep(5)


def drive(argv: List[str], execv: Callable[[str, List[str]], Any] = os.execv) -> int:
    """Parallax's per-match driver contract: write progress to --out, end with "done" and the replay's id. Whenever
    this isn't a match for frc-vision-scout, the process becomes Parallax's pod_job.py with the same arguments."""
    p = argparse.ArgumentParser()
    for name in ("--video", "--match-key", "--event", "--out", "--app-dir"):
        p.add_argument(name, required=True)
    p.add_argument("--label", default="")
    a, _ = p.parse_known_args(argv)
    store = Store(Path(os.environ[STATE_ENV]))
    out, started = Path(a.out), time.time()
    base = {"label": a.label, "match_key": a.match_key, "pid": os.getpid(), "started_at": started, "engine": "frc-vision-scout"}

    def write(**kw: Any) -> None:
        base.update(kw, updated_at=time.time())
        write_json(out, base)

    def say(message: str) -> None:
        print(message, flush=True)
        write(status="fvs", message=message)

    def parallax() -> Any:
        return execv(sys.executable, [sys.executable, os.environ[POD_JOB_ENV], *argv])

    lock, reason = None, None
    try:
        write(status="starting", message="Starting")
        lock = acquire(store.lock, LOCK_WAIT_S, say)
        # A second try means Parallax failed the match. frc-vision-scout already said no to it.
        again = not a.label.endswith(".a1") and store.refused_before(a.match_key)
        if store.enabled() and not again:
            if "@r" in a.label and store.did(a.match_key):
                # parallax_runner.add_rechecks: asking the same program again would give the same answer.
                raise Refused("it did this match last time, and someone asked for another look")
            scout = Scout(default_home(), a.match_key.split("_", 1)[0], store.logs / f"{a.match_key}.log")
            row = analyse(a, store, scout, say)
            wall = time.time() - started
            store.note(a.match_key, "fvs", wall, None, time.time())
            write(status="done", progress=100, message="Done", job_id=row["id"], wall_job_s=round(wall, 1), wall_final_s=round(wall, 1),
                  replay={k: row.get(k) for k in ("id", "match_key", "event_key", "created_at", "blue_teams", "red_teams", "status")})
            lock.close()
            return 0
    except Refused as e:
        reason = str(e)
    except Exception as e:  # noqa: BLE001  whatever went wrong, the match still gets analysed
        print(f"{type(e).__name__}: {e}", flush=True)  # for this match's log; the dashboard gets plain words
        reason = "frc-vision-scout couldn't be run on this computer"
    if reason:
        print(f"{a.match_key} goes to Parallax: {reason}", flush=True)
        try:
            store.note(a.match_key, "parallax", None, reason, time.time())
        except OSError:
            pass
    if lock is not None:
        os.set_inheritable(lock.fileno(), True)  # Parallax's driver holds it until the match is done
    try:
        return parallax() or 0
    finally:  # only when it couldn't become Parallax's driver
        if lock is not None:
            lock.close()


# ---------------------------------------------------------------------------------------------------------------
# Installing
# ---------------------------------------------------------------------------------------------------------------
def verify_sums(folder: Path) -> List[str]:
    """Files that don't match the SHA256SUMS published with the models (missing ones included)."""
    bad = []
    for line in (folder / "SHA256SUMS").read_text().splitlines():
        want, _, name = line.strip().partition(" ")
        name = name.strip().lstrip("*").removeprefix("./")
        if not name or name.startswith("#"):
            continue
        h = hashlib.sha256()
        try:
            with open(folder / name, "rb") as f:
                for block in iter(lambda: f.read(1 << 20), b""):
                    h.update(block)
        except OSError:
            bad.append(name)
            continue
        if h.hexdigest() != want:
            bad.append(name)
    return bad


def gpu_kind(run: Callable[..., Any] = subprocess.run) -> Optional[str]:
    """"nvidia", "amd" or None. Under WSL, an AMD card shows as /dev/dxg with ROCm installed."""
    for smi in ("nvidia-smi", "/usr/lib/wsl/lib/nvidia-smi"):
        try:
            if run([smi, "-L"], capture_output=True, timeout=30).returncode == 0:
                return "nvidia"
        except (OSError, subprocess.SubprocessError):
            pass
    return "amd" if Path("/opt/rocm").exists() and (Path("/dev/kfd").exists() or Path("/dev/dxg").exists()) else None


def requirements(export: str, amd: bool) -> str:
    """frc-vision-scout's locked packages from `uv export`. For AMD without PyTorch and NVIDIA's libraries, which come first and separately."""
    skip = re.compile(r"^(torch|torchvision|nvidia|cuda|triton|cudnn)")
    lines = [x for x in export.splitlines() if x and x[0] not in "# " and not (amd and skip.match(x))]
    return "\n".join(lines) + "\n"


def install(home: Path, store: Store, run: Callable[..., Any] = subprocess.run, kind: Callable[[], Optional[str]] = gpu_kind) -> int:
    """The commands our trial used. Safe to run again: what's downloaded is reused, and it only counts as
    installed once the models match their checksums and PyTorch has used the GPU."""
    home, repo, venv = Path(home), Path(home) / "repo", Path(home) / "venv"
    py = str(venv / "bin" / "python")
    pypi = ("--index-url", "https://pypi.org/simple")

    def say(message: str, state: str = "installing") -> None:
        print(f"{datetime.now().isoformat(timespec='seconds')} {message}", flush=True)
        write_json(store.install, {"state": state, "message": message, "at": int(time.time() * 1000)})

    try:
        home.mkdir(parents=True, exist_ok=True)
        gpu = kind()
        if not gpu:
            raise Refused("No NVIDIA or AMD GPU was found on this computer.")
        free = shutil.disk_usage(home).free / 1e9
        if free < DISK_GB:
            raise Refused(f"It needs {DISK_GB} GB of free disk space, and there's {free:.0f} GB.")
        uv = shutil.which("uv") or str(Path.home() / ".local" / "bin" / "uv")
        if not Path(uv).exists():
            raise Refused("uv isn't installed. Run the computer's setup again.")
        env = clean_env(home)

        def sh(*argv: str, cwd: Path = home) -> None:
            print("$ " + " ".join(argv), flush=True)
            if run(list(argv), cwd=str(cwd), env=env, stdin=subprocess.DEVNULL, timeout=2 * 3600).returncode:
                log = store.logs / "install.log"  # not there when --install is run by hand
                raise Refused(f"{Path(argv[0]).name} {argv[1]} failed." + (f" The log is {log}." if log.exists() else ""))

        say("Downloading frc-vision-scout")
        if not (repo / ".git").exists():
            shutil.rmtree(repo, ignore_errors=True)
            sh("git", "init", "--quiet", str(repo))
        sh("git", "fetch", "--quiet", "--depth", "1", REPO, COMMIT, cwd=repo)
        sh("git", "checkout", "--quiet", "--force", COMMIT, cwd=repo)
        say("Downloading PyTorch (several GB)")
        sh(uv, "venv", "--quiet", "--clear", "-p", "3.12", str(venv))
        if gpu == "amd":
            # uv refuses this one package; pip doesn't. It goes first, so uv finds it there when PyTorch asks for it.
            sh(uv, "pip", "install", "-p", py, "pip", *pypi)
            sh(py, "-m", "pip", "install", "--no-deps", "--no-cache-dir", ROCM_CORE, "--index-url", ROCM_INDEX)
            sh(uv, "pip", "install", "-p", py, *ROCM_TORCH, "--index-url", ROCM_INDEX)
        res = run([uv, "export", "--frozen", "--extra", "identity", "--no-hashes", "--no-emit-project"], cwd=str(repo), env=env,
                  capture_output=True, text=True, timeout=600)
        if res.returncode:
            raise Refused(f"Its list of packages couldn't be read. {(res.stderr or '')[-200:]}")
        wanted = home / "requirements.txt"
        wanted.write_text(requirements(res.stdout, gpu == "amd"))
        say("Installing its packages")
        sh(uv, "pip", "install", "-p", py, "--no-deps", "-r", str(wanted), *pypi)
        sh(uv, "pip", "install", "-p", py, "--no-deps", "-e", str(repo), *pypi)
        say("Downloading its models")
        sh(py, "-c", "import sys\nfrom huggingface_hub import snapshot_download as get\n"
           "get(sys.argv[1], revision=sys.argv[2], local_dir=sys.argv[3])\n"
           "path = get(sys.argv[4], revision=sys.argv[5], allow_patterns=['*.json', '*.txt', 'model.safetensors'])\n"
           # It loads the model by name, offline, which looks for what `main` was.
           "import pathlib\nref = pathlib.Path(path).parents[1] / 'refs' / 'main'\nref.parent.mkdir(exist_ok=True)\n"
           "ref.write_text(sys.argv[5])", MODELS, MODELS_REV, str(home / "weights"), BACKBONE, BACKBONE_REV)
        bad = verify_sums(home / "weights")
        if bad:
            shutil.rmtree(home / "weights", ignore_errors=True)
            raise Refused(f"These downloaded models don't match their checksums: {', '.join(bad[:3])}.")
        say("Checking the GPU")
        sh(py, "-c", "import torch\nassert torch.cuda.is_available(), 'no GPU'\nx = torch.ones(64, 64, device='cuda')\n"
           "assert float((x @ x).sum()) == 64 ** 3\nimport cv2, transformers, ultralytics, frc_vision_scout.batch")
        write_json(home / "resonance-installed.json", {"commit": COMMIT, "models": MODELS_REV, "gpu": gpu, "at": int(time.time() * 1000)})
        say("Installed", "ready")
        return 0
    except (Refused, OSError, subprocess.SubprocessError) as e:
        say(str(e), "failed")
        return 1


# ---------------------------------------------------------------------------------------------------------------
# The runner's side
# ---------------------------------------------------------------------------------------------------------------
class Engine:
    """What parallax_runner.py does with this file: the choice, the install, the camera check and the report."""

    def __init__(self, state_dir: Path, parallax_dir: Path, *, home: Optional[Path] = None, log: Callable[[str], None] = print,
                 clock: Callable[[], float] = time.time, popen: Callable[..., Any] = subprocess.Popen):
        self.store = Store(Path(state_dir).resolve() / "fvs")
        self.parallax, self.home = Path(parallax_dir), Path(home or default_home())
        self.log, self.clock, self.popen = log, clock, popen
        self.proc: Any = None
        self.retry_at = 0.0
        self.published: Optional[str] = None
        self.checked_old = False

    def env(self) -> Dict[str, str]:
        """For the live process, which starts this file for each match."""
        return {STATE_ENV: str(self.store.root), HOME_ENV: str(self.home),
                POD_JOB_ENV: str((self.parallax / "deploy" / "runpod" / "pod_job.py").resolve())}

    def control(self, doc: Optional[Dict[str, Any]]) -> None:
        """The dashboard's choice and camera answer, from the runner's control document."""
        doc = doc or {}
        choice = doc.get("engine")
        choice = choice if isinstance(choice, dict) else {}
        wanted = "fvs" if choice.get("choice") == "fvs" else "parallax"
        if (read_json(self.store.choice, {}) or {}).get("engine", "parallax") != wanted:
            write_json(self.store.choice, {"engine": wanted})
            self.retry_at = 0.0
            by = str(choice.get("requestedBy") or "someone")
            self.log(f"{by} chose {'frc-vision-scout, with Parallax as the fallback' if wanted == 'fvs' else 'Parallax'}")
        camera = doc.get("camera")
        if isinstance(camera, dict) and isinstance(camera.get("fit"), str) and isinstance(camera.get("approve"), bool):
            answers = read_json(self.store.answers, {}) or {}
            if camera["fit"] not in answers:
                answers[camera["fit"]] = {"approve": camera["approve"], "at": int(self.clock() * 1000)}
                write_json(self.store.answers, dict(list(answers.items())[-50:]))
                self.log(f"camera position {camera['fit']} {'approved' if camera['approve'] else 'rejected'} by "
                         f"{camera.get('requestedBy') or 'someone'}")

    def tick(self) -> None:
        """Installs it once it's wanted. Matches run through Parallax until it's there."""
        if self.proc is not None:
            if self.proc.poll() is None:
                return
            self.proc = None
            state = read_json(self.store.install, {}) or {}
            self.log(f"installing frc-vision-scout: {state.get('message') or 'stopped without saying why'}")
            if not installed(self.home):
                self.retry_at = self.clock() + INSTALL_RETRY_S
        if not self.store.enabled() or installed(self.home) or self.clock() < self.retry_at:
            return
        self.store.logs.mkdir(parents=True, exist_ok=True)
        self.log("installing frc-vision-scout in the background")
        write_json(self.store.install, {"state": "installing", "message": "Starting", "at": int(self.clock() * 1000)})
        with open(self.store.logs / "install.log", "a") as f:
            self.proc = self.popen([sys.executable, str(Path(__file__).resolve()), "--install"], env={**os.environ, **self.env()},
                                   stdin=subprocess.DEVNULL, stdout=f, stderr=subprocess.STDOUT, start_new_session=True)

    def shutdown(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
            except (ProcessLookupError, PermissionError, OSError):
                pass

    def waiting(self, event: Optional[str]) -> Optional[Dict[str, Any]]:
        """The camera position an admin still has to look at."""
        pending = self.store.event(event).get("pending") if event else None
        return pending if pending and not self.store.answer(pending.get("fit")) else None

    def block(self, event: Optional[str]) -> Dict[str, Any]:
        """The `engine` part of the runner's status."""
        on = self.store.enabled()
        install = read_json(self.store.install, {}) or {}
        ready = installed(self.home)
        state = "off" if not on else "ready" if ready else "failed" if install.get("state") == "failed" else "installing"
        recent = [r for r in read_json(self.store.recent, []) or [] if isinstance(r, dict)
                  and event and str(r.get("match")).startswith(f"{event}_")]
        camera = self.waiting(event) if on else None
        return {"choice": "fvs" if on else "parallax", "state": state,
                "message": install.get("message") if state in ("installing", "failed") else None,
                "event": event, "supported": not event or event.startswith(YEAR),
                "camera": {"fit": camera["fit"], "match": camera["match"], "at": camera["at"]} if camera else None,
                "cameraReady": bool(event and (self.store.event(event).get("approved") or
                                               (self.store.answer((self.store.event(event).get("pending") or {}).get("fit")) or {}).get("approve"))),
                "fvs": sum(r.get("engine") == "fvs" for r in recent), "parallax": sum(r.get("engine") == "parallax" for r in recent),
                "recent": recent[-RECENT:][::-1]}

    def publish(self, db: Any, slug: str, event: Optional[str]) -> None:
        """The camera check's picture, in a document of its own so the status that goes out every few seconds stays small."""
        doc_id = f"ai-camera-{slug}"
        camera = self.waiting(event) if self.store.enabled() else None
        fit = (camera or {}).get("fit")
        if fit == self.published and self.checked_old:
            return
        if not camera:
            db.delete(doc_id)
        else:
            try:
                picture = (self.store.root / "pictures" / f"{fit}.jpg").read_bytes()
            except OSError:
                return
            db.put({"_id": doc_id, "type": "ai-camera", "runner": slug, "fit": fit, "event": event, "match": camera["match"],
                    "image": "data:image/jpeg;base64," + base64.b64encode(picture).decode(), "updatedAt": int(self.clock() * 1000)})
        self.published, self.checked_old = fit, True


if __name__ == "__main__":
    sys.exit(install(default_home(), Store(Path(os.environ[STATE_ENV]))) if sys.argv[1:] == ["--install"] else drive(sys.argv[1:]))
