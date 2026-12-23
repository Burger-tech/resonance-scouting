"""Real local Git histories, fake services. Never touch an installed checkout or contact GitHub."""
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

import connect

if sys.platform == 'linux':
    import fcntl
    import upgrade_parallax as update


class Package(unittest.TestCase):
    def test_both_helpers_packaged(self):
        for name in ('upgrade_runner.py', 'upgrade_parallax.py'):
            self.assertIn(name, connect.FILES)
            compile(connect.resource(name).read_bytes(), name, 'exec')


@unittest.skipUnless(sys.platform == 'linux', 'Linux user services')
class Parallax(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.target = self.home / '.local/share/resonance-runner'
        self.target.mkdir(parents=True)
        self.upstream = self.home / 'origin'
        self.repo = self.home / 'Parallax files 100% $test'
        self.patch(update, 'ORIGIN', str(self.upstream))
        self.git(self.home, 'init', '-b', 'main', self.upstream)
        self.old = self.commit('web/app.py', 'before')
        self.git(self.home, 'clone', self.upstream, self.repo)
        self.pin = self.commit('web/app.py', 'after')
        self.patch(update, 'REVISION', self.pin)
        self.unit = self.home / '.config/systemd/user/parallax-app.service'
        self.unit.parent.mkdir(parents=True)
        self.unit.write_text('ExecStart=%h/.local/share/resonance-runner/run-parallax.sh\n')
        self.app = self.target / 'run-parallax.sh'
        self.app.write_text('#!/usr/bin/env bash\ncd -- ' + shlex.quote(str(self.repo)) + ' || exit 1\n'
                            'exec .venv/bin/python -m uvicorn --app-dir web app:app --host 127.0.0.1 --port 8004\n')
        self.runner = self.target / 'run-runner.sh'
        self.runner.write_text(shlex.join(['exec', 'python3', str(self.target / 'parallax_runner.py'),
                                           '--parallax-dir', str(self.repo), '--local-gpu']))
        (self.target / 'desktop-version').write_text('2.1.7')
        self.keep = ['.env', '.venv/bin/python', 'web/uploads/camera.json', 'frc_scorer.db', 'models/robot.pt']
        for name in self.keep:
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('keep')
        self.snapshot = self.home / 'activity.json'
        self.doc = dict(at=time.time() * 1000, phase='idle', reachable=True, insights={'state': 'waiting'})
        self.snapshot.write_text(json.dumps(self.doc))
        self.responses = {'status': {'status': 'ready', 'event_key': '2026code'}, 'job/active': {'job_id': None},
                          'calibration/auto/status?event=2026code': {'running': False}}
        self.patch(update, 'api', lambda path: self.responses[path])
        self.actions = []
        self.active = {update.APP, update.RUNNER}
        self.patch(update, 'service', self.service)

    def patch(self, obj, name, value):
        p = patch.object(obj, name, value)
        p.start()
        self.addCleanup(p.stop)

    def git(self, path, *args):
        return subprocess.check_output(['git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
                                        '-c', 'commit.gpgsign=false', *args], cwd=path, text=True,
                                       env={'PATH': os.environ['PATH'], 'HOME': str(self.home)}, stderr=subprocess.PIPE).strip()

    def commit(self, name, content, repo=None):
        repo = repo or self.upstream
        (repo / name).parent.mkdir(parents=True, exist_ok=True)
        (repo / name).write_text(content)
        self.git(repo, 'add', name)
        self.git(repo, 'commit', '-m', 'test fixture')
        return self.git(repo, 'rev-parse', 'HEAD')

    def service(self, action, unit):
        if action == 'is-active':
            return unit in self.active
        self.actions.append((action, unit))
        if action == 'stop':
            self.active.remove(unit)
        else:
            self.active.add(unit)

    def run_update(self, state='current'):
        return update.upgrade(self.home, self.snapshot, state)

    def test_pinned_fast_forward_keeps_runtime_data_and_is_idempotent(self):
        self.commit('web/app.py', 'not yet approved')
        self.assertEqual(self.run_update(), 'parallax-updated')
        self.assertEqual(self.git(self.repo, 'rev-parse', 'HEAD'), self.pin)
        self.assertEqual(self.actions, [('stop', update.RUNNER), ('stop', update.APP),
                                        ('start', update.APP), ('start', update.RUNNER)])
        for name in self.keep:
            self.assertEqual((self.repo / name).read_text(), 'keep')
        self.actions.clear()
        shutil.rmtree(self.upstream)  # current pin must work offline
        self.assertEqual(self.run_update(), 'current')
        self.assertEqual(self.run_update('updated'), 'updated')
        self.assertFalse(self.actions)

    def test_custom_service_and_launcher_are_not_managed(self):
        original = self.app.read_text()
        self.app.write_text(original + 'custom command\n')
        self.assertIsNone(update.managed_checkout(self.home, self.target))
        self.app.write_text(original)
        self.unit.write_text('ExecStart=/usr/bin/custom')
        self.assertEqual(self.run_update(), 'current')
        self.assertFalse(self.actions)

    def test_amd_wsl_launcher_and_mismatched_runner(self):
        self.app.write_text(self.app.read_text().replace('exec .venv',
            'export HF_DEACTIVATE_ASYNC_LOAD="${HF_DEACTIVATE_ASYNC_LOAD:-1}"\nexec .venv'))
        self.assertEqual(update.managed_checkout(self.home, self.target), self.repo)
        self.runner.write_text(self.runner.read_text().replace('--parallax-dir', '--other'))
        self.assertIsNone(update.managed_checkout(self.home, self.target))

    @unittest.skipIf(getattr(os, 'geteuid', lambda: 0)() == 0, 'desktop user only')
    def test_isolated_packaged_entry_runs_the_runner_check_first(self):
        bundle = self.home / 'App files'
        bundle.mkdir()
        for name in connect.FILES:
            shutil.copyfile(connect.resource(name), bundle / name)
        (bundle / 'VERSION').write_text('2.1.7')
        # No runner unit -> missing. A stale Parallax service must never be touched.
        result = subprocess.run([sys.executable, '-I', bundle / 'upgrade_parallax.py'],
                                env={'HOME': str(self.home), 'PATH': ''}, capture_output=True, check=True)
        self.assertEqual(result.stdout.strip(), b'missing')

    def test_skips_inactive_custom_insights_only_and_concurrent_installs(self):
        for state in ('unmanaged', 'newer', 'missing', 'stopped', 'busy'):
            self.assertEqual(self.run_update(state), state)
        with (self.target / '.update.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertEqual(self.run_update(), 'parallax-busy')
        self.active.remove(update.APP)
        self.assertEqual(self.run_update(), 'parallax-busy')
        self.active.add(update.APP)
        self.runner.write_text(self.runner.read_text() + ' --insights-only')
        self.assertEqual(self.run_update(), 'current')
        self.assertFalse(self.actions)

    def test_stopped_runner_waits_for_start_without_a_pending_update(self):
        self.active.clear()
        self.assertEqual(self.run_update(), 'current')
        self.assertFalse(self.actions)
        self.assertNotEqual(update.git(self.repo, 'cat-file', '-e', self.pin, check=False).returncode, 0)
        self.active.update((update.APP, update.RUNNER))
        self.assertEqual(self.run_update(), 'parallax-updated')

    def test_hybrid_full_install_waits_only_for_active_work(self):
        self.doc['insightsOnly'] = True
        self.snapshot.write_text(json.dumps(dict(self.doc, insights={'state': 'running'})))
        self.assertEqual(self.run_update(), 'parallax-busy')
        self.assertFalse(self.actions)
        self.snapshot.write_text(json.dumps(self.doc))
        self.assertEqual(self.run_update(), 'parallax-updated')

    def test_busy_stale_or_malformed_activity_and_live_work_prevent_update(self):
        for fields in ({'phase': 'running'}, {'step': 'live'}, {'job': {'status': 'finalizing'}},
                       {'insights': {'state': 'running'}}, {'at': 0}, {'reachable': False}):
            self.snapshot.write_text(json.dumps(dict(self.doc, **fields)))
            self.assertEqual(self.run_update(), 'parallax-busy')
        self.snapshot.write_text('not json')
        self.assertEqual(self.run_update(), 'parallax-busy')
        self.snapshot.write_text(json.dumps(self.doc))
        for path, reply in [('job/active', {}), ('job/active', {'job_id': 'qm1'}), ('status', {}),
                            ('calibration/auto/status?event=2026code', {'running': True})]:
            with patch.dict(self.responses, {path: reply}):
                self.assertEqual(self.run_update(), 'parallax-busy')
        self.assertFalse(self.actions)
        self.assertNotEqual(update.git(self.repo, 'cat-file', '-e', self.pin, check=False).returncode, 0)

    def test_dispatch_race_resumes_runner_without_restarting_parallax(self):
        with patch.object(update, 'idle', side_effect=[True, True, False]):
            self.assertEqual(self.run_update(), 'parallax-busy')
        self.assertEqual(self.actions, [('stop', update.RUNNER), ('start', update.RUNNER)])
        self.assertEqual(self.git(self.repo, 'rev-parse', 'HEAD'), self.old)

    def test_failed_health_check_restores_checkout_before_dispatch(self):
        real = update.start_app
        def start():
            self.assertNotIn(update.RUNNER, self.active)
            if (self.repo / 'web/app.py').read_text() == 'after':
                self.service('start', update.APP)
                raise RuntimeError('failed import')
            real()
        with patch.object(update, 'start_app', start):
            self.assertEqual(self.run_update(), 'parallax-rollback')
        self.assertEqual(self.git(self.repo, 'rev-parse', 'HEAD'), self.old)
        self.assertEqual((self.repo / 'web/app.py').read_text(), 'before')
        self.assertEqual(self.active, {update.RUNNER, update.APP})
        self.assertEqual(self.actions[-1], ('start', update.RUNNER))

    def test_rejects_custom_remote_branch_local_changes_and_divergence(self):
        with patch.object(update, 'ORIGIN', str(self.home / 'other')):
            self.assertEqual(self.run_update(), 'parallax-custom')
        self.git(self.repo, 'switch', '-c', 'local')
        self.assertEqual(self.run_update(), 'parallax-custom')
        self.git(self.repo, 'switch', 'main')
        (self.repo / 'web/app.py').write_text('hand edited')
        self.assertEqual(self.run_update(), 'parallax-custom')
        self.commit('web/app.py', 'local commit', self.repo)
        self.assertEqual(self.run_update(), 'parallax-custom')
        self.assertEqual((self.repo / 'web/app.py').read_text(), 'local commit')
        self.assertFalse(self.actions)

    def test_waits_for_api_readiness_not_just_service_state(self):
        with (patch.object(update, 'api', side_effect=[{}, {'status': 'ready'}, {'job_id': None}]),
              patch.object(update.time, 'sleep') as wait):
            update.start_app()
        wait.assert_called_once_with(1)

    def test_never_downgrades_a_newer_main(self):
        with patch.object(update, 'REVISION', self.old):
            self.commit('web/app.py', 'newer', self.repo)
            self.assertEqual(self.run_update(), 'current')
            self.assertEqual((self.repo / 'web/app.py').read_text(), 'newer')
            self.snapshot.write_text(json.dumps(dict(self.doc, phase='running')))
            self.assertEqual(self.run_update('updated'), 'updated')
            self.snapshot.write_text(json.dumps(self.doc))
            (self.repo / 'web/app.py').write_text('local edit')
            self.assertEqual(self.run_update(), 'current')
        self.assertFalse(self.actions)

    def test_dependency_or_model_changes_require_manual_update(self):
        self.patch(update, 'REVISION', self.commit('models/robot.pt', 'new model'))
        self.assertEqual(self.run_update(), 'parallax-setup')
        self.assertEqual((self.repo / 'models/robot.pt').read_text(), 'keep')
        self.assertFalse(self.actions)

    def test_untracked_collision_stays_untouched(self):
        self.patch(update, 'REVISION', self.commit('web/new.py', 'incoming'))
        (self.repo / 'web/new.py').write_text('local')
        self.assertEqual(self.run_update(), 'parallax-setup')
        self.assertEqual((self.repo / 'web/new.py').read_text(), 'local')
        self.assertFalse(self.actions)

    def test_fetch_error_does_not_stop_services(self):
        shutil.rmtree(self.upstream)
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_update()
        self.assertFalse(self.actions)
