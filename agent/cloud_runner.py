#!/usr/bin/env python3
"""Resonance cloud runner: Parallax on RunPod for any team on the hosted site.

One always-on machine runs this for everyone. A team admin saves the team's
RunPod, Hugging Face and The Blue Alliance keys in Settings → AI insights → RunPod and
presses Start on the GPU page; the GPUs are rented on the team's own RunPod
account. For each team with a run, this service keeps:

- a Parallax workspace of its own (a copy of the main checkout's code, hard
  links to its weights; its own .env, database, videos and swarm state),
- a Parallax app on a local port while the run lasts, and
- a parallax_runner.Runner that drives the swarm (rent, follow the event live,
  pull, terminate) and reports to the team's database as "Cloud GPUs".

It talks only to the sign-in service (RESONANCE_RUNNER_SERVICE_TOKEN): runs and
limits come from there, a team's keys come from there only while the team has
a run, and the team's database through short-lived tokens that can write AI
results and GPU status only. If this machine goes quiet during a run, the
sign-in service terminates the team's GPUs itself.

    RESONANCE_RUNNER_SERVICE_TOKEN=… python3 cloud_runner.py \\
        --parallax-dir ~/parallax/frc-vision-scorer --workspaces ~/parallax/teams \\
        --ssh-key ~/.ssh/resonance_runpod --max-runs 2

Standard library only; resonance_agent.py and parallax_runner.py must sit next
to this file. See agent/README.md ("Cloud GPUs").
"""
from __future__ import annotations

import argparse
import os
import shutil
import signal
import stat
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))
import parallax_runner as pr  # noqa: E402
import resonance_agent as ra  # noqa: E402

try:
    from insights_api import ApiInsights  # noqa: E402
except ImportError:  # an install without the insights helpers still runs Parallax
    ApiInsights = None

#: The runner's id on every team's GPU page (`gpu-cloud`, `gpu-cloud-<pod>`).
SLUG = "cloud"
NAME = "Cloud GPUs"
#: What Parallax makes for a team; never taken from the main checkout. (Anything else Parallax writes is a
#: new file, so it lands in the team's workspace by itself.)
PRESERVE = {".env", ".venv", "frc_scorer.db", "frc_scorer.db-wal", "frc_scorer.db-shm", "frc_scorer.db-journal",
            "web/replays", "web/uploads", "web/logs", "data/videos", "deploy/runpod/.swarm", "deploy/runpod/.state.json",
            "deploy/runpod/.vast_state.json"}
SKIP_DIRS = {"__pycache__"}
#: Files this big are hard links to the main checkout's (model weights and git packs, never written in place);
#: smaller ones (code, settings) are copies, so anything Parallax writes in place stays the team's.
LINK_MIN_BYTES = 1 << 20
#: Keys that go in a workspace's .env (Parallax copies them to the team's GPUs). The RunPod key never does.
ENV_FILE_KEYS = ("TBA_API_KEY", "HF_TOKEN", "JEV_TYPESAFE_API_TOKEN")
APP_START_S = 180.0
#: Keep the app up this long after a run, for the last results to reach the team.
APP_LINGER_S = 10 * 60
IDLE_BEAT_S = 300.0


def sync_workspace(main: Path, ws: Path) -> int:
    """Makes `ws` a Parallax checkout of the team's own, matching the main checkout except for what
    PRESERVE lists: big files hard-linked, small ones copied. Returns how many files changed."""
    main, ws = Path(main), Path(ws)
    ws.mkdir(parents=True, exist_ok=True)
    changed = 0
    for root, dirs, files in os.walk(main):
        rel = Path(root).relative_to(main)
        keep = []
        for d in dirs:
            r = (rel / d).as_posix()
            if r in PRESERVE or d in SKIP_DIRS:
                continue
            src, dst = main / r, ws / r
            if src.is_symlink():
                if not dst.is_symlink() or os.readlink(dst) != os.readlink(src):
                    _remove(dst)
                    os.symlink(os.readlink(src), dst)
                    changed += 1
                continue
            keep.append(d)
        dirs[:] = keep
        (ws / rel).mkdir(parents=True, exist_ok=True)
        for f in files:
            r = (rel / f).as_posix()
            if r in PRESERVE:
                continue
            src, dst = main / r, ws / r
            if src.is_symlink():
                if dst.is_symlink() and os.readlink(dst) == os.readlink(src):
                    continue
                _remove(dst)
                os.symlink(os.readlink(src), dst)
                changed += 1
                continue
            if _up_to_date(src, dst):
                continue
            _remove(dst)
            if src.stat().st_size >= LINK_MIN_BYTES:
                os.link(src, dst)
            else:
                shutil.copy2(src, dst)
            changed += 1
    venv = ws / ".venv"
    if not venv.is_symlink() and not venv.exists():
        os.symlink(main / ".venv", venv)
    return changed


def _up_to_date(src: Path, dst: Path) -> bool:
    try:
        d = os.lstat(dst)
    except FileNotFoundError:
        return False
    if not stat.S_ISREG(d.st_mode):
        return False
    s = src.stat()
    linked = os.path.samefile(src, dst)
    if s.st_size >= LINK_MIN_BYTES:
        return linked
    # A copy, unchanged since it was made (a link left from before is made a copy).
    return not linked and d.st_size == s.st_size and d.st_mtime_ns == s.st_mtime_ns


def _remove(p: Path) -> None:
    if p.is_symlink() or p.is_file():
        p.unlink()
    elif p.is_dir():
        shutil.rmtree(p)


def write_env(ws: Path, env: Dict[str, str]) -> Path:
    """The workspace's .env, readable by this user only."""
    path = Path(ws) / ".env"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        for k in ENV_FILE_KEYS:
            v = env.get(k)
            if v and "\n" not in v:
                f.write(f"{k}={v}\n")
    os.chmod(path, 0o600)
    return path


class ServiceApi:
    """The sign-in service's endpoints for the cloud runner."""

    def __init__(self, auth_url: str, token: str, request: Callable[..., Tuple[int, Any]] = ra.http):
        self.url, self.token, self.request = auth_url.rstrip("/"), token, request

    def call(self, method: str, path: str, body: Any = None) -> Any:
        status, res = self.request(method, f"{self.url}{path}", body, {"Authorization": f"Bearer {self.token}"}, 30)
        if status >= 400 or status == 0:
            msg = (res or {}).get("message") if isinstance(res, dict) else None
            raise ra.HttpError(status, msg or f"{method} {path} answered HTTP {status}")
        return res

    def heartbeat(self, limits: Dict[str, Any], active: int, api_insights: bool = False) -> Tuple[List[Dict[str, Any]], Dict[int, Any]]:
        """The teams' runs, and which teams saved a Claude or OpenAI key (team → when it last changed)."""
        res = self.call("POST", "/service/heartbeat",
                        {"limits": limits, "active": active, "version": ra.VERSION, "apiInsights": api_insights}) or {}
        ours = lambda key: [r for r in res.get(key) or [] if isinstance(r, dict) and isinstance(r.get("team"), int)]  # noqa: E731
        return ours("runs"), {r["team"]: r.get("updatedAt") for r in ours("insights")}

    def ai_key(self, team: int) -> Dict[str, str]:
        """{provider, model, key}; refused unless the team has insights with an API key turned on."""
        return self.call("GET", f"/service/teams/{team}/ai-key")

    def keys(self, team: int) -> Dict[str, str]:
        return dict((self.call("GET", f"/service/teams/{team}/keys") or {}).get("env") or {})

    def token_for(self, team: int) -> Dict[str, Any]:
        return self.call("POST", f"/service/teams/{team}/token")

    def report(self, team: int, status: Dict[str, Any]) -> None:
        self.call("POST", f"/service/teams/{team}/run", status)


class TeamDatabase(ra.Database):
    """A team's database, through the service's 15-minute per-team tokens."""

    def __init__(self, api: ServiceApi, team: int, request: Callable[..., Tuple[int, Any]] = ra.http):
        super().__init__(key="service", request=request)  # any key: makes a 401 fetch a fresh token
        self.api, self.team_number = api, team

    def _auth(self, force: bool = False) -> Dict[str, str]:
        if force or not self.token or time.time() > self.token_expires - 120:
            res = self.api.token_for(self.team_number)
            self.token = res["accessToken"]
            self.token_expires = res["expiresAt"] / 1000.0
            self.couch, self.db, self.team = res["couchUrl"].rstrip("/"), res["db"], str(res.get("team") or "")
        return {"Authorization": f"Bearer {self.token}"}


class App:
    """A team's Parallax app on 127.0.0.1:<port>, while it has a run."""

    def __init__(self, ws: Path, port: int, log_path: Path, popen: Callable[..., Any] = subprocess.Popen,
                 request: Callable[..., Tuple[int, Any]] = ra.http, killpg: Callable[[int, int], None] = os.killpg):
        self.ws, self.port, self.log_path = Path(ws), port, Path(log_path)
        self.popen, self.request, self.killpg = popen, request, killpg
        self.proc: Any = None

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def running(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def start(self) -> None:
        if self.running():
            return
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        log = open(self.log_path, "a", encoding="utf-8")
        argv = [str(self.ws / ".venv" / "bin" / "python"), "-m", "uvicorn", "--app-dir", "web", "app:app",
                "--host", "127.0.0.1", "--port", str(self.port)]
        try:
            self.proc = self.popen(argv, cwd=str(self.ws), env=dict(os.environ, AUTO_CALIB_ON_LOAD="0", PYTHONUNBUFFERED="1"),
                                   stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        finally:
            log.close()

    def healthy(self) -> bool:
        if not self.running():
            return False
        try:
            status, _ = self.request("GET", f"{self.url}/api/status", None, None, 5)
        except ra.HttpError:
            return False
        return status == 200

    def stop(self, wait_s: float = 15.0) -> None:
        if not self.running():
            self.proc = None
            return
        try:
            self.killpg(self.proc.pid, signal.SIGTERM)
        except OSError:
            pass
        deadline = time.time() + wait_s
        while self.proc.poll() is None and time.time() < deadline:
            time.sleep(0.2)
        if self.proc.poll() is None:
            try:
                self.killpg(self.proc.pid, signal.SIGKILL)
            except OSError:
                pass
        self.proc = None


class ServiceRunner(pr.Runner):
    """A team's run: the runner's steps, plus setting up the team's workspace and app first."""

    first_step = "prepare"

    def __init__(self, api: ServiceApi, team: int, main_dir: Path, ws: Path, app: App, *,
                 can_start: Callable[[], Optional[str]] = lambda: None, **kw: Any):
        super().__init__(kw.pop("db"), NAME, ws, slug=SLUG, app_url=app.url, **kw)
        self.api, self.team, self.main_dir, self.app = api, team, Path(main_dir), app
        self.can_start = can_start
        self.cloud_command: Optional[Dict[str, Any]] = None
        self.secrets: Optional[Dict[str, str]] = None
        self.app_until = 0.0

    def read_control(self) -> Optional[Dict[str, Any]]:
        return {"command": self.cloud_command} if self.cloud_command else None

    def busy(self) -> Optional[str]:
        return self.can_start()

    def _keys(self) -> Dict[str, str]:
        if self.secrets is None:
            self.secrets = self.api.keys(self.team)
        return self.secrets

    def runpod_key(self) -> str:
        return self._keys().get("RUNPOD_API", "")

    def limits(self) -> Dict[str, Any]:
        # The dashboard gets the service's limits and the team's prices from the sign-in service.
        return {"gpus": self.gpus, "maxPods": self.max_pods, "maxHours": self.max_hours,
                "memory": list(self.gpu_memory) if self.gpu_memory else None, "cloud": self.cloud or "SECURE"}

    def up_flags(self) -> List[str]:
        """With the team's Jev token, Jev names the robots; without one, Parallax's own judge on the GPU does."""
        return ["--no-judge"] if self._keys().get("JEV_TYPESAFE_API_TOKEN") else []

    def _env(self) -> Dict[str, str]:
        env = super()._env()
        env["RUNPOD_API"] = self._keys().get("RUNPOD_API", "")
        return env

    def _ensure_setup(self) -> None:
        """The workspace's .env and app; also needed when a run is picked up after a restart."""
        env_file = self.dir / ".env"
        if not env_file.exists():
            write_env(self.dir, self._keys())
        self.app.start()
        self.app_until = 0.0

    def _spawn(self, name: str, argv: List[str], stdin_text: Optional[str] = None) -> None:
        try:
            self._ensure_setup()
        except (ra.HttpError, OSError) as e:
            self.state.update(phase="error", next=None, current=None, endedAt=int(self.clock() * 1000))
            self._note(f"Couldn't set up for the {name} step: {e}", alert=True)
            return
        super()._spawn(name, argv, stdin_text)

    def _begin_extra(self, name: str) -> bool:
        s = self.state
        if name == "prepare":
            try:
                self.secrets = None
                keys = self._keys()
                linked = sync_workspace(self.main_dir, self.dir)
                write_env(self.dir, keys)
                self.app.start()
            except (ra.HttpError, OSError) as e:
                s.update(phase="error", next=None, endedAt=int(self.clock() * 1000))
                self._note(f"Couldn't get ready: {e}. Nothing was rented.", alert=True)
                return True
            self.log(f"workspace ready ({linked} files updated); starting Parallax on port {self.app.port}")
            s["next"], s["appWaitSince"] = "wait-app", self.clock()
            return True
        if name == "wait-app":
            if self.app.healthy():
                s["next"] = "load"
            elif self.clock() - float(s.get("appWaitSince") or 0) > APP_START_S or not self.app.running():
                s.update(phase="error", next=None, endedAt=int(self.clock() * 1000))
                self._note("Parallax didn't start on the cloud runner. Nothing was rented. Try again, or tell the site's admin.", alert=True)
            return True
        return False

    def _done(self) -> None:
        super()._done()
        self.finish()

    def _load_event(self) -> bool:
        ok = super()._load_event()
        if not ok:
            self.finish()
        return ok

    def finish(self) -> None:
        """After a run: the keys leave the disk, the videos go, the app stops a little later."""
        try:
            (self.dir / ".env").unlink()
        except OSError:
            pass
        shutil.rmtree(self.dir / "data" / "videos", ignore_errors=True)
        self.secrets = None
        self.app_until = self.clock() + APP_LINGER_S

    def housekeeping(self) -> None:
        if self.app_until and self.clock() > self.app_until and self.state.get("phase") not in pr.ACTIVE:
            self.app.stop()
            self.app_until = 0.0

    def run_status(self) -> Dict[str, Any]:
        """What the sign-in service keeps: enough for its failsafe to clean up after us."""
        s = self.state
        block = self.block()
        pods = [p["id"] for p in block["pods"] if p.get("status") in pr.BILLING]
        return {"state": s.get("phase", "idle"), "step": block["step"], "event": s.get("event"), "swarm": s.get("swarm"),
                "pods": pods, "startedAt": s.get("startedAt"), "hours": s.get("hours"), "message": s.get("message"),
                "cost": block["cost"]}


class Team:
    """Everything for one team: its run, its database, its GPU-page status."""

    def __init__(self, service: "Service", team: int):
        self.team = team
        o = service.opts
        self.log = lambda m: service.log(f"team {team}: {m}")
        self.db = TeamDatabase(service.api, team, request=service.request)
        ws = Path(o["workspaces"]) / f"team-{team}" / "frc-vision-scorer"
        state_dir = Path(o["state_dir"]) / f"team-{team}"
        self.app = App(ws, service.port_for(team), state_dir / "logs" / "app.log", popen=service.popen, request=service.request,
                       killpg=service.killpg)
        self.runner = ServiceRunner(service.api, team, Path(o["parallax_dir"]), ws, self.app, db=self.db,
                                    can_start=service.capacity, gpus=o["gpus"], max_pods=o["max_pods"],
                                    max_hours=o["max_hours"], cloud=o.get("cloud"), ssh_key=o.get("ssh_key"),
                                    state_dir=state_dir, interval=o["interval"], log=self.log, clock=service.clock,
                                    popen=service.popen, killpg=service.killpg, request=service.request,
                                    ssh_run=service.ssh_run, gpu_memory=o.get("gpu_memory"))
        self.agent = ra.Agent(self.db, None, ra.Machine(has_gpu=False), NAME, None, o["interval"], log=self.log,
                              clock=service.clock, role="coordinator")
        self.agent.doc_id = f"gpu-{SLUG}"
        self.runner.configure_pod_insights(self.agent, enabled=not (o.get("no_insights") or o.get("no_results")),
                                           every=o.get("insights_every", 15), team=str(team))
        self.agent.extras.update({"runner": self.runner.block, "host": lambda: None, "provider": lambda: "runpod",
                                  "cpu": lambda: None, "memory": lambda: None, "disk": lambda: None})
        self.service = service
        self.last_beat = 0.0
        self.reported: Any = None

    def active(self) -> bool:
        return self.runner.state.get("phase") in pr.ACTIVE

    def tick(self) -> None:
        self.runner.tick()
        self.runner.housekeeping()
        now = self.service.clock()
        busy = self.active() or self.app.running()
        every = self.service.opts["interval"] if busy else IDLE_BEAT_S
        if now - self.last_beat < every:
            return
        self.last_beat = now
        self.agent.interval = every
        self.agent.parallax = ra.Parallax(self.app.url, request=self.service.request) if self.app.running() else None
        errors: List[ra.HttpError] = []
        # First, and whatever the database is doing: active runs report every beat, since the
        # sign-in service's failsafe ends a run's GPUs when its reports stop. Idle ones on change.
        status = self.runner.run_status()
        if self.active() or status != self.reported:
            try:
                self.service.api.report(self.team, status)
                self.reported = status
            except ra.HttpError as e:
                errors.append(e)
        try:
            doc, raw = self.agent.heartbeat()
            self.runner.report_pods()
            if self.agent.parallax and not self.service.opts.get("no_results"):
                self.agent.import_results(raw)
            if self.runner.pod_insights:
                self.runner.pod_insights.tick(doc["parallax"])
        except ra.HttpError as e:
            errors.append(e)
        if errors:
            raise errors[0]


class ApiTeam:
    """Insights with a team's own Claude or OpenAI key. Needs no run, GPU or Parallax."""

    def __init__(self, service: "Service", team: int):
        self.team, self.clock = team, service.clock
        self.log = lambda m: service.log(f"team {team}: {m}")
        db = lambda: TeamDatabase(service.api, team, request=service.request)  # noqa: E731  one per thread
        self.db = db()
        self.worker = ApiInsights(db(), lambda: service.api.ai_key(team), service.opts.get("insights_every", 15), str(team),
                                  self.log, service.clock, service.request)
        self.key_version: Any = None
        self.reported: Any = None
        self.report_at = 0.0

    def tick(self, key_version: Any) -> None:
        if key_version != self.key_version:
            self.key_version = key_version
            self.worker.refresh()
        self.worker.tick({"reachable": True, "idle": True})
        status = self.worker.snapshot()
        news = {k: v for k, v in status.items() if k not in ("at", "nextAt")}
        now = self.clock()
        if news == self.reported or now < self.report_at:
            return
        self.report_at = now + 10
        # The GPU page shows this on a card of its own (role "insights"), not as a machine.
        self.db.put({"_id": "gpu-ai-insights", "type": "gpu", "name": "AI insights", "role": "insights",
                     "agentVersion": ra.VERSION, "updatedAt": int(now * 1000), "insights": status})
        self.reported = news


class Service:
    def __init__(self, api: ServiceApi, opts: Dict[str, Any], *, log: Callable[[str], None] = print,
                 clock: Callable[[], float] = time.time, popen: Callable[..., Any] = subprocess.Popen,
                 request: Callable[..., Tuple[int, Any]] = ra.http, killpg: Callable[[int, int], None] = os.killpg,
                 ssh_run: Optional[Callable[[List[str]], Tuple[int, str, str]]] = None):
        self.api, self.opts, self.log, self.clock, self.popen, self.request = api, opts, log, clock, popen, request
        self.killpg, self.ssh_run = killpg, ssh_run
        self.teams: Dict[int, Team] = {}
        self.ports: Dict[int, int] = {}
        self.api_teams: Dict[int, ApiTeam] = {}
        self.api_insights = ApiInsights is not None and not (opts.get("no_insights") or opts.get("no_results"))

    def port_for(self, team: int) -> int:
        if team not in self.ports:
            used = set(self.ports.values())
            self.ports[team] = next(p for p in range(self.opts["port_base"], self.opts["port_base"] + 1000) if p not in used)
        return self.ports[team]

    def capacity(self) -> Optional[str]:
        active = sum(1 for t in self.teams.values() if t.active())
        if active >= self.opts["max_runs"]:
            return f"The cloud runner is busy with {active} other event{'s' if active != 1 else ''} right now. Try again later."
        return None

    def limits(self) -> Dict[str, Any]:
        o = self.opts
        memory = o.get("gpu_memory")
        return {"gpus": o["gpus"], "memory": list(memory) if memory else None, "cloud": o.get("cloud") or "SECURE",
                "maxPods": o["max_pods"], "maxHours": o["max_hours"], "maxRuns": o["max_runs"]}

    def tick(self) -> None:
        active = sum(1 for t in self.teams.values() if t.active())
        error: Optional[ra.HttpError] = None
        try:
            runs, keys = self.api.heartbeat(self.limits(), active, self.api_insights)
        except ra.HttpError as e:
            # Runs already going carry on with the commands they have, and so do insights.
            runs, keys, error = [], {n: t.key_version for n, t in self.api_teams.items()}, e
        for r in runs:
            team = self.teams.get(r["team"])
            if team is None:
                team = self.teams[r["team"]] = Team(self, r["team"])
            team.runner.cloud_command = r.get("command") if isinstance(r.get("command"), dict) else None
        for n, team in list(self.teams.items()):
            try:
                team.tick()
            except ra.HttpError as e:
                team.log(f"couldn't update: {e}")
            except Exception as e:  # one team's trouble mustn't stop the others
                team.log(f"error: {type(e).__name__}: {e}")
        for n in [n for n in self.api_teams if n not in keys]:
            self.api_teams.pop(n).worker.cancel.set()  # the key was removed: publish nothing more with it
        for n, version in keys.items() if self.api_insights else ():
            if n not in self.api_teams:
                self.api_teams[n] = ApiTeam(self, n)
            try:
                self.api_teams[n].tick(version)
            except Exception as e:  # one team's trouble mustn't stop the others
                self.log(f"team {n}: AI insights: {e}")
        if error:
            raise error

    def shutdown(self) -> None:
        # Signal every worker before waiting on any team's Parallax processes.
        for team in self.teams.values():
            team.runner.cancel_pod_insights()
        for api_team in self.api_teams.values():
            api_team.worker.cancel.set()
        for team in self.teams.values():
            team.runner.shutdown()
            team.app.stop()


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Runs Parallax on RunPod GPUs for teams on the hosted Resonance site.")
    p.add_argument("--auth-url", default=os.environ.get("RESONANCE_AUTH_URL", ra.DEFAULT_AUTH_URL))
    p.add_argument("--parallax-dir", required=True, type=Path, help="the main Parallax checkout (with its .venv)")
    p.add_argument("--workspaces", type=Path, default=Path.home() / "parallax" / "teams", help="where teams' workspaces go")
    p.add_argument("--gpu", action="append", help="GPU types teams may pick (repeatable; \"default\" = Parallax's 48 GB list). Default: default")
    p.add_argument("--gpu-memory", default=f"{pr.GPU_MEMORY[0]}-{pr.GPU_MEMORY[1]}",
                   help="also let teams pick any RunPod card with this much memory, in GB, priced on the GPU page "
                        "(default %(default)s; \"none\" = only --gpu)")
    p.add_argument("--max-pods", type=int, default=2, help="most GPUs one team's run may rent (default 2)")
    p.add_argument("--max-hours", type=float, default=10.0, help="longest run (default 10 hours)")
    p.add_argument("--max-runs", type=int, default=2, help="teams' runs at once on this machine (default 2)")
    p.add_argument("--cloud", choices=("SECURE", "COMMUNITY"))
    p.add_argument("--ssh-key", type=Path, help="private key for the pods (RUNPOD_SSH_KEY)")
    p.add_argument("--port-base", type=int, default=8100, help="teams' Parallax apps listen on 127.0.0.1 from this port")
    p.add_argument("--state-dir", type=Path, default=Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state") / "resonance-cloud")
    p.add_argument("--interval", type=float, default=15.0)
    pr.add_results_args(p)
    p.add_argument("--version", action="version", version=ra.VERSION)
    args = p.parse_args(argv)
    # Out of the environment, so Parallax's processes (and the team's GPUs) never see it.
    try:
        gpu_memory = pr.parse_memory(args.gpu_memory)
    except ValueError as e:
        p.error(str(e))
    token = os.environ.pop("RESONANCE_RUNNER_SERVICE_TOKEN", "")
    if not token:
        p.error("set RESONANCE_RUNNER_SERVICE_TOKEN")
    if not (args.parallax_dir / "deploy" / "runpod" / "runpod_cli.py").exists():
        p.error(f"{args.parallax_dir} isn't a Parallax checkout")
    stamp = lambda m: print(f"{datetime.now().strftime('%H:%M:%S')} {m}", flush=True)  # noqa: E731
    opts = {"parallax_dir": args.parallax_dir.resolve(), "workspaces": args.workspaces, "gpus": args.gpu or [pr.DEFAULT_GPU],
            "max_pods": max(1, args.max_pods), "max_hours": max(0.5, args.max_hours), "max_runs": max(1, args.max_runs),
            "cloud": args.cloud, "gpu_memory": gpu_memory, "ssh_key": args.ssh_key, "port_base": args.port_base, "state_dir": args.state_dir,
            "interval": max(5.0, args.interval), "no_results": args.no_results,
            "no_insights": args.no_insights, "insights_every": args.insights_every}
    # Teams' workspaces copy the main checkout, so one download serves every team.
    pr.fetch_downloaded_weights(opts["parallax_dir"], log=stamp)
    service = Service(ServiceApi(args.auth_url, token), opts, log=stamp)
    also = f" or any {gpu_memory[0]}-{gpu_memory[1]} GB card" if gpu_memory else ""
    stamp(f"cloud-runner {ra.VERSION} → {args.auth_url}: up to {opts['max_runs']} runs of {opts['max_pods']} x "
          f"{', '.join(opts['gpus'])}{also} GPUs for {opts['max_hours']:g} h")

    def on_term(signum: int, frame: Any) -> None:
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, on_term)
    failures = 0
    try:
        while True:
            started = time.time()
            try:
                service.tick()
                if failures:
                    stamp("connected again")
                failures = 0
            except ra.HttpError as e:
                failures += 1
                if failures == 1 or failures % 20 == 0:
                    stamp(f"couldn't reach the sign-in service: {e}")
            time.sleep(max(0.5, pr.TICK_S - (time.time() - started)))
    except KeyboardInterrupt:
        service.shutdown()
        stamp("stopped (rented GPUs keep running until this is back, or the sign-in service's failsafe ends them)")
        return 0


if __name__ == "__main__":
    sys.exit(main())
