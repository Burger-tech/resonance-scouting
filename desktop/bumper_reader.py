"""Linux/WSL helper: turn Parallax's own bumper reader (FRC Judge) on or off. Run with python3 -I, as the Desktop user.

`status`, `on` or `off`. Prints one JSON line: {"reader": "on", "off" or null (none here), "pending": it applies
once Parallax restarts, "small": it runs in 4-bit}.
"""
import fcntl
import json
import os
from pathlib import Path
import sys
import tempfile

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))  # -I leaves this folder out
import upgrade_parallax as parallax  # noqa: E402

# Must match connect-gpu.sh, which keeps the choice when Set up runs again.
CHOICE = 'RESONANCE_BUMPER_READER='
# Parallax's start_judge.sh gives up at once without this environment, so the big model never loads. JEV_URL has to
# stay: without a reader address Parallax skips naming altogether, including the small digit reader that still works.
OFF = 'FRC_JUDGE_VENV=/nonexistent/bumper-reader-off'
# How Setup's run-parallax.sh starts it.
SERVER = b'\0'.join(b'-m uvicorn --app-dir web app:app --host 127.0.0.1 --port 8004'.split())
LOCAL = 'JEV_URL=http://127.0.0.1:8105/v1/systemone'


def saved(env):
    """'on', 'off', or None when this computer has no reader of its own (a Jev token, or insights only)."""
    try:
        lines = env.read_text().splitlines()
    except FileNotFoundError:
        return None
    if LOCAL not in lines:
        return None
    return 'off' if OFF in lines else 'on'


def running():
    """What the running Parallax was started with. None when it's stopped or can't be read. Looks at the process
    itself, because WSL sometimes hides the user's service manager while the services run on."""
    for process in Path('/proc').glob('[0-9]*'):
        try:
            if process.stat().st_uid == os.getuid() and SERVER in (process / 'cmdline').read_bytes():
                return 'off' if OFF.encode() in (process / 'environ').read_bytes().split(b'\0') else 'on'
        except OSError:
            continue  # it just ended
    return None


def status(env):
    reader = saved(env)
    live = running() if reader else None
    return {'reader': reader, 'pending': live not in (None, reader),
            'small': bool(reader) and 'FRC_JUDGE_4BIT=1' in env.read_text().splitlines()}


def save(env, choice):
    lines = [line for line in env.read_text().rstrip('\n').split('\n') if line != OFF and not line.startswith(CHOICE)]
    lines.append(CHOICE + choice)
    if choice == 'off':
        lines.append(OFF)  # last, so it wins over an environment someone chose themselves
    fd, staged = tempfile.mkstemp(dir=env.parent, prefix='.env-')  # only readable by this user: it holds keys
    try:
        with os.fdopen(fd, 'w') as f:
            f.write('\n'.join(lines) + '\n')
        os.replace(staged, env)
    except BaseException:
        os.unlink(staged)
        raise


def restart_if_idle(snapshot):
    """Never costs a match: during an event the choice waits for the next restart."""
    if not (parallax.service('is-active', parallax.RUNNER) and parallax.idle(snapshot)):
        return
    try:
        parallax.service('stop', parallax.RUNNER)  # no new match while we look again
        if parallax.idle(snapshot):
            parallax.service('stop', parallax.APP)
            parallax.start_app()
    finally:
        parallax.service('start', parallax.RUNNER)


def change(home, snapshot, choice):
    env = home / '.config/resonance-runner/env'
    target = home / '.local/share/resonance-runner'
    if env.is_symlink() or saved(env) is None:
        return status(env)
    with (target / '.update.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)  # an update replaces the same files
        save(env, choice)
        if status(env)['pending']:
            restart_if_idle(snapshot)
        return status(env)


if __name__ == '__main__':
    if os.geteuid() == 0:
        raise SystemExit('Run as the desktop user.')
    os.environ.setdefault('XDG_RUNTIME_DIR', f'/run/user/{os.getuid()}')
    home = Path.home()
    snapshot = Path(os.environ.get('XDG_STATE_HOME') or home / '.local/state') / 'resonance-runner/activity.json'
    if sys.argv[1:] == ['status']:
        print(json.dumps(status(home / '.config/resonance-runner/env')))
    elif sys.argv[1:] in (['on'], ['off']):
        print(json.dumps(change(home, snapshot, sys.argv[1])))
    else:
        raise SystemExit('Use status, on or off.')
