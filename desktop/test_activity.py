"""Exercise real Tk widgets with a fake installer and an offline, simulated runner."""
import io
import os
import threading
import time
import unittest
from unittest.mock import patch

import activity
import connect
from test_connect import FORM


class ProgressTests(unittest.TestCase):
    def test_transfers_are_per_stage_and_only_finished_when_cached(self):
        transfer = activity.transfer
        self.assertEqual(transfer('RESONANCE_DOWNLOAD ranking bytes 1073741824 4294967296'),
                         activity.Transfer('Downloading Qwen ranking model', '1.0 GiB of 4.0 GiB', 25))
        self.assertEqual(transfer('RESONANCE_DOWNLOAD bumper files 2 4').detail, '2 of 4 files')
        self.assertLess(transfer('RESONANCE_DOWNLOAD ranking files 4 4').percent, 100)
        self.assertEqual(transfer('RESONANCE_CACHED ranking').percent, 100)
        self.assertEqual(transfer('Downloading LFS objects:  38% (3/8), 129 MB').percent, 38)
        for bad in ['RESONANCE_DOWNLOAD speech bytes 3 0', 'RESONANCE_DOWNLOAD secret files 0 5', 'rsa_example']:
            self.assertIsNone(transfer(bad))

    @patch.object(connect, 'WINDOWS', False)
    def test_install_reads_carriage_returns_and_does_not_forward_raw_logs(self):
        with patch('connect.subprocess.Popen') as popen:
            child = popen.return_value.__enter__.return_value
            child.stdout = io.BytesIO(b'Receiving objects: 10% (1/10)\rReceiving objects: 100% (10/10)\r\n'
                                      b'RESONANCE_DOWNLOAD ranking bytes 500 1000\nRESONANCE_CACHED ranking\n'
                                      b'private-data\nRESONANCE_SETUP_OK\n')
            child.wait.return_value = 0
            steps = []
            connect.install(connect.form_bytes(FORM, True), steps.append, 'nvidia')
            self.assertEqual([s.percent for s in steps], [10, 100, 50, 100])
            self.assertNotIn('private-data', str(steps))

    def test_idle_insights_are_visible_with_fresh_gpu_cpu_memory_and_disk(self):
        doc = dict(at=99000, sampledAt=90000, phase='idle', reachable=True, event='2026test',
                   metrics=dict(gpus=[dict(name='RX 7800 XT', util=0, memUsedMb=2048, memTotalMb=16384)],
                                cpu=dict(util=23), memory=dict(usedMb=7680, totalMb=32768), disk=dict(usedGb=52, totalGb=500)),
                   insights=dict(state='running', message='Ranking teams.', model='Qwen', device='cuda', at=91000))
        self.assertIn('Ranking teams. · 0:09 elapsed', activity.describe(doc, 100000)[3])
        gpu, readings, sample = activity.performance(doc, 100000)
        self.assertEqual(gpu, 'RX 7800 XT')
        self.assertEqual(readings, (('0%', ''), ('2.0 GiB', 'of 16.0 GiB'), ('23%', ''), ('7.5 GiB', 'of 32.0 GiB')))
        self.assertIn('52.0 / 500.0 GB', sample)
        self.assertEqual(activity.performance(doc, 140000)[1], (('—', ''),) * 4)
        doc['insights'] = dict(state='skipped', message='Inputs unchanged.', nextAt=220000)
        self.assertIn('Next check in 2:00', activity.describe(doc, 100000)[3])
        doc['insights'] = dict(state='error', reason='no_vram')
        self.assertIn('VRAM', activity.describe(doc, 100000)[3])

    def test_status_distinguishes_unchanged_inputs_from_a_lost_connection(self):
        ai = dict(state='skipped', message='Inputs unchanged.', nextAt=770000,
                  lastResult=dict(at=10000, ranked=48, picks=16))
        doc = dict(at=709000, sampledAt=704000, phase='idle', insightsOnly=True, reachable=True, insights=ai)
        _, _, _, info, fresh = activity.describe(doc, 710000)
        self.assertIn('Up to date', info)
        self.assertIn('Next check in 1:00', info)
        self.assertIn('48 ranked · 16 picks · 11 min ago', fresh)
        self.assertIn('team database', activity.describe(dict(doc, sampledAt=None), 710000)[3])
        self.assertNotIn('Up to date', activity.describe(doc, 800000)[3])

    def test_job_and_insights_are_distinct_and_expire(self):
        doc = dict(at=100000, event='2026test', phase='running', step='live', reachable=True,
                   job=dict(match='qm4', message='Tracking robots', progress=0.45, startedAt=35000),
                   insights=dict(state='running', at=90000, message='Choosing partners for 9068.', model='Qwen', device='cuda'))
        event, task, pct, ai, _ = activity.describe(doc, 100000)
        self.assertEqual((event, pct), ('2026test', 45))
        self.assertIn('qm4 · Tracking robots · 1:05 elapsed', task)
        self.assertIn('priority', ai)
        doc['job'] = None
        _, _, pct, ai, _ = activity.describe(doc, 100000)
        self.assertIsNone(pct)
        self.assertIn('Choosing partners for 9068. · 0:10 elapsed', ai)
        self.assertIn('Qwen · GPU', ai)
        self.assertIn('unknown', activity.describe(doc, 150000)[3])
        self.assertIn('Calibrating', activity.describe(dict(doc, step='calibrate'), 100000)[1])


@unittest.skipUnless(os.getenv('DISPLAY') or connect.WINDOWS, 'Needs an X display or Windows')
class WizardTests(unittest.TestCase):
    def test_measured_transfer_and_activity_in_real_widgets(self):
        import tkinter as tk
        from tkinter import ttk
        root = tk.Tk()
        self.addCleanup(root.destroy)
        finished = threading.Event()
        self.addCleanup(finished.set)
        now = int(time.time() * 1000)
        doc = dict(at=now, event='2026test', phase='running', step='live', reachable=True,
                   job=dict(match='qm4', message='Tracking robots', progress=0.45), insights=dict(state='waiting'))

        def install(payload, progress, vendor, **options):
            self.assertTrue(options['insights_only'])
            self.assertEqual(payload.split(b'\0')[7:10], [b'', b'', b''])
            progress(activity.transfer('RESONANCE_DOWNLOAD ranking bytes 1000 4000'))
            if not finished.wait(8):
                raise AssertionError('GUI did not acknowledge download progress')

        def widgets(cls):
            return [widget for frame in root.winfo_children() for widget in frame.winfo_children() if isinstance(widget, cls)]

        def click(name):
            next(b for b in widgets(ttk.Button) if b.cget('text') == name).invoke()
            root.update()

        def wait_for(text):
            end = time.monotonic() + 4
            while time.monotonic() < end:
                root.update()
                labels = [w.cget('text') for w in widgets(ttk.Label)]
                if any(text in label for label in labels):
                    return
                time.sleep(0.01)
            self.fail(f'{text!r} not in {labels}')

        def drive():
            root.update()
            with patch.object(connect.updates, 'latest', return_value=None) as latest:
                click('Check for updates')
                wait_for('You have the latest version')
                latest.assert_called_once()
            click('Back to setup')
            click('Continue')
            wait_for('Choose your folders')
            click('Continue')
            widgets(ttk.Entry)[1].insert(0, FORM['key'])
            click('Continue')
            for field, key in zip(widgets(ttk.Entry), ('tba', 'hf')):
                field.insert(0, FORM[key])
            click('Install and connect')
            wait_for('25%')
            self.assertTrue(any('Cancel' in b.cget('text') for b in widgets(ttk.Button)))
            self.assertEqual(float(widgets(ttk.Progressbar)[0]['value']), 25)
            finished.set()
            wait_for('Finish in the dashboard')
            click('Performance dashboard')
            wait_for('Tracking robots')
            self.assertEqual(float(widgets(ttk.Progressbar)[0]['value']), 45)
            wait_for('Parallax has priority')
            click('Back to setup')
            wait_for('What should this PC run?')
            doc.update(job=None, insights=dict(state='running', at=now, model='Qwen', device='cuda',
                                               message='Choosing partners for 9068. Generating response.'))
            click('Performance dashboard')
            wait_for('Choosing partners for 9068. Generating response.')
            wait_for('Qwen · GPU')
            self.assertFalse(widgets(ttk.Progressbar)[0].winfo_manager())

        with patch.object(tk, 'Tk', return_value=root), patch.object(root, 'mainloop', side_effect=drive), \
                patch.object(connect, 'install', side_effect=install), patch.object(connect, 'read_activity', return_value=doc):
            self.assertEqual(connect.gui(), 0)

    def test_history_hover_keyboard_gaps_table_and_expiry(self):
        import tkinter as tk
        from history import UsageHistory, readings
        root = tk.Tk()
        self.addCleanup(root.destroy)
        root.geometry('620x340')
        chart = UsageHistory(root, ('GPU', 'VRAM', 'CPU', 'RAM'), 'Arial', '#131417', '#30323a', '#f3f4f5', '#9ca2af')
        rows = readings({'samples': [[1, 70, 500, 99, 50], [660000, 0, 1024, None, 1024],
                                      [675000, 40, 2048, 25, 512], [690000, None, 2048, 10, 0],
                                      [750000, 71, 2048, 20, 10], [750000, 81, 3000, 50, 50],
                                      [780000, 20, 4096, 42, 66], [800000, 0, 0, 0, 0]]}, 780000)
        self.assertEqual(len(rows), 5)
        self.assertEqual(rows[0][1:], (0, 1, None, 1))
        chart.update([('—', '')] * 4, rows, 780000, 15)
        root.update()
        self.assertEqual(len(chart.plot.find_withtag('endpoint')), 3)
        chart.plot.event_generate('<Motion>', x=int(chart.x(675000)), y=25)
        root.update()
        self.assertIn('40%', chart.caption.cget('text'))
        chart.step(-1)
        self.assertIn('0%', chart.caption.cget('text'))
        chart.select(1)
        chart.step(0)
        self.assertIn('4.0 GiB', chart.caption.cget('text'))
        chart.toggle.invoke()
        self.assertEqual(chart.grid.get_children()[0], '780000')
        self.assertEqual(chart.grid.set('690000', 'GPU'), '—')
        chart.update([('—', '')] * 4, [], 1400000, 15)
        self.assertFalse(chart.grid.get_children())
        chart.toggle.invoke()
        self.assertFalse(chart.plot.find_withtag('endpoint'))

    def test_packaged_app_opens_dashboard_and_upgrades_without_pairing(self):
        import tkinter as tk
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from shutil import copyfile
        root = tk.Tk()
        self.addCleanup(root.destroy)
        now = int(time.time() * 1000)
        doc = dict(at=now, sampledAt=now, phase='idle', reachable=True, metrics=dict(gpus=[dict(util=71, name='Radeon')]),
                   insights=dict(state='running', message='Ranking 20 teams.'))

        def labels(parent):
            for child in parent.winfo_children():
                if 'text' in child.keys():
                    yield child.cget('text')
                yield from labels(child)

        def drive():
            end = time.monotonic() + 4
            while time.monotonic() < end:
                root.update()
                strings = list(labels(root))
                if '71%' in strings:
                    self.assertIn('Radeon', strings)
                    self.assertTrue(any('Ranking 20' in value for value in strings))
                    self.assertIn('Back to setup', strings)
                    return
                time.sleep(0.01)
            self.fail(str(strings))

        with TemporaryDirectory() as tmp:
            bundle = Path(tmp)
            (bundle / 'VERSION').write_text('1.3.0')
            copyfile(connect.ROOT.parent / 'web/public/apple-touch-icon.png', bundle / 'apple-touch-icon.png')
            with patch.object(tk, 'Tk', return_value=root), patch.object(root, 'mainloop', side_effect=drive), \
                    patch.object(connect, 'ROOT', bundle), patch.object(connect.sys, 'frozen', True, create=True), \
                    patch.object(connect, 'WINDOWS', True), patch.object(connect, 'installed_distro_dir', return_value=bundle), \
                    patch.object(connect, 'upgrade_local', return_value='updated') as upgrade, \
                    patch.object(connect.updates, 'install_launcher') as launcher, patch.object(connect, 'install') as install, \
                    patch.object(connect, 'read_activity', return_value=doc):
                self.assertEqual(connect.gui(), 0)
                upgrade.assert_called_once()
                launcher.assert_called_once()
                install.assert_not_called()

    def test_windows_drive_picker_and_confirmed_move_without_reinstall(self):
        import tkinter as tk
        from tkinter import ttk
        from pathlib import Path
        from tempfile import TemporaryDirectory

        def widgets(parent, kind):
            for child in parent.winfo_children():
                if isinstance(child, kind):
                    yield child
                yield from widgets(child, kind)

        def click(name):
            next(b for b in widgets(root, ttk.Button) if b.cget('text') == name).invoke()
            root.update()

        def choose_drive():
            menu = next(widgets(root, tk.Menu))
            self.assertIn('120.0 GiB free', menu.entrycget(1, 'label'))
            menu.invoke(1)
            root.update()
            self.assertEqual(next(widgets(root, ttk.Entry)).get(), str(target))

        def move(old, new, env, progress):
            progress('Moving the WSL disk…')
            active.set()
            release.wait(4)
            registered.return_value = new
            return ''

        def drive():
            root.update()
            if not source:
                click('Continue')
                choose_drive()
                click('Continue')
                self.assertTrue(any(w.cget('text') == 'Connect to your team' for w in widgets(root, ttk.Label)))
                relocate.assert_not_called()
                return
            click('Continue')
            choose_drive()
            click('Continue')
            self.assertTrue(any(w.cget('text') == 'Connect to your team' for w in widgets(root, ttk.Label)))
            relocate.assert_not_called()
            click('Back')
            click('Back')
            click('Move WSL disk')
            choose_drive()
            click('Move disk')
            relocate.assert_not_called()  # confirmation declined
            click('Move disk')
            self.assertTrue(active.wait(2))
            self.assertEqual(relocate.call_args.args[:2], (source, target))
            root.tk.call(root.protocol('WM_DELETE_WINDOW'))
            info.assert_called_once()
            release.set()
            end = time.monotonic() + 4
            while time.monotonic() < end:
                root.update()
                if any(w.cget('text') == 'WSL disk moved' for w in widgets(root, ttk.Label)):
                    break
                time.sleep(0.01)
            else:
                self.fail('Move did not finish')
            click('Back')
            click('Continue')
            self.assertTrue(any(str(target) in w.cget('text') for w in widgets(root, ttk.Label)))

        with TemporaryDirectory() as tmp:
            first, second = Path(tmp) / 'C', Path(tmp) / 'D'
            target = second / 'Resonance' / 'WSL'
            active, release = threading.Event(), threading.Event()
            for source in (None, first / 'Original'):
                root = tk.Tk()
                try:
                    with self.subTest(source=source), patch.object(connect, 'WINDOWS', True), \
                            patch.object(connect, 'installed_distro_dir', return_value=source) as registered, \
                            patch.object(connect, 'windows_drives', return_value=[(first, 1024), (second, 120 * 2**30)]), \
                            patch.object(connect.Folders, 'load', return_value=connect.Folders(str(first / 'Default'))), \
                            patch.object(tk, 'Tk', return_value=root), patch.object(root, 'mainloop', side_effect=drive), \
                            patch('tkinter.messagebox.askyesno', side_effect=[False, True]), \
                            patch('tkinter.messagebox.showinfo') as info, patch('tkinter.messagebox.showerror') as error, \
                            patch.object(connect, 'move_wsl_disk', side_effect=move) as relocate, \
                            patch.object(connect, 'install') as install:
                        self.assertEqual(connect.gui(), 0)
                        error.assert_not_called()
                        install.assert_not_called()
                finally:
                    root.destroy()

    def test_confirmed_windows_cancel_stops_the_installer_before_terminating_wsl(self):
        import tkinter as tk
        from tkinter import ttk
        from pathlib import Path
        from tempfile import TemporaryDirectory
        root = tk.Tk()
        self.addCleanup(root.destroy)
        calls = []
        started = threading.Event()

        def install(payload, progress, vendor, *, session, **kw):
            session.distro = 'Resonance-GPU-0123456789ab'
            started.set()
            session.cancelled.wait(5)
            calls.append('installer finished')
            session.check()

        def click(name):
            next(b for frame in root.winfo_children() for b in frame.winfo_children()
                 if isinstance(b, ttk.Button) and b.cget('text') == name).invoke()
            root.update()

        def fill(*keys):
            entries = [w for frame in root.winfo_children() for w in frame.winfo_children() if isinstance(w, ttk.Entry)]
            for field, key in zip(entries, keys):
                if key:
                    field.insert(0, FORM[key])

        def drive():
            click('Continue')
            click('Continue')
            fill(None, 'key')
            click('Continue')
            fill('tba', 'hf')
            click('Install and connect')
            self.assertTrue(started.wait(2))
            click('Cancel & stop WSL')
            self.assertEqual(calls, [])  # declined
            click('Cancel & stop WSL')
            deadline = time.monotonic() + 5
            while not destroy.called and time.monotonic() < deadline:
                root.update()
                time.sleep(0.01)
            destroy.assert_called_once()
            self.assertEqual(calls, ['installer finished', 'terminate'])

        with TemporaryDirectory() as tmp, patch.object(connect, 'WINDOWS', True), \
                patch.object(connect, 'installed_distro_dir', return_value=None), \
                patch.object(connect.Folders, 'load', return_value=connect.Folders(str(Path(tmp) / 'install'))), \
                patch.object(tk, 'Tk', return_value=root), patch.object(root, 'mainloop', side_effect=drive), \
                patch.object(root, 'destroy') as destroy, patch('tkinter.messagebox.askyesno', side_effect=[False, True]), \
                patch.object(connect, 'install', side_effect=install), \
                patch.object(connect, 'stop_wsl', side_effect=lambda env, distro: calls.append('terminate')) as stop:
            self.assertEqual(connect.gui(), 0)
            self.assertEqual(stop.call_args.args[1], 'Resonance-GPU-0123456789ab')
