"""Linux/WSL helper: read or change the GPU runner's saved connection and video keys. Run with python3 -I, as the Desktop user.

`status` prints what is set up, without secrets. `form` prints the saved values by the names connect-gpu.sh --desktop
reads them in (FIELDS in connect.py), so an installation can run again without asking for them. `change` reads
{"field": "value"} from stdin and saves only those. Nothing here restarts anything.
"""
import fcntl
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile

# Must match connect-gpu.sh, which writes these files.
START = 'exec python3 '
ENV = {'key': 'RESONANCE_AGENT_KEY', 'password': 'RESONANCE_COUCH_PASSWORD', 'team': 'RESONANCE_TEAM'}
ARGS = {'server': '--couch', 'db': '--db', 'user': '--user'}
KEYS = {'tba': 'TBA_API_KEY', 'hf': 'HF_TOKEN', 'jev': 'JEV_TYPESAFE_API_TOKEN'}
# What points Parallax at the bumper reader on this GPU. With a Jev token there are none of these.
READER = ('TEAM_READER=jev', 'JEV_URL=http://127.0.0.1:8105/v1/systemone', 'JUDGE_PHASE_EXCLUSIVE=1', 'FRC_JUDGE_4BIT=1',
          'RESONANCE_BUMPER_READER=on', 'RESONANCE_BUMPER_READER=off', 'FRC_JUDGE_VENV=/nonexistent/bumper-reader-off')


class Unmanaged(Exception):
    """Not the files Setup writes, so not ours to edit."""


def replace(path, text):
    """In one step, with the permissions it had: one of these files holds keys and another has to stay executable."""
    fd, staged = tempfile.mkstemp(dir=path.parent, prefix='.' + path.name + '-')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(text)
        os.chmod(staged, path.stat().st_mode & 0o777)
        os.replace(staged, path)
    except BaseException:
        os.unlink(staged)
        raise


def unquote(value):
    value = value.strip()
    if len(value) > 1 and value[0] == value[-1] and value[0] in '"\'':
        value = value[1:-1].replace('\\"', '"').replace('\\\\', '\\')
    return value


def lookup(lines, name):
    return next((unquote(line.partition('=')[2]) for line in reversed(lines) if line.startswith(name + '=')), '')


class Runner:
    def __init__(self, home):
        self.target = home / '.local/share/resonance-runner'
        self.env, self.launcher = home / '.config/resonance-runner/env', self.target / 'run-runner.sh'
        if any(f.is_symlink() or not f.is_file() for f in (self.env, self.launcher)):
            raise Unmanaged
        self.variables = self.env.read_text(encoding='utf-8').splitlines()
        *self.head, last = self.launcher.read_text(encoding='utf-8').rstrip('\n').split('\n')
        if not last.startswith(START):
            raise Unmanaged
        # bash wrote the line with printf %q, which can use $'...': only bash reads all of it back.
        words = subprocess.run(['bash', '-c', "printf '%s\\0' " + last[len(START):]], capture_output=True, timeout=15, check=True)
        self.args = words.stdout.decode('utf-8').split('\0')[:-1]
        if (self.args[:2] != [str(self.target / 'parallax_runner.py'), '--parallax-dir'] or '--local-gpu' not in self.args
                or '--name' not in self.args or lookup(self.variables, 'RESONANCE_AUTH_URL')):
            raise Unmanaged
        self.video = '--insights-only' not in self.args
        self.dotenv = Path(self.args[2]) / '.env'
        try:
            self.keys = self.dotenv.read_text(encoding='utf-8').splitlines() if self.video else []
        except FileNotFoundError:
            self.keys = []

    def option(self, flag):
        return self.args[self.args.index(flag) + 1] if flag in self.args else ''

    def form(self):
        return {'name': self.option('--name'), **{k: self.option(flag) for k, flag in ARGS.items()},
                **{k: lookup(self.variables, name) for k, name in ENV.items()}, **{k: lookup(self.keys, name) for k, name in KEYS.items()}}

    def status(self):
        form = self.form()
        return {'managed': True, 'video': self.video, 'hosted': bool(form['key']), **{k: form[k] for k in ('name', 'server', 'db', 'user', 'team')},
                'saved': [k for k in KEYS if form[k]]}

    def set_option(self, flag, value):
        if flag in self.args:
            at = self.args.index(flag)
            self.args[at:at + 2] = [flag, value] if value else []
        elif value:
            self.args += [flag, value]

    def change(self, changes):
        if not isinstance(changes, dict) or not changes or not all(
                k in {'name', *ENV, *ARGS, *KEYS} and isinstance(v, str) and len(v) <= 500 and not any(ord(c) < 32 or ord(c) == 127 for c in v) for k, v in changes.items()):
            raise ValueError('Invalid settings')
        keys = {k: v for k, v in changes.items() if k in KEYS}
        if any(not v for v in keys.values()) or (keys and not self.video) or not changes.get('name', 'kept'):
            raise ValueError('Invalid settings')  # without Jev, a reader has to be installed first
        for field, value in changes.items():
            if field in ENV:
                name = ENV[field]
                self.variables = [line for line in self.variables if not line.startswith(name + '=')]
                if value:
                    if field == 'password':
                        value = '"' + value.replace('\\', '\\\\').replace('"', '\\"') + '"'
                    self.variables.insert(0, f'{name}={value}')
            elif field in ARGS or field == 'name':
                self.set_option(ARGS.get(field, '--name'), value)
            else:
                self.keys = [line for line in self.keys if not line.startswith(KEYS[field] + '=')] + [f'{KEYS[field]}={value}']
        if 'jev' in keys:
            self.variables = [line for line in self.variables if line not in READER]
        if bool(self.option('--couch')) == bool(lookup(self.variables, ENV['key'])):
            raise ValueError('Invalid settings')  # exactly one place to report to
        if keys:
            replace(self.dotenv, '\n'.join(self.keys) + '\n')
        replace(self.env, '\n'.join(self.variables) + '\n')
        replace(self.launcher, '\n'.join([*self.head, START + ' '.join(map(shlex.quote, self.args))]) + '\n')


def run(home, command, stdin=None):
    try:
        runner = Runner(home)
        if command == 'form':
            return {'managed': True, 'video': runner.video, **runner.form()}
        if command == 'change':
            with (runner.target / '.update.lock').open('a') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)  # an update replaces files in the same folder
                runner.change(json.load(stdin))
                return Runner(home).status()
        return runner.status()
    except Unmanaged:
        return {'managed': False}


if __name__ == '__main__':
    if os.geteuid() == 0:
        raise SystemExit('Run as the desktop user.')
    if sys.argv[1:] not in (['status'], ['form'], ['change']):
        raise SystemExit('Use status, form or change.')
    print(json.dumps(run(Path.home(), sys.argv[1], sys.stdin)))
