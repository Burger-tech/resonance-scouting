"""Pages for AI insights with a ChatGPT or Claude account, or an API key: in the first setup, and later in Settings.
No GPU, WSL or model download."""
from __future__ import annotations

import queue
import re
import threading
import time
import tkinter as tk
from tkinter import messagebox, ttk
import webbrowser

import accounts
import background
import insights_api as api
import services
from background import SPLIT
from runtime import SetupError, environment
from theme import MUTED, WHITE, Label

NAMES = {'chatgpt': 'ChatGPT account', 'claude': 'Claude account', 'key': 'API key'}
#: The same, by what config.json calls them.
SOURCES = {'chatgpt': 'ChatGPT account', 'claude': 'Claude account', 'openai': 'OpenAI API key', 'anthropic': 'Claude API key'}
KEY_MODELS = {'anthropic': {'claude-opus-5-5': 'Opus 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-haiku-5-5': 'Haiku 5.5'}, 'openai': {'gpt-6.2-sol': 'GPT-6.2 Sol', 'gpt-6.3-astra': 'GPT-6.3 Astra', 'gpt-6-luna': 'GPT-6 Luna'}}
KEY_PAGES = {'anthropic': 'https://platform.claude.com/settings/keys', 'openai': 'https://platform.openai.com/api-keys'}
SENT = ('The AI service gets team numbers, scouting averages, Statbotics EPA, cycle counts and fixed-choice pit answers. '
        'Not notes, photos or scouts’ names.')
CLAUDE_USAGE = 'https://claude.ai/settings/usage'


def check_key(provider: str, key: str) -> str:
    """The same mix-ups the website refuses, before the key goes anywhere."""
    key = key.strip()
    if not re.fullmatch(r'[A-Za-z0-9_-]{20,300}', key):
        raise SetupError('Paste the full API key, without quotes or spaces.')
    if key.startswith('sk-ant-') != (provider == 'anthropic') or key.startswith(('sk-ant-oat', 'sk-ant-ort', 'sk-ant-admin', 'sk-admin')):
        raise SetupError('That isn’t an API key for ' + api.NAMES[provider] + '. Make one on its API keys page.')
    return key


class AccountPages:
    """`ui` is the setup wizard, whose page, text, button and field helpers these pages use."""

    def __init__(self, ui, version: str, site: str):
        self.ui, self.version, self.site = ui, version, site
        self.source, self.provider, self.key = tk.StringVar(), tk.StringVar(), tk.StringVar()
        self.startup = tk.BooleanVar(value=True)
        self.load()
        self.account: dict | None = None  # a finished ChatGPT sign-in, saved to disk by Install
        self.models: dict[str, str] = {}
        self.claude: str | None = None
        self.claude_user: dict | None = None
        self.cancelled = threading.Event()
        self.busy = False  # the window doesn't close during an install

    def load(self):
        """Start from what this computer uses now."""
        self.saved = saved = background.read_json(background.config_file())
        source = saved.get('source', 'chatgpt')
        self.source.set(source if source in ('chatgpt', 'claude') else 'key')
        self.provider.set(source if source in KEY_MODELS else 'anthropic')
        self.model = {'chatgpt': '', 'claude': next(iter(accounts.CLAUDE_MODELS)), 'anthropic': api.DEFAULT_MODELS['anthropic'],
                      'openai': api.DEFAULT_MODELS['openai']}
        if source in self.model and saved.get('model'):
            self.model[source] = saved['model']
        self.problem = ''  # why the saved ChatGPT sign-in can't be used

    # Every slow step runs off the UI thread and answers through a queue its page polls.
    def _work(self, action, done, failed, widget, tick=None):
        replies = queue.Queue()

        def work():
            try:
                replies.put((done, action()))
            except SetupError as e:
                replies.put((failed, str(e)))
            except Exception as e:
                replies.put((failed, f'Something went wrong ({type(e).__name__}). Try again.'))

        def poll():
            if not widget.winfo_exists():
                return
            if tick:
                tick()
            if replies.empty():
                self.ui.schedule(150, poll)
                return
            reply, value = replies.get_nowait()
            reply(value)

        threading.Thread(target=work, daemon=True).start()
        self.ui.schedule(20, poll)  # not now: the page isn't finished, and a quick answer may replace it

    def _panel_button(self, title, fn, style='TButton'):
        b = ttk.Button(self.ui.panel, text=title, command=fn, style=style)
        b.pack(anchor='w', pady=(0, self.ui.theme.px(10)))
        return b

    def _link(self, title, url):
        self._panel_button(title + '  ↗', lambda: webbrowser.open(url), 'Small.TButton')

    def _model_menu(self, choices: dict[str, str], slot: str):
        if self.model[slot] not in choices:
            preferred = api.DEFAULT_MODELS['openai']
            self.model[slot] = preferred if preferred in choices else next(iter(choices))
        Label(self.ui.panel, 'Model', 10, WHITE).pack(fill='x')
        names = list(dict.fromkeys(choices.values()))
        shown = tk.StringVar(value=choices[self.model[slot]])
        by_name = {name: model for model, name in reversed(choices.items())}

        def pick(name):
            self.model[slot] = by_name[name]
        menu = ttk.OptionMenu(self.ui.panel, shown, shown.get(), *names, command=pick)
        menu.pack(anchor='w', pady=(self.ui.theme.px(4), self.ui.theme.px(12)))

    # --- 02: which account -------------------------------------------------

    def choose(self):
        self.cancelled.set()  # leaving a sign-in page ends that attempt
        self.cancelled = threading.Event()
        ui = self.ui
        ui.page('Which account should rank teams?', 2)
        ui.options(self.source, list(NAMES.items()), self.choose)
        {'chatgpt': self._chatgpt, 'claude': self._claude, 'key': self._api_key}[self.source.get()]()
        if ui.inline:
            Label(ui.panel, SENT, 9, MUTED, wrap=True).pack(fill='x')
            ui.button('Cancel', ui.close, False)
        else:
            ui.button('Back', ui.start, False)

    def _next(self, action=None):
        self.ui.button('Save' if self.ui.inline else 'Continue', action or self.ui.after_account)

    def _chatgpt_login(self):
        """A new sign-in, or the one the background program already uses."""
        if self.account:
            return None if self.account.get('declined') else self.account
        saved = background.read_json(background.chatgpt_file())
        return saved if saved.get('refresh_token') and not saved.get('declined') else None

    def _chatgpt(self):
        ui = self.ui
        login = self._chatgpt_login()
        if login and self.models:
            ui.text(f"Signed in as {login.get('email') or 'your ChatGPT account'}. Using ChatGPT plan.")
            self._model_menu(self.models, 'chatgpt')
            self._link('Manage usage', accounts.USAGE_URL)
            self._panel_button('Use a different account', self._chatgpt_other)
            self._next()
            return
        if login and not self.problem:
            status = ui.text('Checking your ChatGPT sign-in…')

            def checked(models):
                self.models = models
                self.choose()

            def failed(message):
                self.problem = message
                self.choose()
            saved = background.ChatGPT(background.chatgpt_file())
            self._work(lambda: accounts.chatgpt_models(saved.token()), checked, failed, status)
            return
        if self.problem:
            ui.text(self.problem)
        ui.text('Rank teams with your ChatGPT plan. Nothing else to install, no graphics card needed and no API bill.')
        ui.text('You sign in on OpenAI’s page in your browser. Rankings use the same limits as the rest of your ChatGPT plan, '
                'and you can set a limit for Resonance in ChatGPT’s settings.')
        self._panel_button('Continue with ChatGPT', self._chatgpt_sign_in, 'Primary.TButton')

    def _chatgpt_other(self):
        self.account, self.models = None, {}
        self._chatgpt_sign_in(fresh=True)

    def _chatgpt_sign_in(self, fresh=False):
        ui, cancelled = self.ui, self.cancelled
        # Reusing the registration keeps the limit someone set for Resonance in ChatGPT.
        previous = {} if fresh else self.account or background.read_json(background.chatgpt_file())
        try:
            attempt = accounts.ChatGPTSignIn(background.host_id(), previous)
        except OSError:
            messagebox.showerror('Sign in', 'Could not start the sign-in. Check that this app can save files on this computer.', parent=ui.root)
            return
        ui.page('Finish signing in to ChatGPT', 2)
        status = ui.text('Your browser opened OpenAI’s sign-in page. Allow Resonance Scouting to use your ChatGPT plan, then come back here.')
        self._link('Open the page again', attempt.url)
        ui.button('Cancel', self.choose, False)
        webbrowser.open(attempt.url)

        def sign_in():
            account = attempt.wait(cancelled)
            if account.get('declined'):
                return account, {}
            return account, accounts.chatgpt_models(account['access_token'])

        def done(result):
            first = not previous
            self.account, self.models = result
            self.problem = ''
            if self.account.get('declined'):
                failed('You’re signed in, but ChatGPT didn’t get permission to share your plan. Try again and allow it, or use an API key.')
                return
            self.choose()
            if first:
                messagebox.showinfo('You’re using your ChatGPT plan', 'AI insights will use your ChatGPT plan. You can manage usage in ChatGPT’s settings.', parent=ui.root)

        def failed(message):
            ui.page('Not signed in yet', 2)
            ui.text(message)
            ui.button('Back', self.choose, False)
            ui.button('Try again', lambda: self._chatgpt_sign_in(fresh))
        self._work(sign_in, done, failed, status)

    def _claude(self):
        ui = self.ui
        self.claude = accounts.find_claude(self.claude or '')
        if self.claude and self.claude_user:
            who, plan = self.claude_user['email'] or 'your account', self.claude_user['plan']
            ui.text(f'Claude Code is signed in as {who}' + (f' ({plan.capitalize()} plan).' if plan else '.'))
            if not plan:
                ui.text('This login isn’t a Claude subscription, so Anthropic may bill each request.')
            self._model_menu(accounts.CLAUDE_MODELS, 'claude')
            self._link('Check Claude usage', CLAUDE_USAGE)
            self._panel_button('Use a different account', self._claude_sign_in)
            self._next()
            return
        ui.text('Rank teams through Claude Code, Anthropic’s own app, signed in with your Claude plan. No graphics card needed.')
        if not self.claude:
            ui.text('Step 1 of 2: install Claude Code. This runs Anthropic’s official installer for your user only.')
            self._panel_button('Install Claude Code', self._claude_install, 'Primary.TButton')
            return
        status = ui.text('Checking Claude Code…')

        def checked(user):
            self.claude_user = user
            if user:
                self.choose()
                return
            status.configure(text='Claude Code is installed. Step 2 of 2: sign in to it with your Claude account.')
            self._panel_button('Sign in to Claude Code', self._claude_sign_in, 'Primary.TButton')
        self._work(lambda: accounts.claude_account(self.claude, environment()), checked, lambda msg: checked(None), status)

    def _claude_install(self):
        if self.ui.blocked():
            return
        ui = self.ui
        ui.page('Installing Claude Code', 2)
        status = ui.text('Downloading it from Anthropic. This usually takes a minute or two.')
        ui.progress()
        self.busy = True

        def done(path):
            self.busy = False
            self.claude = path
            self.choose()

        def failed(message):
            self.busy = False
            ui.page('Claude Code isn’t installed', 2)
            ui.text(message)
            ui.button('Back', self.choose, False)
            ui.button('Try again', self._claude_install)
        self._work(lambda: accounts.install_claude(environment()), done, failed, status)

    def _claude_sign_in(self):
        ui, cancelled = self.ui, self.cancelled
        before = self.claude_user
        self.claude_user = None
        ui.page('Sign in to Claude Code', 2)
        env = environment()
        opened = accounts.open_claude_sign_in(self.claude, env)
        if opened:
            ui.text('1.  A Claude Code window opened. If it asks, choose your Claude account with a subscription.')
        else:
            ui.text('1.  Open a terminal and run this command:')
            entry = ttk.Entry(ui.panel)
            entry.insert(0, accounts.CLAUDE_COMMAND)
            entry.configure(state='readonly')
            entry.pack(fill='x', pady=(0, 12))
        ui.text('2.  Your browser opens Anthropic’s page. Sign in and approve Claude Code.')
        ui.text('3.  If the page shows a code, paste it in the Claude Code window.')
        status = ui.text('Waiting for Claude Code to sign in. This page continues on its own.')
        if opened:
            self._panel_button('Open the window again', lambda: accounts.open_claude_sign_in(self.claude, env))
        ui.button('Back', self.choose, False)
        if before:  # the login may not change, so there's nothing to wait for
            status.configure(text='Press Continue when you’ve finished signing in.')
            ui.button('Continue', self.choose)
            return

        def wait():
            end = time.monotonic() + accounts.SIGN_IN_S
            while not cancelled.is_set() and time.monotonic() < end:
                user = accounts.claude_account(self.claude, env)
                if user:
                    return user
                cancelled.wait(3)
            raise SetupError('Claude Code isn’t signed in yet.')

        def done(user):
            self.claude_user = user
            self.choose()

        def failed(message):
            status.configure(text=message)
            ui.button('Check again', self.choose)
        self._work(wait, done, failed, status)

    def _api_key(self):
        ui, provider = self.ui, self.provider.get()
        ui.text('Use a Claude or OpenAI API key. The provider bills it per use, separately from any ChatGPT or Claude plan.')
        ui.options(self.provider, [('anthropic', 'Claude'), ('openai', 'OpenAI')], self.choose)
        self._model_menu(KEY_MODELS[provider], provider)
        saved = self.saved.get('apiKey') if self.saved.get('source') == provider else ''
        ui.field('apiKey', 'API key', True, 'Saved. Leave blank to keep it.' if saved else 'Stored on this computer only.', self.key)
        self._link('Make an API key', KEY_PAGES[provider])

        def go():
            try:
                self.key.set(check_key(provider, self.key.get().strip() or saved))
            except SetupError as e:
                ui.problem(str(e))
                return
            ui.after_account()
        self._next(go)

    # --- 04: install -------------------------------------------------------

    def config(self, form: dict[str, str], hosted: bool) -> dict:
        source = self.source.get()
        if source == 'key':
            source = self.provider.get()
        config = {'source': source, 'model': self.model[source], 'name': form['name'].strip()}
        for key in ('key',) if hosted else ('server', 'db', 'user', 'password', 'team'):
            config[key] = form[key] if key == 'password' else form[key].strip()
        if source == 'claude':
            config['claude'] = self.claude
        elif source in KEY_MODELS:
            config['apiKey'] = self.key.get()
        return config

    def ready(self):
        ui = self.ui
        ui.page('Ready to install', 4)
        ui.text(f'A small background program connects to your team and ranks teams with your {NAMES[self.source.get()]}'
                ' whenever this computer is on and online.')
        ui.text(SENT)
        ttk.Checkbutton(ui.panel, text='  Start when I sign in to this computer', variable=self.startup).pack(anchor='w')
        ui.button('Back', ui.pairing, False)
        ui.button('Install and connect', self.install)

    def install(self):
        ui = self.ui
        if ui.blocked():
            return
        changing = ui.inline and background.installed()
        if changing:  # the team connection stays as it is
            saved = background.read_json(background.config_file())
            config = self.config({k: saved.get(k) or '' for k in ('name', 'key', 'server', 'db', 'user', 'password', 'team')}, bool(saved.get('key')))
        else:
            try:
                config = self.config(*ui.form())
            except SetupError as e:
                ui.problem(str(e))
                return
        hosted, startup = bool(config.get('key')), self.startup.get()
        account = self.account if config['source'] == 'chatgpt' else None
        ui.unfinished = not ui.inline
        ui.page('Saving' if changing else 'Setting up this computer', 4)
        label = ui.text('Preparing setup')
        ui.progress()
        steps = queue.Queue()
        self.busy = True

        def tick():
            while not steps.empty():
                label.configure(text=steps.get_nowait())

        def done(_):
            self.busy = False
            self.account = None  # the background program renews it from here on
            self.key.set('')
            ui.clear_secrets()
            if changing:
                ui.close(f"Saved. Rankings now come from your {SOURCES[config['source']]}.")
                return
            ui.done = not ui.inline
            ui.page('This computer is connected')
            ui.text('Two things left on the website:')
            ui.text(f'1.  Settings → AI insights: choose “ChatGPT or Claude on a computer” and press Enable AI insights. If Parallax runs on your own GPU, choose “{SPLIT}” instead.\n2.  Events: choose your active event.')
            ui.text('You can close this app. It keeps working in the background' + (' and starts when you sign in.' if startup else ' until you sign out.'))
            if hosted:
                ui.button('Open the website', lambda: webbrowser.open(self.site + '#/settings/ai-insights'), False)
            ui.finish_button()
            ui.app.refresh()

        def failed(message):
            self.busy = False
            ui.page('Not saved yet' if changing else 'Not connected yet')
            ui.problem(message)
            ui.button('Back', self.choose if ui.inline else ui.pairing, False)
            ui.button('Try again', self.install)

        def work():
            background.install(config, account, self.version, services.account_startup_enabled() if changing else startup, steps.put)
        self._work(work, done, failed, label, tick)

    def connect(self, config: dict, account: dict | None, startup: bool, progress) -> None:
        """The account's part of setting up both. The wizard calls this from its installer thread."""
        self.busy = True
        try:
            background.install(config, account, self.version, startup, progress)
            self.account = None  # the background program renews it from here on, and a retry keeps that one
        finally:
            self.busy = False

    def forget(self):
        """After disconnecting: the next setup starts from the sign-in."""
        self.account, self.models, self.claude_user = None, {}, None
        self.load()
        self.ui.reset()
