"""Setting up this computer: what it runs, where files go, the team connection, then the installation."""
from __future__ import annotations

from pathlib import Path
import platform
import queue
import shutil
import subprocess
import threading
import time
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
import webbrowser

import connect
import services
from account_ui import SENT, AccountPages
from activity import Transfer, elapsed, size
from background import SPLIT
from connect import FIELDS, SITE, MissingWSL, form_bytes
from runtime import (DISTRO, WINDOWS, Cancelled, Folders, SetupError, SetupSession, action, environment, installed_distro_dir, set_startup,
                     stop_wsl, windows_dir, windows_drives)
from theme import ACCENT, BG, CARD, FIELD, LINE, MUTED, RED_DARK, TEXT, WHITE, Card, Label, Row, Scroll

DOCS = SITE + 'docs/'

MODES = (('account', 'ChatGPT or Claude account', 'No graphics card needed',
          'Your plan or API key ranks teams. Any computer that stays on and online will do.'),
         ('local', 'Local AI', 'Uses this computer’s GPU',
          'A small model on this computer ranks teams. Free to run, and it takes over if an AI account hits its limit. 2 GB of free GPU memory or more.'),
         ('full', 'Local AI and match video', 'Uses this computer’s GPU',
          'Also tracks robots in match videos with Parallax. Needs 16 GB of GPU memory, 32 GB of RAM, 60 GB of disk space, and 20–40 minutes.'),
         ('split', 'Match video and an AI account', 'Uses this computer’s GPU',
          'Parallax tracks robots in match videos here, and your ChatGPT or Claude plan or API key ranks teams. Local AI takes over if the account '
          'hits its limit. Needs the same hardware and time as match video.'))


class Wizard:
    def __init__(self, app, parent):
        self.app, self.theme, self.root = app, app.theme, app.root
        px = self.theme.px
        self.frame = tk.Frame(parent, bg=BG)
        self.rail = tk.Frame(self.frame, bg=BG)
        self.bars = []
        for column in range(4):
            self.rail.columnconfigure(column, weight=1, uniform='step')
            slot = tk.Frame(self.rail, bg=BG)
            slot.grid(row=0, column=column, sticky='ew', padx=(0 if not column else px(4), 0 if column == 3 else px(4)))
            line = tk.Frame(slot, height=px(3), bg=LINE)
            line.pack(fill='x')
            label = Label(slot, '', 9, MUTED)
            label.pack(anchor='w', pady=(px(5), 0))
            self.bars.append((line, label))
        self.footer = tk.Frame(self.frame, bg=BG)
        self.footer.pack(side='bottom', fill='x', padx=px(28), pady=(px(12), px(20)))
        self.scroll = Scroll(self.frame, self.theme)
        self.scroll.pack(fill='both', expand=True)
        self.panel = Card(self.scroll.body, self.theme, pad=24)
        self.panel.pack(fill='x', padx=px(28), pady=(0, px(4)))

        self.mode = tk.StringVar(self.root, 'local')
        self.hosted = tk.BooleanVar(self.root, True)
        self.vendor = tk.StringVar(self.root, 'nvidia')
        self.values = {k: tk.StringVar(self.root) for k in FIELDS}
        self.default_name = (platform.node() or 'Team PC')[:60]
        self.values['name'].set(self.default_name)
        self.values['db'].set('scouting')
        saved = Folders.load()
        self.location = tk.StringVar(self.root, saved.install)
        self.models = tk.StringVar(self.root, saved.models)
        self.startup = tk.BooleanVar(self.root, True)
        self.cards = None  # graphics cards found on this computer
        self.existing = None
        self.running = self.stopping = False
        self.session = self.installer = None
        self.timer = None
        self.entries = {}
        self.accounts = AccountPages(self, app.version, SITE)
        self.start()
        app.work(services.graphics, self._found_graphics, lambda _: None)

    # --- What account_ui.py and the pages below build with -------------------

    def schedule(self, delay, callback):
        """One timer per page, so nothing keeps polling after you leave it."""
        def tick():
            self.timer = None
            callback()
        self.timer = self.root.after(delay, tick)

    def page(self, title, number=0):
        if self.timer is not None:
            self.root.after_cancel(self.timer)
            self.timer = None
        for parent in (self.panel, self.footer):
            for widget in parent.winfo_children():
                if isinstance(widget, ttk.Progressbar):
                    widget.stop()
                widget.destroy()
        self.entries, self.error = {}, None
        px = self.theme.px
        if number:
            self.rail.pack(fill='x', before=self.scroll, padx=px(28), pady=(0, px(16)))
        else:
            self.rail.pack_forget()
        captions = ('This computer', {'account': 'AI account', 'split': 'Account and folders'}.get(self.mode.get(), 'Folders'), 'Your team',
                    'Keys and install' if self.mode.get() in ('full', 'split') else 'Install')
        for index, ((line, label), caption) in enumerate(zip(self.bars, captions), 1):
            line.configure(bg=ACCENT if index == number else '#7c2f36' if index < number else LINE)
            label.configure(text=caption, fg=WHITE if index == number else MUTED)
        self.scroll.canvas.yview_moveto(0)
        return self.text(title, True)

    def text(self, message, title=False):
        label = Label(self.panel, message, 16 if title else 10, WHITE if title else TEXT, bold=title, wrap=True)
        label.pack(fill='x', pady=(0, self.theme.px(12)))
        return label

    def button(self, title, action, primary=True, danger=False):
        style = 'Danger.TButton' if danger else 'Primary.TButton' if primary else 'TButton'
        control = ttk.Button(self.footer, text=title, command=action, style=style)
        control.pack(side='right' if primary else 'left', padx=(self.theme.px(8), 0) if primary else (0, self.theme.px(8)))
        if primary:
            self.enter = control
        return control

    def progress(self):
        bar = ttk.Progressbar(self.panel, mode='indeterminate', style='Horizontal.TProgressbar')
        bar.pack(fill='x', pady=self.theme.px(10))
        bar.start(20)
        return bar

    def options(self, variable, choices, command=None):
        """A row of buttons where one is chosen."""
        row = Row(self.panel)
        row.pack(fill='x', pady=(0, self.theme.px(12)))
        for value, label in choices:
            ttk.Radiobutton(row, text='  ' + label, variable=variable, value=value, command=command).pack(side='left', padx=(0, self.theme.px(20)))
        return row

    def caption(self, message):
        Label(self.panel, message, 9, MUTED, bold=True).pack(fill='x', pady=(self.theme.px(6), self.theme.px(4)))

    def field(self, key, label, secret=False, hint='', variable=None):
        px = self.theme.px
        Label(self.panel, label, 10, WHITE).pack(fill='x', pady=(px(4), px(4)))
        row = Row(self.panel)
        row.pack(fill='x')
        entry = ttk.Entry(row, textvariable=variable or self.values[key], show='•' if secret else '', font=self.theme.font(10))
        entry.pack(side='left', fill='x', expand=True)
        entry.bind('<Return>', lambda _: self.enter.invoke())
        if secret:
            def toggle():
                hidden = bool(entry.cget('show'))
                entry.configure(show='' if hidden else '•')
                show.configure(text='Hide' if hidden else 'Show')
            show = ttk.Button(row, text='Show', command=toggle, width=6)
            show.pack(side='left', padx=(px(8), 0))
        if hint:
            Label(self.panel, hint, 9, MUTED, wrap=True).pack(fill='x', pady=(px(4), 0))
        Row(self.panel, height=px(8)).pack()
        self.entries[key] = entry
        return entry

    def problem(self, message):
        """Say what's wrong on the page itself, above the buttons."""
        if self.error is None or not self.error.winfo_exists():
            self.error = tk.Label(self.panel, bg=RED_DARK, fg=WHITE, font=self.theme.font(10), justify='left', anchor='w',
                                  padx=self.theme.px(12), pady=self.theme.px(9))
            self.error.bind('<Configure>', lambda e: self.error.configure(wraplength=max(80, e.width - self.theme.px(26))))
            self.error.pack(fill='x', pady=(self.theme.px(8), 0))
        self.error.configure(text=message)
        self.root.update_idletasks()
        self.scroll.canvas.yview_moveto(1)

    def blocked(self):
        """An installation can't share this computer with a move, an update, or something starting, stopping or disconnecting."""
        waiting = self.app.busy or (self.app.action or self.app.account_action) and 'the current step'
        if waiting:
            self.problem(f'Wait for {waiting} to finish first.')
        return bool(waiting)

    def link(self, title, url):
        ttk.Button(self.panel, text=title + '  ↗', command=lambda: webbrowser.open(url), style='Small.TButton').pack(anchor='w', pady=(0, self.theme.px(10)))

    # --- 1: what it runs -----------------------------------------------------

    def open(self, mode=None):
        """From elsewhere in the app. An installation in progress keeps its page."""
        if not (self.running or self.stopping or self.accounts.busy):
            if mode:
                self.mode.set(mode)
            self.start()
        self.app.show('setup')

    def start(self):
        px = self.theme.px
        self.page('What should this computer do?', 1)
        for value, name, tag, detail in MODES:
            on = self.mode.get() == value
            tone = RED_DARK if on else FIELD
            box = tk.Frame(self.panel, bg=tone, highlightthickness=px(1), highlightbackground=ACCENT if on else LINE,
                           highlightcolor=WHITE, padx=px(16), pady=px(12), cursor='hand2', takefocus=True)
            box.tone = tone
            box.pack(fill='x', pady=(0, px(8)))
            top = Row(box)
            top.pack(fill='x')
            Label(top, name, 11, WHITE, bold=True).pack(side='left')
            Label(top, ('✓  ' if on else '') + tag, 9, ACCENT if on else MUTED).pack(side='right')
            Label(box, detail, 10, TEXT, wrap=True).pack(fill='x', pady=(px(4), 0))

            def choose(_=None, value=value):
                if self.mode.get() != value:
                    self.mode.set(value)
                    self.start()
            for widget in (box, *box.winfo_children(), *top.winfo_children()):
                widget.bind('<Button-1>', choose)
            box.bind('<Return>', choose)
            box.bind('<space>', choose)
        if self.mode.get() != 'account':
            self.caption('GRAPHICS CARD')
            if WINDOWS:
                self.options(self.vendor, [('nvidia', 'NVIDIA'), ('amd', 'AMD Radeon')])
            self.graphics_note = Label(self.panel, '', 9, MUTED, wrap=True)
            self.graphics_note.pack(fill='x', pady=(0, px(12)))
            self._describe_graphics()
        self.link('What each choice needs', DOCS + 'own-gpu/#what-the-computer-needs')
        self.caption('WHERE YOUR TEAM’S DATA IS')
        self.options(self.hosted, [(True, 'Resonance website'), (False, 'Our own server')])
        self.button('Continue', self.accounts.choose if self.mode.get() in ('account', 'split') else self.storage)

    def _found_graphics(self, cards):
        self.cards = cards
        if cards:
            self.vendor.set(cards[0][1])
        self._describe_graphics()

    def _describe_graphics(self):
        note = getattr(self, 'graphics_note', None)
        if note is None or not note.winfo_exists():
            return
        driver = ('Install its Windows driver first. Setup runs inside WSL 2, the Linux that comes with Windows.' if WINDOWS
                  else 'Install its driver first. AMD cards also need ROCm, AMD’s toolkit that lets programs use the card. '
                  'Linux asks for your password to install system packages.')
        if self.cards is None:
            note.configure(text='Looking for a graphics card…', fg=MUTED)
        elif self.cards:
            note.configure(text=f'Found: {self.cards[0][0]}. {driver}', fg=MUTED)
        else:
            note.configure(text='No supported graphics card found. Local AI needs an NVIDIA or AMD Radeon RX card. ' +
                           'An account works without one.', fg=ACCENT)
            if getattr(self, 'use_account', None) is None or not self.use_account.winfo_exists():
                self.use_account = ttk.Button(self.panel, text='Use an AI account instead', style='Small.TButton', command=self._choose_account)
                self.use_account.pack(anchor='w', after=note, pady=(0, self.theme.px(12)))

    def _choose_account(self):
        self.mode.set('account')
        self.start()

    def after_account(self):
        (self.storage if self.mode.get() == 'split' else self.pairing)()

    # --- 2: folders ----------------------------------------------------------

    def folder(self, label, value, wsl=False, parent=None, theme=None):
        return folder_row(self.app, parent or self.panel, label, value, wsl)

    def storage(self):
        only = self.mode.get() == 'local'
        self.page('Where should the files go?', 2)
        if WINDOWS:
            # A previous attempt may have created the disk before its downloads failed.
            current = installed_distro_dir(Folders.load().distro)
            if current and current != self.existing:
                self.location.set(str(current))
            self.existing = current
            self.folder('Linux disk', self.location, wsl=True)
            self.text(f'Leave this as {self.existing} to keep what’s already downloaded. An empty folder starts fresh; the old disk isn’t deleted.'
                      if self.existing else 'Choose a drive, or an empty folder. Setup creates its Linux disk here.')
        else:
            checkout, ai = str(Path.home() / 'parallax/frc-vision-scorer'), str(Path.home() / '.local/share/resonance-insights')
            if self.location.get() in (checkout, ai):
                self.location.set(ai if only else checkout)
            self.folder('Program files', self.location)
            self.text('An empty folder for the AI libraries.' if only else 'An empty folder, or an existing copy of Parallax.')
        self.folder('AI models (optional)', self.models)
        self.text('Leave blank for the usual place. Changing this doesn’t move models you already have.')
        if WINDOWS:
            ttk.Checkbutton(self.panel, text='  Start with Windows', variable=self.startup).pack(anchor='w')
            Label(self.panel, 'Recommended for a computer that works through an event. Otherwise press Start on Home after each restart.',
                  9, MUTED, wrap=True).pack(fill='x', pady=(self.theme.px(2), 0))

        def check():
            try:
                Folders(self.location.get().strip(), self.models.get().strip()).validate(self.existing, insights_only=only)
            except (SetupError, OSError) as exc:
                self.problem(str(exc))
                return
            kept = self.existing and Path(self.location.get().strip()) == self.existing
            if not kept and not self._room(60 if not only else 25):
                return
            self.pairing()
        self.button('Back', self.accounts.choose if self.mode.get() == 'split' else self.start, False)
        self.button('Continue', check)

    def _room(self, wanted):
        space = free_space(self.location.get().strip())
        if space is None or space >= wanted * 2**30:
            return True
        need = 'Match video needs about 60 GB.' if wanted == 60 else 'The GPU libraries and model take many gigabytes.'
        return messagebox.askyesno('Not much space', f'Only {size(space)} is free there. {need} Setup stops if the drive fills up.\n\nUse it anyway?',
                                   default='no', parent=self.root)

    # --- 3: the team ---------------------------------------------------------

    def pairing(self):
        # A second name would show up on the website as a second computer.
        state, account = self.app.state, self.mode.get() == 'account'
        known = (state.config if account else state.doc or {}).get('name') or self.mode.get() == 'split' and state.config.get('name')
        if known and self.values['name'].get() == self.default_name:
            self.values['name'].set(known)
        self.page('Connect to your team', 3)
        if self.hosted.get():
            self.text('On the website, open Settings → AI insights and create a connection key for this computer. Then paste it here.')
            self.link('Open AI insights settings', SITE + '#/settings/ai-insights')
        self.field('name', 'Computer name', hint='Shown on your team’s AI page.' + (' Use the same name you gave the key.' if self.hosted.get() else ''))
        if self.hosted.get():
            self.field('key', 'Connection key', True, 'Starts with rsa_. It’s stored on this computer only.')
        else:
            self.field('server', 'Server address', hint='The CouchDB address, such as http://192.168.1.20:5984')
            self.field('db', 'Database')
            self.field('team', 'Team number')
            self.field('user', 'Username (if it needs one)')
            self.field('password', 'Password (if it needs one)', True)

        def check():
            try:
                self.form()
            except SetupError as exc:
                self.problem(str(exc))
                return
            (self.accounts.ready if account else self.credentials)()
        self.button('Back', self.accounts.choose if account else self.storage, False)
        self.button('Continue', check)

    def form(self):
        form = {k: v.get() for k, v in self.values.items()}
        form_bytes(form, self.hosted.get(), True)
        return form, self.hosted.get()

    def clear_secrets(self):
        for key in ('key', 'password', 'tba', 'hf', 'jev'):
            self.values[key].set('')

    # --- 4: install ----------------------------------------------------------

    def credentials(self):
        if self.mode.get() == 'local':
            self.page('Ready to install', 4)
            self.text('Setup downloads GPU libraries (several GB) and a ranking model, then keeps a small runner going in the background.')
            self.text('You can keep using this computer meanwhile, and switch to other pages in this app.')
        else:
            self.page('Add your video keys', 4)
            self.text('Parallax needs these to find matches and download its models. They’re stored on this computer only.')
            self.link('Get a Blue Alliance key', 'https://www.thebluealliance.com/account')
            self.field('tba', 'The Blue Alliance read key', True)
            self.link('Ask for SAM 3 access', 'https://huggingface.co/facebook/sam3')
            self.field('hf', 'Hugging Face token', True, 'Lets Parallax download SAM 3, the model that follows each robot in the video. '
                       'Request access early: approval can take a while. '
                       'The token’s account needs access to SAM 3.')
            self.field('jev', 'Jev token (optional)', True, 'Jev reads the robots’ bumper numbers. '
                       'Leave blank to install a free reader instead (about 10 GB).')
            if self.mode.get() == 'split':
                self.text('For rankings: ' + SENT[0].lower() + SENT[1:])
        self.button('Back', self.pairing, False)
        self.button('Install and connect', self.launch)

    def launch(self):
        if self.blocked():
            return
        only = self.mode.get() == 'local'
        try:
            payload = form_bytes({k: v.get() for k, v in self.values.items()}, self.hosted.get(), only)
            account = None
            if self.mode.get() == 'split':
                config = self.accounts.config(*self.form())
                account = config, self.accounts.account if config['source'] == 'chatgpt' else None
        except SetupError as exc:
            self.problem(str(exc))
            return
        px = self.theme.px
        vendor, sign_in = self.vendor.get(), self.startup.get()
        folders = Folders(self.location.get().strip(), self.models.get().strip(), Folders.load().distro if WINDOWS else DISTRO)
        session = self.session = SetupSession()
        began, events = time.monotonic(), queue.Queue()
        self.running = True
        self.app.follow_distro = None  # cancelling this setup may deliberately stop WSL
        self.page('Setting up this computer', 4)
        self.button('Cancel', self.cancel, False, True)
        done = Row(self.panel)
        done.pack(fill='x')
        label = Label(self.panel, 'Getting ready', 11, WHITE, bold=True, wrap=True)
        label.pack(fill='x', pady=(px(4), 0))
        bar = self.progress()
        detail = Label(self.panel, '', 9, MUTED, wrap=True)
        detail.pack(fill='x')
        clock = Label(self.panel, '', 9, MUTED)
        clock.pack(fill='x', pady=(px(2), 0))

        def stage(name):
            previous = label.cget('text')
            if name == previous:
                return
            if previous != 'Getting ready' and not previous.startswith('Checking the download'):
                steps = done.winfo_children()
                if len(steps) >= 8:
                    steps[0].destroy()
                Label(done, '✓  ' + previous, 9, MUTED).pack(fill='x', pady=1)
            label.configure(text=name)

        def work():
            try:
                if account:  # first: it takes a minute, and finds a wrong key before the long downloads
                    self.accounts.connect(*account, sign_in, lambda msg: events.put(('progress', f'AI account: {msg[0].lower()}{msg[1:]}')))
                notice = connect.install(payload, lambda msg: events.put(('progress', msg)), vendor, session=session, folders=folders,
                                         startup=sign_in, insights_only=only)
                services.stopped.clear()  # setup started the runner again: watch its keep-alive
                action('Set up finished')
                events.put(('done', notice))
            except Cancelled:
                events.put(('cancelled', ''))
            except MissingWSL as exc:
                events.put(('wsl', str(exc)))
            except SetupError as exc:
                events.put(('failed', str(exc)))
            except Exception as exc:
                events.put(('failed', f'Setup could not finish ({type(exc).__name__}). Check permissions, disk space and your connection.'))

        def poll():
            if self.stopping:
                return
            clock.configure(text=elapsed(time.monotonic() - began) + ' so far')
            while not events.empty():
                kind, message = events.get_nowait()
                if kind == 'progress':
                    if isinstance(message, Transfer):
                        stage(message.label)
                        bar.stop()
                        bar.configure(mode='determinate', value=message.percent)
                        detail.configure(text=f'{message.percent:.0f}%  ·  {message.detail}')
                    else:
                        stage(message)
                        detail.configure(text='')
                        if str(bar.cget('mode')) != 'indeterminate':
                            bar.configure(mode='indeterminate')
                            bar.start(20)
                    continue
                self.running = False
                if kind == 'done':
                    self._finished(message)
                    if not only:
                        self.app.upgrade()  # setup can reuse an older checkout
                elif kind != 'cancelled':
                    self._failed(label.cget('text'), message, kind == 'wsl')
                self.app.refresh()
                return
            self.schedule(200, poll)
        self.installer = threading.Thread(target=work, daemon=True)
        self.installer.start()
        self.app.refresh()
        poll()

    def _failed(self, stage, message, wsl):
        self.page('Setup stopped')
        self.text('While: ' + stage)
        self.problem(message)
        if wsl:
            ttk.Button(self.panel, text='Install WSL', command=self.enable_wsl, style='Primary.TButton').pack(anchor='w', pady=(self.theme.px(12), 0))
        else:
            Label(self.panel, 'Finished downloads are kept. Help → Checks can find common problems.', 9, MUTED, wrap=True).pack(fill='x', pady=(self.theme.px(12), 0))
        self.button('Back', self.credentials, False)
        self.button('Try again', self.launch)
        self.app.show('setup')

    def _finished(self, notice):
        self.clear_secrets()
        self.accounts.key.set('')
        self.page('This computer is connected')
        if notice:
            self.text(notice)
        self.text('Two things left on the website:')
        choose = f'choose “{SPLIT}” and ' if self.mode.get() == 'split' else ''
        self.text(f'1.  Settings → AI insights: {choose}press Enable AI insights.\n2.  Events: choose your active event.')
        self.text('You can close this app. The runner keeps working in the background.')
        if self.hosted.get():
            self.button('Open the website', lambda: webbrowser.open(SITE + '#/settings/ai-insights'), False)
        self.button('Go to Home', lambda: self.app.show('home'))

    def enable_wsl(self):
        import ctypes
        if not messagebox.askyesno('Install WSL?', 'Windows will ask for administrator approval. Restart Windows afterwards, then open this app again.', parent=self.root):
            return
        run = ctypes.windll.shell32.ShellExecuteW
        run.argtypes = [ctypes.c_void_p, *([ctypes.c_wchar_p] * 4), ctypes.c_int]
        run.restype = ctypes.c_void_p
        code = run(None, 'runas', str(windows_dir() / 'wsl.exe'), '--install --no-distribution', None, 1)
        if not code or code <= 32:
            self.problem('Windows could not start the WSL installation. Install Windows Subsystem for Linux from Microsoft Store.')
            return
        if not self.existing:
            try:  # so the choices survive the restart
                Folders(self.location.get(), self.models.get(), Folders.load().distro).save()
            except OSError:
                pass

    def cancel(self, close=False):
        """Stop the installer, and on Windows the Linux environment it was working in."""
        if self.stopping:
            return
        warning = ('Finished downloads are kept for next time. Stopping while a package installs may need a repair later.'
                   + ('\n\nThis also stops the runner and any match it’s working on.' if WINDOWS else ''))
        if not messagebox.askyesno('Cancel setup?', warning, default='no', parent=self.root):
            return
        self.stopping = True
        session, installer = self.session, self.installer
        session.cancelled.set()
        self.page('Cancelling…')
        self.text('Waiting for the installer to stop. This can take a few seconds.')
        self.progress()

        def work():
            session.cancel()
            installer.join(timeout=15)
            if WINDOWS and session.distro:
                with services.wsl:
                    stop_wsl(environment(), session.distro)
                installer.join(timeout=5)
            if installer.is_alive():
                raise SetupError('Setup is still stopping. Try again in a few seconds.')

        def stopped(_):
            self.stopping = self.running = False
            if close:
                self.app.quit()
                return
            self.credentials()
            self.app.refresh()

        def failed(message):
            self.stopping = False
            self.running = installer.is_alive()
            self.page('Setup didn’t stop')
            self.text(message)
            if not self.running:
                self.button('Back', self.credentials, False)
            self.button('Try again', lambda: self.cancel(close))
        self.app.work(work, stopped, failed)


def free_space(path):
    """Bytes free where this folder is or would be, or None."""
    folder = Path(path)
    if not path or not folder.is_absolute():
        return None
    try:
        while not folder.is_dir() and folder != folder.parent:
            folder = folder.parent
        return shutil.disk_usage(folder).free
    except OSError:
        return None


def folder_row(app, parent, label, value, wsl=False):
    """A path, a drive picker on Windows, Browse, and the space that's free there."""
    px = app.theme.px
    Label(parent, label, 10, WHITE).pack(fill='x', pady=(px(2), px(4)))
    row = Row(parent)
    row.pack(fill='x')
    entry = ttk.Entry(row, textvariable=value, font=app.theme.font(10))
    entry.pack(side='left', fill='x', expand=True)
    free = Label(parent, '', 9, MUTED)
    free.pack(fill='x', pady=(px(4), px(8)))

    def space(*_):
        if not free.winfo_exists():
            return
        available = free_space(value.get().strip())
        free.configure(text='' if available is None else f'{size(available)} free')
    trace = value.trace_add('write', space)
    entry.bind('<Destroy>', lambda _: value.trace_remove('write', trace))
    space()

    def browse():
        initial = Path(value.get() or Path.home())
        while not initial.is_dir() and initial != initial.parent:
            initial = initial.parent
        selected = filedialog.askdirectory(parent=app.root, title=label, initialdir=str(initial))
        if selected:
            value.set(str(Path(selected)))
            entry.xview_moveto(1)

    if wsl and (drives := windows_drives()):
        picker = ttk.Menubutton(row, text='Drive')
        menu = tk.Menu(picker, tearoff=False)
        for drive, available in drives:
            menu.add_command(label=f'{drive}   ·   {size(available)} free', command=lambda d=drive: value.set(str(d / 'Resonance' / 'WSL')))
        picker.configure(menu=menu)
        picker.pack(side='left', padx=(px(8), 0))
    ttk.Button(row, text='Browse…', command=browse).pack(side='left', padx=(px(8), 0))
    return entry
