"""Presentation of measured installer transfers and the local runner's activity."""
from dataclasses import dataclass
import re


MODELS = {'bumper': 'Gemma bumper reader', 'speech': 'Whisper speech model', 'ranking': 'Qwen ranking model'}


def size(n):
    for unit in ('B', 'KiB', 'MiB', 'GiB'):
        if n < 1024 or unit == 'GiB':
            return f'{n:.1f} {unit}' if unit != 'B' else f'{n} B'
        n /= 1024


@dataclass(frozen=True)
class Transfer:
    label: str
    detail: str
    percent: float


def transfer(line):
    """Read only known labels and counters; never forward command output to the GUI."""
    model = re.fullmatch(r'RESONANCE_(MODEL|CACHED) (bumper|speech|ranking)', line)
    if model:
        name = MODELS[model[2]]
        if model[1] == 'CACHED':
            return Transfer(name, 'Ready on this computer', 100)
        return f'Checking the download for {name}'
    item = re.fullmatch(r'RESONANCE_DOWNLOAD (bumper|speech|ranking) (bytes|files) (\d{1,16}) (\d{1,16})', line)
    if item:
        done, total = int(item[3]), int(item[4])
        if not total or done > total:
            return None
        amounts = f'{size(done)} of {size(total)}' if item[2] == 'bytes' else f'{done} of {total} files'
        return Transfer('Downloading ' + MODELS[item[1]], amounts, min(99, 100 * done / total))
    git = re.match(r'(Receiving objects|Resolving deltas|Downloading LFS objects|Filtering content):\s*(\d{1,3})%\s*\((\d+)/(\d+)\)', line)
    if git and int(git[2]) <= 100:
        unit = 'files' if git[1] in ('Downloading LFS objects', 'Filtering content') else 'objects'
        return Transfer(git[1], f'{git[3]} of {git[4]} {unit}', int(git[2]))
    package = re.fullmatch(r'Downloading (torch|torchvision|transformers|triton|nvidia-[a-z0-9-]+) \(([\d.]+ [KMG]iB)\)', line)
    if package:
        return f'Downloading {package[1]} ({package[2]})'
    return None


def elapsed(seconds):
    minutes, sec = divmod(max(0, int(seconds)), 60)
    return f'{minutes}:{sec:02d}'


def describe(doc, now):
    """Return event, Parallax task, measured match %, AI task, and freshness. Times in ms."""
    if not isinstance(doc, dict) or not isinstance(doc.get('at'), (float, int)):
        return 'Waiting for the runner', 'Install and connect this computer first.', None, 'No activity reported.', 'Checking again automatically.'
    age = max(0, now - doc['at'])
    event = str(doc.get('event') or 'No active event')
    fresh = f'Last update: {int(age / 1000)}s ago'
    if age > 45000:
        return event, 'No recent runner updates.', None, 'Current activity unknown.', fresh
    phase, step, job = doc.get('phase'), doc.get('step'), doc.get('job')
    percent = None
    if phase in ('stopping', 'finishing', 'error'):
        current = {'stopping': 'Stopping the run', 'finishing': 'Finishing the run', 'error': 'Run failed. Check the GPU page.'}[phase]
    elif step == 'calibrate':
        current = 'Calibrating cameras or waiting for reference video'
    elif step == 'load' or phase == 'starting':
        current = 'Loading the event'
    elif doc.get('reachable') is not True:
        current = 'Waiting for Parallax to respond'
    elif isinstance(job, dict) and job:
        task = job.get('message') or job.get('status') or 'Processing video'
        current = f"{job.get('match') or 'Current match'} · {str(task)[:160]}"
        if isinstance(job.get('progress'), (float, int)) and 0 <= job['progress'] <= 1:
            percent = job['progress'] * 100
        if isinstance(job.get('startedAt'), (float, int)):
            current += ' · ' + elapsed((now - job['startedAt']) / 1000) + ' elapsed'
    elif phase == 'running':
        current = 'Watching for the next match video'
    else:
        current = 'Idle · Start an event on the GPU page.'
    if doc.get('analysed') is not None and phase == 'running':
        current += f"\n{doc['analysed']} matches analysed"
    ai = doc.get('insights') or {}
    if ai.get('state') == 'error':
        info = 'Insights failed. Check the GPU page for details.'
    elif phase != 'running' or step != 'live':
        info = 'Waiting for a live event.'
    elif job and ai.get('state') in ('waiting', 'running'):
        info = 'Parallax has priority. Insights wait for an idle GPU.'
    else:
        info = str(ai.get('message') or 'Waiting for insights.')[:220]
        if ai.get('state') == 'running' and isinstance(ai.get('at'), (float, int)):
            info += ' · ' + elapsed((now - ai['at']) / 1000) + ' elapsed'
        if ai.get('model'):
            device = 'GPU' if ai.get('device') == 'cuda' else 'CPU'
            info += f"\n{ai['model']} · {device}"
    return event, current, percent, info, fresh
