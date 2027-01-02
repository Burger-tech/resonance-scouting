#!/usr/bin/env python3
"""Resonance Scouting agent: GPU status and Parallax results for your team.

Runs next to Parallax (https://github.com/Paradox2102/frc-vision-scorer), the
open-source vision scouting system from FRC 2102. Every few seconds it writes
the machine's GPU, CPU and memory use plus Parallax's current job to your
team's scouting database (the web dashboard's GPU page reads it). Whenever
Parallax finishes a match it reads the event's scouting metrics from
Parallax's API and writes one small summary per team, which the dashboard and
tablets show next to people's reports.

Nothing here touches Parallax's code or data: it only reads Parallax's local
HTTP API. Standard library only, Python 3.10+.

Hosted (scout.chatfieldrobotics.org), with a key from Settings → AI insights → Our own computer:
    python3 resonance_agent.py --key rsa_...

Self-hosted server (talks to CouchDB directly):
    python3 resonance_agent.py --couch http://192.168.1.20:5984 --db scouting

Not on the GPU machine (e.g. a laptop using Parallax's `rp tunnel`):
    python3 resonance_agent.py --key rsa_... --parallax http://localhost:8014 \\
        --gpu-cmd "rp ssh -- nvidia-smi --query-gpu=$QUERY --format=csv,noheader,nounits"

Run with --help for every option. See agent/README.md for the event-day guide.
"""
from __future__ import annotations

import argparse
import base64
from http.client import HTTPException
import importlib.util
import json
import math
import os
import re
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

VERSION = "1.6.0"
USER_AGENT = f"resonance-agent/{VERSION}"
DEFAULT_AUTH_URL = "https://auth.chatfieldrobotics.org"
DEFAULT_PARALLAX = "http://127.0.0.1:8004"

#: nvidia-smi fields, in the order parse_nvidia_smi expects them.
GPU_QUERY = "index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit,fan.speed,clocks.sm"
#: How much history the GPU doc keeps for the dashboard's charts.
HISTORY_S = 30 * 60
#: While Parallax isn't running a job, the GPU doc is rewritten at most this often (it still samples every
#: --interval, so the charts keep their detail). Every write is a new revision that every dashboard and
#: tablet downloads in full, history included.
IDLE_WRITE_S = 60.0
#: Parallax metrics we summarise, with the payload versions this agent understands.
METRICS = {"cycles": 1, "movement": 1, "defense": 1, "auto_paths": 2, "shift_heatmap": 2}
ENVELOPE_SCHEMA = ("frc-vision-scorer.scouting", 1)
#: Points kept per auto routine path (the dashboard draws a small field).
PATH_POINTS = 40
#: Whole-match robot paths keep about one point per this many seconds.
MATCH_PATH_STEP_S = 1.0
#: Version of `ai-match-*` documents: 2 added each point's match time (for the dashboard's replay).
MATCH_DOC_SCHEMA = 2
#: Path pieces shorter than this are dropped: mostly a label jumping between robots.
MATCH_PATH_MIN_S = 2.0
#: Matches whose robot paths one import fetches at most (the rest come next time).
MATCH_PATHS_PER_IMPORT = 12
#: Re-import results at least this often even when no new match finished.
IMPORT_EVERY_S = 10 * 60

DONE_STATUSES = {"complete", "completed", "done", "finished"}
FAILED_STATUSES = {"error", "failed", "failure"}


# ---------------------------------------------------------------------------
# Small helpers (pure, unit-tested)
# ---------------------------------------------------------------------------

def slug(value: str, limit: int = 40) -> str:
    s = re.sub(r"[^A-Za-z0-9]+", "-", str(value)).strip("-").lower()
    return s[:limit] or "x"


def _num(value: Any) -> Optional[float]:
    """A float from nvidia-smi or JSON, or None for N/A, blanks and junk."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    s = str(value).strip()
    if not s or s.startswith("[") or s.upper() in ("N/A", "NAN"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _round(value: Optional[float], digits: int = 1) -> Optional[float]:
    return None if value is None else round(value, digits)


def parse_nvidia_smi(text: str) -> List[Dict[str, Any]]:
    """Rows from `nvidia-smi --query-gpu=GPU_QUERY --format=csv,noheader,nounits`."""
    gpus = []
    for line in text.splitlines():
        cells = [c.strip() for c in line.split(",")]
        if len(cells) < 10:
            continue
        index = _num(cells[0])
        gpus.append({
            "index": int(index) if index is not None else len(gpus),
            "name": cells[1],
            "util": _round(_num(cells[2]), 0),
            "memUsedMb": _round(_num(cells[3]), 0),
            "memTotalMb": _round(_num(cells[4]), 0),
            "tempC": _round(_num(cells[5]), 0),
            "powerW": _round(_num(cells[6]), 0),
            "powerLimitW": _round(_num(cells[7]), 0),
            "fanPct": _round(_num(cells[8]), 0),
            "clockMhz": _round(_num(cells[9]), 0),
        })
    return gpus


#: AMD's counterpart of nvidia-smi (ROCm), read when there's no nvidia-smi.
ROCM_SMI = ["rocm-smi", "--showproductname", "--showuse", "--showmeminfo", "vram", "--showtemp", "--showpower", "--json"]


def parse_rocm_smi(text: str) -> List[Dict[str, Any]]:
    """GPUs from `rocm-smi ... --json` ({"card0": {"GPU use (%)": "12", ...}}), in the same shape as
    parse_nvidia_smi. Its key names vary between ROCm versions, so they're matched loosely."""
    try:
        data = json.loads(text)
    except ValueError:
        return []
    if not isinstance(data, dict):
        return []

    def pick(card: Dict[str, Any], *needles: str) -> Optional[str]:
        for needle in needles:
            for k, v in card.items():
                if needle.lower() in k.lower() and isinstance(v, (str, int, float)) and str(v).strip() not in ("", "N/A"):
                    return str(v)
        return None

    gpus = []
    for key in sorted((k for k in data if re.match(r"^card\d+$", k)), key=lambda k: int(k[4:])):
        card = data[key]
        if not isinstance(card, dict):
            continue
        used, total = _num(pick(card, "VRAM Total Used Memory")), _num(pick(card, "VRAM Total Memory"))
        gpus.append({
            "index": int(key[4:]),
            "name": pick(card, "Card Series", "Card SKU", "Device Name", "Card model") or "AMD GPU",
            "util": _round(_num(pick(card, "GPU use (%)")), 0),
            "memUsedMb": _round(used / 2**20, 0) if used is not None else None,
            "memTotalMb": _round(total / 2**20, 0) if total is not None else None,
            "tempC": _round(_num(pick(card, "Temperature (Sensor edge)", "Temperature (Sensor junction)", "Temperature")), 0),
            "powerW": _round(_num(pick(card, "Graphics Package Power (W)", "Package Power", "Power (W)")), 0),
            "powerLimitW": None, "fanPct": None, "clockMhz": None,
        })
    return gpus


def cpu_times(proc_stat: str) -> Optional[Tuple[float, float]]:
    """(idle, total) jiffies from the first line of /proc/stat."""
    for line in proc_stat.splitlines():
        if line.startswith("cpu "):
            parts = [float(x) for x in line.split()[1:]]
            idle = parts[3] + (parts[4] if len(parts) > 4 else 0.0)
            return idle, sum(parts[:8])
    return None


def cpu_percent(prev: Optional[Tuple[float, float]], cur: Optional[Tuple[float, float]]) -> Optional[float]:
    if not prev or not cur:
        return None
    total = cur[1] - prev[1]
    if total <= 0:
        return None
    return round(100.0 * (1.0 - (cur[0] - prev[0]) / total), 1)


def meminfo(text: str) -> Optional[Tuple[float, float]]:
    """(used MB, total MB) from /proc/meminfo."""
    values = {}
    for line in text.splitlines():
        key, _, rest = line.partition(":")
        num = _num(rest.strip().split(" ")[0]) if rest.strip() else None
        if num is not None:
            values[key] = num
    total = values.get("MemTotal")
    avail = values.get("MemAvailable", values.get("MemFree"))
    if total is None or avail is None:
        return None
    return round((total - avail) / 1024), round(total / 1024)


def cgroup_memory(max_text: Optional[str], current_text: Optional[str]) -> Optional[Tuple[float, float]]:
    """(used MB, limit MB) for a container with a cgroup v2 memory limit, else None."""
    limit = _num((max_text or "").strip())
    used = _num((current_text or "").strip())
    if limit is None or used is None or limit <= 0 or limit > 2 ** 60:
        return None
    return round(used / 2 ** 20), round(limit / 2 ** 20)


def to_epoch_ms(value: Any) -> Optional[int]:
    """Epoch ms from seconds, ms or ISO-8601 (no timezone = UTC, as on cloud GPU hosts)."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return int(value if value > 1e12 else value * 1000)
    s = str(value).strip()
    if not s:
        return None
    if re.fullmatch(r"\d+(\.\d+)?", s):
        return to_epoch_ms(float(s))
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def normalize_progress(value: Any) -> Optional[float]:
    """Parallax job progress as a 0..1 fraction, whatever shape it came in."""
    if isinstance(value, dict):
        for key in ("fraction", "frac", "progress", "pct", "percent", "percentage"):
            if key in value:
                return normalize_progress(value[key])
        done, total = _num(value.get("frame", value.get("done"))), _num(value.get("total", value.get("total_frames")))
        if done is not None and total:
            return normalize_progress(done / total)
        return None
    if isinstance(value, str) and value.strip().endswith("%"):
        num = _num(value.strip()[:-1])
        return None if num is None else normalize_progress(num / 100.0)
    num = _num(value)
    if num is None:
        return None
    if num > 1.0:
        num = num / 100.0
    return round(min(max(num, 0.0), 1.0), 3)


def match_label(row: Dict[str, Any]) -> str:
    """"8" for qualification 8, "sf4m1" for a playoff game (TBA style)."""
    level = str(row.get("comp_level") or "qm")
    number = row.get("match_number")
    if level == "qm":
        return str(number if number is not None else row.get("match_key", "?").rsplit("qm", 1)[-1])
    return f"{level}{row.get('set_number', 1)}m{number}"


def downsample(points: List[Any], limit: int = PATH_POINTS) -> List[List[float]]:
    """Up to `limit` evenly spaced [x, y] points (the last point always kept), rounded to 1 cm."""
    xy = []
    for p in points or []:
        if isinstance(p, (list, tuple)) and len(p) >= 2:
            # [t, x, y] or [x, y]
            x, y = (p[1], p[2]) if len(p) >= 3 else (p[0], p[1])
            if _num(x) is not None and _num(y) is not None:
                xy.append([round(float(x), 2), round(float(y), 2)])
    if len(xy) <= limit:
        return xy
    step = (len(xy) - 1) / (limit - 1)
    return [xy[round(i * step)] for i in range(limit)]


# ---------------------------------------------------------------------------
# Parallax metric envelopes → one compact document per (event, team)
# ---------------------------------------------------------------------------

def _row_for(doc: Dict[str, Any], row: Dict[str, Any]) -> Dict[str, Any]:
    key = str(row.get("match_key") or match_label(row))
    rows = doc["_rows"]
    if key not in rows:
        rows[key] = {
            "key": key,
            "match": match_label(row),
            "level": row.get("comp_level") or "qm",
            "alliance": row.get("alliance"),
            "station": row.get("station"),
            "_order": (
                {"qm": 0, "ef": 1, "qf": 2, "sf": 3, "f": 4}.get(str(row.get("comp_level")), 9),
                int(_num(row.get("set_number")) or 0),
                int(_num(row.get("match_number")) or 0),
            ),
        }
    return rows[key]


def _rank(doc: Dict[str, Any], metric: str, team: Dict[str, Any], env: Dict[str, Any]) -> None:
    ranked = sum(1 for t in (env.get("teams") or {}).values() if isinstance(t, dict) and t.get("rank") is not None)
    rank = team.get("rank") if isinstance(team.get("rank"), int) else None
    # A push split by team carries only some teams; the rank itself bounds the field size.
    doc["ranks"][metric] = {"rank": rank, "of": max(ranked, rank or 0)}


def _cycles(doc, team, env):
    s = doc["summary"]
    s["cyclesPerMin"] = team.get("cycles_per_min")
    s["cyclesTeleop"] = team.get("cycles_teleop_per_match")
    s["cyclesAuto"] = team.get("cycles_auto_per_match")
    s["cycleS"] = team.get("median_cycle_s")
    s["cyclesCoverage"] = team.get("coverage")
    _rank(doc, "cycles", team, env)
    for row in team.get("matches") or []:
        r = _row_for(doc, row)
        r["cyclesTeleop"] = row.get("cycles_teleop")
        r["cyclesAuto"] = row.get("cycles_auto")
        r.setdefault("coverage", row.get("coverage"))


def _movement(doc, team, env):
    s = doc["summary"]
    s["matches"] = team.get("n_matches")
    s["counted"] = team.get("n_counted")
    s["lowData"] = bool(team.get("low_data"))
    s["coverage"] = team.get("coverage")
    s["avgSpeed"] = team.get("avg_speed_mps")
    s["movingFrac"] = team.get("moving_frac")
    s["topSpeed"] = team.get("max_sustained_mps")
    _rank(doc, "movement", team, env)
    for row in team.get("matches") or []:
        r = _row_for(doc, row)
        r["coverage"] = row.get("coverage")  # whole-match coverage wins over teleop-only
        r["counted"] = bool(row.get("counted"))
        r["movingFrac"] = row.get("moving_frac")
        r["avgSpeed"] = row.get("avg_speed_mps")


def _defense(doc, team, env):
    s = doc["summary"]
    s["oppSideFrac"] = team.get("opp_side_frac")
    s["oppSideS"] = team.get("opp_side_s_per_match")
    s["matchesLong"] = team.get("matches_long")
    _rank(doc, "defense", team, env)
    for row in team.get("matches") or []:
        r = _row_for(doc, row)
        r["oppSideS"] = row.get("opp_side_s")
        r.setdefault("coverage", row.get("coverage"))


def _auto_paths(doc, team, env):
    s = doc["summary"]
    s["autoPaths"] = team.get("n_with_path")
    clusters = [c for c in team.get("clusters") or [] if isinstance(c, dict)]
    s["autoRoutines"] = len(clusters)
    rows = {str(r.get("match_key")): r for r in team.get("matches") or [] if isinstance(r, dict)}
    routines = []
    for c in sorted(clusters, key=lambda c: -(c.get("count") or 0))[:4]:
        # The representative run, or any member with a path if that row is missing.
        candidates = [str(c.get("representative"))] + [str(m) for m in c.get("members") or []]
        rep = next((rows[k] for k in candidates if k in rows and rows[k].get("points")), None)
        routines.append({
            "id": c.get("id"),
            "count": c.get("count"),
            "durationS": c.get("duration_s"),
            "path": downsample(rep.get("points") if rep else []),
        })
    doc["routines"] = routines
    field = (env.get("frame") or {}).get("field_m")
    if isinstance(field, list) and len(field) == 2:
        doc["field"] = field
    for row in rows.values():
        r = _row_for(doc, row)
        r["autoCoverage"] = row.get("coverage")
        r["routine"] = row.get("cluster")
        r["startCheck"] = row.get("start_check")


def _shift_heatmap(doc, team, env):
    """Where the robot spent its time over all its matches (every shift summed), on Parallax's
    grid in alliance perspective (own wall at x = 0), plus the split over the three zones."""
    grid = env.get("grid") or {}
    cell = _num(grid.get("cell_m"))
    buckets = ((team.get("by_station") or {}).get("all") or {})
    if not cell or not isinstance(buckets, dict):
        return
    seconds: Dict[Tuple[int, int], float] = {}
    zone = {"own": 0.0, "neutral": 0.0, "opp": 0.0}
    for b in buckets.values():
        if not isinstance(b, dict):
            continue
        for c in b.get("cells") or []:
            if isinstance(c, (list, tuple)) and len(c) >= 3 and all(_num(v) is not None for v in c[:3]):
                k = (int(c[0]), int(c[1]))
                seconds[k] = seconds.get(k, 0.0) + float(c[2])
        sm, secs = b.get("summary") or {}, _num(b.get("seconds")) or 0.0
        for z in zone:
            frac = _num(sm.get(f"{z}_zone_frac"))
            if frac is not None:
                zone[z] += frac * secs
    total = sum(seconds.values())
    if total <= 0:
        return
    doc["heatmap"] = {
        "cellM": cell, "nx": grid.get("nx"), "ny": grid.get("ny"), "seconds": round(total, 1),
        "cells": sorted([ix, iy, round(v, 1)] for (ix, iy), v in seconds.items() if round(v, 1) > 0),
    }
    zoned = sum(zone.values())
    if zoned > 0:
        s = doc["summary"]
        s["ownZoneFrac"], s["neutralZoneFrac"], s["oppZoneFrac"] = (round(zone[z] / zoned, 3) for z in ("own", "neutral", "opp"))
    field = grid.get("field_m")
    if isinstance(field, list) and len(field) == 2 and "field" not in doc:
        doc["field"] = field


HANDLERS: Dict[str, Callable[[Dict[str, Any], Dict[str, Any], Dict[str, Any]], None]] = {
    "cycles": _cycles,
    "movement": _movement,
    "defense": _defense,
    "auto_paths": _auto_paths,
    "shift_heatmap": _shift_heatmap,
}


def build_ai_docs(event_key: str, envelopes: Iterable[Dict[str, Any]], log: Callable[[str], None] = lambda m: None) -> Dict[str, Dict[str, Any]]:
    """One `ai-<event>-<team>` document per team from Parallax metric envelopes.

    Unknown metrics, versions and schemas are skipped (and logged), as the
    Parallax export guide asks importers to do.
    """
    docs: Dict[str, Dict[str, Any]] = {}
    for env in envelopes:
        if not isinstance(env, dict):
            continue
        metric, version = env.get("metric"), env.get("metric_version")
        if (env.get("schema"), env.get("schema_version")) != ENVELOPE_SCHEMA:
            log(f"skipping {metric}: envelope schema {env.get('schema')} v{env.get('schema_version')}")
            continue
        if METRICS.get(str(metric)) != version:
            log(f"skipping {metric} v{version}: this agent reads {', '.join(f'{k} v{v}' for k, v in METRICS.items())}")
            continue
        for key, team in (env.get("teams") or {}).items():
            if not isinstance(team, dict):
                continue
            # "frc254", 254 and "0254" are all team 254; anything else isn't a team.
            number = _team_number(team.get("team_number", key))
            if number is None:
                log(f"skipping {metric} entry {key!r}: not a team number")
                continue
            doc = docs.get(number)
            if doc is None:
                doc = docs[number] = {
                    "_id": f"ai-{slug(event_key)}-{slug(number, 8)}",
                    "type": "ai",
                    "source": "parallax",
                    "schema": 1,
                    "event": event_key,
                    "team": number,
                    "generatedAt": None,
                    "metrics": [],
                    "summary": {},
                    "ranks": {},
                    "routines": [],
                    "_rows": {},
                }
            generated = env.get("generated_at")
            if generated and (doc["generatedAt"] is None or str(generated) > doc["generatedAt"]):
                doc["generatedAt"] = str(generated)
            doc["metrics"].append(metric)
            HANDLERS[metric](doc, team, env)
    out = {}
    for doc in docs.values():
        rows = sorted(doc.pop("_rows").values(), key=lambda r: r.pop("_order"))
        doc["matches"] = rows
        doc["metrics"] = sorted(set(doc["metrics"]))
        out[doc["_id"]] = doc
    return out


# ---------------------------------------------------------------------------
# One event analysed on several machines (RunPod one day, the team's PC the next)
# ---------------------------------------------------------------------------
# Each machine's Parallax only knows the matches it analysed itself, and they all write the same
# `ai-<event>-<team>` documents. With one machine the document says who wrote it (`by`). With more,
# `parts` keeps each machine's own numbers and the top level is worked out from them, so a machine
# replaces its own share and never another's.

PART_FIELDS = ("generatedAt", "metrics", "summary", "routines", "matches", "heatmap", "field", "install")
#: What Parallax ranks teams by, per metric.
RANKED_BY = {"cycles": "cyclesPerMin", "movement": "avgSpeed", "defense": "oppSideFrac"}
#: Parallax calls a team's numbers low on data below this many counted matches.
MIN_COUNTED = 2
#: Auto paths closer than this on average are the same routine (Parallax's own threshold).
SAME_ROUTINE_M = 0.9


def _rows(part: Dict[str, Any]) -> List[Dict[str, Any]]:
    return [r for r in part.get("matches") or [] if isinstance(r, dict)]


def _keys(part: Dict[str, Any]) -> set:
    return {str(r.get("key")) for r in _rows(part)}


def _play_order(row: Dict[str, Any]) -> Tuple[int, List[int], str]:
    key = str(row.get("key"))
    level = {"qm": 0, "ef": 1, "qf": 2, "sf": 3, "f": 4}.get(str(row.get("level")), 9)
    return level, [int(n) for n in re.findall(r"\d+", key.rsplit("_", 1)[-1])], key


def _same_routine(a: List[Any], b: List[Any]) -> bool:
    if len(a) < 2 or len(b) < 2:
        return False
    at = lambda path, i: path[round(i * (len(path) - 1) / 10)]
    return sum(math.dist(at(a, i)[:2], at(b, i)[:2]) for i in range(11)) / 11 < SAME_ROUTINE_M


def doc_parts(doc: Optional[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """Each machine's share of a stored team document. "" is a document from before they said who wrote them."""
    if not doc:
        return {}
    if isinstance(doc.get("parts"), dict):
        return {str(k): v for k, v in doc["parts"].items() if isinstance(v, dict)}
    return {str(doc.get("by") or ""): {k: doc[k] for k in PART_FIELDS if k in doc}}


#: The part that holds a machine's earlier results is its name with this after it.
BEFORE = "~before"


def _followed(row: Dict[str, Any]) -> Tuple[bool, float]:
    """How well a look at a match followed the robot; the larger is the better look."""
    return bool(row.get("counted")), _num(row.get("coverage")) or 0.0


def combine_parts(parts: Dict[str, Dict[str, Any]], without: Iterable[str] = ()) -> Dict[str, Any]:
    """One team's numbers from several machines. A match two of them analysed counts once, for the one
    with more matches, unless only the other could follow the robot in it. Of one machine's two looks at a
    match (BEFORE) it's the one that followed the robot for longer. Averages are weighted by matches, so they're
    close to, not exactly, what one machine with every match would have worked out. Matches in `without` are left out."""
    used: List[Tuple[Dict[str, Any], List[Dict[str, Any]], float]] = []
    left_out = set(without)
    worse = set()
    for name, part in parts.items():
        latest = name[:-len(BEFORE)] if name.endswith(BEFORE) else None
        latest = latest if latest in parts else "" if latest is not None and "" in parts else None
        if latest is None:
            continue
        now = {str(r.get("key")): r for r in _rows(parts[latest])}
        for r in _rows(part):
            key = str(r.get("key"))
            if key in now:
                worse.add((id(parts[latest] if _followed(r) > _followed(now[key]) else part), key))
    order = [part for _, part in sorted(parts.items(), key=lambda kv: (-len(_rows(kv[1])), kv[0]))]
    best: Dict[str, Tuple[int, bool]] = {}
    for i, part in enumerate(order):
        for r in _rows(part):
            key, counted_here = str(r.get("key")), bool(r.get("counted"))
            if (id(part), key) in worse:
                continue
            if key not in best or (counted_here and not best[key][1]):
                best[key] = (i, counted_here)
    for i, part in enumerate(order):
        rows = [dict(r) for r in _rows(part) if str(r.get("key")) not in left_out and best[str(r.get("key"))][0] == i
                and (id(part), str(r.get("key"))) not in worse]
        if rows:
            used.append((part, rows, len(rows) / len(_rows(part))))
    if not used:
        return {} if without else dict(next(iter(parts.values())))
    out: Dict[str, Any] = {
        "generatedAt": max((str(p["generatedAt"]) for p, _, _ in used if p.get("generatedAt")), default=None),
        "metrics": sorted({m for p, _, _ in used for m in p.get("metrics") or []}),
    }

    summaries = [(p.get("summary") or {}, rows, share) for p, rows, share in used]
    counted = [sum(1 for r in rows if r.get("counted")) for _, rows, _ in used]
    summary: Dict[str, Any] = {}
    for key in dict.fromkeys(k for s, _, _ in summaries for k in s):
        values = [(_num(s.get(key)), rows, share, n) for (s, rows, share), n in zip(summaries, counted)]
        values = [v for v in values if v[0] is not None]
        if key == "lowData":
            summary[key] = all(s.get(key) for s, _, _ in summaries) and sum(counted) < MIN_COUNTED
        elif not values:
            summary[key] = None
        elif key in ("matches", "matchesLong", "autoPaths", "autoRoutines"):
            summary[key] = round(sum(v * share for v, _, share, _ in values))
        elif key == "counted":
            summary[key] = sum(counted)
        else:
            weights = [len(rows) if key in ("coverage", "cyclesCoverage") else n for _, rows, _, n in values]
            if not sum(weights):
                weights = [len(rows) for _, rows, _, _ in values]
            summary[key] = round(sum(v[0] * w for v, w in zip(values, weights)) / sum(weights), 3)
    out["summary"] = summary

    # Every machine numbers its auto routines from its own matches: match them up by path.
    routines: List[Dict[str, Any]] = []
    next_id = 0
    for part, rows, share in used:
        ids: Dict[Any, int] = {}
        for c in part.get("routines") or []:
            count = c.get("count") if share == 1 else sum(1 for r in rows if r.get("routine") == c.get("id"))
            if not count:
                continue
            same = next((r for r in routines if _same_routine(r["path"], c.get("path") or [])), None)
            if same:
                ids[c.get("id")] = same["id"]
                same["count"] += count
                if summary.get("autoRoutines"):
                    summary["autoRoutines"] -= 1
            else:
                ids[c.get("id")] = next_id
                routines.append(dict(c, id=next_id, count=count, path=c.get("path") or []))
                next_id += 1
        for r in rows:
            if r.get("routine") is not None:
                if r["routine"] not in ids:  # a routine too rare to be listed
                    ids[r["routine"]], next_id = next_id, next_id + 1
                r["routine"] = ids[r["routine"]]
    out["routines"] = sorted(routines, key=lambda r: -r["count"])[:4]
    out["matches"] = sorted((r for _, rows, _ in used for r in rows), key=_play_order)

    maps = [(p["heatmap"], share) for p, _, share in used if isinstance(p.get("heatmap"), dict)]
    if maps:
        first = maps[0][0]
        cells: Dict[Tuple[int, int], float] = {}
        for h, share in maps:
            if h.get("cellM") == first.get("cellM"):
                for ix, iy, sec in h.get("cells") or []:
                    cells[(ix, iy)] = cells.get((ix, iy), 0.0) + sec * share
        out["heatmap"] = dict(first, seconds=round(sum(cells.values()), 1),
                              cells=sorted([ix, iy, round(v, 1)] for (ix, iy), v in cells.items() if round(v, 1) > 0))
    field = next((p["field"] for p, _, _ in used if p.get("field")), None)
    if field:
        out["field"] = field
    return out


def merge_ai_docs(mine: Dict[str, Dict[str, Any]], stored: Dict[str, Dict[str, Any]], source: str,
                  done: List[Dict[str, Any]]) -> Dict[str, Optional[Dict[str, Any]]]:
    """The event's team documents with this machine's share (`mine`, from its finished replays `done`)
    put in and every other machine's kept; None for one with nothing left in it. When this machine is
    the only one, they are `mine` as Parallax worked them out.

    What this machine says now about a match in `done` replaces what it said before, for every team: a
    corrected team number moves the match. Its earlier matches that aren't in `done` were deleted in
    Parallax, unless they're from another `install` of it (none of whose replays are left): then
    Parallax was set up again, and their results still stand. When a match was analysed again, each robot
    keeps the result of the replay that followed it for longer, unless the two are of different videos. Each part
    says which install it's from, since an import can stop with only some documents written."""
    if not mine:
        return {}
    before = source + BEFORE
    matches = {str(r.get("match_key")) for r in done}
    ids = {str(r.get("id"))[:8] for r in done}
    newest = {str(r.get("match_key")): str(r.get("id"))[:8] for r in sorted(done, key=lambda r: str(r.get("created_at") or ""))}
    length = {str(r.get("id"))[:8]: _num(r.get("duration_sec")) for r in done}
    for doc in mine.values():
        for row in _rows(doc):
            row["replay"] = newest.get(str(row.get("key")))
    stored = {k: d for k, d in stored.items() if d.get("type") == "ai"}
    shares = {k: doc_parts(d) for k, d in stored.items()}
    known = {str(part["install"]) for part in (parts.get(source) or {} for parts in shares.values())
             if part.get("install") and ids & {r.get("replay") for r in _rows(part)}}
    install = min(known or ids)  # a new install is named after one of its replays
    for doc in mine.values():
        doc["install"] = install

    out: Dict[str, Optional[Dict[str, Any]]] = {}
    others = False
    for doc_id in sorted(set(mine) | set(stored)):
        parts = shares.get(doc_id, {})
        own = mine.get(doc_id)
        old = parts.pop(source, None)
        now = {str(r.get("key")): r for r in _rows(own or {})}

        def better(row: Dict[str, Any]) -> bool:
            new = now.get(str(row.get("key")))
            if not new or row.get("replay") not in ids or row.get("replay") == new.get("replay"):
                return False
            # A video of another length replaced a wrong one, where a robot followed for longer proves nothing.
            a, b = length.get(row.get("replay")), length.get(new.get("replay"))
            return _followed(row) > _followed(new) and (a is None or b is None or abs(a - b) <= 2)

        if old and old.get("install") != install:
            parts[before] = combine_parts({"": old, before: parts.get(before) or {}})
        elif old:
            keep = {str(r.get("key")) for r in _rows(old) if better(r)}
            if keep:
                kept = combine_parts({"": old}, without=_keys(old) - keep)
                parts[before] = combine_parts({"": kept, before: parts.get(before) or {}})
        # A document from before they said who wrote them may be another machine's: leave a team this one doesn't have.
        for key in (before, "") if own else (before,):
            stale = {str(r.get("key")) for r in _rows(parts.get(key) or {}) if not (key == before and better(r))} & matches
            if stale:
                parts[key] = combine_parts({key: parts[key]}, without=stale)
            if key in parts and not _rows(parts[key]):
                del parts[key]
        if own:
            parts[source] = {k: own[k] for k in PART_FIELDS if k in own}
        if not parts:
            out[doc_id] = None
            continue
        doc = {k: v for k, v in (own or stored[doc_id]).items() if k not in ("_rev", "by", "parts", "updatedAt")}
        if set(parts) == {source}:
            doc["by"] = source
        else:
            others = True
            doc = {k: v for k, v in doc.items() if k not in PART_FIELDS}
            if len(parts) == 1:
                by, only = next(iter(parts.items()))
                doc.update(only, by=by)
            else:
                doc.update(combine_parts(parts), parts=parts)
        out[doc_id] = doc
    if others:  # a machine ranks only the teams and matches it has seen itself
        for metric, key in RANKED_BY.items():
            values = {i: _num(d.get("summary", {}).get(key)) for i, d in out.items() if d and metric in (d.get("metrics") or [])}
            order = sorted((i for i, v in values.items() if v is not None), key=lambda i: (-values[i], int(_num(out[i].get("team")) or 0)))
            for i in values:
                rank = order.index(i) + 1 if i in order else None
                out[i]["ranks"] = {**(out[i].get("ranks") or {}), metric: {"rank": rank, "of": len(order)}}
    return out


def analysed_matches(db: "Database", event_key: str) -> List[str]:
    """Match keys whose results are on the team board, whichever machine analysed them."""
    prefix = f"ai-{slug(event_key)}-"
    docs = db.find({"_id": {"$gte": prefix, "$lt": prefix + "\ufff0"}, "type": "ai", "event": event_key}, ["matches"])
    keys = {str(r.get("key")) for d in docs for r in _rows(d)}
    return sorted(k for k in keys if k.startswith(f"{event_key}_"))


def match_doc_id(event_key: str, match_key: str) -> str:
    """`ai-match-2026code-qm12` (agent keys may only write `ai-*` and `gpu-*` documents)."""
    short = match_key[len(event_key) + 1:] if match_key.startswith(f"{event_key}_") else match_key
    return f"ai-match-{slug(event_key)}-{slug(short)}"


def _path_pieces(path: Dict[str, Any], auto_s: Optional[float]) -> List[Dict[str, Any]]:
    """A robot's whole-match path as drawable pieces: Parallax's segments (never a line across a
    gap), split where auto ends, short pieces dropped, about one point a second. `times` holds each
    point's seconds from the start of the match."""
    t, x, y = path.get("t") or [], path.get("x") or [], path.get("y") or []
    n = min(len(t), len(x), len(y))
    segments = path.get("segments") or ([[0, n - 1]] if n else [])
    pieces = []
    for seg in segments:
        if not (isinstance(seg, (list, tuple)) and len(seg) == 2):
            continue
        a, b = max(0, int(seg[0])), min(n - 1, int(seg[1]))
        idx = [i for i in range(a, b + 1) if _num(t[i]) is not None and _num(x[i]) is not None and _num(y[i]) is not None]
        runs: List[List[int]] = []
        for i in idx:
            auto = auto_s is not None and float(t[i]) < auto_s
            if not runs or (auto_s is not None and (float(t[runs[-1][-1]]) < auto_s) != auto):
                runs.append([])
            runs[-1].append(i)
        for run in runs:
            if len(run) < 2 or float(t[run[-1]]) - float(t[run[0]]) < MATCH_PATH_MIN_S:
                continue
            keep, times, last = [], [], None
            for i in run:
                if last is None or float(t[i]) - last >= MATCH_PATH_STEP_S or i == run[-1]:
                    keep.append([round(float(x[i]), 2), round(float(y[i]), 2)])
                    times.append(round(float(t[i]), 1))
                    last = float(t[i])
            pieces.append({"auto": auto_s is not None and float(t[run[0]]) < auto_s, "points": keep, "times": times})
    return pieces


def build_match_doc(event_key: str, payload: Dict[str, Any], replay: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """One `ai-match-<event>-<match>` document from Parallax's single-match file: every robot's
    whole-match path in absolute field metres (blue wall at x = 0)."""
    m = payload.get("match") if isinstance(payload, dict) else None
    if not isinstance(m, dict) or not m.get("match_key"):
        return None
    auto_s = _num(m.get("auto_s"))
    robots = []
    for r in m.get("robots") or []:
        team = _team_number(r.get("team_number")) if isinstance(r, dict) else None
        if team is None:
            continue
        path = r.get("path") or {}
        seen = path.get("seen_s") or {}
        robots.append({
            "team": team,
            "alliance": r.get("alliance"),
            "station": r.get("alliance_position"),
            "seenS": _round(sum(_num(v) or 0.0 for v in seen.values()) if isinstance(seen, dict) else None),
            "pieces": _path_pieces(path, auto_s),
        })
    field = (payload.get("path_frame") or {}).get("field_m")
    return {
        "_id": match_doc_id(event_key, str(m["match_key"])),
        "type": "ai-match",
        "source": "parallax",
        "schema": MATCH_DOC_SCHEMA,
        "event": event_key,
        "key": str(m["match_key"]),
        "match": match_label(m),
        "level": m.get("comp_level") or "qm",
        "replay": replay or m.get("replay_id"),
        "generatedAt": payload.get("generated_at"),
        "field": field if isinstance(field, list) and len(field) == 2 else None,
        "autoS": auto_s,
        "robots": robots,
    }


def same_content(a: Optional[Dict[str, Any]], b: Dict[str, Any]) -> bool:
    """True when a stored doc already says what b says (ignoring CouchDB and timestamp fields)."""
    if a is None:
        return False
    skip = {"_id", "_rev", "updatedAt"}
    strip = lambda d: {k: v for k, v in d.items() if k not in skip}
    return json.dumps(strip(a), sort_keys=True) == json.dumps(strip(b), sort_keys=True)


# ---------------------------------------------------------------------------
# Parallax job status → the GPU doc's "parallax" block
# ---------------------------------------------------------------------------

def _team_number(value: Any) -> Optional[str]:
    if isinstance(value, dict):
        for key in ("team_number", "number", "team", "key", "team_key"):
            if value.get(key) is not None:
                return _team_number(value[key])
        return None
    text = str(value).strip().lower()
    text = text[3:] if text.startswith("frc") else text
    return str(int(text)) if text.isdigit() and int(text) > 0 else None


def event_teams(event: Optional[dict]) -> List[str]:
    """Every team at the event, from Parallax's team list or, failing that, the schedule's alliances."""
    if not isinstance(event, dict):
        return []
    found = {t for t in (_team_number(x) for x in event.get("teams") or []) if t}
    if not found:
        for match in event.get("matches") or []:
            alliances = match.get("alliances") if isinstance(match, dict) else None
            for side in (alliances or {}).values() if isinstance(alliances, dict) else []:
                keys = side.get("team_keys") if isinstance(side, dict) else side
                found.update(t for t in (_team_number(k) for k in keys or [] if isinstance(keys, list)) if t)
    return sorted(found, key=int)


def parallax_summary(status: Optional[dict], active: Optional[dict], replays: Optional[list], event: Optional[dict]) -> Dict[str, Any]:
    event_key = (status or {}).get("event_key")
    out: Dict[str, Any] = {
        "event": event_key,
        "eventName": (status or {}).get("event_name"),
        "job": None,
        "analysed": 0,
        "failed": 0,
        "scheduled": None,
        "avgMatchS": None,
        "lastDoneAt": None,
        "recent": [],
        "teams": event_teams(event),
    }
    if active and active.get("job_id"):
        out["job"] = {
            "id": str(active.get("job_id")),
            "status": active.get("status"),
            "match": active.get("match_key"),
            "progress": normalize_progress(active.get("progress")),
            "message": (str(active.get("message"))[:160] if active.get("message") else None),
            "startedAt": to_epoch_ms(active.get("started_at")),
            "jevUsd": _num(active.get("jev_usd")),
        }
    mine = [r for r in replays or [] if isinstance(r, dict)
            and (not event_key or str(r.get("match_key") or "").startswith(f"{event_key}_"))]
    done = [r for r in mine if str(r.get("status", "")).lower() in DONE_STATUSES]
    out["analysed"] = len({r.get("match_key") or r.get("id") for r in done})
    out["failed"] = sum(1 for r in mine if str(r.get("status", "")).lower() in FAILED_STATUSES)
    times = [t for t in (_num(r.get("processing_sec")) for r in done) if t]
    if times:
        recent = times[-10:] if len(times) > 10 else times
        out["avgMatchS"] = round(sum(recent) / len(recent), 1)
    stamped = sorted(mine, key=lambda r: to_epoch_ms(r.get("created_at")) or 0)
    if done:
        out["lastDoneAt"] = max((to_epoch_ms(r.get("created_at")) or 0) for r in done) or None
    out["recent"] = [{
        "match": r.get("match_key"),
        "status": r.get("status"),
        "seconds": _round(_num(r.get("processing_sec")), 0),
        "at": to_epoch_ms(r.get("created_at")),
    } for r in stamped[-8:]][::-1]
    if event and isinstance(event.get("matches"), list):
        quals = [m for m in event["matches"] if not isinstance(m, dict) or str(m.get("comp_level", "qm")) == "qm"]
        out["scheduled"] = len(quals)
    return out


def trim_history(history: List[List[Any]], now_s: float, keep_s: int = HISTORY_S) -> List[List[Any]]:
    return [h for h in history if isinstance(h, list) and h and _num(h[0]) is not None and h[0] >= now_s - keep_s]


def detect_provider() -> Optional[str]:
    env = os.environ
    if env.get("RUNPOD_POD_ID"):
        return "runpod"
    if env.get("VAST_CONTAINERLABEL") or env.get("CONTAINER_ID") and os.path.exists("/.launch"):
        return "vast"
    return None


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------

class HttpError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def http(method: str, url: str, body: Any = None, headers: Optional[Dict[str, str]] = None, timeout: float = 30.0) -> Tuple[int, Any]:
    """(status, parsed JSON or None). Network failures raise HttpError(0, ...)."""
    data = None if body is None else json.dumps(body, separators=(",", ":")).encode()
    req = urllib.request.Request(url, data=data, method=method)
    # A custom User-Agent: Cloudflare blocks urllib's default one.
    req.add_header("User-Agent", USER_AGENT)
    req.add_header("Accept", "application/json")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            raw = res.read()
            status = res.status
    except urllib.error.HTTPError as e:
        raw, status = e.read(), e.code
    except (urllib.error.URLError, OSError, HTTPException) as e:  # IncompleteRead when the app dies mid-reply
        raise HttpError(0, f"can't reach {urllib.parse.urlsplit(url).netloc}: {getattr(e, 'reason', e)}") from None
    try:
        return status, json.loads(raw) if raw else None
    except ValueError:
        return status, None


class Database:
    """The team's CouchDB database: hosted (agent key → short-lived token) or direct."""

    def __init__(self, key: Optional[str] = None, auth_url: str = DEFAULT_AUTH_URL,
                 couch: Optional[str] = None, db: Optional[str] = None,
                 user: Optional[str] = None, password: Optional[str] = None,
                 request: Callable[..., Tuple[int, Any]] = http):
        self.key, self.auth_url = key, auth_url.rstrip("/")
        self.couch, self.db = (couch or "").rstrip("/"), db
        self.basic = None
        if user:
            self.basic = "Basic " + base64.b64encode(f"{user}:{password or ''}".encode()).decode()
        self.request = request
        self.token: Optional[str] = None
        self.token_expires = 0.0
        self.team: Optional[str] = None
        self.revs: Dict[str, str] = {}

    def describe(self) -> str:
        where = f"{self.couch}/{self.db}" if self.couch else "(not connected yet)"
        return f"team {self.team} at {where}" if self.team else where

    def _auth(self, force: bool = False) -> Dict[str, str]:
        if not self.key:
            return {"Authorization": self.basic} if self.basic else {}
        if force or not self.token or time.time() > self.token_expires - 120:
            status, res = self.request("POST", f"{self.auth_url}/agent/token", {"key": self.key})
            if status != 200 or not isinstance(res, dict):
                message = (res or {}).get("message") if isinstance(res, dict) else None
                raise HttpError(status, message or f"the sign-in server refused the agent key (HTTP {status})")
            self.token = res["accessToken"]
            self.token_expires = res["expiresAt"] / 1000.0
            self.couch, self.db, self.team = res["couchUrl"].rstrip("/"), res["db"], str(res.get("team") or "")
        return {"Authorization": f"Bearer {self.token}"}

    def _call(self, method: str, path: str, body: Any = None) -> Tuple[int, Any]:
        headers = self._auth()
        status, res = self.request(method, f"{self.couch}/{urllib.parse.quote(self.db or '', safe='')}{path}", body, headers)
        if status == 401 and self.key:
            status, res = self.request(method, f"{self.couch}/{urllib.parse.quote(self.db or '', safe='')}{path}", body, self._auth(force=True))
        return status, res

    def get(self, doc_id: str) -> Optional[Dict[str, Any]]:
        status, res = self._call("GET", f"/{urllib.parse.quote(doc_id, safe='')}")
        if status == 404:
            return None
        if status != 200:
            raise HttpError(status, f"reading {doc_id} failed (HTTP {status}): {_reason(res)}")
        self.revs[doc_id] = res.get("_rev", "")
        return res

    def by_prefix(self, prefix: str) -> Dict[str, Dict[str, Any]]:
        q = urllib.parse.urlencode({
            "startkey": json.dumps(prefix), "endkey": json.dumps(prefix + "￰"), "include_docs": "true",
        })
        status, res = self._call("GET", f"/_all_docs?{q}")
        if status != 200:
            raise HttpError(status, f"listing {prefix}* failed (HTTP {status}): {_reason(res)}")
        docs = {}
        for row in (res or {}).get("rows", []):
            doc = row.get("doc")
            if doc:
                docs[doc["_id"]] = doc
                self.revs[doc["_id"]] = doc.get("_rev", "")
        return docs

    def find(self, selector: dict, fields: List[str]) -> Iterable[dict]:
        """Project just the fields needed (not pit photos, match paths, etc.)."""
        query = {"selector": selector, "fields": fields, "limit": 1000}
        while True:
            status, res = self._call("POST", "/_find", query)
            if status != 200 or not isinstance(res, dict) or not isinstance(res.get("docs"), list):
                raise HttpError(status, f"reading scouting data failed (HTTP {status}): {_reason(res)}")
            yield from res["docs"]
            if len(res["docs"]) < query["limit"]:
                return
            if not res.get("bookmark") or res["bookmark"] == query.get("bookmark"):
                raise HttpError(status, "incomplete scouting data: missing CouchDB bookmark")
            query["bookmark"] = res["bookmark"]

    def put(self, doc: Dict[str, Any], overwrite: bool = True) -> None:
        """Create or replace a document, fetching the current revision once on a conflict. Without
        `overwrite`, a document changed since it was read stays as it is and raises HttpError(409)."""
        doc_id = doc["_id"]
        for attempt in range(2):
            body = dict(doc)
            if self.revs.get(doc_id):
                body["_rev"] = self.revs[doc_id]
            status, res = self._call("PUT", f"/{urllib.parse.quote(doc_id, safe='')}", body)
            if status in (200, 201):
                self.revs[doc_id] = res.get("rev", "")
                return
            if status == 409 and attempt == 0 and overwrite:
                current = self.get(doc_id)
                self.revs[doc_id] = (current or {}).get("_rev", "")
                continue
            raise HttpError(status, f"writing {doc_id} failed (HTTP {status}): {_reason(res)}")

    def delete(self, doc_id: str) -> None:
        """Deletes a document if it exists (agent keys may delete only their own ai-*/gpu-* docs)."""
        rev = self.revs.get(doc_id) or (self.get(doc_id) or {}).get("_rev")
        if not rev:
            return
        status, res = self._call("DELETE", f"/{urllib.parse.quote(doc_id, safe='')}?rev={urllib.parse.quote(rev)}")
        if status not in (200, 202, 404):
            raise HttpError(status, f"deleting {doc_id} failed (HTTP {status}): {_reason(res)}")
        self.revs.pop(doc_id, None)


def _reason(res: Any) -> str:
    if isinstance(res, dict):
        return str(res.get("reason") or res.get("message") or res.get("error") or "")[:200]
    return ""


class Parallax:
    def __init__(self, url: str, request: Callable[..., Tuple[int, Any]] = http):
        self.url = url.rstrip("/")
        self.request = request

    def get(self, path: str, timeout: float = 120.0) -> Any:
        status, res = self.request("GET", f"{self.url}{path}", None, None, timeout)
        if status == 404:
            return None
        if status != 200:
            raise HttpError(status, f"Parallax {path} answered HTTP {status}: {_reason(res)}")
        return res


# ---------------------------------------------------------------------------
# Machine stats
# ---------------------------------------------------------------------------

def _read(path: str) -> Optional[str]:
    try:
        with open(path, "r", encoding="utf-8") as f:
            return f.read()
    except OSError:
        return None


def run_reader(argv: Any, shell: bool = False, timeout: float = 20) -> "subprocess.CompletedProcess[str]":
    """subprocess.run for a GPU utility, but a timeout ends everything it started. Killing only the shell
    leaves its child running, and under WSL that's a Windows PowerShell for every reading that hangs."""
    proc = subprocess.Popen(argv, shell=shell, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                            start_new_session=True)
    try:
        out, err = proc.communicate(timeout=timeout)
    except BaseException:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (OSError, AttributeError):  # already gone, or no process groups (Windows)
            proc.kill()
        try:
            proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            pass  # something left the group and still holds the pipe
        raise
    return subprocess.CompletedProcess(argv, proc.returncode, out, err)


class Machine:
    def __init__(self, gpu_cmd: Optional[str] = None, disk_path: Optional[str] = None, has_gpu: bool = True):
        self.gpu_cmd = gpu_cmd
        self.has_gpu = has_gpu
        self.disk_path = disk_path or ("/workspace" if os.path.isdir("/workspace") else "/")
        self.prev_cpu = cpu_times(_read("/proc/stat") or "")

    def gpus(self) -> Tuple[List[Dict[str, Any]], Optional[str]]:
        if not self.has_gpu:
            return [], None
        if self.gpu_cmd:
            cmd = self.gpu_cmd.replace("$QUERY", GPU_QUERY)
            argv, shell = cmd, True
        elif shutil.which("nvidia-smi"):
            argv, shell = ["nvidia-smi", f"--query-gpu={GPU_QUERY}", "--format=csv,noheader,nounits"], False
        elif shutil.which("rocm-smi"):
            try:
                out = run_reader(ROCM_SMI)
            except (OSError, subprocess.TimeoutExpired) as e:
                return [], f"rocm-smi failed: {e}"
            gpus = parse_rocm_smi(out.stdout)
            return (gpus, None) if gpus else ([], (out.stderr.strip() or out.stdout.strip() or "rocm-smi printed nothing")[:200])
        else:
            return [], "neither nvidia-smi nor rocm-smi is installed on this machine"
        try:
            out = run_reader(argv, shell)
        except (OSError, subprocess.TimeoutExpired) as e:
            return [], f"nvidia-smi failed: {e}"
        gpus = parse_nvidia_smi(out.stdout)
        if not gpus:
            return [], (out.stderr.strip() or out.stdout.strip() or "nvidia-smi printed nothing")[:200]
        return gpus, None

    def stats(self) -> Dict[str, Any]:
        cur = cpu_times(_read("/proc/stat") or "")
        cpu = {"cores": os.cpu_count(), "util": cpu_percent(self.prev_cpu, cur), "load1": None}
        self.prev_cpu = cur or self.prev_cpu
        try:
            cpu["load1"] = round(os.getloadavg()[0], 2)
        except (OSError, AttributeError):
            pass
        mem = cgroup_memory(_read("/sys/fs/cgroup/memory.max"), _read("/sys/fs/cgroup/memory.current"))
        limited = mem is not None
        mem = mem or meminfo(_read("/proc/meminfo") or "")
        memory = {"usedMb": mem[0], "totalMb": mem[1], "container": limited} if mem else None
        disk = None
        try:
            du = shutil.disk_usage(self.disk_path)
            disk = {"path": self.disk_path, "usedGb": round(du.used / 1e9, 1), "totalGb": round(du.total / 1e9, 1)}
        except OSError:
            pass
        return {"cpu": cpu, "memory": memory, "disk": disk}


# ---------------------------------------------------------------------------
# The agent loop
# ---------------------------------------------------------------------------

def add_insights_args(parser: argparse.ArgumentParser) -> None:
    group = parser.add_argument_group("AI insights (a local GPU, or --insights-provider)")
    group.add_argument("--insights-python", default=os.environ.get("RESONANCE_INSIGHTS_PYTHON"),
                       help="GPU Python for insights_llm.py (or RESONANCE_INSIGHTS_PYTHON; off if unset)")
    group.add_argument("--insights-provider", choices=("anthropic", "openai"),
                       help="use a hosted model instead of a GPU, with the key in ANTHROPIC_API_KEY or OPENAI_API_KEY")
    group.add_argument("--insights-model", help="model for --insights-provider (default: claude-opus-5-5 or gpt-6.2-sol)")
    group.add_argument("--insights-every", type=float, default=15, metavar="MINUTES",
                       help="minimum minutes between insights updates (default 15)")
    group.add_argument("--no-insights", action="store_true", help="disable AI rankings and picks")
    group.add_argument("--team", default=os.environ.get("RESONANCE_TEAM"), help="self-hosted team number for picks (or RESONANCE_TEAM)")


class Agent:
    def __init__(self, db: Database, parallax: Optional[Parallax], machine: Machine, name: str,
                 cost_per_hour: Optional[float] = None, interval: float = 15.0,
                 log: Callable[[str], None] = print, clock: Callable[[], float] = time.time,
                 role: Optional[str] = None, idle_interval: Optional[float] = None):
        self.db, self.parallax, self.machine = db, parallax, machine
        #: Seconds between writes while idle (see IDLE_WRITE_S); None writes at every heartbeat.
        self.idle_interval = idle_interval if idle_interval and idle_interval > interval else None
        self.last_write: Optional[float] = None
        self.last_sig: Optional[str] = None
        self.uptime_ms = 0
        self.last_interval = interval
        self.name, self.cost_per_hour, self.interval = name, cost_per_hour, interval
        #: "coordinator" for a runner that rents GPUs rather than having one (parallax_runner.py).
        self.role = role
        #: Extra top-level fields for the status doc, computed at each heartbeat.
        self.extras: Dict[str, Callable[[], Any]] = {}
        self.log, self.clock = log, clock
        self.doc_id = f"gpu-{slug(name)}"
        self.started_at = int(clock() * 1000)
        self.history: List[List[Any]] = []
        self.loaded = False
        self.import_sig: Any = None
        self.last_import = 0.0
        self.last_import_info: Optional[Dict[str, Any]] = None
        self.insights = None

    def configure_insights(self, args: argparse.Namespace) -> None:
        if getattr(args, "insights_provider", None) and not args.no_insights:
            from insights_api import DEFAULT_MODELS, ApiInsights
            provider = args.insights_provider
            account = {"provider": provider, "model": args.insights_model or DEFAULT_MODELS[provider], "key": args.insights_key}
            self.insights = ApiInsights(self.db, lambda: account, args.insights_every, args.team, self.log, self.clock,
                                        provider=provider)
            self.extras["insights"] = self.insights.snapshot
            return
        # Standalone downloads and cloud installations don't need either optional script.
        if args.no_insights or args.no_results or (not self.parallax and not getattr(args, "insights_only", False)) or detect_provider():
            message = "Disabled; insights need a local Parallax GPU and results enabled."
        elif not args.insights_python:
            message = "Set --insights-python or RESONANCE_INSIGHTS_PYTHON to enable local insights."
        else:
            try:
                from insights import Insights
            except ImportError as e:
                message = f"Install insights.py alongside the agent ({e})."
            else:
                self.insights = Insights(self.db, self.parallax, args.insights_python, args.insights_every,
                                         args.team, self.log, self.clock)
                # Standalone installations may still have the pre-1.4 helper.
                self.extras["insights"] = getattr(self.insights, "snapshot", lambda: dict(self.insights.status, installed=True))
                return
        self.log(f"AI insights off: {message}")
        status = {"state": "off", "at": int(self.clock() * 1000), "message": message, "model": None, "device": None}
        self.extras["insights"] = lambda: dict(status, installed=False)

    def _load_history(self) -> None:
        if self.loaded:
            return
        self.loaded = True
        try:
            old = self.db.get(self.doc_id)
        except HttpError as e:
            self.log(f"couldn't read the previous status ({e}); starting fresh")
            return
        if old and isinstance(old.get("history"), list):
            self.history = trim_history(old["history"], self.clock())

    def parallax_state(self) -> Tuple[Optional[Dict[str, Any]], Any]:
        """(summary block, (status, replays)) or (error block, None)."""
        if not self.parallax:
            return None, None
        try:
            status = self.parallax.get("/api/status", timeout=10)
            active = self.parallax.get("/api/job/active", timeout=10)
            replays = self.parallax.get("/api/replays", timeout=20)
            event = self.parallax.get("/api/event/current", timeout=20) if (status or {}).get("event_key") else None
        except HttpError as e:
            return {"url": self.parallax.url, "reachable": False, "error": str(e)}, None
        block = {"url": self.parallax.url, "reachable": True, "error": None,
                 **parallax_summary(status, active, replays, event)}
        if self.last_import_info:
            block["lastImport"] = self.last_import_info
        return block, (status, replays)

    def heartbeat(self, quiet_ok: bool = False) -> Tuple[Dict[str, Any], Any]:
        """Samples the machine and writes the GPU doc. With `quiet_ok`, an idle machine whose
        status hasn't changed skips the write until `idle_interval` has passed."""
        self._load_history()
        now = self.clock()
        gpus, gpu_error = self.machine.gpus()
        stats = self.machine.stats()
        block, raw = self.parallax_state()
        if gpus:
            util = [g["util"] for g in gpus if g["util"] is not None]
            self.history.append([
                int(now),
                round(sum(util) / len(util)) if util else None,
                sum(g["memUsedMb"] or 0 for g in gpus),
                max((g["tempC"] for g in gpus if g["tempC"] is not None), default=None),
                sum(g["powerW"] or 0 for g in gpus) if any(g["powerW"] is not None for g in gpus) else None,
                stats["cpu"]["util"],
            ])
        self.history = trim_history(self.history, now)
        doc = {
            "_id": self.doc_id,
            "type": "gpu",
            "source": "resonance-agent",
            "agentVersion": VERSION,
            "name": self.name,
            "host": socket.gethostname(),
            "provider": detect_provider(),
            "updatedAt": int(now * 1000),
            "startedAt": self.started_at,
            "intervalS": self.interval,
            "costPerHour": self.cost_per_hour,
            "gpus": gpus,
            "gpuError": gpu_error,
            **stats,
            "parallax": block,
            "historyFields": ["t", "gpuUtil", "memUsedMb", "tempC", "powerW", "cpuUtil"],
            "history": self.history,
        }
        if self.role:
            doc["role"] = self.role
        for key, fn in self.extras.items():
            doc[key] = fn()
        idle = self.idle_interval is not None and not (block or {}).get("job")
        if idle:
            # The dashboard counts a machine as offline after 3 intervals without a write.
            doc["intervalS"] = self.idle_interval
        # Count intervals between successful writes, not wall time across sleep or
        # a lost connection. Use the previous advertised cadence, including idle mode.
        gap_ms = doc["updatedAt"] - (int(self.last_write * 1000) if self.last_write is not None else self.started_at)
        doc["uptimeMs"] = self.uptime_ms + (gap_ms if 0 < gap_ms < max(45000, self.last_interval * 3000) else 0)
        sig = json.dumps({"parallax": block, "gpuError": gpu_error, "gpus": [g.get("name") for g in gpus or []],
                          "intervalS": doc["intervalS"], "insights": doc.get("insights")}, sort_keys=True, default=str)
        due = self.last_write is None or now - self.last_write >= (self.idle_interval if idle else 0) - 0.5
        if quiet_ok and idle and not due and sig == self.last_sig:
            return doc, raw
        self.db.put(doc)
        self.uptime_ms, self.last_interval = doc["uptimeMs"], doc["intervalS"]
        self.last_write, self.last_sig = now, sig
        return doc, raw

    @property
    def source(self) -> str:
        """This machine in shared team documents: its GPU document's name."""
        return self.doc_id.removeprefix("gpu-")

    def import_results(self, raw: Any, force: bool = False) -> Optional[Dict[str, Any]]:
        """Writes per-team AI summaries when Parallax has finished new matches."""
        if not self.parallax or not raw:
            return None
        status, replays = raw
        event = (status or {}).get("event_key")
        if not event:
            return None
        done = [r for r in replays or [] if isinstance(r, dict)
                and str(r.get("status", "")).lower() in DONE_STATUSES
                and str(r.get("match_key") or "").startswith(f"{event}_")]
        sig = (event, len(done), max((str(r.get("id")) + str(r.get("created_at")) for r in done), default=""))
        now = self.clock()
        if not force and sig == self.import_sig and now - self.last_import < IMPORT_EVERY_S:
            return None
        if not done:
            self.import_sig, self.last_import = sig, now
            return None
        # Matches needs only the replay's paths. Publish them before the much slower
        # event-wide metrics, and let either side succeed even if the other fails.
        path_error = None
        try:
            paths, more = self.import_match_paths(event, done, now)
        except HttpError as e:
            paths, more, path_error = 0, True, e
        try:
            available = self.parallax.get(f"/api/scouting/{urllib.parse.quote(event)}/metrics") or {}
            keys = {str(m.get("key") or m.get("metric")) for m in available.get("metrics") or [] if isinstance(m, dict)}
            envelopes = [self.parallax.get(f"/api/scouting/{urllib.parse.quote(event)}/metric/{k}", timeout=300)
                         for k in METRICS if not keys or k in keys]
            docs = build_ai_docs(event, [e for e in envelopes if e], self.log)
            teams = len(docs)
            existing = self.db.by_prefix(f"ai-{slug(event)}-")
            merged = merge_ai_docs(docs, existing, self.source, done)
            written, conflicts = 0, 0
            for doc_id, doc in merged.items():
                if doc and same_content(existing.get(doc_id), doc):
                    continue
                if doc_id not in existing:
                    self.db.revs.pop(doc_id, None)
                try:
                    if doc:
                        doc["updatedAt"] = int(now * 1000)
                        self.db.put(doc, overwrite=False)
                    else:
                        self.db.delete(doc_id)
                except HttpError as e:
                    if e.status != 409:
                        raise
                    conflicts += 1  # another machine wrote it just now: merge again with what it wrote
                    continue
                written += 1
            if path_error:
                raise path_error
            more = more or conflicts > 0
            written += paths
            info = {"at": int(now * 1000), "event": event, "teams": teams, "written": written,
                    "matches": len(done), "metrics": sorted({m for d in docs.values() for m in d["metrics"]}), "error": None}
            self.log(f"results: {teams} teams from {len(done)} matches, {written} updated")
        except HttpError as e:
            info = {"at": int(now * 1000), "event": event, "error": str(e)}
            self.log(f"results import failed: {e}")
            self.last_import_info = info
            return info
        # With robot paths still to fetch or a document to merge again, the next loop imports again.
        self.import_sig, self.last_import, self.last_import_info = (None if more else sig), now, info
        return info

    def import_match_paths(self, event: str, done: List[Dict[str, Any]], now: float) -> Tuple[int, bool]:
        """Robot paths for each analysed match whose newest run isn't stored yet, or is stored in an
        older document version: (written, more left for next time). Paths another machine stored
        since this one's run stay, or the two would replace each other's on every import."""
        newest: Dict[str, str] = {}
        made = {str(r.get("id")): to_epoch_ms(r.get("created_at")) or 0 for r in done}
        for r in sorted(done, key=lambda r: str(r.get("created_at") or "")):
            newest[str(r["match_key"])] = str(r.get("id"))
        existing = self.db.by_prefix(f"ai-match-{slug(event)}-")
        written = 0
        def stale(mk: str, rid: str) -> bool:
            old = existing.get(match_doc_id(event, mk)) or {}
            if (_num(old.get("schema")) or 1) < MATCH_DOC_SCHEMA:
                return True
            return old.get("replay") != rid and (old.get("replay") in made or made[rid] > (_num(old.get("updatedAt")) or 0))
        todo = [(mk, rid) for mk, rid in newest.items() if stale(mk, rid)]
        todo.sort(key=lambda pair: made[pair[1]], reverse=True)  # newest match before a backlog
        for mk, rid in todo[:MATCH_PATHS_PER_IMPORT]:
            q = urllib.parse.quote
            try:
                payload = self.parallax.get(f"/api/scouting/{q(event)}/match/{q(mk)}", timeout=120)
            except HttpError as e:
                self.log(f"robot paths for {mk}: {e}")
                continue
            doc = build_match_doc(event, payload or {}, replay=rid)
            if doc is None:
                self.log(f"robot paths for {mk}: no match in Parallax's response")
                continue
            doc["updatedAt"] = int(now * 1000)
            self.db.put(doc)
            self.log(f"published {mk} to Matches ({len(doc['robots'])} robots)")
            written += 1
        return written, len(todo) > MATCH_PATHS_PER_IMPORT

    def run(self, once: bool = False, results: bool = True) -> bool:
        """Loops forever; with `once`, sends one update and says whether it worked."""
        failures = 0
        while True:
            started = self.clock()
            try:
                doc, raw = self.heartbeat(quiet_ok=not once)
                if failures:
                    self.log("connected again")
                failures = 0
                if results and self.import_results(raw, force=once):
                    doc, _ = self.heartbeat()  # show the import result right away
                if self.insights and not once:
                    # A hosted model doesn't share the GPU, so it needn't wait for Parallax.
                    self.insights.tick({"reachable": True, "idle": True} if getattr(self.insights, "provider", None) else doc["parallax"])
            except HttpError as e:
                failures += 1
                if once or failures == 1 or failures % 20 == 0:
                    self.log(f"couldn't update {self.db.describe()}: {e}")
                if e.status in (401, 403) and self.db.key and failures in (1, 3):
                    self.log("the agent key was refused; make a new one in Settings → AI insights → Our own computer")
            if once:
                return failures == 0
            time.sleep(max(1.0, self.interval - (self.clock() - started)))


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="GPU status and Parallax results for Resonance Scouting.")
    where = p.add_argument_group("where to write (pick one)")
    where.add_argument("--key", default=os.environ.get("RESONANCE_AGENT_KEY"), help="agent key from Settings → AI insights → Our own computer (hosted site); or set RESONANCE_AGENT_KEY")
    where.add_argument("--auth-url", default=os.environ.get("RESONANCE_AUTH_URL", DEFAULT_AUTH_URL), help=f"sign-in server (default {DEFAULT_AUTH_URL})")
    where.add_argument("--couch", help="CouchDB URL of a self-hosted server, e.g. http://192.168.1.20:5984")
    where.add_argument("--db", default="scouting", help="database on --couch (default scouting)")
    where.add_argument("--user", help="CouchDB user for --couch, if it needs one")
    where.add_argument("--password", default=os.environ.get("RESONANCE_COUCH_PASSWORD"), help="password for --user (or RESONANCE_COUCH_PASSWORD)")
    p.add_argument("--parallax", default=DEFAULT_PARALLAX, help=f"Parallax server (default {DEFAULT_PARALLAX}); use http://localhost:8014 through `rp tunnel`")
    p.add_argument("--no-parallax", action="store_true", help="GPU status only")
    p.add_argument("--no-results", action="store_true", help="don't copy Parallax results, only report status")
    p.add_argument("--name", default=os.environ.get("RESONANCE_AGENT_NAME") or socket.gethostname(), help="machine name on the dashboard (default: hostname)")
    p.add_argument("--cost-per-hour", type=float, help="what the machine costs in $/hour, to show running cost")
    p.add_argument("--gpu-cmd", help="command that prints nvidia-smi CSV, for a GPU on another machine ($QUERY is replaced with the field list)")
    p.add_argument("--interval", type=float, default=15.0, help="seconds between updates (default 15)")
    p.add_argument("--idle-interval", type=float, default=IDLE_WRITE_S,
                   help=f"while Parallax has no job running, seconds between updates unless something changes "
                        f"(default {IDLE_WRITE_S:g}; 0 = same as --interval)")
    p.add_argument("--once", action="store_true", help="send one update and exit (a connection test)")
    p.add_argument("--version", action="version", version=VERSION)
    add_insights_args(p)
    args = p.parse_args(argv)

    if bool(args.key) == bool(args.couch):
        p.error("give either --key (hosted) or --couch (self-hosted)")
    if args.insights_provider:
        name = "ANTHROPIC_API_KEY" if args.insights_provider == "anthropic" else "OPENAI_API_KEY"
        args.insights_key = os.environ.pop(name, "").strip()
        if not args.insights_key:
            p.error(f"set {name} for --insights-provider {args.insights_provider}")
        if importlib.util.find_spec("insights") is None or importlib.util.find_spec("insights_api") is None:
            p.error("put insights.py and insights_api.py beside resonance_agent.py for --insights-provider")
    db = Database(key=args.key, auth_url=args.auth_url, couch=args.couch, db=args.db, user=args.user, password=args.password)
    parallax = None if args.no_parallax else Parallax(args.parallax)
    agent = Agent(db, parallax, Machine(args.gpu_cmd), args.name, args.cost_per_hour, max(5.0, args.interval),
                  idle_interval=args.idle_interval or None)
    stamp = lambda m: print(f"{datetime.now().strftime('%H:%M:%S')} {m}", flush=True)
    agent.log = stamp
    stamp(f"resonance-agent {VERSION}: '{args.name}' → {'hosted team database' if args.key else db.describe()}"
          + (f", Parallax at {parallax.url}" if parallax else ""))
    agent.configure_insights(args)
    try:
        ok = agent.run(once=args.once, results=not args.no_results)
    except KeyboardInterrupt:
        stamp("stopped")
        return 0
    finally:
        if agent.insights:
            agent.insights.shutdown()
    if ok:
        stamp(f"sent one update to {db.describe()}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
