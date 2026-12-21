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
        source = self.folder / 'download'
        with patch.object(sys, 'frozen', True, create=True), patch.object(sys, 'executable', str(source)), \
                patch.object(updates, 'windows_dir', return_value=self.folder), patch.object(updates.subprocess, 'run') as link:
            for windows, name in [(True, updates.WIN), (False, updates.LINUX)]:
                data = self.folder / ('Local AppData' if windows else 'Linux')
                paths = dict(LOCALAPPDATA=str(data), APPDATA=str(data), XDG_DATA_HOME=str(data))
                with self.subTest(name=name), patch.object(updates, 'WINDOWS', windows), patch.dict(updates.os.environ, paths):
                    source.write_bytes(b'first')
                    updates.install_launcher('1.3.0', {})
                    app = data / 'Resonance/Desktop' / name
                    self.assertEqual(app.read_bytes(), b'first')
                    source.write_bytes(b'new')
                    updates.install_launcher('1.4.0', {})
                    source.write_bytes(b'old')
                    updates.install_launcher('1.2.0', {})
                    self.assertEqual(app.read_bytes(), b'new')
                    if windows:
                        self.assertEqual(link.call_args.kwargs['env']['RS_EXE'], str(app))
                        self.assertNotIn(str(app), link.call_args.args[0][-1])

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

    def test_windows_handoff_keeps_paths_out_of_the_script(self):
        special = self.folder / "Team's $PC" / updates.WIN
        with patch.object(sys, 'frozen', True, create=True), patch.object(updates, 'WINDOWS', True), \
                patch.object(updates, 'windows_dir', return_value=self.folder), patch.object(updates.subprocess, 'Popen') as launch:
            updates.apply(special, self.digest, {})
            self.assertEqual(launch.call_args.kwargs['env']['RS_UPDATE_FILE'], str(special))
            self.assertEqual(launch.call_args.kwargs['env']['RS_UPDATE_HASH'], self.digest)
            self.assertNotIn(str(special), launch.call_args.args[0][-1])

    def test_package_updates_use_system_installer(self):
        for name in (updates.ARCH, updates.DEB):
            with patch.object(sys, 'frozen', True, create=True), patch.object(updates, 'package', return_value=name), \
                    patch.object(updates.subprocess, 'run') as run:
                message = updates.apply(self.folder / name, self.digest, {})
                self.assertIn('software manager', message)
                self.assertEqual(run.call_args.args[0], ['xdg-open', str(self.folder / name)])
