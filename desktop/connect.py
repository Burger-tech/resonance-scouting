"""Installs and upgrades the GPU runner. The windows are in app.py and wizard.py; main.py starts them."""
from __future__ import annotations

import io
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

import updates
from activity import is_idle, transfer
from runtime import (DISTRO, WINDOWS, Folders, SetupError, SetupSession, distro_names, environment, installed_distro_dir,
                     keep_wsl, no_runner_file, registered_distro_dir, run_hidden, running_distros, set_startup, windows_dir)

ROOT = Path(sys._MEIPASS) if getattr(sys, 'frozen', False) else Path(__file__).resolve().parents[1] / 'agent'
FILES = ('connect-gpu.sh', 'setup_progress.py', 'parallax_runner.py', 'resonance_agent.py', 'insights.py', 'insights_llm.py',
         'fvs_engine.py', 'upgrade_runner.py', 'wsl-gpu.ps1', 'upgrade_parallax.py', 'bumper_reader.py',
         'runner_settings.py')
#: Linux keeps its certificates in different places, and a packaged app only knows its build machine's.
CERTIFICATES = ('/etc/ssl/certs/ca-certificates.crt', '/etc/pki/tls/certs/ca-bundle.crt', '/etc/ssl/cert.pem', '/etc/ssl/ca-bundle.pem')
SITE = 'https://scout.chatfieldrobotics.org/'
# Must match the --desktop read loop in connect-gpu.sh.
FIELDS = ('name', 'key', 'server', 'db', 'user', 'password', 'team', 'tba', 'hf', 'jev')
VIDEO_KEYS = {'tba': 'Blue Alliance key', 'hf': 'Hugging Face token', 'jev': 'Jev token'}
PROGRESS = {
    'Downloading tracking': 'Downloading Parallax tracking models',
    'Checking the GPU': 'Checking GPU and driver',
    'Checking NVIDIA': 'Checking the NVIDIA driver with nvidia-smi',
    'Downloading AMD installer': 'Downloading the AMD installer for Ubuntu',
    'Preparing AMD packages': 'Setting up the AMD package repository',
    'Installing ROCm': 'Installing AMD ROCm in Ubuntu (several GB)',
    'Installing AMD WSL bridge': 'Installing the AMD WSL bridge (ROCDXG)',
    'Checking AMD with rocminfo': 'Checking AMD GPU access with rocminfo',
    'Installing Parallax': 'Installing system packages', 'Parallax in ': 'Getting Parallax and its tracking models',
    'Building local AI': 'Installing PyTorch and local model libraries',
    'Building Parallax': 'Installing GPU libraries', "Parallax's keys": 'Configuring Parallax',
    "Parallax's own bumper": 'Downloading the bumper reader', 'The Resonance runner': 'Installing the runner',
    'AI insights': 'Downloading the ranking model', 'Installing the services': 'Starting background services',
    'Waiting for the runner': 'Checking the runner',
}


STOPPED = 'The GPU runner is stopped. Start it on Home, then try again.'
BY_HAND = 'This GPU runner was set up by hand, so the app won’t change it.'


class MissingWSL(SetupError):
    pass


def resource(name):
    # In the package the Linux helpers sit together, even on Windows.
    if name in ('upgrade_parallax.py', 'bumper_reader.py', 'runner_settings.py') and not getattr(sys, 'frozen', False):
        return Path(__file__).with_name(name)
    return ROOT / name


def check_video_key(key, value):
    if not re.fullmatch(r'[A-Za-z0-9_./+=:-]{8,500}', value):
        raise SetupError(f'Check the {VIDEO_KEYS[key]}. Paste only the key, without quotes.')


def form_bytes(values: dict[str, str], hosted: bool, insights_only=False) -> bytes:
    form = {k: values.get(k, '').strip() if k != 'password' else values.get(k, '') for k in FIELDS}
    for key in (('server', 'db', 'user', 'password', 'team') if hosted else ('key',)):
        form[key] = ''
    if insights_only:
        form['tba'] = form['hf'] = form['jev'] = ''
    if any(re.search(r'[\x00-\x1f\x7f]', v) or len(v) > 500 for v in form.values()):
        raise SetupError('Use a single line per field, up to 500 characters.')
    if not form['name'] or len(form['name']) > 60:
        raise SetupError('Give this computer a name of up to 60 characters.')
    if hosted and not re.fullmatch(r'rsa_[a-f0-9]{16}_[a-zA-Z0-9_-]{16,64}', form['key']):
        raise SetupError('Paste the full connection key from the website. It starts with rsa_.')
    if not hosted:
        try:
            u = urlsplit(form['server'])
            valid = u.scheme in ('https', 'http') and u.hostname and not (u.username or u.password or u.query or u.fragment)
            _ = u.port
        except ValueError:
            valid = False
        if not valid or not form['db'] or not re.fullmatch('[1-9][0-9]{0,4}', form['team']):
            raise SetupError('Use a full CouchDB URL without login details, a database and a team number.')
    for key in VIDEO_KEYS:
        if not insights_only and (key != 'jev' or form[key]):
            check_video_key(key, form[key])
    return ''.join(form[k] + '\0' for k in FIELDS).encode()


def find_certificates():
    import ssl
    if WINDOWS or ssl.get_default_verify_paths().cafile:
        return
    found = next((path for path in CERTIFICATES if Path(path).is_file()), None)
    if found:
        os.environ['SSL_CERT_FILE'] = found


def askpass(wrapper: Path) -> None:
    argv = [sys.executable]
    if not getattr(sys, 'frozen', False):
        argv += [str(Path(__file__).with_name('main.py').resolve())]
    wrapper.write_text('#!/bin/sh\nexec ' + shlex.join(argv + ['--askpass']) + '\n')
    wrapper.chmod(0o700)


def wsl_setup(env, progress, folders=Folders(), session=None):
    """Only manage our own WSL distribution. No permanent sudo rule or Linux password."""
    def run(cmd, **options):
        return run_hidden(cmd, env, session=session, **options)

    wsl = str(windows_dir() / 'wsl.exe')
    progress('Checking Windows Subsystem for Linux')
    if not Path(wsl).is_file() or run([wsl, '--version']).returncode:
        raise MissingWSL('Windows Subsystem for Linux isn’t installed. Install it below, restart Windows, then open this app again.')
    listed = run([wsl, '--list', '--quiet'])
    if listed.returncode:
        raise SetupError('Cannot list WSL distributions. Check Windows Subsystem for Linux and retry.')
    names = distro_names(listed.stdout)
    distro = folders.distro
    target = Path(folders.install) if folders.install else None
    registered = registered_distro_dir(distro) if target else None
    reuse = distro.casefold() in names and (not target or (registered == target and (target / 'ext4.vhdx').is_file()))
    if not reuse:
        if target:
            folders.validate()
            if target == registered:
                raise SetupError('WSL still reserves this folder, but its disk is missing. Choose a different empty folder.')
            if registered and target.is_relative_to(registered) and installed_distro_dir(distro):
                raise SetupError('Choose a folder outside the old WSL installation.')
        # A missing disk can leave its name reserved. Never move, remove or
        # start the old registration when creating the requested fresh disk.
        if distro.casefold() in names or registered:
            distro = f'{DISTRO}-{secrets.token_hex(6)}'
    if session:
        session.distro = distro
    if not reuse:
        progress(f'Installing Ubuntu 24.04 in {target}' if target else 'Installing a dedicated Ubuntu 24.04 environment')
        args = [wsl, '--install', 'Ubuntu-24.04', '--name', distro, '--no-launch']
        if target:
            target.parent.mkdir(parents=True, exist_ok=True)
            args += ['--location', folders.install]
        installation = run(args, timeout=1800)
        if installation.returncode:
            raise SetupError('Cannot create the Resonance-GPU distribution. Update Windows Subsystem for Linux in Microsoft Store, restart and retry.')
        no_runner_file().parent.mkdir(parents=True, exist_ok=True)
        no_runner_file().touch()  # until this installation finishes
        if target:
            if installed_distro_dir(distro) != target:
                raise SetupError('WSL did not create the disk in the selected folder. Check your WSL version and folder permissions.')
            # Remember the new instance before package downloads so Retry and
            # a reopened wizard reuse it even if a later installation step fails.
            Folders(folders.install, folders.models, distro).save()
    base = [wsl, '-d', distro, '--cd', '~']
    init = b'''set -eu
. /etc/os-release
test "$ID" = ubuntu
test "$VERSION_ID" = 24.04
if ! id resonance >/dev/null 2>&1; then useradd -m -s /bin/bash resonance; fi
if ! grep -q '^systemd=true$' /etc/wsl.conf 2>/dev/null; then
    printf '\\n[boot]\\nsystemd=true\\n' >> /etc/wsl.conf
    echo REBOOT
fi
'''
    configured = run(base + ['-u', 'root', '--exec', 'bash', '-s'], script=init)
    if configured.returncode:
        raise SetupError('Unable to prepare the dedicated Ubuntu environment. Check that WSL 2 is available and retry.')
    if b'REBOOT' in configured.stdout:
        if run([wsl, '--terminate', distro]).returncode:
            raise SetupError('Restart Windows to finish enabling Linux services, then open this app again.')
    user = base + ['-u', 'resonance', '--exec']
    converted = run(user + ['wslpath', '-a', '-u', str(ROOT / FILES[0])])
    if converted.returncode or not converted.stdout.strip():
        raise SetupError('WSL could not access the installer. Move it to your Windows Downloads folder and retry.')
    if folders.models:
        Path(folders.models).mkdir(parents=True, exist_ok=True)
        models = run(user + ['wslpath', '-a', '-u', folders.models])
        if models.returncode or not models.stdout.strip().startswith(b'/'):
            raise SetupError('WSL could not open the selected model folder. Choose a local drive.')
        env['RESONANCE_MODEL_DIR'] = models.stdout.decode().strip()
    return user + ['bash', converted.stdout.decode().strip(), '--desktop']


def install(payload: bytes, progress, vendor: str, *, session=None, folders=Folders(), startup=False, insights_only=False):
    session = session or SetupSession()
    session.check()
    env = environment()
    with tempfile.TemporaryDirectory(prefix='resonance-') as tmp:
        if WINDOWS:
            cmd = wsl_setup(env, progress, folders, session)
            env.update(WSLENV='RESONANCE_GPU_VENDOR/u:RESONANCE_MODEL_DIR/u', RESONANCE_GPU_VENDOR=vendor)
        else:
            helper = Path(tmp) / 'askpass'
            askpass(helper)
            env.update(SUDO_ASKPASS=str(helper), RESONANCE_INSTALL_DIR=folders.install, RESONANCE_MODEL_DIR=folders.models)
            cmd = ['/bin/bash', str(ROOT / FILES[0]), '--desktop']
        if insights_only:
            cmd.append('--insights-only')
        ok = False
        failure = None
        stage = 'Starting the installer'
        with session.process(cmd, cwd=Path.home(), env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT) as proc:
            proc.stdin.write(payload)
            proc.stdin.close()
            # Universal newlines handle git's in-place CR updates as well as LF.
            for raw in io.TextIOWrapper(proc.stdout, encoding='utf-8', errors='replace'):
                line = re.sub(r'\x1b\[[0-9;?]*[a-zA-Z]', '', raw).strip()
                update = transfer(line)
                if update is not None:
                    progress(update)
                    continue
                if line == 'RESONANCE_SETUP_OK':
                    ok = True
                if line.startswith('==> '):
                    for prefix, label in PROGRESS.items():
                        if line[4:].startswith(prefix):
                            stage = label
                            progress(label)
                            break
                if line.startswith('Stopped:'):
                    failure = line[8:].strip()
                    for value in payload.decode().split('\0'):
                        if value:
                            failure = failure.replace(value, '•••')
            session.check()
            code = proc.wait()
            if code or not ok:
                # Only show known labels and status codes, never raw command output.
                reason = f'exit code {code}' if code else 'no completion signal'
                raise SetupError(failure or f'Installer stopped during “{stage}” ({reason}). Retry, or report this stage and code if it happens again.')
        session.check()
        if WINDOWS:
            folders = Folders(folders.install, folders.models, session.distro)
            set_startup(startup, folders.distro)
            session.check()
            keep_wsl(env, folders.distro)
        if folders.install:
            folders.save()
        no_runner_file().unlink(missing_ok=True)
        if getattr(sys, 'frozen', False):
            try:
                updates.install_launcher((ROOT / 'VERSION').read_text().strip(), env)
            except (SetupError, OSError, subprocess.SubprocessError):
                return 'Connected, but the app couldn’t be added to your applications menu.'


def linux_helper(name, env):
    """The command for one of our packaged Linux scripts, as the connected Linux user and never as WSL root."""
    script = resource(name)
    prefix = []
    if WINDOWS:
        prefix = [str(windows_dir() / 'wsl.exe'), '-d', Folders.load().distro, '--cd', '~', '-u', 'resonance', '--exec']
        path = run_hidden(prefix + ['wslpath', '-a', '-u', str(script)], env, timeout=30)
        if path.returncode or not path.stdout.strip().startswith(b'/'):
            raise SetupError('WSL could not open one of the app’s files. Try a local Windows folder.')
        script = path.stdout.decode().strip()
    return prefix + ['/usr/bin/python3', '-I', str(script)]


def upgrade_local(env, *, resume=False):
    if WINDOWS:
        distro = Folders.load().distro
        if not installed_distro_dir(distro):
            return 'missing'
        if resume:
            keep_wsl(env, distro)
        elif distro.casefold() not in running_distros(env):
            return 'asleep'
    # Do not interrupt a service change. The helper bounds its own systemctl calls.
    result = run_hidden(linux_helper('upgrade_parallax.py', env), env, timeout=None)
    if result.returncode:
        raise SetupError('Could not update the runner or Parallax. Check the connection, disk space and services under Help.')
    return result.stdout.decode().strip()


def upgrade_installed_runner(version):
    """Used by both the installer and the window. Never wake a stopped distribution to update it."""
    import services
    from runtime import action
    with services.wsl:
        if not services.runner_installed():
            return 'missing'
        try:
            state = upgrade_local(environment())
            if state not in ('current', 'updated', 'stopped', 'asleep', 'busy', 'newer', 'unmanaged', 'missing',
                             'parallax-updated', 'parallax-busy', 'parallax-custom', 'parallax-setup', 'parallax-rollback'):
                raise SetupError('The GPU runner didn’t confirm its update.')
        except (SetupError, OSError, ValueError, subprocess.SubprocessError):
            action(f'GPU runner update for Desktop {version} failed')
            raise
        action(f'GPU runner update for Desktop {version}: {state}')
        return state


def bumper_reader(choice='status'):
    """Read or change whether Parallax loads its own bumper reader. None if there's nothing to ask: no runner,
    or a stopped WSL distribution, which looking must not start."""
    import services
    from runtime import action
    with services.wsl:
        if not services.runner_installed() or not services.distro_running():
            return None
        if choice != 'status':
            action(f'Bumper reader {choice}')
        env = environment()
        # A change can restart Parallax, which bounds its own wait.
        result = run_hidden(linux_helper('bumper_reader.py', env) + [choice], env, timeout=30 if choice == 'status' else None)
    if result.returncode:
        raise SetupError('Could not change the bumper reader. If the runner is updating, try again when it finishes.' if choice != 'status'
                         else 'Could not read the bumper reader setting.')
    return json.loads(result.stdout)


def runner_settings(command='status', changes=None, *, wake=False):
    """What runner_settings.py says about the connected runner. None without one, or when its WSL distribution is
    stopped, unless `wake`: looking must not start it."""
    import services
    with services.wsl:
        if not services.runner_installed() or not (wake or services.distro_running()):
            return None
        env = environment()
        script = json.dumps(changes).encode() if changes else None  # secrets go through the pipe, never on a command line
        result = run_hidden(linux_helper('runner_settings.py', env) + [command], env, script=script)
    if result.returncode:
        raise SetupError('Could not save that. If the runner is updating, try again when it finishes.' if changes
                         else 'Could not read the runner’s saved settings.')
    return json.loads(result.stdout)


def change_runner(changes):
    """Save new settings and restart the runner if no event is running. False if they wait for the next restart."""
    import services
    from runtime import action
    with services.wsl:
        saved = runner_settings('change', changes)
        if saved is None:
            raise SetupError(STOPPED)
        if not saved['managed']:
            raise SetupError(BY_HAND)
        action('Runner settings changed: ' + ', '.join(sorted(changes)))
        if not services.runner_active() and services.user_services():
            return True  # stopped: it reads them when it starts
        try:
            doc = read_activity()
        except (SetupError, OSError, ValueError, subprocess.SubprocessError):
            doc = None
        if not is_idle(doc):
            return False
        services.restart_runner()
        return True


def connection(form, hosted):
    """The part of a form that says where the team's data is, as background.py saves it."""
    return {k: form[k] if k == 'password' else form[k].strip() for k in (('key',) if hosted else ('server', 'db', 'user', 'password', 'team'))}


def change_connection(values, hosted, programs, version, progress):
    """Point the GPU runner, the account's program or both at a team. A blank key or password keeps the saved one.
    Nothing changes until the new connection has been tried. False if the runner still has to restart."""
    import background
    import services
    saved, forms = {}, {}
    if 'runner' in programs:
        saved['runner'] = runner_settings('form')
        if saved['runner'] is None:
            raise SetupError(STOPPED)
        if not saved['runner']['managed']:
            raise SetupError(BY_HAND)
    if 'account' in programs:
        saved['account'] = background.read_json(background.config_file())
    progress('Connecting to your team')
    for program, old in saved.items():
        form = {k: values.get(k, '') for k in ('name', 'key', 'server', 'db', 'user', 'password', 'team')}
        if hosted:
            form['key'] = form['key'].strip() or old.get('key', '')
        elif not form['password'] and form['user'].strip() and form['user'].strip() == old.get('user') and form['server'].strip() == old.get('server'):
            form['password'] = old.get('password', '')  # never sent to a different server
        form_bytes(form, hosted, True)
        forms[program] = form
        background.check_connection(connection(form, hosted))
    if 'account' in forms:
        kept = {k: v for k, v in saved['account'].items() if k in ('source', 'model', 'claude', 'apiKey')}
        background.install({**kept, 'name': forms['account']['name'].strip(), **connection(forms['account'], hosted)}, None, version,
                           services.account_startup_enabled(), progress)
    if 'runner' not in forms:
        return True
    progress('Saving it for the GPU runner')
    blank = dict.fromkeys(('key', 'server', 'db', 'user', 'password', 'team'), '')
    return change_runner({**blank, 'name': forms['runner']['name'].strip(), **connection(forms['runner'], hosted)})


def upgrade_account_program(version):
    """One computer can have both. Its problems must never hold up the GPU runner's own upgrade."""
    import background
    try:
        background.upgrade(version)
    except (SetupError, OSError, subprocess.SubprocessError):
        return ' The program for your ChatGPT or Claude account couldn’t update. Close and reopen this app to retry.'
    return ''


def linux_clock(output, now):
    """The activity file, with `at` moved onto this computer's clock when WSL's has drifted."""
    first, _, rest = output.partition(b'\n')
    if not first.strip().isdigit():
        return json.loads(output)
    doc = json.loads(rest)
    skew = now - int(first)
    if not isinstance(doc, dict) or abs(skew) <= 2000:
        return doc

    def shift(parent, key):
        if isinstance(parent, dict) and type(parent.get(key)) in (int, float):
            parent[key] += skew
    for key in ('at', 'sampledAt'):
        shift(doc, key)
    for sample in doc.get('samples') or []:
        if isinstance(sample, list) and sample and type(sample[0]) in (int, float):
            sample[0] += skew
    shift(doc.get('job'), 'startedAt')
    ai = doc.get('insights')
    for key in ('at', 'nextAt'):
        shift(ai, key)
    shift((ai or {}).get('lastResult') if isinstance(ai, dict) else None, 'at')
    return doc


def read_activity():
    # Read only when the user asks. Don't start WSL just to show the welcome page.
    relative = '.local/state/resonance-runner/activity.json'
    if WINDOWS:
        distro = Folders.load().distro
        if distro.casefold() not in running_distros(environment()):
            return None  # A status refresh must not reboot a stopped distribution.
        # WSL's clock drifts from Windows' after sleep, so send its time along and judge freshness by it.
        cmd = [str(windows_dir() / 'wsl.exe'), '-d', distro, '-u', 'resonance', '--exec', 'sh', '-c',
               'test -e "$1" || exit 3; date +%s%3N; cat "$1"', '-', '/home/resonance/' + relative]
        response = run_hidden(cmd, environment(), timeout=15)
        if response.returncode == 3:
            return None  # not written yet: the runner hasn't started
        if response.returncode:
            raise SetupError('WSL didn’t answer the status check.')
        return linux_clock(response.stdout, time.time() * 1000)
    state = Path(os.environ.get('XDG_STATE_HOME') or Path.home() / '.local/state')
    return json.loads((state / 'resonance-runner/activity.json').read_text(encoding='utf-8'))
