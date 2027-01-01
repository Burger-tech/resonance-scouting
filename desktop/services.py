"""Start, stop, inspect and repair what this app installed. Every call may block: never use it on the UI thread."""
from __future__ import annotations

from email.utils import parsedate_to_datetime
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
import time

import background
import runtime
import updates
from activity import is_idle, runner_state, size
from runtime import (WINDOWS, Folders, SetupError, action, environment, installed_distro_dir, keep_wsl, kept,
                     no_runner_file, run_hidden, running_distros, set_startup, stale_distros, stop_wsl, windows_dir)

UNITS = ('resonance-runner.service', 'parallax-app.service')
#: Held while something talks to WSL. A status check that lands after a stop would start the distribution again.
wsl = threading.RLock()
#: Set by Stop and Disconnect here, so the keep-alive watch doesn't undo them.
stopped = threading.Event()
_USER = 'export XDG_RUNTIME_DIR="/run/user/$(id -u)"; exec "$@"'


def _linux(command, *, root=False, timeout=60):
    """Run one Linux command as the runner's user, inside our own distribution on Windows."""
    if WINDOWS:
        distro = Folders.load().distro
        prefix = [str(windows_dir() / 'wsl.exe'), '-d', distro, '--cd', '/', '-u', 'root' if root else 'resonance', '--exec']
        command = prefix + (list(command) if root else ['bash', '-c', _USER, '-', *command])
    with wsl:
        return run_hidden(list(command), environment(), timeout=timeout)


def runner_installed():
    if WINDOWS:
        return bool(installed_distro_dir(Folders.load().distro)) and not no_runner_file().exists()
    home = Path.home()
    return (home / '.local/share/resonance-runner/run-runner.sh').is_file() and (home / '.config/resonance-runner/env').is_file()


def distro_running():
    return not WINDOWS or Folders.load().distro.casefold() in running_distros(environment())


def user_services():
    """Can we reach the runner's service manager? WSL sometimes hides it (see connect-gpu.sh)."""
    return _linux(['systemctl', '--user', 'show-environment'], timeout=20).returncode == 0


def _user_id():
    user = _linux(['id', '-u', 'resonance'], root=True)
    uid = user.stdout.decode().strip()
    if user.returncode or not uid.isdigit():
        raise SetupError('The Linux side of the runner is incomplete. Press Install again under Settings → GPU runner. Finished downloads are kept.')
    return uid


def _restart_user_services():
    """WSL often mounts over /run/user after the services start: they run, but nothing can reach them."""
    uid = _user_id()
    for _ in range(3):
        _linux(['systemctl', 'restart', f'user-runtime-dir@{uid}.service', f'user@{uid}.service'], root=True, timeout=120)
        time.sleep(2)
        if user_services():
            return
    raise SetupError('Linux services still don’t answer. In PowerShell run “wsl --update”, then “wsl --shutdown”, and try again.')


def _await_user_services():
    """After a cold start. Running but out of reach never gets better by waiting."""
    lost, uid, end = 0, _user_id(), time.monotonic() + 40
    while not user_services():
        up = _linux(['systemctl', 'is-active', '--quiet', f'user@{uid}.service'], root=True, timeout=20).returncode == 0
        lost = lost + 1 if up else 0
        if lost >= 3 or time.monotonic() > end:
            _restart_user_services()
            return
        time.sleep(1)


def repair():
    """Start the user's service manager over. This also restarts the runner."""
    if WINDOWS and distro_running() and not user_services():
        _restart_user_services()
    restart_runner()


def runner_active():
    return _linux(['systemctl', '--user', 'is-active', '--quiet', UNITS[0]], timeout=10).returncode == 0


def change_startup(enabled):
    set_startup(enabled, Folders.load().distro)


def _expect_active():
    if not runner_active():
        raise SetupError('The runner didn’t start. Check the runner log under Help.')


def start_runner():
    action('Start')
    stopped.clear()
    if WINDOWS:
        with wsl:
            keep_wsl(environment(), Folders.load().distro)
        _await_user_services()
    _linux(['systemctl', '--user', 'start', UNITS[0]], timeout=120)
    _expect_active()


def reconnect_runner(distro):
    """Recheck the exact installation just before booting. Never restart a live match on a stale reading."""
    with wsl:
        if (not WINDOWS or stopped.is_set() or Folders.load().distro != distro
                or not runner_installed() or distro_running()):
            return
        action(f'{distro} went away while the runner was active; reconnecting')
        start_runner()


def stop_runner():
    """On Windows this also frees the memory our own WSL distribution uses. Others keep running."""
    action('Stop')
    stopped.set()
    if WINDOWS:
        with wsl:
            stop_wsl(environment(), Folders.load().distro)
        return
    _linux(['systemctl', '--user', 'stop', *UNITS], timeout=120)
    if runner_active():
        raise SetupError('The runner is still stopping. Try again in a few seconds.')


def restart_runner():
    action('Restart')
    stopped.clear()
    if WINDOWS and not distro_running():
        start_runner()
        return
    if WINDOWS:
        # Something else may have started WSL. Windows stops it, and the runner, soon after that ends.
        with wsl:
            keep_wsl(environment(), Folders.load().distro)
        if not user_services():
            _restart_user_services()
    _linux(['systemctl', '--user', 'reset-failed', *UNITS])
    _linux(['systemctl', '--user', 'try-restart', UNITS[1]], timeout=120)
    _linux(['systemctl', '--user', 'restart', UNITS[0]], timeout=120)
    _expect_active()


def disconnect_runner():
    """Stop it for good and delete the saved keys. Downloads stay, so setting up again is quick."""
    action('Disconnect')
    if WINDOWS:
        start_runner_host()
    _linux(['systemctl', '--user', 'disable', '--now', *UNITS], timeout=120)
    removed = _linux(['bash', '-c', 'rm -f -- "$HOME/.config/resonance-runner/env" && test ! -e "$HOME/.config/resonance-runner/env"'])
    if removed.returncode:
        raise SetupError('Could not remove the saved connection. Check the runner’s folder permissions.')
    if WINDOWS:
        no_runner_file().touch()
        set_startup(False)
        stop_runner()


def start_runner_host():
    with wsl:
        # Even when it's already running: whatever started it may exit, and Windows then stops it.
        keep_wsl(environment(), Folders.load().distro)
    _await_user_services()


def watch_keep_alive():
    """Called by the status loop. If our keep-alive exited while the distribution still runs and nobody
    pressed Stop here, start another before Windows stops the distribution. Never boots a stopped one."""
    if not WINDOWS or stopped.is_set() or not runner_installed():
        return
    distro = Folders.load().distro
    if kept(distro) or not wsl.acquire(blocking=False):
        return  # whoever holds the lock runs a wsl.exe of its own, e.g. a minutes-long upgrade
    try:
        if not stopped.is_set() and distro_running():
            keep_wsl(environment(), distro)
    finally:
        wsl.release()


# --- Logs --------------------------------------------------------------------

SECRETS = (
    (re.compile(r'\b(rsa_[0-9a-f]{4})[\w-]+'), r'\1…'),
    (re.compile(r'\b(sk-|hf_|jev_|ghp_|rpa_)[\w-]{6,}'), r'\1…'),
    (re.compile(r'\beyJ[\w-]+\.[\w-]+(\.[\w-]+)?'), '[token]'),
    (re.compile(r'(://)[^/\s@]+@'), r'\1…@'),
    (re.compile(r'(?i)\b(bearer|basic)\s+[\w.+/=-]{8,}'), r'\1 …'),
    (re.compile(r'(?i)\b([\w-]*(?:password|token|api[_-]?key|secret))(["\']?\s*[:=]\s*["\']?)(?!…)[^\s"\',;]{4,}'), r'\1\2…'),
    (re.compile(r'[\w.+-]+@[\w-]+\.[\w.-]+'), '[email]'),
    # Every way parallax_runner.py and background.py log who pressed something, or this computer's name.
    (re.compile(r'\b((?:Started|Stopped) by )[^\n]+?(?=\.?$)', re.M), r'\1[name]'),
    (re.compile(r'(Ignored a Start from )[^\n]+?(?= that was sent)'), r'\1[name]'),
    (re.compile(r'( for up to \S+ h \()[^\n]+(?=\)$)', re.M), r'\1[name]'),
    (re.compile(r'(\bstarted as )[^\n]+'), r'\1[name]'),
    (re.compile(r"(\b(?:parallax-runner|resonance-agent) \S+: ')[^\n]+(?=' → )"), r'\1[name]'),
    # Database errors name the document, and its ID is made from the computer's name.
    (re.compile(r"\b((?:couldn't read|couldn't remove|reading|writing|deleting|listing) (?:runner|gpu)-)[\w-]+"), r'\1[name]'),
    # journalctl puts the computer's name after the time.
    (re.compile(r'^(\d{4}-\d\d-\d\dT\S+) \S+ (?=[\w.@-]+(?:\[\d+\])?: )', re.M), r'\1 '),
)


def redact(text):
    """Logs get pasted into chats. Keys, passwords, tokens, email addresses and people's names don't belong there."""
    for pattern, replacement in SECRETS:
        text = pattern.sub(replacement, text)
    return text


def log(source, lines=400):
    if source == 'actions':
        try:
            data = runtime.actions_file().read_bytes()[-100_000:]
        except OSError:
            return 'Nothing logged yet.'
    elif source == 'account':
        try:
            data = (background.home() / 'log.txt').read_bytes()[-200_000:]
        except OSError:
            return 'Nothing logged yet.'
    else:
        if not runner_installed():
            return 'The GPU runner isn’t set up on this computer.'
        unit = UNITS[0] if source == 'runner' else UNITS[1]
        tail = ['-n', str(lines), '--no-pager', '-o', 'short-iso']
        with wsl:  # a Stop can't land between the check and the read, which would boot it again
            if not distro_running():
                return 'The runner is stopped. Start it to read its log.'
            # As root on WSL: it works even when the user's own services can't be reached.
            result = (_linux(['journalctl', '_SYSTEMD_USER_UNIT=' + unit, *tail], root=True) if WINDOWS
                      else _linux(['journalctl', '--user', '-u', unit, *tail]))
        data = result.stdout
    text = data.decode('utf-8', errors='replace').strip()
    return redact('\n'.join(text.splitlines()[-lines:])) or 'Nothing logged yet.'


# --- This computer -----------------------------------------------------------

def graphics():
    """[(name, 'nvidia' or 'amd')], best guess first. Integrated AMD graphics can't run the models."""
    names = []
    if WINDOWS:
        shell = windows_dir() / 'WindowsPowerShell/v1.0/powershell.exe'
        try:
            result = run_hidden([str(shell), '-NoProfile', '-NonInteractive', '-Command',
                                 '(Get-CimInstance Win32_VideoController).Name'], environment(), timeout=20)
            names = result.stdout.decode('utf-8', errors='replace').splitlines()
        except (OSError, subprocess.SubprocessError):
            pass
    else:
        for device in Path('/sys/bus/pci/devices').glob('*'):
            try:
                if (device / 'class').read_text().startswith('0x03'):
                    names.append({'0x10de': 'NVIDIA graphics', '0x1002': 'AMD Radeon RX graphics'}.get((device / 'vendor').read_text().strip(), ''))
            except OSError:
                continue
    cards = [(n.strip(), 'nvidia') for n in names if 'NVIDIA' in n]
    return cards + [(n.strip(), 'amd') for n in names if re.search(r'Radeon.*\b(RX|PRO|AI)\b', n)]


def checks(read_activity):
    """Yield (name, tone, detail, fix) one at a time. `fix` names a button, or is ''."""
    try:
        with updates.request('VERSION') as response:
            date = response.headers.get('Date')
        skew = abs(time.time() - parsedate_to_datetime(date).timestamp()) if date else 0
        yield 'Internet', 'ok', 'The Resonance site answers.', ''
        if skew > 30:
            yield 'Clock', 'warn', f'This computer’s clock is {skew:.0f} seconds off. Turn on automatic time, or statuses look out of date.', ''
    except Exception:
        yield 'Internet', 'bad', 'Can’t reach the Resonance site. Check the network, or a school firewall.', ''
    if WINDOWS and (stale := stale_distros()):
        yield 'Old WSL entries', 'warn', f'{", ".join(stale)}: the disk is gone. Safe to remove.', 'stale'
    if runner_installed():
        yield from _runner_checks(read_activity)
    if background.installed():
        title, detail = background.local_status(time.time())
        tone = {'Stopped': 'warn', 'Connecting': 'busy', 'Offline': 'bad', 'Needs attention': 'bad'}.get(title, 'ok')
        yield 'AI account', tone, f'{title}. {detail}'.replace('\n', ' '), 'account' if title == 'Stopped' else ''


def _runner_checks(read_activity):
    try:
        folder = installed_distro_dir(Folders.load().distro) if WINDOWS else Path.home()
        free = shutil.disk_usage(folder).free
        yield 'Disk space', 'ok' if free > 10 * 2**30 else 'warn', f'{size(free)} free on {folder.anchor if WINDOWS else "your home drive"}.', ''
    except OSError:
        yield 'Disk space', 'bad', 'Can’t read the runner’s drive.', ''
    try:
        with wsl:  # a Stop can't land between the check and the reads, which would boot it again
            running = distro_running()
            answers = running and user_services()
            doc, now = (read_activity(), time.time() * 1000) if answers else (None, 0)
        if not running:
            yield 'GPU runner', 'warn', 'Stopped. WSL isn’t running it.', 'start'
            return
        if not answers:
            yield 'Linux services', 'bad', 'The runner’s services don’t answer. Repairing restarts the runner.', 'repair'
            return
        yield 'Linux services', 'ok', 'Running.', ''
    except (SetupError, OSError, ValueError, subprocess.SubprocessError):
        yield 'GPU runner', 'bad', 'Its status can’t be read. Repairing restarts the runner.', 'repair'
        return
    word, tone = runner_state(doc, now)
    if word in ('Stopped', 'Not reporting'):
        yield 'GPU runner', 'bad', f'{word}. Repairing restarts it.', 'repair'
        return
    if 'sampledAt' in doc and doc['sampledAt'] is None:
        yield ('GPU runner', tone, word + '. Check the internet connection. If that’s fine, its connection key may have been revoked: '
               'create a new one on the website under Settings → AI insights, then enter it here.', 'connection')
        return  # no readings to judge the graphics card by
    yield 'GPU runner', tone, word + '.', '' if tone != 'bad' or not is_idle(doc) else 'repair'
    cards = (doc.get('metrics') or {}).get('gpus') or []
    if cards:
        yield 'Graphics card', 'ok', ', '.join(str(c.get('name') or 'GPU')[:64] for c in cards), ''
    else:
        yield 'Graphics card', 'warn', 'No GPU readings. Check the graphics driver.', ''


def report(version, results, logs):
    """One file for asking for help. Everything in it has been through redact()."""
    lines = [f'Resonance Desktop {version}', f'{"Windows" if WINDOWS else "Linux"} · {time.strftime("%Y-%m-%d %H:%M %z")}', '']
    lines += [f'[{tone}] {name}: {detail}' for name, tone, detail, _ in results]
    for name, text in logs:
        lines += ['', f'--- {name} ---', text]
    return redact('\n'.join(lines)) + '\n'


def account_startup_enabled():
    if WINDOWS:
        return bool(background.startup_command())
    try:
        return run_hidden(['systemctl', '--user', 'is-enabled', '--quiet', background.UNIT], environment(), timeout=10).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def uninstall():
    """Called by the Windows uninstaller. Nothing of ours should keep running or keep a sign-in afterwards."""
    if background.installed():
        background.disconnect()
    if WINDOWS:
        try:
            set_startup(False)
        except SetupError:
            pass  # someone's own version of that file
        if runner_installed():
            stop_runner()


def open_folder(path):
    if WINDOWS:
        os.startfile(path)
    else:
        subprocess.Popen(['xdg-open', str(path)], env=environment(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
