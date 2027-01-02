#!/usr/bin/env python3
"""Resonance Parallax runner: rents RunPod GPUs for an event, started and stopped from the dashboard.

Runs on an always-on Linux machine next to a Parallax checkout
(https://github.com/Paradox2102/frc-vision-scorer). That machine needs no GPU:
Parallax's own swarm tooling rents the GPUs on RunPod, and this machine
follows the event on The Blue Alliance, downloads each match video (YouTube
blocks datacenter IPs, so downloads happen here), hands it to an idle GPU and
imports the results into its local Parallax app. On top of that the runner:

- takes Start / Stop from the dashboard's GPU page (document `runner-<name>`;
  on the hosted site only team admins can write it),
- reports itself (`gpu-<name>`, role "coordinator"): the run's state, the
  rented GPUs and what they cost so far, and the last lines of Parallax's log,
- reports each rented GPU as its own machine (`gpu-<name>-<pod>`): nvidia-smi
  over SSH plus the match it's working on, and
- copies Parallax's results to the team board, like resonance_agent.py.

    python3 parallax_runner.py --parallax-dir ~/parallax/frc-vision-scorer \\
        --name "Home server" --max-pods 2 --max-hours 10

With --local-gpu it rents nothing: Start runs the event on this machine's own GPU
(Parallax's live mode with --local, which sends each match to the Parallax app here), and
the GPU page shows this machine's GPU instead of rented ones. Parallax's .env then needs
only TBA_API_KEY and HF_TOKEN (and JEV_TYPESAFE_API_TOKEN if robots are named by Jev).
agent/connect-gpu.sh (and connect-gpu.ps1 on Windows) sets this up.

Writes with RESONANCE_AGENT_KEY (or --key) on the hosted site, or --couch/--db
on a self-hosted server. Parallax's .env must hold RUNPOD_API, TBA_API_KEY,
HF_TOKEN and JEV_TYPESAFE_API_TOKEN. Standard library only; resonance_agent.py
must sit next to this file. See agent/README.md ("Runner").
"""
from __future__ import annotations

import argparse
import json
import os
import re
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from collections import deque
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Deque, Dict, Iterable, List, Optional, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))
import resonance_agent as ra  # noqa: E402

try:
    import fvs_engine  # noqa: E402
except ImportError:  # an install from before it, until the next update
    fvs_engine = None  # type: ignore[assignment]

#: The GPU choice that leaves it to Parallax: its list of 48 GB cards (A40, RTX A6000, L40S,
#: RTX 6000 Ada), whichever RunPod has. Its swarm is tuned for those; 32 GB cards work but
#: get Parallax's smallest memory profile.
DEFAULT_GPU = "default"
#: Parallax settings for every match the runner sends. Resonance only reads robot positions and
#: team labels, so the 2026 fuel tracking and the announcer commentary are turned off. On an L40S
#: that took 2026code qm1 from 1598 s to 929 s with the same robot coverage in auto. Tracking the
#: camera views at the same time (sam3_parallel_views) is left off: it lost a fifth of the auto
#: coverage on that match and was slower. Compiling SAM3 (sam3_compile) took the same match from
#: 929 s to 684 s with the same coverage; our Parallax fork keeps the compiled model between matches.
#: The fork's selective_spare_auto spends SAM3 on about a third of teleop's hard moments
#: (selective_sam_budget_frac) but all of auto, and phase_a_batch batches the detector and
#: embedder sweep: about 430 s a match (495 s wall) with the same auto paths and team labels
#: (the budget alone lost auto paths).
JOB_KNOBS = {"floor_fuel_track": False, "airborne_corner_views": False, "fuel_final_labels": False,
             "announcer": False, "robot_height_sidecar": False, "sam3_parallel_views": False,
             "sam3_compile": True, "selective_sam_budget_frac": 0.35, "selective_spare_auto": True,
             "phase_a_batch": 16}
#: Parallax's list behind DEFAULT_GPU (deploy/runpod/swarm.py DEFAULT_SWARM_GPUS), for its price.
PARALLAX_DEFAULT_GPUS = ("NVIDIA L40S", "NVIDIA RTX A6000", "NVIDIA A40", "NVIDIA RTX 6000 Ada Generation")
#: Besides --gpu, any RunPod card with this much memory (GB) may be picked on the GPU page.
GPU_MEMORY = (32, 48)
#: RunPod's GPU catalog (REST v2): prices per GPU-hour and stock.
RUNPOD_CATALOG = "https://api.runpod.io/v2/catalog/gpus?include=AVAILABILITY&product=POD&cloud={cloud}"
#: One pod. A 404 means RunPod has deleted it, whatever Parallax's swarm file still says.
RUNPOD_POD = "https://api.runpod.io/v2/pods/{id}"
#: How often a run that ended with GPUs maybe left running asks RunPod again.
GONE_CHECK_S = 300.0
#: Runs Parallax's live mode with the match videos downloaded on the GPUs, through this machine.
POD_VIDEOS = Path(__file__).resolve().parent / "pod_videos.py"
#: How long RunPod's prices are reused.
CATALOG_TTL_S = 300.0
#: Weights Parallax ships to every GPU that aren't in its git: Ultralytics downloads them the first time Parallax
#: runs detection, which never happens on a runner (no GPU), and Parallax won't rent without them.
DOWNLOADED_WEIGHTS = ("yolo26n.pt",)
#: TBA event keys: a year and a short code.
EVENT_RE = re.compile(r"^20\d\d[a-z0-9]{2,16}$")
#: How often the control document is checked (status docs go out every --interval).
TICK_S = 5.0
#: How long Stop waits for a Parallax command to exit after Ctrl-C before killing it.
GRACE_S = 180.0
#: Live mode stops polling after --hours and then drains; past this much extra, Stop anyway.
WATCHDOG_EXTRA_S = 2 * 3600
#: GPUs that still aren't ready this long after Start are given back (they may already bill).
STARTING_LIMIT_S = 90 * 60
#: Pod states that bill (or may: "lost" means SSH stopped answering), as Parallax counts them.
BILLING = ("created", "ssh_wait", "pushing", "secrets", "bootstrapping", "ready", "setup_failed", "lost")
#: A Start older than this (the runner was off) is ignored rather than acted on late; Stop always counts.
COMMAND_TTL_S = 15 * 60
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\r")
ACTIVE = ("starting", "running", "stopping", "finishing")
#: Each camera's calibration is started at most this many times in a row.
#: With --local-gpu: between matches, restart the parallax-app service when GPU memory use is at least this
#: share of the card. A safety net: Parallax fixed its per-job leak (9d700812), so it shouldn't happen.
APP_RESTART_VRAM = 0.9
#: The same for the computer's own memory (under WSL, what Windows lets WSL have). Something other than
#: Parallax may be using it, so a restart for this happens at most every APP_RESTART_RAM_S.
APP_RESTART_RAM = 0.85
APP_RESTART_RAM_S = 30 * 60
#: Match states in a live run that will need the GPU soon.
QUEUED = ("pending", "retry", "running")
#: How long a local run waits for the Parallax app to start listening before its event load fails.
APP_WAIT_S = 5 * 60
CALIB_TRIES = 2
SETTLED = ("ready", "verified", "confirmed")
#: How often a run on this machine's GPU checks its calibration while it waits for one.
CALIB_POLL_S = 20.0
#: Its main camera couldn't be calibrated (often: no match videos yet): it tries again after this.
CALIB_RETRY_S = 600.0
#: Job settings for AMD GPUs (--no-sam3-compile): compiling SAM3 with torch.compile is very slow on ROCm.
NO_COMPILE = {"sam3_compile": False}
LEFTOVER = "Some GPUs may still be running. Check RunPod's console."


#: Tells live mode where the list of matches already on the team board is (skip_analysed).
ANALYSED_ENV = "RESONANCE_ANALYSED"
#: How often that list is read again during a run, for matches another machine finishes meanwhile.
ANALYSED_EVERY_S = 60
#: How long a run waits for the team's database to read it at the start, before going on without.
BOARD_WAIT_S = 120
BOARD_WAIT = "Waiting for the team's database, to see which matches are already analysed."
#: Tells live mode where the list of matches someone asked to have checked again is (add_rechecks).
RECHECK_ENV = "RESONANCE_RECHECK"
#: A match checked again runs in the GPU's spare time, so tracking isn't thinned out in teleop to save time.
RECHECK_KNOBS = {"selective_sam_budget_frac": 1.0}
#: Its key in Parallax's run: the match and when it was asked for. Parallax's own "@r2" (a new video) is shorter.
RECHECK_KEY = re.compile(r"^(20\d\d[a-z0-9]+_[a-z0-9]+)@r(\d{13})$")
#: A video that couldn't be downloaded is tried again after this.
RECHECK_RETRY_S = 600.0
#: Another machine that said it's checking a match has this long before it's taken over.
RECHECK_CLAIM_S = 90 * 60


def calibration_step(statuses: Dict[str, str], tries: Dict[str, int]) -> Tuple[str, Optional[str]]:
    """What to do about an event's calibration before its first match (on a rented GPU, or here). A match needs the main
    camera; the others only add views. A calibration run locks Parallax's database, so a match
    never starts while one is going.

    A "ready" calibration waits for someone to confirm it on Parallax's /calibrate page, and
    jobs ignore it until then. Nobody is at the app during a run, so it's confirmed for them.

    ("start", "main") when nothing ever ran; ("wait", None) while a camera calibrates;
    ("confirm", cam) for a ready one; ("redo", cam) to retry a camera that failed; ("done", None)
    when there's nothing left worth trying."""
    if not statuses:
        return ("start", "main") if tries.get("main", 0) < CALIB_TRIES else ("done", None)
    if any(s == "running" for s in statuses.values()):
        return ("wait", None)
    for cam in sorted(statuses, key=lambda c: (c != "main", c)):
        if statuses[cam] == "ready" and not tries.get("confirm:" + cam):
            return ("confirm", cam)
    # A layout without a main camera has nothing to wait for.
    if statuses.get("main", SETTLED[0]) not in SETTLED:
        return ("redo", "main") if tries.get("main", 0) < CALIB_TRIES else ("done", None)
    for cam in sorted(statuses):
        if statuses[cam] not in SETTLED and tries.get(cam, 0) < CALIB_TRIES:
            return ("redo", cam)
    return ("done", None)


def swarm_name(event: str) -> str:
    """Parallax swarm names allow letters, digits, - and _."""
    return f"rs-{event}"


def short_gpu(name: Optional[str]) -> str:
    if not name:
        return "GPU"
    return re.sub(r"^NVIDIA (GeForce )?", "", name)


def up_failure(members: List[Dict[str, Any]], last: str) -> str:
    """Why no GPU came up, in words for the GPU page (not Parallax's command-line hints)."""
    for m in members:
        err = str(m.get("error") or "")
        if not err:
            continue
        card = short_gpu(m.get("gpu") or (m.get("gpu_priority") or [None])[0])
        if "ssh not ready" in err:
            return (f"No GPU came up. The {card} RunPod rented out never came online (no network "
                    "address after 15 minutes), so it was given back. That's on RunPod's side: "
                    "press Start again, or pick another card.")
        return f"No GPU came up. Setting up the {card} failed: {err.removeprefix('SystemExit: ')}"
    last = re.sub(r"\s*(\d+/\d+ member\(s\) ready\.)?\s*Next: .*$", "", last)
    return f"No GPU came up. {last}".strip()


def release_gone_pods(sw: Dict[str, Any]) -> bool:
    """A swarm is reused when an event runs again, and its saved run still counts the last run's
    GPUs, which are gone. Marks them dead and puts the match each was on back in the queue, without
    counting that try against it. True if anything changed."""
    run = sw.get("run")
    if not isinstance(run, dict) or not isinstance(run.get("items"), dict):
        return False
    gone = {m.get("pod_id") for m in sw.get("members") or [] if isinstance(m, dict) and m.get("status") == "terminated"}
    current = run.get("current") if isinstance(run.get("current"), dict) else {}
    dead = run.setdefault("dead", [])
    retry = run.setdefault("retry", [])
    changed = False
    for pod in set(current) | set(run.get("queues") or {}):
        if pod not in gone:
            continue
        if pod not in dead:
            dead.append(pod)
            changed = True
        mk = current.get(pod)
        if mk:
            current[pod] = None
            it = run["items"].get(mk)
            if isinstance(it, dict):
                it.update(status="retry", pod=None, attempts=max(0, int(it.get("attempts") or 1) - 1))
                if mk not in retry:
                    retry.insert(0, mk)
            changed = True
    return changed


def drop_analysed(sw: Dict[str, Any], analysed: Iterable[str]) -> List[str]:
    """A saved live run's queue was made when it was: takes out the matches analysed since on another
    machine. A match a GPU is on stays. Returns the ones taken out."""
    run = sw.get("run")
    if not isinstance(run, dict) or not isinstance(run.get("items"), dict):
        return []
    known = set(analysed)
    # "2026cocc_qm4@r2" is a replayed match with a new video, which only a person asks for.
    drop = [k for k, it in run["items"].items() if k in known and isinstance(it, dict) and it.get("status") in ("pending", "retry")]
    queues = run.get("queues") if isinstance(run.get("queues"), dict) else {}
    for waiting in [run.get("unassigned"), run.get("retry"), *queues.values()]:
        if isinstance(waiting, list):
            waiting[:] = [k for k in waiting if k not in drop]
    for k in drop:
        del run["items"][k]
    return drop


def skip_analysed(live: Any, path: Optional[str]) -> None:
    """Parallax's live mode leaves out matches it finished itself. This adds the ones in `path`, the
    list the runner keeps of what every machine has put on the team board (Runner._save_analysed)."""
    if not path:
        return
    own = live.already_processed

    def already_processed(sw: Any, keys: set, main: Path) -> Dict[str, str]:
        found = own(sw, keys, main)
        try:
            board = json.loads(Path(path).read_text())
        except (OSError, ValueError):
            board = []
        for mk in board if isinstance(board, list) else []:
            if mk in keys:
                found.setdefault(mk, "on the team board")
        return found

    live.already_processed = already_processed


def recheck_label(match_key: str) -> str:
    """"2026cocc_qm12" -> "12", "2026cocc_sf4m1" -> "sf4m1", as the dashboard names matches."""
    return match_key.split("_", 1)[-1].removeprefix("qm")


def recheck_requests(doc: Optional[Dict[str, Any]], event: str) -> Dict[str, int]:
    """{match key: when it was asked for, in ms} from the dashboard's `recheck-<event>` document."""
    asked = (doc or {}).get("matches")
    out = {}
    for label, entry in asked.items() if isinstance(asked, dict) else ():
        at = ra._num(entry.get("at")) if isinstance(entry, dict) else None
        if at and 10 ** 12 <= at < 10 ** 13 and re.match(r"^[a-z0-9]{1,12}$", str(label)):
            out[f"{event}_{'qm' if str(label).isdigit() else ''}{label}"] = int(at)
    return out


def next_recheck(run: Dict[str, Any], seen: Dict[str, Any], asked: Any, wait: Dict[str, float], now: float) -> Optional[Dict[str, Any]]:
    """The match to check again now, or None while a new match is waiting or every GPU is busy."""
    items = run.get("items") or {}
    status = [it.get("status") for it in items.values()]
    gone = set(run.get("dead") or []) | set(run.get("retired") or [])
    if "pending" in status or "retry" in status or status.count("running") >= len(set(run.get("queues") or {}) - gone):
        return None
    for r in asked if isinstance(asked, list) else []:
        key, known = f"{r['match']}@r{r['at']}", seen.get(r["match"]) or {}
        videos = known.get("videos") or []
        if key not in items and videos and wait.get(key, 0) <= now:
            # A video posted later under the same match replaces a bad one.
            return {"key": key, "match_key": r["match"], "video_key": videos[-1 if known.get("ignored") else 0]}
    return None


def add_rechecks(live: Any, path: Optional[str]) -> None:
    """Parallax's live mode queues each match once. This adds the ones in `path` (Runner._rechecks) again,
    one at a time and only while a GPU has nothing else to do, so new matches always go first."""
    own = getattr(live, "arrival_step", None)
    if not path or own is None:
        return
    wait: Dict[str, float] = {}

    def arrival_step(ctx: Any, source: Any, *, now: float, cache_dir: Path, downloader: Any = None) -> list:
        added = own(ctx, source, now=now, cache_dir=cache_dir, downloader=downloader)
        seen = getattr(source, "seen", None)
        if added or seen is None:
            return added
        try:
            asked = json.loads(Path(path).read_text())
        except (OSError, ValueError):
            return added
        swarm, run, sw = live.swarm, ctx.run, ctx.sw
        with sw.lock:
            again = next_recheck(run, seen, asked, wait, now)
        if not again:
            return added
        key = again["key"]
        ctx.event(f"[live] {again['match_key']}: checking it again, as asked on the dashboard")
        try:
            video = Path((downloader or swarm.default_downloader)(again["video_key"], Path(cache_dir) / f"{swarm.safe_key(key)}.mp4"))
            size = video.stat().st_size
        except Exception as e:  # noqa: BLE001  whatever the download failed with, the next match can still go
            wait[key] = now + RECHECK_RETRY_S
            ctx.event(f"[live] {key}: download FAILED ({str(e)[:160]}); trying again in {RECHECK_RETRY_S / 60:.0f} minutes")
            return added
        item = dict(again, video=str(video.resolve()), size=size, event=run.get("event"), knobs=RECHECK_KNOBS)
        with sw.lock:
            got = swarm.add_items(run, [item])
            if got:
                run["items"][key].update(t_available=now, t_seen=now, t_downloaded=swarm._now(), replay_of=again["match_key"])
            sw.save()
        return added + got

    live.arrival_step = arrival_step


def parallax_cli(argv: List[str]) -> int:
    """`parallax_runner.py swarm live ...`: Parallax's runpod_cli.py from the checkout in the current
    directory, with skip_analysed. How the runner starts live mode on this machine's own GPU. Each match
    goes through fvs_engine.py, which hands it to Parallax's own driver unless frc-vision-scout is on."""
    sys.path.insert(0, str(Path.cwd() / "deploy" / "runpod"))
    import runpod_cli as cli  # type: ignore[import-not-found]
    import live  # type: ignore[import-not-found]
    skip_analysed(live, os.environ.get(ANALYSED_ENV))
    add_rechecks(live, os.environ.get(RECHECK_ENV))
    if fvs_engine and os.environ.get(fvs_engine.STATE_ENV):
        import swarm  # type: ignore[import-not-found]
        swarm.LOCAL_POD_JOB = Path(fvs_engine.__file__).resolve()
    return cli.main(argv)


def apply_job_knobs(sw: Dict[str, Any], knobs: Dict[str, Any] = JOB_KNOBS) -> bool:
    """A saved live run keeps the settings it started with: bring them up to date before it
    resumes (matches already running keep theirs). True if anything changed."""
    run = sw.get("run")
    if not isinstance(run, dict):
        return False
    cfg = run.get("config") if isinstance(run.get("config"), dict) else {}
    merged = {**cfg, **knobs}
    if merged == cfg:
        return False
    run["config"] = merged
    return True


def parse_memory(text: Optional[str]) -> Optional[Tuple[int, int]]:
    """"32-48" -> (32, 48); "" or "none" -> None (only the --gpu cards)."""
    if not text or text.strip().lower() in ("none", "off"):
        return None
    m = re.match(r"^\s*(\d+)\s*-\s*(\d+)\s*$", text)
    if not m or not 1 <= int(m.group(1)) <= int(m.group(2)) <= 1024:
        raise ValueError(f"{text!r} isn't a memory range like 32-48")
    return int(m.group(1)), int(m.group(2))


def catalog_options(body: Any, cloud: str) -> List[Dict[str, Any]]:
    """RunPod's NVIDIA cards in `cloud` from its catalog, cheapest first, as the GPU page lists them."""
    side = "secure" if cloud == "SECURE" else "community"
    out = []
    gpus = body.get("gpus") if isinstance(body, dict) else None
    for g in gpus if isinstance(gpus, list) else []:
        if not isinstance(g, dict):
            continue
        gid = g.get("id") if isinstance(g.get("id"), str) else ""
        mem, price = ra._num(g.get("memory")), ra._num((g.get("price") or {}).get(side) if isinstance(g.get("price"), dict) else None)
        nvidia = g.get("manufacturer") == "NVIDIA" or gid.startswith("NVIDIA")
        if not gid or len(gid) > 80 or not nvidia or "MIG" in gid or g.get(side) is False or not mem or not price:
            continue
        a = g.get("availability")
        out.append({"id": gid, "name": str(g.get("name") or gid)[:80], "memory": int(mem), "price": round(price, 3),
                    "availability": a if a in ("HIGH", "MEDIUM", "LOW", "NONE") else None})
    return sorted(out, key=lambda o: (o["price"], o["memory"], o["name"]))


def fetch_downloaded_weights(parallax_dir: Path, run: Callable[..., Any] = subprocess.run,
                             log: Callable[[str], None] = print) -> List[str]:
    """Downloads DOWNLOADED_WEIGHTS into the checkout with Parallax's own Ultralytics. Returns what's still missing."""
    parallax_dir = Path(parallax_dir)
    py = parallax_dir / ".venv" / "bin" / "python"
    for w in DOWNLOADED_WEIGHTS:
        if (parallax_dir / w).exists():
            continue
        log(f"downloading {w} (Parallax needs it on every GPU it rents)")
        try:
            res = run([str(py if py.exists() else sys.executable), "-c", f"from ultralytics import YOLO; YOLO({w!r})"],
                      cwd=str(parallax_dir), capture_output=True, text=True, timeout=600)
            detail = (res.stderr or res.stdout or "").strip().splitlines()[-1:] if res.returncode else []
        except (OSError, subprocess.TimeoutExpired) as e:
            detail = [str(e)]
        if not (parallax_dir / w).exists():
            log(f"couldn't download {w}: {' '.join(detail) or 'no file'}. Runs will fail until it's in {parallax_dir}")
    return [w for w in DOWNLOADED_WEIGHTS if not (parallax_dir / w).exists()]


def read_dotenv(path: Path) -> Dict[str, str]:
    out: Dict[str, str] = {}
    try:
        lines = path.read_text().splitlines()
    except OSError:
        return out
    for line in lines:
        k, sep, v = line.strip().partition("=")
        if sep and k and not k.startswith("#"):
            out[k.strip().removeprefix("export ").strip()] = v.strip().strip("'\"")
    return out


def _ms(seconds: Any) -> Optional[int]:
    v = ra._num(seconds)
    return int(v * 1000) if v else None


def rental_seconds(periods: List[Tuple[float, float]]) -> float:
    """Elapsed time with at least one GPU rented. Concurrent pods bill separately."""
    total = end = 0.0
    for start, stop in sorted(periods):
        total += max(0.0, stop - max(start, end))
        end = max(stop, end)
    return total


def member_periods(m: Dict[str, Any], now: float, pauses=()) -> List[Tuple[float, float]]:
    start = ra._num(m.get("created_at"))
    if start is None:
        return []
    terminated = ra._num(m.get("terminated_at"))
    end = min(now, terminated) if terminated is not None else now
    periods = []
    for stopped, resumed in pauses:
        periods.append((start, min(stopped, end)))
        start = max(start, resumed if resumed is not None else end)
    periods.append((start, end))
    return periods


def member_cost(m: Dict[str, Any], now: float, pauses=()) -> float:
    return rental_seconds(member_periods(m, now, pauses)) / 3600 * float(m.get("cost_per_hr") or 0)


def pod_parallax(pod_id: str, member: Dict[str, Any], swarm: Dict[str, Any]) -> Dict[str, Any]:
    """The `parallax` block of a rented GPU's status, from the swarm's run state."""
    run = swarm.get("run") or {}
    items = run.get("items") or {}
    mine = [it for it in items.values() if isinstance(it, dict) and it.get("pod") == pod_id]
    done = sorted((it for it in mine if it.get("status") == "done"), key=lambda it: it.get("finished_at") or 0)
    cur_key = (run.get("current") or {}).get(pod_id)
    cur = items.get(cur_key) if cur_key else None

    def wall(it: Dict[str, Any]) -> Optional[float]:
        w = ra._num(it.get("wall_final_s"))
        if not w and it.get("finished_at") and it.get("launched_at"):
            w = float(it["finished_at"]) - float(it["launched_at"])
        return w if w and w > 0 else None

    walls = [w for w in (wall(it) for it in done) if w]
    return {
        "url": f"runpod:{pod_id}",
        # Setting up isn't a fault; the GPU page says "Setting up" from podStatus.
        "reachable": member.get("status") not in ("lost", "setup_failed"),
        "error": (member.get("error") or f"RunPod says {member.get('status')}") if member.get("status") in ("lost", "setup_failed") else None,
        "event": run.get("event"),
        "eventName": None,
        "job": {
            "id": cur.get("job_id"),
            "status": "running",
            "match": cur.get("match_key"),
            "progress": ra.normalize_progress(cur.get("progress")),
            "message": None,
            "startedAt": _ms(cur.get("launched_at") or cur.get("assigned_at")),
            "jevUsd": None,
        } if isinstance(cur, dict) else None,
        "analysed": len(done),
        "failed": sum(1 for it in mine if it.get("status") in ("failed", "dead")),
        "scheduled": None,
        "avgMatchS": round(sum(walls[-10:]) / len(walls[-10:]), 1) if walls else None,
        "lastDoneAt": _ms(done[-1].get("finished_at")) if done else None,
        "recent": [{"match": it.get("match_key"), "status": "done", "seconds": ra._round(wall(it), 0),
                    "at": _ms(it.get("finished_at"))} for it in done[-8:]][::-1],
        "teams": [],
    }


class Step:
    """One Parallax CLI command running in the background, its output kept in a log file."""

    def __init__(self, name: str, argv: List[str], cwd: Path, env: Dict[str, str], log_path: Path,
                 tail: Deque[str], stdin_text: Optional[str] = None,
                 popen: Callable[..., Any] = subprocess.Popen, killpg: Callable[[int, int], None] = os.killpg):
        self.name, self.argv, self.tail, self.killpg = name, argv, tail, killpg
        log_path.parent.mkdir(parents=True, exist_ok=True)
        self.log = open(log_path, "a", encoding="utf-8")
        self.log.write(f"\n=== {datetime.now().isoformat(timespec='seconds')} {' '.join(argv)}\n")
        self.log.flush()
        self.proc = popen(argv, cwd=str(cwd), env=env,
                          stdin=subprocess.PIPE if stdin_text is not None else subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", bufsize=1,
                          start_new_session=True)
        if stdin_text is not None and self.proc.stdin:
            try:
                self.proc.stdin.write(stdin_text)
                self.proc.stdin.close()
            except OSError:
                pass
        self.interrupted_at: Optional[float] = None
        self.thread = threading.Thread(target=self._pump, daemon=True)
        self.thread.start()

    def _pump(self) -> None:
        # Keep reading whatever happens: a full pipe would block the command until the watchdog.
        try:
            for line in self.proc.stdout or []:
                clean = ANSI.sub("", line).rstrip()
                try:
                    self.log.write(clean + "\n")
                    self.log.flush()
                except (OSError, ValueError):
                    pass  # a full disk: the tail below still shows what's going on
                if clean.strip():
                    self.tail.append(clean[:240])
        except (OSError, ValueError):
            pass
        finally:
            try:
                self.log.close()
            except OSError:
                pass

    def poll(self) -> Optional[int]:
        code = self.proc.poll()
        if code is not None:
            self.thread.join(timeout=5)
        return code

    def signal(self, sig: int) -> None:
        try:
            self.killpg(self.proc.pid, sig)
        except (ProcessLookupError, PermissionError, OSError):
            pass


def biggest_processes(proc: Path = Path("/proc"), top: int = 4) -> str:
    """The processes holding the most memory, swap included. Never their arguments: those can hold keys."""
    known = (("uvicorn", "Parallax"), ("insights_llm", "AI insights"), ("parallax_runner", "this runner"))
    found = []
    for status in proc.glob("[0-9]*/status"):
        try:
            fields = dict(line.split(":", 1) for line in status.read_text().splitlines() if ":" in line)
            kb = sum(int(fields[k].split()[0]) for k in ("VmRSS", "VmSwap") if k in fields)
            args = (status.parent / "cmdline").read_bytes().decode(errors="replace")
        except (OSError, ValueError, IndexError):
            continue  # it ended meanwhile
        name = next((label for part, label in known if part in args), fields.get("Name", "?").strip())
        found.append((kb, name))
    return ", ".join(f"{name} {kb / 2**20:.1f} GB" for kb, name in sorted(found, reverse=True)[:top]) or "no process list"


class Runner:
    """Starts and stops a Parallax swarm on command, and reports it."""

    #: The first step of a run (the service adds its own setup before it).
    first_step = "load"

    def __init__(self, db: ra.Database, name: str, parallax_dir: Path, *, gpus: List[str], max_pods: int,
                 max_hours: float, cloud: Optional[str] = None, app_url: str = "http://127.0.0.1:8004",
                 ssh_key: Optional[Path] = None, state_dir: Path, interval: float = 15.0,
                 log: Callable[[str], None] = print, clock: Callable[[], float] = time.time,
                 popen: Callable[..., Any] = subprocess.Popen, killpg: Callable[[int, int], None] = os.killpg,
                 request: Callable[..., Tuple[int, Any]] = ra.http,
                 ssh_run: Optional[Callable[[List[str]], Tuple[int, str, str]]] = None, slug: Optional[str] = None,
                 gpu_memory: Optional[Tuple[int, int]] = None, local: bool = False, compile_sam3: bool = True):
        self.db, self.name, self.dir = db, name, Path(parallax_dir)
        #: Runs on this machine's GPU instead of renting (--local-gpu).
        self.local = local
        self.app_wait_since: Optional[float] = None
        self.control_failures = 0
        self.app_restart_vram = APP_RESTART_VRAM
        self.app_restarted_at = 0.0
        self.app_restart_ram = APP_RESTART_RAM
        self.ram_restarted_at = 0.0
        self.memory_high = False
        self.run_cmd: Callable[..., Any] = subprocess.run
        #: The settings each match runs with here (SAM3 isn't compiled on AMD GPUs).
        self.job_knobs = dict(JOB_KNOBS, **({} if compile_sam3 else NO_COMPILE))
        if local:
            gpus, max_pods, gpu_memory = [], 1, None
        self.slug = slug or ra.slug(name)
        self.control_id = f"runner-{self.slug}"
        self.gpus = [] if local else (list(gpus) or [DEFAULT_GPU])
        self.max_pods, self.max_hours, self.cloud = max_pods, max_hours, cloud
        self.gpu_memory = gpu_memory
        self.catalog: Optional[List[Dict[str, Any]]] = None
        self.catalog_at = 0.0
        self.catalog_error: Optional[str] = None
        self.app_url = app_url.rstrip("/")
        self.ssh_key = ssh_key
        self.state_dir = Path(state_dir)
        self.state_path = self.state_dir / f"{self.slug}.json"
        self.analysed_path = self.state_dir / f"{self.slug}-analysed.json"
        self.analysed_at = 0.0
        self.recheck_path = self.state_dir / f"{self.slug}-recheck.json"
        self.board_wait_since: Optional[float] = None
        self.interval = interval
        self.log, self.clock, self.popen, self.killpg, self.request = log, clock, popen, killpg, request
        self.ssh_run = ssh_run or self._ssh_run
        self.tail: Deque[str] = deque(maxlen=40)
        self.step: Optional[Step] = None
        self.pod_insights = None
        #: frc-vision-scout beside Parallax (fvs_engine.Engine), on this machine's own GPU only.
        self.engine: Any = None
        self.camera_retry_at = 0.0
        self.state: Dict[str, Any] = self._load_state()
        self.desktop_samples = deque(maxlen=121)  # ten minutes at the fastest (5 s) heartbeat
        self.pod_history: Dict[str, List[List[Any]]] = {}
        self.pod_docs: set = set()
        self.cleaned = False
        self.event_checked = 0.0
        self.gone_checked = 0.0
        # Back after a restart in the middle of a run: re-run the step that was going
        # (Parallax's swarm commands resume and re-attach).
        if self.state.get("phase") in ACTIVE and self.state.get("current"):
            self.state["next"] = self.state["current"]
            self.state["message"] = f"Picked up again after a restart ({self.state['current']})."

    # -- state -------------------------------------------------------------
    def _load_state(self) -> Dict[str, Any]:
        for path in (self.state_path, self.state_path.with_suffix(".bak")):
            try:
                data = json.loads(path.read_text())
                if isinstance(data, dict):
                    return data
            except (OSError, ValueError):
                pass
        return {"phase": "idle"}

    def _save(self) -> None:
        """Atomic and on disk: WSL can be stopped hard at any moment."""
        self.state_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.state_path.with_suffix(".tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(json.dumps(self.state, indent=1))
            f.flush()
            os.fsync(f.fileno())
        if self.state_path.exists():
            try:
                os.replace(self.state_path, self.state_path.with_suffix(".bak"))
            except OSError:
                pass
        tmp.replace(self.state_path)

    def desktop_activity(self, heartbeat: Optional[dict], insights: Optional[dict]) -> None:
        """A read-only snapshot for the desktop installer. No API keys, raw logs or reports."""
        if not self.local:
            return
        now = int(self.clock() * 1000)
        s = self.state
        beat = heartbeat or {}
        if not 0 <= now - beat.get("updatedAt", 0) <= max(45000, self.interval * 3000):
            beat = {}
        p = beat.get("parallax") or {}
        only = bool((beat.get("runner") or {}).get("insightsOnly"))
        # Reuse the heartbeat sample. Do not run GPU utilities again, export
        # command errors/environment data or reset the sample age on each tick.
        fields = {"cpu": ("util",), "memory": ("usedMb", "totalMb"), "disk": ("usedGb", "totalGb")}
        metrics = {key: {k: (beat.get(key) or {}).get(k) for k in keys} for key, keys in fields.items()}
        gpu_fields = ("name", "util", "memUsedMb", "memTotalMb", "tempC", "powerW")
        metrics["gpus"] = [{k: g.get(k) for k in gpu_fields} for g in beat.get("gpus") or []]
        # The activity file refreshes more frequently than the underlying counters.
        # Keep exactly one reading per heartbeat, including gaps for missing devices.
        samples = self.desktop_samples
        while samples and (samples[0][0] < now - 600000 or samples[-1][0] > now):
            samples.popleft()
        if beat and (not samples or beat["updatedAt"] > samples[-1][0]):
            gpu = max(metrics["gpus"], key=lambda g: -1 if g["util"] is None else g["util"], default={})
            samples.append([beat["updatedAt"], gpu.get("util"), gpu.get("memUsedMb"),
                            metrics["cpu"]["util"], metrics["memory"]["usedMb"]])
        job = p.get("job") or {}
        if not job and p.get("reachable") and not only:
            # Display only: don't invent an active Parallax job for the scheduler.
            job = self._queue_activity()
        step = s.get("current") or s.get("next")
        status = insights or {}
        # Failed inference can include a library exception. Don't persist that text here.
        summary = {k: status.get(k) for k in ("state", "at", "model", "device", "nextAt", "event", "covering")}
        last = status.get("lastResult")
        if isinstance(last, dict) and all(type(last.get(k)) is int for k in ("at", "ranked", "picks")):
            summary["lastResult"] = {k: last[k] for k in ("at", "ranked", "picks")}
        if status.get("state") != "error":
            summary["message"] = status.get("message")
        else:
            reason = str(status.get("message")).partition(":")[0]
            if reason in ("no_gpu", "no_vram", "no_model"):
                summary["reason"] = reason
        event = s.get("event") if s.get("phase") != "idle" else summary["event"]
        data = {"at": now, "name": beat.get("name"), "phase": s.get("phase", "idle"), "step": step, "event": event,
                "sampledAt": beat.get("updatedAt"), "metrics": metrics, "runnerVersion": ra.VERSION,
                "samples": list(samples), "intervalS": self.interval,
                "insightsOnly": only or bool(status.get("hybrid")),
                "reachable": True if only else p.get("reachable"),
                # Why the app didn't answer: "can't reach 127.0.0.1:8004: timed out" and the like, never a key.
                "parallaxError": None if only or p.get("reachable") else str(p.get("error") or "")[:160] or None,
                "analysed": p.get("analysed"), "scheduled": p.get("scheduled"),
                "job": {k: job.get(k) for k in ("match", "status", "message", "progress", "startedAt")} if job else None,
                "insights": summary}
        try:
            self.state_dir.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=self.state_dir, mode="w", delete=False) as f:
                json.dump(data, f)
            os.replace(f.name, self.state_dir / "activity.json")
        except (OSError, ValueError, TypeError):
            pass  # Never interfere with scouting for an optional local display.

    def _note(self, message: str, alert: bool = False) -> None:
        """A message for the GPU page; `alert` shows it as a warning (a refused Start, a failed run)."""
        self.state["message"] = message
        self.state["alert"] = alert
        self.log(message)

    # -- commands ------------------------------------------------------------
    def tick(self) -> None:
        self._check_command()
        self._advance()
        self._recheck_leftovers()
        if self.engine:
            self.engine.tick()
            self._publish_camera()

    def _publish_camera(self) -> None:
        if self.clock() < self.camera_retry_at:
            return
        try:
            self.engine.publish(self.db, self.slug, self.state.get("event"))
        except ra.HttpError as e:
            self.camera_retry_at = self.clock() + 60
            self.log(f"couldn't update the camera check: {e}")

    def read_control(self) -> Optional[Dict[str, Any]]:
        """The control document (`runner-<name>`): the dashboard's last Start or Stop."""
        return self.db.get(self.control_id)

    def swarm_for(self, event: str) -> str:
        """The Parallax swarm a Start uses. A run here gets a new one each Start: live mode resumes an
        unfinished run of the same swarm with that run's old job settings and its failed matches, and
        a fresh one still skips matches already in the local database. Its own name also keeps it
        apart from pods a rented run of the same event left behind."""
        if not self.local:
            return swarm_name(event)
        return f"{swarm_name(event)}-local-{time.strftime('%m%d%H%M', time.gmtime(self.clock()))}"

    def _check_command(self) -> None:
        try:
            doc = self.read_control()
        except ra.HttpError as e:
            self.control_failures += 1
            if self.control_failures == 1 or self.control_failures % 60 == 0:
                self.log(f"couldn't read {self.control_id}: {e}")
            return
        if self.control_failures:
            self.log(f"reading {self.control_id} works again")
            self.control_failures = 0
        if self.engine:
            self.engine.control(doc)
        cmd = (doc or {}).get("command")
        if not isinstance(cmd, dict) or not cmd.get("id") or cmd.get("id") == self.state.get("handled"):
            return
        self.state["handled"] = cmd["id"]
        by = str(cmd.get("requestedBy") or (doc or {}).get("requestedBy") or "someone")
        at = ra._num(cmd.get("requestedAt"))
        if cmd.get("action") == "start" and at and self.clock() - at / 1000 > COMMAND_TTL_S:
            self._note(f"Ignored a Start from {by} that was sent while the runner was off. Start again.")
            self._save()
            return
        action = cmd.get("action")
        if action == "start":
            try:
                self._start(cmd, by)
            except ra.HttpError as e:
                self.state["handled"] = None  # try this Start again on the next tick
                self.log(f"couldn't start yet, will retry: {e}")
                return
        elif action == "stop":
            self.stop(f"Stopped by {by}.")
        else:
            self._note(f"Ignored an unknown command ({action!r}).")
        self._save()

    def _start(self, cmd: Dict[str, Any], by: str) -> None:
        if self.state.get("phase") in ACTIVE:
            self._note(f"Already working on {self.state.get('event')}. Stop it before starting another event.", alert=True)
            return
        if self.local:
            settings = self.db.get("team-settings") or {}
            if settings.get("gpuSource") == "cloud" and settings.get("aiInsightsSetup") == "hybrid":
                self._note("This PC is assigned to AI insights. Start video analysis on RunPod.", alert=True)
                return
        busy = self.busy()
        if busy:
            self._note(busy, alert=True)
            return
        event = str(cmd.get("event") or "").strip().lower()
        if not EVENT_RE.match(event):
            self._note(f"{event or 'That'} isn't an event key. It looks like 2026cocc.", alert=True)
            return
        try:
            count = int(cmd.get("count") or 1)
            hours = float(cmd.get("hours") or self.max_hours)
        except (TypeError, ValueError):
            self._note("The number of GPUs and hours must be numbers.", alert=True)
            return
        if self.local:
            count = 1
        elif not 1 <= count <= self.max_pods:
            self._note(f"This runner rents 1 to {self.max_pods} GPUs at a time.", alert=True)
            return
        if not 0 < hours <= self.max_hours:
            self._note(f"This runner runs at most {self.max_hours:g} hours at a time.", alert=True)
            return
        gpu = DEFAULT_GPU if self.local else str(cmd.get("gpu") or self.gpus[0])
        if not self.local and gpu not in self.gpus:
            option = next((o for o in self.gpu_options() if o["id"] == gpu), None)
            if not option:
                lo_hi = f" or a {self.gpu_memory[0]}-{self.gpu_memory[1]} GB card RunPod lists" if self.gpu_memory else ""
                self._note(f"This runner only rents {', '.join(map(short_gpu, self.gpus))}{lo_hi}." +
                           (f" ({self.catalog_error})" if self.catalog_error else ""), alert=True)
                return
            if option["availability"] == "NONE":
                self._note(f"RunPod has no {option['name']} free right now. Pick another card, or try again later.", alert=True)
                return
        self.tail.clear()
        self.board_wait_since = None
        self.state.update({
            "phase": "starting", "event": event, "gpu": None if gpu == DEFAULT_GPU else gpu, "count": count, "hours": hours,
            "swarm": self.swarm_for(event), "startedAt": int(self.clock() * 1000), "endedAt": None,
            "pauses": {}, "gone": {}, "cost": None,
            "runpodInsights": not self.local and cmd.get("runpodInsights") is True,
            # Each run calibrates its own event from scratch: tries and confirmations from the last
            # event would otherwise stop this one's cameras being confirmed.
            "calib": {},
            "next": self.first_step, "current": None, "failed": None, "message": f"Started by {by}.", "alert": False,
        })
        self.log(f"start {event}: " + ("this machine's GPU" if self.local else f"{count} x {gpu} GPU") +
                 f" for up to {hours:g} h ({by})")

    def up_flags(self) -> List[str]:
        """Robots are named by Jev (JEV_TYPESAFE_API_TOKEN in Parallax's .env), so skip the GPU-side judge."""
        return ["--no-judge"]

    def busy(self) -> Optional[str]:
        """Why a Start can't happen now (the service's limit on runs at once), or None."""
        return None

    def stop(self, why: str) -> None:
        phase = self.state.get("phase")
        if phase not in ACTIVE:
            self._note("Nothing is running.")
            return
        if phase in ("stopping", "finishing"):
            self._note("Already stopping.")
            return
        was = self.step.name if self.step else self.state.get("next")
        self.state["phase"] = "stopping"
        self.cancel_pod_insights()
        self.state["message"] = why
        self.log(why)
        # Nothing ran on the GPUs before live mode, so there's nothing to pull. A local run's results
        # are already here, and it has nothing to give back ("terminate" just finishes it).
        self.state["next"] = "pull" if was == "live" and not self.local else "terminate"
        if self.step:
            self.step.interrupted_at = self.clock()
            self.step.signal(signal.SIGINT)

    # -- optional RunPod insights ----------------------------------------------
    def configure_pod_insights(self, agent: ra.Agent, *, enabled: bool, every: float = 15,
                               team: Optional[str] = None) -> None:
        if self.local:
            return  # the local agent has its own worker and GPU checks
        message = "Disabled by the runner."
        if enabled:
            try:
                from insights import PodInsights
                self.pod_insights = PodInsights(self, every, team)
                message = "Enable insights at Start to use a live run's idle GPU."
            except ImportError:
                message = "Install the updated insights.py alongside the runner."
                self.log(f"RunPod insights: {message}")
        off = {"state": "off", "message": f"RunPod: {message}", "at": int(self.clock() * 1000),
               "model": None, "device": None}

        def status() -> dict:
            worker = self.pod_insights
            if (not worker or self.state.get("runpodInsights") is not True
                    or self.state.get("phase") not in ("starting", "running")):
                return off
            if worker.run is None or worker.run != self.insights_run():
                return dict(off, state="waiting", at=self.state.get("startedAt"), message="RunPod: Waiting for a live, idle GPU.")
            return worker.status

        agent.extras["insights"] = lambda: dict(status(), installed=self.pod_insights is not None)

    def cancel_pod_insights(self) -> None:
        if self.pod_insights:
            self.pod_insights.cancel.set()  # never join a worker on the Stop/release path

    def insights_run(self) -> Optional[tuple]:
        """Identity of the live process, not the last command (e.g. a rejected second Start)."""
        s, step = self.state, self.step
        if (self.local or s.get("runpodInsights") is not True or s.get("phase") != "running"
                or s.get("current") != "live" or not step or step.name != "live" or step.proc.poll() is not None):
            return None
        return s["event"], s["swarm"], s["startedAt"], step

    def idle_pods(self) -> Dict[tuple, dict]:
        """Re-read the team's swarm on each check. Parallax sets current *before* video
        download and calibration, even when there's no job id on the GPU yet."""
        sw = self.swarm()
        run = sw.get("run") or {}
        if (sw.get("name", self.state["swarm"]) != self.state["swarm"] or run.get("event") != self.state["event"]
                or run.get("policy", "live") != "live" or run.get("open") is False):
            return {}
        current = run.get("current") or {}
        gone = set(run.get("dead") or []) | set(run.get("retired") or [])
        idle = {}
        for m in self._members(sw):
            pod = m["pod_id"]
            if (m.get("status") != "ready" or not m.get("ssh_host") or pod in gone
                    or pod not in current or current[pod] is not None):
                continue
            key = (run.get("plan_id"), run.get("started_at"), pod, m["ssh_host"], m.get("ssh_port"))
            idle[key] = m
        return idle

    # -- GPU choices -----------------------------------------------------------
    def runpod_key(self) -> str:
        return os.environ.get("RUNPOD_API") or read_dotenv(self.dir / ".env").get("RUNPOD_API", "")

    def gpu_catalog(self) -> List[Dict[str, Any]]:
        """RunPod's cards and prices (every NVIDIA card in this runner's cloud), reused for a few minutes."""
        if self.catalog is not None and self.clock() - self.catalog_at < CATALOG_TTL_S:
            return self.catalog
        key = self.runpod_key()
        if not key:
            self.catalog_error = "no RUNPOD_API key to look up RunPod's prices"
            return self.catalog or []
        url = RUNPOD_CATALOG.format(cloud=self.cloud or "SECURE")
        try:
            code, body = self.request("GET", url, None, {"Authorization": f"Bearer {key}"}, 15)
        except ra.HttpError as e:
            code, body = 0, str(e)
        self.catalog_at = self.clock()
        if code == 200:
            self.catalog, self.catalog_error = catalog_options(body, self.cloud or "SECURE"), None
        else:
            # Keep the last good list; try again after the TTL.
            msg = "RunPod didn't accept the RunPod key" if code in (401, 403) else f"RunPod's prices aren't available ({code or body})"
            if msg != self.catalog_error:
                self.log(f"GPU prices: {msg}")
            self.catalog_error = msg
        return self.catalog or []

    def gpu_options(self) -> List[Dict[str, Any]]:
        """The cards the dashboard may pick besides DEFAULT_GPU: the --gpu ones, then any in the memory range."""
        if self.local or (self.gpus == [DEFAULT_GPU] and not self.gpu_memory):
            return []
        all_ = self.gpu_catalog()
        named = [o for g in self.gpus for o in all_ if o["id"] == g]
        lo, hi = self.gpu_memory or (0, -1)
        return named + [o for o in all_ if lo <= o["memory"] <= hi and o["id"] not in self.gpus]

    def parallax_price(self) -> Optional[Dict[str, float]]:
        if DEFAULT_GPU not in self.gpus:
            return None
        prices = [o["price"] for o in self.gpu_catalog() if o["id"] in PARALLAX_DEFAULT_GPUS]
        return {"min": min(prices), "max": max(prices)} if prices else None

    def limits(self) -> Dict[str, Any]:
        if self.local:
            return {"gpus": [], "maxPods": 1, "maxHours": self.max_hours, "memory": None, "cloud": None,
                    "options": [], "parallaxPrice": None, "optionsError": None, "local": True}
        options = self.gpu_options()
        return {"gpus": self.gpus, "maxPods": self.max_pods, "maxHours": self.max_hours,
                "memory": list(self.gpu_memory) if self.gpu_memory else None, "cloud": self.cloud or "SECURE",
                "options": options, "parallaxPrice": self.parallax_price(), "optionsError": None if options else self.catalog_error}

    # -- steps ---------------------------------------------------------------
    def _rp(self, *args: str) -> List[str]:
        py = self.dir / ".venv" / "bin" / "python"
        return [str(py if py.exists() else sys.executable), "deploy/runpod/runpod_cli.py", *args]

    def _rp_live(self, *args: str) -> List[str]:
        """Like _rp, through parallax_cli in this file."""
        argv = self._rp(*args)
        argv[1] = str(Path(__file__).resolve())
        return argv

    def _rp_pod_videos(self, *args: str) -> List[str]:
        """Like _rp_live, but the GPUs download their own match videos through this machine (pod_videos.py,
        next to this file): nothing is kept on this disk. Without it, Parallax downloads them here."""
        argv = self._rp_live(*args)
        if POD_VIDEOS.exists():
            argv[1] = str(POD_VIDEOS)
        return argv

    def _env(self) -> Dict[str, str]:
        env = dict(os.environ, PYTHONUNBUFFERED="1", **{ANALYSED_ENV: os.path.abspath(self.analysed_path),
                                                              RECHECK_ENV: os.path.abspath(self.recheck_path)})
        if self.ssh_key:
            env["RUNPOD_SSH_KEY"] = str(self.ssh_key)
        if self.engine:
            env.update(self.engine.env())
        return env

    def _spawn(self, name: str, argv: List[str], stdin_text: Optional[str] = None) -> None:
        self.state["current"] = name
        self.state["next"] = None
        log_path = self.state_dir / "logs" / f"{self.state.get('swarm') or 'runner'}.log"
        try:
            self.step = Step(name, argv, self.dir, self._env(), log_path, self.tail, stdin_text, self.popen, self.killpg)
        except OSError as e:
            self.state.update(phase="error", current=None, endedAt=int(self.clock() * 1000))
            self._note(f"Couldn't run Parallax's {name} step: {e}")

    def _advance(self) -> None:
        self._time_limits()
        if self.step:
            code = self.step.poll()
            if code is None:
                self._watchdog()
                if self.state.get("phase") == "running":
                    self._ensure_event()
                    if self.step.name == "live" and self.clock() - self.analysed_at >= ANALYSED_EVERY_S:
                        self._save_analysed()
                        self._rechecks()
                return
            name = self.step.name
            self.step = None
            self.state["current"] = None
            self._finished(name, code)
            self._save()
        if not self.state.get("next"):
            return
        for _ in range(4):  # steps that finish at once (loading the event, nothing to terminate) chain on
            nxt = self.state.get("next")
            if not nxt or self.step:
                break
            self._begin(nxt)
            if self.state.get("next") == nxt and not self.step:
                break  # waiting on something; try again next tick
        self._save()

    def _save_analysed(self) -> Optional[List[str]]:
        """Writes the event's matches on the team board, whoever analysed them, where live mode reads
        them. None if the team's database can't be read now."""
        self.analysed_at = self.clock()
        event = self.state.get("event") or ""
        try:
            keys = ra.analysed_matches(self.db, event)
        except ra.HttpError as e:
            self.log(f"couldn't check which matches are already analysed: {e}")
            return None
        self.state_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.analysed_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(keys))
        tmp.replace(self.analysed_path)
        return keys

    def _rechecks(self, running: bool = True) -> None:
        """The matches someone asked on the dashboard to have checked again: writes the ones still to do where
        live mode reads them, and says on the team board (`ai-recheck-<event>`) how this machine's went."""
        event, now = self.state.get("event") or "", int(self.clock() * 1000)
        doc_id = f"ai-recheck-{ra.slug(event)}"
        try:
            asked = recheck_requests(self.db.get(f"recheck-{event}"), event)
            doc = self.db.get(doc_id) or {"_id": doc_id, "type": "ai-recheck", "event": event}
            told = {k: v for k, v in (doc.get("matches") or {}).items() if isinstance(v, dict)}
            before = dict(told)
            run = self.swarm().get("run") or {}
            for key, it in (run.get("items") or {}).items():
                m = RECHECK_KEY.match(key)
                if not m or not isinstance(it, dict):
                    continue
                label, at, old = recheck_label(m.group(1)), int(m.group(2)), told.get(recheck_label(m.group(1))) or {}
                if (ra._num(old.get("asked")) or 0) > at or (old.get("asked") == at and old.get("state") in ("done", "failed")):
                    continue
                state = it.get("status") if it.get("status") in ("done", "failed") else "running"
                if state == "running" and not running:
                    # Stopped halfway: it waits for the next run.
                    if old.get("asked") == at and old.get("by") == self.slug:
                        del told[label]
                elif state != "running" or old.get("asked") != at or now - (ra._num(old.get("at")) or 0) > RECHECK_CLAIM_S * 500:
                    told[label] = {"asked": at, "state": state, "by": self.slug, "at": _ms(it.get("finished_at")) or now}
            if told != before:
                self.db.put(dict(doc, matches=told, updatedAt=now), overwrite=False)
        except ra.HttpError as e:
            self.log(f"couldn't update the matches to check again: {e}")
            return

        def open_(mk: str, at: int) -> bool:
            last = told.get(recheck_label(mk)) or {}
            if last.get("asked") != at:
                return True
            taken = last.get("by") != self.slug and now - (ra._num(last.get("at")) or 0) < RECHECK_CLAIM_S * 1000
            return last.get("state") == "running" and not taken

        todo = [{"match": mk, "at": at} for mk, at in sorted(asked.items(), key=lambda x: (x[1], [int(n) for n in re.findall(r"\d+", x[0])]))
                if open_(mk, at)]
        self.state_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.recheck_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(todo))
        tmp.replace(self.recheck_path)

    def _read_analysed(self) -> List[str]:
        """The last list saved (another event's matches in it match nothing)."""
        try:
            keys = json.loads(self.analysed_path.read_text())
        except (OSError, ValueError):
            return []
        return [k for k in keys if str(k).startswith(f"{self.state.get('event')}_")] if isinstance(keys, list) else []

    def _watchdog(self) -> None:
        now = self.clock()
        if self.step and self.step.interrupted_at and now - self.step.interrupted_at > GRACE_S:
            self.log(f"{self.step.name} didn't exit after Ctrl-C; killing it")
            self.step.signal(signal.SIGKILL)
            self.step.interrupted_at = now

    def _time_limits(self) -> None:
        """Also between commands: a local run can wait on calibration for hours with nothing running."""
        now = self.clock()
        started = (self.state.get("startedAt") or 0) / 1000
        limit = float(self.state.get("hours") or self.max_hours) * 3600 + WATCHDOG_EXTRA_S
        if self.state.get("phase") == "running" and started and now - started > limit:
            self.stop("Stopped: past the run's time limit.")
        elif self.state.get("phase") == "starting" and started and now - started > STARTING_LIMIT_S:
            self.stop(f"Stopped: the GPUs weren't ready {STARTING_LIMIT_S // 60} minutes after Start.")

    def _begin(self, name: str) -> None:
        s = self.state
        swarm = s.get("swarm") or ""
        if name == "load":
            if self._load_event():
                s["next"] = "calibrate" if self.local else "up"
            return
        if name == "calibrate" and self.local:
            s["phase"] = "running"
            self._calibrate()
            return
        if name == "live":
            s["phase"] = "running"
            analysed = self._save_analysed()
            if analysed is None:
                # Without the list, matches another machine finished would be analysed again. Give the
                # team's database a moment, but don't hold up a run (and GPUs that bill) for long.
                self.board_wait_since = self.board_wait_since or self.clock()
                if self.clock() - self.board_wait_since < BOARD_WAIT_S:
                    s["message"] = BOARD_WAIT
                    return
                analysed = self._read_analysed()
            self.board_wait_since = None
            if s.get("message") == BOARD_WAIT:
                s["message"] = f"Following {s.get('event')} for match videos."
            if analysed:
                self.log(f"{len(analysed)} matches of {s.get('event')} are already analysed; skipping them")
            self._rechecks()
        if name == "live" and self.local:
            # Parallax ignores --config-json when it resumes a saved run (after a restart), so update it first.
            sw = self.swarm()
            dropped, tuned = drop_analysed(sw, analysed), apply_job_knobs(sw, self.job_knobs)
            if dropped or tuned:
                self._write_swarm(sw)
            # --local: each match goes to the Parallax app here and its results land in its database.
            # The app is the parallax-app service's, so live mode mustn't restart it.
            self._spawn("live", self._rp_live("swarm", "live", "--name", swarm, "--event", s.get("event") or "",
                                              "--local", "--local-url", self.app_url, "--no-restart-each",
                                              "--config-json", json.dumps(self.job_knobs, sort_keys=True),
                                              "--hours", f"{self.hours_left():g}"))
            return
        if name == "up":
            args = ["swarm", "up", "--name", swarm, "--count", str(s.get("count") or 1),
                    "--yes", "--secrets-from-env", *self.up_flags()]
            if s.get("gpu"):
                args += ["--gpu", s["gpu"]]
            if self.cloud:
                args += ["--cloud", self.cloud]
            self._spawn("up", self._rp(*args))
        elif name == "live":
            sw = self.swarm()
            released, tuned = release_gone_pods(sw), apply_job_knobs(sw)
            dropped = drop_analysed(sw, analysed)  # after the release, which puts a lost GPU's match back
            if released or tuned or dropped:
                self._write_swarm(sw)
            self._spawn("live", self._rp_pod_videos("swarm", "live", "--name", swarm, "--event", s.get("event") or "",
                                                    "--config-json", json.dumps(JOB_KNOBS, sort_keys=True),
                                                    "--auto-import", "--hours", f"{float(s.get('hours') or self.max_hours):g}",
                                                    "--terminate-when-done"))
        elif name == "pull":
            self._spawn("pull", self._rp("swarm", "pull", "--name", swarm))
        elif name in ("terminate", "terminate-force"):
            if not self._billing_members():
                self._done()
                return
            args = ["swarm", "terminate", "--name", swarm] + (["--force"] if name == "terminate-force" else [])
            self._spawn(name, self._rp(*args), stdin_text=f"terminate swarm {swarm}\n")
        elif not self._begin_extra(name):
            self._note(f"Unknown step {name}.")
            s["next"] = None

    def _calibrate(self) -> None:
        """Before a run here goes live: the event's cameras calibrated by Parallax's app (it fetches
        the footage itself) and confirmed, since nobody is at the app to confirm them. Rented GPUs
        do the same in pod_videos.py. Without a main camera every match would fail at once, so
        until there is one (a new event has no match videos yet) it tries again every 10 minutes."""
        s, now = self.state, self.clock()
        c = s.setdefault("calib", {})
        tries = c.setdefault("tries", {})
        if now - float(c.get("polled") or 0) < CALIB_POLL_S:
            return
        c["polled"] = now
        if c.get("retryAt"):
            if now < c["retryAt"]:
                return
            c["retryAt"] = None
            # Start over, confirmations included: one that didn't take gets another go.
            tries.clear()
        event = s.get("event") or ""
        try:
            code, res = self.request("GET", f"{self.app_url}/api/calibration/auto/status?event={event}", None, None, 30)
        except ra.HttpError as e:
            code, res = 0, str(e)
        if code != 200 or not isinstance(res, dict):
            self.log(f"couldn't check {event}'s calibration ({code or res})")
            return
        cams = {k: v for k, v in (res.get("cameras") or {}).items() if isinstance(v, dict)}
        statuses = {k: str(v.get("status") or "") for k, v in cams.items()}
        what, cam = calibration_step(statuses, tries)
        if what in ("start", "redo") and cam:
            tries[cam] = tries.get(cam, 0) + 1
            self._note(f"Calibrating {event}'s {cam} camera from its match videos (try {tries[cam]}).")
            self._app_post("/api/calibration/auto/run", {"event": event, "camera": cam, "force": True})
        elif what == "confirm" and cam:
            tries["confirm:" + cam] = 1
            said = self._app_post("/api/calibration/auto/confirm", {"event": event, "camera": cam})
            self.log(f"confirmed {event} {cam} camera calibration: {said[:160]}")
        elif what == "wait":
            busy = ", ".join(f"{k} {v}" for k, v in sorted(statuses.items()))
            msg = f"Calibrating {event}'s cameras ({busy}). Matches start once the main camera is done."
            if msg != s.get("message"):
                self._note(msg)
        elif what == "done":
            main = statuses.get("main")
            if main in ("verified", "confirmed") or (statuses and "main" not in statuses):
                bad = sorted(k for k, v in statuses.items() if v not in SETTLED)
                self._note(f"Cameras calibrated" + (f" (not {', '.join(bad)}; matches run without them)" if bad else "") +
                           f". Following {event} for match videos.")
                s["next"] = "live"
            else:
                why = (cams.get("main") or {}).get("reason") or (f"it's {main}" if main else "no result")
                c["retryAt"] = now + CALIB_RETRY_S
                self._note(f"{event}'s main camera isn't calibrated yet ({str(why)[:160]}). Trying again in "
                           f"{CALIB_RETRY_S / 60:.0f} minutes; matches start once it is.")

    def _app_post(self, path: str, body: Dict[str, Any]) -> str:
        """POST to the Parallax app here; what it said back, for the log."""
        try:
            code, res = self.request("POST", f"{self.app_url}{path}", body, None, 60)
        except ra.HttpError as e:
            return str(e)
        return json.dumps(res)[:300] if code == 200 else f"HTTP {code}: {json.dumps(res)[:200]}"

    def _begin_extra(self, name: str) -> bool:
        """Steps a subclass adds (the service's setup). True if it handled `name`."""
        return False

    def _finished(self, name: str, code: int) -> None:
        s = self.state
        last = self.tail[-1] if self.tail else ""
        if name == "live":
            self._rechecks(running=False)
        if name == "up":
            ready = [m for m in self._members() if m.get("status") == "ready"]
            if s.get("phase") == "stopping":
                return  # stop() already chose the next step
            if ready:
                s["next"] = "live"
                if len(ready) < int(s.get("count") or 1):
                    self._note(f"Only {len(ready)} of {s.get('count')} GPUs came up; carrying on with {len(ready)}.")
            else:
                s["phase"] = "stopping"
                s["failed"] = up_failure(self._members(), last)
                s["next"] = "terminate"
                self._note(s["failed"])
        elif name == "live":
            self.cancel_pod_insights()
            if s.get("phase") == "stopping":
                return
            # Live mode ended on its own (--hours reached, then drained): it pulls and
            # terminates the GPUs itself; terminate whatever might be left.
            s["phase"] = "finishing"
            s["next"] = "terminate"
            if code:
                s["failed"] = f"Parallax's live mode exited (code {code}). {last}".strip()
        elif name == "pull":
            s["next"] = "terminate"
        elif name == "terminate":
            s["next"] = "terminate-force" if code and self._billing_members() else None
            if not s["next"]:
                self._done()
        elif name == "terminate-force":
            if self._billing_members():
                self._check_gone()
            if self._billing_members():
                s["failed"] = LEFTOVER
            self._done()

    def _done(self) -> None:
        s = self.state
        now = self.clock()
        s["endedAt"] = int(now * 1000)
        cost = sum(member_cost(m, now, self._pauses(m, now)) for m in self._members())
        s["cost"] = round(cost, 2)
        s["next"] = None
        s["current"] = None
        s["alert"] = False  # a failed run shows as an error anyway
        if self.local:
            s["cost"] = None
            s["phase"] = "error" if s.get("failed") else "idle"
            s["message"] = s["failed"] if s.get("failed") else f"Finished {s.get('event')} on this computer."
        elif s.get("failed"):
            s["phase"] = "error"
            s["message"] = f"{s['failed']} GPU time so far: about ${cost:.2f}."
        else:
            s["phase"] = "idle"
            s["message"] = f"Finished {s.get('event')}. GPU time: about ${cost:.2f}."
        self.log(s["message"])

    def _check_gone(self) -> bool:
        """Ask RunPod about the pods Parallax still counts as rented. One RunPod no longer has
        (404) isn't billing: Parallax's swarm file can miss a deletion. True if any were gone."""
        self.gone_checked = now = self.clock()
        try:
            key = self.runpod_key()
        except Exception as e:  # the cloud service fetches the key; it may be unreachable
            self.log(f"couldn't get the RunPod key to check the GPUs: {e}")
            return False
        if not key:
            return False
        ended = self.state.get("endedAt")
        at = min(now, ended / 1000) if ended else now
        gone = self.state.setdefault("gone", {})
        found = False
        for m in self._billing_members():
            try:
                code, _ = self.request("GET", RUNPOD_POD.format(id=m["pod_id"]), None, {"Authorization": f"Bearer {key}"}, 15)
            except ra.HttpError:
                continue
            if code == 404:
                gone[m["pod_id"]] = at
                found = True
                self.log(f"RunPod no longer has {m['pod_id']}; it isn't billing")
        if found:
            self._save()
        return found

    def _terminate_leftovers(self) -> None:
        """DELETE each pod Parallax still counts as rented, straight through RunPod's API."""
        try:
            key = self.runpod_key()
        except Exception as e:  # the cloud service fetches the key; it may be unreachable
            self.log(f"couldn't get the RunPod key to terminate leftover GPUs: {e}")
            return
        if not key:
            return
        for m in self._billing_members():
            try:
                code, _ = self.request("DELETE", RUNPOD_POD.format(id=m["pod_id"]), None, {"Authorization": f"Bearer {key}"}, 30)
            except ra.HttpError as e:
                self.log(f"terminating leftover GPU {m['pod_id']} failed: {e}")
                continue
            if code in (200, 204, 404):
                self.log(f"asked RunPod to terminate leftover GPU {m['pod_id']}")
            else:
                self.log(f"RunPod answered {code} terminating leftover GPU {m['pod_id']}")

    def _recheck_leftovers(self) -> None:
        """A run that ended unsure whether its GPUs were given back: once RunPod confirms
        they're all gone, it's a finished run, not an error."""
        s = self.state
        if s.get("phase") != "error" or s.get("failed") != LEFTOVER or self.step:
            return
        if self.clock() - self.gone_checked < GONE_CHECK_S:
            return
        # Ask RunPod to terminate them again (not just whether they're gone): a pod that
        # survived the forced stop keeps billing until something deletes it.
        self._terminate_leftovers()
        if self._billing_members() and not self._check_gone():
            return
        if self._billing_members():
            return
        cost = s.get("cost")
        s["failed"] = None
        s["phase"] = "idle"
        s["message"] = f"Finished {s.get('event')}. RunPod confirmed the GPUs are gone." + (
            f" GPU time: about ${cost:.2f}." if isinstance(cost, (int, float)) else "")
        self.log(s["message"])
        self._save()

    def _run_items(self) -> List[Dict[str, Any]]:
        run = self.swarm().get("run")
        items = run.get("items") if isinstance(run, dict) else None
        return [it for it in (items or {}).values() if isinstance(it, dict)] if isinstance(items, dict) else []

    def _queue_activity(self, sw: Optional[Dict[str, Any]] = None) -> Dict[str, str]:
        """Parallax drops /job/active before the live driver finishes saving the replay.
        Keep showing that match, then the backlog, until the next job appears."""
        if not (self.local and self.state.get("phase") == "running" and self.step and self.step.name == "live"):
            return {}
        run = (self.swarm() if sw is None else sw).get("run")
        items = run.get("items") if isinstance(run, dict) else None
        if not isinstance(items, dict):
            return {}
        waiting = 0
        current = None
        for key, item in items.items():
            if not isinstance(item, dict):
                continue
            if item.get("status") == "running":
                current = (item.get("match_key") or key, item.get("driver_status"), item.get("message"))
            elif item.get("status") in ("pending", "retry"):
                waiting += 1
        queue = f"{waiting} {'match' if waiting == 1 else 'matches'} queued"
        if current:
            match, driver, message = current
            task = {"finalizing": "Finishing replay", "starting": "Starting video analysis", "loading_event": "Loading event",
                    "fvs": message}.get(driver) or "Assigned to this GPU"
            return {"match": match, "status": "running", "message": f"{task} · {queue}" if waiting else task}
        if waiting:
            return {"match": "Video queue", "status": "queued", "message": queue}
        return {}

    def matches_waiting(self) -> bool:
        """A local live run with a match running or queued: the GPU is about to be needed."""
        return any(it.get("status") in QUEUED for it in self._run_items())

    def note_memory(self, memory: Optional[Tuple[float, float]]) -> None:
        """Logs what's using the memory once each time it nearly fills, for whoever reads the log after a freeze."""
        used = memory[0] / memory[1] if memory and memory[1] else 0.0
        if self.memory_high:
            self.memory_high = used >= APP_RESTART_RAM - 0.1
        elif used >= APP_RESTART_RAM:
            self.memory_high = True
            self.log(f"memory {used:.0%} full ({memory[0] / 1024:.1f} of {memory[1] / 1024:.1f} GB): {biggest_processes()}")

    def maybe_restart_app(self, parallax: Optional[Dict[str, Any]], gpus: Optional[List[Dict[str, Any]]],
                          other_gpu_work: bool = False, memory: Optional[Dict[str, Any]] = None) -> bool:
        """Between matches of a local live run, give Parallax a fresh app process if GPU memory or RAM is nearly full."""
        s = self.state
        if not (self.local and s.get("phase") == "running" and s.get("current") == "live"):
            return False
        p = parallax or {}
        if other_gpu_work or not p.get("reachable") or p.get("job") or self.clock() - self.app_restarted_at < 300:
            return False  # local insights' model isn't Parallax's to free
        cards = [g for g in gpus or [] if isinstance(g, dict) and isinstance(g.get("memUsedMb"), (int, float))
                 and isinstance(g.get("memTotalMb"), (int, float)) and g["memTotalMb"] > 0]
        used = max((g["memUsedMb"] / g["memTotalMb"] for g in cards), default=0.0)
        why = f"GPU memory {used:.0%} full" if self.app_restart_vram and used >= self.app_restart_vram else None
        ram = memory or {}
        # A container's figure counts cached files, which aren't a shortage.
        if not why and self.app_restart_ram and ram.get("totalMb") and not ram.get("container"):
            used = (ram.get("usedMb") or 0) / ram["totalMb"]
            if used >= self.app_restart_ram and self.clock() - self.ram_restarted_at >= APP_RESTART_RAM_S:
                why = f"memory {used:.0%} full"
        if not why or any(it.get("status") == "running" for it in self._run_items()):
            return False
        try:
            active = self.run_cmd(["systemctl", "--user", "is-active", "--quiet", "parallax-app.service"], timeout=15)
            if active.returncode:
                return False  # not the service's app: someone runs it by hand
            self.run_cmd(["systemctl", "--user", "restart", "--no-block", "parallax-app.service"], timeout=30)
        except (OSError, subprocess.SubprocessError) as e:
            self.log(f"couldn't restart parallax-app: {e}")
            return False
        self.app_restarted_at = self.clock()
        if why.startswith("memory"):
            self.ram_restarted_at = self.app_restarted_at
        self.event_checked = 0.0  # load the event again as soon as it answers
        self.log(f"restarting parallax-app between matches: {why}")
        return True

    def hours_left(self) -> float:
        """Live mode counts its hours from when it starts, so a restart mustn't hand it the whole budget again."""
        hours = float(self.state.get("hours") or self.max_hours)
        started = (self.state.get("startedAt") or 0) / 1000
        used = (self.clock() - started) / 3600 if started else 0.0
        return round(max(0.05, hours - max(0.0, used)), 2)

    def _load_event(self) -> bool:
        """The local app has to know the event: the live mode imports into it, and the results come from it."""
        event = self.state.get("event")
        try:
            status, res = self.request("POST", f"{self.app_url}/api/event/load", {"event_key": event}, None, 120)
        except ra.HttpError as e:
            status, res = e.status, {"error": str(e)}
        if status == 200:
            self.event_checked = self.clock()
            self.app_wait_since = None
            return True
        why = (res or {}).get("error") if isinstance(res, dict) else None
        if self.local and status == 0:
            # The app service starts with the runner but takes a while to listen (after a reboot, say).
            now = self.clock()
            self.app_wait_since = self.app_wait_since or now
            if now - self.app_wait_since < APP_WAIT_S:
                self._note(f"Waiting for Parallax on this machine to start before loading {event}.")
                return False
        self.app_wait_since = None
        self.state.update(phase="error", next=None, endedAt=int(self.clock() * 1000))
        self._note(f"Parallax on this machine couldn't load {event}: {why or f'HTTP {status}'}. Nothing was rented.")
        return False

    def _ensure_event(self) -> None:
        """If the local app restarted, load the event again."""
        if self.clock() - self.event_checked < 60:
            return
        self.event_checked = self.clock()
        try:
            status, res = self.request("GET", f"{self.app_url}/api/status", None, None, 10)
        except ra.HttpError:
            return
        if status == 200 and isinstance(res, dict) and res.get("event_key") != self.state.get("event"):
            self.log(f"Parallax here forgot the event; loading {self.state.get('event')} again")
            try:
                self.request("POST", f"{self.app_url}/api/event/load", {"event_key": self.state.get("event")}, None, 120)
            except ra.HttpError:
                pass

    def shutdown(self, wait_s: float = 45.0) -> None:
        """The runner is going away: Ctrl-C whatever Parallax command is running, so a
        restart can pick it up again (the swarm commands re-attach) without two of
        them fighting over the swarm. Rented GPUs keep running (and billing)."""
        self.cancel_pod_insights()
        if self.engine:
            self.engine.shutdown()
        step = self.step
        if not step:
            return
        step.signal(signal.SIGINT)
        deadline = time.time() + wait_s
        while step.poll() is None and time.time() < deadline:
            time.sleep(0.5)
        if step.poll() is None:
            step.signal(signal.SIGKILL)
        self.state["next"] = step.name
        self.state["current"] = step.name
        self._save()

    # -- reporting -----------------------------------------------------------
    def swarm(self) -> Dict[str, Any]:
        name = self.state.get("swarm")
        if not name:
            return {}
        try:
            data = json.loads((self.dir / "deploy" / "runpod" / ".swarm" / f"{name}.json").read_text())
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def _write_swarm(self, sw: Dict[str, Any]) -> None:
        """Only while no Parallax process is running: it keeps the file in memory and saves it often."""
        path = self.dir / "deploy" / "runpod" / ".swarm" / f"{self.state.get('swarm')}.json"
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(sw, indent=1))
        tmp.replace(path)

    def _members(self, sw: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
        """This run's pods (a swarm is reused when an event runs again the next day)."""
        since = (self.state.get("startedAt") or 0) / 1000
        sw = self.swarm() if sw is None else sw
        gone = self.state.get("gone") or {}
        out = []
        for m in sw.get("members") or []:
            if not (isinstance(m, dict) and m.get("pod_id") and (m.get("backend") or "pod") == "pod"):
                continue
            if m["pod_id"] in gone and m.get("status") != "terminated":
                m = dict(m, status="terminated", terminated_at=gone[m["pod_id"]])
            if m.get("status") != "terminated" or float(m.get("terminated_at") or 0) >= since:
                out.append(m)
        return out

    def _billing_members(self) -> List[Dict[str, Any]]:
        """Anything `swarm terminate` would still act on (stopped pods keep a billed volume)."""
        return [m for m in self._members() if m.get("status") != "terminated"]

    def _pauses(self, m: Dict[str, Any], now: float) -> list:
        """Store stop/resume transitions across restarts. Lost SSH alone still bills."""
        pauses = self.state.setdefault("pauses", {}).setdefault(m["pod_id"], [])
        paused = bool(pauses and pauses[-1][1] is None)
        if not paused and m.get("status") == "stopped":
            stopped = ra._num(m.get("stopped_at"))
            pauses.append([min(now, stopped) if stopped is not None else now, None])
            self._save()
        elif paused and m.get("status") in BILLING:
            pauses[-1][1] = now
            self._save()
        return pauses

    def _rental_periods(self, m: Dict[str, Any], now: float) -> List[Tuple[float, float]]:
        if self.state.get("endedAt") is not None:
            now = min(now, self.state["endedAt"] / 1000)
        return member_periods(m, now, self._pauses(m, now))

    def block(self) -> Dict[str, Any]:
        """The `runner` field of the coordinator's status doc."""
        s, now = self.state, self.clock()
        sw = self.swarm() if s.get("swarm") else {}
        run = sw.get("run") or {}
        items = run.get("items") or {}
        pods = []
        periods = []
        total = 0.0
        for m in self._members(sw) if sw else []:
            spans = self._rental_periods(m, now)
            periods.extend(spans)
            cost = rental_seconds(spans) / 3600 * float(m.get("cost_per_hr") or 0)
            total += cost
            cur = (run.get("current") or {}).get(m["pod_id"])
            pods.append({
                "id": m["pod_id"], "status": m.get("status"),
                "gpu": m.get("gpu_name") or (m.get("gpu_priority") or [None])[0],
                "costPerHour": ra._num(m.get("cost_per_hr")), "cost": round(cost, 2),
                "match": (items.get(cur) or {}).get("match_key") if cur else None,
                "doc": f"gpu-{self.slug}-{ra.slug(m['pod_id'], 24)}",
            })
        message = s.get("message")
        activity = self._queue_activity(sw)
        if activity and not s.get("alert"):
            message = f"{activity['match']} · {activity['message']}"
        return {
            "id": self.slug, "controlId": self.control_id, "mode": "local" if self.local else "runpod",
            "state": s.get("phase", "idle"), "step": self.step.name if self.step else s.get("next"),
            "event": s.get("event"), "gpu": s.get("gpu"), "count": s.get("count"), "hours": s.get("hours"),
            "startedAt": s.get("startedAt"), "endedAt": s.get("endedAt"), "handled": s.get("handled"),
            "message": message, "alert": bool(s.get("alert")), "log": list(self.tail)[-10:],
            "limits": self.limits(), "engine": self.engine.block(s.get("event")) if self.engine else None,
            "pods": pods, "cost": round(total, 2), "runtimeMs": round(rental_seconds(periods) * 1000),
            "rechecks": True,
        }

    def _ssh_run(self, argv: List[str]) -> Tuple[int, str, str]:
        try:
            out = subprocess.run(argv, capture_output=True, text=True, timeout=20)
            return out.returncode, out.stdout, out.stderr
        except (OSError, subprocess.TimeoutExpired) as e:
            return 1, "", str(e)

    def pod_gpus(self, m: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], Optional[str]]:
        if m.get("status") == "lost":
            return [], "Not answering over SSH; RunPod may have stopped it."
        if not m.get("ssh_host"):
            return [], "Starting up: no SSH address yet."
        argv = ["ssh", "-p", str(m.get("ssh_port") or 22), "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no",
                "-o", "UserKnownHostsFile=/dev/null", "-o", "ConnectTimeout=8", "-o", "LogLevel=ERROR"]
        if self.ssh_key:
            argv += ["-i", str(self.ssh_key)]
        argv += [f"root@{m['ssh_host']}", "nvidia-smi", f"--query-gpu={ra.GPU_QUERY}", "--format=csv,noheader,nounits"]
        code, out, err = self.ssh_run(argv)
        gpus = ra.parse_nvidia_smi(out) if code == 0 else []
        if gpus:
            return gpus, None
        return [], (err.strip() or out.strip() or f"ssh exited {code}")[:200]

    def pod_doc(self, m: Dict[str, Any], sw: Dict[str, Any], now: float) -> Dict[str, Any]:
        pod_id = m["pod_id"]
        gpus, error = self.pod_gpus(m)
        history = self.pod_history.setdefault(pod_id, [])
        if gpus:
            util = [g["util"] for g in gpus if g["util"] is not None]
            history.append([int(now), round(sum(util) / len(util)) if util else None,
                            sum(g["memUsedMb"] or 0 for g in gpus),
                            max((g["tempC"] for g in gpus if g["tempC"] is not None), default=None),
                            sum(g["powerW"] or 0 for g in gpus) if any(g["powerW"] is not None for g in gpus) else None,
                            None])
        self.pod_history[pod_id] = ra.trim_history(history, now)
        gpu = m.get("gpu_name") or (gpus[0]["name"] if gpus else None) or (m.get("gpu_priority") or [None])[0]
        return {
            "_id": f"gpu-{self.slug}-{ra.slug(pod_id, 24)}",
            "type": "gpu", "source": "resonance-runner", "agentVersion": ra.VERSION,
            "name": f"{short_gpu(gpu)} · {pod_id[:8]}", "host": pod_id, "provider": "runpod",
            "role": "rented", "rentedBy": self.slug,
            "updatedAt": int(now * 1000), "startedAt": _ms(m.get("created_at")), "intervalS": self.interval,
            "uptimeMs": round(rental_seconds(self._rental_periods(m, now)) * 1000),
            "costPerHour": ra._num(m.get("cost_per_hr")),
            "gpus": gpus, "gpuError": error, "cpu": None, "memory": None, "disk": None,
            "parallax": pod_parallax(pod_id, m, sw),
            "podStatus": m.get("status"),
            "historyFields": ["t", "gpuUtil", "memUsedMb", "tempC", "powerW", "cpuUtil"],
            "history": self.pod_history[pod_id],
        }

    def report_pods(self) -> None:
        """One status doc per rented GPU; a GPU's doc goes away once it's terminated."""
        now = self.clock()
        if not self.cleaned:
            self.cleaned = True
            try:
                old = self.db.by_prefix(f"gpu-{self.slug}-")
                self.pod_docs |= {k for k, d in old.items() if d.get("source") == "resonance-runner" and d.get("rentedBy") == self.slug}
            except ra.HttpError as e:
                self.log(f"couldn't list old GPU docs: {e}")
        sw = self.swarm()
        live = [m for m in self._members(sw) if m.get("status") in BILLING] if self.state.get("swarm") else []
        wanted = set()
        for m in live:
            doc = self.pod_doc(m, sw, now)
            wanted.add(doc["_id"])
            self.db.put(doc)
            self.pod_docs.add(doc["_id"])
        for doc_id in sorted(self.pod_docs - wanted):
            try:
                self.db.delete(doc_id)
                self.pod_docs.discard(doc_id)
            except ra.HttpError as e:
                self.log(f"couldn't remove {doc_id}: {e}")


def add_results_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--no-results", action="store_true", help="don't copy results or generate insights")
    p.add_argument("--no-insights", action="store_true", help="disable AI rankings and picks even if requested at Start")
    p.add_argument("--insights-every", type=float, default=15, metavar="MINUTES",
                   help="minimum minutes between insights updates (default 15)")


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Starts and stops RunPod GPUs running Parallax for an event, from the Resonance dashboard.")
    where = p.add_argument_group("where to write (pick one)")
    where.add_argument("--key", default=os.environ.get("RESONANCE_AGENT_KEY"), help="agent key from Settings → AI insights → Our own computer (hosted site); or set RESONANCE_AGENT_KEY")
    where.add_argument("--auth-url", default=os.environ.get("RESONANCE_AUTH_URL", ra.DEFAULT_AUTH_URL))
    where.add_argument("--couch", help="CouchDB URL of a self-hosted server")
    where.add_argument("--db", default="scouting")
    where.add_argument("--user")
    where.add_argument("--password", default=os.environ.get("RESONANCE_COUCH_PASSWORD"))
    p.add_argument("--parallax-dir", required=True, type=Path, help="the Parallax checkout (with its .venv and .env)")
    p.add_argument("--name", default=os.environ.get("RESONANCE_AGENT_NAME") or socket.gethostname(), help="runner name on the GPU page")
    p.add_argument("--gpu", action="append", help="RunPod GPU type the dashboard may pick, e.g. \"NVIDIA GeForce RTX 5090\" (repeatable; the first is "
                   "preselected). \"default\" leaves it to Parallax: 48 GB cards (A40, RTX A6000, L40S, RTX 6000 Ada). Default: default")
    p.add_argument("--gpu-memory", default=f"{GPU_MEMORY[0]}-{GPU_MEMORY[1]}",
                   help="also offer any RunPod card with this much memory, in GB, with its price (default %(default)s; \"none\" = only --gpu)")
    p.add_argument("--max-pods", type=int, default=2, help="most GPUs one run may rent (default 2)")
    p.add_argument("--max-hours", type=float, default=10.0, help="longest run (default 10 hours)")
    p.add_argument("--cloud", choices=("SECURE", "COMMUNITY"), help="RunPod cloud (default: Parallax's choice)")
    p.add_argument("--app", default="http://127.0.0.1:8004", help="the local Parallax app (default http://127.0.0.1:8004)")
    p.add_argument("--ssh-key", type=Path, help="private key Parallax uses for the pods (sets RUNPOD_SSH_KEY)")
    p.add_argument("--local-gpu", action="store_true", help="rent nothing: run events on this machine's own GPU")
    p.add_argument("--app-restart-vram", type=int, default=round(APP_RESTART_VRAM * 100), metavar="PCT",
                   help="with --local-gpu: between matches, restart parallax-app when GPU memory is at least PCT%% full "
                        "(0: never)")
    p.add_argument("--app-restart-ram", type=int, default=round(APP_RESTART_RAM * 100), metavar="PCT",
                   help="with --local-gpu: the same when this computer's memory is at least PCT%% full, at most every "
                        f"{APP_RESTART_RAM_S // 60} minutes (default %(default)s; 0 = never)")
    p.add_argument("--insights-only", action="store_true", help="Local rankings only; no Parallax server, video jobs or rentals")
    p.add_argument("--no-sam3-compile", action="store_true",
                   help="with --local-gpu: don't compile SAM3 (torch.compile is very slow on AMD GPUs)")
    p.add_argument("--gpu-cmd", help="command printing this machine's GPU stats, as resonance_agent.py's --gpu-cmd "
                   "(with --local-gpu; default nvidia-smi, else rocm-smi)")
    p.add_argument("--state-dir", type=Path, default=Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state") / "resonance-runner")
    p.add_argument("--interval", type=float, default=15.0, help="seconds between status updates (default 15)")
    add_results_args(p)
    p.add_argument("--insights-python", default=os.environ.get("RESONANCE_INSIGHTS_PYTHON"),
                   help="with --local-gpu only: GPU Python for insights_llm.py (or RESONANCE_INSIGHTS_PYTHON)")
    p.add_argument("--team", default=os.environ.get("RESONANCE_TEAM"), help="self-hosted team number for picks (or RESONANCE_TEAM)")
    p.add_argument("--version", action="version", version=ra.VERSION)
    args = p.parse_args(argv)

    try:
        gpu_memory = parse_memory(args.gpu_memory)
    except ValueError as e:
        p.error(str(e))
    if bool(args.key) == bool(args.couch):
        p.error("give either --key (hosted) or --couch (self-hosted)")
    if args.insights_only and (not args.local_gpu or not args.insights_python or args.no_results or args.no_insights):
        p.error("--insights-only requires --local-gpu and --insights-python with insights enabled")
    if not args.insights_only and not (args.parallax_dir / "deploy" / "runpod" / "runpod_cli.py").exists():
        p.error(f"{args.parallax_dir} isn't a Parallax checkout (no deploy/runpod/runpod_cli.py)")
    stamp = lambda m: print(f"{datetime.now().strftime('%H:%M:%S')} {m}", flush=True)  # noqa: E731
    if not args.local_gpu:  # Parallax downloads it itself the first time it runs detection here
        fetch_downloaded_weights(args.parallax_dir, log=stamp)
    db = ra.Database(key=args.key, auth_url=args.auth_url, couch=args.couch, db=args.db, user=args.user, password=args.password)
    interval = max(5.0, args.interval)
    runner = Runner(db, args.name, args.parallax_dir, gpus=args.gpu or [DEFAULT_GPU],
                    max_pods=max(1, args.max_pods), max_hours=max(0.5, args.max_hours), cloud=args.cloud,
                    app_url=args.app, ssh_key=args.ssh_key, state_dir=args.state_dir, interval=interval, log=stamp,
                    gpu_memory=gpu_memory, local=args.local_gpu, compile_sam3=not args.no_sam3_compile)
    runner.app_restart_vram = min(100, max(0, args.app_restart_vram)) / 100
    runner.app_restart_ram = min(100, max(0, args.app_restart_ram)) / 100
    if args.local_gpu and not args.insights_only and fvs_engine:
        runner.engine = fvs_engine.Engine(args.state_dir, args.parallax_dir, log=stamp)
    machine = ra.Machine(gpu_cmd=args.gpu_cmd, has_gpu=args.local_gpu)
    app = None if args.insights_only else ra.Parallax(args.app)
    agent = ra.Agent(db, app, machine, args.name, None, interval, log=stamp, role="coordinator")
    if args.insights_only:
        runner.state = {"phase": "idle"}
        agent.extras["runner"] = lambda: {"id": runner.slug, "mode": "local", "state": "idle", "insightsOnly": True}
    else:
        agent.extras["runner"] = runner.block
    if args.local_gpu:
        agent.configure_insights(args)
    else:
        runner.configure_pod_insights(agent, enabled=not (args.no_insights or args.no_results),
                                      every=args.insights_every, team=args.team if args.couch else None)
    what = "local AI insights only"
    if not args.insights_only:
        gpu = "this machine's GPU" if args.local_gpu else f"up to {runner.max_pods} x {', '.join(runner.gpus)}"
        what = f"Parallax in {args.parallax_dir}; {gpu} for {runner.max_hours:g} h"
    stamp(f"parallax-runner {ra.VERSION}: '{args.name}' → {'hosted team database' if args.key else db.describe()}; {what}")

    def on_term(signum: int, frame: Any) -> None:
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, on_term)
    last_beat, failures = 0.0, 0
    last_queue_check, waiting = 0.0, False
    importer: Optional[threading.Thread] = None

    def import_in_background(raw: Any) -> None:
        # Minutes of metric and path requests mustn't stop the loop: Stop, the watchdog and the desktop status wait on it.
        try:
            agent.import_results(raw)
        except Exception:  # noqa: BLE001
            stamp("results import failed:\n" + traceback.format_exc(limit=8))
    doc = None
    try:
        while True:
            started = time.time()
            try:
                if not args.insights_only:
                    runner.tick()
            except ra.HttpError as e:
                stamp(f"control: {e}")
            except Exception:  # noqa: BLE001  a crash here would cut live mode off without its clean stop
                stamp("control failed:\n" + traceback.format_exc(limit=8))
            # Own-GPU insights don't require a video run. Yield immediately during
            # setup, calibration and shutdown, even between machine heartbeats.
            phase = runner.state.get("phase")
            available = phase == "idle" or (phase == "running" and runner.state.get("current") == "live")
            if available and args.local_gpu and phase == "running" and started - last_queue_check >= interval:
                # Between matches the model would take GPU memory the next match needs (16 GB cards).
                last_queue_check, waiting = started, runner.matches_waiting()
            if available and args.local_gpu and phase == "running" and waiting:
                available = False
            if agent.insights and not available:
                agent.insights.tick(None)
            if started - last_beat >= interval:
                last_beat = started
                if args.local_gpu:  # before the heartbeat, which fails when the team can't be reached
                    runner.note_memory(ra.meminfo(ra._read("/proc/meminfo") or ""))
                try:
                    doc, raw = agent.heartbeat()
                    if not args.local_gpu:
                        runner.report_pods()
                    if not args.no_results and not args.insights_only and not (importer and importer.is_alive()):
                        importer = threading.Thread(target=import_in_background, args=(raw,), daemon=True, name="import")
                        importer.start()
                    if args.local_gpu and not (importer and importer.is_alive()):  # not mid-import: its requests would fail
                        thinking = bool(agent.insights and getattr(agent.insights, "thread", None)
                                        and agent.insights.thread.is_alive())
                        runner.maybe_restart_app(doc["parallax"], doc.get("gpus"), other_gpu_work=thinking,
                                                 memory=doc.get("memory"))
                    if agent.insights and available:
                        block = {"reachable": True} if args.insights_only else doc["parallax"]
                        # Parallax retains the previous event after Stop. Only the
                        # team's selected event is authoritative outside a run.
                        if phase == "idle" and block:
                            block = dict(block, idle=True)
                        agent.insights.tick(block)
                    if runner.pod_insights:
                        runner.pod_insights.tick(doc["parallax"])
                    if failures:
                        stamp("connected again")
                    failures = 0
                except ra.HttpError as e:
                    if agent.insights:
                        agent.insights.tick(None)
                    doc = None
                    failures += 1
                    if failures == 1 or failures % 20 == 0:
                        stamp(f"couldn't update {db.describe()}: {e}")
            if args.local_gpu:
                runner.desktop_activity(doc, agent.extras["insights"]())
            time.sleep(max(0.5, TICK_S - (time.time() - started)))
    except KeyboardInterrupt:
        if agent.insights:
            agent.insights.shutdown()
        runner.shutdown()
        if runner.state.get("phase") in ACTIVE:
            stamp(f"stopped in the middle of {runner.state.get('event')}: rented GPUs keep running (and billing) "
                  "until the runner is back, which picks the run up again")
        else:
            stamp("stopped")
        return 0


if __name__ == "__main__":
    sys.exit(parallax_cli(sys.argv[1:]) if sys.argv[1:2] == ["swarm"] else main())
