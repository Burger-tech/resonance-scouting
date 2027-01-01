"""Process lifetime and storage for one desktop setup. No shell command strings from form inputs."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import threading
import time

WINDOWS = sys.platform == 'win32'
DISTRO = 'Resonance-GPU'
DISTRO_NAME = re.compile(r'Resonance-GPU(?:-[0-9a-f]{12})?')
HIDDEN = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
BREAKAWAY = 0x01000000 if sys.platform == 'win32' else 0  # CREATE_BREAKAWAY_FROM_JOB


class SetupError(Exception):
    pass


class Cancelled(SetupError):
    pass


class Lock:
    """A file only one process can hold. The background program keeps one for as long as it runs, which is how we can tell."""

    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.file = open(path, 'a+b')

    def acquire(self) -> bool:
        try:
            if WINDOWS:
                import msvcrt
                self.file.seek(0)
                msvcrt.locking(self.file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except OSError:
            return False

    def release(self) -> None:
        if WINDOWS:
            import msvcrt
            self.file.seek(0)
            msvcrt.locking(self.file.fileno(), msvcrt.LK_UNLCK, 1)
        self.close()

    def close(self) -> None:
        self.file.close()


class SetupSession:
    """Track every setup subprocess, including the initial WSL installation."""
    def __init__(self):
        self.lock = threading.Lock()
        self.cancelled = threading.Event()
        self.distro = None  # Set once setup has selected the WSL instance it owns.
        self.child = None

    def check(self):
        if self.cancelled.is_set():
            raise Cancelled('Installation cancelled.')

    @contextmanager
    def process(self, cmd, **options):
        with self.lock:
            self.check()
            proc = subprocess.Popen(cmd, creationflags=HIDDEN, start_new_session=not WINDOWS, **options)
            self.child = proc
        try:
            with proc as child:
                yield child
        finally:
            with self.lock:
                self.child = None
        self.check()

    def cancel(self):
        """Called off the UI thread. Linux helpers run in their own process group."""
        self.cancelled.set()
        with self.lock:
            proc = self.child
        if not proc or proc.poll() is not None:
            return
        try:
            if WINDOWS:
                proc.terminate()  # the WSL distribution itself is stopped separately
                return
            os.killpg(proc.pid, signal.SIGTERM)
            end = time.monotonic() + 3
            while time.monotonic() < end:
                proc.poll()
                os.killpg(proc.pid, 0)
                time.sleep(0.1)
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


def run_hidden(cmd, env, *, script=None, timeout=60, session=None):
    session = session or SetupSession()
    with session.process(cmd, env=env, stdin=subprocess.PIPE if script else subprocess.DEVNULL,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
        try:
            output, error = proc.communicate(script, timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            raise
        return subprocess.CompletedProcess(cmd, proc.returncode, output, error)


def environment() -> dict[str, str]:
    # Do not let a PyInstaller library path or inherited CLI overrides change setup.
    env = {k: v for k, v in os.environ.items() if not k.startswith(('RESONANCE_', '_PYI_', 'LD_LIBRARY_PATH', 'SUDO_ASKPASS', 'BASH_ENV', 'WSLENV'))}
    if os.environ.get('LD_LIBRARY_PATH_ORIG'):
        env['LD_LIBRARY_PATH'] = os.environ['LD_LIBRARY_PATH_ORIG']
    env.update(PYINSTALLER_RESET_ENVIRONMENT='1', GIT_TERMINAL_PROMPT='0', WSL_UTF8='1')
    return env


@contextmanager
def keep_awake():
    """Prevent system sleep while Desktop is open, without keeping the display on."""
    if WINDOWS:
        import ctypes
        # The request belongs to the calling thread. Restore its previous flags on exit.
        continuous, system_required = 0x80000000, 0x00000001
        set_state = ctypes.windll.kernel32.SetThreadExecutionState
        set_state.argtypes = [ctypes.c_uint32]
        set_state.restype = ctypes.c_uint32
        previous = set_state(continuous | system_required)
        if not previous:
            action('Windows could not prevent automatic sleep.')
        try:
            yield
        finally:
            if previous:
                set_state(continuous | previous)
        return

    # cat sees EOF even if Desktop crashes. Never leave a sleep blocker behind.
    try:
        proc = subprocess.Popen(['systemd-inhibit', '--what=sleep', '--mode=block', '--who=Resonance Desktop',
                                 '--why=Keep the scouting runner available', 'cat'],
                                stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=environment())
    except OSError as e:
        action(f'Could not prevent automatic sleep: {e}')
        yield
        return

    def watch():
        if proc.wait():
            action('Could not prevent automatic sleep: systemd-inhibit failed.')

    # A denied request exits immediately. Report it without blocking the window.
    watcher = threading.Thread(target=watch, daemon=True)
    watcher.start()
    try:
        yield
    finally:
        proc.stdin.close()
        watcher.join(timeout=1)


def windows_dir():
    return Path(os.environ['SystemRoot']) / 'System32'


def running_distros(env):
    result = run_hidden([str(windows_dir() / 'wsl.exe'), '--list', '--running', '--quiet'], env, timeout=10)
    if result.returncode:
        # With nothing running, WSL prints a (localized) message and exits non-zero. Real errors do too,
        # with a "Wsl/..." code, and then listing every distribution fails as well.
        text = result.stdout.replace(b'\0', b'')
        if text.strip() and b'Wsl/' not in text and run_hidden(
                [str(windows_dir() / 'wsl.exe'), '--list', '--quiet'], env, timeout=10).returncode == 0:
            return set()
        raise SetupError('Windows could not list running WSL distributions.')
    return distro_names(result.stdout)


def distro_names(data):
    text = data.decode('utf-16', errors='replace') if data.startswith((b'\xff\xfe', b'\xfe\xff')) else data.replace(b'\0', b'').decode('utf-8-sig', errors='replace')
    return {line.strip().casefold() for line in text.splitlines()}


def stop_wsl(env, distro=DISTRO):
    """Never shut down the shared WSL VM or unregister a distribution."""
    wsl = windows_dir() / 'wsl.exe'
    if not wsl.exists() or distro.casefold() not in running_distros(env):
        return
    action(f'stopping {distro} (wsl --terminate)')
    run_hidden([str(wsl), '--terminate', distro], env, timeout=30)
    for _ in range(5):
        if distro.casefold() not in running_distros(env):
            return
        time.sleep(0.5)
    raise SetupError('Windows still reports Resonance-GPU running. Retry or restart Windows after saving your work.')


def fixed_drive(root):
    import ctypes
    return ctypes.windll.kernel32.GetDriveTypeW(str(root)) == 3  # DRIVE_FIXED


def windows_drives():
    """List usable local drives, skipping mapped shares and locked volumes."""
    if not WINDOWS:
        return []
    import ctypes
    mask = ctypes.windll.kernel32.GetLogicalDrives()
    drives = []
    for index, letter in enumerate('ABCDEFGHIJKLMNOPQRSTUVWXYZ'):
        root = Path(letter + ':\\')
        if mask & (1 << index) and fixed_drive(root):
            try:
                drives.append((root, shutil.disk_usage(root).free))
            except OSError:
                continue
    return drives


def registered_distro_dir(distro):
    """WSL can retain a registration after the disk or entire folder is gone."""
    if not WINDOWS:
        return None
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\CurrentVersion\Lxss') as registry:
            for index in range(winreg.QueryInfoKey(registry)[0]):
                try:
                    with winreg.OpenKey(registry, winreg.EnumKey(registry, index)) as key:
                        if winreg.QueryValueEx(key, 'DistributionName')[0].casefold() == distro.casefold():
                            return Path(winreg.QueryValueEx(key, 'BasePath')[0].removeprefix('\\\\?\\'))
                except OSError:
                    continue  # another distribution may be only partially registered
    except OSError:
        pass
    return None


def installed_distro_dir(distro=DISTRO):
    folder = registered_distro_dir(distro)
    try:
        return folder if folder and (folder / 'ext4.vhdx').is_file() else None
    except OSError:
        return None  # An inaccessible old drive must not block the folder picker.


def distro_entries():
    """Every registered distribution and its folder, whether or not the disk still exists."""
    if not WINDOWS:
        return {}
    import winreg
    found = {}
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\CurrentVersion\Lxss') as registry:
            for index in range(winreg.QueryInfoKey(registry)[0]):
                try:
                    with winreg.OpenKey(registry, winreg.EnumKey(registry, index)) as key:
                        found[winreg.QueryValueEx(key, 'DistributionName')[0]] = Path(
                            winreg.QueryValueEx(key, 'BasePath')[0].removeprefix('\\\\?\\'))
                except OSError:
                    continue
    except OSError:
        pass
    return found


def stale_distros():
    """Our own old entries whose disk is gone. An unplugged drive isn't proof of that."""
    current = Folders.load().distro
    stale = []
    for name, folder in distro_entries().items():
        try:
            gone = Path(folder.anchor).is_dir() and not (folder / 'ext4.vhdx').exists()
        except OSError:
            gone = False
        if DISTRO_NAME.fullmatch(name) and name != current and gone:
            stale.append(name)
    return stale


def remove_stale_distro(name, env):
    """The only thing this app ever unregisters: an entry with nothing left behind it."""
    if name not in stale_distros():
        raise SetupError('That entry is in use or its disk still exists, so it was left alone.')
    # If it was the default, WSL picks another by itself.
    run_hidden([str(windows_dir() / 'wsl.exe'), '--unregister', name], env, timeout=60)
    # WSL reports an error for the missing disk even when it removes the entry.
    if name in distro_entries():
        raise SetupError('Windows could not remove the old entry. Restart Windows and try again.')
    try:
        (Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs' / name).rmdir()  # only if empty
    except OSError:
        pass


def old_startup_file():
    """The keep-awake shortcut from the command-line installer, once its distribution is gone."""
    path = Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs/Startup/resonance-gpu-wsl.vbs' if WINDOWS else None
    try:
        script = path.read_text(encoding='ascii', errors='replace') if path else ''
    except OSError:
        return None
    target = re.search(r'Run "wsl\.exe -d (\S+) --exec /bin/sleep infinity"', script)
    if 'Written by connect-gpu.ps1' in script and target and target[1].casefold() not in map(str.casefold, distro_entries()):
        return path
    return None


def startup_enabled():
    return WINDOWS and startup_file().is_file()


def startup_file():
    return Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs/Startup/resonance-setup-wsl.vbs'


KEEP_ARGS = ['-u', 'resonance', '--exec', 'flock', '-n', '/home/resonance/.keep-alive', 'sleep', 'infinity']


def set_startup(enabled, distro=DISTRO):
    launcher = startup_file()
    script = f'CreateObject("WScript.Shell").Run "wsl.exe -d {DISTRO} {" ".join(KEEP_ARGS)}", 0, False\n'
    if launcher.exists() and DISTRO_NAME.sub(DISTRO, launcher.read_text(encoding='ascii', errors='replace')) != script:
        raise SetupError('The Startup shortcut has been customized. Review it in your Windows Startup folder.')
    if enabled:
        launcher.write_text(script.replace(DISTRO, distro), encoding='ascii')
    elif launcher.exists():
        launcher.unlink()


#: This app's own keep-alive. Without `-n` it waits for the lock while another client (the Startup
#: shortcut, a terminal, an agent) holds it, so it's still a WSL client when that one goes away.
HOLD_ARGS = ['-u', 'resonance', '--exec', 'flock', '/home/resonance/.keep-alive', 'sleep', 'infinity']
#: Ends keep-alives still waiting for the lock: they belong to app windows that have closed (only one runs
#: at a time). One that holds the lock has its `sleep` child and stays, so does the Startup shortcut's `-n` one.
STALE_KEEPERS = ('n=0; for p in $(pgrep -u resonance -f "$1"); do pgrep -P "$p" >/dev/null || '
                 '{ kill "$p" 2>/dev/null && n=$((n+1)); }; done; echo "$n"')
KEEPER_PATTERN = '^' + ' '.join(HOLD_ARGS[3:]).replace('.', '\\.') + '$'
_keepers: dict[str, subprocess.Popen] = {}
_keepers_lock = threading.Lock()


def keep_wsl(env, distro=DISTRO):
    """Keep our distribution running for as long as this app runs. Windows stops a distribution soon
    after its last wsl.exe client exits, whatever its services are doing. No Startup shortcut unless opted in."""
    with _keepers_lock:
        proc = _keepers.get(distro)
        if proc and proc.poll() is None:
            return
        if proc:
            action(f'keep-alive for {distro} exited with code {proc.returncode}')
        wsl = str(windows_dir() / 'wsl.exe')
        try:
            ended = run_hidden([wsl, '-d', distro, '--cd', '/', '-u', 'resonance', '--exec', 'sh', '-c', STALE_KEEPERS,
                                '-', KEEPER_PATTERN], env, timeout=15)
            count = ended.stdout.decode(errors='replace').strip()
            if ended.returncode == 0 and count not in ('', '0'):
                action(f'ended {count} keep-alive(s) left waiting by an earlier window')
        except (OSError, subprocess.SubprocessError):
            pass  # the new keep-alive matters more than tidying up
        cmd = [wsl, '-d', distro, '--cd', '/', *HOLD_ARGS]
        options = dict(env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       cwd=str(windows_dir()) if WINDOWS else None)
        group = getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
        try:
            # Out of the launcher's job object: closing the shell that started this app mustn't end it.
            _keepers[distro] = subprocess.Popen(cmd, creationflags=HIDDEN | group | BREAKAWAY, **options)
            how = 'started'
        except OSError:  # that job doesn't allow breaking away
            _keepers[distro] = subprocess.Popen(cmd, creationflags=HIDDEN | group, **options)
            how = 'started (inside the launcher\'s job)'
        action(f'keep-alive for {distro} {how}')


def kept(distro=DISTRO):
    """Is this app's keep-alive for the distribution still running?"""
    with _keepers_lock:
        proc = _keepers.get(distro)
        return bool(proc) and proc.poll() is None


def actions_file():
    return preferences_file().with_name('actions.log')


def action(message):
    """A dated line for every start, stop and keep-alive change, so an unexpected stop can be traced."""
    path = actions_file()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists() and path.stat().st_size > 256_000:
            path.replace(path.with_suffix('.log.1'))
        with path.open('a', encoding='utf-8') as f:
            f.write(f'{time.strftime("%Y-%m-%d %H:%M:%S %z")} [{os.getpid()}] {message}\n')
    except OSError:
        pass


def no_runner_file():
    """Our WSL distribution exists, but without a working runner: setup never finished, or it was disconnected."""
    return preferences_file().with_name('no-runner')


def preferences_file():
    base = Path(os.environ['LOCALAPPDATA']) if WINDOWS else Path.home() / '.config'
    return base / 'Resonance' / 'folders.json'


@dataclass(frozen=True)
class Folders:
    install: str = ''
    models: str = ''
    distro: str = DISTRO

    @classmethod
    def load(cls):
        try:
            saved = json.loads(preferences_file().read_text(encoding='utf-8'))
            if isinstance(saved, dict) and all(isinstance(saved.get(k), str) for k in ('install', 'models')):
                distro = saved.get('distro', DISTRO)
                if isinstance(distro, str) and DISTRO_NAME.fullmatch(distro):
                    return cls(saved['install'], saved['models'], distro)
        except (OSError, ValueError):
            pass
        if WINDOWS:
            return cls(str(Path(os.environ['LOCALAPPDATA']) / 'Resonance' / 'WSL'))
        return cls(str(Path.home() / 'parallax' / 'frc-vision-scorer'))

    def validate(self, existing=None, *, insights_only=False):
        for label, raw in [('installation', self.install), ('model', self.models)]:
            if not raw and label == 'model':
                continue  # use the existing default cache
            path = Path(raw)
            if (not path.is_absolute() or path.parent == path or any(ord(c) < 32 for c in raw)
                    or (WINDOWS and (not path.drive.endswith(':') or ':' in raw[2:]))):
                raise SetupError(f'Choose an absolute, local {label} folder, not a drive root.')
            if WINDOWS and label == 'installation' and path != existing:
                if ('..' in path.parts or not fixed_drive(path.anchor) or not fixed_drive(path.resolve().anchor)
                        or any(part.endswith((' ', '.')) or any(c in part for c in '<>"|?*') for part in path.parts[1:])):
                    raise SetupError('Choose a valid WSL folder on a fixed local drive.')
            if path.exists() and not path.is_dir():
                raise SetupError(f'The {label} location is a file, not a folder.')
            if label == 'installation' and path != existing and path.exists() and any(path.iterdir()):
                if WINDOWS or existing:
                    raise SetupError('Choose an empty folder for the WSL disk.')
                if insights_only and (path / '.venv-insights/pyvenv.cfg').is_file():
                    continue
                if not (path / 'deploy/runpod/runpod_cli.py').is_file() or not (path / '.git').is_dir():
                    raise SetupError('Choose an empty installation folder or an existing Parallax installation.')
        # Creating the cache inside an empty destination before a git clone or
        # WSL install would make the destination nonempty and break setup.
        if self.models and Path(self.models).resolve().is_relative_to(Path(self.install).resolve()):
            raise SetupError('Choose a model folder outside the installation folder, or leave it blank for the default cache.')

    def save(self):
        path = preferences_file()
        path.parent.mkdir(parents=True, exist_ok=True)
        saved = {'install': self.install, 'models': self.models}
        if self.distro != DISTRO:
            saved['distro'] = self.distro
        path.write_text(json.dumps(saved), encoding='utf-8')


def move_wsl_disk(source: Path, target: Path, env, progress):
    """Move only the dedicated WSL 2 disk. WSL owns both transfer and registration."""
    current = Folders.load()
    if installed_distro_dir(current.distro) != source or not (source / 'ext4.vhdx').is_file():
        raise SetupError('Cannot confirm the current Resonance-GPU disk. Reopen this app and check its location.')
    folders = Folders(str(target), current.models, current.distro)
    folders.validate(source)
    dest = target.resolve()
    if dest.is_relative_to(source.resolve()) or dest.parent == dest:
        raise SetupError('Choose a different folder outside the current WSL disk folder.')
    if folders.models and dest.is_relative_to(Path(folders.models).resolve()):
        raise SetupError('Choose a WSL disk folder outside the model cache.')
    # The destination may not exist yet. Query its nearest existing volume,
    # not just the drive letter (Windows also supports mounted folders).
    parent = dest
    while not parent.exists() and parent != parent.parent:
        parent = parent.parent
    if not parent.is_dir():
        raise SetupError('The destination drive or folder is unavailable.')
    disk = (source / 'ext4.vhdx').stat()
    if dest.drive != source.drive or parent.stat().st_dev != disk.st_dev:
        if shutil.disk_usage(parent).free < disk.st_size:
            raise SetupError(f'Not enough free space. Choose a drive with at least {disk.st_size / 2**30:.1f} GiB free.')

    progress('Stopping Resonance-GPU…')
    stop_wsl(env, current.distro)
    if installed_distro_dir(current.distro) != source:
        raise SetupError('The registered disk changed. Open this app again to check its location.')
    progress('Moving the WSL disk…')
    # Never time out or cancel a transfer, and never fall back to unregister/import.
    result = run_hidden([str(windows_dir() / 'wsl.exe'), '--manage', current.distro, '--move', str(target)], env, timeout=None)
    registered = registered_distro_dir(current.distro)
    if result.returncode:
        raise SetupError('WSL could not complete the move. Check folder permissions and update WSL in Microsoft Store. '
                         f'Currently registered folder: {registered or "unknown"}.')
    if registered != target or not (target / 'ext4.vhdx').is_file():
        raise SetupError('Could not verify the moved disk. Open this app again and check the registered folder before retrying. Do not delete either folder.')
    try:
        folders.save()
    except OSError:
        return 'The disk moved, but this app could not save your folder preferences.'
    return ''
