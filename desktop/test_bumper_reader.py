"""The Linux side of Settings → Bumper reader, with fake services and a private home folder."""
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

import connect

if sys.platform == 'linux':
    import bumper_reader as reader
    import fcntl

KEYS = 'RESONANCE_AGENT_KEY=rsa_private\nRESONANCE_COUCH_PASSWORD="a\\"b c"\n'


class Package(unittest.TestCase):
    def test_helper_is_packaged(self):
        self.assertIn('bumper_reader.py', connect.FILES)
        compile(connect.resource('bumper_reader.py').read_bytes(), 'bumper_reader.py', 'exec')


@unittest.skipUnless(sys.platform == 'linux', 'Linux user services')
class Reader(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.env = self.home / '.config/resonance-runner/env'
        self.env.parent.mkdir(parents=True)
        self.target = self.home / '.local/share/resonance-runner'
        self.target.mkdir(parents=True)
        self.snapshot = self.home / 'activity.json'
        self.snapshot.write_text(json.dumps(dict(at=time.time() * 1000, phase='idle', reachable=True, insights={'state': 'waiting'})))
        self.write(reader.LOCAL)
        self.live, self.actions = 'on', []
        self.job = None
        for name, value in (('service', self.service), ('start_app', self.start_app), ('api', self.api)):
            p = patch.object(reader.parallax, name, value)
            p.start()
            self.addCleanup(p.stop)
        self.find = reader.running
        p = patch.object(reader, 'running', lambda: self.live)
        p.start()
        self.addCleanup(p.stop)

    def write(self, *lines):
        self.env.write_text(KEYS + ''.join(line + '\n' for line in lines))
        self.env.chmod(0o600)

    def service(self, action, unit):
        self.actions.append((action, unit.split('.')[0]))
        return True

    def start_app(self):
        self.actions.append(('ready', 'parallax-app'))
        self.live = reader.saved(self.env)

    def api(self, path):
        return {'status': {'status': 'ready'}, 'job/active': {'job_id': self.job}}[path]

    def change(self, choice):
        return reader.change(self.home, self.snapshot, choice)

    def test_off_and_on_again_restart_an_idle_parallax_and_keep_the_rest(self):
        self.assertEqual(self.change('off'), {'reader': 'off', 'pending': False, 'small': False})
        text = self.env.read_text()
        self.assertTrue(text.startswith(KEYS))
        # Without an address Parallax names no robots at all.
        self.assertIn(reader.LOCAL + '\n', text)
        self.assertTrue(text.endswith('RESONANCE_BUMPER_READER=off\nFRC_JUDGE_VENV=/nonexistent/bumper-reader-off\n'))
        self.assertEqual(stat.S_IMODE(self.env.stat().st_mode), 0o600)
        self.assertEqual([a for a in self.actions if a[0] != 'is-active'], [
            ('stop', 'resonance-runner'), ('stop', 'parallax-app'), ('ready', 'parallax-app'), ('start', 'resonance-runner')])
        self.assertEqual(self.change('on')['reader'], 'on')
        self.assertEqual(self.env.read_text(), KEYS + reader.LOCAL + '\nRESONANCE_BUMPER_READER=on\n')
        self.assertEqual([p.name for p in self.env.parent.iterdir()], ['env'])

    def test_during_an_event_it_waits_for_the_next_restart(self):
        self.snapshot.write_text(json.dumps(dict(json.loads(self.snapshot.read_text()), phase='running')))
        self.assertEqual(self.change('off'), {'reader': 'off', 'pending': True, 'small': False})
        self.assertEqual({a[0] for a in self.actions}, {'is-active'})
        self.assertFalse(self.change('on')['pending'])  # changed back before it applied

    def test_a_match_that_starts_meanwhile_is_left_alone(self):
        stop = self.service

        def service(action, unit):
            if action == 'stop':
                self.job = 'match'
            return stop(action, unit)
        with patch.object(reader.parallax, 'service', service):
            self.assertTrue(self.change('off')['pending'])
        self.assertNotIn(('stop', 'parallax-app'), self.actions)
        self.assertEqual(self.actions[-1], ('start', 'resonance-runner'))

    def test_the_runner_starts_again_when_parallax_does_not(self):
        with patch.object(reader.parallax, 'start_app', side_effect=RuntimeError), self.assertRaises(RuntimeError):
            self.change('off')
        self.assertEqual(self.actions[-1], ('start', 'resonance-runner'))

    def test_a_stopped_parallax_needs_no_restart(self):
        self.live = None
        self.assertEqual(self.change('off'), {'reader': 'off', 'pending': False, 'small': False})
        self.assertEqual(self.actions, [])

    def test_no_reader_of_its_own_changes_nothing(self):
        self.write()  # a Jev token, or insights only
        self.assertIsNone(self.change('off')['reader'])
        self.assertEqual(self.env.read_text(), KEYS)
        self.env.unlink()
        self.assertIsNone(reader.status(self.env)['reader'])

    def test_reports_the_compressed_model_and_keeps_a_custom_environment(self):
        self.write(reader.LOCAL, 'FRC_JUDGE_4BIT=1', 'FRC_JUDGE_VENV=/opt/mine')
        self.assertTrue(reader.status(self.env)['small'])
        self.assertEqual(self.change('off')['reader'], 'off')
        self.assertTrue(self.env.read_text().endswith(reader.OFF + '\n'))  # systemd uses the last one
        self.change('on')
        self.assertIn('FRC_JUDGE_VENV=/opt/mine\n', self.env.read_text())

    def test_not_while_an_update_replaces_the_files(self):
        with (self.target / '.update.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with self.assertRaises(BlockingIOError):
                self.change('off')
        self.assertNotIn(reader.OFF, self.env.read_text())

    def test_reads_what_the_running_parallax_was_started_with(self):
        server = ['-m', 'uvicorn', '--port', 'test-' + self.home.name]
        self.assertIn(' '.join(reader.SERVER.decode().split('\0')), (connect.ROOT / 'connect-gpu.sh').read_text())
        with patch.object(reader, 'SERVER', '\0'.join(server).encode()):
            self.assertIsNone(self.find())
            for extra, expected in (({}, 'on'), (dict([reader.OFF.split('=')]), 'off')):
                with subprocess.Popen([sys.executable, '-c', 'print(flush=True); input()', *server], env=extra,
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE) as process:
                    process.stdout.readline()
                    self.assertEqual(self.find(), expected)
                    process.communicate(b'\n')

    def test_without_the_service_manager_it_says_a_restart_is_needed(self):
        with patch.object(reader.parallax, 'service', return_value=False):
            self.assertEqual(self.change('off'), {'reader': 'off', 'pending': True, 'small': False})

    @unittest.skipIf(sys.platform == 'linux' and os.geteuid() == 0, 'It refuses to run as root')
    def test_runs_isolated_like_the_app_runs_it(self):
        result = subprocess.run([sys.executable, '-I', str(connect.resource('bumper_reader.py')), 'status'], capture_output=True, text=True,
                                env={'HOME': str(self.home), 'PATH': '/usr/bin:/bin'})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)['reader'], 'on')
        self.assertNotIn('rsa_private', result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
