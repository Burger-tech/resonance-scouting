"""Resonance Setup. Run as a normal desktop user, never as root."""
from __future__ import annotations

import io
import json
import os
import time
from pathlib import Path
import queue
import re
import shlex
import subprocess
import sys
import tempfile
import threading
from urllib.parse import urlsplit
import webbrowser

from activity import Transfer, describe, elapsed, transfer

WINDOWS = sys.platform == 'win32'
ROOT = Path(sys._MEIPASS) if getattr(sys, 'frozen', False) else Path(__file__).resolve().parents[1] / 'agent'
FILES = ('connect-gpu.sh', 'setup_progress.py', 'parallax_runner.py', 'resonance_agent.py', 'insights.py', 'insights_llm.py')
DISTRO = 'Resonance-GPU'
SITE = 'https://scout.chatfieldrobotics.org/'
# Must match the --desktop read loop in connect-gpu.sh.
FIELDS = ('name', 'key', 'server', 'db', 'user', 'password', 'team', 'tba', 'hf', 'jev')
PROGRESS = {
    'Downloading tracking': 'Downloading Parallax tracking models',
    'Checking the GPU': 'Checking GPU and driver', 'Installing ROCm': 'Installing AMD support in Ubuntu',
    'Installing Parallax': 'Installing system packages', 'Parallax in ': 'Getting Parallax and its tracking models',
    'Building Parallax': 'Installing GPU libraries', "Parallax's keys": 'Configuring Parallax',
    "Parallax's own bumper": 'Downloading the bumper reader', 'The Resonance runner': 'Installing the runner',
    'AI insights': 'Downloading the ranking model', 'Installing the services': 'Starting background services',
    'Waiting for the runner': 'Checking the runner',
}


class SetupError(Exception):
    pass


def form_bytes(values: dict[str, str], hosted: bool) -> bytes:
    form = {k: values.get(k, '').strip() if k != 'password' else values.get(k, '') for k in FIELDS}
    for key in (('server', 'db', 'user', 'password', 'team') if hosted else ('key',)):
        form[key] = ''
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
        if key == 'jev' and not form[key]:
            continue
        if not re.fullmatch(r'[A-Za-z0-9_./+=:-]{8,500}', form[key]):
            raise SetupError(f'Check the {label}. Paste only the key, without quotes.')
    return ''.join(form[k] + '\0' for k in FIELDS).encode()


def environment() -> dict[str, str]:
    # Do not let a PyInstaller library path or inherited CLI overrides change setup.
    env = {k: v for k, v in os.environ.items() if not k.startswith(('RESONANCE_', '_PYI_', 'LD_LIBRARY_PATH', 'SUDO_ASKPASS', 'BASH_ENV', 'WSLENV'))}
    if os.environ.get('LD_LIBRARY_PATH_ORIG'):
        env['LD_LIBRARY_PATH'] = os.environ['LD_LIBRARY_PATH_ORIG']
    env.update(PYINSTALLER_RESET_ENVIRONMENT='1', GIT_TERMINAL_PROMPT='0', WSL_UTF8='1')
    return env


def askpass(wrapper: Path) -> None:
    argv = [sys.executable]
    if not getattr(sys, 'frozen', False):
        argv += [str(Path(__file__).resolve())]
    wrapper.write_text('#!/bin/sh\nexec ' + shlex.join(argv + ['--askpass']) + '\n')
    wrapper.chmod(0o700)


def run_hidden(cmd, env, *, script=None, timeout=60):
    return subprocess.run(cmd, input=script, env=env, capture_output=True, timeout=timeout,
                          creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))


def windows_dir():
    return Path(os.environ['SystemRoot']) / 'System32'


def wsl_setup(env, progress):
    """Only manage our own WSL distribution. No permanent sudo rule or Linux password."""
    wsl = str(windows_dir() / 'wsl.exe')
    progress('Checking Windows Subsystem for Linux')
    if not Path(wsl).is_file() or run_hidden([wsl, '--version'], env).returncode:
        raise SetupError('Install WSL using the button below, restart Windows, then reopen Setup.')
    listed = run_hidden([wsl, '--list', '--quiet'], env)
    distros = listed.stdout.replace(b'\x00', b'').decode(errors='replace').splitlines()
    if DISTRO not in distros:
        progress('Installing a dedicated Ubuntu 24.04 environment')
        install = run_hidden([wsl, '--install', 'Ubuntu-24.04', '--name', DISTRO, '--no-launch'], env, timeout=1800)
        if install.returncode:
            raise SetupError('Cannot create the Resonance-GPU distribution. Update Windows Subsystem for Linux in Microsoft Store, restart and retry.')
    base = [wsl, '-d', DISTRO, '--cd', '~']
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
    configured = run_hidden(base + ['-u', 'root', '--exec', 'bash', '-s'], env, script=init)
    if configured.returncode:
        raise SetupError('Unable to prepare the dedicated Ubuntu environment. Check that WSL 2 is available and retry.')
    if b'REBOOT' in configured.stdout:
        if run_hidden([wsl, '--terminate', DISTRO], env).returncode:
            raise SetupError('Restart Windows to finish enabling Linux services, then reopen Setup.')
    user = base + ['-u', 'resonance', '--exec']
    converted = run_hidden(user + ['wslpath', '-a', '-u', str(ROOT / FILES[0])], env)
    if converted.returncode or not converted.stdout.strip():
        raise SetupError('WSL could not access the installer. Move it to your Windows Downloads folder and retry.')
    return user + ['bash', converted.stdout.decode().strip(), '--desktop']


def keep_wsl(env):
    # WSL stops systemd services when the last interactive client exits.
    folder = Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs/Startup'
    launcher = folder / 'resonance-setup-wsl.vbs'
    cmd = f'wsl.exe -d {DISTRO} -u resonance --exec flock -n /home/resonance/.keep-alive sleep infinity'
    launcher.write_text(f'CreateObject("WScript.Shell").Run "{cmd}", 0, False\n', encoding='ascii')
    subprocess.Popen([str(windows_dir() / 'wscript.exe'), str(launcher)], env=env,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def install(payload: bytes, progress, vendor: str):
    env = environment()
    with tempfile.TemporaryDirectory(prefix='resonance-') as tmp:
        if WINDOWS:
            cmd = wsl_setup(env, progress)
            env.update(WSLENV='RESONANCE_GPU_VENDOR/u', RESONANCE_GPU_VENDOR=vendor)
        else:
            helper = Path(tmp) / 'askpass'
            askpass(helper)
            env['SUDO_ASKPASS'] = str(helper)
            cmd = ['/bin/bash', str(ROOT / FILES[0]), '--desktop']
        ok = False
        failure = None
        with subprocess.Popen(cmd, cwd=Path.home(), env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)) as proc:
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
                            progress(label)
                            break
                if line.startswith('Stopped:'):
                    failure = line[8:].strip()
                    for value in payload.decode().split('\0'):
                        if value:
                            failure = failure.replace(value, '•••')
            if proc.wait() or not ok:
                raise SetupError(failure or 'Check internet access, available disk space, drivers and installation permissions, then retry.')
        if WINDOWS:
            keep_wsl(env)


def read_activity():
    # Read only when the user asks. Don't start WSL just to show the welcome page.
    relative = '.local/state/resonance-runner/activity.json'
    if WINDOWS:
        cmd = [str(windows_dir() / 'wsl.exe'), '-d', DISTRO, '-u', 'resonance', '--exec',
               'cat', '/home/resonance/' + relative]
        response = run_hidden(cmd, environment(), timeout=5)
        if response.returncode:
            return None
        return json.loads(response.stdout)
    state = Path(os.environ.get('XDG_STATE_HOME') or Path.home() / '.local/state')
    return json.loads((state / 'resonance-runner/activity.json').read_text(encoding='utf-8'))


def gui(smoke=False):
    import tkinter as tk
    from tkinter import messagebox, simpledialog, ttk
    root = tk.Tk()
    version = (ROOT if getattr(sys, 'frozen', False) else Path(__file__).parent) / 'VERSION'
    root.title('Resonance Setup ' + version.read_text(encoding='ascii').strip())
    if '--askpass' in sys.argv:
        root.withdraw()
        password = simpledialog.askstring('Resonance Setup', 'Linux administrator password for system packages and services:', show='•', parent=root)
        if password is None:
            return 1
        print(password, flush=True)
        return 0
    root.configure(bg='#17191c')
    root.minsize(590, 545)
    style = ttk.Style()
    style.theme_use('clam')
    style.configure('.', font=('TkDefaultFont', 11), background='#ffffff', foreground='#212529')
    style.configure('TButton', padding=(12, 8), background='#eceff1', borderwidth=0)
    style.configure('Next.TButton', foreground='white', background='#b5121b')
    style.map('Next.TButton', background=[('active', '#931019')])
    style.configure('TEntry', padding=6, fieldbackground='white')
    style.configure('TProgressbar', background='#b5121b')
    tk.Label(root, text='RESONANCE   /   SCOUTING', fg='white', bg='#17191c', anchor='w',
             font=('TkDefaultFont', 13, 'bold'), padx=28, pady=18).pack(fill='x')
    panel = ttk.Frame(root, padding=(28, 20))
    panel.pack(fill='both', expand=True)
    footer = ttk.Frame(root, padding=(28, 15))
    footer.pack(fill='x')
    hosted = tk.BooleanVar(value=True)
    vendor = tk.StringVar(value='nvidia')
    values = {k: tk.StringVar() for k in FIELDS}
    values['name'].set('Team PC')
    values['db'].set('scouting')
    events = queue.Queue()
    running = False

    def text(msg, title=False):
        lbl = ttk.Label(panel, text=msg, wraplength=514, justify='left', font=('TkDefaultFont', 17, 'bold') if title else ('TkDefaultFont', 11))
        lbl.pack(anchor='w', pady=(0, 12))
        return lbl

    def page(step, title):
        for parent in (panel, footer):
            for w in parent.winfo_children():
                w.destroy()
        ttk.Label(panel, text=step, foreground='#b5121b').pack(anchor='w', pady=(0, 8))
        return text(title, True)

    def button(title, fn, primary=True):
        ttk.Button(footer, text=title, command=fn, style='Next.TButton' if primary else 'TButton').pack(side='right' if primary else 'left')

    def field(key, label, secret=False):
        ttk.Label(panel, text=label).pack(anchor='w')
        ttk.Entry(panel, textvariable=values[key], show='•' if secret else '').pack(fill='x', pady=(2, 10))

    def start():
        page('1 / 3    •    COMPUTER', 'Set up Parallax and AI insights')
        text('Use a PC with 16 GB of GPU memory, 32 GB of RAM and 60 GB of free space. Install the current GPU driver first.' +
             (' Windows uses a dedicated Ubuntu 24.04 WSL 2 environment called Resonance-GPU. It stays running when you sign in.' if WINDOWS else ' AMD needs ROCm. Approve the system package prompts when asked.'))
        text('Setup installs system packages, downloads Parallax and models, and starts two background services. Allow 20–40 minutes or more. Run between events, not while a match is processing.')
        if WINDOWS:
            for name, code in [('NVIDIA', 'nvidia'), ('AMD Radeon', 'amd')]:
                ttk.Radiobutton(panel, text=name, variable=vendor, value=code).pack(anchor='w')
        for title, value in [('Hosted — scout.chatfieldrobotics.org', True), ('Self-hosted CouchDB', False)]:
            ttk.Radiobutton(panel, text=title, variable=hosted, value=value).pack(anchor='w', pady=4)
        button('View local activity', monitor, False)
        button('Continue', pairing)

    def pairing():
        page('2 / 3    •    CONNECTION', 'Connect to your team')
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
        button('Back', start, False)
        button('Continue', credentials)

    def credentials():
        page('3 / 3    •    PARALLAX', 'Add your service keys')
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

    def monitor():
        title = page('LOCAL ACTIVITY', 'Checking the runner…')
        text('Parallax')
        match = text('Waiting for status…')
        bar = ttk.Progressbar(panel, mode='determinate', maximum=100)
        bar.pack(fill='x', pady=(0, 18))
        text('AI insights')
        model = text('')
        fresh = text('')
        button('Back to setup', start, False)
        button('Done', root.destroy)
        responses = queue.Queue()

        def read():
            try:
                doc = read_activity()
                result = describe(doc, time.time() * 1000)
            except (OSError, ValueError, TypeError, AttributeError, subprocess.TimeoutExpired):
                result = describe(None, 0)
            responses.put(result)

        def check():
            if not title.winfo_exists():
                return
            threading.Thread(target=read, daemon=True).start()
            root.after(100, poll)

        def poll():
            if not title.winfo_exists():
                return
            if responses.empty():
                root.after(100, poll)
                return
            event, task, percent, info, age = responses.get_nowait()
            title.configure(text=event)
            match.configure(text=task if percent is None else f'{task} · {percent:.0f}%')
            if percent is not None:
                bar.configure(value=percent)
                if not bar.winfo_manager():
                    bar.pack(fill='x', after=match, pady=(0, 18))
            else:
                bar.pack_forget()
            model.configure(text=info)
            fresh.configure(text=age)
            root.after(3000, check)

        if smoke:
            responses.put(describe(None, 0))
            poll()
        else:
            check()

    def launch():
        nonlocal running
        try:
            payload = form_bytes({k: v.get() for k, v in values.items()}, hosted.get())
        except SetupError as e:
            messagebox.showerror('Check setup details', str(e))
            return
        gpu = vendor.get()
        began = time.monotonic()
        running = True
        page('INSTALLATION', 'Connecting your computer…')
        label = text('Preparing setup')
        bar = ttk.Progressbar(panel, mode='indeterminate')
        bar.pack(fill='x', pady=15)
        bar.start()
        detail = text('')
        clock = text('')
        text('Keep this window open. The first download can take a while. You can retry if setup stops.')

        def work():
            try:
                install(payload, lambda msg: events.put(('progress', msg)), gpu)
                events.put(('done', ''))
            except SetupError as e:
                events.put(('failed', str(e)))
            except Exception:
                events.put(('failed', 'Could not finish setup. Check permissions, disk space and network access.'))

        def poll():
            nonlocal running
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
                    button('Retry', launch)
                else:
                    page('SERVICES STARTED', 'Finish in the dashboard')
                    for key in ('key', 'password', 'tba', 'hf', 'jev'):
                        values[key].set('')
                    text('Wait for this computer to appear in the setup guide, then choose Enable AI insights. Start an event separately from the GPU page.')
                    ttk.Button(panel, text='View local activity', command=monitor).pack(anchor='w')
                    if hosted.get():
                        button('Open AI insights', lambda: webbrowser.open(SITE + '#/settings/ai-insights'), False)
                    button('Done', root.destroy)
                return
            root.after(200, poll)
        threading.Thread(target=work, daemon=True).start()
        poll()

    def close():
        if running:
            messagebox.showinfo('Setup in progress', 'Wait until setup finishes before closing this window.')
        else:
            root.destroy()
    root.protocol('WM_DELETE_WINDOW', close)
    start()
    if smoke:
        pairing()
        credentials()
        monitor()
        root.update()
        root.destroy()
    else:
        root.mainloop()
    return 0


if __name__ == '__main__':
    if '--smoke-test' in sys.argv:
        import tkinter
        tkinter.Tcl()
        sys.exit(0 if all((ROOT / name).is_file() for name in FILES) else 1)
    sys.exit(gui('--smoke-gui' in sys.argv))
