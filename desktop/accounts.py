"""Use a person's own ChatGPT or Claude account for AI insights, on their own computer.

ChatGPT: OpenAI's sign-in for open-source and local apps
(https://developers.openai.com/siwc/token-sharing-open-source). The browser does the sign-in and
the tokens stay in one private file here.

Claude: Anthropic doesn't let other apps sign in with a Claude account, so this only ever starts
the person's own, unmodified Claude Code. They sign in to it themselves, in its own window.
Resonance never reads or stores that login.
"""
from __future__ import annotations

import base64
from contextlib import contextmanager
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

from runtime import HIDDEN, WINDOWS, Lock, SetupError, run_hidden, windows_dir

if not getattr(sys, 'frozen', False):
    sys.path.insert(1, str(Path(__file__).resolve().parents[1] / 'agent'))
import insights_api as api
import resonance_agent as ra

APP_NAME = 'Resonance Scouting'
ISSUER = 'https://auth.openai.com'
AUTHORIZE = ISSUER + '/api/accounts/authorize'
TOKEN = ISSUER + '/api/accounts/oauth/token'
REVOKE = ISSUER + '/api/accounts/oauth/revoke'
JWKS = ISSUER + '/.well-known/jwks.json'
OPENAI = 'https://api.openai.com/v1'
PLAN_SCOPE = 'chatgpt.tokens.use.direct'
SCOPES = f'openid profile email offline_access resource.invoke {PLAN_SCOPE}'
USAGE_URL = 'https://chatgpt.com/settings/usage'
CALLBACK = '/auth/callback'
SIGN_IN_S = 600
REQUEST_S = 600
#: Refresh tokens last 30 days, and each refresh starts that over.
KEEP_SIGNED_IN_S = 7 * 86400
CLAUDE_MODELS = {'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-opus-5-5': 'Opus 5.5 (uses more of your plan)', 'claude-haiku-5-5': 'Haiku 5.5 (fastest)'}
CLAUDE_COMMAND = 'claude auth login'


class SignInNeeded(SetupError):
    """Trying again won't help until someone signs in on this computer."""


class LimitReached(SetupError):
    """The plan's allowance is used up for now."""


def write_private(path: Path, value) -> None:
    """Replace the file in one step, readable only by this user. (Windows' AppData already is.)"""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix='.' + path.name)  # 0600
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(value, f)
            f.flush()
            os.fsync(f.fileno())
        for attempt in range(20):
            try:
                os.replace(name, path)
                break
            except PermissionError:  # Windows, while Setup or antivirus has it open
                if attempt == 19:
                    raise
                time.sleep(0.1)
    except BaseException:
        Path(name).unlink(missing_ok=True)
        raise


def read_json(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding='utf-8'))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


# --- ChatGPT ---------------------------------------------------------------

def post_form(url: str, fields: dict) -> tuple[int, dict]:
    req = urllib.request.Request(url, urllib.parse.urlencode(fields).encode(), method='POST', headers={
        'User-Agent': ra.USER_AGENT, 'Accept': 'application/json', 'Content-Type': 'application/x-www-form-urlencoded'})
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            status, raw = res.status, res.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    except (urllib.error.URLError, OSError):
        raise SetupError('Could not reach OpenAI. Check your internet connection.') from None
    try:
        value = json.loads(raw)
    except ValueError:
        value = {}
    return status, value if isinstance(value, dict) else {}


def error_code(res) -> str:
    error = res.get('error') if isinstance(res, dict) else None
    code = error.get('code') if isinstance(error, dict) else error
    return code if isinstance(code, str) else ''


def _b64(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))


_SHA256_PREFIX = bytes.fromhex('3031300d060960864801650304020105000420')


def verify_id_token(token: str, jwks: dict, client_id: str, nonce: str, now: float) -> dict:
    """RS256 signature, issuer, audience, expiry and nonce. Returns the claims."""
    try:
        head, payload, signature = token.split('.')
        header, claims, sig = json.loads(_b64(head)), json.loads(_b64(payload)), _b64(signature)
        key = next(k for k in jwks['keys'] if k.get('kid') == header['kid'] and k.get('kty') == 'RSA')
        n, e = (int.from_bytes(_b64(key[k]), 'big') for k in ('n', 'e'))
        size = (n.bit_length() + 7) // 8
        digest = _SHA256_PREFIX + hashlib.sha256(f'{head}.{payload}'.encode()).digest()
        expected = b'\0\1' + b'\xff' * (size - len(digest) - 3) + b'\0' + digest
        signed = (header['alg'] == 'RS256' and size >= 256 and len(sig) == size and
                  hmac.compare_digest(pow(int.from_bytes(sig, 'big'), e, n).to_bytes(size, 'big'), expected))
        audience = claims['aud'] if isinstance(claims['aud'], list) else [claims['aud']]
        valid = (signed and claims['iss'] == ISSUER and audience == [client_id] and claims['exp'] > now - 60
                 and hmac.compare_digest(str(claims['nonce']), nonce) and isinstance(claims['sub'], str) and claims['sub'])
    except (ValueError, KeyError, TypeError, StopIteration, OverflowError):
        valid = False
    if not valid:
        raise SetupError('Could not verify the ChatGPT sign-in. Try again.')
    return claims


class ChatGPTSignIn:
    """One browser sign-in. Open `url`, then wait() for the account record to save."""

    def __init__(self, host_id: str, previous: dict | None = None, request=post_form, fetch=ra.http, clock=time.time):
        self.request, self.fetch, self.clock = request, fetch, clock
        self.previous = previous if previous and previous.get('client_id') else {}
        self.state, self.nonce, self.verifier = (secrets.token_urlsafe(48) for _ in range(3))
        self.answer: dict | None = None
        signin = self

        class Callback(BaseHTTPRequestHandler):
            timeout = 10  # a connection that sends nothing must not block the real one

            def do_GET(self):
                url = urllib.parse.urlsplit(self.path)
                query = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
                # Any web page can call this address. Only our own attempt knows the state.
                known = (url.path == CALLBACK and signin.answer is None
                         and hmac.compare_digest(query.get('state', '').encode(), signin.state.encode()))
                if known:
                    signin.answer = query
                body = (b'<!doctype html><meta charset="utf-8"><title>Resonance Desktop</title><body style="font:18px sans-serif;margin:3em">'
                        + (b'Go back to Resonance Desktop to finish.' if known else b'This sign-in link is not valid.'))
                self.send_response(200 if known else 400)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self.send_header('Referrer-Policy', 'no-referrer')
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass  # the address holds the sign-in code

        self.server = HTTPServer(('127.0.0.1', 0), Callback)
        self.server.timeout = 0.5
        self.redirect = f'http://127.0.0.1:{self.server.server_port}{CALLBACK}'
        challenge = base64.urlsafe_b64encode(hashlib.sha256(self.verifier.encode()).digest()).rstrip(b'=').decode()
        query = {'client_id': self.previous.get('client_id') or 'dynamic_agent_client', 'ext_agent_host_id': host_id,
                 'response_type': 'code', 'redirect_uri': self.redirect, 'scope': SCOPES, 'resource': OPENAI,
                 'state': self.state, 'nonce': self.nonce, 'code_challenge_method': 'S256', 'code_challenge': challenge}
        if not self.previous:
            query['agent_name_hint'] = APP_NAME
        else:
            if self.previous.get('id_token'):
                query['id_token_hint'] = self.previous['id_token']
            if self.previous.get('email'):
                query['login_hint'] = self.previous['email']
            if self.previous.get('declined'):
                query['prompt'] = 'consent'
        self.url = AUTHORIZE + '?' + urllib.parse.urlencode(query)

    def wait(self, cancelled: threading.Event, timeout: float = SIGN_IN_S) -> dict:
        end = time.monotonic() + timeout
        try:
            while self.answer is None:
                if cancelled.is_set():
                    raise SetupError('Sign-in cancelled.')
                if time.monotonic() > end:
                    raise SetupError('The ChatGPT sign-in timed out. Try again.')
                self.server.handle_request()
        finally:
            self.server.server_close()
        account = self._finish(self.answer)
        if cancelled.is_set():
            raise SetupError('Sign-in cancelled.')
        return account

    def _finish(self, answer: dict) -> dict:
        if answer.get('iss', ISSUER) != ISSUER:
            raise SetupError('Could not verify the ChatGPT sign-in. Try again.')
        if answer.get('error') == 'access_denied':
            raise SetupError('ChatGPT access wasn’t approved. Sign in again and allow it to use your plan.')
        saved = self.previous.get('client_id')
        client_id = answer.get('client_id') or saved
        if (answer.get('error') or not answer.get('code') or not client_id or client_id == 'dynamic_agent_client'
                or (saved and client_id != saved)):
            raise SetupError('ChatGPT didn’t complete the sign-in. Try again.')
        status, res = self.request(TOKEN, {'grant_type': 'authorization_code', 'client_id': client_id, 'code': answer['code'],
                                           'code_verifier': self.verifier, 'redirect_uri': self.redirect, 'resource': OPENAI})
        if status != 200 or not all(isinstance(res.get(k), str) for k in ('access_token', 'id_token')):
            raise SetupError(f'ChatGPT didn’t complete the sign-in (HTTP {status}). Try again.')
        try:
            _, jwks = self.fetch('GET', JWKS)
        except ra.HttpError:
            raise SetupError('Could not reach OpenAI. Check your internet connection.') from None
        claims = verify_id_token(res['id_token'], jwks, client_id, self.nonce, self.clock())
        if saved and self.previous.get('subject') not in (None, claims['sub']):
            raise SetupError('That’s a different ChatGPT account. Choose “Use a different account” first.')
        account = {'issuer': ISSUER, 'subject': claims['sub'], 'email': str(claims.get('email') or ''), 'client_id': client_id,
                   **_tokens(res, self.clock())}
        # Signed in, but not allowed to use the plan. Keep it, so asking again can use the same registration.
        if PLAN_SCOPE not in account['scopes'] or not account.get('refresh_token'):
            account['declined'] = True
        return account


def _tokens(res: dict, now: float) -> dict:
    return {**{k: res[k] for k in ('access_token', 'refresh_token', 'id_token') if isinstance(res.get(k), str)},
            'scopes': str(res.get('scope') or '').split(), 'expires_in': int(res.get('expires_in') or 3600), 'saved_at': int(now)}


#: OAuth errors that mean this refresh token will never work again.
REVOKED = {'invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'}
SIGN_IN_AGAIN = 'Sign in to ChatGPT again in Resonance Desktop on this computer.'


class ChatGPT:
    """The saved account. The background program and the window both read it. Every refresh replaces the refresh
    token and ends the old one, so only one of them may do that at a time."""

    def __init__(self, path: Path, request=post_form, clock=time.time):
        self.path, self.request, self.clock = path, request, clock
        self.lock = threading.Lock()

    def token(self, max_age: float | None = None) -> str:
        with self.lock, self.alone():
            account = read_json(self.path)
            if not account.get('refresh_token') or account.get('declined'):
                raise SignInNeeded(SIGN_IN_AGAIN)
            age = self.clock() - account['saved_at']
            if 0 <= age < (max_age if max_age is not None else account['expires_in'] - 300):
                return account['access_token']
            status, res = self.request(TOKEN, {'grant_type': 'refresh_token', 'client_id': account['client_id'],
                                               'refresh_token': account['refresh_token'], 'resource': OPENAI})
            if status == 200 and isinstance(res.get('access_token'), str):
                fresh = _tokens(res, self.clock())
                fresh['scopes'] = fresh['scopes'] or account['scopes']
                write_private(self.path, {**account, **fresh})
                return fresh['access_token']
            if error_code(res) in REVOKED:
                self._clear(account)
                raise SignInNeeded(SIGN_IN_AGAIN)
            raise SetupError(f'ChatGPT could not renew the sign-in (HTTP {status}).')

    @contextmanager
    def alone(self):
        """No other program renews the saved account meanwhile."""
        lock, end = Lock(self.path.with_suffix('.lock')), time.monotonic() + 45
        while not lock.acquire():
            if time.monotonic() > end:
                lock.close()
                raise SetupError('Another Resonance program is using the ChatGPT sign-in. Try again in a minute.')
            time.sleep(0.2)
        try:
            yield
        finally:
            lock.release()

    def _clear(self, account: dict) -> None:
        write_private(self.path, {k: v for k, v in account.items() if k not in ('access_token', 'refresh_token')})


def sign_out(account: dict, request=post_form) -> bool:
    """End the session at OpenAI. False if that couldn't be confirmed."""
    if not account.get('refresh_token'):
        return True
    for attempt in range(3):
        try:
            status, _ = request(REVOKE, {'token': account['refresh_token'], 'token_type_hint': 'refresh_token', 'client_id': account['client_id']})
            if status < 500:
                return status == 200
        except SetupError:
            pass
        if attempt < 2:
            time.sleep(1 + attempt)
    return False


def chatgpt_models(token: str, fetch=ra.http) -> dict[str, str]:
    """{slug: name} this account can use, in OpenAI's order."""
    try:
        status, res = fetch('GET', OPENAI + '/models', None, {'Authorization': f'Bearer {token}'})
    except ra.HttpError:
        raise SetupError('Could not reach OpenAI. Check your internet connection.') from None
    rows = res.get('models') if status == 200 and isinstance(res, dict) else None
    models = {m['slug']: str(m.get('display_name') or m['slug']) for m in rows or []
              if isinstance(m, dict) and isinstance(m.get('slug'), str) and m.get('visibility') == 'list'}
    if not models:
        _plan_failure(status, res)
    return models


def _plan_failure(status: int, res) -> None:
    code = error_code(res)
    if code == 'subscription_sharing_usage_limit_exceeded' or (status == 429 and not code):
        raise LimitReached('Your ChatGPT plan’s usage limit was reached. Check chatgpt.com/settings/usage. Trying again in an hour.')
    if code == 'subscription_sharing_user_not_eligible':
        raise SignInNeeded('This ChatGPT account or workspace can’t share its plan with apps. Use another account or an API key.')
    if status == 401:
        raise SignInNeeded(SIGN_IN_AGAIN)
    if status == 403:
        raise SetupError('ChatGPT refused the request. Check that Resonance may use your plan at chatgpt.com/settings/usage.')
    if status in (400, 404):
        raise SetupError('ChatGPT can’t use the selected model. Pick another one in Resonance Desktop.')
    raise SetupError(f'ChatGPT is having trouble ({code or f"HTTP {status}"}).')


def ask_chatgpt(token: str, model: str, messages: list[dict], picks: bool, check, opener=urllib.request.urlopen) -> dict:
    system, user = (m['content'] for m in messages)
    # store and stream must be exactly this for plan usage, and max_output_tokens isn't accepted.
    body = {'model': model, 'instructions': system, 'input': [{'role': 'user', 'content': user}], 'store': False, 'stream': True,
            'reasoning': {'effort': 'medium'},
            'text': {'format': {'type': 'json_schema', 'name': 'insights', 'strict': True, 'schema': api.PICKS if picks else api.RANKINGS}}}
    req = urllib.request.Request(OPENAI + '/responses', json.dumps(body).encode(), method='POST', headers={
        'Authorization': f'Bearer {token}', 'Content-Type': 'application/json', 'Accept': 'text/event-stream', 'User-Agent': ra.USER_AGENT})
    started, text = time.monotonic(), ''
    try:
        with opener(req, timeout=120) as res:
            for raw in res:
                check()
                if time.monotonic() - started > REQUEST_S:
                    raise SetupError('ChatGPT took too long to answer.')
                line = raw.decode('utf-8', errors='replace').strip()
                if not line.startswith('data:') or line == 'data: [DONE]':
                    continue
                event = json.loads(line[5:])
                kind = event.get('type')
                if kind == 'response.output_text.delta':
                    text += event.get('delta') or ''
                elif kind == 'response.failed':
                    _plan_failure(0, event.get('response') or {})
                elif kind == 'error':
                    _plan_failure(0, event if isinstance(event.get('error'), dict) else {'error': event})
                elif kind == 'response.incomplete':
                    raise SetupError('ChatGPT didn’t finish its answer.')
                elif kind == 'response.completed':
                    if not text.strip():
                        raise SetupError('ChatGPT sent an empty answer.')
                    answered = (event.get('response') or {}).get('model')
                    return {'text': text, 'model': str(answered or model), 'device': 'api', 'seconds': time.monotonic() - started}
    except urllib.error.HTTPError as e:
        try:
            detail = json.loads(e.read())
        except ValueError:
            detail = {}
        _plan_failure(e.code, detail)
    except (urllib.error.URLError, OSError, ValueError):
        raise SetupError('The connection to ChatGPT was interrupted.') from None
    raise SetupError('ChatGPT didn’t finish its answer.')


# --- Claude Code -----------------------------------------------------------

def claude_env(env: dict[str, str]) -> dict[str, str]:
    """The person's saved login, never an API key or gateway that happens to be set."""
    return {k: v for k, v in env.items() if not k.upper().startswith(('ANTHROPIC_', 'CLAUDE'))}


def find_claude(saved: str = '') -> str | None:
    # Only a real program on Windows: npm's claude.cmd would put our arguments through cmd.exe.
    name = 'claude.exe' if WINDOWS else 'claude'
    for path in (saved, str(Path.home() / '.local/bin' / name), shutil.which(name)):
        if path and Path(path).is_file() and (WINDOWS or os.access(path, os.X_OK)):
            return path
    return None


def install_claude(env: dict[str, str], session=None) -> str:
    """Anthropic's own installer, which checks what it downloads. No administrator rights needed."""
    if WINDOWS:
        cmd = [str(windows_dir() / 'WindowsPowerShell/v1.0/powershell.exe'), '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
               '-Command', "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; irm https://claude.ai/install.ps1 | iex"]
    else:
        cmd = ['/bin/bash', '-c', 'set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash']
    result = run_hidden(cmd, claude_env(env), timeout=1800, session=session)
    path = find_claude()
    if result.returncode or not path:
        raise SetupError('Could not install Claude Code. Check your internet connection, or install it from claude.com/claude-code and come back.')
    return path


def claude_account(path: str, env: dict[str, str]) -> dict | None:
    """Who Claude Code says is signed in, or None."""
    try:
        result = run_hidden([path, 'auth', 'status'], claude_env(env), timeout=30)
        status = json.loads(result.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    if not isinstance(status, dict) or not status.get('loggedIn'):
        return None
    plan = status.get('subscriptionType') if status.get('authMethod') in ('claude.ai', 'oauth_token') else None
    return {'email': str(status.get('email') or ''), 'plan': str(plan or '')}


#: Terminal programs and what goes before the command. The first one found is used.
TERMINALS = (('x-terminal-emulator', ['-e']), ('ptyxis', ['--']), ('kgx', ['--']), ('gnome-terminal', ['--']), ('konsole', ['-e']),
             ('xfce4-terminal', ['-x']), ('kitty', []), ('alacritty', ['-e']), ('ghostty', ['-e']), ('foot', []),
             ('wezterm', ['start', '--']), ('xterm', ['-e']))


def open_claude_sign_in(path: str, env: dict[str, str]) -> bool:
    """Claude Code's own sign-in, in its own window. False if there's no terminal to open it in."""
    cmd, env = [path, 'auth', 'login'], claude_env(env)
    if WINDOWS:
        subprocess.Popen(cmd, env=env, cwd=Path.home(), creationflags=subprocess.CREATE_NEW_CONSOLE)
        return True
    for terminal, args in TERMINALS:
        found = shutil.which(terminal, path=env.get('PATH'))
        if found:
            subprocess.Popen([found, *args, *cmd], env=env, cwd=Path.home(), start_new_session=True,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
    return False


def ask_claude(path: str, model: str, messages: list[dict], picks: bool, check, env: dict[str, str], timeout: float = REQUEST_S) -> dict:
    """One answer from Claude Code. No tools, settings, plugins, project files or saved session: scouts typed some of this text."""
    system, user = (m['content'] for m in messages)
    cmd = [path, '-p', '--safe-mode', '--setting-sources', '', '--strict-mcp-config', '--tools', '', '--no-session-persistence',
           '--output-format', 'json', '--json-schema', json.dumps(api.PICKS if picks else api.RANKINGS), '--system-prompt', system,
           '--model', model, '--effort', 'medium']
    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix='resonance-claude-') as empty:
        try:
            proc = subprocess.Popen(cmd, cwd=empty, env=claude_env(env), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, creationflags=HIDDEN)
        except OSError:
            raise SignInNeeded('Claude Code isn’t installed on this computer. Open Resonance Desktop.') from None
        with proc:
            payload = user.encode()
            try:
                while True:
                    try:
                        output, _ = proc.communicate(payload, timeout=1)
                        break
                    except subprocess.TimeoutExpired:
                        payload = None  # communicate() carries on with the original input
                        check()
                        if time.monotonic() - started > timeout:
                            raise SetupError('Claude took too long to answer.') from None
            finally:
                if proc.poll() is None:
                    proc.kill()
    try:
        res = json.loads(output)
    except ValueError:
        res = None
    if not isinstance(res, dict):
        raise SetupError(f'Claude Code stopped without an answer (exit code {proc.returncode}). Update it, then try again.')
    if res.get('is_error') or not isinstance(res.get('structured_output'), dict):
        said, status = str(res.get('result') or ''), res.get('api_error_status')
        if 'limit' in said.lower() or status == 429:
            raise LimitReached('Your Claude plan’s usage limit was reached. Trying again in an hour.')
        if status == 401 or '/login' in said or 'authenticat' in said.lower() or 'logged in' in said.lower():
            raise SignInNeeded('Sign in to Claude Code again in Resonance Desktop on this computer.')
        raise SetupError(f'Claude couldn’t answer{f" (HTTP {status})" if status else ""}.')
    used = res.get('modelUsage')
    answered = next(iter(used)) if isinstance(used, dict) and len(used) == 1 else model
    return {'text': json.dumps(res['structured_output']), 'model': answered, 'device': 'api', 'seconds': time.monotonic() - started}


def new_host_id() -> str:
    return f'urn:uuid:{uuid.uuid4()}'
