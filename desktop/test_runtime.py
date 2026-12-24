import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import connect
import runtime
from runtime import Cancelled, Folders, SetupError, SetupSession


def setUpModule():
    # runtime.action() appends to the real per-user log otherwise.
    folder = tempfile.TemporaryDirectory()
    unittest.addModuleCleanup(folder.cleanup)
    p = patch.object(runtime, 'actions_file', return_value=Path(folder.name) / 'actions.log')
    p.start()
    unittest.addModuleCleanup(p.stop)



def result(data=b'', code=0):
    return subprocess.CompletedProcess([], code, data, b'')


class KeepAwakeTests(unittest.TestCase):
    def test_windows_holds_system_only_and_restores_previous_state_on_error(self):
        with patch.object(runtime, 'WINDOWS', True), patch('ctypes.windll', create=True) as dll:
            state = dll.kernel32.SetThreadExecutionState
            state.return_value = 0x80000002  # a preexisting display request
            with self.assertRaisesRegex(RuntimeError, 'window closed'):
                with runtime.keep_awake():
                    state.assert_called_once_with(0x80000001)
                    raise RuntimeError('window closed')
            self.assertEqual(state.call_count, 2)
            state.assert_called_with(0x80000002)

    def test_linux_releases_sleep_inhibitor_by_closing_pipe(self):
        with patch.object(runtime, 'WINDOWS', False), patch.object(subprocess, 'Popen') as start:
            proc = start.return_value
            proc.wait.return_value = 0
            with runtime.keep_awake():
                command = start.call_args.args[0]
                self.assertEqual(command[0], 'systemd-inhibit')
                self.assertIn('--what=sleep', command)
                self.assertEqual(command[-1], 'cat')
                self.assertEqual(start.call_args.kwargs['stdin'], subprocess.PIPE)
                proc.stdin.close.assert_not_called()
            proc.stdin.close.assert_called_once()
            proc.wait.assert_called_once()

    def test_missing_or_denied_inhibitor_does_not_block_startup(self):
        with patch.object(runtime, 'WINDOWS', False), patch.object(subprocess, 'Popen') as start, patch.object(runtime, 'action') as log:
            start.side_effect = FileNotFoundError()
            with runtime.keep_awake():
                log.assert_called_once()
            start.side_effect = None
            start.return_value.wait.return_value = 1
            with runtime.keep_awake():
                pass
            self.assertEqual(log.call_count, 2)


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        (self.folder / 'wsl.exe').touch()

    def test_only_terminate_the_dedicated_distro_and_verify(self):
        distros = 'Ubuntu\r\nResonance-GPU\r\ndocker-desktop\r\n'.encode('utf-16-le')
        with patch.object(runtime, 'windows_dir', return_value=self.folder), patch.object(runtime, 'run_hidden') as run:
            run.side_effect = [result(distros), result(), result(b'Ubuntu\ndocker-desktop\n')]
            runtime.stop_wsl({})
            self.assertEqual([c.args[0][1:] for c in run.call_args_list], [
                ['--list', '--running', '--quiet'], ['--terminate', 'Resonance-GPU'], ['--list', '--running', '--quiet']])

    def test_unconfirmed_shutdown_is_not_reported_as_success(self):
        with patch.object(runtime, 'windows_dir', return_value=self.folder), patch.object(runtime, 'run_hidden') as run, \
                patch.object(runtime.time, 'sleep'):
            run.return_value = result(b'Resonance-GPU\n')
            with self.assertRaisesRegex(SetupError, 'still reports'):
                runtime.stop_wsl({})
            run.return_value = result(code=1)
            with self.assertRaisesRegex(SetupError, 'could not list'):
                runtime.stop_wsl({})

    def test_activity_does_not_start_a_stopped_distro(self):
        with patch.object(connect, 'WINDOWS', True), patch.object(connect, 'running_distros', return_value={'ubuntu'}), \
                patch.object(connect, 'run_hidden') as run:
            self.assertIsNone(connect.read_activity())
            run.assert_not_called()

    def test_upgrade_targets_only_connected_wsl_user_and_never_wakes_on_open(self):
        distro = 'Resonance-GPU-0123456789ab'
        with patch.object(connect, 'WINDOWS', True), patch.object(connect, 'windows_dir', return_value=self.folder), \
                patch.object(connect, 'installed_distro_dir', return_value=self.folder), \
                patch.object(Folders, 'load', return_value=Folders(distro=distro)), \
                patch.object(connect, 'running_distros', return_value={'ubuntu'}), \
                patch.object(connect, 'keep_wsl') as keep, patch.object(connect, 'run_hidden') as run:
            self.assertEqual(connect.upgrade_local({}), 'asleep')
            run.assert_not_called()
            keep.assert_not_called()
            run.side_effect = [result(b'/mnt/c/Setup files/upgrade_parallax.py\n'), result(b'updated\n')]
            self.assertEqual(connect.upgrade_local({}, resume=True), 'updated')
            keep.assert_called_once_with({}, distro)
            self.assertEqual(run.call_args.args[0][1:], ['-d', distro, '--cd', '~', '-u', 'resonance', '--exec',
                                                        '/usr/bin/python3', '-I', '/mnt/c/Setup files/upgrade_parallax.py'])

    def test_reader_setting_never_starts_a_stopped_distro(self):
        import services
        answer = b'{"reader": "off", "pending": false, "small": false}\n'
        with patch.object(connect, 'WINDOWS', True), patch.object(connect, 'windows_dir', return_value=self.folder), \
                patch.object(Folders, 'load', return_value=Folders(distro='Resonance-GPU')), patch.object(runtime, 'action') as log, \
                patch.object(services, 'runner_installed', return_value=True), \
                patch.object(services, 'distro_running', return_value=False) as up, patch.object(connect, 'run_hidden') as run:
            for choice in ('status', 'off'):
                self.assertIsNone(connect.bumper_reader(choice))
            run.assert_not_called()
            log.assert_not_called()
            up.return_value = True
            run.side_effect = [result(b'/mnt/c/App/bumper_reader.py\n'), result(answer)]
            self.assertEqual(connect.bumper_reader('off')['reader'], 'off')
            self.assertEqual(run.call_args.args[0][1:], ['-d', 'Resonance-GPU', '--cd', '~', '-u', 'resonance', '--exec',
                                                        '/usr/bin/python3', '-I', '/mnt/c/App/bumper_reader.py', 'off'])
            log.assert_called_once_with('Bumper reader off')
            run.side_effect = [result(b'/mnt/c/App/bumper_reader.py\n'), result(code=1)]
            with self.assertRaisesRegex(SetupError, 'Could not change'):
                connect.bumper_reader('on')

    def test_cancel_before_start_never_runs_any_command(self):
        session = SetupSession()
        session.cancel()
        with patch.object(runtime.subprocess, 'Popen') as launch, self.assertRaises(Cancelled):
            runtime.run_hidden(['wsl.exe', '--install'], {}, session=session)
        launch.assert_not_called()

    @unittest.skipIf(runtime.WINDOWS, 'Linux process groups')
    def test_cancel_stops_setup_and_its_helper(self):
        session = SetupSession()
        with self.assertRaises(Cancelled):
            with session.process(['/bin/bash', '-c', 'sleep 60 & echo ready; wait'], stdout=subprocess.PIPE) as child:
                self.assertEqual(child.stdout.readline(), b'ready\n')
                self.assertEqual(os.getpgid(child.pid), child.pid)
                session.cancel()
                self.assertIsNotNone(child.poll())
                self.assertEqual(child.stdout.read(), b'')
        self.assertIsNone(session.child)

    def test_cancel_owns_only_its_windows_process(self):
        session = SetupSession()
        with patch.object(runtime, 'WINDOWS', True), patch.object(runtime.subprocess, 'Popen') as launch:
            proc = launch.return_value
            proc.poll.return_value = None
            with self.assertRaises(Cancelled):
                with session.process(['wsl.exe', '--install']):
                    session.cancel()
            proc.terminate.assert_called_once()
            self.assertEqual(launch.call_count, 1)

    def test_startup_shortcut_is_optional_and_preserves_unrelated_files(self):
        path = self.folder / 'resonance-setup-wsl.vbs'
        with patch.object(runtime, 'startup_file', return_value=path):
            runtime.set_startup(False)
            self.assertFalse(path.exists())
            runtime.set_startup(True)
            self.assertIn('Resonance-GPU', path.read_text())
            runtime.set_startup(False)
            self.assertFalse(path.exists())
            path.write_text('customized')
            with self.assertRaises(SetupError):
                runtime.set_startup(False)
            self.assertEqual(path.read_text(), 'customized')

    def test_wsl_install_and_model_folders_are_separate_arguments(self):
        folders = Folders(str(self.folder / 'GPU Disk'), str(self.folder / 'Shared models'))
        with patch.object(connect, 'windows_dir', return_value=self.folder), patch.object(connect, 'run_hidden') as run, \
                patch.object(connect, 'registered_distro_dir', return_value=None), \
                patch.object(connect, 'installed_distro_dir', return_value=Path(folders.install)), \
                patch.object(runtime, 'preferences_file', return_value=self.folder / 'setup.json'):
            run.side_effect = [result(), result(), result(), result(), result(b'/mnt/c/wizard.sh\n'), result(b'/mnt/d/Shared models\n')]
            env = {}
            connect.wsl_setup(env, lambda _: None, folders)
            self.assertEqual(run.call_args_list[2].args[0][-2:], ['--location', folders.install])
            self.assertEqual(run.call_args_list[-1].args[0][-1], folders.models)
            self.assertEqual(env['RESONANCE_MODEL_DIR'], '/mnt/d/Shared models')
            run.side_effect = [result(), result(), result()]
            with patch.object(connect, 'installed_distro_dir', return_value=self.folder / 'Original'), self.assertRaises(SetupError):
                connect.wsl_setup({}, lambda _: None, folders)

    def test_fresh_wsl_location_bypasses_stale_name_and_reuses_new_disk_on_retry(self):
        old = self.folder / 'Old'
        target = self.folder / 'New drive' / 'WSL'
        alternate = 'Resonance-GPU-0123456789ab'
        session = SetupSession()
        with patch.object(runtime, 'preferences_file', return_value=self.folder / 'setup.json'), \
                patch.object(connect, 'windows_dir', return_value=self.folder), patch.object(connect, 'run_hidden') as run, \
                patch.object(connect.secrets, 'token_hex', return_value='0123456789ab'), \
                patch.object(connect, 'registered_distro_dir', return_value=old) as registered, \
                patch.object(runtime, 'registered_distro_dir', return_value=old) as disk:
            self.assertIsNone(runtime.installed_distro_dir())
            old.mkdir()
            self.assertIsNone(runtime.installed_distro_dir())

            def create(cmd, env, **options):
                self.assertEqual(cmd[1:], ['--install', 'Ubuntu-24.04', '--name', alternate, '--no-launch', '--location', str(target)])
                target.mkdir()
                (target / 'ext4.vhdx').touch()
                disk.return_value = registered.return_value = target
                return result()

            def simulate(cmd, env, **options):
                if '--list' in cmd:
                    return result(('Resonance-GPU\n' + (alternate if target.exists() else '')).encode())
                if '--install' in cmd:
                    return create(cmd, env, **options)
                if '--version' not in cmd:
                    self.assertEqual(cmd[1:3], ['-d', alternate])
                return result(b'/mnt/c/wizard.sh\n')

            run.side_effect = simulate
            connect.wsl_setup({}, lambda _: None, Folders(str(target)), session)
            self.assertEqual(session.distro, alternate)
            self.assertEqual(Folders.load(), Folders(str(target), '', alternate))
            connect.wsl_setup({}, lambda _: None, Folders.load(), SetupSession())
            self.assertEqual(sum('--install' in c.args[0] for c in run.call_args_list), 1)
            self.assertFalse(any(old.iterdir()))

    def test_alternate_wsl_name_is_used_for_startup_activity_and_shutdown(self):
        distro = 'Resonance-GPU-0123456789ab'
        launcher = self.folder / 'startup.vbs'
        with patch.object(runtime, 'startup_file', return_value=launcher), patch.object(connect, 'WINDOWS', True), \
                patch.object(runtime, 'windows_dir', return_value=self.folder), patch.object(connect, 'windows_dir', return_value=self.folder), \
                patch.object(Folders, 'load', return_value=Folders(distro=distro)), \
                patch.object(connect, 'running_distros', return_value={distro.lower()}), \
                patch.object(connect, 'run_hidden', return_value=result(b'{}')) as read, \
                patch.object(runtime, 'run_hidden') as run, patch.object(runtime.subprocess, 'Popen') as launch:
            runtime.set_startup(True)
            runtime.set_startup(True, distro)
            self.assertIn('-d ' + distro + ' ', launcher.read_text())
            runtime.set_startup(False, distro)
            with patch.object(runtime, 'actions_file', return_value=self.folder / 'actions.log'):
                launch.return_value.poll.return_value = None
                run.return_value = result(b'2\n')
                runtime.keep_wsl({}, distro)
                cleanup = run.call_args.args[0]  # first, end what closed windows left waiting
                self.assertEqual(cleanup[1:3], ['-d', distro])
                self.assertEqual(cleanup[-1], '^flock /home/resonance/\\.keep-alive sleep infinity$')
                self.assertIn('ended 2 keep-alive', (self.folder / 'actions.log').read_text())
                runtime.keep_wsl({}, distro)  # one keep-alive while it runs
                self.assertEqual(launch.call_count, 1)
                self.assertEqual(run.call_count, 1)
                self.assertNotIn('-n', launch.call_args.args[0])  # waits for the lock instead of exiting
                self.assertTrue(runtime.kept(distro))
                launch.return_value.poll.return_value = 1
                launch.return_value.returncode = 1
                self.assertFalse(runtime.kept(distro))
                run.side_effect = subprocess.TimeoutExpired('wsl.exe', 15)
                runtime.keep_wsl({}, distro)  # tidying up failed: start the keep-alive anyway
                run.side_effect = None
                self.assertEqual(launch.call_count, 2)
                self.assertIn('exited with code 1', (self.folder / 'actions.log').read_text())
                runtime._keepers.clear()
                run.reset_mock(return_value=True)
            self.assertEqual(launch.call_args.args[0][1:3], ['-d', distro])
            self.assertEqual(connect.read_activity(), {})
            self.assertEqual(read.call_args.args[0][1:3], ['-d', distro])
            run.side_effect = [result(('Resonance-GPU\n' + distro).encode()), result(), result(b'Resonance-GPU')]
            runtime.stop_wsl({}, distro)
            self.assertEqual(run.call_args_list[1].args[0][1:], ['--terminate', distro])

    def test_status_reads_survive_wsl_quirks(self):
        none = result('There are no running distributions.'.encode('utf-16'), 4294967295)
        broken = result('Error code: Wsl/Service/E_UNEXPECTED'.encode('utf-16'), 4294967295)
        for outputs, expected in (([none, result(b'Resonance-GPU')], set()),  # not an error: nothing is running
                                  ([none, result(b'', 1)], SetupError),  # WSL itself doesn't work
                                  ([broken], SetupError), ([result(b'', 1)], SetupError)):
            with self.subTest(outputs=outputs), patch.object(runtime, 'windows_dir', return_value=self.folder), \
                    patch.object(runtime, 'run_hidden', side_effect=outputs):
                if expected is SetupError:
                    self.assertRaises(SetupError, runtime.running_distros, {})
                else:
                    self.assertEqual(runtime.running_distros({}), expected)
        raw = {"at": 999000, "sampledAt": 998000, "samples": [[990000, 1, 2, 3, 4]], "job": {"startedAt": 900000},
               "insights": {"at": 995000, "nextAt": 1005000, "lastResult": {"at": 980000}}}
        doc = connect.linux_clock(b'1000000\n' + json.dumps(raw).encode(), 1060000)  # WSL's clock is a minute behind
        self.assertEqual((doc['at'], doc['sampledAt'], doc['samples'][0][0], doc['job']['startedAt']), (1059000, 1058000, 1050000, 960000))
        self.assertEqual((doc['insights']['at'], doc['insights']['nextAt'], doc['insights']['lastResult']['at']), (1055000, 1065000, 1040000))
        self.assertEqual(connect.linux_clock(b'1000000\n{"at": 999000}', 1000500)['at'], 999000)
        with patch.object(connect, 'WINDOWS', True), patch.object(connect, 'windows_dir', return_value=self.folder), \
                patch.object(Folders, 'load', return_value=Folders(distro='Resonance-GPU')), \
                patch.object(connect, 'running_distros', return_value={'resonance-gpu'}):
            with patch.object(connect, 'run_hidden', return_value=result(b'', 3)):
                self.assertIsNone(connect.read_activity())  # not written yet
            with patch.object(connect, 'run_hidden', return_value=result(b'', 1)), self.assertRaises(SetupError):
                connect.read_activity()  # WSL failed: not the same as stopped

    def test_drive_picker_skips_network_removable_and_locked_volumes(self):
        with patch.object(runtime, 'WINDOWS', True), patch('ctypes.windll', create=True) as api, \
                patch.object(runtime.shutil, 'disk_usage') as usage:
            api.kernel32.GetLogicalDrives.return_value = 0b111100  # C through F
            api.kernel32.GetDriveTypeW.side_effect = [3, 4, 2, 3]
            usage.side_effect = [usage.return_value, PermissionError()]
            usage.return_value.free = 100
            self.assertEqual(runtime.windows_drives(), [(Path('C:\\'), 100)])
            self.assertEqual(usage.call_count, 2)

    def test_native_move_is_verified_and_preserves_external_models(self):
        source, target = self.folder / 'Old', self.folder / 'New disk & data'
        source.mkdir()
        (source / 'ext4.vhdx').write_bytes(b'data')
        models = str(self.folder / 'Models')
        steps = []

        def transfer(cmd, env, *, timeout):
            self.assertIsNone(timeout)
            self.assertEqual(cmd, [str(self.folder / 'wsl.exe'), '--manage', 'Resonance-GPU', '--move', str(target)])
            steps.append('move')
            target.mkdir()
            (source / 'ext4.vhdx').rename(target / 'ext4.vhdx')
            return result()

        with patch.object(runtime, 'preferences_file', return_value=self.folder / 'setup.json'), \
                patch.object(runtime, 'registered_distro_dir', side_effect=[source, source, target]), \
                patch.object(runtime, 'windows_dir', return_value=self.folder), \
                patch.object(runtime, 'stop_wsl', side_effect=lambda env, distro: steps.append('stop')), \
                patch.object(runtime, 'run_hidden', side_effect=transfer):
            Folders(str(source), models).save()
            self.assertEqual(runtime.move_wsl_disk(source, target, {}, lambda _: None), '')
            self.assertEqual(steps, ['stop', 'move'])
            self.assertEqual(Folders.load(), Folders(str(target), models))

    def test_move_rejects_unsafe_destinations_and_stale_source_before_stopping(self):
        source = self.folder / 'Original'
        source.mkdir()
        (source / 'ext4.vhdx').touch()
        target = self.folder / 'New'
        models = self.folder / 'cache'
        with patch.object(runtime, 'installed_distro_dir', return_value=source) as registered, \
                patch.object(Folders, 'load', return_value=Folders(str(source), str(models))), \
                patch.object(runtime, 'stop_wsl') as stop, patch.object(runtime, 'run_hidden') as run:
            for bad in (source, source / 'nested', self.folder, Path(source.anchor), Path('relative'),
                        self.folder / 'wsl.exe', models, models / 'WSL'):
                with self.subTest(bad=bad), self.assertRaises(SetupError):
                    runtime.move_wsl_disk(source, bad, {}, lambda _: None)
            for registered.return_value in (None, self.folder / 'Other'):
                with self.assertRaisesRegex(SetupError, 'current Resonance-GPU'):
                    runtime.move_wsl_disk(source, target, {}, lambda _: None)
            stop.assert_not_called()
            run.assert_not_called()

    def test_move_checks_space_before_stopping_for_another_volume(self):
        source, target = self.folder / 'Old', self.folder / 'New'
        source.mkdir()
        disk = source / 'ext4.vhdx'
        disk.write_bytes(b'data')
        stat = Path.stat

        def other_volume(path, **kw):
            info = stat(path, **kw)
            if path == disk:
                return os.stat_result((info.st_mode, info.st_ino, info.st_dev + 1, *info[3:]))
            return info

        with patch.object(runtime, 'installed_distro_dir', return_value=source), patch.object(Path, 'stat', other_volume), \
                patch.object(runtime.shutil, 'disk_usage') as usage, patch.object(runtime, 'stop_wsl') as stop, \
                patch.object(Folders, 'load', return_value=Folders()):
            usage.return_value.free = 3
            with self.assertRaisesRegex(SetupError, 'Not enough free space'):
                runtime.move_wsl_disk(source, target, {}, lambda _: None)
            stop.assert_not_called()

    def test_failed_or_unverified_moves_never_save_or_attempt_a_fallback(self):
        source, target = self.folder / 'Old', self.folder / 'New'
        source.mkdir()
        (source / 'ext4.vhdx').touch()
        with patch.object(runtime, 'windows_dir', return_value=self.folder), patch.object(runtime, 'stop_wsl'), \
                patch.object(Folders, 'load', return_value=Folders()), patch.object(Folders, 'save') as save:
            for code, final in [(1, source), (0, source), (0, target)]:
                with self.subTest(code=code, final=final), patch.object(runtime, 'run_hidden', return_value=result(code=code)) as run, \
                        patch.object(runtime, 'registered_distro_dir', side_effect=[source, source, final]):
                    with self.assertRaises(SetupError):
                        runtime.move_wsl_disk(source, target, {}, lambda _: None)
                    run.assert_called_once()
                    self.assertIn('--move', run.call_args.args[0])
            save.assert_not_called()

    def test_validate_paths_and_persist_only_selected_locations(self):
        folders = Folders(str(self.folder / 'Install'), str(self.folder / 'Model cache'))
        folders.validate()
        with patch.object(runtime, 'preferences_file', return_value=self.folder / 'setup.json'):
            folders.save()
            self.assertEqual(Folders.load(), folders)
        for invalid in [Folders('relative'), Folders(str(self.folder)), Folders(folders.install, folders.install),
                        Folders(folders.install, str(Path(folders.install) / "models")),
                        Folders(folders.install, folders.models + '\nTOKEN=a'), Folders(folders.install, str(self.folder / 'wsl.exe'))]:
            with self.subTest(invalid=invalid), self.assertRaises(SetupError):
                invalid.validate()
