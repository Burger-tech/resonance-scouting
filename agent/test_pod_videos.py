"""pod_videos: Parallax's live mode with videos downloaded on the GPUs, through this machine."""
import json
import os
import shlex
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import pod_videos as pv  # noqa: E402


class Transport(Exception):
    pass


class RemoteError(Exception):
    pass


class FakeProc:
    def __init__(self, code=None, err=b""):
        self.code, self.stderr = code, types.SimpleNamespace(read=lambda: err)
        self.terminated = False

    def poll(self):
        return self.code

    def terminate(self):
        self.terminated = True
        self.code = -15


class FakeGpu:
    """A GPU over ssh: files, calibration records, and what ran there."""

    def __init__(self):
        self.files = set()
        self.calib = {}
        self.commands = []
        self.started = []
        self.confirmed = []
        self.state = ""
        self.fail_download = False
        self.stdins = []

    def remote(self, m, cmd, timeout=None, stdin_path=None):
        self.commands.append(cmd)
        if stdin_path:
            self.stdins.append(Path(stdin_path).read_text())
        if cmd.startswith("test -s "):
            path = shlex.split(cmd)[2]
            return "have\n" if path in self.files else "missing\n"
        if "download_match_video" in cmd:
            if self.fail_download:
                raise RemoteError(self.fail_download if isinstance(self.fail_download, str)
                                  else "exit 1: Sign in to confirm you're not a bot")
            dest = cmd.split("mv -f ")[1].split(" ")[1].rstrip(";")
            self.files.add(shlex.split(dest)[0])
            if " ln -sfn " in cmd:
                self.files.add(shlex.split(cmd.split(" ln -sfn ")[1])[1])
            return ""
        if " ln -sfn " in cmd:
            self.files.add(shlex.split(cmd.split(" ln -sfn ")[1])[1])
            return ""
        if cmd.startswith("python3 -c "):
            return json.dumps(self.calib) + "\n"
        if cmd.startswith("cat /workspace/batch/resonance-calibration.json"):
            return self.state + "\n"
        if cmd.startswith("mkdir -p /workspace/batch && printf '%s' "):
            self.state = shlex.split(cmd)[6]
            return ""
        if "/api/calibration/auto/confirm" in cmd:
            body = json.loads(shlex.split(cmd.split(" -d ")[1])[0])
            self.confirmed.append(body["camera"])
            if self.calib.get(body["camera"]) == "ready":
                self.calib[body["camera"]] = "confirmed"
                return '{"status":"ok"}'
            return '{"error":"only a ready auto-calibration can be confirmed"}'
        if "/api/calibration/auto/run" in cmd:
            body = json.loads(shlex.split(cmd.split(" -d ")[1])[0])
            self.started.append(body["camera"])
            self.calib[body["camera"]] = "running"
            return '{"status":"started"}'
        raise AssertionError(f"unexpected command {cmd}")


POD = {"pod_id": "pod1", "ssh_host": "1.2.3.4", "ssh_port": 22001}
BASE = ["ssh", "-i", "/k", "-p", "22001", "-o", "LogLevel=ERROR", "root@1.2.3.4"]


PROXY = "http://scout-user:s3cret-pass@gate.example.net:8080"


class Harness:
    def __init__(self, test, procs=None, proxy=None):
        tmp = tempfile.TemporaryDirectory()
        test.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.gpu = FakeGpu()
        self.procs = list(procs or [])
        self.spawned = []
        self.log = []
        self.now = 1000.0
        self.pods = pv.PodVideos(remote=self.gpu.remote, ssh_base=lambda m: list(BASE), stub_dir=self.dir,
                                 transport_error=Transport, remote_error=RemoteError, popen=self.popen,
                                 sleep=self.sleep, clock=lambda: self.now, proxy=proxy)

    def popen(self, argv, **kw):
        self.spawned.append(argv)
        return self.procs.pop(0) if self.procs else FakeProc()

    def sleep(self, s):
        self.now += s
        # Calibration finishes while we wait.
        for cam, st in list(self.gpu.calib.items()):
            if st == "running":
                self.gpu.calib[cam] = self.results.get(cam, "ready") if hasattr(self, "results") else "ready"


class Stubs(unittest.TestCase):
    def test_a_note_instead_of_the_video(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        stub = pv.write_stub("UMOfz9XR7xY", Path(tmp.name) / "2026code_qm5.mp4")
        self.assertEqual(stub.name, "2026code_qm5.remote")
        self.assertLess(stub.stat().st_size, 100)
        self.assertEqual(pv.read_stub(stub), "UMOfz9XR7xY")
        self.assertIsNone(pv.read_stub(Path(tmp.name) / "2026code_qm5.mp4"))
        (Path(tmp.name) / "bad.remote").write_text('{"youtube": "$(rm -rf /)"}')
        self.assertIsNone(pv.read_stub(Path(tmp.name) / "bad.remote"))

    def test_reference_matches_are_the_first_quals(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        d = Path(tmp.name)
        for mk in ("2026code_qm10", "2026code_qm2", "2026code_sf1m1", "2026code_qm1", "2026code_qm3", "2026cur_qm1"):
            pv.write_stub(f"vid{mk[-3:].replace('_', 'x')}", d / f"{mk}.mp4")
        self.assertEqual([mk for mk, _ in pv.reference_matches(d, "2026code", 3)], ["2026code_qm1", "2026code_qm2", "2026code_qm3"])

    def test_reference_matches_also_come_from_the_runs_list(self):
        # The local notes were cleaned up after an earlier run: only qm1's is back so far.
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        d = Path(tmp.name)
        pv.write_stub("vidqm1", d / "2026code_qm1.mp4")
        known = {"2026code_qm2": "vidqm2", "2026code_qm3": "vidqm3", "2026code_sf1m1": "x", "2026cur_qm1": "y",
                 "2026code_qm4": None}
        self.assertEqual(pv.reference_matches(d, "2026code", 3, known=known),
                         [("2026code_qm1", "vidqm1"), ("2026code_qm2", "vidqm2"), ("2026code_qm3", "vidqm3")])

    def test_tunnel_and_download_commands(self):
        argv = pv.tunnel_argv(BASE, 18323)
        self.assertEqual(argv[-1], "root@1.2.3.4")
        self.assertEqual(argv[-4:-1], ["ExitOnForwardFailure=yes", "-R", "127.0.0.1:18323"])
        cmd = pv.download_command("UMOfz9XR7xY", "/workspace/frc/data/videos/2026code_qm5.mp4", 18323,
                                  link="/workspace/batch/videos/2026code_qm5.mp4")
        self.assertIn("ALL_PROXY=socks5h://127.0.0.1:18323", cmd)
        self.assertIn("test -s /workspace/frc/data/videos/2026code_qm5.mp4 ||", cmd)
        self.assertIn("mv -f /workspace/frc/data/videos/2026code_qm5.mp4.part.mp4 /workspace/frc/data/videos/2026code_qm5.mp4", cmd)
        self.assertTrue(cmd.endswith("ln -sfn /workspace/frc/data/videos/2026code_qm5.mp4 /workspace/batch/videos/2026code_qm5.mp4"))


class Downloads(unittest.TestCase):
    def test_the_gpu_downloads_through_one_tunnel(self):
        h = Harness(self)
        self.assertTrue(h.pods.fetch(POD, "vid1", "2026code_qm1", "/workspace/batch/videos/2026code_qm1.mp4", h.log.append))
        self.assertIn("/workspace/frc/data/videos/2026code_qm1.mp4", h.gpu.files)
        self.assertIn("/workspace/batch/videos/2026code_qm1.mp4", h.gpu.files)
        self.assertTrue(h.pods.fetch(POD, "vid2", "2026code_qm2", "/workspace/batch/videos/2026code_qm2.mp4", h.log.append))
        self.assertEqual(len(h.spawned), 1)
        self.assertIn("-R", h.spawned[0])
        # Already there: nothing to do.
        self.assertFalse(h.pods.fetch(POD, "vid1", "2026code_qm1", "/workspace/batch/videos/2026code_qm1.mp4", h.log.append))

    def test_a_replayed_video_keeps_its_own_file(self):
        h = Harness(self)
        h.pods.fetch(POD, "vid9", "2026code_qm1@r2", "/workspace/batch/videos/2026code_qm1@r2.mp4", h.log.append)
        self.assertEqual(h.gpu.files, {"/workspace/batch/videos/2026code_qm1@r2.mp4"})

    def test_a_taken_port_tries_the_next_and_a_dead_tunnel_reopens(self):
        h = Harness(self, procs=[FakeProc(255, b"remote port forwarding failed for listen port 18323"), FakeProc()])
        h.pods.fetch(POD, "vid1", "2026code_qm1", "/workspace/batch/videos/2026code_qm1.mp4", h.log.append)
        self.assertIn("127.0.0.1:18324", h.spawned[1])
        self.assertIn("ALL_PROXY=socks5h://127.0.0.1:18324", h.gpu.commands[-1])
        h.pods.tunnels["pod1"][0].code = 255
        h.pods.fetch(POD, "vid2", "2026code_qm2", "/workspace/batch/videos/2026code_qm2.mp4", h.log.append)
        self.assertEqual(len(h.spawned), 3)
        h.pods.close()
        self.assertTrue(h.spawned and not h.pods.tunnels)

    def test_no_tunnel_at_all_is_a_transport_failure(self):
        h = Harness(self, procs=[FakeProc(255, b"Permission denied")] * pv.PROXY_PORTS)
        with self.assertRaises(Transport) as e:
            h.pods.fetch(POD, "vid1", "2026code_qm1", "/workspace/batch/videos/2026code_qm1.mp4", h.log.append)
        self.assertIn("Permission denied", str(e.exception))


class Proxy(unittest.TestCase):
    def test_the_setting(self):
        self.assertIsNone(pv.video_proxy(None))
        self.assertIsNone(pv.video_proxy("  "))
        self.assertEqual(pv.video_proxy(f" {PROXY}\n"), PROXY)
        self.assertEqual(pv.video_proxy("socks5h://u:p@1.2.3.4:1080"), "socks5h://u:p@1.2.3.4:1080")
        for bad in ("gate.example.net:8080", "ftp://u:p@h:21", "http://u:p@host", "http://u:p@:80",
                    "http://u:p@h:99999", "http://u:p q@h:80"):
            with self.assertRaises(ValueError, msg=bad):
                pv.video_proxy(bad)
        self.assertEqual(pv.proxy_label(PROXY), "gate.example.net:8080")
        self.assertEqual(pv.redact(f"Unable to connect to proxy {PROXY}: s3cret-pass", PROXY),
                         f"Unable to connect to proxy <{pv.PROXY_ENV}>: ***")
        self.assertEqual(pv.redact("x", None), "x")

    def test_the_download_reads_the_proxy_from_stdin(self):
        cmd = pv.download_command("UMOfz9XR7xY", "/workspace/frc/data/videos/2026code_qm5.mp4", None)
        self.assertIn('p="$(cat)" && test -n "$p" && ALL_PROXY="$p" HTTPS_PROXY="$p" HTTP_PROXY="$p" .venv/bin/python', cmd)
        self.assertNotIn("127.0.0.1", cmd)

    def test_the_gpu_downloads_through_the_proxy_without_a_tunnel(self):
        h = Harness(self, proxy=PROXY)
        self.assertTrue(h.pods.fetch(POD, "vid1", "2026code_qm1", "/workspace/batch/videos/2026code_qm1.mp4", h.log.append))
        self.assertIn("/workspace/batch/videos/2026code_qm1.mp4", h.gpu.files)
        self.assertEqual(h.spawned, [])
        self.assertEqual(h.gpu.stdins, [PROXY])
        self.assertFalse(any("s3cret" in c for c in h.gpu.commands))
        self.assertIn("through the proxy at gate.example.net:8080", h.log[-1])
        self.assertNotIn("s3cret", " ".join(h.log))

    def test_a_failed_download_never_shows_the_password(self):
        h = Harness(self, proxy=PROXY)
        h.gpu.fail_download = f"exit 1: ProxyError {PROXY} 407 for scout-user"
        with self.assertRaises(RemoteError) as e:
            h.pods.fetch(POD, "vid1", "2026code_qm1", "/workspace/batch/videos/2026code_qm1.mp4", h.log.append)
        self.assertNotIn("s3cret", str(e.exception))
        self.assertNotIn("scout-user", str(e.exception))
        self.assertIn("ProxyError", str(e.exception))


class Calibration(unittest.TestCase):
    def test_steps(self):
        step = pv.calibration_step
        self.assertEqual(step({}, {}), ("start", "main"))
        self.assertEqual(step({}, {"main": 2}), ("done", None))
        self.assertEqual(step({"main": "running", "corner_left": "failed"}, {}), ("wait", None))
        self.assertEqual(step({"main": "failed", "corner_left": "ready"}, {}), ("confirm", "corner_left"))
        self.assertEqual(step({"main": "failed", "corner_left": "ready"}, {"confirm:corner_left": 1}), ("redo", "main"))
        self.assertEqual(step({"main": "failed"}, {"main": 2}), ("done", None))
        # A calibration run locks Parallax's database: no match while any camera calibrates.
        self.assertEqual(step({"main": "ready", "corner_left": "running"}, {}), ("wait", None))
        self.assertEqual(step({"main": "ready", "corner_left": "failed", "corner_right": "ready"}, {}), ("confirm", "main"))
        done = {"confirm:main": 1, "confirm:corner_right": 1}
        self.assertEqual(step({"main": "ready", "corner_left": "failed", "corner_right": "ready"}, done), ("redo", "corner_left"))
        # A confirm that didn't take isn't tried again.
        self.assertEqual(step({"main": "ready"}, {"confirm:main": 1}), ("done", None))
        self.assertEqual(step({"main": "confirmed", "corner_left": "failed"}, {"corner_left": 2}), ("done", None))
        self.assertEqual(step({"corner_left": "confirmed"}, {}), ("done", None))

    def harness(self, calib, results=None):
        h = Harness(self)
        h.gpu.calib = dict(calib)
        h.results = results or {}
        for n in (1, 2, 3, 4, 5):
            pv.write_stub(f"vid{n}xxxx", h.dir / f"2026code_qm{n}.mp4")
        return h

    def test_footage_then_the_main_camera_before_the_first_match(self):
        # Parallax's own try on event load failed: YouTube blocked the GPU.
        h = self.harness({"main": "failed", "corner_left": "failed", "corner_right": "failed"})
        h.pods.calibrate(POD, "2026code", h.log.append)
        self.assertEqual(sorted(f for f in h.gpu.files if "frc/data/videos" in f),
                         [f"/workspace/frc/data/videos/2026code_qm{n}.mp4" for n in (1, 2, 3, 4)])
        # Every camera that failed gets its retry before the first match; nothing runs meanwhile.
        self.assertEqual(h.gpu.started, ["main", "corner_left", "corner_right"])
        self.assertIn(("pod1", "2026code"), h.pods.calibrated)
        self.assertIn("every camera ready", h.log[-1])
        # Ready calibrations are confirmed: nobody is at the GPU's /calibrate page to do it.
        self.assertEqual(sorted(h.gpu.confirmed), ["corner_left", "corner_right", "main"])
        self.assertEqual(set(h.gpu.calib.values()), {"confirmed"})
        n = len(h.gpu.commands)
        h.pods.calibrate(POD, "2026code", h.log.append)
        self.assertEqual(len(h.gpu.commands), n)

    def test_a_runner_restart_doesnt_redo_what_was_tried(self):
        h = self.harness({"main": "failed", "corner_left": "failed"}, results={"corner_left": "failed"})
        h.pods.calibrate(POD, "2026code", h.log.append)
        self.assertEqual(h.gpu.started, ["main", "corner_left", "corner_left"])
        # The runner restarts: a new wrapper, the same GPU.
        again = pv.PodVideos(remote=h.gpu.remote, ssh_base=lambda m: list(BASE), stub_dir=h.dir,
                             transport_error=Transport, remote_error=RemoteError)
        again.sleep = h.sleep
        again.calibrate(POD, "2026code", h.log.append)
        self.assertEqual(h.gpu.started, ["main", "corner_left", "corner_left"])
        self.assertIn(("pod1", "2026code"), again.calibrated)
        self.assertIn("corner_left didn't calibrate", h.log[-1])

    def test_gives_up_on_a_camera_after_two_tries(self):
        h = self.harness({"main": "failed"}, results={"main": "failed"})
        h.pods.calibrate(POD, "2026code", h.log.append)
        self.assertEqual(h.gpu.started, ["main", "main"])
        self.assertIn("the main camera didn't calibrate, so Parallax can't run", h.log[-1])

    def test_never_waits_forever(self):
        h = self.harness({"main": "running"})
        h.sleep = lambda s: setattr(h, "now", h.now + s)
        h.pods.sleep = h.sleep
        h.pods.calibrate(POD, "2026code", h.log.append)
        self.assertIn("running the match anyway", h.log[-1])


class Install(unittest.TestCase):
    def fake_parallax(self, tmp):
        sent = []
        swarm = types.SimpleNamespace(Transport=Transport, RemoteError=RemoteError, SSH_TIMEOUT_S=120,
                                      UPLOAD_TIMEOUT_S=3600, default_downloader=None,
                                      upload_video=lambda m, local, remote_path, out, what="video": sent.append(local) or True)
        cli = types.SimpleNamespace(ssh_base=lambda m: list(BASE), main_checkout=lambda: Path(tmp))
        return swarm, cli, sent

    def test_swaps_the_download_and_keeps_real_files_working(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        swarm, cli, sent = self.fake_parallax(tmp.name)
        gpu = FakeGpu()
        gpu.calib = {"main": "ready"}
        swarm.remote = lambda m, cmd, timeout=None: gpu.remote(m, cmd, timeout)
        pods = pv.install(swarm, cli)
        pods.popen, pods.sleep = (lambda argv, **kw: FakeProc()), (lambda s: None)
        stub = swarm.default_downloader("UMOfz9XR7xY", Path(tmp.name) / "videos" / "2026code_qm7.mp4")
        self.assertEqual(stub.suffix, ".remote")
        self.assertEqual(list((Path(tmp.name) / "videos").glob("*.mp4")), [])
        self.assertTrue(swarm.upload_video(POD, stub, "/workspace/batch/videos/2026code_qm7.mp4", lambda _: None))
        self.assertIn("/workspace/batch/videos/2026code_qm7.mp4", gpu.files)
        # A match checked again can be a GPU's first, so it calibrates too, and downloads its video anew.
        again = swarm.default_downloader("UMOfz9XR7xY", Path(tmp.name) / "videos" / "2026code_qm7@r1800000000123.mp4")
        other = dict(POD, pod_id="pod-other")
        self.assertTrue(swarm.upload_video(other, again, "/workspace/batch/videos/2026code_qm7@r1800000000123.mp4", lambda _: None))
        self.assertIn(("pod-other", "2026code"), pods.calibrated)
        # A real local file (from before) still uploads the old way.
        real = Path(tmp.name) / "2026code_qm8.mp4"
        real.write_bytes(b"x" * 10)
        swarm.upload_video(POD, real, "/workspace/batch/videos/2026code_qm8.mp4", lambda _: None)
        self.assertEqual(sent, [real])

    def test_with_a_proxy_the_download_gets_it_on_parallaxs_stdin(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        swarm, cli, _ = self.fake_parallax(tmp.name)
        gpu = FakeGpu()
        gpu.calib = {"main": "ready"}
        swarm.remote = lambda m, cmd, timeout=None, stdin_path=None: gpu.remote(m, cmd, timeout, stdin_path)
        pods = pv.install(swarm, cli, proxy=PROXY)
        pods.popen, pods.sleep = (lambda argv, **kw: self.fail("no tunnel with a proxy")), (lambda s: None)
        stub = swarm.default_downloader("UMOfz9XR7xY", Path(tmp.name) / "videos" / "2026code_qm7.mp4")
        self.assertTrue(swarm.upload_video(POD, stub, "/workspace/batch/videos/2026code_qm7.mp4", lambda _: None))
        self.assertIn("/workspace/batch/videos/2026code_qm7.mp4", gpu.files)
        self.assertTrue(gpu.stdins and all(x == PROXY for x in gpu.stdins))  # calibration fetched it first

    def test_a_bad_proxy_setting_stops_before_anything_starts(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        (Path(tmp.name) / "deploy" / "runpod").mkdir(parents=True)
        (Path(tmp.name) / "deploy" / "runpod" / "runpod_cli.py").write_text("raise SystemExit('imported')\n")
        old = Path.cwd()
        os.chdir(tmp.name)
        self.addCleanup(os.chdir, old)
        os.environ[pv.PROXY_ENV] = "gate.example.net:8080:user:pass"
        self.addCleanup(os.environ.pop, pv.PROXY_ENV, None)
        self.assertEqual(pv.main(["swarm", "live"]), 2)

    def test_a_resumed_run_whose_local_videos_are_gone_downloads_them_on_the_gpu(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        swarm, cli, _ = self.fake_parallax(tmp.name)
        seen = []
        swarm._process_item = lambda ctx, m, key: seen.append(dict(ctx.run["items"][key])) or (True, {})
        pv.install(swarm, cli)
        gone = Path(tmp.name) / "videos" / "2026code_qm19.mp4"
        kept = Path(tmp.name) / "2026code_qm20.mp4"
        kept.write_bytes(b"x")
        run = {"items": {"a": {"video": str(gone), "video_key": "UMOfz9XR7xY"},
                         "b": {"video": str(kept), "video_key": "UMOfz9XR7xY"},
                         "c": {"video": str(gone)}}}
        ctx = types.SimpleNamespace(run=run)
        for key in "abc":
            swarm._process_item(ctx, POD, key)
        self.assertEqual(pv.read_stub(seen[0]["video"]), "UMOfz9XR7xY")
        self.assertEqual(seen[1]["video"], str(kept))
        self.assertEqual(seen[2]["video"], str(gone))  # no YouTube key: left for Parallax to report

    def test_the_runs_matches_are_known_for_calibration(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        swarm, cli, _ = self.fake_parallax(tmp.name)
        swarm._process_item = lambda ctx, m, key: (True, {})
        pods = pv.install(swarm, cli)
        v = lambda n: str(Path(tmp.name) / n)  # never the working directory: a resume writes stubs beside these
        run = {"items": {"2026code_qm1": {"video": v("x"), "video_key": "k1"},
                         "2026code_qm2": {"video": v("y"), "video_key": "k2"}, "2026code_qm3": {"video": v("z")}}}
        swarm._process_item(types.SimpleNamespace(run=run), POD, "2026code_qm1")
        self.assertEqual(pods.known, {"2026code_qm1": "k1", "2026code_qm2": "k2"})


if __name__ == "__main__":
    unittest.main()
