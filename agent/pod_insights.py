"""Run one insights_llm request on an already rented Parallax pod, over SSH."""
from __future__ import annotations

import ipaddress
import json
import math
import os
import re
import selectors
import shlex
import subprocess
import time
from pathlib import Path
from typing import Callable

import insights


# SSH stdin: one JSON line (helper source, request and limits), then heartbeats.
# SSH stdout: just the helper's reply or a supervisor status. The supervisor has
# its own checks: neither a dead runner nor a stalled connection can hold the GPU.
_SUPERVISOR = r'''
import http.client, importlib.util, json, os, select, signal, subprocess, sys, time


def idle():
    conn = http.client.HTTPConnection('127.0.0.1', 8004, timeout=1)
    try:
        conn.request('GET', '/api/job/active')
        response = conn.getresponse()
        return response.status == 200 and json.loads(response.read(65536))['job_id'] is None
    except Exception:
        return False
    finally:
        conn.close()


stopping = False

def stop(*args):
    global stopping
    stopping = True


def supervise():
    for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, stop)
    data = json.loads(sys.stdin.buffer.readline())
    deadline = time.monotonic() + data['timeout']
    lease = time.monotonic() + 12
    python = sys.executable
    if not all(importlib.util.find_spec(pkg) for pkg in ('torch', 'transformers')):
        python = '/workspace/frc/.venv-gemma4/bin/python'
    # No inherited model overrides, offline flags, credentials or Parallax .env.
    env = {k: os.environ[k] for k in ('HOME', 'PATH', 'LD_LIBRARY_PATH', 'CUDA_VISIBLE_DEVICES') if k in os.environ}
    env.update(RESONANCE_INSIGHTS_DOWNLOAD='1', HF_HOME='/workspace/.cache/resonance-insights',
               HF_HUB_DISABLE_IMPLICIT_TOKEN='1', HF_HUB_DISABLE_TELEMETRY='1')
    cmd = [python, '-I', '-B', '-c', data['source'], '--device', 'cuda', '--max-new-tokens', str(data['tokens'])]
    payload = json.dumps(data['request']).encode()
    child = None
    try:
        while True:
            if not idle():
                return b'{"ok":false,"reason":"busy"}'
            if select.select([0], [], [], 0)[0]:
                if not os.read(0, 4096):  # SSH sent EOF, including when the runner died
                    return b''
                lease = time.monotonic() + 12
            left = min(lease, deadline) - time.monotonic()
            if stopping or left <= 0:
                return b'{"ok":false,"reason":"timeout"}'
            if child is None:
                child = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                         stderr=subprocess.DEVNULL, start_new_session=True, env=env)
            try:
                output, _ = child.communicate(payload, timeout=min(2, left))
                return output if not child.returncode else b'{"ok":false,"reason":"error"}'
            except subprocess.TimeoutExpired:
                payload = None  # resume the same request, including any unwritten bytes
    finally:
        if child is not None and child.poll() is None:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.wait()


sys.stdout.buffer.write(supervise())
'''
_REMOTE = 'exec /workspace/frc/.venv/bin/python -I -B -c ' + shlex.quote(_SUPERVISOR)
_POLL = 2.0


def _command(member: dict, ssh_key: Path | None, checkout: Path) -> list[str]:
    host, port = member.get('ssh_host'), member.get('ssh_port', 22)
    if not isinstance(host, str) or not re.fullmatch(r'[a-zA-Z0-9.:-]{1,253}', host):
        raise RuntimeError('Invalid pod SSH host')
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        if (not re.search('[a-zA-Z]', host) or host.lower() == 'localhost' or not all(
                re.fullmatch(r'[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?', label)
                for label in host.split('.'))):
            raise RuntimeError('Invalid pod SSH host') from None
    else:
        if addr.is_loopback or addr.is_unspecified or addr.is_link_local or addr.is_multicast:
            raise RuntimeError('Invalid pod SSH host')
    if not re.fullmatch('[0-9]{1,5}', str(port)) or not 1 <= int(port) <= 65535:
        raise RuntimeError('Invalid pod SSH port')
    # Reuse the identity Parallax pinned during swarm setup. A recycled RunPod
    # address or an absent pin must not silently enroll a new host for scouting.
    pod_id = member.get("pod_id")
    if not isinstance(pod_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", pod_id):
        raise RuntimeError("Invalid pod ID")
    pin = checkout.resolve() / "deploy" / "runpod" / f".known_hosts_{pod_id}"
    if not pin.is_file():
        raise RuntimeError("Missing Parallax SSH host key for this pod")
    # OpenSSH parses -o values as config lines, even when passed via argv.
    hosts = str(pin).replace("%", "%%").replace('"', '\\"')
    argv = ['ssh', '-F', '/dev/null', '-T', '-p', str(port), '-o', 'BatchMode=yes',
            '-o', 'StrictHostKeyChecking=yes', '-o', f'UserKnownHostsFile="{hosts}"',
            '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'UpdateHostKeys=no', '-o', 'ConnectTimeout=8']
    if ssh_key is not None:
        argv += ['-i', str(ssh_key), '-o', 'IdentitiesOnly=yes']
    return argv + [f'root@{host}', _REMOTE]


def _exchange(proc: subprocess.Popen, payload: bytes, check_idle: Callable[[], None], deadline: float) -> bytes:
    # communicate() would close stdin. Keep it open and poll even when ssh
    # stalls halfway through writing a prompt larger than the pipe buffer.
    pending = memoryview(payload)
    output = bytearray()
    next_check = time.monotonic() + _POLL
    os.set_blocking(proc.stdin.fileno(), False)
    with selectors.DefaultSelector() as io:
        io.register(proc.stdin, selectors.EVENT_WRITE)
        io.register(proc.stdout, selectors.EVENT_READ)
        while True:
            now = time.monotonic()
            if now >= deadline:
                raise TimeoutError('Pod inference timed out')
            if now >= next_check:
                check_idle()
                next_check = time.monotonic() + _POLL
                if not pending:
                    pending = memoryview(b'\n')
                    io.register(proc.stdin, selectors.EVENT_WRITE)
                continue
            for key, _ in io.select(min(deadline, next_check) - now):
                if key.fileobj is proc.stdin:
                    try:
                        pending = pending[os.write(proc.stdin.fileno(), pending):]
                    except BrokenPipeError:
                        # SSH may already have a response waiting on stdout.
                        pending = memoryview(b'')
                    if not pending:
                        io.unregister(proc.stdin)
                else:
                    chunk = os.read(proc.stdout.fileno(), 65536)
                    if not chunk:
                        try:
                            code = proc.wait(timeout=max(0, min(deadline, next_check) - time.monotonic()))
                        except subprocess.TimeoutExpired:
                            continue  # check for preemption even if ssh hangs on exit
                        if code:
                            raise RuntimeError(f'Pod SSH or Python exited with code {code}')
                        return bytes(output)
                    output.extend(chunk)
                    if len(output) > 1024 * 1024:
                        raise RuntimeError('Oversized pod model response')


def _result(output: bytes) -> dict:
    # Never put raw SSH, model or parser diagnostics into a team status/log.
    try:
        result = json.loads(output)
        if isinstance(result, dict):
            if result.get('ok') is False:
                reason = result.get('reason')
                if reason == 'busy':
                    raise insights.Busy
                if reason == 'timeout':
                    raise TimeoutError('Pod inference timed out')
                if reason in ('no_gpu', 'no_vram', 'no_model', 'error'):
                    raise RuntimeError(f'Pod inference failed: {reason}')
            seconds = result.get('seconds')
            if (result.get('ok') is True and isinstance(result.get('text'), str)
                    and isinstance(result.get('model'), str) and result.get('device') == 'cuda'
                    and type(seconds) in (int, float) and math.isfinite(seconds) and seconds >= 0):
                return result
    except (ValueError, OverflowError, RecursionError):
        pass
    raise RuntimeError('Invalid pod model response')


def run_pod_llm(member: dict, ssh_key: Path | None, messages: list[dict], tokens: int,
                check_idle: Callable[[], None], timeout: float = 600, *, checkout: Path) -> dict:
    cmd = _command(member, ssh_key, checkout)
    if not math.isfinite(timeout) or timeout <= 0:
        raise TimeoutError('Pod inference timed out')
    if (type(tokens) is not int or tokens < 1 or not messages or not all(
            isinstance(m, dict) and m.get('role') in ('system', 'user') and isinstance(m.get('content'), str)
            for m in messages)):
        raise RuntimeError('Invalid pod model request')
    check_idle()
    try:
        request = {'messages': [{'role': m['role'], 'content': m['content']} for m in messages],
                   'temperature': 0.1, 'json': True}
        payload = json.dumps({'source': insights.LLM_SCRIPT.read_text(encoding='utf-8'), 'request': request,
                              'tokens': tokens, 'timeout': timeout}).encode() + b'\n'
        env = {k: os.environ[k] for k in ('PATH', 'HOME', 'SSH_AUTH_SOCK') if k in os.environ}
        with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              env=env) as proc:
            try:
                output = _exchange(proc, payload, check_idle, time.monotonic() + timeout)
            finally:
                if proc.poll() is None:
                    proc.kill()
    except TimeoutError:
        raise
    except OSError:
        raise RuntimeError('Could not run pod inference over SSH') from None
    return _result(output)
