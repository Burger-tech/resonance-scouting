"""Tests for cloud_runner.py. Run: python3 -m unittest -v (from agent/)."""
import contextlib
import io
import json
import os
import stat
import subprocess
import tempfile
import unittest
import urllib.parse
from pathlib import Path
from unittest.mock import Mock, patch

import cloud_runner as cr
import parallax_runner as pr

KEYS = {"RUNPOD_API": "rpa_TEAMKEY", "HF_TOKEN": "hf_team", "TBA_API_KEY": "tba_team"}


def make_checkout(root: Path) -> Path:
    main = root / "frc-vision-scorer"
    for rel, text in {"web/app.py": "app", "runs/train/hub/weights/best.pt": "w" * (1 << 20), ".git/HEAD": "ref",
                      "deploy/runpod/runpod_cli.py": "cli", "data/field/field.json": "{}", "data/videos/m.mp4": "video",
                      ".env": "MAIN=secret", "frc_scorer.db": "main db", "deploy/runpod/.swarm/old.json": "{}",
                      "web/replays/r1/meta.json": "{}", "web/__pycache__/app.pyc": "pyc", ".venv/bin/python": "py"}.items():
        (main / rel).parent.mkdir(parents=True, exist_ok=True)
        (main / rel).write_text(text)
    os.symlink("app.py", main / "web" / "link.py")
    return main


class Workspaces(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.main = make_checkout(self.root)
        self.ws = self.root / "teams" / "team-9068" / "frc-vision-scorer"

    def test_copies_the_code_links_the_weights_and_keeps_each_teams_data_apart(self):
        self.assertGreater(cr.sync_workspace(self.main, self.ws), 0)
        # Weights are shared; code and settings are the team's own copies.
        self.assertTrue(os.path.samefile(self.main / "runs/train/hub/weights/best.pt", self.ws / "runs/train/hub/weights/best.pt"))
        for rel in ("web/app.py", ".git/HEAD", "deploy/runpod/runpod_cli.py", "data/field/field.json"):
            self.assertEqual((self.ws / rel).read_text(), (self.main / rel).read_text(), rel)
            self.assertFalse(os.path.samefile(self.main / rel, self.ws / rel), rel)
        for rel in (".env", "frc_scorer.db", "data/videos", "deploy/runpod/.swarm", "web/replays", "web/__pycache__"):
            self.assertFalse((self.ws / rel).exists(), rel)
        self.assertEqual(os.readlink(self.ws / ".venv"), str(self.main / ".venv"))
        self.assertEqual(os.readlink(self.ws / "web" / "link.py"), "app.py")
        self.assertEqual(cr.sync_workspace(self.main, self.ws), 0)

        # The team's own files survive; an updated main checkout is picked up.
        (self.ws / "frc_scorer.db").write_text("team db")
        (self.main / "web" / "app.py").unlink()
        (self.main / "web" / "app.py").write_text("app v2")
        self.assertEqual(cr.sync_workspace(self.main, self.ws), 1)
        self.assertEqual((self.ws / "web" / "app.py").read_text(), "app v2")
        self.assertEqual((self.ws / "frc_scorer.db").read_text(), "team db")
        self.assertEqual((self.main / "frc_scorer.db").read_text(), "main db")

        # Parallax writing a file in place changes only the team's copy, and the next run starts clean.
        with open(self.ws / "data" / "field" / "field.json", "w") as f:
            f.write('{"team": 9068}')
        self.assertEqual((self.main / "data" / "field" / "field.json").read_text(), "{}")
        self.assertEqual(cr.sync_workspace(self.main, self.ws), 1)
        self.assertEqual((self.ws / "data" / "field" / "field.json").read_text(), "{}")

    def test_env_file_holds_the_pods_keys_but_never_runpods(self):
        self.ws.mkdir(parents=True)
        path = cr.write_env(self.ws, {**KEYS, "JEV_TYPESAFE_API_TOKEN": "jev", "OTHER": "x"})
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        text = path.read_text()
        self.assertIn("HF_TOKEN=hf_team\n", text)
        self.assertIn("JEV_TYPESAFE_API_TOKEN=jev\n", text)
        self.assertNotIn("RUNPOD", text)
        self.assertNotIn("OTHER", text)


class FakeApi:
    def __init__(self):
        self.runs = []
        self.insights = {}
        self.ai_keys = {}
        self.reports = []
        self.key_calls = 0
        self.heartbeats = []

    def heartbeat(self, limits, active, api_insights=False):
        self.heartbeats.append((limits, active))
        return self.runs, dict(self.insights)

    def ai_key(self, team):
        return self.ai_keys[team]

    def keys(self, team):
        self.key_calls += 1
        return dict(KEYS)

    def token_for(self, team):
        return {"accessToken": f"tok-{team}", "expiresAt": 4_000_000_000_000, "couchUrl": "https://couch.test", "db": f"team-{team}", "team": team}

    def report(self, team, status):
        self.reports.append((team, status))


class FakeProc:
    def __init__(self, argv, pid, **kw):
        self.argv, self.kw, self.pid = argv, kw, pid
        self.stdout = [] if kw.get("stdout") == subprocess.PIPE else None
        self.stdin = None
        self.code = None

    def poll(self):
        return self.code


class World:
    """The sign-in service, team databases and the teams' Parallax apps, faked."""

    def __init__(self, test, max_runs=2):
        tmp = tempfile.TemporaryDirectory()
        test.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.main = make_checkout(self.root)
        self.now = 1_800_000_000.0
        self.api = FakeApi()
        self.docs = {}
        self.procs = []
        self.events = {}
        self.signals = []
        self.service = cr.Service(self.api, {
            "parallax_dir": self.main, "workspaces": self.root / "teams", "gpus": ["default"], "max_pods": 2, "max_hours": 10,
            "max_runs": max_runs, "cloud": None, "ssh_key": Path("/keys/runpod"), "port_base": 8100,
            "state_dir": self.root / "state", "interval": 15,
        }, log=lambda m: None, clock=lambda: self.now, popen=self.popen, request=self.request, killpg=self.killpg,
            ssh_run=lambda argv: (0, "", ""))

    def popen(self, argv, **kw):
        proc = FakeProc(argv, 5000 + len(self.procs), **kw)
        self.procs.append(proc)
        return proc

    def killpg(self, pid, sig):
        self.signals.append((pid, sig))
        for p in self.procs:
            if p.pid == pid:
                p.code = -sig

    def request(self, method, url, body=None, headers=None, timeout=30):
        u = urllib.parse.urlsplit(url)
        if u.netloc == "couch.test":
            db, _, rest = u.path.lstrip("/").partition("/")
            assert headers["Authorization"] == f"Bearer tok-{db.split('-')[1]}"
            if rest == "_find":
                selector = body["selector"]
                return 200, {"docs": [d for (name, _), d in list(self.docs.items()) if name == db and d.get("event") == selector["event"]]}
            if rest == "_all_docs":
                prefix = json.loads(urllib.parse.parse_qs(u.query)["startkey"][0])
                return 200, {"rows": [{"doc": d} for k, d in sorted(self.docs.items()) if k[0] == db and k[1].startswith(prefix)]}
            doc_id = urllib.parse.unquote(rest)
            if method == "GET":
                d = self.docs.get((db, doc_id))
                return (200, d) if d else (404, {"error": "not_found"})
            if method == "PUT":
                self.docs[(db, doc_id)] = dict(body, _rev="1-x")
                return 201, {"ok": True, "rev": "1-x"}
            if method == "DELETE":
                self.docs.pop((db, doc_id), None)
                return 200, {"ok": True}
        if u.hostname == "127.0.0.1":
            app = next((p for p in self.procs if "uvicorn" in p.argv and str(u.port) in p.argv and p.code is None), None)
            if not app:
                raise cr.ra.HttpError(0, "connection refused")
            if u.path == "/api/event/load":
                self.events[u.port] = body["event_key"]
                return 200, {"ok": True}
            if u.path == "/api/status":
                return 200, {"event_key": self.events.get(u.port)}
            if u.path == "/api/job/active":
                return 200, {}
            if u.path == "/api/replays":
                return 200, []
            return 404, None
        raise AssertionError(url)

    def start(self, team, cid="c1", **fields):
        cmd = {"id": cid, "action": "start", "event": "2026cocc", "count": 1, "hours": 4, "requestedBy": "Ada",
               "requestedAt": int(self.now * 1000), **fields}
        self.set_command(team, cmd)

    def set_command(self, team, cmd):
        self.api.runs = [r for r in self.api.runs if r["team"] != team] + [{"team": team, "command": cmd}]

    def steps(self):
        return [p.argv[3] for p in self.procs if "runpod_cli.py" in " ".join(p.argv) or "pod_videos.py" in " ".join(p.argv)]

    def step_proc(self):
        return [p for p in self.procs if "runpod_cli.py" in " ".join(p.argv) or "pod_videos.py" in " ".join(p.argv)][-1]

    def ws(self, team):
        return self.root / "teams" / f"team-{team}" / "frc-vision-scorer"

    def swarm(self, team, members, run=None):
        path = self.ws(team) / "deploy" / "runpod" / ".swarm" / "rs-2026cocc.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"members": members, "run": run}))


class KeyInsights(unittest.TestCase):
    """Insights with a team's own Claude or OpenAI key: no run, GPU or Parallax."""

    def setUp(self):
        self.w = w = World(self)
        self.asked = []
        epa = patch("insights.fetch_epa", return_value=({}, ""))
        epa.start()
        self.addCleanup(epa.stop)
        couch = w.request

        def request(method, url, body=None, headers=None, timeout=30):
            if "api.anthropic.com" in url:
                self.asked.append((headers["x-api-key"], body))
                return 200, {"model": body["model"], "stop_reason": "end_turn", "content": [{"type": "text", "text": json.dumps(
                    {"rankings": [{"team": "11", "reason": "3 cycles"}], "summary": "ok"})}]}
            return couch(method, url, body, headers, timeout)

        w.service.request = request
        for team in (254, 9068):
            w.api.insights[team] = 1
            w.api.ai_keys[team] = {"provider": "anthropic", "model": "claude-opus-5-5", "key": f"key-{team}"}
            w.docs[(f"team-{team}", "ai")] = {"type": "ai", "event": "2026cocc", "team": "11", "summary": {"cyclesAuto": 3}}
        self.settings(254, True)
        self.settings(9068, False)

    def settings(self, team, on):
        self.w.docs[(f"team-{team}", "team-settings")] = {"activeEvent": "2026cocc", "aiInsights": on, "aiInsightsSetup": "api"}

    def tick(self):
        self.w.service.tick()
        for t in self.w.service.api_teams.values():
            if t.worker.thread:
                t.worker.thread.join(timeout=3)
        self.w.now += 31
        self.w.service.tick()

    def test_each_team_uses_its_own_key_only_while_enabled(self):
        w = self.w
        self.tick()
        self.assertEqual({k for k, _ in self.asked}, {"key-254"})
        self.assertEqual(w.docs[("team-254", "ai-insights-2026cocc")]["device"], "api")
        self.assertNotIn(("team-9068", "ai-insights-2026cocc"), w.docs)
        status = w.docs[("team-254", "gpu-ai-insights")]
        self.assertEqual((status["role"], status["insights"]["state"], status["insights"]["provider"]), ("insights", "ok", "anthropic"))
        self.assertNotIn("key-254", json.dumps([d for k, d in w.docs.items() if k[0] == "team-254"]))
        self.assertIsNone(w.service.api_teams[254].worker.account)
        self.assertEqual((w.procs, w.service.teams), ([], {}))
        self.settings(9068, True)
        w.now += 31
        self.tick()
        self.assertEqual({k for k, _ in self.asked}, {"key-254", "key-9068"})

    def test_removed_key_stops_and_an_outage_does_not(self):
        w = self.w
        self.tick()
        worker = w.service.api_teams[254].worker
        beat = w.api.heartbeat
        w.api.heartbeat = Mock(side_effect=cr.ra.HttpError(0, "down"))
        with self.assertRaises(cr.ra.HttpError):
            w.service.tick()
        self.assertIn(254, w.service.api_teams)
        w.api.heartbeat = beat
        w.api.insights = {}
        w.service.tick()
        self.assertEqual(w.service.api_teams, {})
        self.assertTrue(worker.cancel.is_set())


class CloudInsights(unittest.TestCase):
    def setUp(self):
        self.w = World(self)
        self.llm = Mock(return_value={"text": "{}", "model": "fake", "device": "cuda", "seconds": 1})
        for p in (patch.dict("sys.modules", pod_insights=Mock(run_pod_llm=self.llm)),
                  patch("insights.fetch_epa", return_value=({}, "")),
                  patch("insights.run_llm", side_effect=AssertionError("no local inference"))):
            p.start()
            self.addCleanup(p.stop)

    def live(self, team, partner, **fields):
        w = self.w
        w.start(team, **fields)
        w.service.tick()
        w.docs[(f"team-{team}", "team-settings")] = {"aiInsights": True, "gpuSource": "cloud", "aiInsightsSetup": "cloud"}
        pod = f"pod-{team}"
        w.swarm(team, [{"pod_id": pod, "status": "ready", "ssh_host": "1.2.3.4"}],
                {"event": "2026cocc", "current": {pod: None}})
        w.docs[(f"team-{team}", "ai")] = {"type": "ai", "event": "2026cocc", "team": str(partner), "summary": {"cyclesAuto": 3}}
        w.step_proc().code = 0
        w.service.tick()
        return w.service.teams[team]

    def test_same_event_different_databases_pods_and_picks(self):
        w = self.w
        w.service.opts["insights_every"] = 9
        self.live(254, 123, runpodInsights=True)
        self.live(9068, 456, runpodInsights=True)
        self.assertEqual(w.steps(), ["up", "live", "up", "live"])
        w.now += 20
        w.service.tick()
        for team, partner in ((254, "123"), (9068, "456")):
            worker = w.service.teams[team].runner.pod_insights
            self.assertEqual(worker.every_s, 540)
            worker.thread.join(timeout=2)
            self.assertEqual(worker.status["state"], "ok", worker.status)
            doc = w.docs[(f"team-{team}", "ai-insights-2026cocc")]
            self.assertEqual(doc["ownTeam"], str(team))
            self.assertEqual([p["team"] for p in doc["picks"]], [partner])
        self.assertEqual(self.llm.call_count, 2)
        for call in self.llm.call_args_list:
            member, key, messages, _, _ = call.args
            self.assertEqual(key, Path("/keys/runpod"))
            self.assertEqual(call.kwargs["checkout"], w.ws(int(member["pod_id"].split("-")[1])))
            own, other = ("123", "456") if member["pod_id"] == "pod-254" else ("456", "123")
            self.assertIn(f"\n{own}|", messages[1]["content"])
            self.assertNotIn(f"\n{other}|", messages[1]["content"])
            self.assertNotIn("tok-", str(messages))
        w.now += 20
        w.service.tick()
        for team in (254, 9068):
            status = w.docs[(f"team-{team}", "gpu-cloud")]["insights"]
            self.assertEqual(status["state"], "ok")
            self.assertIn("RunPod", status["message"])
        w.service.shutdown()
        self.assertTrue(all(t.runner.pod_insights.cancel.is_set() for t in w.service.teams.values()))

    def test_old_command_and_transport_error_never_interrupt_release(self):
        w = self.w
        self.llm.side_effect = TimeoutError("Pod inference timed out")
        old = self.live(254, 123)
        opted = self.live(9068, 456, runpodInsights=True)
        w.now += 20
        w.service.tick()
        worker = opted.runner.pod_insights
        worker.thread.join(timeout=2)
        self.assertEqual(worker.status["state"], "error")
        self.assertIn("timed out", worker.status["message"])
        self.assertIsNone(old.runner.pod_insights.thread)
        self.llm.assert_called_once()
        w.set_command(9068, {"id": "c2", "action": "stop"})
        w.service.tick()
        self.assertEqual(w.steps()[-1], "pull")
        self.assertTrue(old.active())
        self.assertNotIn(("team-9068", "ai-insights-2026cocc"), w.docs)

    def test_operator_can_disable_insights_or_all_results(self):
        for option in ("no_insights", "no_results"):
            self.w = World(self)
            self.w.service.opts[option] = True
            team = self.live(254, 123, runpodInsights=True)
            self.w.now += 20
            with patch.object(team.agent, "import_results") as results:
                self.w.service.tick()
                self.assertEqual(results.called, option != "no_results")
            self.assertIsNone(team.runner.pod_insights)
            self.assertEqual(self.w.docs[("team-254", "gpu-cloud")]["insights"]["state"], "off")
        self.llm.assert_not_called()


class CloudService(unittest.TestCase):
    def test_a_teams_run_from_start_to_the_gpus_given_back(self):
        w = World(self)
        w.start(9068)
        w.service.tick()
        team = w.service.teams[9068]
        ws = w.ws(9068)

        # Its own workspace, keys in its .env, its own app, the event loaded, then the GPUs rented.
        self.assertEqual((ws / "web" / "app.py").read_text(), "app")
        self.assertTrue(os.path.samefile(ws / "runs/train/hub/weights/best.pt", w.main / "runs/train/hub/weights/best.pt"))
        self.assertIn("HF_TOKEN=hf_team", (ws / ".env").read_text())
        app = w.procs[0]
        self.assertIn("uvicorn", app.argv)
        self.assertEqual(app.argv[-1], "8100")
        self.assertEqual(app.kw["cwd"], str(ws))
        self.assertEqual(w.events[8100], "2026cocc")
        self.assertEqual(w.steps(), ["up"])
        up = w.step_proc()
        self.assertEqual(up.kw["cwd"], str(ws))
        self.assertEqual(up.kw["env"]["RUNPOD_API"], "rpa_TEAMKEY")
        self.assertEqual(up.kw["env"]["RUNPOD_SSH_KEY"], "/keys/runpod")
        self.assertNotIn("RUNPOD", (ws / ".env").read_text())
        self.assertNotIn("--no-judge", up.argv)  # no Jev token: Parallax's own judge names the robots

        # Its GPU page and the sign-in service hear about it.
        status = w.docs[("team-9068", "gpu-cloud")]
        self.assertEqual(status["role"], "coordinator")
        self.assertEqual(status["name"], "Cloud GPUs")
        self.assertIsNone(status["host"])
        self.assertIsNone(status["cpu"])
        self.assertEqual(status["runner"]["id"], "cloud")
        self.assertEqual(status["runner"]["state"], "starting")
        self.assertEqual(w.api.reports[-1][1]["state"], "starting")
        self.assertEqual(w.api.heartbeats[0][0], {"gpus": ["default"], "memory": None, "cloud": "SECURE", "maxPods": 2, "maxHours": 10, "maxRuns": 2})

        # GPUs up → live; the failsafe gets the pod ids.
        w.swarm(9068, [{"pod_id": "pod-a", "status": "ready", "created_at": w.now, "cost_per_hr": 0.59, "ssh_host": "1.2.3.4"}])
        up.code = 0
        w.now += 20
        w.service.tick()
        self.assertEqual(w.steps(), ["up", "live"])
        self.assertEqual(w.api.reports[-1][1]["pods"], ["pod-a"])
        self.assertEqual(w.api.reports[-1][1]["swarm"], "rs-2026cocc")
        self.assertIn(("team-9068", "gpu-cloud-pod-a"), w.docs)

        # Stop → pull → terminate → done: keys off the disk, videos gone, the app stops a little later.
        w.set_command(9068, {"id": "c2", "action": "stop", "requestedBy": "Ada", "requestedAt": int(w.now * 1000)})
        (ws / "data" / "videos").mkdir(parents=True)
        w.service.tick()  # Ctrl-C ends live mode (the fake ends it at once), then the pull starts
        self.assertIn(2, [sig for _, sig in w.signals])
        self.assertEqual(w.steps()[-1], "pull")
        w.step_proc().code = 0
        w.service.tick()
        self.assertEqual(w.steps()[-1], "terminate")
        w.swarm(9068, [{"pod_id": "pod-a", "status": "terminated", "created_at": w.now - 3600, "terminated_at": w.now, "cost_per_hr": 0.59}])
        w.step_proc().code = 0
        w.now += 20
        w.service.tick()
        self.assertEqual(team.runner.state["phase"], "idle")
        self.assertFalse((ws / ".env").exists())
        self.assertFalse((ws / "data" / "videos").exists())
        self.assertNotIn(("team-9068", "gpu-cloud-pod-a"), w.docs)
        self.assertTrue(team.app.running())
        w.now += cr.APP_LINGER_S + 1
        w.service.tick()
        self.assertFalse(team.app.running())

    def test_runs_at_once_are_limited_and_teams_are_kept_apart(self):
        w = World(self, max_runs=1)
        w.start(9068)
        w.service.tick()
        w.start(254, cid="d1")
        w.service.tick()
        other = w.service.teams[254]
        self.assertEqual(other.runner.state["phase"], "idle")
        self.assertIn("busy with 1 other event", other.runner.state["message"])
        self.assertEqual(w.docs[("team-254", "gpu-cloud")]["runner"]["message"], other.runner.state["message"])
        self.assertNotEqual(w.service.port_for(9068), w.service.port_for(254))
        self.assertFalse(w.ws(254).exists())

    def test_a_failed_event_load_rents_nothing_and_cleans_up(self):
        w = World(self)
        orig = w.request

        def no_tba(method, url, body=None, headers=None, timeout=30):
            if url.endswith("/api/event/load"):
                return 400, {"error": "TBA_API_KEY rejected"}
            return orig(method, url, body, headers, timeout)

        w.service.request = no_tba
        w.service.teams.clear()
        w.start(9068)
        # The team's objects take the service's request function when they're made.
        w.service.tick()
        runner = w.service.teams[9068].runner
        self.assertEqual(runner.state["phase"], "error")
        self.assertIn("Nothing was rented", runner.state["message"])
        self.assertEqual(w.steps(), [])
        self.assertFalse((w.ws(9068) / ".env").exists())

    def test_parallax_not_starting_is_reported(self):
        w = World(self)
        w.start(9068)
        real = w.popen

        def dead_app(argv, **kw):
            proc = real(argv, **kw)
            if "uvicorn" in argv:
                proc.code = 1
            return proc

        w.service.popen = dead_app
        w.service.tick()
        runner = w.service.teams[9068].runner
        self.assertEqual(runner.state["phase"], "error")
        self.assertIn("Parallax didn't start", runner.state["message"])
        self.assertEqual(w.steps(), [])

    def test_keeps_going_when_the_sign_in_service_is_unreachable(self):
        w = World(self)
        w.start(9068)
        w.service.tick()
        up = w.step_proc()
        w.swarm(9068, [{"pod_id": "pod-a", "status": "ready", "created_at": w.now, "cost_per_hr": 0.59}])
        up.code = 0

        def down(*_):
            raise cr.ra.HttpError(0, "can't reach auth")

        w.api.heartbeat = down
        with self.assertRaises(cr.ra.HttpError):
            w.service.tick()
        self.assertEqual(w.steps(), ["up", "live"])

    def test_reports_to_the_failsafe_even_while_the_database_is_down(self):
        w = World(self)
        w.start(9068)
        w.service.tick()
        w.swarm(9068, [{"pod_id": "pod-a", "status": "ready", "created_at": w.now, "cost_per_hr": 0.59}])
        w.step_proc().code = 0
        orig = w.request

        def couch_down(method, url, body=None, headers=None, timeout=30):
            if "couch.test" in url:
                raise cr.ra.HttpError(0, "couch is down")
            return orig(method, url, body, headers, timeout)

        w.service.request = couch_down
        for t in w.service.teams.values():
            t.db.request = couch_down
        before = len(w.api.reports)
        for _ in range(3):
            w.now += cr.pr.BOARD_WAIT_S / 2
            w.service.tick()
        # The run carries on, and every beat still tells the sign-in service it's alive.
        self.assertEqual(w.steps(), ["up", "live"])
        self.assertEqual(len(w.api.reports), before + 3)
        self.assertEqual(w.api.reports[-1][1]["pods"], ["pod-a"])

    def test_service_token_is_kept_from_parallax(self):
        os.environ["RESONANCE_RUNNER_SERVICE_TOKEN"] = "svc-secret"
        self.addCleanup(os.environ.pop, "RESONANCE_RUNNER_SERVICE_TOKEN", None)
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            cr.main(["--parallax-dir", "/nonexistent"])  # stops at the checkout check, after reading the token
        self.assertNotIn("RESONANCE_RUNNER_SERVICE_TOKEN", os.environ)

    def test_picks_a_run_up_after_a_restart(self):
        w = World(self)
        w.start(9068)
        w.service.tick()
        w.swarm(9068, [{"pod_id": "pod-a", "status": "ready", "created_at": w.now, "cost_per_hr": 0.59}])
        w.step_proc().code = 0
        w.service.tick()
        w.service.teams[9068].runner.shutdown(wait_s=0)
        (w.ws(9068) / ".env").unlink()
        for p in w.procs:
            p.code = p.code if p.code is not None else -9

        # A new process: same state on disk, a fresh app, the keys fetched again.
        w.service = cr.Service(w.api, w.service.opts, log=lambda m: None, clock=lambda: w.now, popen=w.popen,
                               request=w.request, killpg=w.killpg, ssh_run=lambda argv: (0, "", ""))
        calls = w.api.key_calls
        w.service.tick()
        self.assertEqual(w.steps()[-1], "live")
        self.assertGreater(w.api.key_calls, calls)
        self.assertTrue((w.ws(9068) / ".env").exists())
        self.assertTrue(w.service.teams[9068].app.running())


if __name__ == "__main__":
    unittest.main()
