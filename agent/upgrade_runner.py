"""In-place upgrade for a desktop-managed user service. Runs inside Linux/WSL, never as root."""
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time


MODULES = ('resonance_agent.py', 'parallax_runner.py', 'insights.py', 'insights_llm.py')
WSL = '/mnt/c/Windows/System32/wsl.exe'


def version(value):
    if not re.fullmatch(r'[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}', value):
        raise ValueError('Invalid version')
    return tuple(map(int, value.split('.')))


def service(action):
    result = subprocess.run(['systemctl', '--user', action, 'resonance-runner.service'],
                            capture_output=True, timeout=120, check=action != 'is-active')
    return result.stdout.strip()


def idle(snapshot):
    try:
        doc = json.loads(snapshot.read_text())
        # With no team to talk to (a revoked key, no internet) there is no news of Parallax either,
        # but an idle runner has started nothing. Otherwise a runner with a bad key never updates.
        offline = doc['phase'] == 'idle' and 'sampledAt' in doc and doc['sampledAt'] is None
        return (-5 <= time.time() - doc['at'] / 1000 <= 45 and doc['phase'] in ('idle', 'error')
                and (doc.get('reachable') is True or offline) and not doc.get('job')
                and doc['insights']['state'] not in (None, 'running'))
    except (OSError, ValueError, KeyError, TypeError):
        return False


def silent(snapshot):
    """The runner writes every few seconds, so minutes without one mean it isn't running."""
    try:
        return time.time() - json.loads(snapshot.read_text())['at'] / 1000 > 180
    except FileNotFoundError:
        return True
    except (OSError, ValueError, KeyError, TypeError):
        return False


def restore_services():
    """WSL can start with the user's service manager running but its folder hidden under another
    mount, so systemctl --user can't reach it. Only in Setup's own distro, start both over."""
    distro = os.environ.get('WSL_DISTRO_NAME', '')
    if not re.fullmatch(r'Resonance-GPU(-[0-9a-f]{12})?', distro):
        return
    uid = os.getuid()
    subprocess.run([WSL, '-d', distro, '-u', 'root', '--cd', '/', '--exec', 'systemctl', 'restart',
                    f'user-runtime-dir@{uid}.service', f'user@{uid}.service'], capture_output=True, timeout=120)
    time.sleep(2)


def upgrade(bundle, home, snapshot):
    target = home / '.local/share/resonance-runner'
    unit = home / '.config/systemd/user/resonance-runner.service'
    launcher = target / 'run-runner.sh'
    if not (launcher.is_file() and unit.is_file() and (home / '.config/resonance-runner/env').is_file()):
        return 'missing'
    if (target.is_symlink() or unit.is_symlink() or launcher.is_symlink()
            or 'ExecStart=%h/.local/share/resonance-runner/run-runner.sh' not in unit.read_text().splitlines()
            or '--local-gpu' not in launcher.read_text()):
        return 'unmanaged'
    files = list(MODULES)
    if (target / 'wsl-gpu.ps1').exists():
        files.append('wsl-gpu.ps1')
    release = (bundle / 'VERSION').read_text().strip()
    wanted = version(release)
    with (target / '.update.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 'busy'
        marker = target / 'desktop-version'
        if marker.exists() and version(marker.read_text().strip()) > wanted:
            return 'newer'
        if any((target / f).is_symlink() or not (target / f).is_file() for f in files):
            return 'unmanaged'
        if all((bundle / f).read_bytes() == (target / f).read_bytes() for f in files):
            return 'current'
        state = service('is-active')
        if not state and (idle(snapshot) or silent(snapshot)):  # no answer at all, and no work to interrupt
            restore_services()
            state = service('is-active')
        if state not in (b'active', b'inactive', b'failed'):
            return 'busy'
        active = state == b'active'
        if active and not idle(snapshot):
            return 'busy'
        # Stage and syntax-check the complete set on the same filesystem first.
        with tempfile.TemporaryDirectory(dir=target, prefix='.update-') as temp:
            stage = Path(temp)
            for name in files:
                data = (bundle / name).read_bytes()
                if name.endswith('.py'):
                    compile(data, name, 'exec')
                (stage / name).write_bytes(data)
                shutil.copy2(target / name, stage / (name + '.previous'))
            (stage / 'desktop-version').write_text(release + '\n')
            if active:
                if not idle(snapshot):
                    return 'busy'
                service('stop')
            installed = []
            try:
                for name in files:
                    os.replace(stage / name, target / name)
                    installed.append(name)
                if active:
                    service('start')
                    time.sleep(2)
                    if service('is-active') != b'active':
                        raise RuntimeError('Runner did not stay active')
                os.replace(stage / 'desktop-version', marker)
            except Exception:
                for name in installed:
                    os.replace(stage / (name + '.previous'), target / name)
                if active:
                    service('restart')
                raise
    return 'updated' if active else 'stopped'


if __name__ == '__main__':
    if os.geteuid() == 0:
        raise SystemExit('Run as the desktop user.')
    os.environ.setdefault('XDG_RUNTIME_DIR', f'/run/user/{os.getuid()}')
    state = Path(os.environ.get('XDG_STATE_HOME') or Path.home() / '.local/state')
    print(upgrade(Path(__file__).resolve().parent, Path.home(), state / 'resonance-runner/activity.json'))
