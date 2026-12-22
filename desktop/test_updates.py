"""Simulate desktop updates without fetching or executing any downloaded programs."""
import hashlib
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import updates
from runtime import SetupError


class UpdateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.data = b'installer test data'
        self.digest = hashlib.sha256(self.data).hexdigest()
        self.version = b'1.10.0\n'
        self.manifest = (f'{hashlib.sha256(self.version).hexdigest()}  VERSION\n'
                         f'{self.digest}  {updates.WIN}\n').encode()

    def response(self):
        stream = io.BytesIO(self.data)
        stream.headers = {'Content-Length': str(len(self.data))}
        return stream

    def test_running_newer_portable_installer_upgrades_stable_app_not_older(self):
        source, data = self.folder / 'download', self.folder / 'Linux'
        with patch.object(sys, 'frozen', True, create=True), patch.object(sys, 'executable', str(source)), \
                patch.object(updates, 'WINDOWS', False), patch.dict(updates.os.environ, XDG_DATA_HOME=str(data)):
            app = data / 'Resonance/Desktop' / updates.LINUX
            for content, version, expected in [(b'first', '1.3.0', b'first'), (b'new', '1.4.0', b'new'), (b'old', '1.2.0', b'new')]:
                source.write_bytes(content)
                updates.install_launcher(version, {})
                self.assertEqual(app.read_bytes(), expected)

    def installed(self, windows=True):
        """As if this were the app folder an installer or package leaves behind."""
        folder = self.folder / 'app'
        (folder / '_internal').mkdir(parents=True)
        exe = folder / 'Resonance.exe'
        exe.write_bytes(b'app')
        for p in (patch.object(sys, 'frozen', True, create=True), patch.object(sys, 'executable', str(exe)),
                  patch.object(sys, '_MEIPASS', str(folder / '_internal'), create=True), patch.object(updates, 'WINDOWS', windows)):
            p.start()
            self.addCleanup(p.stop)
        return exe

    def test_tells_an_installed_app_from_a_portable_one(self):
        exe = self.installed(windows=False)
        self.assertTrue(updates.installed_app())
        self.assertIn(updates.package(), (updates.DEB, updates.ARCH))
        with patch.object(sys, '_MEIPASS', str(exe.parent / '_MEIabc')):  # one file, unpacked beside itself
            self.assertFalse(updates.installed_app())
            self.assertEqual(updates.package(), updates.LINUX)

    def test_first_start_after_the_installer_removes_the_old_single_file_app(self):
        self.installed()
        local, roaming = self.folder / 'Local', self.folder / 'Roaming'
        old = local / 'Resonance/Desktop'
        menu = roaming / 'Microsoft/Windows/Start Menu/Programs/Resonance Scouting.lnk'
        for folder in (old, menu.parent):
            folder.mkdir(parents=True)
        for path in (old / updates.WIN, old / 'VERSION', menu, local / 'Resonance/folders.json'):
            path.write_text('x')
        with patch.dict(updates.os.environ, LOCALAPPDATA=str(local), APPDATA=str(roaming)):
            with patch.object(Path, 'unlink', side_effect=PermissionError):  # its window is still open
                updates.remove_old_copy()
            self.assertTrue((old / 'VERSION').exists())
            updates.remove_old_copy()
            updates.remove_old_copy()
        self.assertFalse(old.exists() or menu.exists())
        self.assertTrue((local / 'Resonance/folders.json').exists())

    def test_checks_desktop_version_and_matches_release(self):
        with patch.object(updates, 'package', return_value=updates.WIN), patch.object(updates, 'request') as request:
            request.side_effect = [io.BytesIO(self.version), io.BytesIO(self.manifest)]
            self.assertEqual(updates.latest('1.9.0'), ('1.10.0', updates.WIN, self.digest))
            self.assertEqual([c.args[0] for c in request.call_args_list], ['VERSION', 'SHA256SUMS'])
            request.side_effect = [io.BytesIO(b'1.11.0'), io.BytesIO(self.manifest)]
            with self.assertRaises(SetupError):
                updates.latest('1.9.0')

    def test_does_not_downgrade_or_accept_arbitrary_version_text(self):
        for version in ('1.9.0', '1.10.0'):
            with patch.object(updates, 'request', return_value=io.BytesIO(version.encode())) as request:
                self.assertIsNone(updates.latest('1.10.0'))
                request.assert_called_once_with('VERSION')
        with self.assertRaises(SetupError):
            updates.version_number('v1.6.0')

    def test_wrong_checksum_discards_the_download(self):
        with patch.object(updates, 'request', return_value=self.response()), self.assertRaises(SetupError):
            updates.download(updates.LINUX, '0' * 64, self.folder, lambda *_: None)
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_portable_install_replaces_only_the_running_executable(self):
        target = self.folder / 'portable copy'
        target.write_bytes(b'old')
        progress = []
        with patch.object(updates, 'request', return_value=self.response()):
            path = updates.download(updates.LINUX, self.digest, self.folder, lambda *args: progress.append(args))
        self.assertEqual(progress, [(len(self.data), len(self.data))])
        with patch.object(sys, 'frozen', True, create=True), patch.object(sys, 'executable', str(target)), \
                patch.object(updates, 'WINDOWS', False), patch.object(updates.subprocess, 'Popen') as launch:
            self.assertIsNone(updates.apply(path, self.digest, {}))
            launch.assert_called_once_with([str(target.resolve())], env={})
        self.assertEqual(target.read_bytes(), self.data)

    def test_portable_update_restores_the_previous_app_on_launch_failure(self):
        target = self.folder / 'app'
        target.write_bytes(b'original')
        with patch.object(updates, 'request', return_value=self.response()):
            path = updates.download(updates.LINUX, self.digest, self.folder, lambda *_: None)
        with patch.object(sys, 'frozen', True, create=True), patch.object(sys, 'executable', str(target)), \
                patch.object(updates, 'WINDOWS', False), patch.object(updates.subprocess, 'Popen', side_effect=OSError), \
                self.assertRaisesRegex(SetupError, 'restored'):
            updates.apply(path, self.digest, {})
        self.assertEqual(target.read_bytes(), b'original')

    def test_windows_update_runs_the_installer_only_if_it_is_still_the_same_file(self):
        self.installed()
        path = self.folder / "Team's $PC" / updates.WIN
        path.parent.mkdir()
        path.write_bytes(self.data)
        with patch.object(updates.subprocess, 'Popen') as launch:
            self.assertIsNone(updates.apply(path, self.digest, {}))
            self.assertEqual(launch.call_args.args[0], [str(path), '/SILENT', '/NORESTART', '/OPENAPP'])
            launch.reset_mock()
            path.write_bytes(b'swapped')
            with self.assertRaisesRegex(SetupError, 'Checksum'):
                updates.apply(path, self.digest, {})
            launch.assert_not_called()

    def test_package_updates_use_system_installer(self):
        for name in (updates.ARCH, updates.DEB):
            with patch.object(sys, 'frozen', True, create=True), patch.object(updates, 'package', return_value=name), \
                    patch.object(updates.subprocess, 'run') as run:
                message = updates.apply(self.folder / name, self.digest, {})
                self.assertIn('software manager', message)
                self.assertEqual(run.call_args.args[0], ['xdg-open', str(self.folder / name)])
