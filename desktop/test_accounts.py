"""Account sign-in and the background program, without real accounts or internet."""
import base64
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch
import urllib.error
import urllib.parse
import urllib.request

import accounts
import background
from account_ui import check_key
from runtime import WINDOWS, SetupError
import resonance_agent as ra

MESSAGES = [{'role': 'system', 'content': 'rules'}, {'role': 'user', 'content': 'table “é”'}]
RANKED = {'rankings': [{'team': '254', 'reason': 'Fast.'}], 'summary': 'Close.'}


def b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b'=').decode()


# A throwaway RSA key made of two known Mersenne primes: big enough to exercise the real check, useless as a secret.
P, Q, E = 2 ** 2203 - 1, 2 ** 1279 - 1, 65537
N, D = P * Q, pow(E, -1, (P - 1) * (Q - 1))
JWKS = {'keys': [{'kid': 'k', 'kty': 'RSA', 'n': b64(N.to_bytes((N.bit_length() + 7) // 8, 'big')), 'e': b64(E.to_bytes(3, 'big'))}]}


def id_token(alg='RS256', **claims):
    body = {'iss': accounts.ISSUER, 'aud': 'oaiapp_1', 'exp': time.time() + 600, 'sub': 'user-1', 'email': 'a@example.com', **claims}
    signed = b64(json.dumps({'alg': alg, 'kid': 'k'}).encode()) + '.' + b64(json.dumps(body).encode())
    size = (N.bit_length() + 7) // 8
    digest = bytes.fromhex('3031300d060960864801650304020105000420') + hashlib.sha256(signed.encode()).digest()
    padded = b'\0\1' + b'\xff' * (size - len(digest) - 3) + b'\0' + digest
    return signed + '.' + b64(pow(int.from_bytes(padded, 'big'), D, N).to_bytes(size, 'big'))


def tokens(**more):
    return {'access_token': 'at-1', 'refresh_token': 'rt-1', 'expires_in': 3600, 'scope': accounts.SCOPES, **more}


class SignIn(unittest.TestCase):
    def attempt(self, answer=None, previous=None, reply=None, claims=None):
        """A browser that comes back with `answer`. Returns (account, authorize query, token request)."""
        request = Mock()
        signin = accounts.ChatGPTSignIn('urn:uuid:host', previous, request, lambda *_: (200, JWKS))
        query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(signin.url).query))
        request.return_value = reply or (200, tokens(id_token=id_token(nonce=query['nonce'], **(claims or {}))))
        answer = {'code': 'c', 'state': query['state'], 'client_id': 'oaiapp_1', **(answer or {})}

        def browser():
            for bad in (f'{signin.redirect}?code=evil&state=guess', signin.redirect.replace('/auth/callback', '/other') + '?state=' + query['state']):
                with self.assertRaises(urllib.error.HTTPError) as e:
                    urllib.request.urlopen(bad, timeout=5)
                e.exception.close()
            with urllib.request.urlopen(signin.redirect + '?' + urllib.parse.urlencode({k: v for k, v in answer.items() if v}), timeout=5) as res:
                self.assertNotIn(b'code', res.read())
        thread = threading.Thread(target=browser)
        thread.start()
        try:
            account = signin.wait(threading.Event(), 20)
        finally:
            thread.join()
        return account, query, request.call_args.args

    def test_first_sign_in(self):
        account, query, (url, form) = self.attempt()
        self.assertEqual((query['client_id'], query['agent_name_hint'], query['ext_agent_host_id']), ('dynamic_agent_client', 'Resonance Scouting', 'urn:uuid:host'))
        self.assertRegex(query['redirect_uri'], r'^http://127\.0\.0\.1:\d+/auth/callback$')
        self.assertEqual(query['code_challenge'], b64(hashlib.sha256(form['code_verifier'].encode()).digest()))
        self.assertEqual((url, form['client_id'], form['redirect_uri']), (accounts.TOKEN, 'oaiapp_1', query['redirect_uri']))
        self.assertEqual((account['client_id'], account['subject'], account['email'], account['refresh_token']), ('oaiapp_1', 'user-1', 'a@example.com', 'rt-1'))
        self.assertNotIn('declined', account)

    def test_signing_in_again_keeps_the_registration(self):
        previous = {'client_id': 'oaiapp_1', 'subject': 'user-1', 'email': 'a@example.com', 'id_token': 'old'}
        account, query, _ = self.attempt({'client_id': None}, previous)
        self.assertEqual((query['client_id'], query['id_token_hint'], query['login_hint']), ('oaiapp_1', 'old', 'a@example.com'))
        self.assertNotIn('agent_name_hint', query)
        self.assertEqual(account['client_id'], 'oaiapp_1')
        for answer, claims in [({'client_id': 'oaiapp_2'}, {}), ({}, {'sub': 'someone-else'})]:
            with self.assertRaises(SetupError):
                self.attempt(answer, previous, claims=claims)

    def test_rejects_bad_answers(self):
        for answer in ({'error': 'access_denied', 'code': None}, {'client_id': None}, {'client_id': 'dynamic_agent_client'}, {'iss': 'https://evil.example'}):
            with self.subTest(answer=answer), self.assertRaises(SetupError):
                self.attempt(answer)
        for claims in ({'aud': 'other'}, {'iss': 'https://evil.example'}, {'exp': 1}, {'nonce': 'other'}, {'alg': 'none'}):
            with self.subTest(claims=claims), self.assertRaises((SetupError, TypeError)):
                self.attempt(reply=(200, tokens(id_token=id_token(**{'nonce': 'x', **claims}))))
        good = id_token(nonce='n')
        accounts.verify_id_token(good, JWKS, 'oaiapp_1', 'n', time.time())
        head, body, sig = good.split('.')
        forged = b64(json.dumps({**json.loads(accounts._b64(body)), 'sub': 'me'}).encode())
        with self.assertRaises(SetupError):
            accounts.verify_id_token(f'{head}.{forged}.{sig}', JWKS, 'oaiapp_1', 'n', time.time())

    def test_without_plan_permission_or_cancelled(self):
        with patch.object(accounts, 'PLAN_SCOPE', 'something.else'):
            self.assertTrue(self.attempt()[0]['declined'])
        signin = accounts.ChatGPTSignIn('urn:uuid:host', {'client_id': 'oaiapp_1', 'declined': True})
        self.assertIn('prompt=consent', signin.url)
        stop = threading.Event()
        stop.set()
        with self.assertRaisesRegex(SetupError, 'cancelled'):
            signin.wait(stop)


class Tokens(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'chatgpt.json'
        accounts.write_private(self.path, {'client_id': 'oaiapp_1', 'subject': 'u', 'id_token': 'id', **tokens(), 'scopes': [accounts.PLAN_SCOPE], 'saved_at': 1000})

    def test_refresh_rotates_and_saves(self):
        request = Mock(return_value=(200, {'access_token': 'at-2', 'refresh_token': 'rt-2', 'expires_in': 3600}))
        clock = Mock(return_value=1100)
        chatgpt = accounts.ChatGPT(self.path, request, clock)
        self.assertEqual(chatgpt.token(), 'at-1')
        request.assert_not_called()
        clock.return_value = 1000 + 3400
        self.assertEqual(chatgpt.token(), 'at-2')
        self.assertEqual(request.call_args.args[1]['refresh_token'], 'rt-1')
        saved = accounts.read_json(self.path)
        self.assertEqual((saved['refresh_token'], saved['client_id'], saved['scopes'], saved['id_token']), ('rt-2', 'oaiapp_1', [accounts.PLAN_SCOPE], 'id'))
        self.assertEqual(chatgpt.token(max_age=60), 'at-2')
        request.assert_called_once()
        if not WINDOWS:
            self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)

    def test_only_a_revoked_sign_in_is_forgotten(self):
        chatgpt = accounts.ChatGPT(self.path, Mock(return_value=(503, {})), lambda: 9000)
        with self.assertRaises(SetupError):
            chatgpt.token()
        self.assertIn('refresh_token', accounts.read_json(self.path))
        chatgpt.request = Mock(return_value=(400, {'error': 'invalid_grant'}))
        for _ in range(2):
            with self.assertRaises(accounts.SignInNeeded):
                chatgpt.token()
        chatgpt.request.assert_called_once()
        self.assertEqual(accounts.read_json(self.path)['client_id'], 'oaiapp_1')

    def test_sign_out(self):
        request = Mock(return_value=(200, {}))
        self.assertTrue(accounts.sign_out({'client_id': 'oaiapp_1', 'refresh_token': 'rt'}, request))
        self.assertEqual(request.call_args.args, (accounts.REVOKE, {'token': 'rt', 'token_type_hint': 'refresh_token', 'client_id': 'oaiapp_1'}))
        with patch('accounts.time.sleep'):
            self.assertFalse(accounts.sign_out({'client_id': 'x', 'refresh_token': 'rt'}, Mock(return_value=(500, {}))))


class AskChatGPT(unittest.TestCase):
    def ask(self, *events, check=lambda: None):
        opener = Mock()
        opener.return_value.__enter__ = lambda _: iter([line for e in events for line in (f'event: {e["type"]}\n'.encode(), f'data: {json.dumps(e)}\n'.encode(), b'\n')])
        opener.return_value.__exit__ = lambda *_: False
        self.opener = opener
        return accounts.ask_chatgpt('at', 'gpt-6.2-sol', MESSAGES, False, check, opener)

    def test_stream(self):
        text = json.dumps(RANKED)
        result = self.ask({'type': 'response.output_text.delta', 'delta': text[:9]}, {'type': 'response.output_text.delta', 'delta': text[9:]},
                          {'type': 'response.completed', 'response': {'model': 'gpt-6.2-sol-1'}})
        self.assertEqual((json.loads(result['text']), result['model']), (RANKED, 'gpt-6.2-sol-1'))
        sent = json.loads(self.opener.call_args.args[0].data)
        self.assertEqual((sent['store'], sent['stream'], sent['instructions'], sent['input']), (False, True, 'rules', [{'role': 'user', 'content': 'table “é”'}]))
        self.assertFalse({'max_output_tokens', 'temperature', 'metadata', 'user', 'tools'} & set(sent))

    def test_failures(self):
        failed = lambda code: {'type': 'response.failed', 'response': {'error': {'code': code}}}
        for events, error in [([failed('subscription_sharing_usage_limit_exceeded')], accounts.LimitReached),
                              ([failed('subscription_sharing_user_not_eligible')], accounts.SignInNeeded),
                              ([failed('server_error')], SetupError), ([{'type': 'response.incomplete'}], SetupError),
                              ([{'type': 'response.output_text.delta', 'delta': '{}'}], SetupError)]:
            with self.subTest(events=events), self.assertRaises(error):
                self.ask(*events)
        with self.assertRaises(background.Busy):
            self.ask({'type': 'response.created'}, check=Mock(side_effect=background.Busy))
        import io
        for status, body, error in [(401, b'{"detail":"no"}', accounts.SignInNeeded), (429, b'', accounts.LimitReached), (503, b'x', SetupError)]:
            opener = Mock(side_effect=urllib.error.HTTPError('u', status, '', {}, io.BytesIO(body)))
            with self.subTest(status=status), self.assertRaises(error):
                accounts.ask_chatgpt('at', 'm', MESSAGES, False, lambda: None, opener)

    def test_models(self):
        rows = [{'slug': 'b', 'display_name': 'B', 'visibility': 'list'}, {'slug': 'x', 'visibility': 'hide'}, {'slug': 'a', 'display_name': 'A', 'visibility': 'list'}]
        self.assertEqual(list(accounts.chatgpt_models('at', lambda *_: (200, {'models': rows})).items()), [('b', 'B'), ('a', 'A')])
        with self.assertRaises(accounts.SignInNeeded):
            accounts.chatgpt_models('at', lambda *_: (401, None))


@unittest.skipIf(WINDOWS, 'uses a stand-in shell script')
class Claude(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def fake(self, reply, then='', code=0):
        """A stand-in that records how it was run."""
        path = self.dir / 'claude'
        path.write_text(f'#!{sys.executable}\nimport json,os,sys,time\n'
                        f'd={str(self.dir)!r}\n{then}\n'
                        'json.dump({"argv":sys.argv[1:],"stdin":sys.stdin.read(),"cwd":os.listdir("."),"env":sorted(os.environ)},open(d+"/call","w"))\n'
                        f'print({json.dumps(reply)!r}); sys.exit({code})\n')
        path.chmod(0o700)
        return str(path)

    def test_locked_down_and_uses_the_saved_login(self):
        path = self.fake({'is_error': False, 'structured_output': RANKED, 'modelUsage': {'claude-sonnet-5-5': {}}})
        env = {**os.environ, 'ANTHROPIC_API_KEY': 'sk-x', 'CLAUDE_CODE_OAUTH_TOKEN': 'x', 'CLAUDECODE': '1'}
        result = accounts.ask_claude(path, 'claude-sonnet-5-5', MESSAGES, False, lambda: None, env)
        self.assertEqual((json.loads(result['text']), result['model']), (RANKED, 'claude-sonnet-5-5'))
        call = json.loads((self.dir / 'call').read_text())
        argv = call['argv']
        for option, value in [('--tools', ''), ('--setting-sources', ''), ('--system-prompt', 'rules'), ('--model', 'claude-sonnet-5-5')]:
            self.assertEqual(argv[argv.index(option) + 1], value)
        self.assertTrue({'-p', '--safe-mode', '--strict-mcp-config', '--no-session-persistence'} <= set(argv))
        self.assertNotIn('table', ' '.join(argv))  # scouting data goes over stdin
        self.assertEqual((call['stdin'], call['cwd']), ('table “é”', []))
        self.assertFalse([k for k in call['env'] if k.startswith(('ANTHROPIC', 'CLAUDE'))])

    def test_failures(self):
        for reply, error in [({'is_error': True, 'result': "You've hit your session limit · resets 3pm"}, accounts.LimitReached),
                             ({'is_error': True, 'result': 'Not logged in · Please run /login'}, accounts.SignInNeeded),
                             ({'is_error': True, 'api_error_status': 401, 'result': ''}, accounts.SignInNeeded),
                             ({'is_error': True, 'api_error_status': 529, 'result': 'overloaded'}, SetupError), ({'is_error': False}, SetupError), ([], SetupError)]:
            with self.subTest(reply=reply), self.assertRaises(error):
                accounts.ask_claude(self.fake(reply, code=1), 'm', MESSAGES, False, lambda: None, dict(os.environ))
        with self.assertRaises(accounts.SignInNeeded):
            accounts.ask_claude(str(self.dir / 'missing'), 'm', MESSAGES, False, lambda: None, {})

    def test_stops_when_asked(self):
        path = self.fake({}, then='time.sleep(60)')
        began = time.monotonic()
        with self.assertRaises(background.Busy):
            accounts.ask_claude(path, 'm', MESSAGES, True, Mock(side_effect=background.Busy), dict(os.environ))
        self.assertLess(time.monotonic() - began, 20)

    def test_account_and_terminal(self):
        path = self.fake({'loggedIn': True, 'authMethod': 'claude.ai', 'email': 'a@example.com', 'subscriptionType': 'pro'})
        self.assertEqual(accounts.claude_account(path, dict(os.environ)), {'email': 'a@example.com', 'plan': 'pro'})
        self.assertIsNone(accounts.claude_account(self.fake({'loggedIn': False}, code=1), dict(os.environ)))
        (self.dir / 'xterm').write_text('')
        (self.dir / 'xterm').chmod(0o700)
        with patch('accounts.subprocess.Popen') as popen:
            self.assertTrue(accounts.open_claude_sign_in('/x/claude', {'PATH': str(self.dir)}))
            self.assertEqual(popen.call_args.args[0], [str(self.dir / 'xterm'), '-e', '/x/claude', 'auth', 'login'])
            self.assertFalse(accounts.open_claude_sign_in('/x/claude', {'PATH': '/nonexistent'}))


class Background(unittest.TestCase):
    CONFIG = {'source': 'claude', 'model': 'claude-sonnet-5-5', 'name': 'Team PC', 'key': 'rsa_x', 'claude': ''}

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name) / 'insights'
        patcher = patch.object(background, 'home', return_value=self.home)
        patcher.start()
        self.addCleanup(patcher.stop)

    def insights(self, source='claude', settings=None):
        config = {**self.CONFIG, 'source': source, 'apiKey': 'k'}
        agent = background.make_agent(config, Mock(), lambda _: None)
        agent.insights.db = Mock(team='9068')
        agent.insights.db.get.return_value = settings
        return agent

    def test_reports_separately_from_a_gpu_runner_and_follows_its_own_setting(self):
        agent = self.insights()
        self.assertEqual((agent.doc_id, agent.role, agent.machine.gpus()), ('gpu-team-pc-account', 'insights', ([], None)))
        snapshot = agent.extras['insights']()
        self.assertEqual((snapshot['via'], snapshot['provider']), ('claude', 'anthropic'))
        for setup, on in [('account', True), ('api', False), ('hybrid', False), (None, False)]:
            self.assertEqual(agent.insights._enabled({'aiInsights': True, 'aiInsightsSetup': setup}), on)
        self.assertTrue(agent.insights.summaries_only)
        self.assertFalse(agent.insights.covers_account)  # it can't stand in for itself
        self.assertEqual(self.insights('openai').insights.snapshot()['via'], 'key')

    def test_when_off_it_names_the_option_that_keeps_video_on_this_gpu(self):
        insights = self.insights().insights
        with patch.object(insights, 'db') as db:
            db.get.return_value = {'aiInsights': False, 'gpuSource': 'own'}
            insights._generate({'reachable': True, 'idle': True})
        self.assertEqual(insights.status['state'], 'off')
        self.assertIn(f'on your own GPU, choose “{background.SPLIT}”', insights.status['message'])
        website = Path(__file__).resolve().parents[1] / 'web/src/components/InsightsSetup.tsx'
        self.assertIn(f'label: "{background.SPLIT}"', website.read_text(encoding='utf-8'))

    def test_pauses_for_an_hour_when_retrying_cannot_help(self):
        for error, wait in [(accounts.LimitReached('limit'), 3600), (accounts.SignInNeeded('sign in'), 3600), (SetupError('offline'), 600)]:
            insights = self.insights().insights
            insights.clock = lambda: 5000
            with patch.object(background, 'ask_claude', side_effect=error), \
                    patch.object(insights, '_generate', side_effect=lambda _: insights._infer(MESSAGES, 1)):
                insights._run({})
            self.assertEqual((insights.status['state'], insights.next_at, insights.status['message']), ('error', 5000 + wait, str(error)))

    def test_one_copy_and_clean_stop(self):
        """The real program in its own process, against a team server that isn't there."""
        accounts.write_private(self.home / 'config.json', {'source': 'claude', 'model': 'm', 'name': 'PC', 'server': 'http://127.0.0.1:9', 'db': 'scouting', 'team': '1'})
        code = f'import sys; sys.path[:0] = {[str(Path(__file__).parent)]!r}\nfrom pathlib import Path\nimport background\nbackground.home = lambda: Path({str(self.home)!r})\nsys.exit(background.run())'
        self.assertFalse(background.running())
        proc = subprocess.Popen([sys.executable, '-c', code], stdin=subprocess.DEVNULL)
        try:
            end = time.monotonic() + 30
            while not accounts.read_json(self.home / 'status.json').get('log', '').startswith("couldn't") and time.monotonic() < end:
                time.sleep(0.1)
            self.assertEqual(background.local_status(time.time())[0], 'Connecting')
            self.assertEqual(subprocess.run([sys.executable, '-c', code], timeout=30).returncode, 0)  # a second copy leaves
            self.assertIsNone(proc.poll())
            background.stop()
            self.assertEqual(proc.wait(10), 0)
            self.assertEqual(background.local_status(time.time())[0], 'Stopped')
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()

    def test_upgrade_replaces_an_older_program_and_keeps_it_stopped_if_it_was(self):
        accounts.write_private(self.home / 'config.json', self.CONFIG)
        for old, was_running, changed in [('1.5.0', True, True), ('1.5.0', False, True), ('1.6.0', True, False), ('2.0.0', True, False)]:
            (self.home / 'VERSION').write_text(old)
            alive = [was_running]
            with patch.object(background.sys, 'frozen', True, create=True), patch.object(background, 'running', side_effect=lambda: alive[0]), \
                    patch.object(background, 'stop', side_effect=lambda: alive.__setitem__(0, False)) as stop, patch.object(background, 'start') as start, patch.object(background, 'install_program') as install:
                self.assertEqual(background.upgrade('1.6.0'), changed)
            self.assertEqual((stop.called, install.called, start.called), (changed, changed, changed and was_running))

    def test_installer_pauses_the_program_and_resumes_it_even_at_the_same_version(self):
        accounts.write_private(self.home / 'config.json', self.CONFIG)
        (self.home / 'VERSION').write_text('2.0.0')
        with patch.object(background, 'running', return_value=False), patch.object(background, 'stop') as stop:
            background.pause()  # stopped by its owner: leave it that way
            stop.assert_not_called()
        self.assertFalse((self.home / 'resume').exists())
        with patch.object(background, 'running', return_value=True), patch.object(background, 'stop') as stop:
            background.pause()
            stop.assert_called_once()
        with patch.object(background.sys, 'frozen', True, create=True), patch.object(background, 'running', return_value=False), \
                patch.object(background, 'start') as start:
            self.assertFalse(background.upgrade('2.0.0'))
            start.assert_called_once()
            background.upgrade('2.0.0')
            start.assert_called_once()

    def test_install_tries_the_connection_before_changing_anything(self):
        with patch.object(ra.Database, 'get', side_effect=ra.HttpError(401, 'no')), patch.object(background, 'stop') as stop:
            with self.assertRaisesRegex(SetupError, 'refused the connection key'):
                background.install(self.CONFIG, None, '1.5.0', True, lambda _: None)
            stop.assert_not_called()
        self.assertFalse(background.installed())

    @unittest.skipIf(WINDOWS, 'systemd')
    def test_linux_install_and_disconnect(self):
        account = {'client_id': 'oaiapp_1', 'subject': 'u', 'refresh_token': 'rt'}
        def start():
            accounts.write_private(self.home / 'status.json', {'lastWrite': 1})
        with patch.object(ra.Database, 'get', return_value=None), patch.object(background, '_systemctl') as ctl, \
                patch.object(background, 'start', side_effect=start), patch.dict(os.environ, XDG_CONFIG_HOME=str(self.home.parent)):
            background.install({**self.CONFIG, 'source': 'chatgpt'}, account, '1.5.0', True, lambda _: None)
            unit = self.home.parent / 'systemd/user/resonance-insights.service'
            self.assertIn('"--background"', unit.read_text())
            ctl.assert_any_call('enable', background.UNIT)
            self.assertEqual(stat.S_IMODE((self.home / 'config.json').stat().st_mode), 0o600)
            with patch.object(background, 'sign_out', return_value=True) as out:
                self.assertEqual(background.disconnect(), '')
                out.assert_called_once_with(account)
            self.assertFalse(unit.exists() or background.installed() or background.chatgpt_file().exists())
        self.assertIn('ExecStart="/a b/100%%$$x\\"y" "--background"', background.unit_text(['/a b/100%$x"y', '--background']))


class ApiKeys(unittest.TestCase):
    def test_refuses_mix_ups(self):
        key = 'a' * 30
        self.assertEqual(check_key('anthropic', f' sk-ant-api03-{key} '), f'sk-ant-api03-{key}')
        check_key('openai', 'sk-proj-' + key)
        for provider, bad in [('anthropic', 'sk-ant-oat01-' + key), ('anthropic', 'sk-ant-admin01-' + key), ('openai', 'sk-ant-api03-' + key),
                              ('anthropic', 'sk-proj-' + key), ('openai', 'sk-admin-' + key), ('openai', 'short'), ('openai', 'sk-proj-' + key + '\nx')]:
            with self.subTest(bad=bad), self.assertRaises(SetupError):
                check_key(provider, bad)


if __name__ == '__main__':
    unittest.main()
