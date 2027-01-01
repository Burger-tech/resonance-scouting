"""In-place upgrade for a desktop-managed user service. Runs inside Linux/WSL, never as root."""
import fcntl
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time


MODULES = ('resonance_agent.py', 'parallax_runner.py', 'insights.py', 'insights_llm.py')
#: Came later, so an older install doesn't have them yet.
ADDED = ('fvs_engine.py',)
WSL = '/mnt/c/Windows/System32/wsl.exe'
SERIAL_LOAD = b'export HF_DEACTIVATE_ASYNC_LOAD="${HF_DEACTIVATE_ASYNC_LOAD:-1}"\n'


def version(value):
    if not re.fullmatch(r'[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}', value):
        raise ValueError('Invalid version')
    return tuple(map(int, value.split('.')))


def service(action, unit='resonance-runner.service'):
    result = subprocess.run(['systemctl', '--user', action, unit],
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


def serial_reader_launcher(app, env):
    """Migrate only connect-gpu.sh's original AMD WSL local-reader launcher, not custom scripts."""
    if app.is_symlink() or not app.is_file():
        return None
    config = env.read_bytes().splitlines()
    if b'HSA_ENABLE_DXG_DETECTION=1' not in config or b'JEV_URL=http://127.0.0.1:8105/v1/systemone' not in config:
        return None
    lines = app.read_bytes().splitlines(keepends=True)
    if (len(lines) != 3 or lines[0] != b'#!/usr/bin/env bash\n' or not lines[1].startswith(b'cd -- ')
            or lines[2] != b'exec .venv/bin/python -m uvicorn --app-dir web app:app --host 127.0.0.1 --port 8004\n'):
        return None
    lines.insert(2, SERIAL_LOAD)
    return b''.join(lines)


def reader_needs_restart(unit, app, launcher_update):
    """2.1.7 could install the launcher without reloading the running Parallax process."""
    if (not unit.is_file() or unit.is_symlink() or not app.is_file() or app.is_symlink()
            or 'ExecStart=%h/.local/share/resonance-runner/run-parallax.sh' not in unit.read_text().splitlines()
            or (launcher_update is None and SERIAL_LOAD not in app.read_bytes().splitlines(keepends=True))):
        return False
    result = subprocess.run(['systemctl', '--user', 'show', unit.name, '-p', 'MainPID', '--value'],
                            capture_output=True, timeout=15)
    if not result.stdout.strip().isdigit():
        return None  # the runner's service manager may need recovery first
    pid = int(result.stdout)
    if pid <= 0:
        return False  # never start a stopped service for an update
    env = Path(f'/proc/{pid}/environ').read_bytes().split(b'\0')
    return not any(item.startswith(b'HF_DEACTIVATE_ASYNC_LOAD=') for item in env)


def surviving_unit(unit):
    """An older Setup's Parallax service, changed so Parallax outlives a child that ran out of memory."""
    if unit.is_symlink() or not unit.is_file():
        return None
    lines = unit.read_text().splitlines()
    if ('ExecStart=%h/.local/share/resonance-runner/run-parallax.sh' not in lines or lines.count('Restart=always') != 1
            or any(line.startswith('OOMPolicy=') for line in lines)):
        return None
    lines.insert(lines.index('Restart=always'), 'OOMPolicy=continue')
    return '\n'.join(lines) + '\n'


def reload_units():
    """Enough for OOMPolicy: a running service picks it up without a restart."""
    subprocess.run(['systemctl', '--user', 'daemon-reload'], capture_output=True, timeout=120, check=True)


def parallax_idle():
    """The heartbeat can be old or offline. Ask the managed app itself before restarting it."""
    conn = http.client.HTTPConnection('127.0.0.1', 8004, timeout=3)
    try:
        conn.request('GET', '/api/job/active')
        response = conn.getresponse()
        return response.status == 200 and json.loads(response.read(65536)) == {'job_id': None}
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        conn.close()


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
        if marker.is_symlink():
            return 'unmanaged'
        installed_version = version(marker.read_text().strip()) if marker.exists() else None
        if installed_version and installed_version > wanted:
            return 'newer'
        if (any((target / f).is_symlink() or not (target / f).is_file() for f in files)
                or any((target / f).is_symlink() or ((target / f).exists() and not (target / f).is_file()) for f in ADDED)):
            return 'unmanaged'
        files += ADDED
        app = target / 'run-parallax.sh'
        launcher_update = serial_reader_launcher(app, home / '.config/resonance-runner/env')
        app_unit = unit.with_name('parallax-app.service')
        reload_app = reader_needs_restart(app_unit, app, launcher_update)
        unit_update = surviving_unit(app_unit)
        if (reload_app is False and launcher_update is None and unit_update is None
                and all((target / f).exists() and (bundle / f).read_bytes() == (target / f).read_bytes() for f in files)):
            # Desktop releases can ship identical modules. Still record the verified version
            # so the next older installer cannot downgrade this runner.
            if installed_version != wanted:
                with tempfile.TemporaryDirectory(dir=target, prefix='.update-') as temp:
                    staged = Path(temp) / marker.name
                    staged.write_text(release + '\n')
                    os.replace(staged, marker)
            return 'current'
        state = service('is-active')
        if not state and (idle(snapshot) or silent(snapshot)):  # no answer at all, and no work to interrupt
            restore_services()
            state = service('is-active')
        if state not in (b'active', b'inactive', b'failed'):
            return 'busy'
        if reload_app is None:
            reload_app = reader_needs_restart(app_unit, app, launcher_update)
            if reload_app is None:
                return 'busy'
        active = state == b'active'
        if active and (not idle(snapshot) or (reload_app and not parallax_idle())):
            return 'busy'
        # Stage and syntax-check the complete set on the same filesystem first.
        with tempfile.TemporaryDirectory(dir=target, prefix='.update-') as temp:
            stage = Path(temp)
            for name in files:
                data = (bundle / name).read_bytes()
                if name.endswith('.py'):
                    compile(data, name, 'exec')
                (stage / name).write_bytes(data)
                if (target / name).exists():
                    shutil.copy2(target / name, stage / (name + '.previous'))
            if launcher_update is not None:
                (stage / app.name).write_bytes(launcher_update)
                shutil.copymode(app, stage / app.name)
                shutil.copy2(app, stage / (app.name + '.previous'))
                files.append(app.name)
            if unit_update is not None:
                (stage / app_unit.name).write_text(unit_update)
                shutil.copymode(app_unit, stage / app_unit.name)
                shutil.copy2(app_unit, stage / (app_unit.name + '.previous'))
            (stage / 'desktop-version').write_text(release + '\n')
            if active:
                if not idle(snapshot):
                    return 'busy'
                service('stop')
            installed, unit_installed = [], False
            try:
                # No new dispatch while the runner is stopped. Check again in case a
                # match started between the last snapshot and stopping the runner.
                if active and reload_app and not parallax_idle():
                    service('start')
                    return 'busy'
                for name in files:
                    os.replace(stage / name, target / name)
                    installed.append(name)
                if unit_update is not None:
                    shutil.move(stage / app_unit.name, app_unit)
                    unit_installed = True
                    reload_units()
                if active:
                    if reload_app:
                        service('try-restart', app_unit.name)
                    service('start')
                    time.sleep(2)
                    if reload_app and service('is-active', app_unit.name) != b'active':
                        raise RuntimeError('Parallax did not stay active')
                    if service('is-active') != b'active':
                        raise RuntimeError('Runner did not stay active')
                os.replace(stage / 'desktop-version', marker)
            except Exception:
                for name in installed:
                    if (stage / (name + '.previous')).exists():
                        os.replace(stage / (name + '.previous'), target / name)
                    else:
                        (target / name).unlink()
                if unit_installed:
                    shutil.move(stage / (app_unit.name + '.previous'), app_unit)
                    try:
                        reload_units()
                    except (OSError, subprocess.SubprocessError):
                        pass  # the old file is back; it loads with the next reload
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
