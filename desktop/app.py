"""The desktop app's window: Home, Performance, Help and Settings, and Set up until something is set up."""
from __future__ import annotations

from pathlib import Path
import queue
import subprocess
import sys
import threading
import time
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
import webbrowser

import accounts
import background
import connect
import services
import updates
from account_ui import SOURCES
from activity import describe, elapsed, is_fresh, is_idle, performance, runner_state, size
from connect import ROOT, SITE
from history import UsageHistory, readings
from runtime import (WINDOWS, Folders, SetupError, action, environment, installed_distro_dir, keep_awake, move_wsl_disk, no_runner_file,
                     old_startup_file, remove_stale_distro, set_startup, stale_distros, startup_enabled)
from theme import ACCENT, BG, CARD, FIELD, LINE, MUTED, RED_DARK, SIDE, TEXT, TONES, WHITE, Card, Label, Pill, Row, Scroll, Theme
from wizard import CardPlace, Wizard, folder_row

FAILURES = (SetupError, OSError, ValueError, RuntimeError, subprocess.SubprocessError)
DOCS, SOURCE = SITE + 'docs/', 'https://github.com/Burger-tech/resonance-scouting'
ACCOUNT_TONES = {'Ranking teams': 'busy', 'Connecting': 'busy', 'Connected': 'ok', 'Connected, but turned off': 'warn',
                 'Stopped': 'off', 'Offline': 'bad', 'Needs attention': 'bad'}
METERS = ('GPU', 'GPU memory', 'Linux CPU' if WINDOWS else 'CPU', 'Linux memory' if WINDOWS else 'Memory')


def packaged():
    return bool(getattr(sys, 'frozen', False))


class View:
    """One page. It's built once and updated in place, so nothing flickers or loses its scroll position."""
    def __init__(self, app, parent, title, subtitle=''):
        self.app, self.theme = app, app.theme
        px = self.theme.px
        self.frame = tk.Frame(parent, bg=BG)
        head = tk.Frame(self.frame, bg=BG)
        head.pack(fill='x', padx=px(28), pady=(px(24), px(14)))
        self.actions = tk.Frame(head, bg=BG)
        self.actions.pack(side='right')
        self.title = Label(head, title, 19, WHITE, bold=True)
        self.title.pack(fill='x')
        self.subtitle = Label(head, subtitle, 10, MUTED, wrap=True)
        if subtitle or title == 'Home':
            self.subtitle.pack(fill='x', pady=(px(2), 0))
        self.scroll = Scroll(self.frame, self.theme)
        self.scroll.pack(fill='both', expand=True)
        self.body = self.scroll.body

    def card(self, title='', **options):
        px = self.theme.px
        card = Card(self.body, self.theme, title)
        card.pack(fill='x', padx=px(28), pady=(0, px(14)), **options)
        return card

    def button(self, parent, title, action, style='TButton', side='left'):
        control = ttk.Button(parent, text=title, command=action, style=style)
        gap = self.theme.px(8)
        control.pack(side=side, padx=(0, gap) if side == 'left' else (gap, 0))
        return control

    def shown(self):
        pass

    def update(self, state):
        pass


class State:
    """What the monitor thread last saw. The views only read it."""
    runner = account = False
    distro = None
    asleep = unavailable = False
    doc = None
    known = False
    error = ''
    account_state = ('', '')
    config = {}
    startup = True


class Home(View):
    def __init__(self, app, parent):
        super().__init__(app, parent, 'Home')
        px = self.theme.px
        self.button(self.actions, 'Open dashboard  ↗', lambda: webbrowser.open(SITE), side='right')
        self.banner = tk.Label(self.body, bg='#1b2434', fg=WHITE, font=self.theme.font(10), anchor='w', justify='left', padx=px(14), pady=px(10))
        self.banner.bind('<Configure>', lambda e: self.banner.configure(wraplength=max(80, e.width - px(30))))
        # The GPU runner
        self.runner = Card(self.body, self.theme, 'GPU runner')
        self.pill = Pill(self.runner.head, self.theme)
        self.pill.pack(side='right')
        self.tiles = Row(self.runner)
        self.tiles.pack(fill='x', pady=(px(2), px(12)))
        self.meters = []
        for column, name in enumerate(METERS):
            self.tiles.columnconfigure(column, weight=1, uniform='meter')
            tile = tk.Frame(self.tiles, bg=FIELD, padx=px(12), pady=px(9))
            tile.tone = FIELD
            tile.grid(row=0, column=column, sticky='nsew', padx=(0 if not column else px(4), 0 if column == 3 else px(4)))
            Label(tile, name, 9, MUTED).pack(fill='x')
            value = Label(tile, '—', 15, WHITE, bold=True)
            value.pack(fill='x')
            note = Label(tile, '', 9, MUTED)
            note.pack(fill='x')
            self.meters.append((value, note))
        self.insights = self.line(self.runner, 'AI insights')
        self.video = self.line(self.runner, 'Match video')
        self.bar = ttk.Progressbar(self.runner, mode='determinate', maximum=100, style='Horizontal.TProgressbar')
        self.fresh = Label(self.runner, '', 9, MUTED, wrap=True)
        self.fresh.pack(fill='x', pady=(px(4), px(10)))
        self.startup = Row(self.runner)
        Label(self.startup, 'It won’t start by itself after a restart.', 9, TONES['warn']).pack(side='left')
        self.button(self.startup, 'Start with Windows', self.start_with_windows, 'Small.TButton', 'right')
        row = self.runner_buttons = Row(self.runner)
        row.pack(fill='x')
        self.toggle = self.button(row, 'Start', self.toggle_runner)
        self.restart = self.button(row, 'Restart', self.restart_runner)
        self.button(row, 'Performance', lambda: app.show('performance'), 'Link.TButton')
        # The AI account
        self.account = Card(self.body, self.theme, 'AI account')
        self.account_name = self.account.head.winfo_children()[0]
        self.account_pill = Pill(self.account.head, self.theme)
        self.account_pill.pack(side='right')
        self.account_detail = Label(self.account, '', 10, TEXT, wrap=True)
        self.account_detail.pack(fill='x')
        self.account_meta = Label(self.account, '', 9, MUTED, wrap=True)
        self.account_meta.pack(fill='x', pady=(px(4), px(10)))
        row = Row(self.account)
        row.pack(fill='x')
        self.account_toggle = self.button(row, 'Start', self.toggle_account)
        self.button(row, 'Change account', lambda: app.wizard.open('account'))
        self.usage = self.button(row, 'Usage  ↗', self.open_usage, 'Link.TButton')
        # Nothing set up, or only one of the two
        self.more = Card(self.body, self.theme)
        self.more_title = Label(self.more, '', 12, WHITE, bold=True)
        self.more_title.pack(fill='x')
        self.more_text = Label(self.more, '', 10, TEXT, wrap=True)
        self.more_text.pack(fill='x', pady=(px(4), px(12)))
        row = Row(self.more)
        row.pack(fill='x')
        self.more_gpu = ttk.Button(row, command=lambda: app.wizard.open('local'))
        self.more_account = ttk.Button(row, command=lambda: app.wizard.open('account'))
        self.layout = None

    def line(self, parent, caption):
        px = self.theme.px
        row = Row(parent)
        row.columnconfigure(1, weight=1)
        name = Label(row, caption, 10, MUTED)
        name.configure(width=12)
        name.grid(row=0, column=0, sticky='nw')
        value = Label(row, '', 10, WHITE, wrap=True)
        value.grid(row=0, column=1, sticky='ew')
        row.pack(fill='x', pady=(0, px(6)))
        return value

    def update(self, state):
        app, px = self.app, self.theme.px
        if not state.known:
            self.subtitle.configure(text='Checking this computer…')
            return
        notice = app.notice
        if not notice and app.pending and state.runner:
            if app.pending == 'failed':
                notice = (app.runner_warning, 'warn')
            elif app.pending == 'parallax-busy':
                notice = ('Parallax update pending. Leave Desktop open until the event ends and the GPU runner is idle.', 'busy')
            elif state.doc is None:
                notice = ('Desktop will check for a GPU runner update when it starts.', 'busy')
            elif state.doc.get('phase') == 'running':
                notice = ('GPU runner update pending. Leave Desktop open and end the event on the AI page when ready.', 'busy')
            else:
                notice = ('GPU runner update pending. Leave Desktop open until the runner is idle and updates.', 'busy')
        layout = (state.runner, state.account, bool(notice))
        if layout != self.layout:
            self.layout = layout
            for widget in (self.banner, self.runner, self.account, self.more):
                widget.pack_forget()
            for widget, wanted in ((self.banner, notice), (self.runner, state.runner), (self.account, state.account),
                                   (self.more, not (state.runner and state.account))):
                if wanted:
                    widget.pack(fill='x', padx=px(28), pady=(0, px(14)))
            for control in (self.more_gpu, self.more_account):
                control.pack_forget()
            if not state.runner and not state.account:
                self.more_title.configure(text='Set up this computer')
                self.more_text.configure(text='Let it rank teams and suggest alliance partners for your team. Use a ChatGPT or Claude account, this computer’s graphics card, or both.')
                self.more_account.configure(text='Use an AI account', style='Primary.TButton')
                self.more_gpu.configure(text='Use the graphics card', style='Primary.TButton')
            elif state.account:
                self.more_title.configure(text='Add local AI as a backup')
                self.more_text.configure(text='If this computer has a graphics card, local AI takes over when your account hits its limit. It can process match videos too.')
                self.more_gpu.configure(text='Set up local AI', style='TButton')
            else:
                self.more_title.configure(text='Add a ChatGPT or Claude account')
                self.more_text.configure(text='Bigger models usually give better reasons. Local AI stays on as the backup.')
                self.more_account.configure(text='Add an account', style='TButton')
            for control, wanted in ((self.more_account, not state.account), (self.more_gpu, not state.runner)):
                if wanted:
                    control.pack(side='left', padx=(0, px(8)))
        if notice:
            self.banner.configure(text=notice[0], bg={'busy': '#1b2434', 'ok': '#16291f', 'warn': '#33290f'}.get(notice[1], RED_DARK))
        event = (state.doc or {}).get('event')
        self.subtitle.configure(text=f'Active event: {event}' if event else 'No active event. Choose one under Events on the website.'
                                if state.runner and state.doc else 'This computer’s part in your team’s scouting.')
        if state.runner:
            self._runner(state)
        if state.account:
            self._account(state)

    def _runner(self, state):
        px, now, action = self.theme.px, time.time() * 1000, self.app.action
        word, tone = runner_state(state.doc, now)
        if word == 'Not reporting' and time.monotonic() < self.app.settling:
            word, tone = 'Starting…', 'busy'  # its last status is from before
        if state.error:
            word, tone = 'Can’t check', 'warn'
        retrying = self.app.reconnecting(state)
        if retrying:
            word, tone = 'Waiting to reconnect', 'warn'
        if action:
            word, tone = action, 'busy'
        self.pill.set(word, tone)
        stopped = state.doc is None and not state.error
        _, current, percent, info, fresh = describe(state.doc, now)
        gpu, values, _ = performance(state.doc, now)
        for (value, note), (text, detail) in zip(self.meters, values):
            value.configure(text=text)
            note.configure(text=detail)
        only = (state.doc or {}).get('insightsOnly')
        self.insights.configure(text='Not running.' if stopped else info)
        self.video.configure(text='Not running.' if stopped else 'Not on this computer.' if only and percent is None else current)
        if percent is not None:
            self.bar.configure(value=percent)
            if not self.bar.winfo_manager():
                self.bar.pack(fill='x', before=self.fresh, pady=(px(4), px(4)))
        else:
            self.bar.pack_forget()
        hint = gpu if gpu != 'Waiting for usage readings' else fresh
        if stopped:
            hint = ('Desktop will retry automatically. Press Stop to stay offline.' if retrying else
                    'Press Start to reconnect using your saved settings.')
        self.fresh.configure(text=state.error or ('' if action else hint))
        start = stopped and not retrying
        self.toggle.configure(text='Start' if start else 'Stop', style='Primary.TButton' if start else 'TButton')
        for control in (self.toggle, self.restart):
            control.state(['disabled' if action or state.unavailable else '!disabled'])
        if stopped:
            self.restart.state(['disabled'])
        if WINDOWS and not state.startup:
            if not self.startup.winfo_manager():
                self.startup.pack(fill='x', before=self.runner_buttons, pady=(0, px(10)))
        else:
            self.startup.pack_forget()

    def _account(self, state):
        word, detail = state.account_state
        source = state.config.get('source', '')
        name = SOURCES.get(source, 'AI account')
        self.account_name.configure(text=name)
        self.account_pill.set(self.app.account_action or word, 'busy' if self.app.account_action else ACCOUNT_TONES.get(word, 'off'))
        self.account_detail.configure(text=detail)
        self.account_meta.configure(text=f"{state.config.get('model', '')} · connected as {state.config.get('name', '')}")
        stopped = word == 'Stopped'
        self.account_toggle.configure(text='Start' if stopped else 'Stop', style='Primary.TButton' if stopped else 'TButton')
        self.account_toggle.state(['disabled' if self.app.account_action else '!disabled'])

    def open_usage(self):
        webbrowser.open({'chatgpt': accounts.USAGE_URL, 'claude': 'https://claude.ai/settings/usage',
                         'openai': 'https://platform.openai.com/usage'}.get(self.app.state.config.get('source'), 'https://platform.claude.com/usage'))

    def start_with_windows(self):
        def failed(message):
            messagebox.showerror('Start with Windows', message, parent=self.app.root)
        self.app.work(lambda: services.change_startup(True), lambda _: self.app.refresh(), failed)

    def toggle_runner(self):
        state = self.app.state
        start = state.doc is None and not state.error and not self.app.reconnecting(state)
        self.app.control_runner('start' if start else 'stop')

    def restart_runner(self):
        self.app.control_runner('restart')

    def toggle_account(self):
        self.app.control_account(self.app.state.account_state[0] == 'Stopped')


class Performance(View):
    def __init__(self, app, parent):
        super().__init__(app, parent, 'Performance', 'The last ten minutes on the GPU runner. Choose a tile to graph it.')
        card = self.card()
        self.adapter = Label(card, 'Waiting for readings', 11, WHITE, bold=True, wrap=True)
        self.adapter.pack(fill='x', pady=(0, self.theme.px(12)))
        self.history = UsageHistory(card, self.theme, METERS)
        self.sampled = Label(card, '', 9, MUTED, wrap=True)
        self.sampled.pack(fill='x', pady=(self.theme.px(10), 0))
        if WINDOWS:
            Label(card, 'Linux readings are for Resonance’s own environment, not all of Windows.', 9, MUTED, wrap=True).pack(fill='x', pady=(self.theme.px(4), 0))

    def update(self, state):
        now = time.time() * 1000
        name, values, sampled = performance(state.doc, now)
        if not state.runner:
            name = 'The GPU runner isn’t set up on this computer.' if state.known else 'Checking…'
        elif state.doc is None:
            name = 'The GPU runner is stopped.'
        self.adapter.configure(text=name)
        self.sampled.configure(text=sampled)
        self.history.update(values, readings(state.doc, now), now, (state.doc or {}).get('intervalS'))


class Help(View):
    def __init__(self, app, parent):
        super().__init__(app, parent, 'Help', 'Find out what’s wrong, and fix the common problems.')
        px = self.theme.px
        self.button(self.actions, 'Troubleshooting guide  ↗', lambda: webbrowser.open(DOCS + 'troubleshooting/'), side='right')
        card = self.card('Checks')
        self.check = self.button(card.head, 'Run checks', self.run, 'Small.TButton', 'right')
        self.results = Row(card)
        self.results.pack(fill='x')
        self.hint = Label(self.results, 'Tests your connection, services, disk space and graphics card. Nothing changes unless you press a fix.', 10, TEXT, wrap=True)
        self.hint.pack(fill='x')
        self.rows = []
        card = self.card('Logs')
        self.button(card.head, 'Save report…', self.save, 'Small.TButton', 'right')
        self.button(card.head, 'Copy', self.copy, 'Small.TButton', 'right')
        self.button(card.head, 'Refresh', self.load, 'Small.TButton', 'right')
        self.source = tk.StringVar(app.root, 'runner')
        row = Row(card)
        row.pack(fill='x', pady=(0, px(8)))
        for value, name in (('runner', 'GPU runner'), ('video', 'Match video'), ('account', 'AI account'), ('actions', 'Desktop actions')):
            ttk.Radiobutton(row, text='  ' + name, variable=self.source, value=value, command=self.load).pack(side='left', padx=(0, px(20)))
        box = tk.Frame(card, bg=FIELD, height=px(250))
        box.pack(fill='x')
        box.pack_propagate(False)
        self.log = tk.Text(box, bg=FIELD, fg=TEXT, font=('Consolas' if WINDOWS else 'monospace', 9), wrap='word', bd=0, highlightthickness=1,
                           highlightbackground=LINE, highlightcolor=ACCENT, padx=px(10), pady=px(8), state='disabled', insertwidth=0)
        bar = ttk.Scrollbar(box, orient='vertical', command=self.log.yview)
        self.log.configure(yscrollcommand=bar.set)
        bar.pack(side='right', fill='y')
        self.log.pack(fill='both', expand=True)
        self.privacy = 'Keys, passwords, email addresses and names are hidden here and in reports.'
        self.note = Label(card, self.privacy, 9, MUTED, wrap=True)
        self.note.pack(fill='x', pady=(px(6), 0))
        self.loaded = False

    def shown(self):
        if not self.loaded and self.app.state.account and not self.app.state.runner:
            self.source.set('account')
        self.loaded = True
        self.load()

    def load(self):
        source = self.source.get()

        def done(text):
            if source == self.source.get():
                self.log.configure(state='normal')
                self.log.delete('1.0', 'end')
                self.log.insert('1.0', text)
                self.log.configure(state='disabled')
                self.log.see('end')
        self.app.work(lambda: services.log(source), done, lambda message: done('Could not read the log. ' + message))

    def copy(self):
        self.app.root.clipboard_clear()
        self.app.root.clipboard_append(self.log.get('1.0', 'end').strip())
        self.note.configure(text='Copied.')
        self.app.root.after(4000, lambda: self.note.configure(text=self.privacy))

    def save(self):
        path = filedialog.asksaveasfilename(parent=self.app.root, title='Save report', defaultextension='.txt',
                                            initialfile=time.strftime('resonance-report-%Y%m%d-%H%M.txt'), filetypes=[('Text', '*.txt')])
        if not path:
            return
        self.note.configure(text='Collecting the report…')

        def work():
            logs = [(name, services.log(source)) for source, name in (('runner', 'GPU runner'), ('video', 'Match video'), ('account', 'AI account'), ('actions', 'Desktop actions'))]
            Path(path).write_text(services.report(self.app.version, list(services.checks(connect.read_activity)), logs), encoding='utf-8')
        self.app.work(work, lambda _: self.note.configure(text=f'Saved {path}. Read it before you share it.'),
                      lambda message: self.note.configure(text='Could not save the report. ' + message))

    def run(self):
        self.check.state(['disabled'])
        self.check.configure(text='Checking…')
        for widget in self.results.winfo_children():
            widget.destroy()

        def work():
            for result in services.checks(connect.read_activity):
                self.app.post(lambda result=result: self.result(*result))

        def done(message=None):
            self.check.state(['!disabled'])
            self.check.configure(text='Run again')
            if message:
                self.result('Checks', 'bad', message, '')
            elif not self.app.state.runner and not self.app.state.account:
                self.result('This computer', 'warn', 'Nothing is set up here yet.', 'setup')
        self.app.work(work, lambda _: done(), done)

    def result(self, name, tone, detail, fix):
        px = self.theme.px
        row = Row(self.results)
        row.pack(fill='x', pady=(0, px(8)))
        row.columnconfigure(1, weight=1)
        pill = Pill(row, self.theme)
        pill.set(name, tone)
        pill.word.configure(width=16)
        pill.grid(row=0, column=0, sticky='w')
        Label(row, detail, 10, TEXT, wrap=True).grid(row=0, column=1, sticky='ew')
        titles = {'repair': 'Repair', 'start': 'Start', 'account': 'Start', 'stale': 'Remove', 'setup': 'Set up', 'connection': 'Change key'}
        if fix:
            control = ttk.Button(row, text=titles[fix], style='Small.TButton', command=lambda: self.fix(fix, control))
            control.grid(row=0, column=2, sticky='e', padx=(px(8), 0))

    def fix(self, kind, control):
        def then(problem=''):
            self.load()
            self.run()
            if problem:
                self.result('That didn’t work', 'bad', problem, '')
        if kind not in ('setup', 'connection'):
            control.configure(text='Working…')
            control.state(['disabled'])
            self.app.root.update_idletasks()
        if kind == 'setup':
            self.app.wizard.open()
        elif kind == 'connection':
            self.app.wizard.edit_connection()
        elif kind == 'account':
            self.app.control_account(True, then)
        elif kind == 'stale':
            self.app.settings.remove_old(then)
        else:
            if not self.app.control_runner(kind, then):
                then()  # they decided not to, or something else is still going


class Settings(View):
    def __init__(self, app, parent):
        super().__init__(app, parent, 'Settings')
        px = self.theme.px
        card = self.card('Updates')
        self.update_button = self.button(card.head, 'Check for updates', self.check_updates, 'Small.TButton', 'right')
        self.update_text = Label(card, f'Version {app.version}', 10, TEXT, wrap=True)
        self.update_text.pack(fill='x')
        self.update_bar = ttk.Progressbar(card, mode='determinate', maximum=100, style='Horizontal.TProgressbar')
        self.release = None

        self.account_card = Card(self.body, self.theme, 'AI account')
        self.account_text, self.account_place, row = self.changeable(self.account_card)
        self.account_change = self.button(row, 'Change…', lambda: app.wizard.edit_account())

        self.runner_card = Card(self.body, self.theme, 'GPU runner')
        self.runner_text, self.runner_place, row = self.changeable(self.runner_card)
        self.runner_add = self.button(row, 'Set up local AI…', lambda: app.wizard.add_runner())
        self.runner_video = self.button(row, 'Add match video…', lambda: app.wizard.add_video())
        self.runner_keys = self.button(row, 'Change video keys…', lambda: app.wizard.edit_keys())
        self.runner_again = self.button(row, 'Install again…', lambda: app.wizard.install_again())
        self.runner_info = None  # what runner_settings.py last said

        self.startup_card = Card(self.body, self.theme, 'Start automatically')
        self.runner_startup, self.account_startup = tk.BooleanVar(app.root), tk.BooleanVar(app.root)
        self.runner_switch = ttk.Checkbutton(self.startup_card, text='  GPU runner, when I sign in to Windows', variable=self.runner_startup,
                                             command=lambda: self.change_startup('runner'))
        self.account_switch = ttk.Checkbutton(self.startup_card, text='  AI account, when I sign in to this computer', variable=self.account_startup,
                                              command=lambda: self.change_startup('account'))
        self.startup_note = Label(self.startup_card, '', 9, MUTED, wrap=True)
        self.old_startup = ttk.Button(self.startup_card, text='Remove the old startup entry', command=self.remove_old_startup, style='Small.TButton')

        self.reader_card = Card(self.body, self.theme, 'Bumper reader')
        self.reader_on = tk.BooleanVar(app.root)
        self.reader_switch = ttk.Checkbutton(self.reader_card, text='  Read bumper numbers with the large model on this GPU', variable=self.reader_on,
                                             command=self.change_reader)
        self.reader_switch.pack(anchor='w')
        self.reader_note = Label(self.reader_card, '', 9, MUTED, wrap=True)
        self.reader_note.pack(fill='x', pady=(px(6), 0))
        self.reader, self.reader_busy = None, False

        self.storage = Card(self.body, self.theme, 'Storage')
        self.storage_text = Label(self.storage, '', 10, TEXT, wrap=True)
        self.storage_text.pack(fill='x', pady=(0, px(10)))
        row = Row(self.storage)
        row.pack(fill='x')
        self.move = self.button(row, 'Move to another drive…', self.move_page)
        self.old_button = self.button(row, 'Remove old entries', self.remove_old)
        self.mover = Row(self.storage)
        self.storage_bar = ttk.Progressbar(self.storage, mode='indeterminate', style='Horizontal.TProgressbar')

        self.connections = Card(self.body, self.theme, 'Team connection')
        self.rows = Row(self.connections)
        self.runner_row, self.runner_name = self.connection('GPU runner', self.disconnect_runner)
        self.account_row, self.account_name = self.connection('AI account', self.disconnect_account)
        self.button(self.rows, 'Change name or key…', lambda: app.wizard.edit_connection()).pack(side='bottom', anchor='w', pady=(px(6), 0))
        self.rows.pack(fill='x')
        self.connection_place = CardPlace(self.scroll, self.connections, self.rows)

        self.about = Card(self.body, self.theme, 'About')
        Label(self.about, 'Resonance Desktop is part of Resonance Scouting, open source under the MIT license.', 10, TEXT, wrap=True).pack(fill='x', pady=(0, px(10)))
        row = Row(self.about)
        row.pack(fill='x')
        self.button(row, 'Guide  ↗', lambda: webbrowser.open(DOCS + 'own-gpu/'), 'Small.TButton')
        self.button(row, 'Source code  ↗', lambda: webbrowser.open(SOURCE), 'Small.TButton')
        self.facts, self.layout = {}, None

    def changeable(self, card):
        """A card that says how something is set and has buttons. The wizard draws its pages there to change it."""
        summary = Row(card)
        summary.pack(fill='x')
        text = Label(summary, '', 10, TEXT, wrap=True)
        text.pack(fill='x', pady=(0, self.theme.px(10)))
        row = Row(summary)
        row.pack(fill='x')
        return text, CardPlace(self.scroll, card, summary), row

    def connection(self, name, action):
        px = self.theme.px
        row = Row(self.rows)
        row.columnconfigure(0, weight=1)
        Label(row, name, 10, WHITE, bold=True).grid(row=0, column=0, sticky='w')
        detail = Label(row, '', 9, MUTED, wrap=True)
        detail.grid(row=1, column=0, sticky='ew')
        ttk.Button(row, text='Disconnect', command=action, style='Danger.TButton').grid(row=0, column=1, rowspan=2, padx=(px(12), 0))
        return row, detail

    def shown(self):
        def facts():
            folders = Folders.load()
            found = {'account': services.account_startup_enabled() if background.installed() else False, 'runner': startup_enabled(),
                     'old': stale_distros() if WINDOWS else [], 'oldStartup': old_startup_file(), 'disk': None}
            if WINDOWS and (folder := installed_distro_dir(folders.distro)):
                found['disk'] = (folder, (folder / 'ext4.vhdx').stat().st_size)
            return found

        def done(found):
            self.facts = found
            self.runner_startup.set(found['runner'])
            self.account_startup.set(found['account'])
            self.update(self.app.state)
        self.app.work(facts, done, lambda _: None)
        self.load_reader()
        self.app.work(connect.runner_settings, self.show_runner, lambda _: self.show_runner(None))

    def forget_notes(self):
        """“Saved.” was about the last change, not the one that's starting."""
        for place in (self.account_place, self.runner_place, self.connection_place):
            place.note.pack_forget()

    def show_runner(self, found):
        self.runner_info = found
        self.update(self.app.state)

    def summarize(self, state):
        """What each card says it's set to."""
        info, config, video = self.runner_info or {}, state.config, None
        self.account_text.configure(text=f"{SOURCES.get(config.get('source'), 'AI account')}  ·  {config.get('model', '')}" if state.account
                                    else 'Local AI ranks teams. A ChatGPT or Claude account, or an API key, can do it instead: bigger models usually '
                                    'give better reasons, and local AI stays on as the backup.')
        self.account_change.configure(text='Change account or model…' if state.account else 'Add an account…')
        if not state.runner:
            text = 'Not set up. If this computer has a graphics card, local AI can take over when your account hits its limit. It can process match videos too.'
        elif info.get('managed'):
            video = info['video']
            names = [name for key, name in (('tba', 'The Blue Alliance'), ('hf', 'Hugging Face'), ('jev', 'Jev')) if key in info['saved']]
            text = 'Local AI and match video' + (f"\nSaved video keys: {', '.join(names)}" if names else '') if video else 'Local AI, without match video'
        else:
            text = ('This GPU runner was set up by hand, so the app won’t change it.' if info else
                    'The runner isn’t answering. To change its settings, start it on Home first.')
        self.runner_text.configure(text=text)
        for control in (self.runner_add, self.runner_video, self.runner_keys, self.runner_again):
            control.pack_forget()
        for control, wanted in ((self.runner_add, not state.runner), (self.runner_video, video is False), (self.runner_keys, video),
                                (self.runner_again, state.runner and (not info or info.get('managed')))):
            if wanted:
                control.pack(side='left', padx=(0, self.theme.px(8)))
        for label, name, effect in ((self.runner_name, info.get('name') or (state.doc or {}).get('name'), 'stops it and deletes its keys. Downloads stay.'),
                                    (self.account_name, config.get('name'), 'stops it, signs out and deletes its keys.')):
            label.configure(text=(f'Connected as {name}. ' if name else '') + 'Disconnecting ' + effect)

    def update(self, state):
        px, facts, place = self.theme.px, self.facts, self.app.wizard.place
        layout = (state.runner, state.account, str(facts), str(self.reader), str(self.runner_info), str(state.config), (state.doc or {}).get('name'), place)
        if layout == self.layout or not state.known:
            return
        self.layout = layout
        self.summarize(state)
        disk, old = facts.get('disk'), facts.get('old')
        switches = [w for w, wanted in ((self.runner_switch, WINDOWS and state.runner), (self.account_switch, state.account)) if wanted]
        for widget in (self.account_card, self.runner_card, self.connections, self.startup_card, self.reader_card, self.storage, self.about, self.runner_switch, self.account_switch, self.startup_note,
                       self.old_startup, self.runner_row, self.account_row):
            widget.pack_forget()
        for widget in switches:
            widget.pack(anchor='w')
        if facts.get('oldStartup'):
            self.startup_note.configure(text='An older installer left a startup entry for a Linux environment that no longer exists.')
            self.startup_note.pack(fill='x', pady=(px(8), px(6)))
            self.old_startup.pack(anchor='w')
        for row, wanted in ((self.runner_row, state.runner), (self.account_row, state.account)):
            if wanted:
                row.pack(fill='x', pady=(0, px(8)))
        if disk or old:
            lines = [f'Linux environment: {disk[0]}  ·  {size(disk[1])}'] if disk else []
            lines += [f'Old entry with no disk: {name}' for name in old or []]
            self.storage_text.configure(text='\n'.join(lines))
        self.move.pack_forget()
        self.old_button.pack_forget()
        if disk:
            self.move.pack(side='left', padx=(0, px(8)))
        if old:
            self.old_button.pack(side='left')
        some = state.runner or state.account  # until then, the Set up page does all of this
        for card, wanted in ((self.account_card, some or place is self.account_place), (self.runner_card, some or place is self.runner_place),
                             (self.connections, some or place is self.connection_place), (self.startup_card, switches or facts.get('oldStartup')), (self.reader_card, state.runner and self.reader),
                             (self.storage, disk or old), (self.about, True)):
            if wanted:
                card.pack(fill='x', padx=px(28), pady=(0, px(14)))

    # Updates

    def check_updates(self, quiet=False):
        if self.app.busy:
            return
        if self.release:
            self.install_update()
            return
        self.update_button.state(['disabled'])
        if not quiet:
            self.update_text.configure(text='Checking…')

        def done(release):
            self.update_button.state(['!disabled'])
            self.release = release
            if release:
                self.update_text.configure(text=f'Version {release[0]} is available. You have {self.app.version}.')
                self.update_button.configure(text='Update now', style='Small.TButton')
                self.app.badge(f'Update to {release[0]}')
            elif not quiet:
                self.update_text.configure(text=f'Version {self.app.version} is the latest.')

        def failed(message):
            self.update_button.state(['!disabled'])
            if not quiet:
                self.update_text.configure(text='Could not check for updates. ' + message)
        self.app.work(lambda: updates.latest(self.app.version), done, failed)

    def install_update(self):
        if self.app.wizard.active:
            messagebox.showinfo('Update', 'Wait for setup to finish first.', parent=self.app.root)
            return
        if not packaged():
            webbrowser.open(SITE + '#/settings/ai-insights')
            return
        version, name, digest = self.release
        self.app.show('settings')
        self.app.busy = 'the update'
        self.update_button.state(['disabled'])
        self.update_bar.pack(fill='x', pady=(self.theme.px(10), 0))

        def progress(done, total):
            text = f'Downloading {version}  ·  {size(done)}' + (f' of {size(total)}' if total else '')
            self.app.post(lambda: (self.update_text.configure(text=text), self.update_bar.configure(value=100 * done / total if total else 0)))

        def work():
            path = updates.download(name, digest, updates.download_folder(), progress)
            self.app.release_lock()  # the new version may open before this one has closed
            return updates.apply(path, digest, environment())

        def done(message):
            self.app.busy = ''
            if message is None:
                self.app.quit()
                return
            self.app.take_lock()
            self.update_bar.pack_forget()
            self.update_text.configure(text=message)

        def failed(message):
            self.app.busy = ''
            self.app.take_lock()
            self.update_bar.pack_forget()
            self.update_button.state(['!disabled'])
            self.update_text.configure(text='The update didn’t finish. ' + message)
        self.app.work(work, done, failed)

    # Bumper reader

    def load_reader(self):
        if not self.reader_busy:
            # On its own: it waits for WSL, which an update can hold for minutes.
            self.app.work(connect.bumper_reader, self.show_reader, lambda _: None)

    def show_reader(self, found):
        if self.reader_busy:
            return  # an answer from before the click
        self.reader = found if found and found.get('reader') in ('on', 'off') else None
        if self.reader:
            on = found['reader'] == 'on'
            self.reader_on.set(on)
            cards = ((self.app.state.doc or {}).get('metrics') or {}).get('gpus') or []
            memory = max((card.get('memTotalMb') or 0 for card in cards), default=0)
            tight = on and not found.get('small') and 0 < memory < 19 * 1024  # a 20 GB card reports a little less
            text = ('It needs about 15 GB of GPU memory, and this card is too small for that: it can crash, slow matches down or lose them. Turn it off.' if tight
                    else 'Names robots more often. Turn it off if matches run out of memory.' if on
                    else 'Off. Parallax still names robots with its small digit reader, but more of each match has no team number.')
            if found.get('pending'):
                text += ' This applies once Parallax restarts: press Restart on Home when no match is running.'
            self.reader_note.configure(text=text, fg=TONES['warn'] if tight or found.get('pending') else MUTED)
        self.update(self.app.state)

    def change_reader(self):
        choice, app = 'on' if self.reader_on.get() else 'off', self.app
        if app.busy or app.action or app.wizard.active or app.upgrading.locked():
            self.reader_on.set(choice == 'off')
            messagebox.showinfo('Bumper reader', 'Wait for the current step to finish first.', parent=app.root)
            return
        app.busy, self.reader_busy = 'the bumper reader', True
        self.reader_switch.state(['disabled'])
        self.reader_note.configure(text='Saving. If no event is running, this also restarts Parallax…', fg=MUTED)

        def finish():
            app.busy, self.reader_busy = '', False
            self.reader_switch.state(['!disabled'])

        def done(found):
            finish()
            self.show_reader(found)
            if found is None:  # WSL stopped meanwhile
                messagebox.showinfo('Bumper reader', 'The runner is stopped. Start it on Home, then try again.', parent=app.root)
            app.refresh()

        def failed(message):
            finish()
            self.reader_on.set(choice == 'off')
            messagebox.showerror('Bumper reader', message, parent=app.root)
            self.load_reader()
        app.work(lambda: connect.bumper_reader(choice), done, failed)

    # Startup, storage, connections

    def change_startup(self, which):
        value = (self.runner_startup if which == 'runner' else self.account_startup).get()
        action = (lambda: services.change_startup(value)) if which == 'runner' else (lambda: background.set_startup(value))

        def failed(message):
            messagebox.showerror('Start automatically', message, parent=self.app.root)
            self.shown()
        self.app.work(action, lambda _: self.app.refresh(), failed)

    def remove_old_startup(self):
        path = self.facts.get('oldStartup')

        def work():
            if path and old_startup_file() == path:
                path.unlink()
        self.app.work(work, lambda _: self.shown(), lambda message: messagebox.showerror('Startup entry', message, parent=self.app.root))

    def remove_old(self, then=None):
        def work():
            for name in stale_distros():
                remove_stale_distro(name, environment())

        def done(_):
            self.shown()
            if then:
                then()
        self.app.work(work, done, then or (lambda message: messagebox.showerror('Old entries', message, parent=self.app.root)))

    def move_page(self):
        for widget in self.mover.winfo_children():
            widget.destroy()
        if self.mover.winfo_manager():
            self.mover.pack_forget()
            return
        px, source = self.theme.px, self.facts['disk'][0]
        target = tk.StringVar(self.app.root)
        self.mover.pack(fill='x', pady=(px(14), 0))
        folder_row(self.app, self.mover, 'New folder (empty)', target, wsl=True)
        Label(self.mover, 'Moves the whole Linux environment, with everything installed in it. Model folders on Windows drives stay where they are.',
              9, MUTED, wrap=True).pack(fill='x', pady=(0, px(8)))

        def confirm():
            raw = target.get().strip()
            if not raw or not Path(raw).is_absolute() or Path(raw) == source:
                messagebox.showerror('Check the folder', 'Choose a different, absolute folder.', parent=self.app.root)
                return
            if messagebox.askyesno('Move it now?', f'From: {source}\nTo: {raw}\n\nThis stops the runner and any match it’s working on. '
                                   'It can take several minutes and can’t be cancelled.', default='no', parent=self.app.root):
                self.move_disk(source, Path(raw))
        row = Row(self.mover)
        row.pack(fill='x')
        self.button(row, 'Move', confirm, 'Primary.TButton')
        self.button(row, 'Cancel', self.move_page)

    def move_disk(self, source, target):
        app = self.app
        if app.busy or app.action or app.wizard.active:
            messagebox.showinfo('Move', 'Wait for the current step to finish first.', parent=app.root)
            return
        app.busy = 'the move'
        app.follow_distro = None
        self.move_page()
        self.move.state(['disabled'])
        self.storage_bar.pack(fill='x', pady=(self.theme.px(12), 0))
        self.storage_bar.start(20)
        began = time.monotonic()

        def progress(message):
            app.post(lambda: self.storage_text.configure(text=f'{message} Leave this app open and keep the computer on.'))

        def work():
            with services.wsl:
                return move_wsl_disk(source, target, environment(), progress)

        def finish(message):
            app.busy = ''
            self.storage_bar.stop()
            self.storage_bar.pack_forget()
            self.move.state(['!disabled'])
            self.layout = None
            self.shown()
            app.refresh()
            app.say(*message)
        app.work(work, lambda warning: finish((f'Moved to {target} in {elapsed(time.monotonic() - began)}. Press Start to run it again. {warning}'.strip(), 'ok')),
                 lambda message: finish(('The move didn’t finish. ' + message, 'bad')))

    def disconnect_runner(self):
        app = self.app
        if not messagebox.askyesno('Disconnect the GPU runner?', 'It stops now, including any match it’s working on, and its saved keys are deleted. '
                                   'Results on the website stay. You can set it up again with a new key.', default='no', parent=app.root):
            return
        app.control_runner('disconnect')
        app.show('home')

    def disconnect_account(self):
        app = self.app
        if app.busy or app.account_action or app.wizard.active:
            messagebox.showinfo('AI account', 'Wait for the current step to finish first.', parent=app.root)
            return
        if not messagebox.askyesno('Disconnect the AI account?', 'This stops rankings from this computer, signs Resonance out of ChatGPT and removes the '
                                   'saved connection. Results on the website stay. Claude Code stays installed and signed in.', default='no', parent=app.root):
            return
        app.account_action = 'Disconnecting…'
        app.show('home')

        def done(warning):
            app.account_action = ''
            app.wizard.accounts.forget()
            app.say(warning or 'The AI account is disconnected. You can also revoke its key on the website.', 'warn' if warning else 'ok')
            app.refresh()

        def failed(message):
            app.account_action = ''
            app.say(message, 'bad')
        app.work(background.disconnect, done, failed)


class App:
    PAGES = (('home', 'Home'), ('performance', 'Performance'), ('setup', 'Set up'), ('help', 'Help'), ('settings', 'Settings'))

    def __init__(self, version, lock=None):
        self.version, self.lock = version, lock
        self.root = root = tk.Tk(className='Resonance')
        root.withdraw()
        root.title('Resonance Desktop')
        self.theme = Theme(root)
        px = self.theme.px
        width, height = min(px(980), root.winfo_screenwidth() - 40), min(px(740), root.winfo_screenheight() - 90)
        root.geometry(f'{width}x{height}+{max(0, (root.winfo_screenwidth() - width) // 2)}+{max(0, (root.winfo_screenheight() - height) // 3)}')
        root.minsize(min(px(820), width), min(px(560), height))
        self.inbox, self.state = queue.Queue(), State()
        self.busy = self.action = self.account_action = ''  # what must finish before closing; what a card shows meanwhile
        self.notice, self.pending, self.closed = None, False, False
        self.wake, self.upgrade_after, self.settling = threading.Event(), 0.0, 0.0
        self.follow_distro, self.retry_after = None, 0.0
        self.upgrading = threading.Lock()

        side = tk.Frame(root, bg=SIDE, width=px(196))
        side.pack(side='left', fill='y')
        side.pack_propagate(False)
        side.tone = SIDE
        icon_path = ROOT / 'apple-touch-icon.png' if packaged() else ROOT.parent / 'web/public/apple-touch-icon.png'
        self.icon = tk.PhotoImage(master=root, file=str(icon_path))
        root.iconphoto(True, self.icon)
        self.mark = self.icon.subsample(max(1, round(180 / px(36))))
        brand = Row(side)
        brand.pack(fill='x', padx=px(16), pady=(px(22), px(22)))
        tk.Label(brand, image=self.mark, bg=SIDE, bd=0).pack(side='left', padx=(0, px(10)))
        words = Row(brand)
        words.pack(side='left')
        Label(words, 'RESONANCE', 11, WHITE, bold=True).pack(anchor='w')
        Label(words, 'DESKTOP', 9, MUTED, bold=True).pack(anchor='w')
        self.nav = {}
        for name, title in self.PAGES:
            control = ttk.Button(side, text=title, command=lambda n=name: self.show(n), style='Nav.TButton')
            control.pack(fill='x', padx=px(10), pady=px(2))
            self.nav[name] = control
        self.update_badge = ttk.Button(side, command=lambda: self.settings.check_updates(), style='Primary.TButton')
        Label(side, f'Version {version}', 9, MUTED).pack(side='bottom', anchor='w', padx=px(18), pady=px(14))

        self.main = tk.Frame(root, bg=BG)
        self.main.pack(side='left', fill='both', expand=True)
        self.home, self.performance = Home(self, self.main), Performance(self, self.main)
        self.help, self.settings = Help(self, self.main), Settings(self, self.main)
        self.setup = tk.Frame(self.main, bg=BG)
        Label(self.setup, 'Set up', 19, WHITE, bold=True).pack(fill='x', padx=px(28), pady=(px(24), px(14)))
        self.wizard = Wizard(self, self.setup)
        self.wizard.frame.pack(fill='both', expand=True)
        self.frames = {'home': self.home.frame, 'performance': self.performance.frame, 'setup': self.setup, 'help': self.help.frame,
                       'settings': self.settings.frame}
        self.current = None
        self.nav['setup'].pack_forget()  # until we know that nothing is set up
        self.show('home')

        for event in ('<MouseWheel>', '<Button-4>', '<Button-5>'):
            root.bind_all(event, self._wheel)
        root.bind_all('<FocusIn>', self._focus, add='+')
        root.protocol('WM_DELETE_WINDOW', self.close)
        root.report_callback_exception = self._crash
        if WINDOWS:  # don't show the window until it's drawn; it starts out white
            root.attributes('-alpha', 0.0)
        root.deiconify()
        root.update_idletasks()
        if WINDOWS:
            # Not root.update() here: it would also handle a click on X, and close a window that isn't finished.
            root.after(30, lambda: root.attributes('-alpha', 1.0))

    # --- Threads and the UI --------------------------------------------------

    def post(self, callback):
        """From any thread: run this on the UI thread."""
        self.inbox.put(callback)

    def work(self, action, done, failed):
        """Run something slow off the UI thread. `failed` gets a sentence to show."""
        def run():
            try:
                value = action()
            except SetupError as exc:
                message = str(exc)
            except FAILURES as exc:
                message = f'{type(exc).__name__}. Try again, or run the checks under Help.'
            except Exception as exc:
                message = f'Something went wrong ({type(exc).__name__}).'
            else:
                self.post(lambda: done(value))
                return
            self.post(lambda: failed(message))
        threading.Thread(target=run, daemon=True).start()

    def pump(self):
        try:
            while not self.closed:
                try:
                    callback = self.inbox.get_nowait()
                except queue.Empty:
                    break
                try:
                    callback()
                except Exception:  # noqa: BLE001  one bad callback mustn't freeze every button
                    self._crash(*sys.exc_info())
        finally:
            if not self.closed:
                self.root.after(60, self.pump)

    def _crash(self, kind, value, trace):
        import traceback
        text = services.redact(''.join(traceback.format_exception(kind, value, trace)))
        try:
            path = background.home().parent / 'desktop-error.txt'
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding='utf-8')
        except OSError:
            pass
        print(text, file=sys.stderr) if sys.stderr else None

    def monitor(self):
        """Reads the runner's and account's status. The only thing that polls."""
        while not self.closed:
            seen = State()
            try:
                seen.runner, seen.account = services.runner_installed(), background.installed()
                if WINDOWS and not seen.runner and self.state.runner and not no_runner_file().exists():
                    # An unavailable disk or registry is not a Disconnect. Don't send the user back to setup.
                    seen.runner = seen.unavailable = True
                    seen.error = 'Can’t find the WSL disk right now. Check the drive. Desktop will keep checking.'
                elif seen.runner:
                    seen.distro = Folders.load().distro if WINDOWS else None
                    seen.startup = startup_enabled() if WINDOWS else True
                    try:
                        if self.upgrading.locked() and self.state.known:
                            # An update holds the WSL lock for minutes: show what we had instead of waiting.
                            seen.doc = self.state.doc
                        else:
                            with services.wsl:
                                seen.doc = connect.read_activity()
                                if WINDOWS and seen.doc is None and seen.distro == self.follow_distro:
                                    # No activity file yet and a stopped distribution both return None.
                                    seen.asleep = not services.distro_running()
                        if not isinstance(seen.doc, dict):
                            seen.doc = None
                        elif not WINDOWS and time.time() * 1000 - seen.doc.get('at', 0) > 45000 and not services.runner_active():
                            seen.doc = None  # the file outlives a stopped service
                    except FileNotFoundError:
                        pass
                    except FAILURES:
                        seen.error = 'Can’t read its status right now.'
                if seen.account:
                    seen.config = background.read_json(background.config_file())
                    seen.account_state = background.local_status(time.time())
            except FAILURES:
                seen.error = 'Can’t read its status right now.'
            except Exception:  # noqa: BLE001  anything else would end the only status loop for good
                self._crash(*sys.exc_info())
                seen.error = 'Can’t read its status right now.'
            seen.known = True
            self.post(lambda seen=seen: self._seen(seen))
            self.wake.wait(self.interval)
            self.wake.clear()

    def guard_wsl(self):
        """Every few seconds, even minimized: Windows stops the distribution soon after its last client exits."""
        while not self.closed:
            try:
                services.watch_keep_alive()
            except Exception as e:  # noqa: BLE001  the guard has to outlive any one failure
                action(f'keep-alive check failed: {type(e).__name__}: {e}')
            time.sleep(5)

    interval = 4.0

    def _seen(self, state):
        self.state = state
        if WINDOWS:
            self.follow_runner(state)
        self.redraw()
        # Often enough to follow a match, rarely enough not to notice when nobody is looking.
        self.interval = 4.0 if self.root.state() != 'iconic' else 30.0
        if (self.pending and not self.busy and not self.action and not self.wizard.running and state.runner
                and not state.unavailable and (self.pending == 'failed' or (self.pending == 'asleep' and state.doc) or is_idle(state.doc))
                and time.monotonic() > self.upgrade_after):
            self.upgrade()

    @property
    def set_up(self):
        return self.state.runner or self.state.account

    def reconnecting(self, state):
        return state.asleep and self.follow_distro is not None and state.distro == self.follow_distro

    def follow_runner(self, state):
        """Recover only a session we saw running. Opening Desktop must not boot a stopped WSL disk."""
        if not state.runner or services.stopped.is_set() or self.busy or self.wizard.running:
            self.follow_distro = None
            return
        if state.error or self.action or self.upgrading.locked():
            return
        at = (state.doc or {}).get('at')
        if isinstance(at, (int, float)) and is_fresh(at, time.time() * 1000):
            self.follow_distro = state.distro
        elif self.reconnecting(state) and time.monotonic() >= self.retry_after:
            # Windows can stop the whole distribution before the five-second keep-alive check.
            self.retry_after = time.monotonic() + 60
            self.control_runner('reconnect')

    def redraw(self):
        for view in (self.home, self.performance, self.settings):
            if view.frame is self.frames.get(self.current):
                view.update(self.state)
        working = self.wizard.place.page if self.wizard.running else ''
        for name, title in self.PAGES:
            if name in ('setup', 'settings'):
                self.nav[name].configure(text=title + ('  ·  working' if name == working else ''))
        # Set up is for the first time only. After that, Settings changes the same things.
        if self.current == 'setup' or self.wizard.unfinished or (self.state.known and not self.set_up):
            if not self.nav['setup'].winfo_manager():
                self.nav['setup'].pack(fill='x', padx=self.theme.px(10), pady=self.theme.px(2), before=self.nav['help'])
        else:
            self.nav['setup'].pack_forget()

    def refresh(self):
        self.wake.set()
        self.redraw()

    def say(self, message, tone='ok'):
        """One line at the top of Home. Good news goes away by itself."""
        notice = self.notice = (message, tone) if message else None
        if tone == 'ok' and message:
            self.root.after(15000, lambda: self.say('') if self.notice is notice else None)
        self.redraw()

    def badge(self, title):
        self.update_badge.configure(text=title)
        if not self.update_badge.winfo_manager():
            self.update_badge.pack(side='bottom', fill='x', padx=self.theme.px(12), pady=(0, self.theme.px(4)))

    # --- Navigation ----------------------------------------------------------

    def show(self, name):
        if name == self.current:
            return
        for key, frame in self.frames.items():
            if key == name:
                frame.pack(fill='both', expand=True)
            else:
                frame.pack_forget()
            self.nav[key].configure(style='On.Nav.TButton' if key == name else 'Nav.TButton')
        left, self.current = self.current, name
        if left == 'setup' and self.wizard.done:
            self.wizard.reset()
        for key, view in (('help', self.help), ('settings', self.settings)):
            if key == name:
                view.shown()
        self.redraw()

    def scroller(self):
        return {'home': self.home, 'performance': self.performance, 'setup': self.wizard.page_place, 'help': self.help,
                'settings': self.settings}[self.current].scroll

    def _wheel(self, event):
        if getattr(event.widget, 'winfo_class', lambda: '')() in ('Text', 'Treeview', 'Menu'):
            return
        if event.num in (4, 5):
            steps = -3 if event.num == 4 else 3
        else:
            steps = -round(event.delta / 40) or (-1 if event.delta > 0 else 1)
        self.scroller().wheel(steps)

    def _focus(self, event):
        scroll, widget = self.scroller(), event.widget
        if not isinstance(widget, str) and str(widget).startswith(str(scroll.body) + '.'):
            scroll.reveal(widget)

    # --- Actions -------------------------------------------------------------

    def control_runner(self, what, then=None):
        """Start, reconnect, stop, restart, repair or disconnect, one at a time."""
        if self.state.unavailable:
            messagebox.showinfo('GPU runner', self.state.error, parent=self.root)
            return False
        if self.action or self.busy or self.wizard.running:
            messagebox.showinfo('GPU runner', 'Wait for the current step to finish first.', parent=self.root)
            return False
        if self.upgrading.locked():  # it holds the WSL lock until it's done: a click would just hang
            messagebox.showinfo('GPU runner', 'The runner is updating. Try again when the update finishes.', parent=self.root)
            return False
        if what in ('stop', 'restart', 'repair'):
            # A stale status ("Not reporting") isn't proof it's idle: it may be in the middle of a match.
            working = self.state.doc and not is_idle(self.state.doc)
            question = 'The runner is in the middle of something. Interrupt it?' if working else ''
            if self.state.error and what != 'repair':
                question = 'The app can’t read the runner’s status, so it may be working on a match. Interrupt it?'
            if question and not messagebox.askyesno('GPU runner', question, default='no', parent=self.root):
                return False
        if what in ('stop', 'disconnect'):
            self.follow_distro = None
        distro = self.follow_distro
        action, self.action, message = {
            'reconnect': (lambda: services.reconnect_runner(distro), 'Reconnecting…', ''),
            'start': (services.start_runner, 'Starting…', ''), 'stop': (services.stop_runner, 'Stopping…', ''),
            'restart': (services.restart_runner, 'Restarting…', ''), 'repair': (services.repair, 'Restarting…', 'Repaired. The runner is starting.'),
            'disconnect': (services.disconnect_runner, 'Stopping…', 'The GPU runner is disconnected. You can also revoke its key on the website.')}[what]

        def finish(problem=''):
            self.action = ''
            if not problem and what in ('start', 'restart', 'repair', 'reconnect'):
                self.settling = time.monotonic() + 30
            self.say(problem or message, 'bad' if problem else 'ok')
            self.refresh()
            if not problem and what in ('start', 'restart', 'repair', 'reconnect'):
                self.upgrade()
            if then:
                then(problem)
        self.redraw()
        self.work(action, lambda _: finish(), finish)
        if WINDOWS and what != 'reconnect':
            self.keep_focus()
        return True

    def keep_focus(self):
        """Starting WSL opens an invisible window that takes the keyboard. Take it back, but only from that one."""
        if foreground_program() == 'msrdc.exe':
            self.root.focus_force()
        if self.action:
            self.root.after(300, self.keep_focus)
        else:
            self.root.after(1500, lambda: self.root.focus_force() if foreground_program() == 'msrdc.exe' else None)

    def control_account(self, start, then=None):
        if self.account_action or self.wizard.accounts.busy or self.wizard.saving:
            return
        self.account_action = 'Starting…' if start else 'Stopping…'

        def finish(problem=''):
            self.account_action = ''
            if problem:
                self.say(problem, 'bad')
            self.refresh()
            if then:
                then(problem)
        self.redraw()
        self.work(background.start if start else background.stop, lambda _: finish(), finish)

    def upgrade(self):
        """Bring what's installed up to this app's version, without holding up the window."""
        if not packaged() or not self.upgrading.acquire(blocking=False):
            return
        self.pending = False

        def work():
            try:
                updates.remove_old_copy()
                updates.clean_downloads()
                warning = connect.upgrade_account_program(self.version).strip()
                state = connect.upgrade_installed_runner(self.version)
                if state not in ('missing', 'unmanaged', 'newer'):
                    updates.install_launcher(self.version, environment())
                return state, warning
            finally:
                self.upgrading.release()

        def done(result):
            state, warning = result
            self.pending = state if state in ('busy', 'parallax-busy', 'asleep') else False
            self.upgrade_after = time.monotonic() + (10 if state in ('busy', 'parallax-busy') else 0)
            text, tone = {'updated': ('The GPU runner was updated.', 'ok'),
                          'parallax-updated': ('Parallax was updated and is ready.', 'ok'),
                          'parallax-custom': ('Parallax has local changes or a custom checkout. Desktop left it alone.', 'warn'),
                          'parallax-setup': ('Update the Parallax folder manually. Installing again leaves it unchanged.', 'warn'),
                          'parallax-rollback': ('Parallax could not update. The previous version is running again.', 'warn'),
                          'stopped': ('The GPU runner was updated. Press Start to use it.', 'ok'),
                          'newer': ('This computer has a newer GPU runner than this app. Check for updates in Settings.', 'warn'),
                          'unmanaged': ('This GPU runner was set up by hand, so the app won’t update it.', 'warn')}.get(state, ('', 'ok'))
            if text or warning:
                self.say(f'{text} {warning}'.strip(), 'warn' if warning else tone)
            self.refresh()

        def failed(message):
            self.pending, self.upgrade_after = 'failed', time.monotonic() + 60
            self.runner_warning = message + ' Desktop will retry.'
            self.refresh()

        self.work(work, done, failed)

    # --- One window ----------------------------------------------------------

    def release_lock(self):
        if self.lock:
            self.lock.release()
            self.lock = None

    def take_lock(self):
        if self.lock is None:
            lock = background.Lock(app_lock())
            self.lock = lock if lock.acquire() else None

    def watch(self):
        """Opening the app a second time shows this window instead."""
        request = app_lock().with_name('show')
        if request.exists():
            try:
                request.unlink()
            except OSError:
                pass
            self.root.deiconify()
            self.root.lift()
            self.root.focus_force()
        self.root.after(500, self.watch)

    def close(self):
        if self.busy:
            messagebox.showinfo('Resonance Desktop', f'Wait for {self.busy} to finish before closing.', parent=self.root)
        elif self.wizard.stopping or self.wizard.accounts.busy or self.wizard.saving or self.action or self.account_action:
            messagebox.showinfo('Resonance Desktop', 'Wait for this step to finish.', parent=self.root)
        elif self.wizard.running:
            self.wizard.cancel(close=True)
        else:
            self.quit()

    def quit(self):
        self.closed = True
        self.wake.set()
        self.wizard.accounts.cancelled.set()
        self.release_lock()
        for timer in self.root.tk.splitlist(self.root.tk.call('after', 'info')):
            self.root.tk.call('after', 'cancel', timer)
        self.root.destroy()

    def run(self):
        self.pump()
        self.watch()
        threading.Thread(target=self.monitor, daemon=True).start()
        if WINDOWS:
            threading.Thread(target=self.guard_wsl, daemon=True).start()
        self.upgrade()
        if packaged():
            self.root.after(3000, lambda: self.settings.check_updates(quiet=True))
        self.root.mainloop()


def app_lock():
    return background.home().parent / 'app.lock'


def foreground_program():
    """The file name of the program whose window has the keyboard. Windows only."""
    if sys.platform != 'win32':
        return ''
    import ctypes
    from ctypes import wintypes
    user, kernel = ctypes.windll.user32, ctypes.WinDLL('kernel32', use_last_error=True)
    user.GetForegroundWindow.restype = wintypes.HWND
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    kernel.OpenProcess.restype, kernel.OpenProcess.argtypes = wintypes.HANDLE, [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    pid = wintypes.DWORD()
    user.GetWindowThreadProcessId(user.GetForegroundWindow(), ctypes.byref(pid))
    process = kernel.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not process:
        return ''
    try:
        name, length = ctypes.create_unicode_buffer(1024), wintypes.DWORD(1024)
        found = kernel.QueryFullProcessImageNameW(process, 0, name, ctypes.byref(length))
        return name.value.rpartition('\\')[2].lower() if found else ''
    finally:
        kernel.CloseHandle(process)


def mark_open():
    """A name Windows keeps while this process lives, so the installer knows to wait for the window to close."""
    if WINDOWS:
        import ctypes
        ctypes.windll.kernel32.CreateMutexW(None, False, 'ResonanceDesktop')


def open_app(version):
    lock = background.Lock(app_lock())
    if not lock.acquire():
        lock.close()
        if WINDOWS:
            import ctypes
            ctypes.windll.user32.AllowSetForegroundWindow(-1)  # Windows only lets the newest program come forward
        app_lock().with_name('show').touch()
        return 0
    mark_open()
    with keep_awake():
        App(version, lock).run()
    return 0


def smoke(version):
    """Build and draw every page, then close. Changes nothing."""
    app = App(version)
    app.state.known = app.state.runner = app.state.account = True
    app.state.account_state = ('Connected', '')
    for name, _ in App.PAGES:
        app.show(name)
        app.root.update()
    wizard = app.wizard
    for mode in ('account', 'local', 'full', 'split'):
        wizard.mode.set(mode)
        for page in (wizard.start, wizard.storage, wizard.pairing, wizard.credentials):
            page()
            app.root.update()
    for page in (wizard.add_runner, wizard.edit_keys, wizard.edit_connection, wizard.connection, wizard.edit_account):
        page()
        app.root.update()
    wizard.close()
    for source in ('chatgpt', 'key'):
        wizard.accounts.source.set(source)
        wizard.accounts.choose()
        wizard.accounts.ready()
        app.root.update()
    app.quit()
    return 0
