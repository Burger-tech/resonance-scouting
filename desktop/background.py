"""The background program for insights with an account: install, start, stop and run it.

It's a copy of this app started with --background, so it needs no Python, WSL or GPU. It reuses the
agent's own code for the team database, prompts and checks.
"""
from __future__ import annotations

from datetime import datetime
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time

from accounts import (KEEP_SIGNED_IN_S, ChatGPT, LimitReached, SignInNeeded, ask_chatgpt, ask_claude, find_claude, new_host_id,
                      read_json, sign_out, write_private)
from runtime import HIDDEN, WINDOWS, SetupError, environment, preferences_file, run_hidden
from insights import Busy
import insights_api as api
import resonance_agent as ra
import updates

UNIT = 'resonance-insights.service'
RUN_KEY, RUN_NAME = r'Software\Microsoft\Windows\CurrentVersion\Run', 'Resonance AI insights'
SOURCES = {'chatgpt': 'openai', 'claude': 'anthropic', 'openai': 'openai', 'anthropic': 'anthropic'}
#: What the website calls Parallax on the team's own GPU with an account for rankings.
SPLIT = 'Parallax on our own GPU + ChatGPT or Claude account'
LIMIT_S = 3600
LOG_LIMIT = 256 * 1024


def home() -> Path:
    return preferences_file().parent / 'insights'


def config_file() -> Path:
    return home() / 'config.json'


def chatgpt_file() -> Path:
    return home() / 'chatgpt.json'


def installed() -> bool:
    return config_file().is_file()


def host_id() -> str:
    """Names this computer to OpenAI without saying anything about it. Stays the same between sign-ins."""
    path = home() / 'host.json'
    value = read_json(path).get('id')
    if not value:
        value = new_host_id()
        write_private(path, {'id': value})
    return value


def copied_program() -> Path:
    return home() / ('Resonance-Insights.exe' if WINDOWS else 'resonance-insights')


def program() -> Path:
    """The installed app itself. The portable app copies itself instead, because people move or delete it."""
    return Path(sys.executable) if updates.installed_app() else copied_program()


def command() -> list[str]:
    if getattr(sys, 'frozen', False):
        return [str(program()), '--background']
    return [sys.executable, str(Path(__file__).with_name('main.py')), '--background']


# --- Running ---------------------------------------------------------------

class Lock:
    """Held for as long as the program runs, so there's only ever one and Setup can tell when it stopped."""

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


def running() -> bool:
    lock = Lock(home() / 'lock')
    if lock.acquire():
        lock.release()
        return False
    lock.close()
    return True


class AccountInsights(api.ApiInsights):
    """Rankings and picks from whoever is signed in on this computer."""

    # Choosing the account alone moves match video to RunPod, so say which one keeps it here.
    off_message = (f'Enable AI insights on the website, in Settings → AI insights. If Parallax runs on your own GPU, choose “{SPLIT}”. '
                   'Otherwise choose “ChatGPT or Claude on a computer”.')

    def __init__(self, db: ra.Database, config: dict, chatgpt: ChatGPT, env: dict[str, str], log=print, clock=time.time):
        self.config, self.chatgpt, self.env = config, chatgpt, env
        super().__init__(db, dict, team=config.get('team') or None, log=log, clock=clock, provider=SOURCES[config['source']])

    def _enabled(self, settings: dict) -> bool:
        return settings.get('aiInsights') is True and settings.get('aiInsightsSetup') == 'account'

    def snapshot(self) -> dict:
        return dict(super().snapshot(), via=self.config['source'] if self.config['source'] in ('chatgpt', 'claude') else 'key')

    def _model_id(self) -> str:
        return f"{self.config['source']}:{self.config['model']}"

    def _infer(self, messages: list[dict], tokens: int, picks: bool = False) -> dict:
        self._check_idle()
        source, model = self.config['source'], self.config['model']
        self.status = {**self.status, 'model': model, 'device': 'api'}
        try:
            if source == 'chatgpt':
                return ask_chatgpt(self.chatgpt.token(), model, messages, picks, self._check_idle)
            if source == 'claude':
                return ask_claude(find_claude(self.config.get('claude') or '') or 'claude', model, messages, picks, self._check_idle, self.env)
            return api.ask(source, self.config['apiKey'], model, messages, picks, self.request)
        except (LimitReached, SignInNeeded):
            self.pause = True
            raise
        except RuntimeError as e:
            if 'rejected the API key' in str(e):  # the website's advice is to save it there
                raise SetupError('The API key was rejected. Open Resonance Desktop on this computer to replace it.') from None
            raise

    def _run(self, block: dict) -> None:
        self.pause = False
        super()._run(block)
        if self.pause:  # asking every 10 minutes wouldn't help
            self.next_at = self.clock() + LIMIT_S


def database(config: dict) -> ra.Database:
    if config.get('key'):
        return ra.Database(key=config['key'])
    return ra.Database(couch=config['server'], db=config['db'], user=config.get('user') or None, password=config.get('password'))


def make_agent(config: dict, chatgpt: ChatGPT, log) -> ra.Agent:
    agent = ra.Agent(database(config), None, ra.Machine(has_gpu=False), config['name'], idle_interval=ra.IDLE_WRITE_S,
                     role='insights', log=log)
    # The same computer may also run a GPU runner under the same name.
    agent.doc_id = f"gpu-{ra.slug(config['name'])}-account"
    agent.insights = AccountInsights(agent.db, config, chatgpt, environment(), log)
    agent.extras['insights'] = agent.insights.snapshot
    return agent


class Log:
    """No console in the background, so keep a short file and the last line for Setup."""

    def __init__(self, path: Path):
        self.path, self.last = path, ''

    def __call__(self, message: str) -> None:
        self.last = str(message)
        try:
            if self.path.exists() and self.path.stat().st_size > LOG_LIMIT:
                os.replace(self.path, self.path.with_suffix('.old'))
            with self.path.open('a', encoding='utf-8') as f:
                f.write(f"{datetime.now().strftime('%m-%d %H:%M:%S')} {message}\n")
        except OSError:
            pass


def program_stamp():
    """Changes when a Linux package manager replaces this program while it runs. Windows won't allow that."""
    if WINDOWS or not updates.installed_app():
        return None
    try:
        found = os.stat(sys.executable)
        return found.st_ino, found.st_mtime_ns
    except OSError:
        return None


def run() -> int:
    """--background. Returns only when asked to stop, or if it's already running."""
    lock = Lock(home() / 'lock')
    for attempt in range(20):  # Setup holds it for an instant to see if we're running
        if lock.acquire():
            break
        time.sleep(0.25)
    else:
        return 0
    stop_file, status_file = home() / 'stop', home() / 'status.json'
    stop_file.unlink(missing_ok=True)
    log = Log(home() / 'log.txt')
    config = read_json(config_file())
    if not config:
        return 0
    chatgpt = ChatGPT(chatgpt_file())
    agent = make_agent(config, chatgpt, log)
    log(f"started as {config['name']}")

    def work():
        while True:
            try:
                agent.run()
            except Exception as e:  # nobody is watching a console, so keep going
                log(f'stopped by {type(e).__name__}: {e}; restarting')
                time.sleep(30)

    threading.Thread(target=work, daemon=True).start()
    written, renewed, started_from = None, 0.0, program_stamp()
    while not stop_file.exists():
        now = {'insights': agent.insights.snapshot(), 'lastWrite': agent.last_write, 'intervalS': agent.last_interval, 'log': log.last}
        if now != written:
            try:
                write_private(status_file, now)
                written = now
            except OSError:
                pass  # antivirus or a full disk; the next change tries again
        if config['source'] == 'chatgpt' and time.time() - renewed > 3600:
            # Between events nothing asks for a token, and an unused sign-in expires.
            renewed = time.time()
            try:
                chatgpt.token(max_age=KEEP_SIGNED_IN_S)
            except SetupError as e:
                log(str(e))
        if program_stamp() != started_from:
            log('updated; restarting')
            os._exit(1)  # systemd starts the new version
        time.sleep(1)
    agent.insights.shutdown()
    log('stopped')
    for path in (stop_file, status_file):
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass  # Setup is reading it; both are cleared at the next start
    os._exit(0)  # the agent's own loop may be sleeping or waiting for the network


# --- Installing ------------------------------------------------------------

def _systemctl(*args: str, check=True) -> bool:
    try:
        result = run_hidden(['systemctl', '--user', *args], environment(), timeout=60)
    except (OSError, subprocess.SubprocessError):
        result = None
    ok = result is not None and result.returncode == 0
    if check and not ok:
        raise SetupError('Could not start the background service. Resonance needs a Linux desktop with systemd.')
    return ok


def _unit_file() -> Path:
    return Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config') / 'systemd/user' / UNIT


def unit_text(argv: list[str]) -> str:
    def quote(arg):
        if any(ord(c) < 32 for c in arg):
            raise SetupError('Invalid application directory.')
        return '"' + arg.replace('\\', '\\\\').replace('"', '\\"').replace('%', '%%').replace('$', '$$') + '"'
    return ('[Unit]\nDescription=Resonance AI insights with a ChatGPT or Claude account\nStartLimitIntervalSec=0\n\n'
            f'[Service]\nExecStart={" ".join(map(quote, argv))}\nRestart=on-failure\nRestartSec=30\n\n[Install]\nWantedBy=default.target\n')


def set_startup(enabled: bool) -> None:
    if WINDOWS:
        import winreg
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
            if enabled:
                winreg.SetValueEx(key, RUN_NAME, 0, winreg.REG_SZ, subprocess.list2cmdline(command()))
            else:
                try:
                    winreg.DeleteValue(key, RUN_NAME)
                except FileNotFoundError:
                    pass
        return
    if enabled or _unit_file().exists():
        _systemctl('enable' if enabled else 'disable', UNIT)


def startup_command() -> str:
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
            return winreg.QueryValueEx(key, RUN_NAME)[0]
    except OSError:
        return ''


def start() -> None:
    (home() / 'stop').unlink(missing_ok=True)
    if WINDOWS:
        subprocess.Popen(command(), env=environment(), cwd=home(), creationflags=HIDDEN, close_fds=True,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        _systemctl('start', UNIT)


def stop(timeout: float = 20) -> None:
    if not running():
        return
    (home() / 'stop').touch()
    end = time.monotonic() + timeout
    while running():
        if time.monotonic() > end:
            raise SetupError('The background program is still stopping. Try again in a few seconds.')
        time.sleep(0.2)


def install_program(version: str) -> None:
    """Call only while it's stopped. Windows also keeps the file locked for a moment after it exits."""
    if not getattr(sys, 'frozen', False):
        return
    if updates.installed_app():
        _remove(copied_program())  # from before the app had an installer
        (home() / 'VERSION').write_text(version, encoding='ascii')
        return
    target, copy = program(), program().with_suffix('.new')
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        shutil.copyfile(sys.executable, copy)
        copy.chmod(0o755)
        for attempt in range(40):
            try:
                os.replace(copy, target)
                break
            except PermissionError:
                if attempt == 39:
                    raise SetupError('Windows is still using the background program. Try again in a few seconds.') from None
                time.sleep(0.25)
    finally:
        copy.unlink(missing_ok=True)
    (home() / 'VERSION').write_text(version, encoding='ascii')


def write_unit() -> None:
    unit = _unit_file()
    unit.parent.mkdir(parents=True, exist_ok=True)
    unit.write_text(unit_text(command()), encoding='utf-8')
    _systemctl('daemon-reload')


def _remove(path: Path) -> None:
    for attempt in range(40):  # Windows keeps a program's file locked for a moment after it exits
        try:
            path.unlink(missing_ok=True)
            return
        except PermissionError:
            if attempt == 39:
                raise SetupError(f'Could not remove {path}. Try again in a few seconds.') from None
            time.sleep(0.25)


def pause() -> None:
    """The installer is about to replace this app's files. upgrade() starts it again afterwards."""
    if installed() and running():
        (home() / 'resume').touch()
        stop()


def upgrade(version: str) -> bool:
    """Bring an installed background program up to this app's version. True if it changed."""
    version_number = updates.version_number
    if not installed() or not getattr(sys, 'frozen', False):
        return False
    resume = home() / 'resume'
    was_running = running() or resume.exists()
    try:
        current = version_number((home() / 'VERSION').read_text(encoding='ascii').strip()) >= version_number(version)
    except (OSError, SetupError):
        current = False
    if not current:
        stop()
        install_program(version)
        # Its path changes when a portable copy becomes an installed app.
        if not WINDOWS:
            write_unit()
        elif startup_command():
            set_startup(True)
    if was_running and not running():
        start()
    resume.unlink(missing_ok=True)
    return not current


def check_connection(config: dict) -> None:
    try:
        database(config).get('team-settings')
    except ra.HttpError as e:
        if e.status in (401, 403):
            raise SetupError('Your team’s server refused the connection key or login. Check it, or create a new key.') from None
        raise SetupError(f'Could not connect to your team: {str(e)[:200]}') from None


def install(config: dict, account: dict | None, version: str, startup: bool, progress) -> None:
    """Nothing already working is touched until the new connection has been tried."""
    progress('Connecting to your team')
    check_connection(config)
    progress('Installing the background program')
    stop()
    install_program(version)
    if account:
        previous = read_json(chatgpt_file())
        write_private(chatgpt_file(), account)
        if previous.get('subject') != account['subject']:
            sign_out(previous)
    write_private(config_file(), config)
    if not WINDOWS:
        write_unit()
    set_startup(startup)
    progress('Starting it')
    (home() / 'status.json').unlink(missing_ok=True)
    start()
    end = time.monotonic() + 60
    while time.monotonic() < end:
        if read_json(home() / 'status.json').get('lastWrite'):
            return
        time.sleep(0.5)
    detail = read_json(home() / 'status.json').get('log')
    raise SetupError(f'The background program started but hasn’t reached your team. {detail or "Check your internet connection."}')


def disconnect() -> str:
    """Remove the program, the team connection and saved accounts. Claude Code's own login isn't ours to touch."""
    stop()
    set_startup(False)
    if not WINDOWS:
        _unit_file().unlink(missing_ok=True)
        _systemctl('daemon-reload', check=False)
    confirmed = sign_out(read_json(chatgpt_file()))
    for path in (config_file(), chatgpt_file(), copied_program(), home() / 'VERSION', home() / 'status.json', home() / 'resume'):
        _remove(path)
    return '' if confirmed else 'OpenAI didn’t confirm the sign-out. Remove Resonance Scouting in ChatGPT’s settings to be sure.'


def local_status(now: float) -> tuple[str, str]:
    """(title, detail) for the status page."""
    if not running():
        return 'Stopped', 'Rankings won’t update until you start it.'
    status = read_json(home() / 'status.json')
    insights, last = status.get('insights') or {}, status.get('lastWrite')
    if not last:
        return 'Connecting', status.get('log') or 'Starting up.'
    if now - last > max(45, 3 * (status.get('intervalS') or 15)):
        return 'Offline', status.get('log') or 'Can’t reach your team. Check your internet connection.'
    title = {'running': 'Ranking teams', 'error': 'Needs attention', 'off': 'Connected, but turned off'}.get(insights.get('state'), 'Connected')
    detail = str(insights.get('message') or '')
    result = insights.get('lastResult')
    if isinstance(result, dict) and result.get('at'):
        detail += f"\nLast result {datetime.fromtimestamp(result['at'] / 1000).strftime('%b %d, %H:%M')}: {result.get('ranked')} teams ranked."
    return title, detail
