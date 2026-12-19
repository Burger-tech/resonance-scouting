#!/usr/bin/env python3
"""Parallax's runpod_cli.py, with each match video downloaded by the GPU that analyses it.

Parallax's live mode downloads every match video on this machine (YouTube blocks datacenter
IPs), keeps it in data/videos and uploads it to a GPU: about 130 MB a match, on this disk for
good. Run through this instead, nothing is kept here. This machine opens an SSH tunnel to each
GPU (`ssh -R`: a SOCKS proxy on the GPU's loopback, served from here), and the GPU downloads its
own videos through it. YouTube still sees this machine's address, and the bytes pass through its
connection without touching its disk. Locally there is only a small `<match>.remote` note per
video, naming the YouTube video.

With RESONANCE_VIDEO_PROXY set (a residential proxy, e.g. http://user:pass@host:port), the GPUs
download through that proxy instead and no tunnel is opened, so this machine's connection isn't
used for videos at all. The proxy address reaches each download on its stdin: it's never written
to the GPU's disk or put in a command line, and it's blanked out of error messages.

The same footage fixes calibration: before a GPU's first match it gets the event's first few
qualification videos, and its camera calibration is started (again, for cameras that failed)
and waited for, so matches don't spend their two attempts on "No calibration found".

    cd <Parallax checkout> && .venv/bin/python /path/to/pod_videos.py swarm live --name rs-2026cocc --event 2026cocc ...

Takes runpod_cli.py's arguments; Parallax is imported from the current directory. Only the
video download and upload change: Parallax's own module functions (`swarm.default_downloader`,
`swarm.upload_video`) are swapped at start, the seam its tests use too.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit
from typing import Any, Callable, Dict, List, Optional, Tuple

#: Local note standing in for a video the GPU downloads itself.
STUB_SUFFIX = ".remote"
#: The SOCKS proxy's port on the GPU's loopback (the next few are tried if it's taken).
PROXY_PORT = 18323
PROXY_PORTS = 5
#: Environment variable naming a proxy the GPUs download through instead of this machine.
PROXY_ENV = "RESONANCE_VIDEO_PROXY"
PROXY_SCHEMES = ("http", "https", "socks5", "socks5h")
POD_FRC = "/workspace/frc"
#: Where Parallax's calibration looks for an event's footage (auto_calibrate.FOOTAGE_DIRS).
POD_FOOTAGE = f"{POD_FRC}/data/videos"
POD_APP = "http://127.0.0.1:8004"
#: The event's first qualification videos each GPU gets for calibration.
CALIB_REFERENCE = 4
#: Each camera's calibration is started at most this many times by us.
CALIB_TRIES = 2
#: Longest wait for calibration before a match runs anyway.
CALIB_WAIT_S = 45 * 60
CALIB_POLL_S = 20.0
#: What we've tried for calibration, kept on the GPU so a runner restart doesn't redo it.
CALIB_STATE = "/workspace/batch/resonance-calibration.json"
SETTLED = ("ready", "verified", "confirmed")
MATCH_RE = re.compile(r"^(20\d\d[a-z0-9]{2,16})_(qm|ef|qf|sf|f)(\d+)(m\d+)?$")
#: Downloads with Parallax's own recipe (yt-dlp with its JS runtime, <=1080p H.264 mp4).
DOWNLOAD_PY = ("import sys; sys.path.insert(0, '.'); "
               "from web.field.auto_calibrate import download_match_video; "
               "download_match_video(sys.argv[1], sys.argv[2])")
#: {camera: status} of an event's calibration records on the GPU.
STATUS_PY = ("import glob, json, sys; p = '%s/web/uploads/calibration_auto_' + sys.argv[1] + '_'; "
             "print(json.dumps({f[len(p):-5]: (json.load(open(f)).get('status') or '') for f in glob.glob(p + '*.json')}))"
             % POD_FRC)


# -- pure helpers (tested without Parallax) ---------------------------------------------------
def write_stub(video_key: str, mp4: Path) -> Path:
    stub = Path(mp4).with_suffix(STUB_SUFFIX)
    stub.parent.mkdir(parents=True, exist_ok=True)
    stub.write_text(json.dumps({"youtube": video_key}))
    return stub


def read_stub(path: Any) -> Optional[str]:
    p = Path(path)
    if p.suffix != STUB_SUFFIX:
        return None
    try:
        key = json.loads(p.read_text()).get("youtube")
    except (OSError, ValueError, AttributeError):
        return None
    return key if isinstance(key, str) and re.match(r"^[A-Za-z0-9_-]{6,20}$", key) else None


def match_order(mk: str) -> Tuple[int, int, int]:
    m = MATCH_RE.match(mk)
    if not m:
        return (9, 0, 0)
    return ({"qm": 0, "ef": 1, "qf": 2, "sf": 3, "f": 4}[m.group(2)], int(m.group(3)), int((m.group(4) or "m0")[1:]))


def reference_matches(stub_dir: Path, event: str, n: int = CALIB_REFERENCE,
                      known: Optional[Dict[str, str]] = None) -> List[Tuple[str, str]]:
    """[(match_key, youtube key)]: the event's first `n` qualification videos, from the notes kept
    locally and the run's own list (`known`: match key -> youtube key). The run's list matters when
    the notes are gone: one match's footage alone can't calibrate a camera that moves in it."""
    found = {mk: key for mk, key in (known or {}).items()
             if isinstance(key, str) and key and mk.startswith(f"{event}_qm") and MATCH_RE.match(mk)}
    for p in Path(stub_dir).glob(f"{event}_qm*{STUB_SUFFIX}"):
        key = read_stub(p)
        if key and MATCH_RE.match(p.stem):
            found[p.stem] = key
    return sorted(found.items(), key=lambda x: match_order(x[0]))[:n]


def video_proxy(value: Optional[str]) -> Optional[str]:
    """The proxy URL from RESONANCE_VIDEO_PROXY, or None when it's unset. ValueError when it's
    not a proxy URL (http://, https://, socks5:// or socks5h:// with a host and port)."""
    v = (value or "").strip()
    if not v:
        return None
    try:
        u = urlsplit(v)
        ok = u.scheme in PROXY_SCHEMES and bool(u.hostname) and bool(u.port) and not any(c.isspace() for c in v)
    except ValueError:
        ok = False
    if not ok:
        raise ValueError(f"{PROXY_ENV} should look like http://user:password@host:port "
                         f"(or https://, socks5://, socks5h://)")
    return v


def proxy_label(proxy: str) -> str:
    """The proxy's host:port, without its login, for logs."""
    u = urlsplit(proxy)
    return f"{u.hostname}:{u.port}"


def redact(text: str, proxy: Optional[str]) -> str:
    """`text` with the proxy's address and password blanked out."""
    if not proxy:
        return text
    text = text.replace(proxy, f"<{PROXY_ENV}>")
    u = urlsplit(proxy)
    for secret in (u.password, u.username):
        if secret and len(secret) >= 4:
            text = text.replace(secret, "***")
    return text


def tunnel_argv(ssh_base: List[str], port: int) -> List[str]:
    """Parallax's ssh command for a GPU, as a reverse SOCKS tunnel (`-R port`, OpenSSH 7.6+)."""
    return ssh_base[:-1] + ["-N", "-o", "ExitOnForwardFailure=yes", "-R", f"127.0.0.1:{port}", ssh_base[-1]]


def download_command(video_key: str, dest: str, port: Optional[int], link: Optional[str] = None) -> str:
    """Shell for the GPU: download `video_key` to `dest` unless it's there, then link it as `link`
    too. A failed download leaves no half file under `dest`. With a `port` the download goes
    through the tunnel on it; with None, through the proxy URL the command reads from its stdin."""
    q = shlex.quote
    part = dest + ".part.mp4"
    if port is not None:
        proxy, read = f"socks5h://127.0.0.1:{port}", ""
    else:
        proxy, read = '"$p"', 'p="$(cat)" && test -n "$p" && '
    env = f"ALL_PROXY={proxy} HTTPS_PROXY={proxy} HTTP_PROXY={proxy}"
    cmd = (f"mkdir -p {q(dest.rsplit('/', 1)[0])} && {{ test -s {q(dest)} || {{ cd {POD_FRC} && rm -f {q(part)} && "
           f"{read}{env} .venv/bin/python -c {q(DOWNLOAD_PY)} {q(video_key)} {q(part)} && mv -f {q(part)} {q(dest)}; }}; }}")
    if link and link != dest:
        cmd += f" && mkdir -p {q(link.rsplit('/', 1)[0])} && ln -sfn {q(dest)} {q(link)}"
    return cmd


def calibration_step(statuses: Dict[str, str], tries: Dict[str, int]) -> Tuple[str, Optional[str]]:
    """What to do about an event's calibration on a GPU before a match. A match needs the main
    camera; the others only add views. A calibration run locks Parallax's database, so a match
    never starts while one is going.

    A "ready" calibration waits for someone to confirm it on Parallax's /calibrate page, and
    jobs ignore it until then. Nobody is at a rented GPU's app, so it's confirmed here.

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


# -- the GPUs ---------------------------------------------------------------------------------
class PodVideos:
    """Tunnels, downloads and calibration for the swarm's GPUs. `remote(m, cmd, timeout=, )`,
    `ssh_base(m)`, `transport_error` and `remote_error` come from Parallax's swarm module.
    With a `proxy` URL the GPUs download through it, and `remote` needs a `stdin_path=`."""

    def __init__(self, *, remote: Callable[..., str], ssh_base: Callable[[dict], List[str]], stub_dir: Path,
                 transport_error: type, remote_error: type, upload_timeout: float = 1800.0,
                 popen: Callable[..., Any] = subprocess.Popen, sleep: Callable[[float], None] = time.sleep,
                 clock: Callable[[], float] = time.time, proxy: Optional[str] = None):
        self.remote, self.ssh_base, self.stub_dir = remote, ssh_base, Path(stub_dir)
        self.proxy = proxy
        self.Transport, self.RemoteError = transport_error, remote_error
        self.upload_timeout, self.popen, self.sleep, self.clock = upload_timeout, popen, sleep, clock
        self.tunnels: Dict[str, Tuple[Any, int]] = {}
        self.calibrated: set = set()
        self.tries: Dict[Tuple[str, str], Dict[str, int]] = {}
        #: match key -> youtube key, for every match the run knows about.
        self.known: Dict[str, str] = {}
        self.lock = threading.Lock()

    # tunnels
    def tunnel(self, m: dict) -> int:
        """The port of a live tunnel to GPU `m`, opening one if needed."""
        pod = m["pod_id"]
        with self.lock:
            have = self.tunnels.get(pod)
            if have and have[0].poll() is None:
                return have[1]
            base = self.ssh_base(m)
            last = ""
            for port in range(PROXY_PORT, PROXY_PORT + PROXY_PORTS):
                proc = self.popen(tunnel_argv(base, port), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                  stderr=subprocess.PIPE)
                for _ in range(10):  # up within ~2 s, or it says why not
                    if proc.poll() is not None:
                        break
                    self.sleep(0.2)
                if proc.poll() is None:
                    self.tunnels[pod] = (proc, port)
                    return port
                last = (proc.stderr.read() if proc.stderr else b"").decode(errors="replace").strip()[-200:]
            raise self.Transport(f"couldn't open the download tunnel to the GPU: {last or 'ssh exited'}")

    def close(self) -> None:
        with self.lock:
            for proc, _ in self.tunnels.values():
                if proc.poll() is None:
                    proc.terminate()
            self.tunnels.clear()

    # videos
    def fetch(self, m: dict, video_key: str, match_key: str, remote_path: str, out: Callable[[str], None]) -> bool:
        """Puts the video at `remote_path` on the GPU, downloading it there through the tunnel (or
        the proxy). Plain match keys live in the calibration footage dir and are linked into place."""
        footage = f"{POD_FOOTAGE}/{match_key}.mp4" if MATCH_RE.match(match_key) else None
        dest = footage or remote_path
        port = None if self.proxy else self.tunnel(m)
        q = shlex.quote
        if self.remote(m, f"test -s {q(remote_path)} && echo have || echo missing", timeout=60).strip() == "have":
            return False
        via = f"through the proxy at {proxy_label(self.proxy)}" if self.proxy else "through this machine"
        out(f"downloading {match_key} on the GPU (youtube {video_key}, {via})")
        cmd = download_command(video_key, dest, port, link=remote_path)
        if not self.proxy:
            self.remote(m, cmd, timeout=self.upload_timeout)
            return True
        # mkstemp's file is this user's only; it's gone once the download has read it.
        with tempfile.NamedTemporaryFile("w", prefix="resonance-proxy-") as f:
            f.write(self.proxy)
            f.flush()
            try:
                self.remote(m, cmd, timeout=self.upload_timeout, stdin_path=f.name)
            except (self.Transport, self.RemoteError) as e:
                raise type(e)(redact(str(e), self.proxy)) from None
        return True

    # calibration
    def statuses(self, m: dict, event: str) -> Dict[str, str]:
        txt = self.remote(m, f"python3 -c {shlex.quote(STATUS_PY)} {shlex.quote(event)}", timeout=60)
        try:
            got = json.loads(txt.strip().splitlines()[-1])
        except (ValueError, IndexError):
            return {}
        return {str(k): str(v) for k, v in got.items()} if isinstance(got, dict) else {}

    def start_calibration(self, m: dict, event: str, camera: str) -> None:
        body = {"event": event, "camera": camera, "force": True}
        self.remote(m, f"curl -s -m 30 -X POST {POD_APP}/api/calibration/auto/run -H 'Content-Type: application/json' "
                       f"-d {shlex.quote(json.dumps(body))}", timeout=60)

    def confirm_calibration(self, m: dict, event: str, camera: str) -> str:
        body = {"event": event, "camera": camera}
        return self.remote(m, f"curl -s -m 60 -X POST {POD_APP}/api/calibration/auto/confirm -H 'Content-Type: application/json' "
                              f"-d {shlex.quote(json.dumps(body))}", timeout=90)

    def _load_tries(self, m: dict, event: str) -> Dict[str, int]:
        try:
            saved = json.loads(self.remote(m, f"cat {CALIB_STATE} 2>/dev/null || true", timeout=60).strip() or "{}")
        except (self.RemoteError, ValueError):
            return {}
        tries = saved.get(event) if isinstance(saved, dict) else None
        return {k: v for k, v in tries.items() if isinstance(v, int)} if isinstance(tries, dict) else {}

    def _save_tries(self, m: dict, event: str, tries: Dict[str, int]) -> None:
        try:
            # Parallax makes the folder when the first match starts, which is after calibration.
            self.remote(m, f"mkdir -p {shlex.quote(CALIB_STATE.rsplit('/', 1)[0])} && "
                           f"printf '%s' {shlex.quote(json.dumps({event: tries}))} > {CALIB_STATE}", timeout=60)
        except self.RemoteError:
            pass

    def calibrate(self, m: dict, event: str, out: Callable[[str], None]) -> None:
        """Before a match on GPU `m`: the event's reference footage there, and its main camera
        calibrated (or tried as often as it's worth). Never raises for calibration trouble."""
        done = (m["pod_id"], event)
        if done in self.calibrated:
            return
        if done not in self.tries:
            self.tries[done] = self._load_tries(m, event)
        tries = self.tries[done]
        if not tries:
            for mk, key in reference_matches(self.stub_dir, event, known=self.known):
                try:
                    self.fetch(m, key, mk, f"{POD_FOOTAGE}/{mk}.mp4", out)
                except self.RemoteError as e:
                    out(f"calibration footage {mk}: {e}")
        deadline = self.clock() + CALIB_WAIT_S
        said = ""
        while self.clock() < deadline:
            try:
                st = self.statuses(m, event)
                what, cam = calibration_step(st, tries)
            except self.RemoteError as e:
                out(f"calibration check: {e}")
                what, cam, st = "wait", None, {}
            if what in ("start", "redo"):
                tries[cam] = tries.get(cam, 0) + 1
                self._save_tries(m, event, tries)
                out(f"calibrating {event} {cam} camera on the GPU (try {tries[cam]})")
                try:
                    self.start_calibration(m, event, cam)
                except self.RemoteError as e:
                    out(f"calibration start: {e}")
            elif what == "confirm":
                tries["confirm:" + cam] = 1
                self._save_tries(m, event, tries)
                try:
                    said_back = self.confirm_calibration(m, event, cam).strip()
                    out(f"confirmed {event} {cam} camera calibration on the GPU: {said_back[:160]}")
                except self.RemoteError as e:
                    out(f"calibration confirm: {e}")
                continue
            elif what == "done":
                bad = sorted(c for c, s in st.items() if s not in SETTLED)
                if "main" in bad:
                    out(f"calibration for {event}: the main camera didn't calibrate, so Parallax can't run "
                        f"this event's matches on this GPU")
                else:
                    out(f"calibration for {event}: " + (f"{', '.join(bad)} didn't calibrate; matches run without "
                                                         f"{'it' if len(bad) == 1 else 'them'}" if bad else "every camera ready"))
                self.calibrated.add(done)
                return
            elif said != json.dumps(st):
                said = json.dumps(st)
                out(f"waiting for {event} calibration: " + ", ".join(f"{c} {s}" for c, s in sorted(st.items())))
            self.sleep(CALIB_POLL_S)
        out(f"calibration for {event} is still going after {CALIB_WAIT_S // 60} min; running the match anyway")


def install(swarm: Any, cli: Any, stub_dir: Optional[Path] = None, proxy: Optional[str] = None) -> PodVideos:
    """Swaps Parallax's local download + upload for downloads on the GPUs (through `proxy` if given)."""
    def remote(m: dict, cmd: str, timeout: Optional[float] = None, stdin_path: Optional[str] = None) -> str:
        kw = {"stdin_path": stdin_path} if stdin_path else {}
        return swarm.remote(m, cmd, timeout=timeout or swarm.SSH_TIMEOUT_S, **kw)

    pods = PodVideos(remote=remote, ssh_base=cli.ssh_base, stub_dir=stub_dir or (cli.main_checkout() / "data" / "videos"),
                     transport_error=swarm.Transport, remote_error=swarm.RemoteError,
                     upload_timeout=getattr(swarm, "UPLOAD_TIMEOUT_S", 1800.0), proxy=proxy)
    local_upload = swarm.upload_video

    def downloader(video_key: str, out_path: Path) -> Path:
        stub = write_stub(video_key, Path(out_path))
        pods.stub_dir = stub.parent
        return stub

    def upload_video(m: dict, local: Path, remote_path: str, out, what: str = "video") -> bool:
        key = read_stub(local)
        if key is None:
            return local_upload(m, local, remote_path, out, what=what)
        mk = Path(local).stem
        found = MATCH_RE.match(mk)
        if what == "video" and found:
            pods.calibrate(m, found.group(1), out)
        return pods.fetch(m, key, mk, remote_path, out)

    def restub(item: dict) -> None:
        # A resumed run's matches may point at local videos that are gone (deleted to
        # free the disk, or never kept): download those on the GPU too.
        video, video_key = item.get("video"), item.get("video_key")
        if video and isinstance(video_key, str) and not Path(video).is_file():
            item["video"] = str(write_stub(video_key, Path(video)))

    process_item = getattr(swarm, "_process_item", None)

    def process(ctx: Any, m: dict, key: str) -> Any:
        items = (getattr(ctx, "run", None) or {}).get("items") or {}
        for mk, it in items.items():
            if isinstance(it, dict) and isinstance(it.get("video_key"), str):
                pods.known.setdefault(mk, it["video_key"])
        item = items.get(key)
        if isinstance(item, dict):
            restub(item)
        return process_item(ctx, m, key)

    swarm.default_downloader = downloader
    swarm.upload_video = upload_video
    if process_item is not None:
        swarm._process_item = process
    return pods


def main(argv: Optional[List[str]] = None) -> int:
    here = Path.cwd() / "deploy" / "runpod"
    if not (here / "runpod_cli.py").exists():
        print("run this from a Parallax checkout (no deploy/runpod/runpod_cli.py here)", file=sys.stderr)
        return 2
    try:
        proxy = video_proxy(os.environ.get(PROXY_ENV))
    except ValueError as e:
        print(e, file=sys.stderr)
        return 2
    sys.path.insert(0, str(here))
    import runpod_cli as cli  # noqa: E402
    import swarm  # noqa: E402
    pods = install(swarm, cli, proxy=proxy)
    if proxy:
        print(f"the GPUs download match videos through the proxy at {proxy_label(proxy)} ({PROXY_ENV})", flush=True)
    try:
        return cli.main(argv if argv is not None else sys.argv[1:])
    finally:
        pods.close()


if __name__ == "__main__":
    sys.exit(main())
