"""Changing the connected runner's settings: the Linux helper on a private home folder, and what the app does around it."""
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import background
import connect
import runtime
import services
from test_connect import FORM

if sys.platform == 'linux':
    import bumper_reader
    import fcntl
    import runner_settings as settings
    import upgrade_parallax

READER = ['TEAM_READER=jev', 'JEV_URL=http://127.0.0.1:8105/v1/systemone', 'JUDGE_PHASE_EXCLUSIVE=1', 'RESONANCE_BUMPER_READER=off',
          'FRC_JUDGE_VENV=/nonexistent/bumper-reader-off']


@unittest.skipUnless(sys.platform == 'linux', 'Linux user services')
class Helper(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.env = self.home / '.config/resonance-runner/env'
        self.target = self.home / '.local/share/resonance-runner'
        self.parallax = self.home / 'my parallax'
        for folder in (self.env.parent, self.target, self.parallax):
            folder.mkdir(parents=True)
        self.write(['RESONANCE_AGENT_KEY=' + FORM['key'], *READER, 'PATH=/usr/bin'])
        self.dotenv = self.parallax / '.env'
        self.dotenv.write_text(f'# mine\nTBA_API_KEY={FORM["tba"]}\nHF_TOKEN="{FORM["hf"]}"\nJEV_TYPESAFE_API_TOKEN=\nRUNPOD_API=x\n')
        self.dotenv.chmod(0o600)

    def write(self, env, *more, name='Team’s "PC" $1', locale='C.UTF-8'):
        self.env.write_text('\n'.join(env) + '\n')
        self.env.chmod(0o600)
        # As connect-gpu.sh writes it.
        script = '''printf '#!/usr/bin/env bash\\nexec python3 %s\\n' "$(printf '%q ' "$@")"'''
        args = [str(self.target / 'parallax_runner.py'), '--parallax-dir', str(self.parallax), '--name', name, '--local-gpu', '--max-hours', '12', *more]
        text = subprocess.run(['bash', '-c', script, '-', *args], capture_output=True, check=True, env={'LC_ALL': locale, 'PATH': '/usr/bin:/bin'}).stdout
        (self.target / 'run-runner.sh').write_bytes(text)
        (self.target / 'run-runner.sh').chmod(0o755)

    def run_it(self, command, changes=None):
        return settings.run(self.home, command, io.StringIO(json.dumps(changes)))

    def test_packaged_and_agrees_with_the_installer(self):
        self.assertIn('runner_settings.py', connect.FILES)
        script = (connect.ROOT / 'connect-gpu.sh').read_text()
        for text in (*settings.ENV.values(), *settings.KEYS.values(), *(line.split('=')[0] + '=' for line in settings.READER), *settings.ARGS.values()):
            self.assertIn(text, script)
        self.assertEqual(set(settings.ENV) | set(settings.ARGS) | set(settings.KEYS) | {'name'}, set(connect.FIELDS))
        self.assertLessEqual({bumper_reader.OFF, bumper_reader.LOCAL}, set(settings.READER))

    def test_status_has_no_secrets_and_form_has_them_all(self):
        status = self.run_it('status')
        self.assertEqual(status, dict(managed=True, video=True, hosted=True, name='Team’s "PC" $1', server='', db='', user='', team='', saved=['tba', 'hf']))
        form = self.run_it('form')
        self.assertEqual([form[k] for k in ('key', 'tba', 'hf', 'jev')], [FORM['key'], FORM['tba'], FORM['hf'], ''])
        connect.form_bytes(form, True)  # good enough for the installer

    def test_a_name_bash_had_to_escape(self):
        self.write(['RESONANCE_AGENT_KEY=' + FORM['key']], name='Équipe 1', locale='C')
        self.assertIn("$'", (self.target / 'run-runner.sh').read_text())
        self.assertEqual(self.run_it('status')['name'], 'Équipe 1')

    def test_change_name_and_key(self):
        after = self.run_it('change', dict(name="Shop's PC; rm -rf /", key='rsa_new'))
        self.assertEqual(after['name'], "Shop's PC; rm -rf /")
        self.assertEqual(self.env.read_text().splitlines(), ['RESONANCE_AGENT_KEY=rsa_new', *READER, 'PATH=/usr/bin'])
        launcher = self.target / 'run-runner.sh'
        self.assertEqual([stat.S_IMODE(f.stat().st_mode) for f in (self.env, launcher, self.dotenv)], [0o600, 0o755, 0o600])
        (self.target / 'parallax_runner.py').write_text('import json, sys; print(json.dumps(sys.argv[1:]))')
        ran = json.loads(subprocess.run([launcher], capture_output=True, check=True).stdout)
        self.assertEqual(ran, ['--parallax-dir', str(self.parallax), '--name', "Shop's PC; rm -rf /", '--local-gpu', '--max-hours', '12'])
        self.assertEqual({f.name for f in self.env.parent.iterdir()}, {'env'})

    def test_automatic_parallax_updates_still_recognize_the_launcher(self):
        self.run_it('change', dict(name='Shop PC'))
        (self.parallax / '.git').mkdir()
        (self.parallax / '.venv/bin').mkdir(parents=True)
        (self.parallax / '.venv/bin/python').touch()
        (self.target / 'desktop-version').touch()
        (self.target / 'run-parallax.sh').write_text(f"#!/usr/bin/env bash\ncd -- '{self.parallax}' || exit 1\n"
                                                     'exec .venv/bin/python -m uvicorn --app-dir web app:app --host 127.0.0.1 --port 8004\n')
        unit = self.home / '.config/systemd/user/parallax-app.service'
        unit.parent.mkdir(parents=True)
        unit.write_text('ExecStart=%h/.local/share/resonance-runner/run-parallax.sh\n')
        self.assertEqual(upgrade_parallax.managed_checkout(self.home, self.target), self.parallax)

    def test_between_the_website_and_an_own_server(self):
        password = 'a"b\\ c\\'
        server = dict(key='', server='http://10.0.0.2:5984', db='scouting', user='admin', password=password, team='9068')
        self.assertFalse(self.run_it('change', server)['hosted'])
        self.assertEqual({k: self.run_it('form')[k] for k in server}, server)
        self.assertIn('RESONANCE_COUCH_PASSWORD="a\\"b\\\\ c\\\\"\n', self.env.read_text())  # as connect-gpu.sh quotes it
        blank = dict.fromkeys(server, '')
        self.run_it('change', {**blank, 'key': FORM['key']})
        self.assertEqual({k: self.run_it('form')[k] for k in server}, {**blank, 'key': FORM['key']})
        self.assertNotIn('--couch', (self.target / 'run-runner.sh').read_text())

    def test_video_keys(self):
        self.run_it('change', dict(hf='hf_new_token'))
        self.assertEqual(self.dotenv.read_text(), f'# mine\nTBA_API_KEY={FORM["tba"]}\nJEV_TYPESAFE_API_TOKEN=\nRUNPOD_API=x\nHF_TOKEN=hf_new_token\n')
        self.assertIn(READER[1], self.env.read_text())
        self.run_it('change', dict(jev='jev_token_1'))  # Parallax would keep asking its own reader otherwise
        self.assertEqual(self.env.read_text(), f'RESONANCE_AGENT_KEY={FORM["key"]}\nPATH=/usr/bin\n')
        self.assertIsNone(bumper_reader.saved(self.env))

    def test_refuses_what_would_break_it(self):
        before = self.env.read_text()
        for changes in ({}, [], dict(key=''), dict(name=''), dict(jev=''), dict(name='a\nb'), dict(other='x'), dict(server='http://x'), dict(name=3)):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.run_it('change', changes)
        self.write(before.splitlines(), '--insights-only')
        self.assertFalse(self.run_it('status')['video'])
        with self.assertRaises(ValueError):
            self.run_it('change', dict(tba=FORM['tba']))
        with (self.target / '.update.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with self.assertRaises(BlockingIOError):
                self.run_it('change', dict(name='Shop PC'))
        self.assertEqual(self.env.read_text(), before)

    def test_leaves_other_setups_alone(self):
        self.write(['RESONANCE_AGENT_KEY=x', 'RESONANCE_AUTH_URL=https://example.org'])
        self.assertEqual(self.run_it('status'), {'managed': False})
        self.write(['RESONANCE_AGENT_KEY=x'])
        (self.target / 'run-runner.sh').write_text('#!/bin/sh\nexec /opt/my-own-runner\n')
        self.assertEqual(self.run_it('change', dict(name='x')), {'managed': False})
        self.env.unlink()
        self.assertEqual(self.run_it('form'), {'managed': False})

    @unittest.skipIf(sys.platform == 'linux' and os.geteuid() == 0, 'It refuses to run as root')
    def test_runs_isolated_like_the_app_runs_it(self):
        result = subprocess.run([sys.executable, '-I', str(connect.resource('runner_settings.py')), 'change'], capture_output=True, text=True,
                                input='{"name": "Shop PC"}', env={'HOME': str(self.home), 'PATH': '/usr/bin:/bin'})
        self.assertEqual((result.returncode, result.stderr), (0, ''))
        self.assertEqual(json.loads(result.stdout)['name'], 'Shop PC')
        self.assertNotIn(FORM['key'], result.stdout)


class App(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.patch(background, 'home', return_value=Path(tmp.name))
        self.patch(runtime, 'action')
        self.patch(services, 'runner_installed', return_value=True)
        self.running = self.patch(services, 'distro_running', return_value=True)
        self.active = self.patch(services, 'runner_active', return_value=True)
        self.patch(services, 'user_services', return_value=True)
        self.restart = self.patch(services, 'restart_runner')
        self.doc = dict(phase='idle', reachable=True)
        self.patch(connect, 'read_activity', side_effect=lambda: self.doc)
        self.patch(connect, 'linux_helper', return_value=['helper'])
        self.sent, self.saved = [], dict(managed=True, name='Team PC', key=FORM['key'])
        self.patch(connect, 'run_hidden', side_effect=self.helper)

    def patch(self, target, name, **options):
        p = patch.object(target, name, **options)
        self.addCleanup(p.stop)
        return p.start()

    def helper(self, cmd, env, script=None):
        if cmd[1] == 'change':
            self.assertNotIn('rsa_', str(cmd))
            self.sent.append(json.loads(script))
        return subprocess.CompletedProcess(cmd, 0, json.dumps(self.saved).encode(), b'')

    def test_restarts_only_between_events(self):
        self.assertTrue(connect.change_runner({'name': 'Shop PC'}))
        self.restart.assert_called_once()
        self.doc = dict(phase='running', reachable=True)
        self.assertFalse(connect.change_runner({'name': 'Shop PC'}))
        self.doc = dict(phase='idle', reachable=None, sampledAt=None)  # the saved key was revoked
        self.assertTrue(connect.change_runner({'name': 'Shop PC'}))
        self.active.return_value = False
        self.assertTrue(connect.change_runner({'name': 'Shop PC'}))  # stopped stays stopped
        self.assertEqual(self.restart.call_count, 2)

    def test_looking_never_starts_wsl(self):
        self.running.return_value = False
        self.assertIsNone(connect.runner_settings())
        with self.assertRaisesRegex(runtime.SetupError, 'is stopped'):
            connect.change_runner({'name': 'Shop PC'})
        self.assertEqual(connect.runner_settings('form', wake=True), self.saved)

    def change(self, hosted=True, programs=('runner', 'account'), **values):
        return connect.change_connection({'name': 'Shop PC', **values}, hosted, programs, '2.3.0', lambda _: None)

    def test_a_new_name_keeps_each_programs_own_key(self):
        other = FORM['key'][:-1] + 'b'
        background.write_private(background.config_file(), dict(source='claude', model='m', claude='/c', name='Team PC', key=other))
        check = self.patch(background, 'check_connection')
        install = self.patch(background, 'install')
        self.patch(services, 'account_startup_enabled', return_value=False)
        self.assertTrue(self.change())
        self.assertEqual([c.args[0] for c in check.call_args_list], [dict(key=FORM['key']), dict(key=other)])
        self.assertEqual(install.call_args.args[:4], (dict(source='claude', model='m', claude='/c', name='Shop PC', key=other), None, '2.3.0', False))
        self.assertEqual(self.sent, [dict(name='Shop PC', key=FORM['key'], server='', db='', user='', password='', team='')])

    def test_a_refused_key_changes_nothing(self):
        self.patch(background, 'check_connection', side_effect=runtime.SetupError('refused'))
        install = self.patch(background, 'install')
        with self.assertRaisesRegex(runtime.SetupError, 'refused'):
            self.change(key=FORM['key'])
        with self.assertRaisesRegex(runtime.SetupError, 'starts with rsa_'):
            self.change(key='oops')
        install.assert_not_called()
        self.assertEqual(self.sent, [])

    def test_a_saved_password_only_goes_to_the_same_server(self):
        self.saved = dict(managed=True, name='Team PC', server='http://10.0.0.2:5984', db='scouting', user='admin', password=' secret ', team='9068')
        check = self.patch(background, 'check_connection')
        where = dict(db='scouting', user='admin', team='9068')
        for server, password in (('http://10.0.0.2:5984', ' secret '), ('http://10.0.0.3:5984', '')):
            self.change(False, ('runner',), server=server, **where)
            self.assertEqual(check.call_args.args[0]['password'], password)
            self.assertEqual(self.sent[-1]['password'], password)


class SharedSignIn(unittest.TestCase):
    def test_only_one_program_renews_the_chatgpt_sign_in(self):
        """A refresh ends the previous refresh token. Two at once would sign the account out."""
        import accounts
        import threading
        import time
        used = []

        def request(url, fields):
            used.append(fields['refresh_token'])
            time.sleep(0.3)
            return 200, dict(access_token='a', refresh_token=f'r{len(used)}', expires_in=3600)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'chatgpt.json'
            accounts.write_private(path, dict(client_id='c', refresh_token='r0', access_token='old', saved_at=0, expires_in=3600, scopes=[]))
            programs = [threading.Thread(target=accounts.ChatGPT(path, request).token) for _ in range(2)]
            for p in programs:
                p.start()
            for p in programs:
                p.join()
        self.assertEqual(used, ['r0'])


if __name__ == '__main__':
    unittest.main()
