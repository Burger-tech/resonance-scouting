"""Packaged Linux/WSL entry point. Run with python3 -I, as the Desktop user."""
import fcntl
import http.client
import json
import os
from pathlib import Path
import runpy
import shlex
import subprocess
import time
from urllib.parse import urlencode

# Advance only to a reviewed, merged commit compatible with the installed GPU environments.
REVISION = 'e41e05e36a6fce687f61fcff3b817f8394d50a8f'
ORIGIN = 'https://github.com/Burger-tech/frc-vision-scorer.git'
APP = 'parallax-app.service'
RUNNER = 'resonance-runner.service'


def managed_checkout(home, target):
    """Recognize Setup's two launchers without sourcing shell code or reading keys."""
    unit = home / '.config/systemd/user' / APP
    app = target / 'run-parallax.sh'
    runner = target / 'run-runner.sh'
    if any(f.is_symlink() or not f.is_file() for f in (unit, app, runner, target / 'desktop-version')):
        return None
    if 'ExecStart=%h/.local/share/resonance-runner/run-parallax.sh' not in unit.read_text().splitlines():
        return None
    lines = app.read_text().splitlines()
    if (len(lines) not in (3, 4) or lines[0] != '#!/usr/bin/env bash'
            or (len(lines) == 4 and lines[2] != 'export HF_DEACTIVATE_ASYNC_LOAD="${HF_DEACTIVATE_ASYNC_LOAD:-1}"')
            or lines[-1] != 'exec .venv/bin/python -m uvicorn --app-dir web app:app --host 127.0.0.1 --port 8004'):
        return None
    try:
        cd = shlex.split(lines[1])
        args = shlex.split(runner.read_text().splitlines()[-1])
    except (ValueError, IndexError):
        return None
    if (len(cd) != 6 or cd[:2] != ['cd', '--'] or cd[3:] != ['||', 'exit', '1']
            or args[:5] != ['exec', 'python3', str(target / 'parallax_runner.py'), '--parallax-dir', cd[2]]
            or '--local-gpu' not in args or '--insights-only' in args):
        return None
    repo = Path(cd[2])
    if (repo.is_absolute() and not repo.is_symlink() and (repo / '.git').is_dir()
            and not (repo / '.git').is_symlink() and (repo / '.venv/bin/python').is_file()):
        return repo
    return None


def git(repo, *args, check=True):
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    env.update(GIT_TERMINAL_PROMPT='0', GIT_LFS_SKIP_SMUDGE='1', GIT_NO_REPLACE_OBJECTS='1')
    return subprocess.run(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', *args],
                          cwd=repo, env=env, capture_output=True, timeout=90, check=check)


def clean_main(repo, old):
    # No stash, forced checkout, or cleaning untracked event files. Also refuse
    # in-progress operations even if their index temporarily looks clean.
    return (git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.strip() == b'main'
            and git(repo, 'rev-parse', 'HEAD').stdout.decode().strip() == old
            and not any((repo / '.git' / n).exists() for n in
                        ('MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'rebase-apply', 'rebase-merge'))
            and git(repo, 'status', '--porcelain', '--untracked-files=no').stdout in
            (b'', b' D web/uploads/.gitkeep\n'))  # Parallax can clear the uploads directory


def code_only(repo, old):
    paths = git(repo, 'diff', '--no-renames', '--name-status', '-z', old, REVISION).stdout.split(b'\0')
    for change, path in zip(paths[::2], paths[1::2]):
        if path.startswith((b'web/uploads/', b'web/replays/', b'web/logs/')):
            return False
        if not (path.endswith(b'.md') or (path.startswith((b'web/', b'tests/', b'deploy/runpod/'))
                                         and path.endswith((b'.py', b'.js', b'.css', b'.html')))):
            return False
        if change == b'A' and os.path.lexists(repo / os.fsdecode(path)):
            return False  # including ignored files at a new destination
    return True


def service(action, unit):
    result = subprocess.run(['systemctl', '--user', action, unit], capture_output=True, timeout=120,
                            check=action != 'is-active')
    return result.stdout.strip() == b'active'


def api(path):
    # Never proxy local activity data or follow redirects.
    conn = http.client.HTTPConnection('127.0.0.1', 8004, timeout=3)
    try:
        conn.request('GET', '/api/' + path)
        response = conn.getresponse()
        if response.status == 200:
            data = json.loads(response.read(65536))
            if isinstance(data, dict):
                return data
    except (OSError, ValueError, http.client.HTTPException):
        pass
    finally:
        conn.close()
    return {}


def idle(snapshot):
    # On full installs insightsOnly can mean a hybrid assignment, not active work.
    try:
        doc = json.loads(snapshot.read_text())
        if not (-5 <= time.time() - doc['at'] / 1000 <= 45 and doc['phase'] in ('idle', 'error')
                and doc.get('reachable') is True and not doc.get('step') and not doc.get('job')
                and doc['insights']['state'] not in (None, 'running')):
            return False
    except (OSError, KeyError, TypeError, ValueError):
        return False
    status = api('status')
    if status.get('status') != 'ready' or api('job/active') != {'job_id': None}:
        return False
    event = status.get('event_key')
    if event and api('calibration/auto/status?' + urlencode({'event': event})).get('running') is not False:
        return False
    return True


def start_app():
    service('start', APP)
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        if not service('is-active', APP):
            break
        if api('status').get('status') == 'ready' and 'job_id' in api('job/active'):
            return
        time.sleep(1)
    raise RuntimeError('Parallax did not become ready')


def apply(repo, old, snapshot):
    # Freeze dispatch, then check once more for work arriving during the fetch.
    try:
        service('stop', RUNNER)
        if not service('is-active', APP) or not clean_main(repo, old) or not idle(snapshot):
            return 'parallax-busy'
        try:
            service('stop', APP)
            git(repo, 'merge', '--ff-only', '--no-overwrite-ignore', '--no-autostash', '--no-edit', REVISION)
            start_app()
        except (OSError, RuntimeError, subprocess.SubprocessError):
            # Do not discard edits, even if someone changed the checkout during startup.
            if clean_main(repo, REVISION):
                service('stop', APP)
                git(repo, 'reset', '--keep', old)
            elif not clean_main(repo, old):
                raise RuntimeError('Checkout changed during update')
            start_app()
            return 'parallax-rollback'
        return 'parallax-updated'
    finally:
        service('start', RUNNER)
        if not service('is-active', RUNNER):
            raise RuntimeError('Runner did not restart')


def upgrade(home, snapshot, runner_state):
    if runner_state not in ('current', 'updated'):
        return runner_state
    target = home / '.local/share/resonance-runner'
    repo = managed_checkout(home, target)
    if repo is None:
        return runner_state
    with (target / '.update.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 'parallax-busy'
        if git(repo, 'remote', 'get-url', 'origin', check=False).stdout.strip() != ORIGIN.encode():
            return 'parallax-custom'
        old = git(repo, 'rev-parse', 'HEAD').stdout.decode().strip()
        # A fresh clone may already be ahead. A missing pin falls through to the idle-only fetch.
        if old == REVISION or not git(repo, 'merge-base', '--is-ancestor', REVISION, old, check=False).returncode:
            return runner_state
        if not service('is-active', RUNNER):
            return runner_state  # Start and Restart check again; don't poll a stopped runner.
        if not service('is-active', APP) or not idle(snapshot):
            return 'parallax-busy'
        if not clean_main(repo, old):
            return 'parallax-custom'
        if git(repo, 'cat-file', '-e', REVISION + '^{commit}', check=False).returncode:
            git(repo, 'fetch', '--no-tags', '--no-recurse-submodules', ORIGIN, REVISION)
        if git(repo, 'merge-base', '--is-ancestor', old, REVISION, check=False).returncode:
            return 'parallax-custom'
        if not code_only(repo, old):
            return 'parallax-setup'
        if not service('is-active', RUNNER):
            return runner_state
        if not (clean_main(repo, old) and service('is-active', APP) and idle(snapshot)):
            return 'parallax-busy'
        return apply(repo, old, snapshot)


if __name__ == '__main__':
    if os.geteuid() == 0:
        raise SystemExit('Run as the desktop user.')
    os.environ.setdefault('XDG_RUNTIME_DIR', f'/run/user/{os.getuid()}')
    bundle = Path(__file__).resolve().parent
    home = Path.home()
    snapshot = Path(os.environ.get('XDG_STATE_HOME') or home / '.local/state') / 'resonance-runner/activity.json'
    runner = runpy.run_path(str(bundle / 'upgrade_runner.py'))
    state = runner['upgrade'](bundle, home, snapshot)
    print(upgrade(home, snapshot, state))
