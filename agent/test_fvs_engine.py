import contextlib
import io
import json
import os
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import fvs_engine as fe

TEAMS = {"red": ["7725", "4068", "4293"], "blue": ["4593", "7546", "1619"]}
MATCH = "2026code_qm5"
FRAMES = 5010  # 30 a second, from match start to the end

#: Stands in for frc-vision-scout's Python: `-m frc_vision_scout.batch ...` and the picture's `-c`.
FAKE = """#!{python}
import json, os, sys, time
from pathlib import Path
args = sys.argv[1:]
home = Path({home!r})
if args[0] == "-c":
    Path(args[3]).write_bytes(b"jpeg of " + Path(args[2]).read_bytes()); sys.exit(0)
plan = json.loads((home / "plan.json").read_text())
with open(home / "calls.jsonl", "a") as f:
    f.write(json.dumps({{"args": args[2:], "env": dict(os.environ)}}) + "\\n")
out = Path(os.environ["FRC_OUT_DIR"])
if args[2] == "approve-calibration":
    record = out / args[3] / "calibration_batch.json"
    if plan.get("approve", True):
        record.write_text(json.dumps({{"approved": True, "needs_review": False}}))
    sys.exit(0)
match = args[-1]
assert (out / match / "match.json").exists() and list(Path(os.environ["FRC_VIDEO_DIR"]).glob(match + ".*"))
if plan.get("sleep"): time.sleep(plan["sleep"])
def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True); path.write_text(json.dumps(data))
if "calibration" in args:
    if plan.get("fit", True):
        write(out / match / "calibration.json", {{"camera": 1}})
        write(out / match / "calibration_batch.json", {{"approved": False, "needs_review": True}})
        (out / match / "reference_field.png").write_bytes(b"ref"); (out / match / "calibration_overlay.png").write_bytes(b"overlay")
        write(out / match / "status.json", {{"verdict": "incomplete:detect"}})
    else:
        write(out / match / "status.json", {{"verdict": "layout_unsupported"}})
    sys.exit(0)
write(out / match / "status.json", plan["status"])
dash = Path(os.environ["FRC_DASH_DIR"]) / match
write(dash / "meta.json", plan["meta"]); write(dash / "frames.json", plan["frames"])
"""


def export(frames=FRAMES):
    slots = {f"{side[0].upper()}{i + 1}": (side, team) for side in ("red", "blue") for i, team in enumerate(TEAMS[side])}
    track = lambda: {"x": [4.0] * frames, "y": [2.0] * frames, "pos_state": "d" * frames, "id_state": "C" * frames}  # noqa: E731
    meta = {"fps": 30.0, "events": {"match_start": 150, "auto_end": 750, "teleop_start": 870, "match_end": 5100},
            "robots": {s: {"slot": s, "team": t, "alliance": a} for s, (a, t) in slots.items()}, "final": {"red_score": 251, "blue_score": 326}}
    return meta, {"fps": 30.0, "tracks_f0": 150, "tracks_f1": 150 + frames - 1, "tracks": {s: track() for s in slots}}


OK = {"verdict": "ok_auto_identity", "info": {"video": {"native_fps": 60.0}, "overlay": {}}}


class Converter(unittest.TestCase):
    def test_a_good_export_passes_and_a_doubtful_one_does_not(self):
        meta, frames = export()
        fe.check_export(meta, frames, TEAMS)
        cases = [
            (lambda m: m["robots"]["R1"].update(team="9068"), "red robots"),
            (lambda m: m["robots"]["B2"].update(team=None), "blue robots"),
            (lambda m: m["robots"]["B2"].update(doubtful=True), "7546"),
            (lambda m: m["events"].update(match_end=None), "couldn't be read"),
            (lambda m: m["events"].update(auto_end=1200), "add up"),
        ]
        for change, why in cases:
            meta, frames = export()
            change(meta)
            with self.subTest(why), self.assertRaisesRegex(fe.Refused, why):
                fe.check_export(meta, frames, TEAMS)

    def test_frames_are_ten_a_second_in_the_videos_own_numbers(self):
        meta, frames = export(301)
        out = fe.replay_frames(meta, frames, 60.0)
        self.assertEqual(len(out), 101)
        self.assertEqual([f["frame_num"] for f in out[:3]], [300, 306, 312])
        self.assertEqual(out[10]["t"], 1.0)
        robot = next(r for r in out[0]["robots"] if r["slot"] == "R1")
        self.assertEqual((robot["team_number"], robot["confirmed"], robot["state"], robot["field_pos"]), ("7725", True, "visible", [4.0, 2.0]))

    def test_an_unseen_robot_coasts_a_second_and_an_unsure_name_is_left_out(self):
        meta, frames = export(301)
        t = frames["tracks"]["R1"]
        t["pos_state"] = "c" * 30 + "d" * 30 + "c" * 241
        t["id_state"] = "C" * 40 + "P" * 10 + "U" * 251
        seen = [next((r for r in f["robots"] if r["slot"] == "R1"), None) for f in fe.replay_frames(meta, frames, 60.0)]
        self.assertEqual(seen[:10], [None] * 10)  # never seen yet: an estimate from nothing
        self.assertEqual((seen[10]["team_number"], seen[10]["confirmed"]), ("7725", True))
        self.assertEqual((seen[14]["team_number"], seen[14]["confirmed"]), ("7725", False))
        self.assertIsNone(seen[18]["team_number"])
        self.assertEqual(seen[19]["state"], "visible")
        self.assertEqual({r["state"] for r in seen[20:29]}, {"coasting"})
        self.assertEqual(seen[31:], [None] * len(seen[31:]))

    def test_periods_start_where_the_score_bar_says(self):
        meta, _ = export()
        s = fe.replay_summary(meta, 60.0, 200, 1670)
        auto, teleop = s["periods"]
        self.assertEqual((auto["true_start_frame"], auto["end_frame"], auto["start_seconds"]), (300, 1500, 20))
        self.assertEqual((teleop["true_start_frame"], teleop["end_frame"], teleop["start_seconds"]), (1740, 10140, 140))
        self.assertTrue(s["window_labels"])  # without it Parallax calls the replay an old one


class Words(unittest.TestCase):
    def test_only_an_ok_verdict_with_names_is_accepted(self):
        for verdict in ("ok", "ok_auto_identity", "ok_matcher_identity"):
            fe.accept({"verdict": verdict})
        for verdict in ("ok_no_identity", "needs_identity_check", "needs_calibration_review", "incomplete:detect", "failed:track", "new_word", None):
            with self.subTest(verdict), self.assertRaises(fe.Refused):
                fe.accept({"verdict": verdict})

    def test_a_score_bar_that_disagrees_or_a_cut_video_is_refused(self):
        for bar in ({"teams_check": "DISAGREES with the schedule"}, {"video_gaps": [[100, 200]]}):
            with self.assertRaises(fe.Refused):
                fe.accept({"verdict": "ok", "info": {"overlay": bar}})

    def test_teams_need_a_full_numbered_lineup(self):
        row = {"key": MATCH, "alliances": {s: {"team_keys": [f"frc{t}" for t in TEAMS[s]]} for s in TEAMS}}
        self.assertEqual(fe.match_teams([row], MATCH), TEAMS)
        row["alliances"]["red"]["team_keys"][0] = "frc7725B"
        for rows in ([row], []):
            with self.assertRaises(fe.Refused):
                fe.match_teams(rows, MATCH)

    def test_amd_leaves_nvidias_packages_out(self):
        text = "# made by uv\nnumpy==2.5.5\ntorch==2.15.0\n    # via x\nnvidia-cublas==1\ntorchvision==0.29.2\ntriton==3\nscipy==1.18.1\n"
        self.assertEqual(fe.requirements(text, True), "numpy==2.5.5\nscipy==1.18.1\n")
        self.assertIn("torch==2.15.0\n", fe.requirements(text, False))


class Drive(unittest.TestCase):
    """The driver as Parallax's live mode starts it, with a stand-in for frc-vision-scout."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.app, self.home = self.tmp / "parallax", self.tmp / "fvs"
        (self.app / "web" / "replays").mkdir(parents=True)
        (self.app / ".env").write_text("TBA_API_KEY=abc\nJEV_TYPESAFE_API_TOKEN=secret\n")
        con = sqlite3.connect(self.app / "frc_scorer.db")
        con.execute("CREATE TABLE replays (id TEXT PRIMARY KEY, created_at TEXT, label TEXT, event_key TEXT, match_key TEXT, comp_level TEXT, "
                    "blue_score INTEGER, red_score INTEGER, blue_teams TEXT, red_teams TEXT, video_path TEXT, meta_path TEXT, "
                    "source_video_path TEXT, thumb_path TEXT, fps REAL, frame_count INTEGER, duration_sec REAL, status TEXT, "
                    "processing_sec REAL, timings TEXT)")
        con.commit()
        con.close()
        python = self.home / "venv" / "bin" / "python"
        python.parent.mkdir(parents=True)
        python.write_text(FAKE.format(python=sys.executable, home=str(self.home)))
        python.chmod(python.stat().st_mode | stat.S_IXUSR)
        (self.home / "repo").mkdir()
        fe.write_json(self.home / "resonance-installed.json", {"commit": fe.COMMIT})
        self.video = self.tmp / "video.mp4"
        self.video.write_bytes(b"v")
        self.plan()
        self.store = fe.Store(self.tmp / "state" / "fvs")
        fe.write_json(self.store.choice, {"engine": "fvs"})
        rows = [{"key": f"2026code_qm{n}", "alliances": {s: {"team_keys": [f"frc{t}" for t in TEAMS[s]]} for s in TEAMS}} for n in range(1, 20)]
        env = {fe.STATE_ENV: str(self.store.root), fe.HOME_ENV: str(self.home), fe.POD_JOB_ENV: "/parallax/pod_job.py", "RESONANCE_AGENT_KEY": "rsa_x"}
        for p in (mock.patch.dict(os.environ, env), mock.patch.object(fe.analyse, "__defaults__", (lambda e, k: ({"key": e}, rows),))):
            p.start()
            self.addCleanup(p.stop)
        self.handed = []

    def plan(self, **kw):
        meta, frames = export()
        fe.write_json(self.home / "plan.json", {"status": OK, "meta": meta, "frames": frames, **kw})

    def argv(self, match, out, attempt=1):
        return ["--video", str(self.video), "--match-key", match, "--event", "2026code", "--label", f"{match}.a{attempt}", "--config-json", "{}",
                "--host", "127.0.0.1:8004", "--no-profile", "--final-timeout", "900", "--app-dir", str(self.app), "--out", str(out)]

    def run_match(self, match=MATCH, attempt=1, label=None):
        out = self.tmp / "jobs" / f"{match}.json"
        argv = self.argv(match, out, attempt)
        if label:
            argv[argv.index("--label") + 1] = label
        self.handed.clear()
        with contextlib.redirect_stdout(io.StringIO()):
            fe.drive(argv, execv=lambda exe, args: self.handed.append(args))
        if self.handed:
            self.assertEqual(self.handed[0][1:], ["/parallax/pod_job.py", *argv])
        return json.loads(out.read_text())

    def calls(self):
        path = self.home / "calls.jsonl"
        return [json.loads(x) for x in path.read_text().splitlines()] if path.exists() else []

    def reason(self, match=MATCH):
        return next(r["reason"] for r in json.loads(self.store.recent.read_text()) if r["match"] == match)

    def replays(self):
        con = sqlite3.connect(self.app / "frc_scorer.db")
        con.row_factory = sqlite3.Row
        try:
            return [dict(r) for r in con.execute("SELECT * FROM replays")]
        finally:
            con.close()

    def approve(self, yes=True, match="2026code_qm1"):
        self.run_match(match)
        fit = self.store.event("2026code")["pending"]["fit"]
        fe.write_json(self.store.answers, {fit: {"approve": yes}})

    def test_a_second_look_comes_from_the_other_program(self):
        self.approve()
        again = f"{MATCH}@r1800000000123.a1"
        self.run_match()
        self.assertEqual(self.handed, [])
        self.run_match(label=again)
        self.assertTrue(self.handed)
        self.assertIn("another look", self.reason())
        self.run_match(label=again)  # asked once more: Parallax did it last
        self.assertEqual(self.handed, [])

    def test_off_hands_every_match_over_untouched(self):
        fe.write_json(self.store.choice, {"engine": "parallax"})
        self.run_match()
        self.assertTrue(self.handed)
        self.assertEqual(self.calls(), [])
        self.assertFalse(self.store.recent.exists())

    def test_the_first_match_asks_about_the_camera_and_goes_to_parallax(self):
        self.run_match("2026code_qm1")
        self.assertTrue(self.handed)
        pending = self.store.event("2026code")["pending"]
        self.assertEqual(pending["match"], "2026code_qm1")
        self.assertEqual((self.store.root / "pictures" / f"{pending['fit']}.jpg").read_bytes(), b"jpeg of overlay")
        # Kept out of frc-vision-scout's folder, which would reuse it unapproved.
        self.assertFalse((self.home / "events/2026code/out/2026code_qm1").exists())
        # The next one waits for the answer without spending GPU time.
        before = len(self.calls())
        self.run_match("2026code_qm2")
        self.assertTrue(self.handed)
        self.assertEqual(len(self.calls()), before)
        self.assertIn("check the camera", self.reason("2026code_qm2"))

    def test_an_approved_camera_gives_a_parallax_replay(self):
        self.approve()
        state = self.run_match()
        self.assertEqual(self.handed, [])
        self.assertEqual((state["status"], state["label"]), ("done", f"{MATCH}.a1"))
        row, = self.replays()
        self.assertEqual((row["id"], row["match_key"], row["status"], row["red_score"]), (state["job_id"], MATCH, "complete", 251))
        self.assertEqual(json.loads(row["blue_teams"]), TEAMS["blue"])
        meta = json.loads(Path(row["meta_path"]).read_text())
        self.assertEqual(len(meta["frames"]), 1670)
        self.assertEqual(Path(row["video_path"]).read_bytes(), b"v")
        self.assertEqual(row["source_video_path"], str(self.video))
        run = self.calls()[-1]
        self.assertIn("--no-auto-calibration", run["args"])
        self.assertEqual(json.loads(self.store.recent.read_text())[-1]["engine"], "fvs")
        # Only the approved position is left; the match's own files are gone.
        self.assertEqual([p.name for p in (self.home / "events/2026code/out").iterdir()], ["2026code_qm1"])

    def test_deleting_the_replay_in_parallax_keeps_the_match_videos(self):
        self.approve()
        for n, link in enumerate((os.link, mock.Mock(side_effect=OSError("another disk")))):
            with mock.patch.object(fe.os, "link", link):
                self.run_match(f"2026code_qm{n + 2}")
        rows = self.replays()
        self.assertEqual(len(rows), 2)
        for row in rows:
            folder = Path(row["video_path"]).parent  # what Parallax's delete removes
            self.assertEqual(folder, self.app / "web" / "replays" / row["id"])
            self.assertEqual(Path(row["video_path"]).read_bytes(), b"v")
            shutil.rmtree(folder)
        self.assertEqual(self.video.read_bytes(), b"v")
        self.assertEqual(list((self.app / "web" / "replays").iterdir()), [])

    def test_it_never_sees_the_teams_keys(self):
        self.approve()
        self.run_match()
        for call in self.calls():
            self.assertNotIn("rsa_x", json.dumps(call["env"]))
            self.assertNotIn("secret", json.dumps(call["env"]))

    def test_a_rejected_camera_is_dropped_and_the_next_match_tries_again(self):
        self.approve(False)
        self.run_match("2026code_qm2")
        self.assertTrue(self.handed)
        self.assertEqual(self.store.event("2026code")["pending"]["match"], "2026code_qm2")
        self.assertEqual(self.store.event("2026code")["tries"], 1)

    def test_an_approval_that_does_not_stick_is_not_used(self):
        self.approve()
        self.plan(approve=False)
        self.run_match()
        self.assertTrue(self.handed)
        self.assertFalse((self.home / "events/2026code/out/2026code_qm1").exists())
        self.plan()
        self.run_match("2026code_qm6")
        self.assertEqual(self.handed, [])

    def test_a_layout_it_does_not_know_stops_being_tried(self):
        self.plan(fit=False)
        for n in range(1, fe.MAX_CAMERA_TRIES + 3):
            self.run_match(f"2026code_qm{n}")
            self.assertTrue(self.handed)
        self.assertEqual(len(self.calls()), fe.MAX_CAMERA_TRIES)
        self.assertIn("layout", self.reason("2026code_qm1"))

    def test_whatever_it_is_unsure_of_goes_to_parallax(self):
        self.approve()
        self.plan(status={**OK, "verdict": "needs_identity_check"})
        self.run_match()
        self.assertTrue(self.handed)
        self.assertEqual(self.replays(), [])
        self.assertIn("which robot is which", self.reason())

    def test_a_crash_or_a_hang_goes_to_parallax(self):
        self.approve()
        self.plan(status=None)
        self.run_match()
        self.assertTrue(self.handed)
        self.plan(sleep=30)
        started = time.time()
        with mock.patch.object(fe.Scout.batch, "__kwdefaults__", {"timeout": 0.5}):
            self.run_match()
        self.assertTrue(self.handed)
        self.assertLess(time.time() - started, 10)
        self.assertIn("more than", self.reason())

    def test_a_broken_install_gives_a_plain_reason_without_paths(self):
        self.approve()
        (self.home / "venv" / "bin" / "python").unlink()
        self.run_match()
        self.assertTrue(self.handed)
        self.assertEqual(self.reason(), "frc-vision-scout couldn't be run on this computer")

    @unittest.skipUnless(shutil.which("ffmpeg"), "needs ffmpeg")
    def test_the_replay_gets_a_picture(self):
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "color=red:s=1280x720:r=5:d=5", "-y", str(self.video)], check=True)
        target = self.tmp / "thumb.jpg"
        fe.thumbnail(str(self.video), 2.0, target)
        self.assertEqual(target.read_bytes()[:2], b"\xff\xd8")
        fe.thumbnail(str(self.tmp / "missing.mp4"), 2.0, self.tmp / "none.jpg")
        self.assertFalse((self.tmp / "none.jpg").exists())

    def test_parallaxs_second_try_does_not_ask_it_again(self):
        self.approve()
        self.plan(status={**OK, "verdict": "needs_identity_check"})
        self.run_match()
        before = len(self.calls())
        self.run_match(attempt=2)
        self.assertTrue(self.handed)
        self.assertEqual(len(self.calls()), before)
        self.assertIn("which robot is which", self.reason())

    def test_the_real_process_becomes_parallaxs_driver_and_keeps_the_gpu(self):
        pod_job, out = self.tmp / "pod_job.py", self.tmp / "jobs" / "x.json"
        fe.write_json(self.store.choice, {"engine": "parallax"})
        pod_job.write_text("import fcntl, json, os, sys\n"
                           f"f = open({str(self.store.lock)!r}, 'a')\n"
                           "try:\n    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB); free = True\nexcept BlockingIOError:\n    free = False\n"
                           "print(json.dumps({'argv': sys.argv[1:], 'pid': os.getpid(), 'free': free}))\nsys.exit(3)\n")
        proc = subprocess.Popen([sys.executable, fe.__file__, *self.argv(MATCH, out)], stdout=subprocess.PIPE, text=True,
                                env={**os.environ, fe.POD_JOB_ENV: str(pod_job)})
        said = json.loads(proc.communicate(timeout=30)[0].splitlines()[-1])
        # The same process, so Parallax's checks on it still hold, and nothing else takes the GPU meanwhile.
        self.assertEqual((said["pid"], said["argv"], said["free"], proc.returncode), (proc.pid, self.argv(MATCH, out), False, 3))

    def test_a_moved_camera_asks_again(self):
        self.approve()
        self.plan(status={**OK, "verdict": "needs_calibration"})
        self.run_match()
        self.assertTrue(self.handed)
        self.assertEqual(self.store.event("2026code")["pending"]["match"], MATCH)
        self.assertIn("isn't where it was", self.reason())

    def test_other_seasons_and_an_unfinished_install_go_to_parallax(self):
        self.run_match("2025code_qm1")
        self.assertIn("2026", self.reason("2025code_qm1"))
        (self.home / "resonance-installed.json").unlink()
        self.run_match()
        self.assertIn("installed", self.reason())
        self.assertEqual(self.calls(), [])

    def test_a_failed_save_leaves_nothing_behind(self):
        self.approve()
        con = sqlite3.connect(self.app / "frc_scorer.db")
        con.execute("DROP TABLE replays")
        con.commit()
        con.close()
        self.run_match()
        self.assertTrue(self.handed)
        self.assertEqual(list((self.app / "web" / "replays").iterdir()), [])


class Dashboard(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.now, self.started = 1000.0, []
        self.code = None

        def popen(argv, **kw):
            self.started.append(argv)
            return SimpleNamespace(poll=lambda: self.code, pid=1)
        self.engine = fe.Engine(self.tmp / "state", self.tmp / "parallax", home=self.tmp / "fvs", log=lambda m: None, clock=lambda: self.now, popen=popen)

    def choose(self, choice="fvs", **kw):
        self.engine.control({"engine": {"choice": choice, "requestedBy": "Ada"}, **kw})
        self.engine.tick()

    def test_off_until_someone_turns_it_on(self):
        self.engine.control(None)
        self.engine.tick()
        self.assertEqual((self.engine.block(None)["choice"], self.engine.block(None)["state"], self.started), ("parallax", "off", []))

    def test_turning_it_on_installs_once_and_a_failure_waits_before_the_next_try(self):
        self.choose()
        self.choose()
        self.assertEqual(len(self.started), 1)
        self.assertEqual(self.started[0][-1], "--install")
        self.assertEqual(self.engine.block(None)["state"], "installing")
        fe.write_json(self.engine.store.install, {"state": "failed", "message": "No GPU."})
        self.code = 1
        self.engine.tick()
        self.engine.tick()
        self.assertEqual((len(self.started), self.engine.block(None)["state"], self.engine.block(None)["message"]), (1, "failed", "No GPU."))
        self.now += fe.INSTALL_RETRY_S + 1
        self.engine.tick()
        self.assertEqual(len(self.started), 2)
        self.choose("parallax")
        self.assertEqual(self.engine.block(None)["state"], "off")

    def test_the_picture_goes_out_once_and_away_after_the_answer(self):
        self.choose()
        fe.write_json(self.engine.store.event_path("2026code"), {"pending": {"fit": "2026code_qm1-9", "match": "2026code_qm1", "at": 5}})
        (self.engine.store.root / "pictures").mkdir()
        (self.engine.store.root / "pictures" / "2026code_qm1-9.jpg").write_bytes(b"jpg")
        db = mock.Mock()
        for _ in range(3):
            self.engine.publish(db, "shop", "2026code")
        doc = db.put.call_args[0][0]
        self.assertEqual((db.put.call_count, doc["_id"], doc["type"], doc["fit"], doc["image"]),
                         (1, "ai-camera-shop", "ai-camera", "2026code_qm1-9", "data:image/jpeg;base64,anBn"))
        self.assertEqual(self.engine.block("2026code")["camera"]["match"], "2026code_qm1")
        self.assertFalse(self.engine.block("2026code")["cameraReady"])
        self.choose(camera={"fit": "2026code_qm1-9", "approve": True, "requestedBy": "Ada"})
        self.engine.publish(db, "shop", "2026code")
        self.assertEqual(db.delete.call_args[0], ("ai-camera-shop",))
        block = self.engine.block("2026code")
        self.assertEqual((block["camera"], block["cameraReady"]), (None, True))

    def test_the_first_answer_counts(self):
        self.choose(camera={"fit": "f", "approve": False})
        self.choose(camera={"fit": "f", "approve": True})
        self.assertIs(self.engine.store.answer("f")["approve"], False)


class Install(unittest.TestCase):
    def test_models_that_do_not_match_are_named(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "a.pt").write_bytes(b"a")
            (Path(d) / "b.pt").write_bytes(b"b")
            good = "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb"
            (Path(d) / "SHA256SUMS").write_text(f"{good}  a.pt\n{good}  ./b.pt\n{good}  c.pt\n")
            self.assertEqual(fe.verify_sums(Path(d)), ["b.pt", "c.pt"])

    def test_no_gpu_says_so_and_does_not_count_as_installed(self):
        with tempfile.TemporaryDirectory() as d:
            store = fe.Store(Path(d) / "s")
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(fe.install(Path(d) / "h", store, kind=lambda: None), 1)
            self.assertEqual(json.loads(store.install.read_text())["state"], "failed")
            self.assertFalse(fe.installed(Path(d) / "h"))

    def test_amd_gets_the_package_uv_refuses_from_pip_before_pytorch(self):
        with tempfile.TemporaryDirectory() as d:
            ran = []

            def run(argv, **kw):
                ran.append(" ".join(argv))
                return mock.Mock(returncode=1 if any(x.startswith("torch==") for x in argv) else 0)

            store = fe.Store(Path(d) / "s")
            with contextlib.redirect_stdout(io.StringIO()), mock.patch.object(fe.shutil, "which", return_value=sys.executable), \
                    mock.patch.object(fe.shutil, "disk_usage", return_value=mock.Mock(free=100e9)):
                self.assertEqual(fe.install(Path(d) / "h", store, run=run, kind=lambda: "amd"), 1)
            self.assertIn(f"-m pip install --no-deps --no-cache-dir {fe.ROCM_CORE}", ran[-2])
            self.assertIn(fe.ROCM_TORCH[0], ran[-1])
            self.assertNotIn("install.log", json.loads(store.install.read_text())["message"])


if __name__ == "__main__":
    unittest.main()
