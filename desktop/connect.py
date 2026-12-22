"""Resonance Setup. Run as a normal desktop user, never as root."""
from __future__ import annotations

import io
import json
import os
import time
from pathlib import Path
import queue
import re
import secrets
import shlex
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
from urllib.parse import urlsplit
import webbrowser

import updates
from activity import Transfer, describe, elapsed, performance, size, transfer
from runtime import (DISTRO, WINDOWS, Cancelled, Folders, SetupError, SetupSession, distro_names, environment, installed_distro_dir,
                     keep_wsl, move_wsl_disk, registered_distro_dir, run_hidden, running_distros, set_startup, stop_wsl,
                     windows_dir, windows_drives)

ROOT = Path(sys._MEIPASS) if getattr(sys, 'frozen', False) else Path(__file__).resolve().parents[1] / 'agent'
FILES = ('connect-gpu.sh', 'setup_progress.py', 'parallax_runner.py', 'resonance_agent.py', 'insights.py', 'insights_llm.py',
         'upgrade_runner.py', 'wsl-gpu.ps1')
#: Linux keeps its certificates in different places, and a packaged app only knows its build machine's.
CERTIFICATES = ('/etc/ssl/certs/ca-certificates.crt', '/etc/pki/tls/certs/ca-bundle.crt', '/etc/ssl/cert.pem', '/etc/ssl/ca-bundle.pem')
SITE = 'https://scout.chatfieldrobotics.org/'
# Must match the --desktop read loop in connect-gpu.sh.
FIELDS = ('name', 'key', 'server', 'db', 'user', 'password', 'team', 'tba', 'hf', 'jev')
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
        raise SetupError('Paste the full agent key from the dashboard. It starts with rsa_.')
    if not hosted:
        try:
            u = urlsplit(form['server'])
            valid = u.scheme in ('https', 'http') and u.hostname and not (u.username or u.password or u.query or u.fragment)
            _ = u.port
        except ValueError:
            valid = False
        if not valid or not form['db'] or not re.fullmatch('[1-9][0-9]{0,4}', form['team']):
            raise SetupError('Use a full CouchDB URL without login details, a database and a team number.')
    for key, label in [('tba', 'Blue Alliance key'), ('hf', 'Hugging Face token'), ('jev', 'Jev token')]:
        if insights_only or (key == 'jev' and not form[key]):
            continue
        if not re.fullmatch(r'[A-Za-z0-9_./+=:-]{8,500}', form[key]):
            raise SetupError(f'Check the {label}. Paste only the key, without quotes.')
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
        argv += [str(Path(__file__).resolve())]
    wrapper.write_text('#!/bin/sh\nexec ' + shlex.join(argv + ['--askpass']) + '\n')
    wrapper.chmod(0o700)


def wsl_setup(env, progress, folders=Folders(), session=None):
    """Only manage our own WSL distribution. No permanent sudo rule or Linux password."""
    def run(cmd, **options):
        return run_hidden(cmd, env, session=session, **options)

    wsl = str(windows_dir() / 'wsl.exe')
    progress('Checking Windows Subsystem for Linux')
    if not Path(wsl).is_file() or run([wsl, '--version']).returncode:
        raise SetupError('Install WSL using the button below, restart Windows, then reopen Setup.')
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
            raise SetupError('Restart Windows to finish enabling Linux services, then reopen Setup.')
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
        if getattr(sys, 'frozen', False):
            try:
                updates.install_launcher((ROOT / 'VERSION').read_text().strip(), env)
            except (SetupError, OSError, subprocess.SubprocessError):
                return 'Connected, but the app shortcut could not be installed. Reopen this installer to retry.'


def upgrade_local(env, *, resume=False):
    """Run the packaged upgrader as the connected Linux user, never as WSL root."""
    script = ROOT / 'upgrade_runner.py'
    prefix = []
    if WINDOWS:
        distro = Folders.load().distro
        if not installed_distro_dir(distro):
            return 'missing'
        if resume:
            keep_wsl(env, distro)
        elif distro.casefold() not in running_distros(env):
            return 'asleep'
        prefix = [str(windows_dir() / 'wsl.exe'), '-d', distro, '--cd', '~', '-u', 'resonance', '--exec']
        path = run_hidden(prefix + ['wslpath', '-a', '-u', str(script)], env, timeout=30)
        if path.returncode or not path.stdout.strip().startswith(b'/'):
            raise SetupError('WSL could not open the update. Try a local Windows folder.')
        script = path.stdout.decode().strip()
    # Do not interrupt a service change. The helper bounds its own systemctl calls.
    result = run_hidden(prefix + ['/usr/bin/python3', '-I', str(script)], env, timeout=None)
    if result.returncode:
        raise SetupError('Could not update the runner. Check free space and the user service, then retry.')
    return result.stdout.decode().strip()


def upgrade_account_program(version):
    """One computer can have both. Its problems must never hold up the GPU runner's own upgrade."""
    import background
    try:
        background.upgrade(version)
    except (SetupError, OSError, subprocess.SubprocessError):
        return ' The program for your ChatGPT or Claude account couldn’t update. Open Account status in Setup to retry.'
    return ''


def read_activity():
    # Read only when the user asks. Don't start WSL just to show the welcome page.
    relative = '.local/state/resonance-runner/activity.json'
    if WINDOWS:
        distro = Folders.load().distro
        if distro.casefold() not in running_distros(environment()):
            return None  # A status refresh must not reboot a stopped distribution.
        cmd = [str(windows_dir() / 'wsl.exe'), '-d', distro, '-u', 'resonance', '--exec',
               'cat', '/home/resonance/' + relative]
        response = run_hidden(cmd, environment(), timeout=5)
        if response.returncode:
            return None
        return json.loads(response.stdout)
    state = Path(os.environ.get('XDG_STATE_HOME') or Path.home() / '.local/state')
    return json.loads((state / 'resonance-runner/activity.json').read_text(encoding='utf-8'))


def gui(smoke=False):
    import tkinter as tk
    from account_ui import AccountPages
    import background
    from history import UsageHistory, readings
    from tkinter import filedialog, messagebox, simpledialog, ttk
    root = tk.Tk()
    version = (ROOT if getattr(sys, 'frozen', False) else Path(__file__).parent) / 'VERSION'
    current_version = version.read_text(encoding='ascii').strip()
    root.title('Resonance Setup ' + current_version)
    if '--askpass' in sys.argv:
        root.withdraw()
        password = simpledialog.askstring('Resonance Setup', 'Linux administrator password for system packages and services:', show='•', parent=root)
        if password is None:
            return 1
        print(password, flush=True)
        return 0
    # Match the dashboard palette, mark and segmented setup progress.
    bg, card, surface, border = '#0d0e11', '#191b20', '#131417', '#30323a'
    white, silver, muted = '#f3f4f5', '#c3c8d1', '#9ca2af'
    red, accent = '#d82b39', '#ff646e'
    family = 'Segoe UI' if WINDOWS else 'Noto Sans'
    root.configure(bg=bg)
    root.minsize(620, 580)
    style = ttk.Style()
    style.theme_use('clam')
    style.configure('.', font=(family, 10), background=card, foreground=white, bordercolor=border,
                    lightcolor=border, darkcolor=border, focuscolor=accent)
    style.configure('TButton', padding=(12, 8), background='#23262c', foreground=white, borderwidth=1)
    style.map('TButton', background=[('active', '#30323a')], foreground=[('disabled', muted)])
    style.configure('Next.TButton', background=red, foreground='white', font=(family, 10, 'bold'), borderwidth=0)
    style.map('Next.TButton', background=[('active', '#ed3745')])
    style.configure('Stop.TButton', foreground=accent, background='#351b22', bordercolor='#6e0b12')
    style.map('Stop.TButton', background=[('active', '#6e0b12')])
    for item in ('TRadiobutton', 'TCheckbutton'):
        style.configure(item, padding=(8, 6), indicatorbackground=bg, indicatorforeground=white)
        style.map(item, background=[('active', '#23262c'), ('selected', '#351b22')],
                  indicatorbackground=[('selected', red)], foreground=[('disabled', muted)])
    style.configure('TMenubutton', padding=(9, 8), background='#23262c', foreground=white, arrowcolor=white)
    style.map('TMenubutton', background=[('active', '#30323a')])
    style.configure('TEntry', padding=7, fieldbackground=surface, foreground=white, insertcolor=white)
    style.map('TEntry', bordercolor=[('focus', accent)], fieldbackground=[('readonly', surface)], foreground=[('readonly', silver)])
    style.configure('Horizontal.TProgressbar', background='#f85e69', troughcolor=surface, lightcolor=red, darkcolor=red, thickness=12)
    header = tk.Frame(root, bg=bg, padx=24, pady=14)
    header.pack(fill='x')
    icon_path = ROOT / 'apple-touch-icon.png' if getattr(sys, 'frozen', False) else ROOT.parent / 'web/public/apple-touch-icon.png'
    icon = tk.PhotoImage(file=str(icon_path)).subsample(4)
    root.iconphoto(True, icon)
    tk.Label(header, image=icon, bg=bg).pack(side='left', padx=(0, 10))
    tk.Label(header, text='RESONANCE', bg=bg, fg=white, font=(family, 14, 'bold')).pack(side='left')
    tk.Label(header, text='SCOUTING', bg=bg, fg=muted, font=(family, 14, 'bold')).pack(side='left')
    tk.Label(header, text='WINDOWS  /  WSL 2' if WINDOWS else 'LINUX', bg=bg, fg=muted, font=(family, 9, 'bold')).pack(side='right')
    rail = tk.Frame(root, bg=bg)
    rail.pack(fill='x', padx=22, pady=(0, 12))
    bars = []
    for caption in ('Computer', 'Folders', 'Connection', 'Keys'):
        slot = tk.Frame(rail, bg=bg)
        slot.pack(side='left', fill='x', expand=True, padx=3)
        line = tk.Frame(slot, height=3, bg=border)
        line.pack(fill='x')
        label = tk.Label(slot, text=caption, font=(family, 9), bg=bg, fg=muted)
        label.pack(anchor='w', pady=(3, 0))
        bars.append((line, label))
    style.configure('Footer.TFrame', background=bg)
    footer = ttk.Frame(root, padding=(20, 16), style='Footer.TFrame')
    footer.pack(side='bottom', fill='x')
    panel = ttk.Frame(root, padding=(22, 17), relief='solid', borderwidth=1)
    panel.pack(fill='both', expand=True, padx=24)
    hosted = tk.BooleanVar(value=True)
    mode = tk.StringVar(value='local')  # 'account': no GPU, the pages are in account_ui.py
    local_ai = tk.BooleanVar(value=True)
    vendor = tk.StringVar(value='nvidia')
    values = {k: tk.StringVar() for k in FIELDS}
    values['name'].set('Team PC')
    values['db'].set('scouting')
    defaults = Folders.load()
    existing = None
    location = tk.StringVar(value=defaults.install)
    models = tk.StringVar(value=defaults.models)
    startup = tk.BooleanVar(value=False)
    events = queue.Queue()
    running = stopping = updating = moving = False
    session = None
    installer = reader = None
    timer = None

    def schedule(delay, callback):
        # Only one page owns a timer. Never leave a poll behind when navigating
        # away or cancelling the install, especially one that can contact WSL.
        nonlocal timer
        def tick():
            nonlocal timer
            timer = None
            callback()
        timer = root.after(delay, tick)

    def text(msg, title=False):
        lbl = ttk.Label(panel, text=msg, wraplength=532, justify='left', foreground=white if title else silver,
                        font=(family, 17, 'bold') if title else (family, 10))
        lbl.pack(anchor='w', pady=(0, 12))
        lbl.bind('<Configure>', lambda e: lbl.configure(wraplength=max(280, panel.winfo_width() - 52)))
        return lbl

    def page(step, title, number=0):
        nonlocal timer
        if timer is not None:
            root.after_cancel(timer)
            timer = None
        for parent in (panel, footer):
            for w in parent.winfo_children():
                if isinstance(w, ttk.Progressbar):
                    w.stop()
                w.destroy()
        if not number:
            rail.pack_forget()
        elif not rail.winfo_manager():
            rail.pack(fill='x', before=footer, padx=22, pady=(0, 12))
        bars[-1][1].configure(text='Install' if local_ai.get() else 'Keys')
        bars[1][1].configure(text='AI account' if mode.get() == 'account' else 'Folders')
        for index, (line, label) in enumerate(bars, 1):
            line.configure(bg=accent if index == number else '#6e0b12' if index < number else border)
            label.configure(fg=white if index == number else muted)
        ttk.Label(panel, text=step, foreground=accent, font=(family, 9, 'bold')).pack(anchor='w', pady=(0, 4))
        return text(title, True)

    def button(title, fn, primary=True, danger=False):
        style = 'Stop.TButton' if danger else 'Next.TButton' if primary else 'TButton'
        ttk.Button(footer, text=title, command=fn, style=style).pack(side='right' if primary else 'left', padx=4)

    def field(key, label, secret=False):
        ttk.Label(panel, text=label).pack(anchor='w')
        ttk.Entry(panel, textvariable=values[key], show='•' if secret else '').pack(fill='x', pady=(3, 9))

    def start():
        nonlocal existing
        if WINDOWS:
            current = installed_distro_dir(Folders.load().distro)
            if current and current != existing:
                location.set(str(current))
            existing = current
        page('01   /   COMPUTER', 'What should this PC run?', 1)
        modes = ttk.Frame(panel)
        modes.pack(anchor='w', pady=(0, 6))
        detail = text('')

        account = mode.get() == 'account'

        def mode_changed():
            local_ai.set(mode.get() != 'full')
            if account != (mode.get() == 'account'):
                start()  # the GPU questions don't apply
                return
            bars[-1][1].configure(text='Install' if local_ai.get() else 'Keys')
            detail.configure(text=('Your ChatGPT or Claude account ranks teams. No graphics card, model download or video keys. Any computer that stays on and online will do.' if account else
                                   'Recommended with RunPod video. This PC runs the ranking model only, even without a rental. No video keys or tracking models needed.' if local_ai.get() else
                                   'Process video here as well. Allow 20–40 minutes, 16 GB VRAM, 32 GB RAM and 60 GB free. Have your TBA and Hugging Face keys ready.'))
        for label, value in [('ChatGPT or Claude account · No GPU', 'account'), ('AI insights only · Local GPU', 'local'), ('Parallax + AI insights · Local GPU', 'full')]:
            ttk.Radiobutton(modes, text=label, variable=mode, value=value, command=mode_changed).pack(fill='x', pady=1)
        mode_changed()
        if account:
            pass
        elif WINDOWS:
            text('Install your Windows GPU driver first. Setup uses Ubuntu 24.04 in WSL 2.')
            row = ttk.Frame(panel)
            row.pack(fill='x', pady=(0, 10))
            for name, code in [('NVIDIA', 'nvidia'), ('AMD Radeon', 'amd')]:
                ttk.Radiobutton(row, text=name, variable=vendor, value=code).pack(side='left', padx=(0, 8))
        else:
            text('AMD cards need ROCm. Linux will ask for permission to install system packages.')
        ttk.Label(panel, text='Where does your team scout?', foreground=muted).pack(anchor='w', pady=(0, 5))
        for title, value in [('Hosted — scout.chatfieldrobotics.org', True), ('Self-hosted CouchDB', False)]:
            ttk.Radiobutton(panel, text=title, variable=hosted, value=value).pack(fill='x', pady=2)
        ttk.Button(panel, text='Check for updates', command=update_app).pack(side='left', anchor='n', pady=(12, 0))
        if existing:
            ttk.Button(panel, text='Move WSL disk', command=move_page).pack(side='left', anchor='n', padx=8, pady=(12, 0))
        if background.installed():
            button('Account status', accounts.open_installed, False)
        if not account:
            button('Performance dashboard', open_desktop if packaged and existing else monitor, False)
            if WINDOWS:
                button('Stop WSL & exit', stop, False, True)
        button('Continue', accounts.choose if account else storage)

    def update_app():
        nonlocal updating
        updating = True
        page('DESKTOP UPDATE', 'Resonance Setup ' + current_version)
        info = text('Checking for a newer desktop release…')
        bar = ttk.Progressbar(panel, mode='indeterminate')
        bar.pack(fill='x', pady=12)
        bar.start()
        detail = text('')
        replies = queue.Queue()

        def check_or_install(release=None):
            try:
                if not release:
                    replies.put(('checked', updates.latest(current_version)))
                    return
                _, name, digest = release
                # Atomic replacement needs the same filesystem; packages are opened separately.
                directory = Path.home() / 'Downloads' if name in (updates.DEB, updates.ARCH) else Path(sys.executable).resolve().parent
                path = updates.download(name, digest, directory, lambda n, total: replies.put(('progress', (n, total))))
                replies.put(('applying', None))
                replies.put(('done', updates.apply(path, digest, environment())))
            except SetupError as exc:
                replies.put(('failed', str(exc)))
            except Exception:
                replies.put(('failed', 'Update failed. Check internet access and folder permissions, then try again.'))

        def poll():
            nonlocal updating
            while not replies.empty():
                kind, result = replies.get_nowait()
                if kind == 'progress':
                    done, total = result
                    if total:
                        bar.stop()
                        bar.configure(mode='determinate', value=100 * done / total)
                    detail.configure(text=size(done) + (' of ' + size(total) if total else ' downloaded'))
                    continue
                if kind == 'applying':
                    info.configure(text='Download verified. Applying the update…')
                    continue
                if kind == 'checked' and result:
                    if messagebox.askyesno('Update Resonance Setup?',
                                           f'Download and install version {result[0]}? Setup may restart. '
                                           'The new app upgrades an idle runner without changing models or keys.', parent=root):
                        info.configure(text='Downloading ' + result[1])
                        threading.Thread(target=check_or_install, args=(result,), daemon=True).start()
                        continue
                    result = 'Update declined.'
                updating = False
                if kind == 'done' and result is None:
                    root.destroy()
                    return
                bar.stop()
                bar.pack_forget()
                info.configure(text=result or 'You have the latest version of Resonance Setup.')
                button('Back to setup', start, False)
                if kind == 'failed':
                    button('Retry', update_app)
                return
            schedule(100, poll)

        threading.Thread(target=check_or_install, daemon=True).start()
        poll()

    def folder(label, value, wsl=False):
        ttk.Label(panel, text=label).pack(anchor='w')
        row = ttk.Frame(panel)
        row.pack(fill='x', pady=(4, 9))
        entry = ttk.Entry(row, textvariable=value)
        entry.pack(side='left', fill='x', expand=True)

        def select(path):
            value.set(str(path))
            entry.xview_moveto(1)

        def browse():
            initial = Path(value.get() or Path.home())
            while not initial.is_dir() and initial != initial.parent:
                initial = initial.parent
            selected = filedialog.askdirectory(parent=root, title=label, initialdir=str(initial))
            if selected:
                select(Path(selected))

        if wsl:
            drives = windows_drives()
            if drives:
                picker = ttk.Menubutton(row, text='WSL drive')
                menu = tk.Menu(picker, tearoff=False, bg=surface, fg=white, activebackground=red, activeforeground=white)
                for drive, free in drives:
                    menu.add_command(label=f'{drive}   ·   {size(free)} free',
                                     command=lambda d=drive: select(d / 'Resonance' / 'WSL'))
                picker.configure(menu=menu)
                picker.pack(side='left', padx=(8, 0))
        ttk.Button(row, text='Browse…', command=browse).pack(side='left', padx=(8, 0))

    def move_page(back=start):
        page('WINDOWS  /  STORAGE', 'Move WSL disk')
        text(f'Current Resonance-GPU folder: {existing}')
        target = tk.StringVar()
        folder('New WSL disk folder', target, wsl=True)
        text('Choose a drive or browse to an empty folder. Parallax, its settings and models inside WSL move together. Separate model folders and Windows’ WSL software stay where they are.')
        text('Wait until any match finishes. Moving stops Resonance-GPU and can take several minutes. You won’t need to reinstall or enter keys.')

        def confirm():
            destination = Path(target.get())
            if not destination.is_absolute() or destination == existing:
                messagebox.showerror('Check the folder', 'Choose a different, absolute WSL disk folder.', parent=root)
                return
            prompt = (f'From: {existing}\nTo: {destination}\n\nStop Resonance-GPU, including any active job, '
                      'and move its disk? The move cannot be cancelled.')
            if messagebox.askyesno('Move WSL disk?', prompt, default='no', parent=root):
                move_disk(destination, back)

        button('Back', back, False)
        button('Move disk', confirm)

    def move_disk(destination, back):
        nonlocal moving
        moving = True
        page('WINDOWS  /  STORAGE', 'Moving WSL disk')
        status = text('Checking the destination…')
        bar = ttk.Progressbar(panel, mode='indeterminate')
        bar.pack(fill='x', pady=12)
        bar.start()
        duration = text('')
        text('Leave Setup open and keep your computer on until the move finishes.')
        replies = queue.Queue()
        started = time.monotonic()

        def work():
            try:
                if reader:
                    reader.join()
                warning = move_wsl_disk(existing, destination, environment(), lambda msg: replies.put(('progress', msg)))
                replies.put(('done', warning))
            except (SetupError, OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as exc:
                replies.put(('failed', str(exc)))

        def poll():
            nonlocal moving, existing
            duration.configure(text=elapsed(time.monotonic() - started) + ' elapsed')
            while not replies.empty():
                kind, msg = replies.get_nowait()
                if kind == 'progress':
                    status.configure(text=msg)
                    continue
                moving = False
                if kind == 'failed':
                    page('WINDOWS  /  STORAGE', 'Could not confirm the move')
                    text(msg)
                    existing = installed_distro_dir(Folders.load().distro)
                    if existing:
                        location.set(str(existing))
                        button('Back', lambda: move_page(back), False)
                else:
                    existing = destination
                    location.set(str(existing))
                    page('WINDOWS  /  STORAGE', 'WSL disk moved')
                    text(f'Resonance-GPU is now stored in {existing}.')
                    if msg:
                        text(msg)
                    text('Resonance is stopped. To run it again, choose Performance dashboard → Start Resonance.')
                    button('Back', back, False)
                    button('Performance dashboard', monitor, False)
                button('Done', root.destroy)
                return
            schedule(100, poll)

        threading.Thread(target=work).start()
        poll()

    def storage():
        nonlocal existing
        page('02   /   STORAGE', 'Choose your folders', 2)
        if WINDOWS:
            # A previous attempt may have created the disk before downloads failed.
            existing = installed_distro_dir(Folders.load().distro)
            folder('WSL disk folder', location, wsl=True)
            if existing:
                text(f'Keep {existing} to reuse that disk. Choose a different empty folder for a fresh installation. The old disk will not be moved or deleted.')
            else:
                text('Choose a drive or browse to an empty folder. Setup creates the Ubuntu disk here.')
        else:
            checkout = str(Path.home() / 'parallax/frc-vision-scorer')
            ai_folder = str(Path.home() / '.local/share/resonance-insights')
            if location.get() in (checkout, ai_folder):
                location.set(ai_folder if local_ai.get() else checkout)
            folder('Installation folder', location)
            text('Choose an empty folder for the local model environment.' if local_ai.get() else 'Choose an empty folder for Parallax or select its existing checkout. Git LFS tracking weights stay with Parallax.')
        folder('Model downloads', models)
        text(('Qwen model files.' if local_ai.get() else 'Qwen, the bumper reader and other model caches.') + ' Leave blank to reuse the default cache' +
             (' inside WSL.' if WINDOWS else ' in your home folder.') + ' Changing folders does not move existing files.')
        if WINDOWS:
            ttk.Checkbutton(panel, text='Start Resonance when I sign in to Windows', variable=startup).pack(anchor='w')
            text('Otherwise, use Performance dashboard → Start Resonance when you need it.')

        def validate():
            try:
                Folders(location.get(), models.get()).validate(existing, insights_only=local_ai.get())
            except (SetupError, OSError) as exc:
                messagebox.showerror('Check the folders', str(exc))
                return
            pairing()
        button('Back', start, False)
        button('Continue', validate)

    def pairing():
        page('03   /   CONNECTION', 'Connect to your team', 3)
        field('name', 'Computer name')
        if hosted.get():
            text('In the dashboard’s AI insights setup, create a connection key. Use the same computer name above and paste the key below. Keep it private.')
            field('key', 'Agent key (rsa_…)', True)
        else:
            field('server', 'CouchDB URL, including https:// or http://')
            field('db', 'Database')
            field('team', 'Your team number')
            field('user', 'Username (if required)')
            field('password', 'Password (if required)', True)
        button('Back', accounts.choose if mode.get() == 'account' else storage, False)
        button('Continue', accounts.ready if mode.get() == 'account' else credentials)

    def credentials():
        if local_ai.get():
            page('04   /   LOCAL AI', 'Ready to install AI insights', 4)
            text('Setup installs GPU libraries, a Qwen ranking model and a background runner on this computer. It does not install Parallax or start a rental.')
            text('Select RunPod video + local AI insights in Settings → AI insights. Choose the active event under Events. RunPod keys belong on the website, not here.')
            button('Back', pairing, False)
            button('Install and connect', launch)
            return
        page('04   /   PARALLAX', 'Add your service keys', 4)
        text('Keys are stored on this computer for Parallax and the runner. Reinstalling replaces the saved connection and keys.')
        for key, label, url in [('tba', 'The Blue Alliance read key', 'https://www.thebluealliance.com/account'),
                                ('hf', 'Hugging Face read token with SAM 3 access', 'https://huggingface.co/facebook/sam3')]:
            field(key, label, True)
            ttk.Button(panel, text='Open ' + ('The Blue Alliance' if key == 'tba' else 'SAM 3 access page'),
                       command=lambda link=url: webbrowser.open(link)).pack(anchor='w', pady=(0, 10))
        field('jev', 'Jev token (optional; leave blank to install the bumper reader)', True)
        button('Back', pairing, False)
        button('Install and connect', launch)

    def enable_wsl():
        import ctypes
        if not messagebox.askyesno('Install WSL?', 'Windows will ask for administrator approval. Restart Windows afterwards, then reopen Setup.'):
            return
        run = ctypes.windll.shell32.ShellExecuteW
        run.argtypes = [ctypes.c_void_p, *([ctypes.c_wchar_p] * 4), ctypes.c_int]
        run.restype = ctypes.c_void_p
        code = run(None, 'runas', str(windows_dir() / 'wsl.exe'), '--install --no-distribution', None, 1)
        if not code or code <= 32:
            messagebox.showerror('WSL', 'Windows could not start WSL setup. Install Windows Subsystem for Linux in Microsoft Store.')
        elif not existing:
            # Windows enables WSL first; the chosen Ubuntu disk is created after reboot.
            try:
                Folders(location.get(), models.get(), Folders.load().distro).save()
            except OSError:
                messagebox.showwarning('WSL', 'Could not save your folders. Choose them again after restarting Windows.')

    def stop():
        """Cancel the current setup, then stop only our WSL distro if on Windows."""
        nonlocal stopping
        if stopping:
            return
        warning = ('Cancel installation and exit? Partial downloads will remain for the next attempt. '
                   'Interrupting a package install may require a repair.' if running else 'Exit Resonance Setup?')
        if WINDOWS:
            warning += ('\n\nThis will stop Resonance-GPU, including any match in progress. '
                        'Other WSL distributions stay running. Installed files are not deleted.')
        if not messagebox.askyesno('Stop Resonance?' if WINDOWS else 'Cancel installation?', warning, parent=root):
            return
        stopping = True
        if session:
            session.cancelled.set()
        page('EXIT', 'Stopping Resonance-GPU…' if WINDOWS else 'Cancelling installation…')
        text('Waiting for setup to stop. This may take a few seconds.')
        stopped = queue.Queue()

        def cleanup():
            try:
                if session:
                    session.cancel()
                # An in-flight activity read or keep-alive launch must finish
                # before the final terminate. No more polls run on this page.
                for worker in (reader, installer):
                    if worker:
                        worker.join(timeout=15 if worker is reader else 3)
                if WINDOWS and (not session or session.distro):
                    stop_wsl(environment(), session.distro if session else Folders.load().distro)
                if installer and installer.is_alive():
                    installer.join(timeout=5)
                    if installer.is_alive():
                        raise SetupError('Setup is still stopping. Retry in a few seconds.')
                stopped.put(None)
            except SetupError as exc:
                stopped.put(str(exc))
            except (OSError, subprocess.TimeoutExpired):
                stopped.put('Could not verify shutdown. Check Windows Subsystem for Linux and retry.' if WINDOWS
                            else 'Could not stop all setup processes. Check system permissions and retry.')

        def check_stopped():
            nonlocal stopping, running
            if stopped.empty():
                schedule(100, check_stopped)
                return
            error = stopped.get_nowait()
            if not error:
                root.destroy()
                return
            stopping = False
            running = bool(installer and installer.is_alive())
            page('SHUTDOWN', 'Could not confirm shutdown')
            text(error)
            button('Retry', stop)
            if not running:
                button('Exit anyway', root.destroy, False)

        threading.Thread(target=cleanup, daemon=True).start()
        check_stopped()

    def open_desktop(resume=False):
        nonlocal updating
        updating = True
        page('RESONANCE DESKTOP', 'Starting Resonance…' if resume else 'Checking the installed runner…')
        text('Setup updates the runner only when idle. Your keys, services and model folders stay configured.')
        bar = ttk.Progressbar(panel, mode='indeterminate')
        bar.pack(fill='x', pady=12)
        bar.start()
        replies = queue.Queue()

        def work():
            warning = upgrade_account_program(current_version)
            try:
                if reader:
                    reader.join()
                env = environment()
                state = upgrade_local(env, resume=resume)
                if state not in ('missing', 'unmanaged', 'newer'):
                    try:
                        updates.install_launcher(current_version, env)
                    except (OSError, SetupError, subprocess.SubprocessError):
                        warning += ' Close older app windows and reopen this installer to update the shortcut.'
                replies.put((state, warning))
            except (OSError, SetupError, ValueError, subprocess.SubprocessError):
                replies.put(('failed', warning))

        def poll():
            nonlocal updating
            if replies.empty():
                schedule(100, poll)
                return
            updating = False
            state, warning = replies.get_nowait()
            if state == 'missing':
                start()
                return
            notices = {'current': '', 'updated': f'Runner upgraded to {current_version}.',
                       'newer': 'A newer runner is installed. Check for desktop updates.',
                       'stopped': 'Updated the stopped runner. Start its user service to resume.',
                       'asleep': 'WSL is stopped. Start Resonance to apply any pending update.',
                       'busy': 'Update pending. Setup will retry when the runner reports idle.',
                       'unmanaged': 'Custom or incomplete installation. Automatic upgrade skipped.'}
            notice = notices.get(state, 'Runner upgrade failed. Check free space and the user service, then retry.')
            monitor(notice + warning, state)

        threading.Thread(target=work).start()
        poll()

    def monitor(notice='', state=''):
        title = page('PERFORMANCE   /   LOCAL ACTIVITY', 'Checking the runner…')
        if notice:
            text(notice)
        adapter = ttk.Label(panel, text='Waiting for usage readings', font=(family, 10, 'bold'), wraplength=528)
        adapter.pack(anchor='w', pady=(0, 6))
        names = ('GPU load', 'VRAM', 'WSL CPU' if WINDOWS else 'CPU', 'WSL RAM' if WINDOWS else 'RAM')
        history = UsageHistory(panel, names, family, surface, border, white, muted)
        sample = ttk.Label(panel, foreground=muted, wraplength=528)
        sample.pack(anchor='w', pady=(5, 10))
        ttk.Label(panel, text='AI INSIGHTS', font=(family, 9, 'bold')).pack(anchor='w')
        model = text('')
        ttk.Label(panel, text='PARALLAX', font=(family, 9, 'bold')).pack(anchor='w')
        match = text('Waiting for status…')
        bar = ttk.Progressbar(panel, mode='determinate', maximum=100)
        bar.pack(fill='x', pady=(0, 10))
        fresh = ttk.Label(panel, foreground=muted, wraplength=528)
        fresh.pack(anchor='w')
        retry_after = time.monotonic() + 30
        button('Back to setup', start, False)
        button('Check for updates', update_app, False)
        if WINDOWS:
            button('Stop WSL & exit', stop, False, True)
            def resume():
                if getattr(sys, 'frozen', False):
                    open_desktop(resume=True)
                    return
                distro = Folders.load().distro
                if not installed_distro_dir(distro):
                    messagebox.showinfo('Not installed', 'Finish setup on this computer first.')
                    return
                try:
                    keep_wsl(environment(), distro)
                    fresh.configure(text=f'Starting {distro}…')
                except OSError:
                    messagebox.showerror('WSL', 'Could not start Resonance-GPU.')
            wake = ttk.Button(panel, text='Start Resonance', command=resume)
        if state == 'failed':
            ttk.Button(panel, text='Retry upgrade', command=open_desktop).pack(anchor='w')
        button('Done', root.destroy)
        responses = queue.Queue()

        def read():
            try:
                doc = read_activity()
                now = time.time() * 1000
                idle = (isinstance(doc, dict) and doc.get('phase') in ('idle', 'error') and doc.get('reachable')
                        and not doc.get('job') and (doc.get('insights') or {}).get('state') != 'running')
                result = describe(doc, now), performance(doc, now), idle, doc is None, readings(doc, now), (doc or {}).get('intervalS')
            except (SetupError, OSError, ValueError, TypeError, AttributeError, subprocess.TimeoutExpired):
                result = describe(None, 0), performance(None, 0), False, True, [], None
            responses.put(result)

        def check():
            nonlocal reader
            if stopping or not title.winfo_exists():
                return
            reader = threading.Thread(target=read, daemon=True)
            reader.start()
            schedule(100, poll)

        def poll():
            if not title.winfo_exists():
                return
            if responses.empty():
                schedule(100, poll)
                return
            activity, counters, idle, unavailable, samples, interval = responses.get_nowait()
            event, task, percent, info, age = activity
            gpu, values_now, sampled = counters
            if WINDOWS:
                if unavailable and state != 'failed':
                    wake.pack(anchor='w', pady=(8, 0))
                else:
                    wake.pack_forget()
            if state == 'asleep' and unavailable:
                event, task, info = 'Resonance is stopped', 'Not running', 'Not running'
            elif state == 'asleep' or (state == 'busy' and time.monotonic() >= retry_after and idle):
                open_desktop()
                return
            adapter.configure(text=gpu)
            sample.configure(text=sampled)
            history.update(values_now, samples, time.time() * 1000, interval)
            title.configure(text=event)
            match.configure(text=task if percent is None else f'{percent:.0f}% · {task}')
            if percent is not None:
                bar.configure(value=percent)
                if not bar.winfo_manager():
                    bar.pack(fill='x', after=match, pady=(0, 18))
            else:
                bar.pack_forget()
            model.configure(text=info)
            fresh.configure(text=age)
            schedule(3000, check)

        if smoke:
            responses.put((describe(None, 0), performance(None, 0), False, True, [], None))
            poll()
        else:
            check()

    def launch():
        nonlocal running, session, installer
        only = local_ai.get()
        try:
            payload = form_bytes({k: v.get() for k, v in values.items()}, hosted.get(), only)
        except SetupError as e:
            messagebox.showerror('Check setup details', str(e))
            return
        gpu = vendor.get()
        folders = Folders(location.get(), models.get(), Folders.load().distro if WINDOWS else DISTRO)
        sign_in = startup.get()
        session = SetupSession()
        began = time.monotonic()
        running = True
        page('INSTALLATION', 'Connecting your computer…', 5)
        button('Cancel & stop WSL' if WINDOWS else 'Cancel & exit', stop, False, True)
        label = text('Preparing setup')
        bar = ttk.Progressbar(panel, mode='indeterminate')
        bar.pack(fill='x', pady=15)
        bar.start()
        detail = text('')
        clock = text('')
        text('The first download can take a while. Cancelling leaves partial downloads on disk.')
        if WINDOWS:
            text('Cancel stops only Resonance-GPU, not your other WSL distributions.')

        def work():
            try:
                notice = install(payload, lambda msg: events.put(('progress', msg)), gpu,
                                 session=session, folders=folders, startup=sign_in, insights_only=only)
                events.put(('done', notice))
            except Cancelled:
                return
            except SetupError as e:
                events.put(('failed', str(e)))
            except Exception:
                events.put(('failed', 'Could not finish setup. Check permissions, disk space and network access.'))

        def poll():
            nonlocal running
            if stopping or not clock.winfo_exists():
                return
            clock.configure(text='Elapsed: ' + elapsed(time.monotonic() - began))
            while not events.empty():
                kind, msg = events.get_nowait()
                if kind == 'progress':
                    if isinstance(msg, Transfer):
                        bar.stop()
                        bar.configure(mode='determinate', value=msg.percent)
                        label.configure(text=msg.label)
                        detail.configure(text=f'{msg.percent:.0f}%  ·  {msg.detail}')
                    else:
                        label.configure(text=msg)
                        detail.configure(text='')
                        bar.stop()
                        bar.configure(mode='indeterminate')
                        bar.start()
                    continue
                running = False
                bar.stop()
                if kind == 'failed':
                    stage = label.cget('text')
                    page('SETUP PAUSED', stage)
                    text(msg)
                    if WINDOWS and msg.startswith('Install WSL'):
                        ttk.Button(panel, text='Install WSL', command=enable_wsl).pack(anchor='w')
                    button('Back', credentials, False)
                    if WINDOWS:
                        button('Stop WSL & exit', stop, False, True)
                    button('Retry', launch)
                else:
                    page('SERVICES STARTED', 'Finish in the dashboard', 5)
                    for key in ('key', 'password', 'tba', 'hf', 'jev'):
                        values[key].set('')
                    if msg:
                        text(msg)
                    text('Choose Enable AI insights in the setup guide and set the active event under Events. The GPU can rank teams without starting video analysis.')
                    ttk.Button(panel, text='Performance dashboard', command=monitor).pack(anchor='w')
                    if hosted.get():
                        button('Open AI insights', lambda: webbrowser.open(SITE + '#/settings/ai-insights'), False)
                    if WINDOWS:
                        text('Done leaves Resonance running. Stop WSL & exit closes it for this session.')
                        button('Stop WSL & exit', stop, False, True)
                    button('Done', root.destroy)
                return
            schedule(200, poll)
        installer = threading.Thread(target=work, daemon=True)
        installer.start()
        poll()

    def close():
        if stopping:
            return
        if moving:
            messagebox.showinfo('Moving WSL disk', 'Wait for the disk move to finish before closing Setup.', parent=root)
            return
        if accounts.busy:
            messagebox.showinfo('Resonance Setup', 'Wait for this step to finish.')
            return
        if updating:
            messagebox.showinfo('Updating', 'Wait for the desktop update to finish.')
            return
        if running:
            stop()
        else:
            root.destroy()
    def account_form():
        form = {k: v.get() for k, v in values.items()}
        form_bytes(form, hosted.get(), True)  # the same checks as the GPU installer
        return form, hosted.get()

    def clear_secrets():
        for key in ('key', 'password'):
            values[key].set('')

    accounts = AccountPages(SimpleNamespace(root=root, panel=panel, page=page, text=text, button=button, schedule=schedule, start=start,
                                            pairing=pairing, form=account_form, clear_secrets=clear_secrets), current_version, SITE)
    root.protocol('WM_DELETE_WINDOW', close)
    packaged = getattr(sys, 'frozen', False) and not smoke
    if packaged and (installed_distro_dir(defaults.distro) if WINDOWS else
                     (Path.home() / '.local/share/resonance-runner/run-runner.sh').is_file()):
        open_desktop()
    elif background.installed() and not smoke:
        mode.set('account')
        accounts.open_installed()
    else:
        start()
    if smoke:
        for source in ('chatgpt', 'key'):
            mode.set('account')
            accounts.source.set(source)
            start()
            accounts.choose()
            accounts.ready()
        accounts.status()
        mode.set('local')
        storage()
        pairing()
        credentials()
        monitor()
        root.update()
        root.destroy()
    else:
        root.mainloop()
    return 0


if __name__ == '__main__':
    find_certificates()
    if '--background' in sys.argv:
        import background
        sys.exit(background.run())
    if '--smoke-test' in sys.argv:
        import tkinter
        import account_ui  # and through it the agent's modules
        tkinter.Tcl()
        sys.exit(0 if all((ROOT / name).is_file() for name in FILES) else 1)
    sys.exit(gui('--smoke-gui' in sys.argv))
