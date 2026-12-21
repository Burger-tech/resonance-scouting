import io
import subprocess
import sys
import os
from pathlib import Path
from subprocess import CompletedProcess
import tempfile
import unittest
from unittest.mock import patch

import connect


FORM = dict(name='Team PC', key='rsa_' + 'a' * 16 + '_' + 'b' * 32, tba='blue-alliance-123', hf='hf_example',
            jev='', server='http://stands:5984', db='scouting', user='scout', password='a"$\\ b', team='9068')


class Setup(unittest.TestCase):
    def test_backend_protocol_and_no_cross_mode_credentials(self):
        script = (connect.ROOT / 'connect-gpu.sh').read_text(encoding='utf-8')
        fields = script.split('for field in ', 1)[1].split(';', 1)[0].split()
        self.assertEqual(len(fields), len(connect.FIELDS))
        for hosted in (True, False):
            values = connect.form_bytes(FORM, hosted).decode().split('\0')
            self.assertEqual(values[-1], '')
            fields_in = dict(zip(fields, values))
            self.assertEqual(fields_in['KEY'], FORM['key'] if hosted else '')
            self.assertEqual(fields_in['COUCH_PASS'], '' if hosted else FORM['password'])
            self.assertEqual(fields_in['COUCH'], '' if hosted else FORM['server'])
            self.assertEqual(fields_in['TEAM'], '' if hosted else FORM['team'])
            self.assertEqual(fields_in['HF'], FORM['hf'])
            self.assertEqual(fields_in['TBA'], FORM['tba'])

    def test_invalid_form(self):
        for field, value in [('name', 'PC\nother'), ('key', 'rsa_wrong'), ('hf', ''), ('tba', 'bad\0value'),
                             ('server', 'https://user:password@example.com'), ('server', 'invalid'), ('team', '0')]:
            with self.subTest(field=field), self.assertRaises(connect.SetupError):
                connect.form_bytes(dict(FORM, **{field: value}), field not in ('server', 'team'))

    @patch.object(connect, 'WINDOWS', False)
    def test_setup_uses_a_pipe_and_requires_confirmation(self):
        payload = connect.form_bytes(FORM, True)
        for status, marker in [(0, True), (0, False), (1, True)]:
            with self.subTest(status=status, marker=marker), patch('connect.subprocess.Popen') as popen:
                child = popen.return_value.__enter__.return_value
                child.stdout = io.BytesIO(b'==> Checking the GPU\n' + FORM['key'].encode() + b'\n' + (b'RESONANCE_SETUP_OK\n' if marker else b''))
                child.wait.return_value = status
                steps = []
                if status or not marker:
                    with self.assertRaises(connect.SetupError):
                        connect.install(payload, steps.append, 'nvidia')
                else:
                    connect.install(payload, steps.append, 'nvidia')
                child.stdin.write.assert_called_once_with(payload)
                self.assertEqual(steps, ['Checking GPU and driver'])
                self.assertNotIn(FORM['key'], str(popen.call_args))
                self.assertIn('SUDO_ASKPASS', popen.call_args.kwargs['env'])

    def test_wsl_first_install_and_reuse(self):
        for existing in (False, True):
            with self.subTest(existing=existing), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                (root / 'wsl.exe').touch()
                outputs = [b'', b'Resonance-GPU\r\n' if existing else b'Ubuntu-24.04\n']
                if not existing:
                    outputs += [b'installed']
                outputs += [b'REBOOT', b'', b'/mnt/c/Folder with spaces/connect-gpu.sh\n']
                with patch.object(connect, 'windows_dir', return_value=root), patch('connect.run_hidden') as run:
                    run.side_effect = [CompletedProcess([], 0, data) for data in outputs]
                    cmd = connect.wsl_setup({}, lambda msg: None)
                    self.assertEqual(cmd[-3:], ['bash', '/mnt/c/Folder with spaces/connect-gpu.sh', '--desktop'])
                    self.assertIn('resonance', cmd)
                    self.assertNotIn('root', cmd)
                    self.assertEqual('--no-launch' in str(run.call_args_list), not existing)
                    self.assertNotIn('sudoers', str(run.call_args_list))
                    self.assertNotIn(FORM['key'], str(run.call_args_list))
                    self.assertIn('Resonance-GPU', cmd)

    @unittest.skipUnless(sys.platform == 'linux', 'Linux installer')
    def test_linux_installer_with_fake_gpu_packages_and_services(self):
        # No system commands get through to a GPU, package manager, systemd or network.
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            commands = home / 'bin'
            commands.mkdir()
            fake = commands / 'mock'
            fake.write_text("""#!/bin/bash
case ${0##*/} in
  nvidia-smi) echo 24576 ;;
  id) echo 1000 ;;
  journalctl) echo parallax-runner ;;
  curl) exit 2 ;;
  python) if [[ $* == *' - '* ]]; then cat >/dev/null; fi ;;
esac
exit 0
""")
            fake.chmod(0o755)
            for command in 'sudo curl id uv deno nvidia-smi git systemctl loginctl sleep journalctl apt-get'.split():
                (commands / command).symlink_to(fake)
            checkout = home / 'Parallax files 100% $test'
            models = home / 'Models and weights'
            (checkout / '.git').mkdir(parents=True)
            (checkout / '.venv/bin').mkdir(parents=True)
            (checkout / '.venv/bin/python').symlink_to(fake)
            (checkout / '.env.example').write_text('HF_TOKEN=old\n')
            for hosted in [False, True]:
                result = subprocess.run(['/bin/bash', str(connect.ROOT / 'connect-gpu.sh'), '--desktop'],
                                        input=connect.form_bytes(dict(FORM, jev='jev-example'), hosted),
                                        env=dict(HOME=tmp, PATH=f'{commands}:/usr/bin:/bin', USER='scout',
                                                 RESONANCE_INSTALL_DIR=str(checkout), RESONANCE_MODEL_DIR=str(models)),
                                        capture_output=True, timeout=10)
                output = (result.stdout + result.stderr).decode()
                self.assertEqual(result.returncode, 0, output)
                self.assertIn('RESONANCE_SETUP_OK', output)
                cfg = (home / '.config/resonance-runner/env').read_text()
                self.assertEqual(FORM['key'] in cfg, hosted)
                self.assertEqual('RESONANCE_TEAM=9068' in cfg, not hosted)
                self.assertIn('HF_TOKEN=hf_example', (checkout / '.env').read_text())
                launcher = (home / '.local/share/resonance-runner/run-runner.sh').read_text()
                for secret in ('key', 'password', 'hf', 'tba'):
                    self.assertNotIn(FORM[secret], output + launcher)
                self.assertIn('--insights-python', launcher)
                for variable, subdir in [('HF_HOME', 'huggingface'), ('HF_HUB_CACHE', 'huggingface/hub'),
                                         ('TORCH_HOME', 'torch'), ('EASYOCR_MODULE_PATH', 'easyocr')]:
                    self.assertIn(f'{variable}="{models / subdir}"', cfg)
                self.assertTrue(models.is_dir())
                for service in ('parallax-app', 'resonance-runner'):
                    unit = (home / f'.config/systemd/user/{service}.service').read_text()
                    self.assertIn('EnvironmentFile=%h/.config/resonance-runner/env', unit)
                    self.assertNotIn(str(checkout), unit)
                app = home / '.local/share/resonance-runner/run-parallax.sh'
                (checkout / '.venv/bin/python').unlink()
                (checkout / '.venv/bin/python').write_text('#!/bin/bash\npwd\n')
                (checkout / '.venv/bin/python').chmod(0o755)
                self.assertEqual(subprocess.check_output(['/bin/bash', app], text=True).strip(), str(checkout))
                (checkout / '.venv/bin/python').unlink()
                (checkout / '.venv/bin/python').symlink_to(fake)

    def test_no_installer_overrides_inherited(self):
        with patch.dict(os.environ, {'RESONANCE_SITE': 'bad', 'LD_LIBRARY_PATH': 'bundle', 'LD_LIBRARY_PATH_ORIG': 'system'}):
            env = connect.environment()
            self.assertNotIn('RESONANCE_SITE', env)
            self.assertEqual(env['LD_LIBRARY_PATH'], 'system')


if __name__ == '__main__':
    unittest.main()
