"""Tests for resonance_agent.py. Run: python3 -m unittest -v (from agent/)."""
import argparse
import json
import os
import shutil
import subprocess
import tempfile
import time
import unittest
import urllib.parse
from pathlib import Path
from unittest.mock import Mock, patch

import resonance_agent as ra


def envelope(metric, version, teams, **extra):
    return {
        "schema": "frc-vision-scorer.scouting", "schema_version": 1,
        "metric": metric, "metric_version": version, "metric_title": metric,
        "event_key": "2026test", "year": 2026, "generated_at": "2026-03-07T20:00:00+00:00",
        "frame": {"units": "m", "field_m": [16.541, 8.069], "perspective": "alliance"},
        "params": {}, "sources": [], "skipped": [], "teams": teams, **extra,
    }


def row(match, alliance="blue", station=1, level="qm", set_number=1, **fields):
    key = f"2026test_{level}{match}" if level == "qm" else f"2026test_{level}{set_number}m{match}"
    return {"match_key": key, "comp_level": level, "set_number": set_number, "match_number": match,
            "alliance": alliance, "station": station, **fields}


ENVELOPES = [
    envelope("movement", 1, {
        "9068": {"team_number": 9068, "n_matches": 2, "n_counted": 2, "low_data": False, "coverage": 0.71,
                 "avg_speed_mps": 1.28, "moving_frac": 0.74, "max_sustained_mps": 2.5, "rank": 1,
                 "matches": [row(3, coverage=0.68, counted=True, moving_frac=0.7, avg_speed_mps=1.3),
                             row(1, coverage=0.74, counted=True, moving_frac=0.78, avg_speed_mps=1.26)]},
        "254": {"team_number": 254, "n_matches": 1, "n_counted": 0, "low_data": True, "coverage": 0.1, "rank": None,
                "matches": [row(1, alliance="red", coverage=0.1, counted=False)]},
    }),
    envelope("cycles", 1, {
        "9068": {"team_number": 9068, "cycles_per_min": 1.36, "cycles_teleop_per_match": 3.5,
                 "cycles_auto_per_match": 1.0, "median_cycle_s": 21.0, "coverage": 0.63, "rank": 4,
                 "matches": [row(1, cycles_teleop=4, cycles_auto=1, coverage=0.6),
                             row(4, level="sf", set_number=2, cycles_teleop=3, cycles_auto=1, coverage=0.5)]},
    }),
    envelope("defense", 1, {
        "9068": {"team_number": 9068, "opp_side_frac": 0.015, "opp_side_s_per_match": 1.4, "matches_long": 0, "rank": 9,
                 "matches": [row(1, opp_side_s=2.8)]},
    }),
    envelope("auto_paths", 2, {
        "9068": {"team_number": 9068, "n_matches": 2, "n_with_path": 2,
                 "clusters": [{"id": 0, "count": 2, "representative": "2026test_qm1", "duration_s": 19.6,
                               "members": ["2026test_qm1", "2026test_qm3"]}],
                 "matches": [row(1, coverage=0.97, cluster=0, start_check="ok",
                                 points=[[i * 0.1, 3 + i * 0.01, 2.0] for i in range(200)]),
                             row(3, coverage=0.0, cluster=None, start_check=None, points=[])]},
    }),
    envelope("shift_heatmap", 2, {
        "9068": {"team_number": 9068, "n_matches": 2, "by_station": {"all": {
            "active": {"seconds": 30.0, "cells": [[1, 5, 10.0], [2, 5, 20.0]],
                       "summary": {"own_zone_frac": 1.0, "neutral_zone_frac": 0.0, "opp_zone_frac": 0.0}},
            "endgame": {"seconds": 10.0, "cells": [[2, 5, 4.0], [20, 3, 6.0]],
                        "summary": {"own_zone_frac": 0.4, "neutral_zone_frac": 0.0, "opp_zone_frac": 0.6}},
            "unknown": {"seconds": 0.0, "cells": [], "summary": {"own_zone_frac": None}}}}},
    }, grid={"cell_m": 0.5, "nx": 34, "ny": 17, "field_m": [16.541, 8.069]}),
    envelope("shift_heatmap", 9, {"9068": {"team_number": 9068}}),   # unknown version
    envelope("cycles", 7, {"9068": {"team_number": 9068}}),          # unknown version
]


class Helpers(unittest.TestCase):
    def test_parses_nvidia_smi(self):
        gpus = ra.parse_nvidia_smi(
            "0, NVIDIA GeForce RTX 5090, 43, 12950, 32607, 61, 310.52, 575.00, 30, 2610\n"
            "1, NVIDIA GeForce RTX 5090, [N/A], 0, 32607, 35, [N/A], 575.00, [N/A], 210\n"
        )
        self.assertEqual(len(gpus), 2)
        self.assertEqual(gpus[0]["name"], "NVIDIA GeForce RTX 5090")
        self.assertEqual(gpus[0]["util"], 43)
        self.assertEqual(gpus[0]["powerW"], 311)
        self.assertIsNone(gpus[1]["util"])
        self.assertIsNone(gpus[1]["fanPct"])

    def test_cpu_memory_and_cgroups(self):
        a = ra.cpu_times("cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 1 2 3 4")
        b = ra.cpu_times("cpu  200 0 200 900 0 0 0 0 0 0")
        self.assertEqual(ra.cpu_percent(a, b), 66.7)
        self.assertIsNone(ra.cpu_percent(None, b))
        self.assertEqual(ra.meminfo("MemTotal: 2048000 kB\nMemFree: 100 kB\nMemAvailable: 1024000 kB\n"), (1000, 2000))
        self.assertEqual(ra.cgroup_memory(str(8 * 2 ** 30), str(2 ** 30)), (1024, 8192))
        self.assertIsNone(ra.cgroup_memory("max", "123"))

    def test_progress_and_times(self):
        self.assertEqual(ra.normalize_progress(0.5), 0.5)
        self.assertEqual(ra.normalize_progress(42), 0.42)
        self.assertEqual(ra.normalize_progress("80%"), 0.8)
        self.assertEqual(ra.normalize_progress({"frame": 50, "total": 200}), 0.25)
        self.assertEqual(ra.normalize_progress({"pct": 90}), 0.9)
        self.assertIsNone(ra.normalize_progress(None))
        self.assertEqual(ra.to_epoch_ms(1_700_000_000), 1_700_000_000_000)
        self.assertEqual(ra.to_epoch_ms(1_700_000_000_000), 1_700_000_000_000)
        self.assertEqual(ra.to_epoch_ms("2026-03-07T20:00:00"), ra.to_epoch_ms("2026-03-07T20:00:00Z"))
        self.assertIsNone(ra.to_epoch_ms("yesterday"))

    def test_labels_and_paths(self):
        self.assertEqual(ra.match_label(row(12)), "12")
        self.assertEqual(ra.match_label(row(1, level="sf", set_number=4)), "sf4m1")
        path = ra.downsample([[i, i, i * 2] for i in range(100)], 10)
        self.assertEqual(len(path), 10)
        self.assertEqual(path[0], [0.0, 0.0])
        self.assertEqual(path[-1], [99.0, 198.0])
        self.assertEqual(ra.downsample([[1, 2]]), [[1.0, 2.0]])
        self.assertEqual(ra.slug("2026 Curie!"), "2026-curie")


class RealHttp(unittest.TestCase):
    """The real http(), not an injected fake: every network failure has to be an HttpError(0)."""

    def test_network_failures_are_http_errors(self):
        import http.client
        import urllib.error
        for failure in (urllib.error.URLError("refused"), ConnectionResetError(), TimeoutError(),
                        http.client.IncompleteRead(b"partial"), http.client.BadStatusLine("")):
            with self.subTest(failure=type(failure).__name__), \
                    patch.object(ra.urllib.request, "urlopen", side_effect=failure), self.assertRaises(ra.HttpError) as caught:
                ra.http("GET", "http://127.0.0.1:8004/api/status")
            self.assertEqual(caught.exception.status, 0)
        with self.assertRaises(ra.HttpError):  # nothing listens on port 1
            ra.http("GET", "http://127.0.0.1:1/x", timeout=2)


class AiDocs(unittest.TestCase):
    def setUp(self):
        self.logged = []
        self.docs = ra.build_ai_docs("2026test", ENVELOPES, self.logged.append)

    def test_one_doc_per_team(self):
        self.assertEqual(sorted(self.docs), ["ai-2026test-254", "ai-2026test-9068"])
        doc = self.docs["ai-2026test-9068"]
        self.assertEqual(doc["type"], "ai")
        self.assertEqual(doc["team"], "9068")
        self.assertEqual(doc["metrics"], ["auto_paths", "cycles", "defense", "movement", "shift_heatmap"])
        self.assertEqual(doc["generatedAt"], "2026-03-07T20:00:00+00:00")
        self.assertTrue(any("shift_heatmap v9" in m for m in self.logged))
        self.assertTrue(any("cycles v7" in m for m in self.logged))

    def test_team_keys_without_a_team_number_still_name_the_team(self):
        envs = [envelope("movement", 1, {
            "frc254": {"n_matches": 1, "matches": [row(1)]},
            "frc0118": {"team_number": "0118", "n_matches": 1, "matches": [row(2)]},
            "nonsense": {"n_matches": 1, "matches": [row(3)]},
        })]
        docs = ra.build_ai_docs("2026test", envs)
        self.assertEqual(sorted(docs), ["ai-2026test-118", "ai-2026test-254"])
        self.assertEqual(docs["ai-2026test-254"]["team"], "254")
        self.assertEqual(docs["ai-2026test-118"]["team"], "118")

    def test_summary_and_ranks(self):
        doc = self.docs["ai-2026test-9068"]
        s = doc["summary"]
        self.assertEqual(s["cyclesTeleop"], 3.5)
        self.assertEqual(s["avgSpeed"], 1.28)
        self.assertEqual(s["oppSideS"], 1.4)
        self.assertEqual(s["autoRoutines"], 1)
        self.assertEqual(s["matches"], 2)
        self.assertFalse(s["lowData"])
        self.assertEqual(doc["ranks"]["movement"], {"rank": 1, "of": 1})
        self.assertEqual(doc["ranks"]["cycles"], {"rank": 4, "of": 4})
        self.assertEqual(self.docs["ai-2026test-254"]["ranks"]["movement"], {"rank": None, "of": 1})

    def test_match_rows_in_play_order(self):
        rows = self.docs["ai-2026test-9068"]["matches"]
        self.assertEqual([r["match"] for r in rows], ["1", "3", "sf2m4"])
        first = rows[0]
        self.assertEqual(first["coverage"], 0.74)  # movement's whole-match coverage wins
        self.assertEqual(first["cyclesTeleop"], 4)
        self.assertEqual(first["oppSideS"], 2.8)
        self.assertEqual(first["routine"], 0)
        self.assertNotIn("_order", first)

    def test_routines_are_compact(self):
        doc = self.docs["ai-2026test-9068"]
        self.assertEqual(len(doc["routines"]), 1)
        self.assertEqual(len(doc["routines"][0]["path"]), ra.PATH_POINTS)
        self.assertEqual(doc["field"], [16.541, 8.069])
        self.assertLess(len(json.dumps(doc)), 4000)

    def test_where_the_robot_drives(self):
        doc = self.docs["ai-2026test-9068"]
        self.assertEqual(doc["heatmap"], {"cellM": 0.5, "nx": 34, "ny": 17, "seconds": 40.0,
                                          "cells": [[1, 5, 10.0], [2, 5, 24.0], [20, 3, 6.0]]})
        s = doc["summary"]
        self.assertEqual((s["ownZoneFrac"], s["neutralZoneFrac"], s["oppZoneFrac"]), (0.85, 0.0, 0.15))
        self.assertNotIn("heatmap", self.docs["ai-2026test-254"])

    def test_same_content_ignores_bookkeeping(self):
        doc = self.docs["ai-2026test-9068"]
        stored = dict(doc, _rev="3-abc", updatedAt=123)
        self.assertTrue(ra.same_content(stored, doc))
        self.assertFalse(ra.same_content(dict(stored, team="1"), doc))
        self.assertFalse(ra.same_content(None, doc))


def part(numbers, *, speed=1.0, counted=True, routine=0, path=((1, 1), (3, 4)), **summary):
    rows = [{"key": f"2026test_qm{n}", "match": str(n), "level": "qm", "counted": counted, "routine": routine} for n in numbers]
    return {"generatedAt": "2026-03-07", "metrics": ["movement"], "matches": rows,
            "summary": {"matches": len(rows), "counted": len(rows) if counted else 0, "avgSpeed": speed,
                        "lowData": len(rows) < 2, "autoRoutines": 1, **summary},
            "routines": [{"id": routine, "count": len(rows), "durationS": 5, "path": [list(p) for p in path]}],
            "heatmap": {"cellM": 0.5, "nx": 34, "ny": 17, "seconds": 10.0 * len(rows), "cells": [[1, 1, 10.0 * len(rows)]]}}


def team_doc(team, p, **extra):
    return {"_id": f"ai-2026test-{team}", "type": "ai", "event": "2026test", "team": team,
            "ranks": {"movement": {"rank": 1, "of": 1}}, **p, **extra}


class SeveralMachines(unittest.TestCase):
    """RunPod analysed some matches and the team's PC others: neither loses its results."""

    def merge(self, source, stored, *docs, done=None, install=""):
        """`done`: the matches in this machine's Parallax (default: the ones in `docs`); `install`: which install of it."""
        numbers = done if done is not None else sorted({int(r["match"]) for d in docs for r in d["matches"]})
        replays = [{"id": f"{source[:3]}{install}-{n:03}", "match_key": f"2026test_qm{n}", "created_at": "2026-03-07"} for n in numbers]
        merged = ra.merge_ai_docs({d["_id"]: d for d in docs}, stored, source, replays)
        return json.loads(json.dumps(merged))  # as the database would give it back

    def numbers(self, doc):
        return [r["match"] for r in doc["matches"]]

    def test_one_machine_keeps_parallaxs_own_numbers(self):
        doc = team_doc("254", part([1, 2]))
        merged = self.merge("pc", {}, doc)
        self.assertEqual([r["replay"] for r in merged[doc["_id"]]["matches"]], ["pc-001", "pc-002"])
        self.assertEqual(merged, {doc["_id"]: {**doc, "by": "pc", "install": "pc-001"}})

    def test_two_machines_add_up_and_settle(self):
        cloud = self.merge("cloud", {}, team_doc("254", part([1, 2, 30], speed=1.0, topSpeed=4.0)))
        pc_doc = team_doc("254", part([4], speed=3.0, topSpeed=None, routine=2))
        both = self.merge("pc", cloud, pc_doc)
        doc = both["ai-2026test-254"]
        self.assertEqual(self.numbers(doc), ["1", "2", "4", "30"])
        s = doc["summary"]
        self.assertEqual((s["matches"], s["counted"], s["avgSpeed"], s["topSpeed"], s["lowData"]), (4, 4, 1.5, 4.0, False))
        self.assertEqual((doc["heatmap"]["seconds"], doc["heatmap"]["cells"]), (40.0, [[1, 1, 40.0]]))
        self.assertEqual([(r["id"], r["count"]) for r in doc["routines"]], [(0, 4)])  # the same auto on both
        self.assertEqual((s["autoRoutines"], {r["routine"] for r in doc["matches"]}), (1, {0}))
        # Importing again from either side changes nothing.
        self.assertEqual(self.merge("pc", both, pc_doc), both)
        self.assertEqual(self.merge("cloud", both, team_doc("254", part([1, 2, 30], topSpeed=4.0))), both)

    def test_a_match_both_analysed_counts_once(self):
        cloud = self.merge("cloud", {}, team_doc("254", part([1, 2, 3], speed=1.0)))
        doc = self.merge("pc", cloud, team_doc("254", part([3, 4], speed=2.0, path=((9, 9), (12, 9)))))["ai-2026test-254"]
        self.assertEqual(self.numbers(doc), ["1", "2", "3", "4"])
        self.assertEqual((doc["summary"]["matches"], doc["summary"]["avgSpeed"], doc["summary"]["autoRoutines"]), (4, 1.25, 2))
        self.assertEqual([(r["id"], r["count"]) for r in doc["routines"]], [(0, 3), (1, 1)])
        self.assertEqual(doc["heatmap"]["seconds"], 40.0)  # 10 s a match

    def test_ranks_cover_every_machines_teams(self):
        cloud = self.merge("cloud", {}, team_doc("254", part([1, 2], speed=1.0)), team_doc("118", part([1, 2], speed=3.0)))
        both = self.merge("pc", cloud, team_doc("9068", part([4, 5], speed=2.0)))
        self.assertEqual({d["team"]: d["ranks"]["movement"]["rank"] for d in both.values()}, {"118": 1, "9068": 2, "254": 3})
        self.assertEqual(both["ai-2026test-118"]["by"], "cloud")

    def test_documents_from_before_the_split(self):
        stored = {"ai-2026test-254": team_doc("254", part([1, 2, 3]), _rev="4-a")}
        mixed = self.merge("pc", stored, team_doc("254", part([4])))
        self.assertEqual(self.numbers(mixed["ai-2026test-254"]), ["1", "2", "3", "4"])
        # Whoever wrote it takes it over on its next import, and it isn't kept twice.
        after = self.merge("cloud", mixed, team_doc("254", part([1, 2, 3])))["ai-2026test-254"]
        self.assertEqual(sorted(after["parts"]), ["cloud", "pc"])

    def test_a_reinstalled_machine_keeps_its_earlier_results(self):
        first = self.merge("pc", {}, team_doc("254", part([1, 2, 3])), team_doc("118", part([1])))
        again = self.merge("pc", first, team_doc("254", part([4])), install="b")
        self.assertEqual(self.numbers(again["ai-2026test-254"]), ["1", "2", "3", "4"])
        self.assertEqual(self.numbers(again["ai-2026test-118"]), ["1"])
        third = self.merge("pc", again, team_doc("254", part([5])), install="c")
        self.assertEqual(self.numbers(third["ai-2026test-254"]), ["1", "2", "3", "4", "5"])
        # Analysed again since: the new result replaces the earlier one.
        fourth = self.merge("pc", third, team_doc("254", part([3, 5], speed=9.0)), install="c")["ai-2026test-254"]
        self.assertEqual(self.numbers(fourth), ["1", "2", "3", "4", "5"])
        self.assertEqual({r["match"]: r["replay"][:3] for r in fourth["matches"]}["3"], "pcc")

    def test_a_reinstall_whose_first_import_was_cut_short(self):
        first = self.merge("pc", {}, team_doc("118", part([1, 2])), team_doc("254", part([1, 3])))
        new = lambda: (team_doc("118", part([4])), team_doc("254", part([4])))
        whole = self.merge("pc", first, *new(), install="b")
        half = {**first, "ai-2026test-118": whole["ai-2026test-118"]}  # only 118's document was written
        retried = self.merge("pc", half, *new(), install="b")
        self.assertEqual(retried, whole)
        self.assertEqual(self.numbers(retried["ai-2026test-254"]), ["1", "3", "4"])
        self.assertEqual(self.merge("pc", retried, *new(), install="b"), whole)

    def test_a_corrected_team_number_moves_the_match(self):
        first = self.merge("pc", {}, team_doc("254", part([1, 2, 3], speed=3.0)), team_doc("999", part([2])))
        fixed = self.merge("pc", first, team_doc("254", part([1, 2], speed=1.0)), team_doc("118", part([3])), done=[1, 2, 3])
        doc = fixed["ai-2026test-254"]
        self.assertEqual((self.numbers(doc), doc["summary"]["avgSpeed"], doc["by"], doc.get("parts")), (["1", "2"], 1.0, "pc", None))
        self.assertEqual(self.numbers(fixed["ai-2026test-118"]), ["3"])
        self.assertIsNone(fixed["ai-2026test-999"])  # a number no robot had after all
        # The same with another machine's matches there, and in a document from before the split.
        both = self.merge("cloud", first, team_doc("254", part([30])))
        fixed = self.merge("pc", both, team_doc("254", part([1, 2])), done=[1, 2, 3])["ai-2026test-254"]
        self.assertEqual((self.numbers(fixed), sorted(fixed["parts"])), (["1", "2", "30"], ["cloud", "pc"]))
        old = {"ai-2026test-254": team_doc("254", part([1, 2, 3], speed=3.0))}
        fixed = self.merge("pc", old, team_doc("254", part([1, 2], speed=1.0)), done=[1, 2, 3])["ai-2026test-254"]
        self.assertEqual((self.numbers(fixed), fixed["summary"]["avgSpeed"]), (["1", "2"], 1.0))

    def test_a_deleted_replay_leaves_the_board(self):
        first = self.merge("pc", {}, team_doc("254", part([1, 2, 3])), team_doc("118", part([3])))
        after = self.merge("pc", first, team_doc("254", part([1, 2])))
        self.assertEqual(self.numbers(after["ai-2026test-254"]), ["1", "2"])
        self.assertIsNone(after["ai-2026test-118"])
        both = self.merge("cloud", first, team_doc("118", part([30])))
        after = self.merge("pc", both, team_doc("254", part([1, 2])))["ai-2026test-118"]
        self.assertEqual((self.numbers(after), after["by"]), (["30"], "cloud"))

    def test_checking_a_match_again_only_improves_it(self):
        def lost(doc, *matches):
            for r in doc["matches"]:
                r["counted"] = r["match"] not in matches
            return doc

        def again(stored, doc, *runs, source="pc"):
            """The match's newest replay is its last run; the older ones are still in Parallax."""
            replays = [{"id": f"{source}-{n:03}{run}", "match_key": f"2026test_qm{n}", "created_at": f"2026-03-07T0{i}"}
                       for n in (1, 2, 3) for i, run in enumerate(runs if n == 2 else "a")]
            return json.loads(json.dumps(ra.merge_ai_docs({doc["_id"]: doc}, stored, source, replays)))

        counted = lambda d: {r["match"]: (r["counted"], r["replay"]) for r in d["ai-2026test-254"]["matches"]}  # noqa: E731
        good, bad = lambda: team_doc("254", part([1, 2, 3])), lambda: lost(team_doc("254", part([1, 2, 3])), "2")
        # A robot the second look found.
        found = again(again({}, bad(), "a"), good(), "a", "b")
        self.assertEqual((counted(found)["2"], found["ai-2026test-254"].get("parts")), ((True, "pc-002b"), None))
        # One it lost keeps the first result, on every later import too.
        first = again({}, good(), "a")
        kept = again(first, bad(), "a", "b")
        self.assertEqual(counted(kept), {"1": (True, "pc-001a"), "2": (True, "pc-002a"), "3": (True, "pc-003a")})
        self.assertEqual(kept["ai-2026test-254"]["summary"]["counted"], 3)
        self.assertEqual(again(kept, bad(), "a", "b"), kept)
        # Until a later look finds it, or the older replay is deleted in Parallax.
        self.assertEqual(counted(again(kept, good(), "a", "b", "c"))["2"], (True, "pc-002c"))
        self.assertEqual(counted(again(kept, bad(), "b"))["2"], (False, "pc-002b"))

    def test_checking_a_match_again_keeps_the_look_that_followed_the_robot_longer(self):
        def look(stored, *runs, seconds=150):
            """One look at Q2 per (replay, share of the match followed), the last of them the newest."""
            doc = team_doc("254", part([1, 2, 3]))
            doc["matches"][1].update(coverage=runs[-1][1], counted=runs[-1][1] >= 0.1875)
            replays = [{"id": f"pc-{n:03}{run}", "match_key": f"2026test_qm{n}", "created_at": f"2026-03-07T0{i}",
                        "duration_sec": seconds if i else 150}
                       for n in (1, 2, 3) for i, run in enumerate([r for r, _ in runs] if n == 2 else "a")]
            return json.loads(json.dumps(ra.merge_ai_docs({doc["_id"]: doc}, stored, "pc", replays)))

        q2 = lambda d: next((r["replay"], r["coverage"]) for r in d["ai-2026test-254"]["matches"] if r["match"] == "2")  # noqa: E731
        for first, second in ((0.5, 0.3), (0.15, 0.05)):  # both counted, then neither
            kept = look(look({}, ("a", first)), ("a", first), ("b", second))
            self.assertEqual(q2(kept), ("pc-002a", first))
            self.assertEqual(len(kept["ai-2026test-254"]["matches"]), 3)
            self.assertEqual(look(kept, ("a", first), ("b", second)), kept)
            # A third that's between them changes nothing, and a longer one wins.
            self.assertEqual(q2(look(kept, ("a", first), ("b", second), ("c", first - 0.01))), ("pc-002a", first))
            self.assertEqual(q2(look(kept, ("a", first), ("b", second), ("c", 0.9))), ("pc-002c", 0.9))
            self.assertEqual(q2(look(look({}, ("a", second)), ("a", second), ("b", first))), ("pc-002b", first))
        # Another video took the wrong one's place.
        self.assertEqual(q2(look(look({}, ("a", 0.5)), ("a", 0.5), ("b", 0.3), seconds=190)), ("pc-002b", 0.3))

    def test_another_machine_finds_a_robot_the_first_one_lost(self):
        first = team_doc("254", part([1, 2, 3]))
        first["matches"][1]["counted"] = False
        both = self.merge("pc", self.merge("cloud", {}, first), team_doc("254", part([2])))["ai-2026test-254"]
        self.assertEqual([(r["match"], r["replay"][:3]) for r in both["matches"]], [("1", "clo"), ("2", "pc-"), ("3", "clo")])
        self.assertEqual((both["summary"]["matches"], both["summary"]["counted"]), (3, 3))

    def test_no_numbers_from_parallax_change_nothing(self):
        first = self.merge("pc", {}, team_doc("254", part([1, 2, 3])))
        self.assertEqual(self.merge("pc", first, done=[1, 2, 3]), {})


def robot(team, alliance, pos, t, x, y, segments):
    return {"team_number": team, "alliance": alliance, "alliance_position": pos,
            "path": {"n_points": len(t), "seen_s": {"auto": 15.0, "teleop": 100.0},
                     "segments": segments, "t": t, "x": x, "y": y}}


T = [i * 0.2 for i in range(200)]      # 0..39.8 s, 5 points a second
MATCH_FILE = {
    "schema": "frc-vision-scorer.scouting-match", "schema_version": 3, "event_key": "2026test",
    "generated_at": "2026-03-07T20:05:00+00:00", "path_frame": {"field_m": [16.541, 8.069]},
    "match": {"match_key": "2026test_qm1", "comp_level": "qm", "set_number": 1, "match_number": 1,
              "replay_id": "r1", "auto_s": 20.0, "robots": [
                  # One piece 0..30 s, a lost second, then a 1 s scrap (a label jump).
                  robot(9068, "blue", 1, T, [1 + i * 0.01 for i in range(200)], [2.0] * 200, [[0, 150], [160, 165]]),
                  robot(254, "red", 2, [], [], [], []),
              ]},
}


class MatchPaths(unittest.TestCase):
    def test_whole_match_paths_split_at_auto_and_thinned(self):
        doc = ra.build_match_doc("2026test", MATCH_FILE, replay="r1")
        self.assertEqual(doc["_id"], "ai-match-2026test-qm1")
        self.assertEqual((doc["type"], doc["match"], doc["replay"], doc["field"], doc["autoS"]),
                         ("ai-match", "1", "r1", [16.541, 8.069], 20.0))
        blue, red = doc["robots"]
        self.assertEqual((blue["team"], blue["alliance"], blue["station"], blue["seenS"]), ("9068", "blue", 1, 115.0))
        self.assertEqual([p["auto"] for p in blue["pieces"]], [True, False])   # the 1 s scrap is gone
        auto, teleop = blue["pieces"]
        self.assertEqual(auto["points"][0], [1.0, 2.0])
        self.assertEqual(len(auto["points"]), 21)          # 0, 1 … 19 s, and the last point at 19.8 s
        self.assertEqual(teleop["points"][-1], [2.5, 2.0])   # each piece keeps its last point
        self.assertEqual(len(auto["times"]), len(auto["points"]))
        self.assertEqual((auto["times"][0], auto["times"][1]), (0.0, 1.0))
        self.assertEqual(doc["schema"], ra.MATCH_DOC_SCHEMA)
        self.assertEqual(red["pieces"], [])
        self.assertLess(len(json.dumps(doc)), 2500)

    def test_nothing_usable(self):
        self.assertIsNone(ra.build_match_doc("2026test", {"detail": "no usable replay"}))


class ParallaxStatus(unittest.TestCase):
    def test_summarises_jobs_and_replays(self):
        replays = [
            {"id": "a", "match_key": "2026test_qm1", "status": "complete", "processing_sec": 300, "created_at": "2026-03-07T10:00:00"},
            {"id": "b", "match_key": "2026test_qm2", "status": "complete", "processing_sec": 320, "created_at": "2026-03-07T10:06:00"},
            {"id": "c", "match_key": "2026test_qm3", "status": "error", "processing_sec": 12, "created_at": "2026-03-07T10:07:00"},
            {"id": "d", "match_key": "2025old_qm1", "status": "complete", "processing_sec": 1, "created_at": "2025-01-01T00:00:00"},
        ]
        out = ra.parallax_summary(
            {"event_key": "2026test", "event_name": "Test Regional"},
            {"job_id": "j9", "status": "processing", "match_key": "2026test_qm4", "progress": 37, "started_at": 1_700_000_000},
            replays,
            {"matches": [{"comp_level": "qm"}] * 60 + [{"comp_level": "sf"}] * 4, "teams": [{"team_number": 2102}, "frc254", 1241, "frc254", "bogus"]},
        )
        self.assertEqual(out["teams"], ["254", "1241", "2102"])
        self.assertEqual(out["event"], "2026test")
        self.assertEqual(out["analysed"], 2)
        self.assertEqual(out["failed"], 1)
        self.assertEqual(out["avgMatchS"], 310.0)
        self.assertEqual(out["scheduled"], 60)
        self.assertEqual(out["job"]["progress"], 0.37)
        self.assertEqual(out["job"]["startedAt"], 1_700_000_000_000)
        self.assertEqual([r["match"] for r in out["recent"]], ["2026test_qm3", "2026test_qm2", "2026test_qm1"])
        self.assertEqual(out["lastDoneAt"], ra.to_epoch_ms("2026-03-07T10:06:00"))

    def test_no_job(self):
        out = ra.parallax_summary({"event_key": None}, {"job_id": None}, [], None)
        self.assertIsNone(out["job"])
        self.assertEqual(out["analysed"], 0)
        self.assertEqual(out["teams"], [])

    def test_teams_from_the_schedule(self):
        event = {"matches": [{"comp_level": "qm", "alliances": {"red": {"team_keys": ["frc1", "frc2"]}, "blue": {"team_keys": ["frc10"]}}}]}
        self.assertEqual(ra.event_teams(event), ["1", "2", "10"])


class FakeServers:
    """The auth service, CouchDB and Parallax, in memory, behind one request function."""

    def __init__(self):
        self.docs = {}
        self.tokens = 0
        self.calls = []
        self.replays = [{"id": "r1", "match_key": "2026test_qm1", "status": "complete", "processing_sec": 300,
                         "created_at": "2026-03-07T10:00:00"}]

    def __call__(self, method, url, body=None, headers=None, timeout=30):
        u = urllib.parse.urlsplit(url)
        self.calls.append((method, u.netloc + u.path))
        if u.netloc == "auth.test":
            if body == {"key": "rsa_good"}:
                self.tokens += 1
                return 200, {"accessToken": f"tok{self.tokens}", "expiresAt": 4_000_000_000_000,
                             "couchUrl": "https://couch.test", "db": "team-9068", "team": 9068}
            return 401, {"error": "unauthorized", "message": "That agent key was revoked."}
        if u.netloc == "couch.test":
            assert headers and headers["Authorization"].startswith("Bearer tok"), headers
            path = urllib.parse.unquote(u.path.split("/team-9068", 1)[1])
            if path == "/_all_docs":
                q = urllib.parse.parse_qs(u.query)
                prefix = json.loads(q["startkey"][0])
                return 200, {"rows": [{"id": k, "doc": d} for k, d in sorted(self.docs.items()) if k.startswith(prefix)]}
            doc_id = path[1:]
            if method == "GET":
                return (200, self.docs[doc_id]) if doc_id in self.docs else (404, {"error": "not_found"})
            if method == "PUT":
                current = self.docs.get(doc_id)
                if current and current["_rev"] != body.get("_rev"):
                    return 409, {"error": "conflict"}
                n = int(current["_rev"].split("-")[0]) + 1 if current else 1
                self.docs[doc_id] = dict(body, _rev=f"{n}-x")
                return 201, {"ok": True, "rev": f"{n}-x"}
            if method == "DELETE":
                if self.docs[doc_id]["_rev"] != urllib.parse.parse_qs(u.query)["rev"][0]:
                    return 409, {"error": "conflict"}
                del self.docs[doc_id]
                return 200, {"ok": True}
        if u.netloc == "parallax.test":
            if u.path == "/api/status":
                return 200, {"event_key": "2026test", "event_name": "Test"}
            if u.path == "/api/job/active":
                return 200, {"job_id": None}
            if u.path == "/api/replays":
                return 200, self.replays
            if u.path == "/api/event/current":
                return 200, {"matches": []}
            if u.path == "/api/scouting/2026test/metrics":
                return 200, {"metrics": [{"key": k} for k in ("movement", "cycles", "defense", "auto_paths", "shift_heatmap")]}
            if u.path == "/api/scouting/2026test/match/2026test_qm1":
                return 200, MATCH_FILE
            if u.path.startswith("/api/scouting/2026test/metric/"):
                key = u.path.rsplit("/", 1)[1]
                return 200, next(e for e in ENVELOPES if e["metric"] == key)
        return 404, None


class GpuReader(unittest.TestCase):
    def test_a_reading_that_hangs_leaves_nothing_running(self):
        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder)
        script, pid = folder / "stats.sh", folder / "pid"
        # Like wsl-gpu-stats.sh: the slow part is a grandchild of the shell that times out.
        script.write_text(f"#!/bin/sh\nout=$(sh -c 'echo $$ > {pid}; exec sleep 300' | tail -1)\necho \"$out\"\n")
        script.chmod(0o755)
        with self.assertRaises(subprocess.TimeoutExpired):
            ra.run_reader(str(script), shell=True, timeout=1)
        child = int(pid.read_text())
        for _ in range(50):
            try:
                os.kill(child, 0)
            except ProcessLookupError:
                return
            if "\nState:\tZ" in (ra._read(f"/proc/{child}/status") or ""):
                return  # dead, and waiting for init to collect it
            time.sleep(0.1)
        self.fail("the reading's own child is still running")

    def test_reads_the_command_it_is_given(self):
        gpus, error = ra.Machine("echo '0, RX 7800 XT, 40, 9000, 16384, , , , , '").gpus()
        self.assertIsNone(error)
        self.assertEqual((gpus[0]["util"], gpus[0]["memUsedMb"]), (40, 9000))

    @unittest.skipUnless(shutil.which("pwsh"), "needs PowerShell")
    def test_the_windows_reader_parses(self):
        script = Path(ra.__file__).with_name("wsl-gpu.ps1")
        check = "$e = $null; [void][Management.Automation.Language.Parser]::ParseFile($env:READER, [ref]$null, [ref]$e); $e; exit $e.Count"
        result = subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", check], capture_output=True, text=True,
                                timeout=60, env=dict(os.environ, READER=str(script)))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


class FakeMachine:
    def gpus(self):
        return [{"index": 0, "name": "RTX 5090", "util": 40, "memUsedMb": 1000, "memTotalMb": 32000,
                 "tempC": 60, "powerW": 300, "powerLimitW": 575, "fanPct": 30, "clockMhz": 2600}], None

    def stats(self):
        return {"cpu": {"cores": 16, "util": 25.0, "load1": 3.0}, "memory": None, "disk": None}


class AgentLoop(unittest.TestCase):
    def setUp(self):
        self.servers = FakeServers()
        self.now = [1_772_900_000.0]
        db = ra.Database(key="rsa_good", auth_url="https://auth.test", request=self.servers)
        self.agent = ra.Agent(db, ra.Parallax("https://parallax.test", request=self.servers), FakeMachine(),
                              "Vast 5090", cost_per_hour=0.77, log=lambda m: None, clock=lambda: self.now[0])

    def test_heartbeat_and_results(self):
        self.assertTrue(self.agent.run(once=True))
        gpu = self.servers.docs["gpu-vast-5090"]
        self.assertEqual(gpu["type"], "gpu")
        self.assertEqual(gpu["costPerHour"], 0.77)
        self.assertEqual(gpu["parallax"]["analysed"], 1)
        self.assertEqual(gpu["parallax"]["lastImport"]["teams"], 2)
        self.assertEqual(len(gpu["history"]), 2)  # the status is re-sent right after the import
        self.assertIn("ai-2026test-9068", self.servers.docs)
        self.assertEqual(self.servers.docs["ai-match-2026test-qm1"]["replay"], "r1")
        self.assertEqual(self.servers.tokens, 1)

    def test_match_visible_even_if_event_metrics_fail(self):
        _, raw = self.agent.heartbeat()
        get = self.agent.parallax.get

        def slow_metrics(path, **kw):
            if path.endswith("/metrics"):
                self.assertIn("ai-match-2026test-qm1", self.servers.docs)
                raise ra.HttpError(503, "metrics unavailable")
            return get(path, **kw)

        with patch.object(self.agent.parallax, "get", slow_metrics):
            self.assertEqual(self.agent.import_results(raw)["error"], "metrics unavailable")
        self.assertIsNone(self.agent.import_results(raw)["error"])
        self.assertEqual(self.servers.docs["ai-match-2026test-qm1"]["_rev"], "1-x")

    def test_path_upload_failure_does_not_block_team_summaries(self):
        _, raw = self.agent.heartbeat()
        with patch.object(self.agent, "import_match_paths", side_effect=ra.HttpError(503, "upload failed")):
            self.assertEqual(self.agent.import_results(raw)["error"], "upload failed")
        self.assertIn("ai-2026test-9068", self.servers.docs)
        self.assertEqual(self.agent.import_results(raw)["written"], 1)

    def test_newest_paths_first_when_catching_up(self):
        self.servers.replays.append(dict(self.servers.replays[0], id="old", match_key="2026test_qm3",
                                         created_at="2026-03-07T09:00:00"))
        _, raw = self.agent.heartbeat()
        with patch.object(ra, "MATCH_PATHS_PER_IMPORT", 1):
            self.agent.import_results(raw)
        self.assertIn("ai-match-2026test-qm1", self.servers.docs)

    def test_insights_only_after_import_and_status_in_heartbeat(self):
        parser = argparse.ArgumentParser()
        ra.add_insights_args(parser)
        args = parser.parse_args(["--insights-python", "test-python", "--team", "123", "--insights-every", "7"])
        args.no_results = False
        with patch.object(ra, "detect_provider", return_value=None):
            self.agent.configure_insights(args)
        worker = self.agent.insights
        self.assertEqual((worker.python, worker.team, worker.every_s), ("test-python", "123", 420))
        worker.tick = Mock()
        self.assertTrue(self.agent.run(once=True))
        worker.tick.assert_not_called()
        self.agent.import_sig = None
        with patch.object(ra.time, "sleep", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            self.agent.run()
        gpu = self.servers.docs["gpu-vast-5090"]
        self.assertEqual(gpu["insights"]["state"], "waiting")
        self.assertTrue(gpu["insights"]["installed"])
        worker.tick.assert_called_once_with(gpu["parallax"])
        self.assertEqual(worker.tick.call_args.args[0]["lastImport"]["teams"], 2)

    def test_insights_off_without_python_or_on_rented_machine(self):
        for python, provider, disabled in [(None, None, False), ("py", "runpod", False), ("py", None, True)]:
            args = argparse.Namespace(no_insights=disabled, no_results=False, insights_python=python)
            with patch.object(ra, "detect_provider", return_value=provider):
                self.agent.configure_insights(args)
            self.assertIsNone(self.agent.insights)
            self.assertEqual(self.agent.heartbeat()[0]["insights"]["state"], "off")

    def test_a_document_another_machine_just_wrote_is_merged_again(self):
        put, raced = self.servers.__call__, []

        def request(method, url, body=None, headers=None, timeout=30):
            if method == "PUT" and "ai-2026test-9068" in url and not raced:
                raced.append(True)
                self.servers.docs["ai-2026test-9068"] = team_doc("9068", part([40]), by="cloud", _rev="1-cloud")
            return put(method, url, body, headers, timeout)
        self.agent.db.request = request
        _, raw = self.agent.heartbeat()
        self.agent.import_results(raw)
        self.assertEqual(self.servers.docs["ai-2026test-9068"]["by"], "cloud")  # not overwritten
        self.agent.import_results(raw)
        doc = self.servers.docs["ai-2026test-9068"]
        self.assertEqual(sorted(doc["parts"]), ["cloud", "vast-5090"])
        self.assertIn("40", [r["match"] for r in doc["matches"]])
        self.assertIsNone(self.agent.import_results(raw))

    def test_a_team_with_nothing_left_is_removed(self):
        self.agent.run(once=True)
        doc = json.loads(json.dumps(self.servers.docs["ai-2026test-254"]))
        self.servers.docs["ai-2026test-999"] = dict(doc, _id="ai-2026test-999", team="999")
        _, raw = self.agent.heartbeat()
        self.agent.import_results(raw, force=True)
        self.assertNotIn("ai-2026test-999", self.servers.docs)
        self.assertIn("ai-2026test-254", self.servers.docs)

    def test_paths_another_machine_stored_since_stay(self):
        self.agent.run(once=True)
        stored = self.servers.docs["ai-match-2026test-qm1"]
        for updated, kept in ((4_000_000_000_000, True), (1000, False)):  # stored after, then before, this run
            stored.update(replay="cloud-1", updatedAt=updated)
            self.agent.import_match_paths("2026test", self.servers.replays, self.now[0])
            self.assertEqual(self.servers.docs["ai-match-2026test-qm1"]["replay"], "cloud-1" if kept else "r1")

    def test_refetches_paths_stored_by_an_older_agent(self):
        self.agent.run(once=True)
        self.servers.docs["ai-match-2026test-qm1"]["schema"] = 1   # written before paths had times
        self.now[0] += 15
        _, raw = self.agent.heartbeat()
        self.agent.import_results(raw, force=True)
        self.assertEqual(sum(1 for c in self.servers.calls if c[1].endswith("/match/2026test_qm1")), 2)
        self.assertEqual(self.servers.docs["ai-match-2026test-qm1"]["schema"], ra.MATCH_DOC_SCHEMA)

    def test_skips_unchanged_results_and_keeps_history(self):
        self.agent.run(once=True)
        first_rev = self.servers.docs["ai-2026test-9068"]["_rev"]
        self.now[0] += 15
        _, raw = self.agent.heartbeat()
        self.assertIsNone(self.agent.import_results(raw))  # nothing new finished
        self.now[0] += 15
        info = self.agent.import_results(raw, force=True)
        self.assertEqual(info["written"], 0)  # same numbers and the same run's paths, so nothing rewritten
        self.assertEqual(sum(1 for c in self.servers.calls if c[1].endswith("/match/2026test_qm1")), 1)
        self.assertEqual(self.servers.docs["ai-2026test-9068"]["_rev"], first_rev)
        self.now[0] += ra.HISTORY_S + 60
        self.agent.heartbeat()
        self.assertEqual(len(self.servers.docs["gpu-vast-5090"]["history"]), 1)

    def test_uptime_excludes_offline_gaps_even_after_history_rolls_over(self):
        for seconds, uptime in [(0, 0), (15, 15), (7200, 15), (15, 30), (45, 30)]:
            self.now[0] += seconds
            doc, _ = self.agent.heartbeat()
            self.assertEqual(doc["uptimeMs"], uptime * 1000)

    def test_idle_machine_writes_less_often_but_keeps_sampling(self):
        self.agent.idle_interval = 60.0
        self.agent.run(once=True)
        rev = self.servers.docs["gpu-vast-5090"]["_rev"]
        self.assertEqual(self.servers.docs["gpu-vast-5090"]["intervalS"], 60.0)  # so the dashboard waits 3 minutes
        for _ in range(3):  # 45 s of quiet heartbeats: sampled, not written
            self.now[0] += 15
            self.agent.heartbeat(quiet_ok=True)
        self.assertEqual(self.servers.docs["gpu-vast-5090"]["_rev"], rev)
        self.now[0] += 15
        self.agent.heartbeat(quiet_ok=True)
        gpu = self.servers.docs["gpu-vast-5090"]
        self.assertNotEqual(gpu["_rev"], rev)
        self.assertEqual(gpu["uptimeMs"], 60000)
        self.assertEqual(len(gpu["history"]), 6)  # every 15 s sample is in the next write

    def test_idle_machine_writes_at_once_when_a_job_starts(self):
        self.agent.idle_interval = 60.0
        self.agent.run(once=True)
        rev = self.servers.docs["gpu-vast-5090"]["_rev"]
        servers = self.servers

        def busy(method, url, body=None, headers=None, timeout=30):
            if url.endswith("/api/job/active"):
                return 200, {"job_id": "j1", "status": "running", "match_key": "2026test_qm2"}
            return servers(method, url, body, headers, timeout)

        self.agent.parallax.request = busy
        self.now[0] += 15
        self.agent.heartbeat(quiet_ok=True)
        gpu = self.servers.docs["gpu-vast-5090"]
        self.assertNotEqual(gpu["_rev"], rev)
        self.assertEqual(gpu["parallax"]["job"]["id"], "j1")
        self.assertEqual(gpu["intervalS"], 15.0)  # busy: every heartbeat goes out
        rev = gpu["_rev"]
        self.now[0] += 15
        self.agent.heartbeat(quiet_ok=True)
        self.assertNotEqual(self.servers.docs["gpu-vast-5090"]["_rev"], rev)

    def test_reports_a_revoked_key(self):
        db = ra.Database(key="rsa_revoked", auth_url="https://auth.test", request=self.servers)
        logged = []
        agent = ra.Agent(db, None, FakeMachine(), "x", log=logged.append, clock=lambda: self.now[0])
        self.assertFalse(agent.run(once=True))
        self.assertTrue(any("revoked" in m for m in logged))
        self.assertTrue(any("make a new one" in m for m in logged))

    def test_parallax_down_is_reported_not_fatal(self):
        def down(method, url, body=None, headers=None, timeout=30):
            if "parallax.test" in url:
                raise ra.HttpError(0, "can't reach parallax.test: refused")
            return self.servers(method, url, body, headers, timeout)
        self.agent.parallax = ra.Parallax("https://parallax.test", request=down)
        self.assertTrue(self.agent.run(once=True))
        block = self.servers.docs["gpu-vast-5090"]["parallax"]
        self.assertFalse(block["reachable"])
        self.assertIn("refused", block["error"])


if __name__ == "__main__":
    unittest.main()


class RocmSmi(unittest.TestCase):
    def test_parses_rocm_smi_json(self):
        text = json.dumps({
            "card0": {"Card Series": "AMD Radeon RX 7800 XT", "GPU use (%)": "37", "VRAM Total Memory (B)": "17163091968",
                      "VRAM Total Used Memory (B)": "10737418240", "Temperature (Sensor edge) (C)": "61.0",
                      "Average Graphics Package Power (W)": "187.0"},
            "card1": {"Device Name": "Navi 32", "GPU use (%)": "N/A"},
            "system": {"Driver version": "6.8"},
        })
        gpus = ra.parse_rocm_smi(text)
        self.assertEqual(len(gpus), 2)
        self.assertEqual(gpus[0], {"index": 0, "name": "AMD Radeon RX 7800 XT", "util": 37, "memUsedMb": 10240,
                                   "memTotalMb": 16368, "tempC": 61, "powerW": 187, "powerLimitW": None,
                                   "fanPct": None, "clockMhz": None})
        self.assertEqual(gpus[1]["name"], "Navi 32")
        self.assertIsNone(gpus[1]["util"])
        self.assertEqual(ra.parse_rocm_smi("not json"), [])
