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
import runtime


def setUpModule():
    # Otherwise runtime.action() and setup's "no-runner" marker write to the real per-user folder.
    folder = tempfile.TemporaryDirectory()
    unittest.addModuleCleanup(folder.cleanup)
    for p in (patch.object(runtime, 'actions_file', return_value=Path(folder.name) / 'actions.log'),
              patch.object(runtime, 'preferences_file', return_value=Path(folder.name) / 'folders.json')):
        p.start()
        unittest.addModuleCleanup(p.stop)



FORM = dict(name='Team PC', key='rsa_' + 'a' * 16 + '_' + 'b' * 32, tba='blue-alliance-123', hf='hf_example',
            jev='', server='http://stands:5984', db='scouting', user='scout', password='a"$\\ b', team='9068')


class Setup(unittest.TestCase):
    def test_gpu_runner_and_account_program_upgrade_together(self):
        import background
        with patch.object(background, 'upgrade') as upgrade:
            self.assertEqual(connect.upgrade_account_program('9.9.9'), '')
            upgrade.assert_called_once_with('9.9.9')
            for error in (connect.SetupError('busy'), PermissionError()):
                upgrade.side_effect = error
                self.assertIn('reopen this app', connect.upgrade_account_program('9.9.9'))

    def test_installer_updates_existing_runner_even_if_window_never_opens(self):
        import main
        import services
        with (patch.object(connect, 'upgrade_account_program', return_value='account warning') as account,
              patch.object(services, 'runner_installed', return_value=True) as installed,
              patch.object(connect, 'upgrade_local', return_value='updated') as upgrade,
              patch.object(runtime, 'action') as log):
            self.assertEqual(main.main(['--resume']), 1)  # independent of the account problem
            account.assert_called_once()
            upgrade.assert_called_once_with(connect.environment())  # never resume a stopped distro
            self.assertIn('updated', log.call_args.args[0])
            account.return_value = ''
            for state in ('busy', 'asleep', 'current'):
                upgrade.return_value = state
                self.assertEqual(main.main(['--resume']), 0)
                self.assertIn(state, log.call_args.args[0])
            for error in ('', 'unexpected output', runtime.SetupError('could not update')):
                upgrade.side_effect = [error]
                self.assertEqual(main.main(['--resume']), 1)
                self.assertIn('failed', log.call_args.args[0])
            installed.return_value = False
            upgrade.reset_mock()
            self.assertEqual(main.main(['--resume']), 0)
            upgrade.assert_not_called()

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
                    with self.assertRaises(connect.SetupError) as error:
                        connect.install(payload, steps.append, 'nvidia')
                    self.assertIn('Checking GPU and driver', str(error.exception))
                    self.assertIn('exit code 1' if status else 'no completion signal', str(error.exception))
                    self.assertNotIn(FORM['key'], str(error.exception))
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

    @unittest.skipUnless(sys.platform == 'linux', 'Bash installer')
    def test_wsl_gpu_checks_and_partial_amd_install(self):
        # Run the actual GPU stage with a fake WSL filesystem, driver tools and
        # package installer. The test must never reach system package setup.
        script = (connect.ROOT / 'connect-gpu.sh').read_text().split('# -- 2. packages')[0] + '\n}\nmain "$@"\n'
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            for path in ('/proc/version', '/dev/dxg', '/opt/rocm', '/etc/os-release', '/mnt/c/Windows/System32/wsl.exe'):
                script = script.replace(path, tmp + '/' + Path(path).name)
            (home / 'probe.sh').write_text(script)
            (home / 'version').write_text('Microsoft WSL2')
            (home / 'os-release').write_text('VERSION_CODENAME=noble')
            (home / 'dxg').touch()
            bridge = home / 'rocm/lib/librocdxg.so.1'
            bridge.parent.mkdir(parents=True)
            bridge.touch()
            calls = home / 'calls'
            mock = home / 'mock'
            mock.write_text('''#!/bin/bash
echo "${0##*/} $*" >> "$HOME/calls"
case ${0##*/} in
  id) echo 1000 ;;
  wsl.exe) case "$*" in *usermod*) exit 6 ;; *tee*) cat >/dev/null ;; esac ;;
  rocminfo) echo 'Name: gfx1101'; exit "${PROBE_CODE:-0}" ;;
  nvidia-smi) echo "${MEMORY:-24576}"; exit "${PROBE_CODE:-0}" ;;
  curl) exit "${CURL_CODE:-0}" ;;
  rocm-smi) exit 1 ;;
esac
''')
            mock.chmod(0o755)
            for tool in ('id', 'wsl.exe', 'rocminfo', 'nvidia-smi', 'rocm-smi', 'curl', 'systemctl'):
                (home / tool).symlink_to(mock)

            def probe(vendor='amd', success=True, **extras):
                calls.write_text('')
                result = subprocess.run(['/bin/bash', home / 'probe.sh', '--desktop'], capture_output=True, timeout=5,
                                        input=connect.form_bytes(FORM, True),
                                        env=dict(PATH=f'{tmp}:/usr/bin:/bin', HOME=tmp, USER='resonance', TMPDIR=tmp,
                                                 WSL_DISTRO_NAME='Resonance-GPU-0123456789ab', RESONANCE_GPU_VENDOR=vendor, **extras))
                output = (result.stdout + result.stderr).decode()
                self.assertEqual(result.returncode == 0, success, output)
                self.assertNotIn(FORM['key'], output + calls.read_text())
                if not success:
                    self.assertIn('Stopped:', output)
                return output

            self.assertIn('gfx1101', probe())
            self.assertEqual(calls.read_text().count('rocminfo'), 1)
            for forbidden in ('usermod', 'rocm-smi', 'nvidia-smi', 'curl'):
                self.assertNotIn(forbidden, calls.read_text())
            self.assertIn('rocminfo timed out', probe(success=False, PROBE_CODE='124'))
            self.assertIn('24 GB', probe('nvidia'))
            self.assertNotIn('rocminfo', calls.read_text())
            self.assertIn('did not report GPU memory', probe('nvidia', False, MEMORY='[N/A]'))
            self.assertIn('nvidia-smi timed out', probe('nvidia', False, PROBE_CODE='137'))
            bridge.unlink()
            self.assertIn('Installing AMD WSL bridge', probe())
            self.assertIn('dpkg -i', calls.read_text())
            self.assertNotIn('amdgpu-install', calls.read_text())
            self.assertIn('ROCDXG bridge from GitHub', probe(success=False, CURL_CODE='22'))
            (home / 'dxg').unlink()
            self.assertIn('Windows GPU device', probe(success=False))

    @unittest.skipUnless(sys.platform == 'linux', 'Linux installer')
    def test_insights_only_installer_has_no_video_keys_checkout_or_service(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            bin_dir = home / 'bin'
            bin_dir.mkdir()
            mock = bin_dir / 'mock'
            mock.write_text('''#!/bin/bash
echo "${0##*/} $*" >> "$HOME/calls"
case ${0##*/} in
  id) echo 1000 ;;
  nvidia-smi) echo 8192 ;;
  uv) if [ "$1" = venv ]; then mkdir -p "$4/bin"; ln -s "$HOME/bin/mock" "$4/bin/python"; fi ;;
  python) if [[ $* == *' - '* ]]; then cat >/dev/null; fi ;;
  journalctl) echo parallax-runner ;;
  git|curl|apt-get|sudo) exit 42 ;;
esac
exit 0
''')
            mock.chmod(0o755)
            for name in 'curl id nvidia-smi git apt-get sudo uv systemctl loginctl journalctl sleep'.split():
                (bin_dir / name).symlink_to(mock)
            payload = connect.form_bytes(dict(FORM, jev='private-jev'), True, insights_only=True)
            self.assertEqual(payload.split(b'\0')[7:10], [b'', b'', b''])
            result = subprocess.run(['/bin/bash', connect.ROOT / 'connect-gpu.sh', '--desktop', '--insights-only'],
                                    input=payload, env=dict(HOME=tmp, PATH=f'{bin_dir}:/usr/bin:/bin', USER='scout',
                                    RESONANCE_INSTALL_DIR=str(home / 'AI files')), capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0, (result.stdout + result.stderr).decode())
            self.assertIn(b'RESONANCE_SETUP_OK', result.stdout)
            unit = home / '.config/systemd/user/resonance-runner.service'
            self.assertNotIn('parallax-app', (home / 'calls').read_text() + unit.read_text())
            self.assertFalse((unit.parent / 'parallax-app.service').exists())
            self.assertFalse((home / 'AI files/.env').exists())
            launcher = (home / '.local/share/resonance-runner/run-runner.sh').read_text()
            self.assertIn('--insights-only', launcher)
            self.assertIn('--insights-python', launcher)
            self.assertNotIn(FORM['key'], launcher + (home / 'calls').read_text())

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
                import upgrade_parallax
                (app.parent / 'desktop-version').write_text('2.1.7')
                self.assertEqual(upgrade_parallax.managed_checkout(home, app.parent), checkout)
                (checkout / '.venv/bin/python').unlink()
                (checkout / '.venv/bin/python').write_text('#!/bin/bash\npwd\n')
                (checkout / '.venv/bin/python').chmod(0o755)
                self.assertEqual(subprocess.check_output(['/bin/bash', app], text=True).strip(), str(checkout))
                (checkout / '.venv/bin/python').unlink()
                (checkout / '.venv/bin/python').symlink_to(fake)

    @unittest.skipUnless(sys.platform == 'linux', 'Bash installer')
    def test_reader_stays_off_where_it_does_not_fit_and_keeps_a_choice(self):
        source = (connect.ROOT / 'connect-gpu.sh').read_text()
        start = source.index('    # On or off, as chosen in Resonance Desktop')
        block = source[start:source.index('\n  else\n', start)]
        import bumper_reader
        with tempfile.TemporaryDirectory() as tmp:
            python = Path(tmp) / 'python'
            # What the cards report: a little under 16, 20 and 24 GB.
            gb16, gb20, gb24 = 17163091968, 20464 << 20, 24560 << 20
            for vendor, memory, torch, before, on in [
                    ('amd', 15, None, None, False), ('amd', 19, None, None, True), ('amd', 23, None, None, True), ('nvidia', 15, None, None, True),
                    ('amd', 0, gb16, None, False), ('amd', 0, gb20, None, True), ('amd', 0, gb24, None, True),  # WSL
                    ('amd', 0, None, None, True), ('nvidia', 0, gb16, None, True),
                    ('amd', 15, None, 'on', True), ('amd', 0, gb16, 'on', True), ('amd', 23, None, 'off', False), ('amd', 15, None, '', False)]:
                # A stand-in torch module, run by the command the script really uses.
                fake = '' if torch is None else f'def get_device_properties(i): return type("Card", (), dict(total_memory={torch}))\n'
                (Path(tmp) / 'torch').mkdir(exist_ok=True)
                (Path(tmp) / 'torch/__init__.py').write_text('from . import cuda\n')
                (Path(tmp) / 'torch/cuda.py').write_text(fake)
                python.write_text(f'#!/bin/sh\nPYTHONDONTWRITEBYTECODE=1 PYTHONPATH="{tmp}" exec "{sys.executable}" "$@"\n')
                python.chmod(0o755)
                config = Path(tmp) / 'env'
                config.unlink(missing_ok=True)
                if before is not None:
                    config.write_text(f'KEY=x\n{bumper_reader.CHOICE}{before}\n' if before else 'KEY=x\n')
                script = 'set -euo pipefail\nnote() { :; }\nREADER_ENV="' + bumper_reader.LOCAL + '"\n' + block + '\nprintf "%s\\n" $READER_ENV'
                lines = subprocess.check_output(['/bin/bash', '-c', script], text=True,
                                                env=dict(CONFIG_DIR=tmp, VENDOR=vendor, VRAM_GB=str(memory), PY=str(python), PATH=os.environ['PATH'])).splitlines()
                with self.subTest(vendor=vendor, memory=memory, torch=torch, before=before):
                    self.assertEqual(bumper_reader.OFF not in lines, on)
                    self.assertIn(bumper_reader.LOCAL, lines)
                    self.assertEqual(bumper_reader.CHOICE + str(before) in lines, bool(before))

    @unittest.skipUnless(sys.platform == 'linux', 'Bash installer')
    def test_wsl_restarts_lost_user_services(self):
        source = (connect.ROOT / 'connect-gpu.sh').read_text()
        functions = source[source.index('\nsay() {'):source.index('# A question that can be skipped')]
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            for path in ('/proc/version', '/run/systemd/system', '/mnt/c/Windows/System32/wsl.exe'):
                functions = functions.replace(path, f'{tmp}/{Path(path).name}')
            (home / 'probe.sh').write_text('set -euo pipefail\nGUI=1\n' + functions + '\nneed_user_services\necho READY\n')
            (home / 'version').write_text('Microsoft WSL2')
            mock = home / 'mock'
            # wsl.exe restarts the services; systemctl --user works after RESTARTS of those.
            mock.write_text('''#!/bin/bash
case ${0##*/} in
  id) echo 1000 ;;
  wsl.exe) echo "$*" >> "$HOME/restarts"; exit 1 ;;
  systemctl) [ "$(grep -c . "$HOME/restarts")" -ge "$RESTARTS" ] ;;
esac
''')
            mock.chmod(0o755)
            for tool in ('id', 'wsl.exe', 'systemctl', 'sleep'):
                (home / tool).symlink_to(mock)

            def probe(restarts, distro='Resonance-GPU'):
                (home / 'restarts').write_text('')
                result = subprocess.run(['/bin/bash', home / 'probe.sh'], capture_output=True, text=True, timeout=5,
                                        env={'HOME': tmp, 'PATH': tmp + ':/usr/bin:/bin', 'RESTARTS': str(restarts), 'WSL_DISTRO_NAME': distro})
                return result.stdout + result.stderr, (home / 'restarts').read_text().splitlines()

            self.assertIn("systemd isn't on", probe(9)[0])
            (home / 'system').mkdir()
            self.assertEqual(probe(0), ('READY\n', []))
            output, calls = probe(2)
            self.assertIn('READY', output)
            self.assertEqual(calls, ['-d Resonance-GPU -u root --cd / --exec systemctl restart '
                                     'user-runtime-dir@1000.service user@1000.service'] * 2)
            output, calls = probe(9)
            self.assertIn("Stopped: WSL couldn't start Linux user services", output)
            self.assertNotIn('READY', output)
            self.assertEqual(len(calls), 3)
            self.assertEqual(probe(9, 'Ubuntu')[1], [])  # never restart someone's own distro's services

    def test_no_installer_overrides_inherited(self):
        with patch.dict(os.environ, {'RESONANCE_SITE': 'bad', 'LD_LIBRARY_PATH': 'bundle', 'LD_LIBRARY_PATH_ORIG': 'system'}):
            env = connect.environment()
            self.assertNotIn('RESONANCE_SITE', env)
            self.assertEqual(env['LD_LIBRARY_PATH'], 'system')


if __name__ == '__main__':
    unittest.main()
