"""Installer output and runner status, as people read them."""
import io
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
        with patch.object(activity, 'WINDOWS', True):  # WSL reports a made-up size
            self.assertIn('Disk 52.0 GB used', activity.performance(doc, 100000)[2])
        with patch.object(activity, 'WINDOWS', False):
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
        down = dict(doc, reachable=False, parallaxError="can't reach 127.0.0.1:8004: timed out\nmore")
        self.assertEqual(activity.describe(down, 100000)[1],
                         "Waiting for Parallax to respond · can't reach 127.0.0.1:8004: timed out")
        self.assertEqual(activity.describe(dict(down, parallaxError=None), 100000)[1], 'Waiting for Parallax to respond')

    def test_a_clock_slightly_ahead_is_still_fresh(self):
        doc = dict(at=100600, sampledAt=100600, phase='idle', reachable=True, insights=dict(state='waiting'), metrics={})
        self.assertEqual(activity.runner_state(doc, 100000)[0], 'Ready')
        self.assertIn('Runner update: 0s ago', activity.describe(doc, 100000)[4])
        self.assertIn('Sampled 0s ago', activity.performance(doc, 100000)[2])
        self.assertEqual(activity.runner_state(doc, 90000)[0], 'Not reporting')
        self.assertIn('clock', activity.describe(doc, 90000)[4])

    def test_state_pill_and_when_an_upgrade_may_interrupt(self):
        doc = dict(at=100000, sampledAt=100000, phase='idle', reachable=True, insights=dict(state='waiting'))
        cases = [(None, 'Stopped'), (dict(doc, at=1000), 'Not reporting'), (doc, 'Ready'), (dict(doc, sampledAt=None), 'Can’t reach your team'),
                 (dict(doc, phase='running', job={}), 'Working on video'), (dict(doc, insights=dict(state='running')), 'Ranking teams'),
                 (dict(doc, insights=dict(state='error')), 'Needs attention'), (dict(doc, insights=dict(state='ok', covering='chatgpt')), 'Covering for your AI account')]
        for value, word in cases:
            with self.subTest(word):
                self.assertEqual(activity.runner_state(value, 101000)[0], word)
        self.assertTrue(activity.is_idle(doc))
        self.assertTrue(activity.is_idle(dict(doc, sampledAt=None, reachable=None)))  # a revoked key
        self.assertFalse(activity.is_idle(dict(doc, sampledAt=None, reachable=None, phase='error')))
        for busy in (None, dict(doc, phase='running'), dict(doc, job=dict(match='qm1')), dict(doc, insights=dict(state='running'))):
            self.assertFalse(activity.is_idle(busy))
