"""No SSH, network, GPU, model packages or real helper execution in these tests."""
import json
import os
import shlex
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import insights
import pod_insights as pod


POD = {"ssh_host": "1.2.3.4", "ssh_port": 22001, "pod_id": "pod-a", "token": "member-secret"}
KEY = Path("/some path/key")
PRIVATE = "private '$(not-a-command)'\n\"☃"
MESSAGES = [{"role": "user", "content": PRIVATE, "extra": "not-for-model"}]
OK = {"ok": True, "device": "cuda", "model": "Qwen/Qwen2.5-3B-Instruct", "seconds": 1.5, "text": "{}"}
POPEN = subprocess.Popen


# Run the actual supervisor under the test interpreter, with fake loopback
# responses and a fake GPU environment. No server or model imports needed.
FAKE_POD = '''
import http.client, importlib.util, os
class Parallax:
    def __init__(self, host, port, timeout):
        assert (host, port) == ('127.0.0.1', 8004)
    def request(self, method, path):
        assert (method, path) == ('GET', '/api/job/active')
    def getresponse(self):
        self.status, self.body = replies.pop(0) if len(replies) > 1 else replies[0]
        return self
    def read(self, size):
        return self.body
    def close(self):
        pass
http.client.HTTPConnection = Parallax
importlib.util.find_spec = lambda name: True
os.environ.update(RESONANCE_INSIGHTS_MODEL='wrong', HF_TOKEN='pod-secret', HF_HUB_OFFLINE='1')
'''
IDLE = (200, b'{"job_id":null}')
BUSY = (200, b'{"job_id":"parallax"}')


def supervisor(replies):
    return [sys.executable, "-I", "-B", "-c", FAKE_POD + f"replies = {replies!r}\n" + pod._SUPERVISOR]


class Transport(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.checkout = Path(folder.name) / "team 9068"
        self.pin = self.checkout / "deploy/runpod/.known_hosts_pod-a"
        self.pin.parent.mkdir(parents=True)
        self.pin.touch()
        ssh = patch.object(pod.subprocess, "Popen")
        self.ssh = ssh.start()
        self.addCleanup(ssh.stop)
        self.ssh.side_effect = self.launch
        self.idle = Mock()
        self.replies = [IDLE]
        self.cmd = None

    def launch(self, argv, **kwargs):
        self.argv, self.kwargs = argv, kwargs
        if self.cmd is None:
            self.assertIsInstance(insights.LLM_SCRIPT, Mock, "never send the real helper to a test supervisor")
        self.proc = POPEN(self.cmd or supervisor(self.replies), **kwargs)
        return self.proc

    def run_request(self, timeout=5, messages=MESSAGES):
        return pod.run_pod_llm(POD, KEY, messages, 321, self.idle, timeout, checkout=self.checkout)

    def test_protocol_and_private_payload(self):
        # Inspect the SSH input without interpreting the real helper source.
        self.cmd = [sys.executable, "-I", "-c", '''
import json, sys
line = sys.stdin.buffer.readline()
print(json.dumps(dict(ok=True, device='cuda', model='test', seconds=0, text=line.decode())))
''']
        with patch.dict(os.environ, RESONANCE_COUCH_PASSWORD="db-secret", HF_TOKEN="hf-secret",
                        RESONANCE_AGENT_KEY="agent-secret", RUNPOD_API="pod-key"):
            result = self.run_request()
        self.assertEqual(self.argv[0], "ssh")
        self.assertEqual(self.argv[-2], "root@1.2.3.4")
        self.assertEqual(self.argv[self.argv.index("-p") + 1], "22001")
        self.assertEqual(self.argv[self.argv.index("-i") + 1], str(KEY))
        self.assertIn("BatchMode=yes", self.argv)
        self.assertEqual(shlex.split(self.argv[-1]),
                         ["exec", "/workspace/frc/.venv/bin/python", "-I", "-B", "-c", pod._SUPERVISOR])
        self.assertEqual(self.kwargs["stderr"], subprocess.DEVNULL)
        self.assertLessEqual(set(self.kwargs["env"]), {"HOME", "PATH", "SSH_AUTH_SOCK"})
        self.assertNotIn("private", str(self.argv))
        self.assertEqual(json.loads(result["text"]), {
            "request": {"messages": [{"role": "user", "content": PRIVATE}], "temperature": 0.1, "json": True},
            "tokens": 321, "timeout": 5, "source": insights.LLM_SCRIPT.read_text(encoding="utf-8")})
        self.assertEqual(self.proc.returncode, 0)

    def test_supervised_cuda_cli_large_request(self):
        helper = '''
import json, os, sys
assert sys.argv[1:] == ['--device', 'cuda', '--max-new-tokens', '321']
assert os.environ['RESONANCE_INSIGHTS_DOWNLOAD'] == '1'
assert os.environ['HF_HOME'].startswith('/workspace/')
assert os.environ['HF_HUB_DISABLE_IMPLICIT_TOKEN'] == '1'
assert not {'HF_TOKEN', 'HF_HUB_OFFLINE', 'RESONANCE_INSIGHTS_MODEL'}.intersection(os.environ)
request = json.load(sys.stdin)
assert request['messages'][0]['content'] == 'p' * 200000
assert request['temperature'] == 0.1 and request['json'] is True
'''
        with patch.object(insights, "LLM_SCRIPT") as script:
            script.read_text.return_value = helper + f"print({json.dumps(OK)!r})"
            self.assertEqual(self.run_request(messages=[{"role": "user", "content": "p" * 200000}]), OK)

    def test_invalid_endpoints_never_launch(self):
        for host in (None, "", "-oProxyCommand=bad", "a b", "a@b", "bad;touch", "foo\n", "127.0.0.1", "999.1.2.3"):
            with self.subTest(host=host), self.assertRaises(RuntimeError):
                pod.run_pod_llm(dict(POD, ssh_host=host), KEY, MESSAGES, 1, self.idle, checkout=self.checkout)
        for port in (0, -1, 65536, True, "22 -v", "", None):
            with self.subTest(port=port), self.assertRaises(RuntimeError):
                pod.run_pod_llm(dict(POD, ssh_port=port), None, MESSAGES, 1, self.idle, checkout=self.checkout)
        self.ssh.assert_not_called()
        argv = pod._command({"ssh_host": "gpu.example.org", "pod_id": "pod-a"}, None, self.checkout)
        self.assertEqual(argv[argv.index("-p") + 1], "22")
        self.assertNotIn("-i", argv)

    def test_only_the_host_pinned_for_this_pod_and_workspace_can_receive_data(self):
        argv = pod._command(POD, KEY, self.checkout)
        self.assertIn('StrictHostKeyChecking=yes', argv)
        self.assertIn(f'UserKnownHostsFile="{self.pin.resolve()}"', argv)
        self.assertIn('GlobalKnownHostsFile=/dev/null', argv)
        for member in (dict(POD, pod_id="other-pod"), dict(POD, pod_id="../../pod-a")):
            with self.assertRaises(RuntimeError):
                pod.run_pod_llm(member, KEY, MESSAGES, 1, self.idle, checkout=self.checkout)
        self.ssh.assert_not_called()

    def test_heartbeats_continue_after_upload(self):
        self.cmd = [sys.executable, "-I", "-c", f'''
import sys
sys.stdin.buffer.readline()
assert sys.stdin.buffer.readline() == b'\\n'
assert sys.stdin.buffer.readline() == b'\\n'
print({json.dumps(OK)!r})
''']
        with patch.object(pod, "_POLL", 0.05):
            self.assertEqual(self.run_request(), OK)
        self.assertGreaterEqual(self.idle.call_count, 3)

    def test_invalid_request_never_sent(self):
        with self.assertRaises(RuntimeError):
            self.run_request(messages=[{"role": "user", "content": {"secret": "x"}}])
        self.ssh.assert_not_called()

    def test_preempted_before_ssh(self):
        self.idle.side_effect = insights.Busy
        with self.assertRaises(insights.Busy):
            self.run_request()
        self.ssh.assert_not_called()

    def test_cancel_or_timeout_during_stalled_upload_reaps_ssh(self):
        self.cmd = [sys.executable, "-I", "-c", "import time; time.sleep(10)"]
        self.idle.side_effect = [None, insights.Busy]
        with patch.object(pod, "_POLL", 0.05), self.assertRaises(insights.Busy):
            self.run_request(messages=[{"role": "user", "content": "x" * 500000}])
        self.assertIsNotNone(self.proc.returncode)
        self.idle.side_effect = None
        with self.assertRaises(TimeoutError):
            self.run_request(timeout=0.05)
        self.assertIsNotNone(self.proc.returncode)

    def test_ssh_and_protocol_failures_are_private(self):
        for code in (0, 255):
            self.cmd = [sys.executable, "-I", "-c", f"import sys; print({PRIVATE!r}); print({PRIVATE!r}, file=sys.stderr); sys.exit({code})"]
            with self.assertRaises(RuntimeError) as error:
                self.run_request()
            self.assertNotIn("private", str(error.exception))
        self.ssh.side_effect = OSError(PRIVATE)
        with self.assertRaises(RuntimeError) as error:
            self.run_request()
        self.assertNotIn("private", str(error.exception))

    def test_invalid_helper_output(self):
        for output in (None, [], {}, dict(OK, ok=1), dict(OK, text=None), dict(OK, model=1),
                       dict(OK, device="cpu"), dict(OK, seconds=True), dict(OK, seconds=float("inf")),
                       dict(OK, seconds=-1), dict(OK, seconds=float("nan"))):
            with self.subTest(output=output), self.assertRaises(RuntimeError):
                pod._result(json.dumps(output).encode())
        for reason in ("no_gpu", "no_vram", "no_model", "error"):
            with self.assertRaisesRegex(RuntimeError, reason) as error:
                pod._result(json.dumps({"ok": False, "reason": reason, "message": PRIVATE}).encode())
            self.assertNotIn("private", str(error.exception))
        with self.assertRaises(TimeoutError):
            pod._result(b'{"ok":false,"reason":"timeout"}')

    def test_pod_fails_closed_before_start(self):
        for reply in (BUSY, (500, IDLE[1]), (200, b'{}'), (200, b'bad'), (200, b'{"job_id":""}')):
            self.replies = [reply]
            with self.subTest(reply=reply), patch.object(insights, "LLM_SCRIPT") as script:
                script.read_text.return_value = "raise AssertionError('must not run')"
                with self.assertRaises(insights.Busy):
                    self.run_request()


class RemoteCleanup(unittest.TestCase):
    def test_busy_disconnect_signal_and_timeout_kill_and_reap_child(self):
        # Announce the real child's PID and shorten the poll interval without
        # changing the supervisor. Verify the OS process is actually gone.
        trace = '''
import subprocess
class Traced(subprocess.Popen):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        print(self.pid, flush=True)
    def communicate(self, payload, timeout):
        return super().communicate(payload, timeout=min(0.1, timeout))
subprocess.Popen = Traced
'''
        for cause in ("busy", "disconnect", "terminate", "timeout"):
            with self.subTest(cause=cause):
                cmd = supervisor([IDLE, BUSY] if cause == "busy" else [IDLE])
                cmd[-1] = trace + cmd[-1]
                data = {"request": {}, "tokens": 1, "timeout": 0.3 if cause == "timeout" else 4,
                        "source": "import time; time.sleep(8)"}
                with POPEN(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
                    proc.stdin.write(json.dumps(data).encode() + b"\n")
                    proc.stdin.flush()
                    pid = int(proc.stdout.readline())
                    if cause == "disconnect":
                        proc.stdin.close()
                    elif cause == "terminate":
                        proc.terminate()
                    self.assertEqual(proc.wait(timeout=3), 0)
                    output = proc.stdout.read()
                    if cause == "disconnect":
                        self.assertEqual(output, b"")
                    else:
                        reason = "busy" if cause == "busy" else "timeout"
                        self.assertEqual(json.loads(output), {"ok": False, "reason": reason})
                    with self.assertRaises(ProcessLookupError):
                        os.kill(pid, 0)


if __name__ == "__main__":
    unittest.main()
