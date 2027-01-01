"""Exercise the bundled Linux/WSL upgrade against a private fake service tree."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

if sys.platform == 'linux':
    import upgrade_runner as update


@unittest.skipUnless(sys.platform == 'linux', 'Linux user services')
class Upgrade(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.bundle = self.home / 'New installer'
        self.target = self.home / '.local/share/resonance-runner'
        self.unit = self.home / '.config/systemd/user/resonance-runner.service'
        self.env = self.home / '.config/resonance-runner/env'
        self.snapshot = self.home / 'activity.json'
        for d in (self.bundle, self.target, self.unit.parent, self.env.parent):
            d.mkdir(parents=True)
        self.unit.write_text('ExecStart=%h/.local/share/resonance-runner/run-runner.sh\n')
        self.env.write_text('existing credentials and cache settings')
        (self.target / 'run-runner.sh').write_text('exec python3 runner --local-gpu --name MyPC')
        self.files = (*update.MODULES, 'wsl-gpu.ps1')
        for name in self.files:
            (self.bundle / name).write_text('# new')
            (self.target / name).write_text('# old')
        for name in update.ADDED:  # an older install has never had these
            (self.bundle / name).write_text('# new')
        (self.bundle / 'VERSION').write_text('1.3.0\n')
        self.idle = dict(at=int(time.time()*1000), phase='idle', reachable=True, insights={'state': 'waiting'})
        self.snapshot.write_text(json.dumps(self.idle))
        service = patch.object(update, 'service', return_value=b'active')
        self.service = service.start()
        self.addCleanup(service.stop)
        pause = patch.object(update.time, 'sleep')
        pause.start()
        self.addCleanup(pause.stop)

    def run_update(self):
        return update.upgrade(self.bundle, self.home, self.snapshot)

    def test_pre_versioned_install_updates_once_preserving_configuration(self):
        self.assertEqual(self.run_update(), 'updated')
        self.assertEqual([c.args[0] for c in self.service.call_args_list], ['is-active', 'stop', 'start', 'is-active'])
        self.assertEqual(self.env.read_text(), 'existing credentials and cache settings')
        self.assertIn('MyPC', (self.target / 'run-runner.sh').read_text())
        self.assertTrue(all((self.target / f).read_text() == '# new' for f in (*self.files, *update.ADDED)))
        self.service.reset_mock()
        self.assertEqual(self.run_update(), 'current')
        (self.bundle / 'VERSION').write_text('1.2.9')
        self.assertEqual(self.run_update(), 'newer')
        self.service.assert_not_called()

    def make_app(self, vendor='amd', wsl='1', reader='local'):
        # Run only the launcher's generation block. The fake app prints the flag inherited by its reader.
        source = Path(__file__).with_name('connect-gpu.sh').read_text()
        end = source.index('chmod 755 "$RUNNER_DIR/run-parallax.sh"')
        script = source[source.rindex('\n{\n', 0, end):source.index('\n', end)]
        checkout = self.home / 'GPU $test'
        python = checkout / '.venv/bin/python'
        python.parent.mkdir(parents=True, exist_ok=True)
        python.write_text('#!/bin/bash\necho "${HF_DEACTIVATE_ASYNC_LOAD-unset}"\n')
        python.chmod(0o755)
        subprocess.run(['bash', '-eu', '-c', script], check=True,
                       env=dict(PARALLAX_DIR=str(checkout), RUNNER_DIR=str(self.target),
                                WSL=wsl, VENDOR=vendor, READER_ENV=reader))
        return self.target / 'run-parallax.sh'

    def test_only_amd_wsl_with_local_reader_loads_serially(self):
        for options in [dict(vendor='nvidia'), dict(wsl='0'), dict(reader='')]:
            self.assertEqual(subprocess.check_output([self.make_app(**options)], env={}), b'unset\n')
        app = self.make_app()
        self.assertEqual(subprocess.check_output([app], env={}), b'1\n')
        self.assertEqual(subprocess.check_output([app], env={'HF_DEACTIVATE_ASYNC_LOAD': '0'}), b'0\n')

    def test_existing_amd_wsl_reader_gets_same_launcher_when_idle_even_if_modules_current(self):
        app = self.make_app()
        expected = app.read_bytes()
        old = self.make_app(reader='').read_bytes()
        self.assertEqual(self.run_update(), 'updated')
        for config in ['HSA_ENABLE_DXG_DETECTION=1\n', 'JEV_URL=http://127.0.0.1:8105/v1/systemone\n']:
            self.env.write_text(config)
            self.assertEqual(self.run_update(), 'current')
        config = 'HSA_ENABLE_DXG_DETECTION=1\nJEV_URL=http://127.0.0.1:8105/v1/systemone\n'
        self.env.write_text(config)
        self.snapshot.write_text(json.dumps(dict(self.idle, phase='running')))
        self.assertEqual(self.run_update(), 'busy')
        self.assertEqual(app.read_bytes(), old)
        self.snapshot.write_text(json.dumps(self.idle))
        self.assertEqual(self.run_update(), 'updated')
        self.assertEqual(self.run_update(), 'current')
        self.assertEqual(app.read_bytes(), expected)
        self.assertEqual(subprocess.check_output([app], env={}), b'1\n')
        self.assertEqual(self.env.read_text(), config)
        app.write_bytes(old + b'# custom\n')
        self.assertEqual(self.run_update(), 'current')

    def test_a_failed_update_takes_the_added_files_away_again(self):
        self.service.side_effect = [b'active', None, None, b'failed', None]
        with self.assertRaises(RuntimeError):
            self.run_update()
        self.assertTrue(all((self.target / f).read_text() == '# old' for f in self.files))
        self.assertFalse(any((self.target / f).exists() for f in update.ADDED))

    def test_identical_release_advances_marker_without_interrupting_work(self):
        self.assertEqual(self.run_update(), 'updated')
        self.service.reset_mock()
        self.snapshot.write_text(json.dumps(dict(self.idle, phase='running')))
        (self.bundle / 'VERSION').write_text('1.3.1')
        self.assertEqual(self.run_update(), 'current')
        self.assertEqual((self.target / 'desktop-version').read_text().strip(), '1.3.1')
        (self.bundle / 'VERSION').write_text('1.3.0')
        self.assertEqual(self.run_update(), 'newer')
        self.service.assert_not_called()

    def test_live_reader_checked_for_both_new_and_already_installed_launcher(self):
        app = self.make_app()
        unit = self.unit.with_name('parallax-app.service')
        unit.write_text('ExecStart=%h/.local/share/resonance-runner/run-parallax.sh\n')
        with patch.object(update.subprocess, 'run') as run, patch.object(update, 'Path') as proc:
            run.return_value.stdout = b'123\n'
            env = proc.return_value.read_bytes
            env.return_value = b'EXAMPLE=1\0'
            self.assertTrue(update.reader_needs_restart(unit, app, None))
            proc.assert_called_with('/proc/123/environ')
            for value in (b'0', b'1'):
                env.return_value = b'HF_DEACTIVATE_ASYNC_LOAD=' + value + b'\0'
                self.assertFalse(update.reader_needs_restart(unit, app, None))
            run.return_value.stdout = b'0\n'
            self.assertFalse(update.reader_needs_restart(unit, app, b'new launcher'))
            unit.write_text('ExecStart=/opt/custom')
            run.reset_mock()
            self.assertFalse(update.reader_needs_restart(unit, app, b'new launcher'))
            run.assert_not_called()

    def test_reload_reader_only_between_jobs_before_runner_resumes(self):
        with patch.object(update, 'reader_needs_restart', return_value=True), \
                patch.object(update.http.client, 'HTTPConnection') as http:
            response = http.return_value.getresponse.return_value
            response.status = 200
            idle = b'{"job_id":null}'
            for body in (b'{}', b'{"job_id":"match"}', OSError()):
                response.read.side_effect = [body]
                self.assertEqual(self.run_update(), 'busy')
            self.assertTrue(all(c.args == ('is-active',) for c in self.service.call_args_list))
            response.read.side_effect = [idle, b'{"job_id":"just started"}']
            self.assertEqual(self.run_update(), 'busy')
            self.assertEqual(self.service.call_args.args, ('start',))
            self.assertFalse((self.target / 'desktop-version').exists())
            self.service.reset_mock()
            response.read.side_effect = [idle, idle]
            self.assertEqual(self.run_update(), 'updated')
            self.assertEqual([c.args for c in self.service.call_args_list], [
                ('is-active',), ('stop',), ('try-restart', 'parallax-app.service'), ('start',),
                ('is-active', 'parallax-app.service'), ('is-active',)])

    def parallax_unit(self):
        # The service as connect-gpu.sh writes it, and as it was before OOMPolicy.
        source = Path(__file__).with_name('connect-gpu.sh').read_text()
        start = source.index('<<EOF\n', source.index('"$UNIT_DIR/parallax-app.service"')) + 6
        new = source[start:source.index('\nEOF\n', start) + 1]
        old = ''.join(line for line in new.splitlines(True) if 'OOMPolicy' not in line and 'lose the reader' not in line)
        unit = self.unit.with_name('parallax-app.service')
        unit.write_text(old)
        return unit, old, new

    def test_older_parallax_service_survives_its_readers_memory(self):
        unit, old, new = self.parallax_unit()
        self.assertIn('\nOOMPolicy=continue\n', new)
        with patch.object(update, 'reload_units') as reload:
            self.snapshot.write_text(json.dumps(dict(self.idle, phase='running')))
            self.assertEqual(self.run_update(), 'busy')
            self.assertEqual(unit.read_text(), old)
            self.snapshot.write_text(json.dumps(self.idle))
            self.assertEqual(self.run_update(), 'updated')
            self.assertEqual(unit.read_text(), old.replace('Restart=always', 'OOMPolicy=continue\nRestart=always'))
            reload.assert_called_once_with()
            self.assertNotIn('try-restart', [c.args[0] for c in self.service.call_args_list])
            self.assertEqual(self.run_update(), 'current')
            for own in (new, old.replace('Restart=always', 'OOMPolicy=stop\nRestart=always'), 'ExecStart=/opt/custom\nRestart=always\n'):
                unit.write_text(own)
                self.assertEqual(self.run_update(), 'current')
                self.assertEqual(unit.read_text(), own)

    def test_failed_upgrade_restores_the_parallax_service(self):
        unit, old, _ = self.parallax_unit()
        with patch.object(update, 'reload_units', side_effect=[OSError, None]) as reload, self.assertRaises(OSError):
            self.run_update()
        self.assertEqual(unit.read_text(), old)
        self.assertEqual(reload.call_count, 2)
        self.assertEqual(self.service.call_args.args, ('restart',))
        self.assertTrue(all((self.target / f).read_text() == '# old' for f in self.files))

    def test_defers_on_active_job_model_lost_connection_or_stale_status(self):
        for extra in [dict(phase='running'), dict(job={'match': 'qm2'}), dict(insights={'state': 'running'}),
                      dict(at=1), dict(reachable=False), dict(phase='stopping')]:
            self.snapshot.write_text(json.dumps(dict(self.idle, **extra)))
            self.assertEqual(self.run_update(), 'busy')
        self.assertTrue(all(c.args == ('is-active',) for c in self.service.call_args_list))
        self.assertFalse((self.target / 'desktop-version').exists())

    def test_an_idle_runner_without_a_team_still_updates(self):
        lost = dict(self.idle, sampledAt=None, reachable=None)
        for busy in (dict(phase='running'), dict(phase='error'), dict(insights={'state': 'running'})):
            self.snapshot.write_text(json.dumps(dict(lost, **busy)))
            self.assertEqual(self.run_update(), 'busy')
        self.snapshot.write_text(json.dumps(dict(lost, at=lost['at'] + 2000)))  # WSL's clock can be ahead
        self.assertEqual(self.run_update(), 'updated')

    def test_restores_unreachable_wsl_services_only_when_nothing_is_interrupted(self):
        with patch.dict(update.os.environ, {'WSL_DISTRO_NAME': 'Resonance-GPU-0123456789ab'}), \
                patch.object(update.subprocess, 'run') as run:
            self.service.side_effect = [b'', b'active', b'', b'', b'active']
            self.assertEqual(self.run_update(), 'updated')
            uid = update.os.getuid()
            self.assertEqual(run.call_args.args[0], [update.WSL, '-d', 'Resonance-GPU-0123456789ab', '-u', 'root', '--cd', '/',
                             '--exec', 'systemctl', 'restart', f'user-runtime-dir@{uid}.service', f'user@{uid}.service'])
            for name in self.files:
                (self.target / name).write_text('# old')
            run.reset_mock()
            self.service.side_effect = lambda action: b''
            self.snapshot.write_text(json.dumps(dict(self.idle, phase='running')))
            self.assertEqual(self.run_update(), 'busy')
            run.assert_not_called()
            self.snapshot.write_text(json.dumps(dict(self.idle, phase='running', at=1)))  # not running any more
            self.assertEqual(self.run_update(), 'busy')
            run.assert_called_once()
            run.reset_mock()
            update.os.environ['WSL_DISTRO_NAME'] = 'Ubuntu'
            self.assertEqual(self.run_update(), 'busy')
            run.assert_not_called()

    def test_failed_service_start_restores_previous_modules_and_launcher(self):
        app = self.make_app(reader='')
        old = app.read_bytes()
        self.env.write_text('HSA_ENABLE_DXG_DETECTION=1\nJEV_URL=http://127.0.0.1:8105/v1/systemone\n')
        self.service.side_effect = [b'active', b'', b'', b'failed', b'']
        with self.assertRaises(RuntimeError):
            self.run_update()
        self.assertEqual(app.read_bytes(), old)
        self.assertEqual(self.service.call_args.args, ('restart',))
        self.assertTrue(all((self.target / f).read_text() == '# old' for f in self.files))
        self.assertFalse((self.target / 'desktop-version').exists())

    def test_inactive_remains_stopped_and_unrelated_installs_are_ignored(self):
        self.service.return_value = b'inactive'
        self.assertEqual(self.run_update(), 'stopped')
        self.unit.write_text('ExecStart=/opt/custom-runner')
        self.assertEqual(self.run_update(), 'unmanaged')
        self.unit.unlink()
        self.assertEqual(self.run_update(), 'missing')
        self.service.assert_called_once_with('is-active')
