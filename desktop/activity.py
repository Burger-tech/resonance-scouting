"""Presentation of measured installer transfers and the local runner's activity."""
from dataclasses import dataclass
import re

from runtime import WINDOWS


# WSL's clock can run slightly ahead of Windows', so a fresh time may be in the future.
CLOCK_AHEAD, STALE = 5000, 45000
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


def is_fresh(at, now):
    return -CLOCK_AHEAD <= now - at <= STALE


def elapsed(seconds):
    minutes, sec = divmod(max(0, int(seconds)), 60)
    return f'{minutes}:{sec:02d}'


def performance(doc, now):
    """Current snapshot only. Missing counters and stale samples are not zeroes."""
    missing = ('—', '')
    empty = ('Waiting for usage readings', (missing,) * 4, '')
    if not isinstance(doc, dict):
        return empty
    sampled = doc.get('sampledAt')
    if not isinstance(sampled, (int, float)) or not is_fresh(sampled, now):
        return empty
    metrics = doc.get('metrics') or {}
    cards = metrics.get('gpus') or []

    def valid(n):
        return type(n) in (int, float) and 0 <= n < float('inf')

    def percent(value):
        return f'{value:.0f}%' if valid(value) and value <= 100 else '—'

    def capacity(used, total):
        main = f'{used / 1024:.1f} GiB' if valid(used) else '—'
        detail = f'of {total / 1024:.1f} GiB' if valid(total) and total > 0 else ''
        return main, detail

    gpu = max(cards, key=lambda g: g['util'] if valid(g.get('util')) else -1, default={})
    name = str(gpu.get('name') or 'GPU readings unavailable')[:64]
    if len(cards) > 1:
        name += ' · busiest GPU'
    cpu = metrics.get('cpu') or {}
    ram = metrics.get('memory') or {}
    disk = metrics.get('disk') or {}
    aux = []
    if valid(gpu.get('tempC')):
        aux.append(f"{gpu['tempC']:.0f} °C")
    if valid(gpu.get('powerW')):
        aux.append(f"{gpu['powerW']:.0f} W")
    tiles = ((percent(gpu.get('util')), ' · '.join(aux)), capacity(gpu.get('memUsedMb'), gpu.get('memTotalMb')),
             (percent(cpu.get('util')), ''), capacity(ram.get('usedMb'), ram.get('totalMb')))
    details = [f'Sampled {int(max(0, now - sampled) / 1000)}s ago']
    if valid(disk.get('usedGb')) and valid(disk.get('totalGb')):
        # A WSL disk claims it can grow to 1 TB, whatever the real drive has left.
        details.append(f"Disk {disk['usedGb']:.1f}" + (' GB used' if WINDOWS else f" / {disk['totalGb']:.1f} GB"))
    return name, tiles, '   ·   '.join(details)


def describe(doc, now):
    """Return event, Parallax task, measured match %, AI task, and freshness. Times in ms."""
    if not isinstance(doc, dict) or not isinstance(doc.get('at'), (float, int)):
        return 'Waiting for the runner', 'Install and connect this computer first.', None, 'No activity reported.', 'Checking again automatically.'
    age = now - doc['at']
    event = str(doc.get('event') or 'No active event')
    fresh = f'Runner update: {int(max(0, age) / 1000)}s ago' if age >= -CLOCK_AHEAD else 'Check the computer clock.'
    if not is_fresh(doc['at'], now):
        return event, 'No recent runner updates.', None, 'Current activity unknown. Check that the runner is running.', fresh
    if 'sampledAt' in doc and doc['sampledAt'] is None:
        return event, 'No fresh team heartbeat.', None, 'Waiting for the team database. Check your connection and agent key.', fresh
    phase, step, job = doc.get('phase'), doc.get('step'), doc.get('job')
    percent = None
    if phase in ('stopping', 'finishing', 'error'):
        current = {'stopping': 'Stopping the run', 'finishing': 'Finishing the run', 'error': 'Run failed. Check the AI page.'}[phase]
    elif step == 'calibrate':
        current = 'Calibrating cameras or waiting for reference video'
    elif step == 'load' or phase == 'starting':
        current = 'Loading the event'
    elif doc.get('insightsOnly') and phase == 'idle' and not job:
        current = 'Local AI only · Run video analysis on RunPod.'
    elif doc.get('reachable') is not True:
        current = 'Waiting for Parallax to respond'
        why = doc.get('parallaxError')
        if isinstance(why, str) and why.strip():
            current += f" · {why.strip().splitlines()[0][:160]}"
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
        current = 'Idle · No video processing.'
    if doc.get('analysed') is not None and phase == 'running':
        current += f"\n{doc['analysed']} matches analysed"
    ai = doc.get('insights') or {}
    if ai.get('state') == 'error':
        info = {'no_gpu': 'PyTorch cannot access the GPU. Check your driver.',
                'no_vram': 'Not enough free VRAM. Close other GPU workloads.',
                'no_model': 'Model not found in the cache. Press Install again under Settings → GPU runner.'}.get(
                    ai.get('reason'), 'Insights failed. Check the AI page for details.')
    elif ai.get('state') == 'off':
        info = ai.get('message') or 'AI insights are disabled.'
    elif job or phase in ('starting', 'finishing', 'stopping') or (phase == 'running' and step != 'live'):
        info = 'Parallax has priority. Insights wait for an idle GPU.'
    elif doc.get('reachable') is not True:
        info = 'The runner is connected. Local AI waits while it retries Parallax.'
    else:
        message = str(ai.get('message') or 'Waiting for insights.')[:220]
        info = {'Inputs unchanged.': 'Up to date · No new scouting inputs.',
                'Recently generated.': 'Up to date · Rankings are still fresh.',
                'Choose an active event.': 'Select an active event on the Events page to start ranking.',
                'Waiting for scouting data.': 'Waiting for scouting, pit, EPA or video results for this event.'}.get(message, message)
        if ai.get('state') == 'running' and isinstance(ai.get('at'), (float, int)):
            info += ' · ' + elapsed((now - ai['at']) / 1000) + ' elapsed'
        if ai.get('model'):
            device = 'GPU' if ai.get('device') == 'cuda' else 'CPU'
            info += f"\n{ai['model']} · {device}"
    due = ai.get('nextAt')
    if not job and ai.get('state') not in ('running', 'off') and isinstance(due, (int, float)) and due > now:
        info += ' · Next check in ' + elapsed((due - now) / 1000)
    last = ai.get('lastResult')
    if (isinstance(last, dict) and all(type(last.get(k)) is int for k in ('at', 'ranked', 'picks'))
            and 0 < last['at'] <= now + CLOCK_AHEAD and ai.get('state') != 'off'):
        minutes = int(max(0, now - last['at']) / 60000)
        ago = 'just now' if minutes == 0 else f'{minutes} min ago' if minutes < 60 else f'{minutes // 60} h ago'
        fresh = f"Last result · {last['ranked']} ranked · {last['picks']} picks · {ago}     |     {fresh}"
    return event, current, percent, info, fresh


def runner_state(doc, now):
    """(word, tone) for the status pill. Times in ms."""
    if not isinstance(doc, dict) or not isinstance(doc.get('at'), (float, int)):
        return 'Stopped', 'off'
    if not is_fresh(doc['at'], now):
        return 'Not reporting', 'bad'
    ai = doc.get('insights') or {}
    if 'sampledAt' in doc and doc['sampledAt'] is None:
        return 'Can’t reach your team', 'warn'
    if doc.get('phase') == 'error' or ai.get('state') == 'error':
        return 'Needs attention', 'bad'
    if doc.get('reachable') is False and not doc.get('insightsOnly') and doc.get('phase') in ('idle', 'running'):
        return 'Retrying Parallax', 'warn'
    if doc.get('job') or doc.get('phase') in ('starting', 'running', 'finishing', 'stopping'):
        return 'Working on video', 'busy'
    if ai.get('state') == 'running':
        return 'Ranking teams', 'busy'
    return ('Covering for your AI account' if ai.get('covering') else 'Ready'), 'ok'


def is_idle(doc):
    # Without a team (a rejected key, no internet) Parallax's state is unknown, but an idle runner started nothing.
    return bool(isinstance(doc, dict) and doc.get('phase') in ('idle', 'error')
                and (doc.get('reachable') or (doc['phase'] == 'idle' and 'sampledAt' in doc and doc['sampledAt'] is None))
                and not doc.get('job') and (doc.get('insights') or {}).get('state') != 'running')
