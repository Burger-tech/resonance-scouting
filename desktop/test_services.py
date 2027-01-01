"""What the app may start, stop, delete and show. Every command here is simulated."""
import io
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import background
import runtime
import services
from runtime import Folders, SetupError


def setUpModule():
    # runtime.action() appends to the real per-user log otherwise.
    folder = tempfile.TemporaryDirectory()
    unittest.addModuleCleanup(folder.cleanup)
    p = patch.object(runtime, 'actions_file', return_value=Path(folder.name) / 'actions.log')
    p.start()
    unittest.addModuleCleanup(p.stop)



def result(data=b'', code=0):
    return subprocess.CompletedProcess([], code, data, b'')


class Redaction(unittest.TestCase):
    def test_hides_every_kind_of_secret_and_keeps_the_rest_readable(self):
        key = 'rsa_' + 'ab12' * 4 + '_' + 'S3cret-' * 4
        text = '\n'.join([key, 'Authorization: Bearer abcdefgh12345678', 'sk-ant-api03-' + 'x' * 30, 'hf_' + 'y' * 30, 'http://team:hunter22@10.0.0.2:5984/db',
                          'password = "correct horse"', '"refresh_token": "rt-9999999"', 'eyJhbGciOi.eyJzdWIiOi.c2ln', 'HF_TOKEN=abcdef99', 'mentor@example.org'])
        clean = services.redact(text)
        for secret in ('S3cret', 'abcdefgh12345678', 'x' * 30, 'y' * 30, 'hunter22', 'correct', 'rt-9999999', 'c2ln', 'abcdef99', 'mentor'):
            self.assertNotIn(secret, clean)
        self.assertIn('rsa_ab12…', clean)  # enough to tell two keys apart
        self.assertIn('10.0.0.2:5984/db', clean)
        line = '2026-12-21T19:42:01-07:00 SHOP-PC run-runner.sh[412]: 19:42:01 Stopped by Ada Lovelace-King.'
        self.assertEqual(services.redact(line), '2026-12-21T19:42:01-07:00 run-runner.sh[412]: 19:42:01 Stopped by [name].')
        for line, clean in (('start 2026cocc: 3 x A40 GPU for up to 4 h (Ada (Pit) King)', 'start 2026cocc: 3 x A40 GPU for up to 4 h ([name])'),
                            ('Ignored a Start from Ada King that was sent while the runner was off. Start again.',
                             'Ignored a Start from [name] that was sent while the runner was off. Start again.'),
                            ("parallax-runner 1.4.0: 'Ada King's PC' → hosted team database; video", "parallax-runner 1.4.0: '[name]' → hosted team database; video"),
                            ("couldn't read runner-ada-king-s-pc: reading runner-ada-king-s-pc failed (HTTP 401): no",
                             "couldn't read runner-[name]: reading runner-[name] failed (HTTP 401): no"),
                            ("couldn't remove gpu-ada-pc-x1: deleting gpu-ada-pc-x1 failed (HTTP 0): no", "couldn't remove gpu-[name]: deleting gpu-[name] failed (HTTP 0): no"),
                            ('listing gpu-ada-pc-* failed (HTTP 500): no', 'listing gpu-[name]* failed (HTTP 500): no'),
                            ('12-21 19:42:01 started as SHOP-PC', '12-21 19:42:01 started as [name]')):
            self.assertEqual(services.redact(line), clean)
        plain = 'token usage: 812 in, 90 out\n12-21 19:42:01 ranked 42 teams for 2026cocc'
        self.assertEqual(services.redact(plain), plain)

    def test_report_goes_through_it_too(self):
        text = services.report('2.0.0', [('Internet', 'ok', 'Fine for me@example.org', '')], [('GPU runner', 'token=abcdef123')])
        self.assertIn('[ok] Internet', text)
        self.assertNotIn('me@example', text)
        self.assertNotIn('abcdef123', text)


class Windows(unittest.TestCase):
    """The Windows paths, on any OS."""
    DISTRO = 'Resonance-GPU-0123456789ab'

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.disk = self.tmp / 'wsl'
        self.disk.mkdir()
        (self.disk / 'ext4.vhdx').touch()
        self.entries = {self.DISTRO: self.disk, 'Resonance-GPU': self.tmp / 'gone', 'Ubuntu': self.tmp / 'also gone'}
        self.running = {'ubuntu', self.DISTRO.casefold()}
        for target, name, value in [(services, 'WINDOWS', True), (runtime, 'WINDOWS', True), (services, 'windows_dir', lambda: self.tmp),
                                    (runtime, 'windows_dir', lambda: self.tmp), (runtime, 'distro_entries', lambda: self.entries),
                                    (runtime, 'registered_distro_dir', self.entries.get), (services, 'running_distros', lambda _: self.running),
                                    (services.time, 'sleep', lambda _: None)]:
            p = patch.object(target, name, value)
            p.start()
            self.addCleanup(p.stop)
        for p in (patch.dict(os.environ, LOCALAPPDATA=tmp.name, APPDATA=tmp.name), patch.object(Folders, 'load', return_value=Folders(str(self.disk), '', self.DISTRO))):
            p.start()
            self.addCleanup(p.stop)
        (self.tmp / 'Resonance').mkdir()

    def test_only_our_own_entry_with_no_disk_can_be_unregistered(self):
        self.assertEqual(runtime.stale_distros(), ['Resonance-GPU'])

        def wsl(cmd, env, **options):
            if '--unregister' in cmd:
                self.entries.pop(cmd[-1])
            return result(code=1)  # WSL complains about the missing disk, and removes the entry anyway
        with patch.object(runtime, 'run_hidden', side_effect=wsl) as run:
            for name in (self.DISTRO, 'Ubuntu'):
                with self.assertRaisesRegex(SetupError, 'left alone'):
                    runtime.remove_stale_distro(name, {})
            run.assert_not_called()
            runtime.remove_stale_distro('Resonance-GPU', {})
            self.assertEqual([c.args[0][1:] for c in run.call_args_list], [['--unregister', 'Resonance-GPU']])
        self.assertEqual(set(self.entries), {self.DISTRO, 'Ubuntu'})

    def test_an_unplugged_drive_does_not_make_an_entry_old(self):
        with patch.object(Path, 'is_dir', return_value=False):
            self.assertEqual(runtime.stale_distros(), [])

    def test_old_startup_entry_is_offered_only_when_its_distro_is_gone(self):
        folder = self.tmp / 'Microsoft/Windows/Start Menu/Programs/Startup'
        folder.mkdir(parents=True)
        path = folder / 'resonance-gpu-wsl.vbs'
        self.assertIsNone(runtime.old_startup_file())
        path.write_text("' Written by connect-gpu.ps1\nCreateObject(\"Wscript.Shell\").Run \"wsl.exe -d Debian --exec /bin/sleep infinity\", 0")
        self.assertEqual(runtime.old_startup_file(), path)
        self.entries['debian'] = self.tmp
        self.assertIsNone(runtime.old_startup_file())

    def test_unfinished_or_disconnected_setup_is_not_a_runner(self):
        self.assertTrue(services.runner_installed())
        runtime.no_runner_file().touch()
        self.assertFalse(services.runner_installed())

    def test_repair_restarts_the_hidden_service_manager_as_root_in_our_distro_only(self):
        self.wsl(True)
        services.repair()  # the services answer: restarting them would only end the match in progress
        self.assertEqual(self.restarts(), 0)
        self.wsl(False)
        services.repair()
        self.assertEqual(self.restarts(), 1)
        commands = self.commands
        self.assertTrue(all(c[1:3] == ['-d', self.DISTRO] and '--shutdown' not in c for c in commands))
        root = [c for c in commands if 'user@1000.service' in c]
        self.assertEqual(root[0][root[0].index('-u') + 1], 'root')
        self.assertIn('resonance-runner.service', commands[-1])

    def wsl(self, reachable):
        """A distribution whose user services run, but answer only after they're restarted (unless `reachable`)."""
        self.commands = []

        def run(cmd, env, **options):
            self.commands.append(cmd)
            if 'user@1000.service' in cmd and 'restart' in cmd:
                self.reachable = True
            hidden = '--user' in cmd and not self.reachable
            return result(b'1000\n', 1 if hidden else 0)
        self.reachable = reachable
        for p in (patch.object(services, 'run_hidden', side_effect=run), patch.object(services, 'keep_wsl')):
            p.start()
            self.addCleanup(p.stop)

    def restarts(self):
        return sum('user@1000.service' in c and 'restart' in c for c in self.commands)

    def test_start_and_restart_recover_when_wsl_hides_the_services(self):
        for action in (services.start_runner, services.restart_runner):
            for reachable, expected in ((True, 0), (False, 1)):
                with self.subTest(action=action.__name__, reachable=reachable):
                    self.wsl(reachable)
                    action()
                    self.assertEqual(self.restarts(), expected)
                    self.assertIn('is-active', self.commands[-1])
                    services.keep_wsl.assert_called_once()  # or Windows stops it when whatever started it ends

    def test_keep_alive_is_ours_even_when_something_else_started_the_distribution(self):
        self.wsl(True)
        services.start_runner_host()
        services.keep_wsl.assert_called_once()  # its starter may exit, and Windows then stops it

    def test_watch_replaces_a_lost_keep_alive_but_never_boots_or_undoes_a_stop(self):
        self.wsl(True)
        with patch.object(services, 'kept', return_value=False), patch.object(services, 'runner_installed', return_value=True):
            services.stopped.clear()
            services.watch_keep_alive()
            self.assertEqual(services.keep_wsl.call_count, 1)
            self.running.discard(self.DISTRO.casefold())
            services.watch_keep_alive()  # stopped by something else: leave it stopped
            self.assertEqual(services.keep_wsl.call_count, 1)
            self.running.add(self.DISTRO.casefold())
            services.stop_runner()
            services.watch_keep_alive()
            self.assertEqual(services.keep_wsl.call_count, 1)
            services.start_runner()
            self.assertFalse(services.stopped.is_set())
            count = services.keep_wsl.call_count
            held = threading.Event()
            done = threading.Event()

            def hold():  # an update holds the lock for minutes
                with services.wsl:
                    held.set()
                    done.wait(5)
            holder = threading.Thread(target=hold)
            holder.start()
            held.wait(5)
            services.watch_keep_alive()  # returns at once instead of queueing behind it
            done.set()
            holder.join()
            self.assertEqual(services.keep_wsl.call_count, count)
        log = services.log('actions')
        for word in ('Stop', 'Start'):
            self.assertIn(word, log)

    def test_reconnect_only_starts_the_same_installed_runner_if_still_down(self):
        self.wsl(True)
        with patch.object(services, 'stopped', threading.Event()):
            services.reconnect_runner(self.DISTRO)  # already recovered
            self.running.clear()
            services.reconnect_runner('Resonance-GPU')  # installation changed
            services.stopped.set()
            services.reconnect_runner(self.DISTRO)
            services.stopped.clear()
            runtime.no_runner_file().touch()
            services.reconnect_runner(self.DISTRO)  # disconnected
            services.keep_wsl.assert_not_called()
            runtime.no_runner_file().unlink()
            services.reconnect_runner(self.DISTRO)
            services.keep_wsl.assert_called_once()
            self.assertIn('start', self.commands[-2])
            self.assertEqual(self.restarts(), 0)

    def test_checks_offer_the_fix_that_fits(self):
        response = io.BytesIO(b'2.0.0')
        response.headers = {}
        doc = dict(at=time.time() * 1000, phase='idle', reachable=True, metrics=dict(gpus=[dict(name='RX 7800 XT')]))

        def found(**patches):
            with patch.object(services.updates, 'request', return_value=response), patch.object(background, 'installed', return_value=False), \
                    patch.object(services, 'user_services', return_value=patches.get('services', True)):
                return {name: (tone, fix) for name, tone, _, fix in services.checks(lambda: patches.get('doc', doc))}
        healthy = found()
        self.assertEqual(healthy['Old WSL entries'], ('warn', 'stale'))
        self.assertEqual((healthy['GPU runner'], healthy['Graphics card']), (('ok', ''), ('ok', '')))
        self.assertEqual(found(services=False)['Linux services'], ('bad', 'repair'))
        self.assertEqual(found(doc=dict(doc, at=1))['GPU runner'], ('bad', 'repair'))
        lost = found(doc=dict(doc, sampledAt=None, metrics=dict(gpus=[])))
        self.assertEqual(lost['GPU runner'], ('warn', 'connection'))
        self.assertNotIn('Graphics card', lost)  # the driver isn't the problem
        self.running = {'ubuntu'}
        self.assertEqual(found()['GPU runner'], ('warn', 'start'))

    def test_reading_a_log_never_wakes_wsl(self):
        with patch.object(services, 'run_hidden', return_value=result('ranked · token=abcdef12\n'.encode())) as run:
            self.assertEqual(services.log('runner'), 'ranked · token=…')
            self.running = {'ubuntu'}
            run.reset_mock()
            self.assertIn('stopped', services.log('video'))
            run.assert_not_called()

    def test_uninstall_stops_everything_but_deletes_no_disk(self):
        startup = runtime.startup_file()
        startup.parent.mkdir(parents=True)
        runtime.set_startup(True, self.DISTRO)
        with patch.object(background, 'installed', return_value=True), patch.object(background, 'disconnect') as disconnect, \
                patch.object(services, 'stop_wsl') as stop, patch.object(services, 'run_hidden') as run:
            services.uninstall()
            disconnect.assert_called_once()
            self.assertEqual(stop.call_args.args[1], self.DISTRO)
            run.assert_not_called()
        self.assertFalse(startup.exists())
        self.assertTrue((self.disk / 'ext4.vhdx').exists())

    def test_finds_cards_that_can_run_the_models(self):
        names = 'AMD Radeon(TM) Graphics\r\nAMD Radeon RX 7800 XT\r\nNVIDIA GeForce RTX 4060\r\nMicrosoft Basic Display Adapter\r\n'
        with patch.object(services, 'run_hidden', return_value=result(names.encode())):
            self.assertEqual(services.graphics(), [('NVIDIA GeForce RTX 4060', 'nvidia'), ('AMD Radeon RX 7800 XT', 'amd')])


if __name__ == '__main__':
    unittest.main()
