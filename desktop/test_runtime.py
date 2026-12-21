import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import connect
import runtime
from runtime import Cancelled, Folders, SetupError, SetupSession


def result(data=b'', code=0):
    return subprocess.CompletedProcess([], code, data, b'')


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
        with patch.object(connect, 'windows_dir', return_value=self.folder), patch.object(connect, 'run_hidden') as run:
            run.side_effect = [result(), result(), result(), result(), result(b'/mnt/c/wizard.sh\n'), result(b'/mnt/d/Shared models\n')]
            env = {}
            connect.wsl_setup(env, lambda _: None, folders)
            self.assertEqual(run.call_args_list[2].args[0][-2:], ['--location', folders.install])
            self.assertEqual(run.call_args_list[-1].args[0][-1], folders.models)
            self.assertEqual(env['RESONANCE_MODEL_DIR'], '/mnt/d/Shared models')
            run.side_effect = [result(), result(b'Resonance-GPU\n')]
            with patch.object(connect, 'installed_distro_dir', return_value=self.folder / 'Original'), self.assertRaises(SetupError):
                connect.wsl_setup({}, lambda _: None, folders)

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
