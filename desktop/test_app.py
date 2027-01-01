"""The real window, with a fake installer and a simulated runner. Nothing here leaves the computer."""
import gc
import os
from pathlib import Path
import tempfile
import threading
import time
import tkinter as tk
from tkinter import ttk
import unittest
from unittest.mock import patch

import accounts
import activity
import app
import background
import connect
import runtime
import services
import updates
import wizard
from test_connect import FORM


CLAUDE = dict(source='claude', model='claude-sonnet-5-5', name='Team PC', key=FORM['key'], claude='/old/claude')


def setUpModule():
    # runtime.action() appends to the real per-user log otherwise.
    folder = tempfile.TemporaryDirectory()
    unittest.addModuleCleanup(folder.cleanup)
    p = patch.object(runtime, 'actions_file', return_value=Path(folder.name) / 'actions.log')
    p.start()
    unittest.addModuleCleanup(p.stop)



def widgets(parent, kind=tk.Widget):
    for child in parent.winfo_children():
        if isinstance(child, kind):
            yield child
        yield from widgets(child, kind)


@unittest.skipUnless(os.getenv('DISPLAY') or connect.WINDOWS, 'Needs an X display or Windows')
class AppTests(unittest.TestCase):
    app = None

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        env = dict(HOME=tmp.name, USERPROFILE=tmp.name, LOCALAPPDATA=tmp.name, APPDATA=tmp.name)
        self.doc = dict(at=time.time() * 1000, sampledAt=time.time() * 1000, event='2026test', phase='idle', reachable=True,
                        metrics=dict(gpus=[dict(util=71, name='Radeon', memUsedMb=2048, memTotalMb=16384)]), insights=dict(state='waiting'))
        for p in (patch.dict(os.environ, env), patch.object(services, 'graphics', return_value=[('Radeon RX 7800 XT', 'amd')]),
                  patch.object(app.messagebox, 'showinfo'), patch.object(app.messagebox, 'showerror'),
                  patch.object(app.messagebox, 'askyesno', return_value=True), patch.object(app.webbrowser, 'open')):
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self.close)
        self.app = app.App('2.0.0')
        self.app.pump()

        def crash(kind, value, trace):  # Tk would only print it
            self.crash = value
        self.crash, self.app.root.report_callback_exception = None, crash

    def close(self):
        """Free the window here. Left to a later test's worker thread, each of its images stalls that thread for a second."""
        if self.app and not self.app.closed:
            self.app.quit()
        self.app = None
        gc.collect()

    def tearDown(self):
        if self.crash:
            raise self.crash

    def patch(self, target, name, *args, **options):
        p = patch.object(target, name, *args, **options)
        self.addCleanup(p.stop)
        return p.start()

    def shown(self):
        """All the text on the page that's open."""
        frame = self.app.frames[self.app.current]
        return '\n'.join(str(w.cget('text')) for w in widgets(frame) if 'text' in w.keys() and w.winfo_ismapped())

    def wait(self, condition, seconds=5):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            self.app.root.update()
            if condition():
                return
            time.sleep(0.01)
        self.fail('Timed out. On screen:\n' + self.shown())

    def wait_for(self, text):
        self.wait(lambda: text in self.shown())

    def click(self, name):
        self.app.root.update()
        found = [b for b in widgets(self.app.root, ttk.Button) if b.cget('text') == name and b.winfo_ismapped()]
        self.assertTrue(found, f'No {name!r} button in:\n{self.shown()}')
        found[0].invoke()
        self.app.root.update()

    def see(self, **state):
        seen = app.State()
        seen.known = True
        for key, value in state.items():
            setattr(seen, key, value)
        self.app._seen(seen)
        self.app.root.update()

    # --- Home ---

    def test_new_computer_offers_both_ways_to_set_up(self):
        self.see()
        self.assertIn('Set up this computer', self.shown())
        self.click('Use an AI account')
        self.assertEqual((self.app.current, self.app.wizard.mode.get()), ('setup', 'account'))

    def test_running_runner_shows_numbers_and_stops_and_starts(self):
        stop, start = self.patch(services, 'stop_runner'), self.patch(services, 'start_runner')
        self.see(runner=True, doc=self.doc)
        for text in ('71%', '2.0 GiB', 'of 16.0 GiB', 'Radeon', 'Ready', 'Active event: 2026test'):
            self.assertIn(text, self.shown())
        self.click('Stop')
        self.wait(lambda: not self.app.action)
        stop.assert_called_once()
        self.see(runner=True, doc=None)
        self.assertIn('Not running.', self.shown())
        self.click('Start')
        self.wait(lambda: not self.app.action)
        start.assert_called_once()

    def test_an_old_status_right_after_starting_is_not_an_alarm(self):
        self.patch(services, 'restart_runner')
        old = dict(self.doc, at=1)
        self.see(runner=True, doc=old)
        self.assertIn('Not reporting', self.shown())
        self.click('Restart')
        self.wait(lambda: not self.app.action)
        self.see(runner=True, doc=old)
        self.assertIn('Starting…', self.shown())
        self.app.settling = 0
        self.see(runner=True, doc=old)
        self.assertIn('Not reporting', self.shown())

    def test_a_failed_start_says_why_and_can_be_tried_again(self):
        self.patch(services, 'start_runner', side_effect=runtime.SetupError('Linux started, but its services don’t answer.'))
        self.see(runner=True)
        self.click('Start')
        self.wait_for('its services don’t answer')
        self.assertTrue(self.app.home.toggle.instate(['!disabled']))

    def test_asks_before_interrupting_a_match(self):
        stop = self.patch(services, 'stop_runner')
        app.messagebox.askyesno.return_value = False
        self.see(runner=True, doc=dict(self.doc, phase='running', step='live', job=dict(match='qm4', message='Tracking robots', progress=0.45)))
        self.assertIn('Tracking robots', self.shown())
        self.assertEqual(float(self.app.home.bar['value']), 45)
        self.click('Stop')
        app.messagebox.askyesno.assert_called_once()
        stop.assert_not_called()

    def test_an_unreadable_status_never_starts_or_silently_stops_it(self):
        start, stop = self.patch(services, 'start_runner'), self.patch(services, 'stop_runner')
        self.see(runner=True, error='Can’t read its status right now.')
        app.messagebox.askyesno.return_value = False
        self.click('Stop')
        stop.assert_not_called()
        app.messagebox.askyesno.return_value = True
        self.click('Stop')
        self.wait(lambda: not self.app.action)
        stop.assert_called_once()
        start.assert_not_called()

    def test_windows_recovers_a_lost_session_but_does_not_boot_on_open_or_after_stop(self):
        self.patch(app, 'WINDOWS', True)
        self.patch(app, 'startup_enabled', return_value=True)
        self.patch(services, 'stopped', threading.Event())
        installed = self.patch(services, 'runner_installed', return_value=True)
        running = self.patch(services, 'distro_running', return_value=False)
        read = self.patch(connect, 'read_activity', return_value=None)
        reconnect = self.patch(services, 'reconnect_runner', side_effect=runtime.SetupError('WSL is unavailable.'))
        self.patch(services, 'stop_runner', side_effect=services.stopped.set)
        self.patch(self.app, 'keep_focus')
        self.patch(app.Folders, 'load', return_value=runtime.Folders(distro='Resonance-GPU-0123456789ab'))
        threading.Thread(target=self.app.monitor, daemon=True).start()

        def poll():
            last = self.app.state
            self.app.wake.set()
            self.wait(lambda: self.app.state is not last and not self.app.action)

        self.wait_for('Press Start to reconnect')
        read.return_value = dict(self.doc, at=1)  # a stale file isn't evidence of a running session
        poll()
        read.return_value = None
        poll()
        reconnect.assert_not_called()
        read.return_value = dict(self.doc, phase='running', step='live', reachable=False, parallaxError='timed out')
        poll()
        self.assertIn('Retrying Parallax', self.shown())
        installed.return_value = False
        poll()
        self.assertIn('Can’t find the WSL disk', self.shown())
        self.assertNotIn('Set up local AI', self.shown())
        installed.return_value = running.return_value = True
        read.return_value = None  # no snapshot yet, but WSL is alive
        poll()
        reconnect.assert_not_called()
        running.return_value = False
        poll()
        reconnect.assert_called_once_with('Resonance-GPU-0123456789ab')
        poll()  # don't boot in a tight loop
        reconnect.assert_called_once()
        self.assertIn('Desktop will retry automatically', self.shown())
        self.click('Stop')
        self.wait(lambda: not self.app.action)
        self.app.retry_after = 0
        read.return_value = None
        poll()
        reconnect.assert_called_once()

    def test_windows_startup_reminder(self):
        self.patch(app, 'WINDOWS', True)
        change = self.patch(services, 'change_startup')
        self.see(runner=True, doc=self.doc, startup=False)
        self.click('Start with Windows')
        self.wait(lambda: change.called)
        self.see(runner=True, doc=self.doc, startup=True)
        self.assertNotIn('after a restart', self.shown())

    def test_account_card_stops_and_starts_the_background_program(self):
        stop = self.patch(background, 'stop')
        config = dict(source='chatgpt', model='gpt', name='Team PC')
        self.see(account=True, account_state=('Connected', '42 ranked'), config=config)
        for text in ('ChatGPT account', 'Connected', '42 ranked', 'Add local AI as a backup'):
            self.assertIn(text, self.shown())
        self.click('Stop')
        self.wait(lambda: not self.app.account_action)
        stop.assert_called_once()

    def test_monitor_reads_status_and_ignores_a_stopped_services_last_words(self):
        self.patch(app, 'WINDOWS', False)
        self.patch(services, 'runner_installed', return_value=True)
        self.patch(connect, 'read_activity', side_effect=lambda: self.doc)
        self.patch(services, 'runner_active', return_value=False)
        threading.Thread(target=self.app.monitor, daemon=True).start()
        self.wait_for('71%')
        self.doc = dict(self.doc, at=1)
        self.app.wake.set()
        self.wait_for('Not running.')

    # --- Upgrades and updates ---

    def test_packaged_app_upgrades_the_runner_and_waits_while_it_is_busy(self):
        self.patch(app, 'packaged', return_value=True)
        self.patch(services, 'runner_installed', return_value=True)
        self.patch(connect, 'upgrade_account_program', return_value='')
        launcher = self.patch(updates, 'install_launcher')
        self.patch(updates, 'remove_old_copy')
        self.patch(updates, 'clean_downloads')
        upgrade = self.patch(connect, 'upgrade_local', return_value='busy')
        self.see(runner=True, doc=self.doc)
        self.app.upgrade()
        self.wait(lambda: self.app.pending)
        self.see(runner=True, doc=self.doc)
        self.wait_for('GPU runner update pending')
        upgrade.assert_called_once()  # not again within the retry delay
        upgrade.return_value, self.app.upgrade_after = 'updated', 0
        self.see(runner=True, doc=dict(self.doc, phase='running'))
        self.wait_for('end the event on the AI page')
        upgrade.assert_called_once()
        self.see(runner=True, doc=self.doc)
        self.wait_for('The GPU runner was updated.')
        launcher.assert_called()

    def test_parallax_update_waits_for_idle_and_reports_rollback(self):
        self.patch(app, 'packaged', return_value=True)
        self.patch(connect, 'upgrade_account_program', return_value='')
        self.patch(updates, 'install_launcher')
        self.patch(updates, 'remove_old_copy')
        self.patch(updates, 'clean_downloads')
        upgrade = self.patch(connect, 'upgrade_installed_runner', side_effect=['parallax-busy', 'parallax-rollback'])
        self.see(runner=True, doc=dict(self.doc, phase='running'))
        self.app.upgrade()
        self.wait(lambda: self.app.pending == 'parallax-busy')
        self.app.upgrade_after = 0
        self.see(runner=True, doc=dict(self.doc, phase='running'))
        self.wait_for('Parallax update pending')
        upgrade.assert_called_once()
        self.see(runner=True, doc=self.doc)
        self.wait_for('The previous version is running again.')
        self.assertFalse(self.app.pending)

    def test_parallax_manual_update_does_not_suggest_rerunning_setup(self):
        self.patch(app, 'packaged', return_value=True)
        self.patch(connect, 'upgrade_account_program', return_value='')
        self.patch(connect, 'upgrade_installed_runner', return_value='parallax-setup')
        self.patch(updates, 'install_launcher')
        self.patch(updates, 'remove_old_copy')
        self.patch(updates, 'clean_downloads')
        self.see(runner=True, doc=self.doc)
        self.app.upgrade()
        self.wait_for('Update the Parallax folder manually')
        self.assertFalse(self.app.pending)

    def test_pending_upgrade_recovers_from_sleep_and_transient_failure(self):
        self.patch(app, 'packaged', return_value=True)
        self.patch(connect, 'upgrade_account_program', return_value='')
        self.patch(updates, 'install_launcher')
        self.patch(updates, 'remove_old_copy')
        self.patch(updates, 'clean_downloads')
        upgrade = self.patch(connect, 'upgrade_installed_runner', side_effect=['asleep', OSError(), 'current'])
        self.see(runner=True)
        self.app.upgrade()
        self.wait_for('will check for a GPU runner update')
        self.see(runner=True)
        upgrade.assert_called_once()
        self.see(runner=True, doc=self.doc)
        self.wait_for('Desktop will retry')
        self.app.upgrade_after = 0
        self.see(runner=True, doc=self.doc)
        self.wait(lambda: upgrade.call_count == 3 and not self.app.upgrading.locked())
        self.wait(lambda: 'Desktop will retry' not in self.shown())

    def test_update_check_download_and_handoff(self):
        self.patch(app, 'packaged', return_value=True)
        latest = self.patch(updates, 'latest', return_value=None)
        self.app.show('settings')
        self.click('Check for updates')
        self.wait_for('is the latest')
        latest.return_value = ('2.1.0', updates.WIN, 'digest')
        self.click('Check for updates')
        self.wait_for('Version 2.1.0 is available')
        self.assertTrue(self.app.update_badge.winfo_ismapped())
        self.patch(updates, 'download', side_effect=runtime.SetupError('Checksum verification failed.'))
        self.click('Update now')
        self.wait_for('Checksum verification failed.')
        self.assertFalse(self.app.busy)
        self.patch(updates, 'download', return_value=self.tmp / updates.WIN)
        handoff = self.patch(updates, 'apply', return_value=None)
        self.click('Update now')
        self.wait_closed()
        self.assertEqual(handoff.call_args.args[:2], (self.tmp / updates.WIN, 'digest'))

    def wait_closed(self):
        end = time.monotonic() + 5
        while not self.app.closed and time.monotonic() < end:
            self.app.root.update()
            time.sleep(0.01)
        self.assertTrue(self.app.closed)

    # --- Settings ---

    def settings(self, disk=None):
        self.patch(app, 'WINDOWS', True)
        self.patch(app, 'startup_enabled', return_value=False)
        self.patch(app, 'installed_distro_dir', return_value=disk)
        self.patch(app, 'old_startup_file', return_value=None)
        self.stale = self.patch(app, 'stale_distros', return_value=['Resonance-GPU'])
        self.see(runner=True, doc=self.doc)
        self.app.show('settings')

    def test_removes_old_entries_and_disconnects_after_asking(self):
        self.settings()
        remove = self.patch(app, 'remove_stale_distro', side_effect=lambda *_: setattr(self.stale, 'return_value', []))
        self.wait_for('Old entry with no disk: Resonance-GPU')
        self.click('Remove old entries')
        self.wait(lambda: 'Old entry' not in self.shown())
        self.assertEqual(remove.call_args.args[0], 'Resonance-GPU')
        disconnect = self.patch(services, 'disconnect_runner')
        app.messagebox.askyesno.return_value = False
        self.click('Disconnect')
        disconnect.assert_not_called()
        app.messagebox.askyesno.return_value = True
        self.click('Disconnect')
        self.wait_for('The GPU runner is disconnected.')

    def test_bumper_reader_switch(self):
        name = '  Read bumper numbers with the large model on this GPU'
        answers = {'status': dict(reader='on', pending=False, small=False), 'off': dict(reader='off', pending=True, small=False)}
        ask = self.patch(connect, 'bumper_reader', side_effect=lambda choice='status': answers[choice])
        self.settings()
        self.wait_for('this card is too small')  # 16 GB, full size
        self.doc['metrics']['gpus'][0]['memTotalMb'] = 20464  # what a 20 GB card reports
        self.app.settings.show_reader(answers['status'])
        self.wait_for('Names robots more often.')
        switch = next(b for b in widgets(self.app.root, ttk.Checkbutton) if b.cget('text') == name)
        switch.invoke()
        self.assertEqual(self.app.busy, 'the bumper reader')
        self.wait_for('Off. Parallax still names robots')
        self.assertIn('press Restart on Home', self.shown())
        self.assertEqual((ask.call_args.args, self.app.busy), (('off',), ''))
        ask.side_effect = runtime.SetupError('Try again.')
        switch.invoke()
        self.wait(lambda: not self.app.busy)
        self.assertFalse(self.app.settings.reader_on.get())  # it's still off
        ask.side_effect = None
        ask.return_value = dict(reader=None, pending=False, small=False)  # a Jev token
        self.app.show('home')
        self.app.show('settings')
        self.wait(lambda: name not in self.shown())

    def test_moving_the_disk_asks_and_blocks_closing(self):
        disk, target = self.tmp / 'C', self.tmp / 'D' / 'Resonance' / 'WSL'
        disk.mkdir()
        (disk / 'ext4.vhdx').write_bytes(b'x')
        self.settings(disk)
        self.patch(wizard, 'windows_drives', return_value=[(self.tmp / 'C', 1024), (self.tmp / 'D', 120 * 2**30)])
        release = threading.Event()
        self.addCleanup(release.set)
        move = self.patch(app, 'move_wsl_disk', side_effect=lambda *a: release.wait(5) and '')
        self.wait_for('Linux environment')
        self.click('Move to another drive…')
        menu = next(widgets(self.app.settings.mover, tk.Menu))
        self.assertIn('120.0 GiB', menu.entrycget(1, 'label'))
        menu.invoke(1)
        app.messagebox.askyesno.return_value = False
        self.click('Move')
        move.assert_not_called()
        app.messagebox.askyesno.return_value = True
        self.click('Move')
        self.wait(lambda: move.called)
        self.assertEqual(move.call_args.args[:2], (disk, target))
        self.app.close()
        self.assertFalse(self.app.closed)
        release.set()
        self.wait(lambda: not self.app.busy)
        self.app.show('home')
        self.wait_for('Moved to')

    # --- Changing what's set up ---

    def nav(self):
        return [name for name, _ in app.App.PAGES if self.app.nav[name].winfo_manager()]

    def account(self, **config):
        """An account that's connected, with its program's files in a private folder."""
        config = {**CLAUDE, **config}
        background.write_private(background.config_file(), config)
        self.patch(services, 'account_startup_enabled', return_value=False)
        self.see(account=True, account_state=('Connected', ''), config=config)
        return self.patch(background, 'install')

    def runner(self, **form):
        """A connected runner, as runner_settings.py reports it."""
        form = {**dict.fromkeys(connect.FIELDS, ''), 'name': 'Team PC', 'key': FORM['key'], 'tba': FORM['tba'], 'hf': FORM['hf'], **form}
        video = form.pop('video', True)
        status = dict(managed=True, video=video, hosted=bool(form['key']), saved=[k for k in connect.VIDEO_KEYS if form[k]],
                      **{k: form[k] for k in ('name', 'server', 'db', 'user', 'team')})
        self.patch(wizard, 'WINDOWS', False)
        return self.patch(connect, 'runner_settings', side_effect=lambda command='status', changes=None, wake=False:
                          dict(managed=True, video=video, **form) if command == 'form' else status)

    def test_set_up_is_only_there_until_something_is(self):
        self.assertNotIn('setup', self.nav())  # not known yet
        self.see()
        self.assertEqual(self.nav()[2], 'setup')
        self.see(account=True, config=CLAUDE)
        self.assertNotIn('setup', self.nav())
        self.see()
        self.assertIn('setup', self.nav())

    def test_set_up_stays_until_its_last_page_was_seen(self):
        self.patch(wizard, 'WINDOWS', False)
        self.patch(connect, 'install', return_value=None)
        self.to_install()
        self.app.show('home')
        self.app.wizard.launch()
        self.wait(lambda: self.app.wizard.done)
        self.see(runner=True, doc=self.doc)
        self.assertIn('setup', self.nav())
        self.app.show('setup')
        self.assertIn('Two things left', self.shown())
        self.click('Go to Home')
        self.assertNotIn('setup', self.nav())
        self.see()  # disconnected later: it starts from the beginning
        self.app.show('setup')
        self.assertIn('What should this computer do?', self.shown())

    def test_switching_from_chatgpt_to_claude_keeps_the_connection(self):
        install = self.account(source='chatgpt', model='gpt-6.2-sol')
        background.write_private(background.chatgpt_file(), dict(refresh_token='r', access_token='a', client_id='c', email='me@example.org',
                                                                 expires_in=3600, saved_at=time.time(), scopes=[]))
        self.patch(accounts, 'chatgpt_models', return_value={'gpt-6.2-sol': 'GPT-6.2 Sol', 'gpt-6-luna': 'GPT-6 Luna'})
        self.patch(accounts, 'find_claude', return_value='/new/claude')
        self.patch(accounts, 'claude_account', return_value=dict(email='me@example.org', plan='max'))
        self.click('Change account')
        self.assertEqual(self.app.current, 'settings')
        self.wait_for('Signed in as me@example.org')  # no new sign-in just to look
        self.assertNotIn('Connection key', self.shown())
        next(b for b in widgets(self.app.root, ttk.Radiobutton) if 'Claude account' in b.cget('text')).invoke()
        self.wait_for('Claude Code is signed in')
        self.assertEqual(self.shown().count('Cancel'), 1)  # an instant answer once drew the buttons twice
        self.click('Save')
        self.wait_for('Rankings now come from your Claude account.')
        config, signed_in, version, startup, _ = install.call_args.args
        self.assertEqual(config, dict(source='claude', model='claude-sonnet-5-5', name='Team PC', key=FORM['key'], claude='/new/claude'))
        self.assertEqual((signed_in, startup), (None, False))  # starting automatically stays off
        self.assertFalse(self.app.wizard.active or self.app.wizard.inline)

    def test_changing_only_the_model_keeps_the_api_key(self):
        install = self.account(source='anthropic', model='claude-opus-5-5', apiKey='sk-ant-' + 'a' * 30)
        install.side_effect = runtime.SetupError('Your team’s server refused the connection key or login.')
        self.click('Change account')
        self.app.wizard.accounts.model['anthropic'] = 'claude-haiku-5-5'
        self.click('Save')
        self.wait_for('refused the connection key')
        install.side_effect = None
        self.click('Try again')
        self.wait_for('Rankings now come from your Claude API key.')
        self.assertEqual((install.call_args.args[0]['model'], install.call_args.args[0]['apiKey']), ('claude-haiku-5-5', 'sk-ant-' + 'a' * 30))
        self.click('Change account or model…')
        self.app.wizard.accounts.provider.set('openai')
        self.app.wizard.accounts.choose()
        self.click('Save')  # the saved key is for the other provider
        self.assertIn('Paste the full API key', self.shown())
        self.click('Cancel')
        self.assertIn('Change account or model…', self.shown())

    def test_an_expired_chatgpt_sign_in_offers_a_new_one(self):
        self.account(source='chatgpt', model='gpt-6.2-sol')
        background.write_private(background.chatgpt_file(), dict(refresh_token='r', client_id='c'))
        self.patch(background.ChatGPT, 'token', side_effect=accounts.SignInNeeded('Sign in to ChatGPT again.'))
        self.click('Change account')
        self.wait_for('Sign in to ChatGPT again.')
        self.assertIn('Continue with ChatGPT', self.shown())

    def test_adding_an_account_uses_the_runners_connection(self):
        self.runner()
        install = self.patch(background, 'install')
        self.see(runner=True, doc=self.doc)
        self.click('Add an account')
        self.app.wizard.accounts.source.set('key')
        self.app.wizard.accounts.choose()
        self.app.wizard.entries['apiKey'].insert(0, 'sk-ant-' + 'a' * 30)
        self.click('Save')
        self.wait_for('This computer is connected')
        self.assertEqual({k: install.call_args.args[0][k] for k in ('name', 'key')}, dict(name='Team PC', key=FORM['key']))

    def test_adding_an_account_asks_when_the_runner_is_stopped(self):
        self.patch(connect, 'runner_settings', return_value=None)
        install = self.patch(background, 'install')
        self.see(runner=True)
        self.app.wizard.open('account')
        self.app.wizard.accounts.source.set('key')
        self.app.wizard.accounts.choose()
        self.app.wizard.entries['apiKey'].insert(0, 'sk-ant-' + 'a' * 30)
        self.click('Save')
        self.wait_for('Enter the connection here instead.')
        self.fill('key')
        self.click('Continue')
        self.wait_for('This computer is connected')
        self.assertEqual(install.call_args.args[0]['key'], FORM['key'])

    def test_video_keys_save_only_what_was_typed(self):
        self.runner()
        change = self.patch(connect, 'change_runner', return_value=False)
        self.see(runner=True, doc=self.doc)
        self.app.show('settings')
        self.wait_for('Saved video keys: The Blue Alliance, Hugging Face')
        self.click('Change video keys…')
        self.app.wizard.entries['hf'].insert(0, 'hf "quoted"')
        self.click('Save')
        self.assertIn('Check the Hugging Face token', self.shown())
        self.app.wizard.values['hf'].set('hf_new_token')
        self.click('Save')
        self.wait_for('press Restart on Home when no match is running')
        change.assert_called_once_with({'hf': 'hf_new_token'})
        self.assertEqual(self.app.wizard.values['hf'].get(), '')

    def test_dropping_jev_installs_the_reader_with_the_saved_settings(self):
        self.runner(jev='jev_token_1')
        install = self.patch(connect, 'install', return_value=None)
        self.see(runner=True, doc=self.doc)
        self.app.show('settings')
        self.wait_for('Jev')
        self.click('Change video keys…')
        self.app.wizard.drop_jev.set(True)
        self.click('Save')
        self.wait_for('Installed again')
        fields = dict(zip(connect.FIELDS, install.call_args.args[0].decode().split('\0')))
        self.assertEqual({k: fields[k] for k in ('key', 'tba', 'hf', 'jev')}, dict(key=FORM['key'], tba=FORM['tba'], hf=FORM['hf'], jev=''))

    def test_add_match_video_asks_only_for_the_video_keys(self):
        self.runner(video=False, tba='', hf='')
        install = self.patch(connect, 'install', return_value=None)
        self.patch(wizard, 'free_space', return_value=100 * 2**30)
        self.see(runner=True, doc=self.doc)
        self.app.show('settings')
        self.wait_for('without match video')
        self.click('Add match video…')
        self.wait_for('Where should the files go?')
        self.app.wizard.location.set(str(self.tmp / 'parallax'))
        self.click('Continue')
        self.fill('tba', 'hf')
        self.click('Install and connect')
        self.wait_for('This computer is connected')
        self.assertFalse(install.call_args.kwargs['insights_only'])
        self.assertEqual(install.call_args.args[0].split(b'\0')[1], FORM['key'].encode())

    def test_install_again_repeats_it_without_questions(self):
        self.runner()
        install = self.patch(connect, 'install', side_effect=runtime.SetupError('Not enough disk space.'))
        self.see(runner=True, doc=self.doc)
        self.app.show('settings')
        self.click('Install again…')
        self.wait_for('with your saved settings')
        self.app.wizard.location.set(str(self.tmp / 'parallax'))
        self.click('Install again')
        self.wait_for('Not enough disk space.')
        self.click('Back')
        self.assertIn('with your saved settings', self.shown())
        install.side_effect = None
        install.return_value = None
        self.click('Install again')
        self.wait_for('Installed again, with your saved settings.')
        self.assertFalse(install.call_args.kwargs['insights_only'])

    def test_changing_the_connection(self):
        self.account()
        self.runner()
        change = self.patch(connect, 'change_connection', side_effect=runtime.SetupError('Your team’s server refused the connection key or login.'))
        self.see(runner=True, account=True, doc=self.doc, account_state=('Connected', ''), config=CLAUDE)
        self.app.show('settings')
        self.wait_for('Connected as Team PC. Disconnecting stops it and deletes')
        self.click('Change name or key…')
        self.wait_for('Change the team connection')
        self.assertEqual((self.app.wizard.target.get(), self.app.wizard.values['name'].get()), ('both', 'Team PC'))
        self.app.wizard.values['name'].set('Shop PC')
        self.click('Save')
        self.wait_for('refused the connection key')
        self.assertEqual(self.app.wizard.values['name'].get(), 'Shop PC')  # still there to correct
        change.side_effect = None
        change.return_value = True
        self.click('Save')
        self.wait_for('Saved.')
        values, hosted, programs = change.call_args.args[:3]
        self.assertEqual((values['name'], values['key'], hosted, programs), ('Shop PC', '', True, ('runner', 'account')))

    def choose(self, name):
        next(b for b in widgets(self.app.root, ttk.Radiobutton) if b.cget('text').strip() == name and b.winfo_ismapped()).invoke()
        self.app.root.update()

    def test_choosing_a_program_shows_its_own_connection(self):
        config = dict(source='claude', model='claude-sonnet-5-5', name='Laptop', server='http://10.0.0.9:5984', db='ranks', user='ai', password='p', team='9068')
        self.account()
        self.runner(name='GPU PC', key='', server='http://10.0.0.5:5984', db='video', user='gpu', team='9068')
        change = self.patch(connect, 'change_connection', return_value=True)
        self.see(runner=True, account=True, doc=self.doc, account_state=('Connected', ''), config=config)
        self.app.wizard.edit_connection()
        self.wait_for('Change the team connection')
        values = self.app.wizard.values
        self.assertEqual((self.app.wizard.target.get(), values['name'].get(), values['server'].get()), ('runner', 'GPU PC', 'http://10.0.0.5:5984'))
        self.choose('Both')
        self.assertIn('Saving gives both the name and connection below', self.shown())
        values['password'].set('typed for the runner')
        self.choose('AI account')
        self.assertEqual([values[k].get() for k in ('name', 'server', 'db', 'user', 'password')], ['Laptop', 'http://10.0.0.9:5984', 'ranks', 'ai', ''])
        values['name'].set('Pit laptop')
        self.choose('AI account')  # again: nothing to refill
        self.click('Save')
        self.wait_for('Saved.')
        saved, hosted, programs = change.call_args.args[:3]
        self.assertEqual((saved['name'], saved['server'], hosted, programs), ('Pit laptop', 'http://10.0.0.9:5984', False, ('account',)))

    def test_a_pasted_key_stays_when_choosing_what_it_is_for(self):
        self.account()
        self.runner(name='GPU PC')
        self.see(runner=True, account=True, doc=self.doc, account_state=('Connected', ''), config=CLAUDE)
        self.app.wizard.edit_connection()
        self.wait_for('Change the team connection')
        self.app.wizard.entries['key'].insert(0, FORM['key'])
        self.choose('AI account')
        self.assertEqual([self.app.wizard.values[k].get() for k in ('name', 'key')], ['Team PC', FORM['key']])

    def test_the_connection_is_read_before_its_form_is_drawn(self):
        self.runner(key='', server='http://10.0.0.5:5984', db='video', user='gpu', team='9068')
        self.see(runner=True, doc=self.doc)
        self.assertIsNone(self.app.settings.runner_info)  # Settings wasn't open yet
        self.app.help.fix('connection', None)
        self.wait_for('Change the team connection')
        self.assertFalse(self.app.wizard.hosted.get())
        self.assertEqual([self.app.wizard.values[k].get() for k in ('server', 'db', 'user', 'team')], ['http://10.0.0.5:5984', 'video', 'gpu', '9068'])

    def test_changing_the_key_with_nothing_connected_opens_set_up(self):
        self.see()
        self.app.help.fix('connection', None)
        self.app.root.update()
        self.assertEqual(self.app.current, 'setup')
        self.assertIn('What should this computer do?', self.shown())

    def test_a_stopped_runners_connection_cannot_be_changed(self):
        self.patch(connect, 'runner_settings', return_value=None)
        self.see(runner=True)
        self.app.wizard.edit_connection()
        self.wait_for('The GPU runner is stopped. Start it on Home')
        self.assertFalse(self.app.wizard.inline)
        self.account()
        self.see(runner=True, account=True, config=CLAUDE)
        self.app.wizard.edit_connection()
        self.wait_for('This changes the AI account only.')
        self.assertEqual((self.app.wizard.target.get(), self.app.wizard.values['name'].get()), ('account', 'Team PC'))

    def test_a_runner_without_a_team_number_asks_for_it(self):
        """connect-gpu.sh, run by hand, doesn't save one."""
        self.runner(key='', server='http://10.0.0.5:5984', db='scouting', jev='jev_token_1')
        account, install = self.patch(background, 'install'), self.patch(connect, 'install', return_value=None)
        self.see(runner=True, doc=self.doc)
        self.click('Add an account')
        self.app.wizard.accounts.source.set('key')
        self.app.wizard.accounts.choose()
        self.app.wizard.entries['apiKey'].insert(0, 'sk-ant-' + 'a' * 30)
        self.click('Save')
        self.wait_for('a team number.')
        self.app.wizard.entries['team'].insert(0, '9068')
        self.click('Continue')
        self.wait_for('This computer is connected')
        self.assertEqual({k: account.call_args.args[0][k] for k in ('server', 'team')}, dict(server='http://10.0.0.5:5984', team='9068'))
        self.app.wizard.edit_keys()
        self.app.wizard.drop_jev.set(True)
        self.click('Save')
        self.wait_for('Connect to your team')
        self.app.wizard.entries['team'].insert(0, '9068')
        self.click('Continue')
        self.click('Install and connect')
        self.wait_for('Installed again')
        fields = dict(zip(connect.FIELDS, install.call_args.args[0].decode().split('\0')))
        self.assertEqual((fields['team'], fields['jev'], fields['hf']), ('9068', '', FORM['hf']))
        self.app.wizard.install_again()
        self.wait_for('with your saved settings')
        self.app.wizard.location.set(str(self.tmp / 'parallax'))
        self.click('Install again')
        self.assertIn('Connect to your team', self.shown())

    def test_dropping_jev_without_a_saved_token_asks_for_it(self):
        self.runner(jev='jev_token_1', hf='')
        install = self.patch(connect, 'install', return_value=None)
        self.see(runner=True, doc=self.doc)
        self.app.wizard.edit_keys()
        self.app.wizard.drop_jev.set(True)
        self.click('Save')
        self.wait_for('Add your video keys')
        self.fill('hf')
        self.click('Install and connect')
        self.wait_for('Installed again')
        self.assertTrue(install.called)

    def test_a_check_that_fails_after_reading_leaves_a_page_with_buttons(self):
        self.runner(jev='jev_token_1', hf='not a token')
        self.see(runner=True, doc=self.doc)
        self.app.wizard.edit_keys()
        self.app.wizard.drop_jev.set(True)
        self.click('Save')
        self.wait_for('Check the Hugging Face token')
        self.assertIn('Video keys', self.shown())
        self.assertEqual([self.app.wizard.values[k].get() for k in connect.VIDEO_KEYS], ['', '', ''])
        self.click('Cancel')

    def test_a_change_blocks_closing_and_other_changes(self):
        self.runner()
        release = threading.Event()
        self.addCleanup(release.set)
        self.patch(connect, 'change_connection', side_effect=lambda *a: release.wait(5))
        self.see(runner=True, doc=self.doc)
        self.app.wizard.edit_connection()
        self.wait_for('Change the team connection')
        self.click('Save')
        self.app.close()
        self.assertFalse(self.app.closed)
        self.app.wizard.install_again()
        self.assertIn('Saving', self.shown())
        release.set()
        self.wait(lambda: not self.app.wizard.active)

    def test_a_late_answer_does_not_replace_another_page(self):
        release = threading.Event()
        self.addCleanup(release.set)
        self.runner()
        connect.runner_settings.side_effect = lambda *a, **k: release.wait(5) and None
        self.see(runner=True, doc=self.doc)
        self.app.wizard.install_again()
        self.app.wizard.edit_account()
        release.set()
        time.sleep(0.2)
        self.app.root.update()
        self.assertIn('Which account should rank teams?', self.shown())

    # --- Help ---

    def test_checks_show_a_fix_and_logs_can_be_copied(self):
        self.patch(services, 'checks', side_effect=lambda _: iter([('Internet', 'ok', 'Fine.', ''), ('Linux services', 'bad', 'No answer.', 'repair')]))
        self.patch(services, 'log', side_effect=lambda source: f'{source} log line')
        repair = self.patch(services, 'repair')
        self.see(runner=True, doc=self.doc)
        self.app.show('help')
        self.wait(lambda: 'runner log line' in self.app.help.log.get('1.0', 'end'))
        self.click('Copy')
        self.assertEqual(self.app.root.clipboard_get(), 'runner log line')
        self.click('Run checks')
        self.wait_for('Run again')
        repair.side_effect = runtime.SetupError('Still no answer.')
        self.click('Repair')
        self.wait_for('Still no answer.')
        self.assertTrue(repair.called)

    def test_report_file(self):
        self.patch(services, 'checks', side_effect=lambda _: iter([('Internet', 'ok', 'Fine.', '')]))
        self.patch(services, 'log', return_value='a line')
        path = self.tmp / 'report.txt'
        self.patch(app.filedialog, 'asksaveasfilename', return_value=str(path))
        self.app.show('help')
        self.click('Save report…')
        self.wait_for('Saved')
        self.assertIn('Resonance Desktop 2.0.0', path.read_text(encoding='utf-8'))

    # --- Set up ---

    def fill(self, *keys):
        for key in keys:
            self.app.wizard.entries[key].insert(0, FORM[key])

    def to_install(self):
        """Through setup for local AI, up to the install button."""
        self.app.wizard.open('local')
        self.wait(lambda: self.app.wizard.cards is not None)
        self.assertEqual(self.app.wizard.vendor.get(), 'amd')
        self.click('Continue')
        self.app.wizard.location.set(str(self.tmp / 'install'))
        self.click('Continue')
        self.click('Continue')
        self.assertIn('Paste the full connection key', self.shown())
        self.fill('key')
        self.click('Continue')

    def test_install_shows_progress_and_other_pages_still_work(self):
        self.patch(wizard, 'WINDOWS', False)
        finish = threading.Event()
        self.addCleanup(finish.set)

        def install(payload, progress, vendor, **options):
            self.assertTrue(options['insights_only'])
            self.assertEqual(payload.split(b'\0')[7:10], [b'', b'', b''])
            progress('Installing system packages')
            progress(activity.transfer('RESONANCE_DOWNLOAD ranking bytes 1000 4000'))
            finish.wait(5)
        self.patch(connect, 'install', side_effect=install)
        services.stopped.set()  # Stop or Disconnect earlier in this session
        self.addCleanup(services.stopped.clear)
        self.to_install()
        self.click('Install and connect')
        self.wait_for('25%')
        self.assertIn('✓  Installing system packages', self.shown())
        self.app.show('home')
        self.app.wizard.open('account')  # keeps the installation's page
        self.app.root.update()
        self.assertIn('Setting up this computer', self.shown())
        finish.set()
        self.wait_for('This computer is connected')
        self.assertFalse(services.stopped.is_set())  # setup started it again: the keep-alive watch is back on
        self.assertEqual(self.app.wizard.values['key'].get(), '')

    def test_match_video_and_an_account_are_set_up_together(self):
        self.patch(wizard, 'WINDOWS', False)
        order, account = [], dict(email='me@example.org', subject='s', access_token='t')

        def connect_account(config, signed_in, version, startup, progress):
            progress('Connecting to your team')
            order.append((config['source'], config['model'], config['name'], config['key'], signed_in))

        def install(payload, progress, vendor, **options):
            self.assertFalse(options['insights_only'])
            order.append(payload.split(b'\0')[7])
            if len(order) == 2:
                raise runtime.SetupError('Not enough disk space.')
        self.patch(background, 'install', side_effect=connect_account)
        self.patch(connect, 'install', side_effect=install)
        setup = self.app.wizard
        setup.accounts.account, setup.accounts.models = account, {'gpt-6.2-sol': 'GPT-6.2 Sol'}
        setup.open('split')
        self.click('Continue')
        self.assertIn('Signed in as me@example.org', self.shown())
        self.click('Continue')
        self.assertIn('Where should the files go?', self.shown())
        setup.location.set(str(self.tmp / 'install'))
        self.patch(wizard, 'free_space', return_value=100 * 2**30)
        self.click('Continue')
        self.fill('key')
        self.click('Continue')
        self.assertIn('Not notes, photos', self.shown())
        self.fill('tba', 'hf')
        self.click('Install and connect')
        self.wait_for('Not enough disk space.')
        self.assertFalse(setup.accounts.busy)
        self.click('Try again')
        self.wait_for('This computer is connected')
        self.assertIn('Parallax on our own GPU + ChatGPT or Claude account', self.shown())
        name, key = setup.values['name'].get(), FORM['key']
        self.assertEqual(order, [('chatgpt', 'gpt-6.2-sol', name, key, account), FORM['tba'].encode(),
                                 ('chatgpt', 'gpt-6.2-sol', name, key, None), FORM['tba'].encode()])  # the retry keeps the renewed sign-in

    def test_a_refused_account_stops_before_the_long_install(self):
        self.patch(wizard, 'WINDOWS', False)
        self.patch(background, 'install', side_effect=runtime.SetupError('Your team’s server refused the connection key or login.'))
        install, setup = self.patch(connect, 'install'), self.app.wizard
        setup.mode.set('split')
        setup.accounts.source.set('key')
        for key in ('key', 'tba', 'hf'):
            setup.values[key].set(FORM[key])
        self.app.show('setup')
        setup.credentials()
        self.click('Install and connect')
        self.wait_for('refused the connection key')
        install.assert_not_called()
        self.assertFalse(setup.running or setup.accounts.busy)

    def test_little_disk_space_asks_first(self):
        self.patch(wizard, 'WINDOWS', False)
        self.patch(wizard, 'free_space', return_value=10 * 2**30)
        self.app.wizard.open('full')
        self.click('Continue')
        self.app.wizard.location.set(str(self.tmp / 'install'))
        app.messagebox.askyesno.return_value = False
        self.click('Continue')
        self.assertIn('60 GB', app.messagebox.askyesno.call_args.args[1])
        self.assertIn('Where should the files go?', self.shown())
        app.messagebox.askyesno.return_value = True
        self.click('Continue')
        self.assertIn('Connect to your team', self.shown())

    def test_only_the_disk_it_already_has_skips_the_space_question(self):
        self.patch(wizard, 'WINDOWS', False)
        self.patch(wizard, 'free_space', return_value=10 * 2**30)
        app.messagebox.askyesno.return_value = False
        self.app.wizard.open('full')
        self.click('Continue')
        self.app.wizard.existing = self.tmp / 'disk'
        self.app.wizard.location.set(str(self.tmp / 'new'))
        self.click('Continue')
        app.messagebox.askyesno.assert_called_once()
        self.app.wizard.location.set(str(self.tmp / 'disk'))
        self.click('Continue')
        app.messagebox.askyesno.assert_called_once()
        self.assertIn('Connect to your team', self.shown())

    def test_setting_up_again_offers_the_name_it_already_has(self):
        self.see(runner=True, doc=dict(self.doc, name='Team PC'))
        self.app.wizard.mode.set('local')
        self.app.wizard.pairing()
        self.assertEqual(self.app.wizard.values['name'].get(), 'Team PC')
        self.app.wizard.values['name'].set('Shop PC')
        self.app.wizard.pairing()
        self.assertEqual(self.app.wizard.values['name'].get(), 'Shop PC')

    def test_nothing_installs_during_a_move_or_an_update(self):
        self.patch(wizard, 'WINDOWS', False)
        install, account = self.patch(connect, 'install'), self.patch(background, 'install')
        self.to_install()
        for busy, action in (('the move', self.app.wizard.launch), ('the update', self.app.wizard.accounts.install),
                             ('the update', self.app.wizard.accounts._claude_install)):
            self.app.busy = busy
            action()
            self.app.root.update()
            self.assertIn(f'Wait for {busy} to finish first.', self.shown())
        self.app.busy = ''
        for name in ('action', 'account_action'):
            setattr(self.app, name, 'Disconnecting…')
            self.app.wizard.launch()
            self.app.root.update()
            self.assertIn('Wait for the current step to finish first.', self.shown())
            setattr(self.app, name, '')
        install.assert_not_called()
        account.assert_not_called()
        self.assertFalse(self.app.wizard.running or self.app.wizard.accounts.busy)

    def test_the_account_stays_connected_while_setup_runs(self):
        self.patch(wizard, 'WINDOWS', False)
        finish, disconnect = threading.Event(), self.patch(background, 'disconnect')
        self.addCleanup(finish.set)
        install = self.patch(connect, 'install', side_effect=lambda *a, **k: finish.wait(5) and None)
        background.write_private(background.config_file(), CLAUDE)
        self.see(account=True, account_state=('Connected', ''), config=CLAUDE)
        self.click('Set up local AI')  # in Settings, and the connection is known
        self.assertEqual(self.app.current, 'settings')
        self.click('Continue')
        self.app.wizard.location.set(str(self.tmp / 'install'))
        self.click('Continue')
        self.click('Install and connect')
        self.click('Disconnect')
        self.click('Change account or model…')
        self.assertEqual(app.messagebox.showinfo.call_count, 2)
        disconnect.assert_not_called()
        self.assertIn('Settings  ·  working', [str(b.cget('text')) for b in self.app.nav.values()])
        finish.set()
        self.wait_for('This computer is connected')
        self.assertEqual(install.call_args.args[0].split(b'\0')[:2], [b'Team PC', FORM['key'].encode()])
        self.click('Done')
        self.assertIn('Set up local AI…', self.shown())
        self.assertFalse(self.app.wizard.running)

    def test_failed_install_explains_and_retries(self):
        self.patch(wizard, 'WINDOWS', False)
        install = self.patch(connect, 'install', side_effect=runtime.SetupError('Not enough disk space.'))
        self.to_install()
        self.click('Install and connect')
        self.wait_for('Not enough disk space.')
        install.side_effect = None
        install.return_value = None
        self.click('Try again')
        self.wait_for('This computer is connected')

    def test_cancel_stops_the_installer_before_its_wsl_environment(self):
        self.patch(wizard, 'WINDOWS', True)
        self.patch(wizard, 'installed_distro_dir', return_value=None)
        self.patch(wizard, 'windows_drives', return_value=[])
        self.patch(runtime, 'fixed_drive', return_value=True)
        calls, started = [], threading.Event()

        def install(payload, progress, vendor, *, session, **options):
            session.distro = 'Resonance-GPU-0123456789ab'
            started.set()
            session.cancelled.wait(5)
            calls.append('installer finished')
            session.check()
        self.patch(connect, 'install', side_effect=install)
        self.patch(wizard, 'stop_wsl', side_effect=lambda env, distro: calls.append(distro))
        self.to_install()
        self.click('Install and connect')
        self.assertTrue(started.wait(2))
        app.messagebox.askyesno.return_value = False
        self.click('Cancel')
        self.assertEqual(calls, [])
        app.messagebox.askyesno.return_value = True
        self.app.close()
        self.wait_closed()
        self.assertEqual(calls, ['installer finished', 'Resonance-GPU-0123456789ab'])

    def test_starting_handles_no_clicks_yet(self):
        """Closing the window during App() used to crash it and leave the process behind."""
        self.app.quit()
        with patch.object(app, 'WINDOWS', True), patch.object(tk.Tk, 'update', side_effect=AssertionError('handled events too early')):
            self.app = app.App('2.0.0')
        self.app.pump()
        self.app.root.update()
        time.sleep(0.2)
        self.app.root.update()
        self.assertEqual(float(self.app.root.attributes('-alpha')), 1.0)

    def test_focus_ring_is_for_the_keyboard(self):
        button = self.app.home.actions.winfo_children()[0]
        self.app.root.update()
        button.event_generate('<<TraverseIn>>')
        self.assertTrue(button.instate(['alternate']))
        button.event_generate('<ButtonPress-1>')
        self.assertFalse(button.instate(['alternate']))

    def test_every_page_builds_and_draws_quickly(self):
        self.see(runner=True, account=True, doc=self.doc, account_state=('Connected', ''))
        began = time.monotonic()
        for _ in range(2):
            for name, _ in app.App.PAGES:
                self.app.show(name)
                self.app.root.update()
        self.assertLess(time.monotonic() - began, 5)  # it was 40 when ttk tiled two-pixel images over the cards

    def test_performance_graph(self):
        now = 780000
        chart, frame = self.app.performance.history, self.app.root
        self.app.show('performance')
        rows = app.readings({'samples': [[1, 70, 500, 99, 50], [660000, 0, 1024, None, 1024],
                                         [675000, 40, 2048, 25, 512], [690000, None, 2048, 10, 0],
                                         [750000, 71, 2048, 20, 10], [750000, 81, 3000, 50, 50],
                                         [780000, 20, 4096, 42, 66], [800000, 0, 0, 0, 0]]}, now)
        self.assertEqual(len(rows), 5)
        self.assertEqual(rows[0][1:], (0, 1, None, 1))
        frame.update()
        chart.update([('—', '')] * 4, rows, now, 15)
        frame.update()
        self.assertEqual(len(chart.plot.find_withtag('endpoint')), 3)
        chart.plot.event_generate('<Motion>', x=int(chart.x(675000)), y=25)
        frame.update()
        self.assertIn('40%', chart.caption.cget('text'))
        chart.step(-1)
        self.assertIn('0%', chart.caption.cget('text'))
        chart.select(1)
        chart.step(0)
        self.assertIn('4.0 GiB', chart.caption.cget('text'))
        chart.toggle.invoke()
        self.assertEqual(chart.grid.get_children()[0], '780000')
        self.assertEqual(chart.grid.set('690000', 'GPU'), '—')
        chart.update([('—', '')] * 4, [], 1400000, 15)
        self.assertFalse(chart.grid.get_children())


@unittest.skipUnless(os.getenv('DISPLAY') or connect.WINDOWS, 'Needs an X display or Windows')
class OneWindow(unittest.TestCase):
    def test_a_second_start_asks_the_first_to_show_itself(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, HOME=tmp, LOCALAPPDATA=tmp), \
                patch.object(app, 'App') as window, patch.object(app, 'keep_awake') as awake:
            first = background.Lock(app.app_lock())
            self.assertTrue(first.acquire())
            self.assertEqual(app.open_app('2.0.0'), 0)
            window.assert_not_called()
            awake.assert_not_called()
            self.assertTrue(app.app_lock().with_name('show').exists())
            first.release()
            app.open_app('2.0.0')
            window.assert_called_once()
            awake.return_value.__enter__.assert_called_once()
            awake.return_value.__exit__.assert_called_once()
            window.call_args.args[1].release()


if __name__ == '__main__':
    unittest.main()
