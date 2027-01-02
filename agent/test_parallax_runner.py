"""Tests for parallax_runner.py. Run: python3 -m unittest -v (from agent/)."""
import io
import json
import shutil
import signal
import subprocess
import tempfile
import threading
import unittest
import unittest.mock
from pathlib import Path
from unittest.mock import Mock, patch

import insights
import parallax_runner as pr
import resonance_agent as ra

SMI = "0, NVIDIA GeForce RTX 5090, 87, 20480, 32607, 66, 455.1, 575.00, 40, 2700\n"


class FakeDb:
    def __init__(self):
        self.docs = {}
        self.deleted = []
        self.down = False

    def get(self, doc_id):
        return self.docs.get(doc_id)

    def put(self, doc, overwrite=True):
        self.docs[doc["_id"]] = dict(doc)

    def delete(self, doc_id):
        self.deleted.append(doc_id)
        self.docs.pop(doc_id, None)

    def by_prefix(self, prefix):
        return {k: v for k, v in self.docs.items() if k.startswith(prefix)}

    def find(self, selector, fields):
        if self.down:
            raise ra.HttpError(0, "can't reach the team database")
        return [d for d in self.docs.values() if (d.get("type"), d.get("event")) == (selector["type"], selector["event"])]


class FakeProc:
    def __init__(self, argv, lines, **kw):
        self.argv, self.kw = argv, kw
        self.stdout = list(lines)
        self.stdin = io.StringIO() if kw.get("stdin") == subprocess.PIPE else None
        self.sent = ""
        if self.stdin:
            self.stdin.close = lambda: setattr(self, "sent", self.stdin.getvalue())
        self.code = None
        self.pid = 4242

    def poll(self):
        return self.code


def _gpu(gid, name, memory, price, availability="HIGH", **extra):
    return {"id": gid, "name": name, "manufacturer": "NVIDIA", "memory": memory, "secure": True, "community": True,
            "price": {"secure": price, "community": round(price * 0.7, 3)}, "availability": availability, **extra}


#: RunPod's GPU catalog (REST v2), trimmed to what the runner reads.
CATALOG = [
    _gpu("NVIDIA GeForce RTX 4090", "RTX 4090", 24, 0.69),
    _gpu("NVIDIA GeForce RTX 5090", "RTX 5090", 32, 0.89),
    _gpu("NVIDIA RTX PRO 4500 Blackwell", "RTX PRO 4500", 32, 0.64, "LOW"),
    _gpu("NVIDIA RTX A6000", "RTX A6000", 48, 0.69),
    _gpu("NVIDIA A40", "A40", 48, 0.59, "NONE"),
    _gpu("NVIDIA L40S", "L40S", 48, 1.09, "MEDIUM"),
    _gpu("NVIDIA RTX 6000 Ada Generation", "RTX 6000 Ada", 48, 0.99, "HIGH", secure=False),
    _gpu("NVIDIA A100 80GB PCIe", "A100 PCIe", 80, 2.09),
    {"id": "AMD Instinct MI300X OAM", "name": "MI300X", "manufacturer": "AMD", "memory": 192, "secure": True,
     "community": True, "price": {"secure": 2.49, "community": 1.99}, "availability": "HIGH"},
]


class Harness:
    """A Parallax checkout on disk, RunPod pods as swarm-file entries, and fake commands."""

    def __init__(self, test, **opts):
        self.tmp = tempfile.TemporaryDirectory()
        test.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.parallax = root / "frc-vision-scorer"
        (self.parallax / "deploy" / "runpod" / ".swarm").mkdir(parents=True)
        self.state_dir = root / "state"
        self.now = 1_800_000_000.0
        self.procs = []
        self.signals = []
        self.requests = []
        self.load_status = 200
        self.catalog_status = 200
        #: Pods RunPod answers 404 for (deleted, whatever the swarm file says).
        self.deleted = set()
        #: What RunPod answers a DELETE of a pod with (200 removes it).
        self.delete_status = 200
        self.app_event = None
        #: Parallax's auto-calibration records: camera -> status (a run finishes on the next poll).
        self.calib = {}
        #: What a calibration run ends as, per camera (default: ready).
        self.calib_result = {}
        self.calib_reason = None
        self.ssh_calls = []
        self.db = FakeDb()
        self.messages = []
        self.opts = dict(gpus=["NVIDIA GeForce RTX 5090", "NVIDIA RTX PRO 4500 Blackwell"], max_pods=3, max_hours=10)
        self.opts.update(opts)
        self.runner = self.make()

    def make(self):
        return pr.Runner(self.db, "Home server", self.parallax, state_dir=self.state_dir, log=self.messages.append,
                         clock=lambda: self.now, popen=self.popen, killpg=lambda pid, sig: self.signals.append(sig),
                         request=self.request, ssh_run=self.ssh, ssh_key=Path("/keys/runpod"), **self.opts)

    def popen(self, argv, **kw):
        proc = FakeProc(argv, [f"\x1b[32m{argv[3]}\x1b[0m starting\n", "\n", "working...\r\n"], **kw)
        self.procs.append(proc)
        return proc

    def request(self, method, url, body=None, headers=None, timeout=30):
        self.requests.append((method, url, body))
        if url.endswith("/api/event/load"):
            if self.load_status == 0:
                raise ra.HttpError(0, "can't reach 127.0.0.1:8004: [Errno 111] Connection refused")
            if self.load_status == 200:
                self.app_event = body["event_key"]
                return 200, {"ok": True}
            return self.load_status, {"error": "TBA_API_KEY isn't set"}
        if url.endswith("/api/status"):
            return 200, {"event_key": self.app_event}
        if "/api/calibration/auto/status?" in url:
            for cam, st in list(self.calib.items()):
                if st == "running":
                    self.calib[cam] = self.calib_result.get(cam, "ready")
            return 200, {"event": self.app_event, "running": False,
                         "cameras": {c: {"status": st, "reason": self.calib_reason if st == "failed" else None}
                                     for c, st in self.calib.items()}}
        if url.endswith("/api/calibration/auto/run"):
            self.calib[body["camera"]] = "running"
            return 200, {"status": "started"}
        if url.endswith("/api/calibration/auto/confirm"):
            if self.calib.get(body["camera"]) != "ready":
                return 400, {"error": "only a ready auto-calibration can be confirmed"}
            self.calib[body["camera"]] = "confirmed"
            return 200, {"status": "ok"}
        if "/v2/catalog/gpus?" in url:
            if (headers or {}).get("Authorization") != "Bearer rpa_test":
                return 401, {"error": "unauthorized"}
            return self.catalog_status, {"gpus": CATALOG}
        if "/v2/pods/" in url:
            pod = url.rsplit("/", 1)[-1]
            if method == "DELETE":
                if self.delete_status in (200, 204):
                    self.deleted.add(pod)
                return self.delete_status, {}
            return (404, {"detail": "pod not found"}) if pod in self.deleted else (200, {"id": pod})
        return 404, None

    def ssh(self, argv):
        self.ssh_calls.append(argv)
        return 0, SMI, ""

    @property
    def proc(self):
        return self.procs[-1]

    def step(self):
        """The Parallax subcommand of the latest process: up, live, pull, terminate."""
        return self.proc.argv[3]

    def finish(self, code=0):
        self.proc.code = code
        self.runner.tick()

    def calibrate(self, polls=6):
        """Ticks (each past the poll interval) until a local run leaves its calibration step."""
        for _ in range(polls):
            if self.runner.state.get("next") != "calibrate":
                return
            self.now += pr.CALIB_POLL_S
            self.runner.tick()

    def command(self, action, cid="c1", **fields):
        self.db.put({"_id": "runner-home-server", "type": "runner",
                     "command": {"id": cid, "action": action, "requestedBy": "Coach",
                                 "requestedAt": int(self.now * 1000), **fields}})
        self.runner.tick()

    def swarm(self, members, run=None):
        data = {"name": "rs-2026cocc", "members": members}
        if run:
            data["run"] = run
        (self.parallax / "deploy" / "runpod" / ".swarm" / "rs-2026cocc.json").write_text(json.dumps(data))

    def pod(self, pod_id, status="ready", **kw):
        return {"pod_id": pod_id, "status": status, "created_at": self.now - 3600, "cost_per_hr": 0.89,
                "gpu_name": "NVIDIA GeForce RTX 5090", "ssh_host": "1.2.3.4", "ssh_port": 22001, **kw}


class RunPodInsights(unittest.TestCase):
    def setUp(self):
        self.h = h = Harness(self)
        self.event = "2026cocc"
        self.members = [h.pod("a"), h.pod("b")]
        self.run = {"event": self.event, "policy": "live", "plan_id": "live-1", "open": True,
                    "current": {"a": None, "b": None}}
        h.db.team = None
        h.db.docs["team-settings"] = {"aiInsights": True}
        h.db.find = Mock(return_value=[{"type": "ai", "event": self.event, "team": str(t), "summary": {"cyclesAuto": 1}}
                                      for t in (1, 2)])
        self.agent = Mock(extras={})
        self.llm = Mock(return_value={"text": '{"rankings":[{"team":1},{"team":2}]}',
                                      "model": "fake", "device": "cuda", "seconds": 1})
        for p in (patch.dict("sys.modules", pod_insights=Mock(run_pod_llm=self.llm)),
                  patch.object(insights, "fetch_epa", return_value=({}, ""))):
            p.start()
            self.addCleanup(p.stop)
        self.configure()

    def configure(self):
        self.h.runner.configure_pod_insights(self.agent, enabled=True, team="1", every=2)
        self.worker = self.h.runner.pod_insights
        self.addCleanup(self.worker.shutdown)

    def start(self, **fields):
        self.h.command("start", event=self.event, **fields)
        self.h.swarm(self.members, self.run)
        self.h.finish()
        self.assertEqual(self.h.step(), "live")
        self.h.db.find.reset_mock()  # live mode's list of analysed matches; the rest is insights reading

    def tick(self):
        self.worker.tick({"event": "else", "teams": ["999"]})
        if self.worker.thread:
            self.worker.thread.join(timeout=2)
            self.assertFalse(self.worker.thread.is_alive())

    def test_only_explicit_true_persists_for_one_run(self):
        h = self.h
        self.start(runpodInsights=True)
        h.runner.shutdown(wait_s=0)
        h.runner = h.make()
        self.configure()
        h.runner.tick()
        self.tick()
        self.assertEqual(h.step(), "live")
        self.assertEqual(self.llm.call_count, 2)
        self.assertEqual(self.worker.every_s, 120)
        for call in self.llm.call_args_list:
            self.assertNotIn("\n999|", call.args[2][1]["content"])
        doc = h.db.docs["ai-insights-2026cocc"]
        self.assertEqual((doc["event"], doc["ownTeam"], doc["picks"][0]["team"]), (self.event, "1", "2"))
        self.assertIn("RunPod", self.agent.extras["insights"]()["message"])
        h.swarm([])
        h.finish()
        self.llm.reset_mock()
        h.db.find.reset_mock()
        for i, fields in enumerate(({}, {"runpodInsights": "true"}, {"runpodInsights": 1}, {"runpodInsights": False})):
            self.start(cid=f"next-{i}", **fields)
            self.tick()
            self.assertFalse(h.runner.state["runpodInsights"])
            self.assertEqual(self.agent.extras["insights"]()["state"], "off")
            h.swarm([])
            h.finish()
        h.db.find.assert_not_called()
        self.llm.assert_not_called()

    def test_skips_setup_missing_address_and_calibration_then_yields_on_assignment(self):
        h = self.h
        self.members = [h.pod("setup", "bootstrapping"), h.pod("missing", ssh_host=None), h.pod("dead"),
                        h.pod("not-in-run"), h.pod("local", backend="local"), *self.members]
        self.run.update(current={"setup": None, "missing": None, "dead": None, "local": None,
                                 "a": "qm1", "b": None}, dead=["dead"])
        self.start(runpodInsights=True)

        def assign(member, key, messages, tokens, check_idle, *, checkout):
            self.assertEqual(checkout, h.parallax)
            self.run["current"]["b"] = "qm2"  # before Parallax has a job id
            h.swarm(self.members, self.run)
            check_idle()
        self.llm.side_effect = assign
        self.tick()
        self.assertEqual(self.llm.call_args.args[:2], (self.members[-1], Path("/keys/runpod")))
        self.assertEqual(self.worker.status["state"], "waiting")
        self.assertNotIn("ai-insights-2026cocc", h.db.docs)
        h.now += 20
        self.tick()
        self.llm.assert_called_once()
        self.assertIn("idle", self.worker.status["message"])

    def test_settings_and_event_must_agree_before_either_prompt(self):
        h = self.h
        self.start(runpodInsights=True)
        for settings, state in (({"aiInsights": False}, "off"), ({"activeEvent": "else", "aiInsights": True}, "skipped")):
            h.db.docs["team-settings"] = settings
            self.tick()
            self.assertEqual(self.worker.status["state"], state)
            h.now += 60
        h.db.find.assert_not_called()
        self.llm.assert_not_called()
        h.db.docs["team-settings"] = {"aiInsights": True}

        def disable(*args, checkout):
            h.db.docs["team-settings"] = {"aiInsights": False}
            return self.llm.return_value
        self.llm.side_effect = disable
        self.tick()
        self.llm.assert_called_once()
        self.assertNotIn("ai-insights-2026cocc", h.db.docs)

    def test_recheck_run_and_pod_even_if_transport_returns_success(self):
        h = self.h
        self.start(runpodInsights=True)
        for change in (lambda: self.members[0].update(status="lost"), lambda: self.run.update(plan_id="other"),
                       lambda: self.run.update(event="else"), lambda: h.runner.state.update(startedAt=123)):
            self.members[0]["status"] = "ready"
            self.run.update(plan_id="live-1", event=self.event)
            h.swarm(self.members, self.run)

            def replace(*args, checkout):
                change()
                h.swarm(self.members, self.run)
                return self.llm.return_value
            self.llm.side_effect = replace
            self.tick()
            self.assertEqual(self.worker.status["state"], "waiting")
            self.assertNotIn("ai-insights-2026cocc", h.db.docs)
            h.now += 20
        self.assertEqual(self.llm.call_count, 4)

    def test_stop_never_waits_for_the_model(self):
        self.start(runpodInsights=True)
        started, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)

        def wait(*args, checkout):
            started.set()
            release.wait(3)
            return self.llm.return_value
        self.llm.side_effect = wait
        self.worker.tick(None)
        self.assertTrue(started.wait(2))
        self.h.command("stop", cid="stop")
        self.h.finish()
        self.assertEqual(self.h.step(), "pull")
        self.assertTrue(self.worker.cancel.is_set())
        self.assertTrue(self.worker.thread.is_alive())
        release.set()
        self.worker.thread.join(timeout=2)
        self.assertFalse(self.worker.thread.is_alive())
        self.assertNotIn("ai-insights-2026cocc", self.h.db.docs)

    def test_transport_not_installed_does_not_interrupt_scouting(self):
        self.start(runpodInsights=True)
        with patch.dict("sys.modules", pod_insights=None):
            self.tick()
        self.assertEqual(self.h.step(), "live")
        self.assertEqual(self.worker.status["state"], "error")
        self.assertIn("pod_insights.py", self.worker.status["message"])
        self.llm.assert_not_called()


class LocalGpu(unittest.TestCase):
    """--local-gpu: events run on this machine's GPU; nothing is rented."""

    def test_local_insights_while_idle_or_live_but_not_during_transitions(self):
        h = Harness(self, local=True)
        (h.parallax / "deploy" / "runpod" / "runpod_cli.py").touch()
        block = {"reachable": True, "event": "2026test", "job": None}
        for local, phase, step in [(True, 'idle', None), (True, 'running', 'live'), (True, 'running', 'calibrate'),
                                   (True, 'stopping', 'live'), (True, 'starting', 'load'), (False, 'running', 'live')]:
            patch = unittest.mock.patch
            with (patch.object(pr, "Runner") as runner_cls, patch.object(ra, "Agent") as agent_cls,
                  patch.object(pr, "fetch_downloaded_weights"), patch.object(pr.signal, "signal"), patch("builtins.print"),
                  patch.object(pr.time, "sleep", side_effect=KeyboardInterrupt)):
                runner_cls.return_value.max_hours = 10
                runner_cls.return_value.matches_waiting.return_value = False
                runner_cls.return_value.state = {"phase": phase, "current": step}
                agent = agent_cls.return_value
                agent.insights = unittest.mock.Mock(next_at=0, event=None) if local else None
                agent.extras = {'insights': lambda: {}}
                agent.heartbeat.return_value = ({"parallax": block}, "raw")
                argv = ["--parallax-dir", str(h.parallax), "--key", "rsa_test", "--insights-python", "py", "--team", "123"]
                self.assertEqual(pr.main(argv + (["--local-gpu"] if local else [])), 0)
                if local:
                    args = agent.configure_insights.call_args.args[0]
                    self.assertEqual((args.insights_python, args.team), ("py", "123"))
                    expected = {('idle', None): dict(block, idle=True), ('running', 'live'): block}
                    agent.insights.tick.assert_called_once_with(expected.get((phase, step)))
                    agent.insights.shutdown.assert_called_once()
                else:
                    agent.configure_insights.assert_not_called()
                    runner_cls.return_value.configure_pod_insights.assert_called_once_with(agent, enabled=True, every=15, team=None)
                    runner_cls.return_value.pod_insights.tick.assert_called_once_with(block)

    def test_app_restart_waits_for_a_running_results_import(self):
        h = Harness(self, local=True)
        (h.parallax / "deploy" / "runpod" / "runpod_cli.py").touch()
        release, started = threading.Event(), threading.Event()
        self.addCleanup(release.set)

        def slow_import(raw):
            started.set()
            release.wait(5)
        patch = unittest.mock.patch
        with (patch.object(pr, "Runner") as runner_cls, patch.object(ra, "Agent") as agent_cls,
              patch.object(pr, "fetch_downloaded_weights"), patch.object(pr.signal, "signal"), patch("builtins.print"),
              patch.object(pr.time, "sleep", side_effect=KeyboardInterrupt)):
            runner = runner_cls.return_value
            runner.max_hours, runner.state = 10, {"phase": "running", "current": "live"}
            runner.matches_waiting.return_value = False
            agent = agent_cls.return_value
            agent.insights, agent.extras = None, {"insights": lambda: {}}
            agent.heartbeat.return_value = ({"parallax": {"reachable": True, "job": None}}, "raw")
            agent.import_results.side_effect = slow_import
            pr.main(["--parallax-dir", str(h.parallax), "--key", "rsa_test", "--local-gpu"])
            self.assertTrue(started.wait(5))
            runner.maybe_restart_app.assert_not_called()  # the import is still talking to the app
        release.set()

    def test_insights_only_needs_no_checkout_and_never_accepts_video_work(self):
        h = Harness(self, local=True)
        patch = unittest.mock.patch
        with (patch.object(pr, 'Runner') as runner, patch.object(ra, 'Agent') as agent_cls,
              patch.object(ra, 'Parallax') as app, patch.object(pr.signal, 'signal'), patch('builtins.print'),
              patch.object(pr.time, 'sleep', side_effect=KeyboardInterrupt)):
            agent = agent_cls.return_value
            agent.extras = {'insights': lambda: {}}
            agent.insights = Mock(next_at=0, event=None, hybrid=True)
            agent.heartbeat.return_value = ({'parallax': None}, None)
            pr.main(['--key', 'rsa_test', '--parallax-dir', str(h.parallax), '--local-gpu', '--insights-only', '--insights-python', 'py'])
            agent.insights.tick.assert_called_once_with({'reachable': True, 'idle': True})
            self.assertTrue(agent.extras['runner']()['insightsOnly'])
            app.assert_not_called()
            runner.return_value.tick.assert_not_called()
            agent.import_results.assert_not_called()
            runner.return_value.configure_pod_insights.assert_not_called()

    def test_hybrid_rejects_local_video_start(self):
        h = Harness(self, local=True)
        h.db.docs['team-settings'] = {'gpuSource': 'cloud', 'aiInsightsSetup': 'hybrid', 'aiInsights': True}
        h.command('start', event='2026cocc', hours=4)
        self.assertEqual(h.runner.state['phase'], 'idle')
        self.assertIn('RunPod', h.runner.state['message'])

    def test_history_uses_only_distinct_fresh_heartbeats_and_preserves_missing_values(self):
        h = Harness(self, local=True)
        path = h.state_dir / 'activity.json'
        first = int(h.now * 1000)
        beat = dict(updatedAt=first, gpus=[dict(util=0), dict(util=12, memUsedMb=1234)], cpu=dict(util=0))
        status = dict(state='ok', lastResult=dict(at=first, ranked=7, picks=6, prompt='private'))
        h.runner.desktop_activity(beat, status)
        h.now += 5
        h.runner.desktop_activity(beat, status)
        h.now += 10
        h.runner.desktop_activity(dict(updatedAt=first + 15000, memory=dict(usedMb=20)), status)
        doc = json.loads(path.read_text())
        self.assertEqual(doc['samples'], [[first, 12, 1234, 0, None], [first + 15000, None, None, None, 20]])
        self.assertEqual(doc['insights']['lastResult'], dict(at=first, ranked=7, picks=6))
        self.assertNotIn('private', path.read_text())
        h.now += 590
        h.runner.desktop_activity(None, status)
        self.assertEqual(len(json.loads(path.read_text())['samples']), 1)
        h.now += 15
        h.runner.desktop_activity(None, status)
        self.assertEqual(json.loads(path.read_text())['samples'], [])

    def test_desktop_activity_has_job_progress_not_logs_or_secrets(self):
        h = Harness(self, local=True)
        h.command("start", event="2026cocc", hours=4)
        h.calibrate()
        beat = {"updatedAt": int(h.now * 1000), "name": "Team PC", "log": ["private"], "parallax": {"reachable": True,
                "job": {"match": "qm9", "progress": 0.45, "message": "Tracking", "debug": "private"}}}
        beat.update(gpus=[dict(name='RX 7800 XT', util=71, memTotalMb=16384, log='private')],
                    cpu=dict(util=25), memory=dict(usedMb=500), disk=dict(path='private', usedGb=33))
        status = {"state": "running", "message": "Choosing partners", "model": "Qwen", "covering": True}
        h.runner.desktop_activity(beat, status)
        path = h.state_dir / "activity.json"
        doc = json.loads(path.read_text())
        self.assertEqual(doc["step"], "live")
        self.assertEqual(doc["job"]["progress"], 0.45)
        self.assertEqual((doc["name"], doc["insights"]["message"], doc["insights"]["covering"]), ("Team PC", "Choosing partners", True))
        self.assertEqual(doc['metrics']['gpus'][0]['util'], 71)
        self.assertEqual(doc['metrics']['cpu']['util'], 25)
        self.assertEqual(doc['metrics']['disk']['usedGb'], 33)
        self.assertEqual(doc['sampledAt'], beat['updatedAt'])
        self.assertNotIn("private", path.read_text())
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        h.now += 90
        h.runner.desktop_activity(beat, {"state": "error", "message": "private"})
        self.assertIsNone(json.loads(path.read_text())["job"])
        self.assertEqual(json.loads(path.read_text())['metrics']['gpus'], [])
        self.assertIsNone(json.loads(path.read_text())["parallaxError"])
        down = dict(beat, updatedAt=int(h.now * 1000),
                    parallax={"reachable": False, "error": "can't reach 127.0.0.1:8004: timed out"})
        h.runner.desktop_activity(down, status)
        doc = json.loads(path.read_text())
        self.assertEqual((doc["reachable"], doc["parallaxError"]), (False, "can't reach 127.0.0.1:8004: timed out"))
        self.assertNotIn("private", path.read_text())

    def test_start_calibrates_then_goes_live_here(self):
        h = Harness(self, local=True)
        h.swarm([h.pod("pod-a")])  # a rented run of the same event: never touched
        h.command("start", event="2026cocc", gpu="NVIDIA A40", count=3, hours=6)
        self.assertEqual(h.app_event, "2026cocc")
        self.assertEqual(h.procs, [])  # no matches until the main camera is calibrated
        self.assertEqual(h.runner.state["phase"], "running")
        self.assertIn("Calibrating 2026cocc's main camera", h.runner.state["message"])
        h.calibrate()
        self.assertEqual(h.calib, {"main": "confirmed"})
        self.assertIn("Cameras calibrated", h.runner.state["message"])
        self.assertEqual(h.step(), "live")
        self.assertEqual(h.runner.state["phase"], "running")
        argv = h.proc.argv
        self.assertEqual(argv[1], str(Path(pr.__file__).resolve()))  # no pod_videos: the videos download here
        self.assertRegex(argv[argv.index("--name") + 1], r"^rs-2026cocc-local-\d{8}$")
        self.assertEqual(argv[argv.index("--local-url") + 1], "http://127.0.0.1:8004")
        self.assertTrue(5.9 < float(argv[argv.index("--hours") + 1]) <= 6)  # less the time calibration took
        for flag in ("--local", "--no-restart-each", "--config-json"):
            self.assertIn(flag, argv)
        for flag in ("--terminate-when-done", "--auto-import"):
            self.assertNotIn(flag, argv)
        self.assertFalse(any("/v2/catalog" in r[1] for r in h.requests))  # no RunPod prices
        block = h.runner.block()
        self.assertEqual(block["mode"], "local")
        self.assertEqual(block["count"], 1)
        self.assertEqual(block["pods"], [])
        self.assertEqual(block["limits"], {"gpus": [], "maxPods": 1, "maxHours": 10, "memory": None, "cloud": None,
                                           "options": [], "parallaxPrice": None, "optionsError": None, "local": True})

    def test_waits_for_the_app_to_listen_before_loading_the_event(self):
        h = Harness(self, local=True)
        h.load_status = 0  # the app service hasn't opened its port yet
        h.command("start", event="2026cocc", hours=4)
        self.assertEqual(h.runner.state["next"], "load")
        self.assertNotEqual(h.runner.state["phase"], "error")
        self.assertIn("Waiting for Parallax on this machine to start", h.runner.state["message"])
        h.now += 60
        h.runner.tick()
        self.assertEqual(h.runner.state["next"], "load")
        h.load_status = 200
        h.now += 60
        h.runner.tick()
        self.assertEqual(h.app_event, "2026cocc")
        self.assertEqual(h.runner.state["phase"], "running")
        self.assertIn("Calibrating 2026cocc's main camera", h.runner.state["message"])

    def test_gives_up_when_the_app_never_listens(self):
        h = Harness(self, local=True)
        h.load_status = 0
        h.command("start", event="2026cocc", hours=4)
        h.now += pr.APP_WAIT_S + 1
        h.runner.tick()
        self.assertEqual(h.runner.state["phase"], "error")
        self.assertIn("Connection refused", h.runner.state["message"])
        self.assertEqual(h.procs, [])

    def test_each_event_is_calibrated_and_confirmed_afresh(self):
        h = Harness(self, local=True)
        h.command("start", event="2026cocc", hours=4)
        h.calibrate()
        self.assertEqual(h.calib, {"main": "confirmed"})
        h.command("stop", cid="c2")
        h.finish(130)
        self.assertEqual(h.runner.state["phase"], "idle")
        # The next event's cameras start uncalibrated; its main camera must be confirmed too.
        h.calib = {}
        h.now += 3600
        h.command("start", cid="c3", event="2026code", hours=4)
        h.calibrate()
        self.assertEqual(h.calib, {"main": "confirmed"})
        self.assertEqual(h.step(), "live")

    def test_stop_and_finish_without_pull_or_terminate(self):
        h = Harness(self, local=True)
        h.command("start", event="2026cocc", hours=4)
        h.calibrate()
        h.command("stop", cid="c2")
        self.assertEqual(h.signals, [signal.SIGINT])
        h.finish(130)
        self.assertEqual(len(h.procs), 1)
        self.assertEqual(h.runner.state["phase"], "idle")
        self.assertEqual(h.runner.state["message"], "Finished 2026cocc on this computer.")
        self.assertIsNone(h.runner.state["cost"])

        first = h.runner.state["swarm"]
        h.now += 3600
        h.command("start", cid="c3", event="2026cocc", hours=4)
        self.assertNotEqual(h.runner.state["swarm"], first)  # a fresh live run, with this Start's settings
        h.calibrate()  # already confirmed: straight on
        h.finish(0)  # live mode reached --hours and drained
        self.assertEqual(len(h.procs), 2)
        self.assertEqual(h.runner.state["phase"], "idle")

    def test_a_crashed_live_mode_is_an_error(self):
        h = Harness(self, local=True)
        h.command("start", event="2026cocc", hours=4)
        h.calibrate()
        h.finish(1)
        self.assertEqual(h.runner.state["phase"], "error")
        self.assertIn("exited (code 1)", h.runner.state["message"])

    def test_extra_cameras_are_confirmed_and_failures_dont_block(self):
        h = Harness(self, local=True)
        h.calib = {"main": "ready", "corner_left": "running", "corner_right": "failed"}
        h.calib_result = {"corner_left": "ready"}
        h.command("start", event="2026cocc", hours=4)
        h.calibrate(polls=10)
        self.assertEqual(h.calib["main"], "confirmed")
        self.assertEqual(h.calib["corner_left"], "confirmed")
        self.assertEqual(h.step(), "live")

    def test_no_main_camera_yet_waits_and_tries_again(self):
        h = Harness(self, local=True)
        h.calib_result = {"main": "failed"}
        h.calib_reason = "no match videos on The Blue Alliance yet"
        h.command("start", event="2026cocc", hours=8)
        h.calibrate(polls=8)
        self.assertEqual(h.procs, [])
        self.assertEqual(h.runner.state["next"], "calibrate")
        self.assertIn("no match videos on The Blue Alliance yet", h.runner.state["message"])
        self.assertIn("Trying again in 10 minutes", h.runner.state["message"])
        h.calib_result = {}  # the first videos are out
        h.now += pr.CALIB_RETRY_S
        h.runner.tick()
        h.calibrate()
        self.assertEqual(h.calib["main"], "confirmed")
        self.assertEqual(h.step(), "live")

    def test_amd_runs_dont_compile_sam3(self):
        h = Harness(self, local=True, compile_sam3=False)
        h.command("start", event="2026cocc", hours=4)
        h.calibrate()
        knobs = json.loads(h.proc.argv[h.proc.argv.index("--config-json") + 1])
        self.assertIs(knobs["sam3_compile"], False)
        nvidia = Harness(self, local=True)
        nvidia.command("start", event="2026cocc", hours=4)
        nvidia.calibrate()
        self.assertIs(json.loads(nvidia.proc.argv[nvidia.proc.argv.index("--config-json") + 1])["sam3_compile"], True)

    def test_a_restarted_local_run_keeps_its_deadline_and_job_settings(self):
        h = Harness(self, local=True)
        h.command("start", event="2026cocc", hours=4)
        h.calibrate()
        swarm = h.runner.state["swarm"]
        path = h.parallax / "deploy" / "runpod" / ".swarm" / f"{swarm}.json"
        path.write_text(json.dumps({"name": swarm, "run": {"config": {"floor_fuel_track": True}}}))
        h.runner.shutdown(wait_s=0)  # the distribution stops hard; the runner comes back later
        h.now += 3 * 3600
        h.runner = h.make()
        h.runner.tick()
        argv = h.proc.argv
        self.assertEqual(h.step(), "live")
        self.assertAlmostEqual(float(argv[argv.index("--hours") + 1]), 1, delta=0.05)  # not another 4 h
        self.assertFalse(json.loads(path.read_text())["run"]["config"]["floor_fuel_track"])  # Parallax ignores --config-json here

    def test_time_limit_holds_while_calibration_keeps_failing(self):
        h = Harness(self, local=True)
        h.calib_result = {"main": "failed"}
        h.command("start", event="2026cocc", hours=1)
        h.calibrate()
        self.assertEqual(h.runner.state["phase"], "running")
        h.now += 3600 + pr.WATCHDOG_EXTRA_S + 1
        h.runner.tick()
        self.assertNotEqual(h.runner.state["phase"], "running")  # before, it retried calibration forever

    def test_a_start_during_a_network_blip_is_retried(self):
        h = Harness(self, local=True)
        real = h.db.get
        h.db.get = Mock(side_effect=lambda doc_id: (_ for _ in ()).throw(ra.HttpError(0, "can't reach db")) if doc_id == "team-settings" else real(doc_id))
        h.command("start", event="2026cocc", hours=4)
        self.assertEqual(h.runner.state.get("phase", "idle"), "idle")
        h.db.get = real
        h.runner.tick()
        self.assertEqual(h.runner.state["phase"], "running")

    def test_state_survives_a_hard_stop_mid_save(self):
        h = Harness(self, local=True)
        h.command("start", event="2026cocc", hours=4)
        h.runner._save()
        h.runner.state_path.write_text("")  # what a hard stop can leave behind
        self.assertEqual(h.make().state["event"], "2026cocc")

    def live_run(self, statuses):
        h = Harness(self, local=True)
        h.command("start", event="2026cocc", hours=4)
        h.calibrate()
        self.assertEqual(h.step(), "live")
        path = h.parallax / "deploy" / "runpod" / ".swarm" / f"{h.runner.state['swarm']}.json"
        write = lambda st: path.write_text(json.dumps({"run": {"items": {f"qm{i}": {"status": x} for i, x in enumerate(st)}}}))  # noqa: E731
        write(statuses)
        h.runner.run_cmd = Mock(return_value=subprocess.CompletedProcess([], 0))
        return h, write

    def test_desktop_shows_finalizing_then_backlog_until_the_next_job(self):
        h, write = self.live_run([])
        h.runner._write_swarm({"run": {"items": {
            "2026cocc_qm4": {"status": "running", "driver_status": "finalizing", "message": "private"},
            "2026cocc_qm5": {"status": "pending"}, "2026cocc_qm6": {"status": "retry"}}}})
        beat = {"updatedAt": int(h.now * 1000), "parallax": {"reachable": True, "job": None}}

        def job():
            h.runner.desktop_activity(beat, None)
            return json.loads((h.state_dir / "activity.json").read_text())["job"]

        finishing = job()
        self.assertEqual(finishing["match"], "2026cocc_qm4")
        self.assertEqual(finishing["message"], "Finishing replay · 2 matches queued")
        self.assertIsNone(finishing["progress"])
        self.assertIsNone(beat["parallax"]["job"])
        self.assertIn(finishing["message"], h.runner.block()["message"])
        h.runner._note("Keep this warning", alert=True)
        self.assertEqual(h.runner.block()["message"], "Keep this warning")
        write(["done", "pending", "failed"])
        self.assertEqual(job()["message"], "1 match queued")
        beat["parallax"]["job"] = {"match": "2026cocc_qm5", "progress": 0.2}
        self.assertEqual(job()["progress"], 0.2)
        beat["parallax"] = {"reachable": False}
        self.assertIsNone(job())
        beat["parallax"] = {"reachable": True}
        write(["done", "failed"])
        self.assertIsNone(job())

    def test_frc_vision_scout_goes_in_front_of_parallaxs_driver(self):
        h, _ = self.live_run([])
        self.assertIsNone(h.runner.block()["engine"])
        h.runner.engine = pr.fvs_engine.Engine(h.state_dir, h.parallax, home=h.state_dir / "home", log=h.messages.append,
                                               popen=Mock(return_value=Mock(poll=lambda: None)))
        self.assertEqual(h.runner._env()[pr.fvs_engine.STATE_ENV], str((h.state_dir / "fvs").resolve()))
        self.assertEqual(h.runner.block()["engine"]["choice"], "parallax")
        h.db.docs[h.runner.control_id] = {"_id": h.runner.control_id, "engine": {"choice": "fvs", "requestedBy": "Ada"}}
        h.runner.tick()
        self.assertEqual((h.runner.block()["engine"]["choice"], h.runner.block()["engine"]["state"]), ("fvs", "installing"))
        self.assertEqual(h.runner.state["phase"], "running")  # a choice alone starts and stops nothing
        h.runner._write_swarm({"run": {"items": {"2026cocc_qm4": {"status": "running", "driver_status": "fvs",
                                                                  "message": "Working out the camera position"}}}})
        self.assertIn("Working out the camera position", h.runner.block()["message"])

    def test_live_mode_starts_the_engines_driver(self):
        swarm, cli = Mock(LOCAL_POD_JOB=None), Mock()
        with patch.dict("sys.modules", {"swarm": swarm, "runpod_cli": cli, "live": Mock()}), patch.object(pr.sys, "path", []):
            with patch.dict(pr.os.environ, {}, clear=True):
                pr.parallax_cli(["swarm"])
                self.assertIsNone(swarm.LOCAL_POD_JOB)
            with patch.dict(pr.os.environ, {pr.fvs_engine.STATE_ENV: "/x"}):
                pr.parallax_cli(["swarm"])
        self.assertEqual(Path(swarm.LOCAL_POD_JOB).name, "fvs_engine.py")

    def test_a_failed_camera_picture_is_not_sent_every_tick(self):
        h, _ = self.live_run([])
        h.runner.engine = Mock(publish=Mock(side_effect=ra.HttpError(403, "no")))
        h.runner._publish_camera()
        h.runner._publish_camera()
        self.assertEqual(h.runner.engine.publish.call_count, 1)

    def test_insights_wait_while_a_match_is_queued(self):
        h, write = self.live_run(["done", "pending"])
        self.assertTrue(h.runner.matches_waiting())
        write(["done", "retry"])
        self.assertTrue(h.runner.matches_waiting())
        write(["done", "failed"])
        self.assertFalse(h.runner.matches_waiting())

    def test_app_restarts_between_matches_only_when_gpu_memory_is_nearly_full(self):
        h, write = self.live_run(["done"] * 5)
        idle = {"reachable": True, "job": None}
        full, roomy = [{"memUsedMb": 15200, "memTotalMb": 16384}], [{"memUsedMb": 9800, "memTotalMb": 16384}]
        self.assertFalse(h.runner.maybe_restart_app(idle, roomy))  # the leak is fixed: no restart for nothing
        self.assertFalse(h.runner.maybe_restart_app(idle, None))  # no readings
        self.assertFalse(h.runner.maybe_restart_app(dict(idle, job={"match": "qm6"}), full))
        self.assertFalse(h.runner.maybe_restart_app(idle, full, other_gpu_work=True))  # insights' model, not Parallax's
        write(["done"] * 5 + ["running"])
        self.assertFalse(h.runner.maybe_restart_app(idle, full))  # never while a match runs
        write(["done"] * 6)
        self.assertTrue(h.runner.maybe_restart_app(idle, full))
        self.assertIn(["systemctl", "--user", "restart", "--no-block", "parallax-app.service"],
                      [c.args[0] for c in h.runner.run_cmd.call_args_list])
        self.assertIn("93% full", h.messages[-1])
        self.assertFalse(h.runner.maybe_restart_app(idle, full))  # at most every 5 minutes
        h.now += 600
        h.runner.run_cmd.return_value = subprocess.CompletedProcess([], 3)
        self.assertFalse(h.runner.maybe_restart_app(idle, full))  # an app someone runs by hand is left alone
        h.runner.app_restart_vram = 0
        h.runner.run_cmd.return_value = subprocess.CompletedProcess([], 0)
        self.assertFalse(h.runner.maybe_restart_app(idle, full))

    def test_app_restarts_between_matches_when_the_computers_memory_is_nearly_full(self):
        h, write = self.live_run(["done"] * 5)
        idle, gpus = {"reachable": True, "job": None}, [{"memUsedMb": 9800, "memTotalMb": 16384}]
        full, roomy = {"usedMb": 14500, "totalMb": 16000}, {"usedMb": 9000, "totalMb": 16000}
        restart = lambda memory, p=idle: h.runner.maybe_restart_app(p, gpus, memory=memory)
        self.assertFalse(restart(roomy))
        self.assertFalse(restart(None))
        self.assertFalse(restart(dict(full, container=True)))  # counts cached files
        self.assertFalse(restart(full, dict(idle, job={"match": "qm6"})))
        self.assertTrue(restart(full))
        self.assertIn("between matches: memory 91% full", h.messages[-1])
        h.now += 600
        self.assertFalse(restart(full))  # it didn't help, so something else has the memory
        h.now += 1800
        self.assertTrue(restart(full))
        h.now += 3600
        h.runner.app_restart_ram = 0
        self.assertFalse(restart(full))

    def test_logs_once_what_fills_the_memory(self):
        h = Harness(self, local=True)
        with unittest.mock.patch.object(pr, "biggest_processes", return_value="Parallax 11.0 GB"):
            before = len(h.messages)
            for used in (8000, 14500, 15000, 13000, 14500):  # 81% isn't a recovery
                h.runner.note_memory((used, 16000))
            self.assertEqual(len(h.messages) - before, 1)
            self.assertIn("memory 91% full (14.2 of 15.6 GB): Parallax 11.0 GB", h.messages[-1])
            h.runner.note_memory((8000, 16000))
            h.runner.note_memory((14500, 16000))
            self.assertEqual(len(h.messages) - before, 2)
            h.runner.note_memory(None)

    def test_names_the_biggest_processes_without_their_arguments(self):
        proc = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, proc)
        for pid, name, rss, swap, args in ((1, "python", 8, 2, "python -m uvicorn app:app"), (2, "ffmpeg", 3, 0, "ffmpeg --key rsa_secret"),
                                           (3, "kthread", None, None, "")):
            (proc / str(pid)).mkdir()
            sizes = "" if rss is None else f"VmRSS:\t{rss * 2**20} kB\nVmSwap:\t{swap * 2**20} kB\n"
            (proc / str(pid) / "status").write_text(f"Name:\t{name}\n{sizes}")
            (proc / str(pid) / "cmdline").write_text(args.replace(" ", "\0"))
        self.assertEqual(pr.biggest_processes(proc, top=2), "Parallax 10.0 GB, ffmpeg 3.0 GB")

    def test_stop_while_calibrating(self):
        h = Harness(self, local=True)
        h.calib_result = {"main": "failed"}
        h.command("start", event="2026cocc", hours=4)
        h.calibrate()
        h.command("stop", cid="c2")
        self.assertEqual(h.procs, [])
        self.assertEqual(h.runner.state["phase"], "idle")

    def test_still_refuses_too_many_hours(self):
        h = Harness(self, local=True)
        h.command("start", event="2026cocc", hours=11)
        self.assertEqual(h.procs, [])
        self.assertIn("at most 10 hours", h.runner.state["message"])


class StartAndStop(unittest.TestCase):
    def test_start_loads_the_event_rents_gpus_then_goes_live(self):
        h = Harness(self)
        h.command("start", event="2026COCC", gpu="NVIDIA RTX PRO 4500 Blackwell", count=2, hours=8)
        self.assertEqual(h.app_event, "2026cocc")
        self.assertEqual(h.runner.state["phase"], "starting")
        self.assertEqual(h.step(), "up")
        argv = h.proc.argv
        self.assertEqual(argv[1:3], ["deploy/runpod/runpod_cli.py", "swarm"])
        self.assertIn("--yes", argv)
        self.assertIn("--secrets-from-env", argv)
        self.assertIn("--no-judge", argv)
        self.assertEqual(argv[argv.index("--name") + 1], "rs-2026cocc")
        self.assertEqual(argv[argv.index("--count") + 1], "2")
        self.assertEqual(argv[argv.index("--gpu") + 1], "NVIDIA RTX PRO 4500 Blackwell")
        self.assertEqual(h.proc.kw["cwd"], str(h.parallax))
        self.assertEqual(h.proc.kw["env"]["RUNPOD_SSH_KEY"], "/keys/runpod")
        self.assertEqual(h.proc.kw["env"]["PYTHONUNBUFFERED"], "1")
        self.assertTrue(h.proc.kw["start_new_session"])

        h.runner.tick()  # still renting
        self.assertEqual(len(h.procs), 1)
        h.swarm([h.pod("pod-a"), h.pod("pod-b")])
        h.finish(0)
        self.assertEqual(h.step(), "live")
        self.assertEqual(h.runner.state["phase"], "running")
        argv = h.proc.argv
        for flag in ("--auto-import", "--terminate-when-done"):
            self.assertIn(flag, argv)
        self.assertEqual(argv[argv.index("--event") + 1], "2026cocc")
        self.assertEqual(argv[argv.index("--hours") + 1], "8")

        block = h.runner.block()
        self.assertEqual(block["state"], "running")
        self.assertEqual(block["step"], "live")
        self.assertEqual(block["controlId"], "runner-home-server")
        self.assertEqual([p["id"] for p in block["pods"]], ["pod-a", "pod-b"])
        self.assertEqual(block["cost"], 1.78)
        self.assertEqual(block["limits"]["maxPods"], 3)
        self.assertIn("live starting", block["log"])  # colours stripped
        self.assertNotIn("", block["log"])
        log = (h.state_dir / "logs" / "rs-2026cocc.log").read_text()
        self.assertIn("swarm up --name rs-2026cocc", log)

    def test_stop_pulls_then_terminates_and_reports_the_cost(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=4)
        h.swarm([h.pod("pod-a")])
        h.finish(0)
        h.command("stop", cid="c2")
        self.assertEqual(h.signals, [signal.SIGINT])
        self.assertEqual(h.runner.state["phase"], "stopping")
        self.assertIn("Coach", h.runner.state["message"])
        h.finish(130)
        self.assertEqual(h.step(), "pull")
        h.finish(0)
        self.assertEqual(h.step(), "terminate")
        self.assertEqual(h.proc.sent, "terminate swarm rs-2026cocc\n")
        h.swarm([h.pod("pod-a", status="terminated", terminated_at=h.now)])
        h.finish(0)
        self.assertEqual(h.runner.state["phase"], "idle")
        self.assertIn("$0.89", h.runner.state["message"])
        self.assertEqual(len(h.procs), 4)

    def test_a_refused_terminate_is_forced(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=4)
        h.swarm([h.pod("pod-a")])
        h.finish(0)
        h.command("stop", cid="c2")
        h.finish(130)
        h.finish(0)  # pull
        h.finish(1)  # terminate refused: a job was still running
        self.assertEqual(h.step(), "terminate")
        self.assertIn("--force", h.proc.argv)
        h.swarm([h.pod("pod-a", status="terminated", terminated_at=h.now)])
        h.finish(0)
        self.assertEqual(h.runner.state["phase"], "idle")

    def leftover_run(self):
        """A forced terminate that leaves Parallax's swarm file listing a pod as ready."""
        h = Harness(self)
        (h.parallax / ".env").write_text("RUNPOD_API='rpa_test'\n")
        h.command("start", event="2026cocc", count=1, hours=4)
        h.swarm([h.pod("pod-a", created_at=h.now, cost_per_hr=1.0)])
        h.finish(0)
        h.now += 3600
        h.command("stop", cid="c2")
        h.finish(130)
        h.finish(0)  # pull
        h.finish(1)  # terminate refused
        return h

    def test_a_pod_runpod_already_deleted_isnt_billing(self):
        h = self.leftover_run()
        h.deleted.add("pod-a")
        h.finish(1)  # terminate-force: RunPod says the pod doesn't exist
        self.assertEqual(h.runner.state["phase"], "idle")
        self.assertEqual(h.runner.state["cost"], 1.0)
        h.now += 4 * 86400
        b = h.runner.block()
        self.assertEqual((b["cost"], b["pods"][0]["status"]), (1.0, "terminated"))
        h.runner.report_pods()
        self.assertFalse([k for k in h.db.docs if k.startswith("gpu-home-server-")])

    def test_a_leftover_gpu_clears_once_runpod_confirms_it_is_gone(self):
        h = self.leftover_run()
        h.finish(1)  # RunPod still has it
        self.assertEqual(h.runner.state["phase"], "error")
        self.assertIn("may still be running", h.runner.state["message"])
        h.deleted.add("pod-a")
        h.now += 60
        h.runner.tick()
        self.assertEqual(h.runner.state["phase"], "error")  # not asked again yet
        h.now += pr.GONE_CHECK_S
        h.runner.tick()
        self.assertEqual(h.runner.state["phase"], "idle")
        self.assertIn("RunPod confirmed", h.runner.state["message"])
        self.assertEqual(h.runner.block()["cost"], 1.0)

    def test_leftover_gpus_are_terminated_again_until_runpod_lets_go(self):
        h = self.leftover_run()
        h.delete_status = 500  # RunPod refuses for now
        h.finish(1)  # terminate-force left it running
        self.assertEqual(h.runner.state["phase"], "error")
        h.now += pr.GONE_CHECK_S + 1
        h.runner.tick()
        deletes = [r for r in h.requests if r[0] == "DELETE" and r[1].endswith("/pod-a")]
        self.assertEqual(len(deletes), 1)
        self.assertEqual(h.runner.state["phase"], "error")
        # Next time round RunPod takes the delete, and the run is finished, not an error.
        h.delete_status = 200
        h.now += pr.GONE_CHECK_S + 1
        h.runner.tick()
        self.assertEqual(len([r for r in h.requests if r[0] == "DELETE" and r[1].endswith("/pod-a")]), 2)
        self.assertEqual(h.runner.state["phase"], "idle")

    def test_the_default_gpu_leaves_the_choice_to_parallax(self):
        h = Harness(self, gpus=[])
        self.assertEqual(h.runner.block()["limits"]["gpus"], ["default"])
        h.command("start", event="2026cocc", count=1, hours=4)
        self.assertNotIn("--gpu", h.proc.argv)
        self.assertIsNone(h.runner.state["gpu"])
        h = Harness(self, gpus=["default", "NVIDIA GeForce RTX 5090"])
        h.command("start", event="2026cocc", gpu="NVIDIA GeForce RTX 5090", count=1, hours=4)
        self.assertEqual(h.proc.argv[h.proc.argv.index("--gpu") + 1], "NVIDIA GeForce RTX 5090")

    def test_stop_while_renting_skips_the_pull(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=2, hours=4)
        h.command("stop", cid="c2")
        h.swarm([h.pod("pod-a", status="bootstrapping")])
        h.finish(130)
        self.assertEqual(h.step(), "terminate")

    def test_no_gpu_coming_up_cleans_up_and_says_why(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=4)
        h.swarm([h.pod("pod-a", status="setup_failed")])
        h.proc.stdout = []
        h.runner.tail.append("no RTX 5090 available in any data center")
        h.finish(1)
        self.assertEqual(h.step(), "terminate")
        h.swarm([h.pod("pod-a", status="terminated", terminated_at=h.now)])
        h.finish(0)
        self.assertEqual(h.runner.state["phase"], "error")
        self.assertIn("No GPU came up", h.runner.state["message"])
        self.assertIn("no RTX 5090 available", h.runner.state["message"])

    def test_a_pod_that_never_comes_online_is_explained(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=4)
        err = "SystemExit: ssh not ready in time — see README troubleshooting (`status`, RunPod console logs)"
        h.swarm([h.pod("pod-a", status="setup_failed", gpu="NVIDIA GeForce RTX 5090", error=err)])
        h.runner.tail.append("0/1 member(s) ready. Next: `swarm plan --name rs-2026cocc --event <event> --download` "
                             "then `swarm run --name rs-2026cocc`")
        h.finish(1)
        msg = h.runner.state["message"]
        self.assertIn("The RTX 5090 RunPod rented out never came online", msg)
        self.assertNotIn("swarm plan", msg)

    def test_parallax_hints_are_dropped_from_the_failure(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=4)
        h.swarm([h.pod("pod-a", status="setup_failed")])
        h.runner.tail.append("0/1 member(s) ready. Next: `swarm plan --name x` then `swarm run --name x`")
        h.finish(1)
        self.assertEqual(h.runner.state["failed"], "No GPU came up.")

    def test_the_last_runs_gpus_are_released_before_going_live(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=4)
        old = h.pod("pod-old", status="terminated", terminated_at=h.now - 86400)
        items = {"2026cocc_qm32": {"status": "running", "attempts": 1, "pod": "pod-old", "avoid": []},
                 "2026cocc_qm33": {"status": "pending", "attempts": 0, "avoid": []}}
        run = {"items": items, "current": {"pod-old": "2026cocc_qm32"}, "queues": {"pod-old": []},
               "retry": ["2026cocc_qm9"], "dead": [], "unassigned": ["2026cocc_qm33"]}
        h.swarm([old, h.pod("pod-a")], run=run)
        h.finish(0)
        self.assertEqual(h.step(), "live")
        saved = json.loads((h.parallax / "deploy" / "runpod" / ".swarm" / "rs-2026cocc.json").read_text())
        self.assertEqual(saved["run"]["dead"], ["pod-old"])
        self.assertIsNone(saved["run"]["current"]["pod-old"])
        self.assertEqual(saved["run"]["retry"], ["2026cocc_qm32", "2026cocc_qm9"])
        self.assertEqual(saved["run"]["items"]["2026cocc_qm32"]["attempts"], 0)
        self.assertEqual(saved["run"]["items"]["2026cocc_qm32"]["status"], "retry")
        self.assertEqual(saved["run"]["config"], pr.JOB_KNOBS)

    def test_live_sends_the_job_settings(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=4)
        h.swarm([h.pod("pod-a")], run={"items": {}, "config": {"sam3_track_fps": 8}})
        h.finish(0)
        argv = h.proc.argv
        self.assertEqual(json.loads(argv[argv.index("--config-json") + 1]), pr.JOB_KNOBS)
        saved = json.loads((h.parallax / "deploy" / "runpod" / ".swarm" / "rs-2026cocc.json").read_text())
        self.assertEqual(saved["run"]["config"], {"sam3_track_fps": 8, **pr.JOB_KNOBS})

    def test_nothing_rented_means_nothing_to_terminate(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=4)
        h.finish(1)  # up failed before creating a pod
        self.assertEqual(len(h.procs), 1)
        self.assertEqual(h.runner.state["phase"], "error")

    def test_live_mode_ending_on_its_own_finishes_the_run(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=4)
        h.swarm([h.pod("pod-a")])
        h.finish(0)
        h.swarm([h.pod("pod-a", status="terminated", terminated_at=h.now)])
        h.finish(0)  # live drained, pulled and terminated by itself
        self.assertEqual(len(h.procs), 2)
        self.assertEqual(h.runner.state["phase"], "idle")
        self.assertIn("Finished 2026cocc", h.runner.state["message"])

    def test_a_failed_event_load_rents_nothing(self):
        h = Harness(self)
        h.load_status = 500
        h.command("start", event="2026cocc", count=1, hours=4)
        self.assertEqual(h.procs, [])
        self.assertEqual(h.runner.state["phase"], "error")
        self.assertIn("TBA_API_KEY", h.runner.state["message"])
        self.assertIn("Nothing was rented", h.runner.state["message"])

    def test_refuses_starts_outside_its_limits(self):
        h = Harness(self)
        cases = [
            (dict(event="cocc", count=1, hours=4), "isn't an event key"),
            (dict(event="2026cocc", count=4, hours=4), "1 to 3 GPUs"),
            (dict(event="2026cocc", count=1, hours=11), "at most 10 hours"),
            (dict(event="2026cocc", count=1, hours=4, gpu="NVIDIA H100 80GB HBM3"), "only rents"),
            (dict(event="2026cocc", count="lots", hours=4), "must be numbers"),
        ]
        for i, (fields, why) in enumerate(cases):
            h.command("start", cid=f"c{i}", **fields)
            self.assertIn(why, h.runner.state["message"])
        self.assertEqual(h.procs, [])
        self.assertEqual(h.runner.state["phase"], "idle")

    def test_a_command_runs_once_and_a_stale_start_not_at_all(self):
        h = Harness(self)
        h.db.put({"_id": "runner-home-server", "command": {"id": "old", "action": "start", "event": "2026cocc",
                                                            "requestedAt": int((h.now - 3600) * 1000)}})
        h.runner.tick()
        self.assertEqual(h.procs, [])
        self.assertIn("while the runner was off", h.runner.state["message"])
        h.command("start", event="2026cocc", count=1, hours=4)
        h.runner.tick()
        h.runner.tick()
        self.assertEqual(len(h.procs), 1)
        h.command("start", cid="c9", event="2026casj", count=1, hours=4)
        self.assertIn("Already working on 2026cocc", h.runner.state["message"])

    def test_picks_the_run_up_again_after_a_restart(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=4)
        h.swarm([h.pod("pod-a")])
        h.finish(0)
        h.runner.shutdown(wait_s=0)
        self.assertEqual(h.signals[0], signal.SIGINT)
        h.runner = h.make()
        h.runner.tick()
        self.assertEqual(h.step(), "live")
        self.assertEqual(len(h.procs), 3)
        self.assertIn("after a restart", h.runner.state["message"])

    def test_the_watchdog_stops_a_run_that_overstays(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=2)
        h.swarm([h.pod("pod-a")])
        h.finish(0)
        h.now += 3 * 3600
        h.runner.tick()
        self.assertEqual(h.runner.state["phase"], "running")
        h.now += 2 * 3600
        h.runner.tick()
        self.assertEqual(h.runner.state["phase"], "stopping")
        self.assertIn("time limit", h.runner.state["message"])

    def test_the_watchdog_stops_gpus_that_never_get_ready(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=10)
        self.assertEqual(h.step(), "up")
        h.swarm([h.pod("pod-a", status="bootstrapping")])  # billing, but `swarm up` never returns
        h.now += 80 * 60
        h.runner.tick()
        self.assertEqual(h.runner.state["phase"], "starting")
        h.now += 15 * 60
        h.runner.tick()
        self.assertEqual(h.runner.state["phase"], "stopping")
        self.assertIn("ready", h.runner.state["message"])
        self.assertEqual(h.signals[-1], signal.SIGINT)
        h.finish(130)
        self.assertEqual(h.step(), "terminate")

    def test_reloads_the_event_if_the_local_app_forgot_it(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=2)
        h.swarm([h.pod("pod-a")])
        h.finish(0)
        h.app_event = None
        h.now += 120
        h.runner.tick()
        self.assertEqual(h.app_event, "2026cocc")


class AlreadyAnalysed(unittest.TestCase):
    """Matches another machine put on the team board aren't analysed again here."""

    def board(self, h, *matches, team="254"):
        h.db.put({"_id": f"ai-2026cocc-{team}", "type": "ai", "event": "2026cocc", "team": team,
                  "matches": [{"key": f"2026cocc_{m}"} for m in matches]})

    def test_own_gpu_gets_the_list_and_keeps_it_current(self):
        h = Harness(self, local=True)
        self.board(h, "qm1", "qm2")
        self.board(h, "qm2", "qm3", team="118")
        h.command("start", event="2026cocc", hours=6)
        h.calibrate()
        self.assertEqual(h.step(), "live")
        path = Path(h.proc.kw["env"][pr.ANALYSED_ENV])
        self.assertEqual(json.loads(path.read_text()), ["2026cocc_qm1", "2026cocc_qm2", "2026cocc_qm3"])
        self.board(h, "qm1", "qm2", "qm9")
        h.runner.tick()
        self.assertNotIn("2026cocc_qm9", json.loads(path.read_text()))
        h.now += pr.ANALYSED_EVERY_S
        h.runner.tick()
        self.assertIn("2026cocc_qm9", json.loads(path.read_text()))
        h.db.down = True  # the last list stays, and so does the run
        h.now += pr.ANALYSED_EVERY_S
        h.runner.tick()
        self.assertIn("2026cocc_qm9", json.loads(path.read_text()))
        self.assertEqual(h.runner.state["phase"], "running")

    def test_waits_for_the_board_instead_of_analysing_everything(self):
        h = Harness(self, local=True)
        h.db.down = True
        h.command("start", event="2026cocc", hours=6)
        h.calibrate()
        self.assertEqual(h.procs, [])
        self.assertEqual(h.runner.state["message"], pr.BOARD_WAIT)
        h.db.down = False
        h.now += 10
        h.runner.tick()
        self.assertEqual(h.step(), "live")
        self.assertNotEqual(h.runner.state["message"], pr.BOARD_WAIT)

    def test_a_long_outage_doesnt_hold_up_the_run(self):
        h = Harness(self, local=True)
        h.db.down = True
        h.command("start", event="2026cocc", hours=6)
        h.calibrate()
        self.assertEqual(h.procs, [])
        h.now += pr.BOARD_WAIT_S
        h.runner.tick()
        self.assertEqual(h.step(), "live")

    def test_a_stop_during_the_wait_doesnt_shorten_the_next_one(self):
        h = Harness(self, local=True)
        h.db.down = True
        h.command("start", event="2026cocc", hours=6)
        h.calibrate()
        h.command("stop", cid="c2")
        self.assertEqual(h.runner.state["phase"], "idle")
        h.now += pr.BOARD_WAIT_S
        h.command("start", cid="c3", event="2026cocc", hours=6)
        h.calibrate()
        self.assertEqual((h.procs, h.runner.state["message"]), ([], pr.BOARD_WAIT))

    def test_a_resumed_runpod_queue_drops_them(self):
        h = Harness(self)
        self.board(h, "qm1", "qm2", "qm3", "qm4")
        h.swarm([h.pod("pod-a")], run={
            "event": "2026cocc", "policy": "live", "queues": {"pod-a": []}, "current": {"pod-a": "2026cocc_qm3"},
            "unassigned": ["2026cocc_qm4", "2026cocc_qm5"], "retry": ["2026cocc_qm2"],
            "items": {"2026cocc_qm1": {"status": "done"}, "2026cocc_qm2": {"status": "retry"},
                      "2026cocc_qm3": {"status": "running"}, "2026cocc_qm4": {"status": "pending"},
                      "2026cocc_qm5": {"status": "pending"}}})
        h.command("start", event="2026cocc", count=1, hours=6)
        h.finish()
        self.assertEqual(h.step(), "live")
        run = h.runner.swarm()["run"]
        self.assertEqual(sorted(run["items"]), ["2026cocc_qm1", "2026cocc_qm3", "2026cocc_qm5"])
        self.assertEqual((run["unassigned"], run["retry"], run["current"]),
                         (["2026cocc_qm5"], [], {"pod-a": "2026cocc_qm3"}))

    def test_live_mode_reads_the_list_on_every_look(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "analysed.json"
            live = unittest.mock.Mock()
            live.already_processed = lambda sw, keys, main: {"a_qm1": "local DB"}
            pr.skip_analysed(live, str(path))
            keys = {"a_qm1", "a_qm2", "a_qm3"}
            self.assertEqual(live.already_processed(None, keys, None), {"a_qm1": "local DB"})
            path.write_text(json.dumps(["a_qm1", "a_qm2", "a_qm8"]))
            self.assertEqual(live.already_processed(None, keys, None), {"a_qm1": "local DB", "a_qm2": "on the team board"})

    def test_runs_parallax_with_the_skip_in_place(self):
        with tempfile.TemporaryDirectory() as tmp:
            deploy = Path(tmp) / "deploy" / "runpod"
            deploy.mkdir(parents=True)
            (deploy / "live.py").write_text("def already_processed(sw, keys, main):\n    return {}\n")
            (deploy / "runpod_cli.py").write_text(
                "def main(argv):\n    import live\n    print(argv, live.already_processed(None, {'a_qm1', 'a_qm2'}, None))\n    return 3\n")
            (Path(tmp) / "list.json").write_text('["a_qm1"]')
            res = subprocess.run([pr.sys.executable, str(Path(pr.__file__).resolve()), "swarm", "live"], cwd=tmp, text=True,
                                 capture_output=True, env={**pr.os.environ, pr.ANALYSED_ENV: str(Path(tmp) / "list.json")})
        self.assertEqual((res.returncode, res.stdout.strip()), (3, "['swarm', 'live'] {'a_qm1': 'on the team board'}"), res.stderr)


ASKED = 1_800_000_000_123


class FakeSwarm:
    """The parts of Parallax's swarm.py and live.py that add_rechecks uses."""

    def __init__(self, run, arrivals=()):
        self.run, self.saved, self.events, self.downloads = run, 0, [], []
        self.arrivals, self.broken = list(arrivals), False
        self.lock = threading.RLock()
        self.swarm = self.sw = self  # live.swarm, ctx.sw
        self.stop = threading.Event()

    def arrival_step(self, ctx, source, *, now, cache_dir, downloader=None):
        return self.add_items(self.run, [self.arrivals.pop(0)]) if self.arrivals else []

    def default_downloader(self, video, dest):
        self.downloads.append((video, dest.name))
        if self.broken:
            raise OSError("no such video")
        dest.write_bytes(b"video")
        return dest

    def add_items(self, run, items):
        for i in items:
            run["items"][i["key"]] = {"status": "pending", **{k: i[k] for k in ("match_key", "knobs", "video_key") if k in i}}
        return [i["key"] for i in items]

    def safe_key(self, key):
        return key

    def _now(self):
        return 2.0

    def save(self):
        self.saved += 1

    def event(self, text):
        self.events.append(text)


class CheckedAgain(unittest.TestCase):
    """Matches someone asked on the dashboard to have checked again."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "recheck.json"

    def live(self, items=None, pods=("local",), **kw):
        live = FakeSwarm({"event": "2026cocc", "items": items or {}, "queues": {p: [] for p in pods}, "dead": []}, **kw)
        pr.add_rechecks(live, str(self.path))
        source = unittest.mock.Mock(seen={f"2026cocc_qm{n}": {"videos": [f"video-{n}", f"repost-{n}"]} for n in (1, 2)})
        self.look = lambda now=1.0: live.arrival_step(live, source, now=now, cache_dir=Path(self.tmp.name))
        self.source = source
        return live

    def ask(self, *matches):
        self.path.write_text(json.dumps([{"match": f"2026cocc_{m}", "at": ASKED} for m in matches]))

    def test_new_matches_go_first_and_then_one_at_a_time(self):
        live = self.live({"2026cocc_qm1": {"status": "done"}}, arrivals=[{"key": "2026cocc_qm7", "match_key": "2026cocc_qm7"}])
        self.ask("qm1", "qm2")
        first, second = f"2026cocc_qm1@r{ASKED}", f"2026cocc_qm2@r{ASKED}"
        self.assertEqual(self.look(), ["2026cocc_qm7"])
        self.assertEqual(self.look(), [])  # it's still waiting for the GPU
        live.run["items"]["2026cocc_qm7"]["status"] = "running"
        self.assertEqual(self.look(), [])
        live.run["items"]["2026cocc_qm7"]["status"] = "done"
        self.assertEqual(self.look(), [first])
        self.assertEqual(live.run["items"][first], {**live.run["items"][first], "match_key": "2026cocc_qm1", "knobs": pr.RECHECK_KNOBS,
                                                    "video_key": "video-1", "replay_of": "2026cocc_qm1"})
        self.assertEqual(self.look(), [])
        live.run["items"][first]["status"] = "failed"
        self.assertEqual(self.look(), [second])
        live.run["items"][second]["status"] = "done"
        self.assertEqual(self.look(), [])  # neither goes a third time

    def test_an_idle_second_gpu_takes_one(self):
        live = self.live({"2026cocc_qm7": {"status": "running"}}, pods=("a", "b"))
        self.ask("qm1")
        self.assertEqual(len(self.look()), 1)
        live = self.live({"2026cocc_qm7": {"status": "running"}}, pods=("a", "b"))
        live.run["dead"] = ["b"]
        self.assertEqual(self.look(), [])

    def test_a_video_that_wont_download_lets_the_next_match_go(self):
        live = self.live()
        self.ask("qm1", "qm2", "qm3")  # qm3 has no video yet
        live.broken = True
        self.assertEqual(self.look(), [])
        self.assertIn("no such video", live.events[-1])
        live.broken = False
        self.assertEqual(self.look(), [f"2026cocc_qm2@r{ASKED}"])
        live.run["items"][f"2026cocc_qm2@r{ASKED}"]["status"] = "done"
        self.assertEqual(self.look(), [])
        self.source.seen["2026cocc_qm1"]["ignored"] = True  # a second video was posted for it
        self.assertEqual(self.look(1.0 + pr.RECHECK_RETRY_S), [f"2026cocc_qm1@r{ASKED}"])
        self.assertEqual(live.downloads[-1][0], "repost-1")

    def test_nothing_asked_or_an_older_parallax_changes_nothing(self):
        self.live()
        self.assertEqual(self.look(), [])
        old = unittest.mock.Mock(spec=["already_processed"])
        pr.add_rechecks(old, str(self.path))
        self.assertFalse(hasattr(old, "arrival_step"))

    def test_the_dashboards_requests(self):
        doc = {"matches": {"12": {"at": ASKED}, "sf4m1": {"at": ASKED}, "../x": {"at": ASKED}, "3": {"at": "soon"}, "4": None}}
        self.assertEqual(pr.recheck_requests(doc, "2026cocc"), {"2026cocc_qm12": ASKED, "2026cocc_sf4m1": ASKED})
        self.assertEqual([pr.recheck_label(k) for k in ("2026cocc_qm12", "2026cocc_sf4m1")], ["12", "sf4m1"])
        self.assertEqual(pr.recheck_requests(None, "2026cocc"), {})

    def runner(self, told=None, asked=("12", "3")):
        h = Harness(self, local=True)
        h.db.put({"_id": "recheck-2026cocc", "type": "recheck", "event": "2026cocc", "matches": {m: {"at": ASKED} for m in asked}})
        if told:
            h.db.put({"_id": "ai-recheck-2026cocc", "type": "ai-recheck", "event": "2026cocc", "matches": told})
        h.command("start", event="2026cocc", hours=6)
        h.calibrate()
        self.assertEqual(h.step(), "live")
        path = Path(h.proc.kw["env"][pr.RECHECK_ENV])

        def items(**states):
            file = h.parallax / "deploy" / "runpod" / ".swarm" / f"{h.runner.state['swarm']}.json"
            file.write_text(json.dumps({"members": [], "run": {"items": {
                f"2026cocc_qm{k[1:]}@r{ASKED}": {"status": v, **({"finished_at": h.now} if v == "done" else {})} for k, v in states.items()}}}))
            h.now += pr.ANALYSED_EVERY_S
            h.runner.tick()

        todo = lambda: [r["match"] for r in json.loads(path.read_text())]  # noqa: E731
        said = lambda: {k: v["state"] for k, v in h.db.get("ai-recheck-2026cocc")["matches"].items()}  # noqa: E731
        return h, items, todo, said

    def test_the_runner_lists_them_and_says_how_they_went(self):
        h, items, todo, said = self.runner()
        self.assertTrue(h.runner.block()["rechecks"])
        self.assertEqual(todo(), ["2026cocc_qm3", "2026cocc_qm12"])
        items(m3="running")
        self.assertEqual(said(), {"3": "running"})
        items(m3="done", m12="running")
        self.assertEqual((said(), todo()), ({"3": "done", "12": "running"}, ["2026cocc_qm12"]))
        # Asked for once more: it goes again, and an old result doesn't count for it.
        h.db.docs["recheck-2026cocc"]["matches"]["3"] = {"at": ASKED + 5}
        items(m3="done", m12="failed")
        self.assertEqual((said(), todo()), ({"3": "done", "12": "failed"}, ["2026cocc_qm3"]))

    def test_one_cut_short_by_a_stop_waits_for_the_next_run(self):
        h, items, _, said = self.runner()
        items(m3="done", m12="running")
        h.command("stop", cid="c2")
        h.finish()
        self.assertEqual((h.runner.state["phase"], said()), ("idle", {"3": "done"}))

    def test_another_machines_are_left_to_it_for_a_while(self):
        now = 1_800_000_000_000
        told = {"3": {"asked": ASKED, "state": "done", "by": "cloud", "at": now},
                "12": {"asked": ASKED, "state": "running", "by": "cloud", "at": now}}
        h, items, todo, said = self.runner(told)
        self.assertEqual(todo(), [])
        h.now += pr.RECHECK_CLAIM_S
        items()
        self.assertEqual((todo(), said()), (["2026cocc_qm12"], {"3": "done", "12": "running"}))

    def test_a_database_that_refuses_doesnt_stop_the_run(self):
        h, items, todo, _ = self.runner()
        h.db.put = unittest.mock.Mock(side_effect=ra.HttpError(403, "no"))
        items(m3="running")
        self.assertEqual((h.runner.state["phase"], todo()), ("running", ["2026cocc_qm3", "2026cocc_qm12"]))


class GpuChoices(unittest.TestCase):
    def harness(self, key=True, **opts):
        h = Harness(self, **{"gpus": ["default"], "gpu_memory": (32, 48), **opts})
        if key:
            (h.parallax / ".env").write_text("TBA_API_KEY=x\nRUNPOD_API='rpa_test'\n")
        return h

    def catalog_calls(self, h):
        return sum(1 for r in h.requests if "/catalog/gpus" in r[1])

    def test_offers_priced_cards_in_its_memory_range(self):
        h = self.harness()
        limits = h.runner.block()["limits"]
        self.assertEqual([o["id"] for o in limits["options"]], [
            "NVIDIA A40", "NVIDIA RTX PRO 4500 Blackwell", "NVIDIA RTX A6000", "NVIDIA GeForce RTX 5090", "NVIDIA L40S"])
        self.assertEqual(limits["options"][3], {"id": "NVIDIA GeForce RTX 5090", "name": "RTX 5090", "memory": 32,
                                                "price": 0.89, "availability": "HIGH"})
        self.assertEqual(limits["parallaxPrice"], {"min": 0.59, "max": 1.09})
        self.assertEqual((limits["gpus"], limits["memory"], limits["cloud"]), (["default"], [32, 48], "SECURE"))
        # Reused for a few minutes, then asked again.
        h.runner.block()
        self.assertEqual(self.catalog_calls(h), 1)
        h.now += pr.CATALOG_TTL_S + 1
        h.runner.block()
        self.assertEqual(self.catalog_calls(h), 2)

    def test_community_prices_and_named_cards_first(self):
        h = self.harness(gpus=["NVIDIA A100 80GB PCIe", "default"], cloud="COMMUNITY")
        options = h.runner.block()["limits"]["options"]
        self.assertEqual(options[0]["id"], "NVIDIA A100 80GB PCIe")
        self.assertIn("NVIDIA RTX 6000 Ada Generation", [o["id"] for o in options])
        self.assertEqual(next(o for o in options if o["id"] == "NVIDIA GeForce RTX 5090")["price"], 0.623)
        self.assertIn("cloud=COMMUNITY", next(r[1] for r in h.requests if "/catalog/gpus" in r[1]))

    def test_live_mode_downloads_on_the_gpus_when_pod_videos_is_there(self):
        h = Harness(self)
        live = h.runner._rp_pod_videos("swarm", "live", "--name", "rs-2026cocc")
        self.assertEqual(live[1], str(pr.POD_VIDEOS))
        self.assertEqual(live[2:4], ["swarm", "live"])
        self.assertEqual(h.runner._rp("swarm", "pull")[1], "deploy/runpod/runpod_cli.py")
        missing = Path(h.tmp.name) / "nope.py"
        with unittest.mock.patch.object(pr, "POD_VIDEOS", missing):
            self.assertEqual(h.runner._rp_pod_videos("swarm", "live")[1], str(Path(pr.__file__).resolve()))

    def test_rents_a_card_from_the_range(self):
        h = self.harness()
        h.command("start", event="2026cocc", count=1, hours=4, gpu="NVIDIA GeForce RTX 5090")
        h.runner.tick()
        self.assertEqual(h.step(), "up")
        self.assertIn("NVIDIA GeForce RTX 5090", h.proc.argv)
        self.assertEqual(h.runner.state["gpu"], "NVIDIA GeForce RTX 5090")

    def test_refuses_cards_outside_the_range_or_out_of_stock(self):
        h = self.harness()
        h.command("start", cid="a", event="2026cocc", count=1, hours=4, gpu="NVIDIA A100 80GB PCIe")
        self.assertIn("32-48 GB", h.runner.state["message"])
        h.command("start", cid="b", event="2026cocc", count=1, hours=4, gpu="NVIDIA A40")
        self.assertIn("no A40 free", h.runner.state["message"])
        self.assertTrue(h.runner.block()["alert"])  # the GPU page shows it as a warning
        self.assertEqual(h.procs, [])
        h.command("start", cid="c", event="2026cocc", count=1, hours=4, gpu="NVIDIA GeForce RTX 5090")
        self.assertFalse(h.runner.block()["alert"])

    def test_without_a_key_only_parallaxs_choice(self):
        h = self.harness(key=False)
        self.assertEqual(h.runner.block()["limits"]["options"], [])
        self.assertIn("no RUNPOD_API key", h.runner.block()["limits"]["optionsError"])
        h.command("start", event="2026cocc", count=1, hours=4, gpu="NVIDIA GeForce RTX 5090")
        self.assertIn("no RUNPOD_API key", h.runner.state["message"])
        self.assertEqual(self.catalog_calls(h), 0)

    def test_keeps_the_last_prices_when_runpod_is_down(self):
        h = self.harness()
        self.assertEqual(len(h.runner.block()["limits"]["options"]), 5)
        h.catalog_status = 503
        h.now += pr.CATALOG_TTL_S + 1
        self.assertEqual(len(h.runner.block()["limits"]["options"]), 5)
        self.assertTrue(any("prices aren't available" in m for m in h.messages))

    def test_parses_memory_ranges(self):
        self.assertEqual(pr.parse_memory("32-48"), (32, 48))
        self.assertEqual(pr.parse_memory(" 24 - 24 "), (24, 24))
        self.assertIsNone(pr.parse_memory("none"))
        for bad in ("48-32", "0-8", "lots", "32"):
            with self.assertRaises(ValueError):
                pr.parse_memory(bad)


class DownloadedWeights(unittest.TestCase):
    def test_fetches_what_ultralytics_would_download_on_first_use(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root, calls, logs = Path(tmp.name), [], []

        def run(argv, cwd, **kw):
            calls.append((argv, cwd))
            (Path(cwd) / "yolo26n.pt").write_bytes(b"w" * 8192)
            return subprocess.CompletedProcess(argv, 0, "", "")

        self.assertEqual(pr.fetch_downloaded_weights(root, run=run, log=logs.append), [])
        self.assertIn("YOLO('yolo26n.pt')", calls[0][0][-1])
        self.assertEqual(calls[0][1], str(root))
        # Already there: nothing to do.
        self.assertEqual(pr.fetch_downloaded_weights(root, run=run, log=logs.append), [])
        self.assertEqual(len(calls), 1)

    def test_says_so_when_the_download_fails(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        logs = []
        failed = lambda argv, **kw: subprocess.CompletedProcess(argv, 1, "", "ConnectionError: no network")  # noqa: E731
        self.assertEqual(pr.fetch_downloaded_weights(Path(tmp.name), run=failed, log=logs.append), ["yolo26n.pt"])
        self.assertIn("no network", logs[-1])


class Reporting(unittest.TestCase):
    RUN = {"event": "2026cocc", "current": {"pod-a": "2026cocc_qm7", "pod-b": None}, "items": {
        "2026cocc_qm5": {"match_key": "2026cocc_qm5", "pod": "pod-a", "status": "done", "launched_at": 1000,
                         "finished_at": 1400, "wall_final_s": 380},
        "2026cocc_qm6": {"match_key": "2026cocc_qm6", "pod": "pod-b", "status": "done", "launched_at": 1000,
                         "finished_at": 1420},
        "2026cocc_qm7": {"match_key": "2026cocc_qm7", "pod": "pod-a", "status": "running", "launched_at": 1500,
                         "progress": 42, "job_id": "j7"},
        "2026cocc_qm8": {"match_key": "2026cocc_qm8", "pod": "pod-a", "status": "failed"},
    }}

    def test_each_rented_gpu_is_a_machine_until_it_is_terminated(self):
        h = Harness(self)
        h.db.put({"_id": "gpu-home-server-2", "type": "gpu", "source": "resonance-agent"})  # someone else's box
        h.db.put({"_id": "gpu-home-server-old", "type": "gpu", "source": "resonance-runner", "rentedBy": "home-server"})
        h.command("start", event="2026cocc", count=2, hours=4)
        h.swarm([h.pod("pod-a"), h.pod("pod-b", ssh_host=None, status="bootstrapping")], self.RUN)
        h.runner.report_pods()
        a = h.db.docs["gpu-home-server-pod-a"]
        self.assertEqual(a["provider"], "runpod")
        self.assertEqual(a["role"], "rented")
        self.assertEqual(a["costPerHour"], 0.89)
        self.assertEqual(a["name"], "RTX 5090 · pod-a")
        self.assertEqual(a["gpus"][0]["util"], 87)
        self.assertEqual(len(a["history"]), 1)
        self.assertEqual(a["parallax"]["job"]["match"], "2026cocc_qm7")
        self.assertEqual(a["parallax"]["job"]["progress"], 0.42)
        self.assertEqual(a["parallax"]["analysed"], 1)
        self.assertEqual(a["parallax"]["failed"], 1)
        self.assertEqual(a["parallax"]["avgMatchS"], 380)
        self.assertEqual(a["parallax"]["recent"][0]["match"], "2026cocc_qm5")
        ssh = h.ssh_calls[0]
        self.assertIn("root@1.2.3.4", ssh)
        self.assertEqual(ssh[ssh.index("-p") + 1], "22001")
        self.assertEqual(ssh[ssh.index("-i") + 1], "/keys/runpod")
        self.assertIn("BatchMode=yes", ssh)
        b = h.db.docs["gpu-home-server-pod-b"]
        self.assertEqual(b["gpus"], [])
        self.assertIn("no SSH address", b["gpuError"])
        self.assertEqual(b["parallax"]["avgMatchS"], 420)
        self.assertTrue(b["parallax"]["reachable"])
        self.assertEqual(b["podStatus"], "bootstrapping")
        self.assertEqual(h.db.deleted, ["gpu-home-server-old"])

        h.swarm([h.pod("pod-a", status="terminated", terminated_at=h.now), h.pod("pod-b")], self.RUN)
        h.runner.report_pods()
        self.assertNotIn("gpu-home-server-pod-a", h.db.docs)
        self.assertIn("gpu-home-server-pod-b", h.db.docs)
        self.assertIn("gpu-home-server-2", h.db.docs)

    def test_pods_of_an_earlier_day_are_not_counted(self):
        h = Harness(self)
        old = h.pod("pod-old", status="terminated", created_at=h.now - 90000, terminated_at=h.now - 80000)
        h.command("start", event="2026cocc", count=1, hours=4)
        recent = h.pod("previous", status="terminated", terminated_at=h.now - 30)
        h.swarm([old, recent, h.pod("pod-a", created_at=h.now)])
        h.now += 1800
        self.assertEqual([p["id"] for p in h.runner.block()["pods"]], ["pod-a"])
        self.assertEqual(h.runner.block()["cost"], 0.45)

    def test_coordinator_status_carries_the_runner_block(self):
        h = Harness(self)
        agent = ra.Agent(h.db, None, ra.Machine(has_gpu=False), "Home server", None, 15, log=lambda m: None,
                         clock=lambda: h.now, role="coordinator")
        agent.extras["runner"] = h.runner.block
        doc, _ = agent.heartbeat()
        self.assertEqual(doc["_id"], "gpu-home-server")
        self.assertEqual(doc["role"], "coordinator")
        self.assertEqual(doc["gpus"], [])
        self.assertIsNone(doc["gpuError"])
        self.assertEqual(doc["runner"]["state"], "idle")
        self.assertEqual(doc["runner"]["limits"]["gpus"][0], "NVIDIA GeForce RTX 5090")

    def test_stopped_pod_does_not_bill_until_resumed(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=1, hours=4)
        pod = h.pod("pod-a", status="stopped", cost_per_hr=2)
        h.swarm([pod])
        self.assertEqual(h.runner.block()["cost"], 2)
        h.now += 7200
        self.assertEqual(h.runner.block()["runtimeMs"], 3600000)
        pod["status"] = "ready"
        h.swarm([pod])
        self.assertEqual(h.runner.block()["cost"], 2)
        h.now += 900
        self.assertEqual(h.runner.block()["cost"], 2.5)
        self.assertEqual(h.runner.pod_doc(pod, {}, h.now)["uptimeMs"], 4500000)

    def test_parallel_rentals_overlap_in_time_not_cost_and_exclude_empty_gaps(self):
        h = Harness(self)
        h.command("start", event="2026cocc", count=2, hours=4)
        start = h.now
        h.now += 7200
        h.swarm([h.pod("a", status="terminated", created_at=start, terminated_at=start + 1800, cost_per_hr=1),
                 h.pod("b", created_at=start + 3600, cost_per_hr=1),
                 h.pod("c", created_at=start + 5400, cost_per_hr=1)])
        self.assertEqual(h.runner.block()["runtimeMs"], 5400000)
        self.assertEqual(h.runner.block()["cost"], 2)
        h.runner._done()
        h.now += 7200
        self.assertEqual(h.runner.block()["cost"], 2)
        self.assertEqual(h.runner.block()["runtimeMs"], 5400000)

    def test_member_cost_stops_at_termination(self):
        m = {"cost_per_hr": 2.0, "created_at": 0, "terminated_at": 1800}
        self.assertEqual(pr.member_cost(m, 99999), 1.0)
        self.assertEqual(pr.member_cost({"cost_per_hr": 2.0, "created_at": 0}, 3600), 2.0)


if __name__ == "__main__":
    unittest.main()
