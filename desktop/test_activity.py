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

        def install(payload, progress, vendor):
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
            click('Continue')
            widgets(ttk.Entry)[1].insert(0, FORM['key'])
            click('Continue')
            for field, key in zip(widgets(ttk.Entry), ('tba', 'hf')):
                field.insert(0, FORM[key])
            click('Install and connect')
            wait_for('25%')
            self.assertEqual(float(widgets(ttk.Progressbar)[0]['value']), 25)
            finished.set()
            wait_for('Finish in the dashboard')
            click('View local activity')
            wait_for('Tracking robots')
            self.assertEqual(float(widgets(ttk.Progressbar)[0]['value']), 45)
            wait_for('Parallax has priority')
            click('Back to setup')
            wait_for('Set up Parallax')
            doc.update(job=None, insights=dict(state='running', at=now, model='Qwen', device='cuda',
                                               message='Choosing partners for 9068. Generating response.'))
            click('View local activity')
            wait_for('Choosing partners for 9068. Generating response.')
            wait_for('Qwen · GPU')
            self.assertFalse(widgets(ttk.Progressbar)[0].winfo_manager())

        with patch.object(tk, 'Tk', return_value=root), patch.object(root, 'mainloop', side_effect=drive), \
                patch.object(connect, 'install', side_effect=install), patch.object(connect, 'read_activity', return_value=doc):
            self.assertEqual(connect.gui(), 0)
