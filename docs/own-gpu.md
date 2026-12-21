# Your own GPU

Parallax can run on a computer your team already has, such as a gaming PC, instead
of on GPUs rented from RunPod. Nothing is rented, so there's nothing to pay per
hour. The computer has to stay on and awake while the event runs.

## What the computer needs

- **A GPU with 16 GB of memory or more.** NVIDIA RTX 3090, 4090 or 5090 class, or
  an AMD Radeon RX 7900 or 7800 XT (RDNA3). Parallax's README measures an
  RX 7900 XTX at about 22 minutes a match. Smaller or older cards may not work.
- **Linux**, or **Windows 10/11**, which runs Parallax inside WSL (Ubuntu).
  On Windows with an AMD card, you need the Adrenalin driver 26.1.1 or newer.
- About **40 GB free** for Parallax, its models and match videos, plus 32 GB of
  RAM.
- A home or school internet connection. YouTube blocks data-center addresses, but
  a normal connection can download the match videos.

## Connect it

1. In **Settings**, under **GPUs**, pick **Our own computer**. Only team admins can
   change this. The GPU page then hides the RunPod card.
2. Under **Connect your computer**, enter a name for the computer and press
   **Get the connect command**. Copy the command for the computer's system. It
   contains a new agent key, which is shown only once. Agent keys, and the
   **Parallax** card that lists them, only show while GPUs is set to **Our own
   computer**.
3. Run it on the computer:
   - **Linux:** paste the Linux command into a terminal.
   - **Windows:** paste the Windows command into PowerShell (not as
     administrator). If WSL isn't installed yet, it tells you to run
     `wsl --install --no-distribution` as administrator and restart first. If
     there's no Ubuntu yet, it installs Ubuntu 24.04, which asks you to choose a
     Linux username and password; then run the command again.

The first run takes 20 to 40 minutes and downloads about 20 GB. It asks for:

- your password, for `sudo` (installing packages, and ROCm on WSL with AMD),
- a [The Blue Alliance](https://www.thebluealliance.com/account) read key,
- a Hugging Face token from an account with access to `facebook/sam3`,
- a Jev token, optionally. Jev reads the robots' bumper numbers. Without it,
  the script sets up Parallax's own reader (the FRC Judge, about 10 GB more to
  download). Parallax starts it for bumper reads and stops it before tracking,
  so the two take turns on the GPU. It adds a few minutes to each match, and
  while it's loaded it uses about 9 GB of GPU memory on NVIDIA cards under
  24 GB, or about 15 GB on AMD cards. Without Jev or the reader, robots aren't
  named, and match pages show no robot paths.

When it finishes, the computer shows up on the **GPU** page within a minute,
with its GPU readings and an **Event run** card. On Windows with an AMD card,
the readings come from Windows: GPU load and memory, but no temperature or
power.

On a [self-hosted server](self-hosting.md), the dashboard has no connect
button. Run the Linux script yourself with the server's CouchDB instead of a
key:

```sh
curl -fsSL https://scout.chatfieldrobotics.org/connect-gpu.sh | \
  RESONANCE_COUCH_PASSWORD='...' bash -s -- --name 'Team PC' \
  --couch http://SERVER:5984 --db scouting --user USER
```

## Running an event

On the GPU page, type the event key (such as `2026cocc`) and the hours to follow
it, then press **Start**. First Parallax calibrates the event's cameras from its match
videos and confirms the result, which takes a few minutes. If the event has no
videos yet, it tries again every 10 minutes, and matches start once the main
camera is calibrated. Parallax follows the event on The Blue Alliance,
downloads each match video as it's posted, analyses it on the computer's GPU, and
sends the results to the team board. **Stop** ends the run; a match that's still
being analysed is lost.

Each **Start** begins a fresh run with the current settings. Matches that a
previous run already finished aren't analysed again.

One computer analyses one match at a time. If matches pile up faster than it
clears them, it catches up during breaks, or you can switch to RunPod for the
event.

The GPU is busy for the whole run, so don't game on the computer at the same
time.

## AI insights

Between Parallax jobs, a small language model uses spare GPU memory to rank
teams, explain the rankings and suggest a pick list for your robot. It gives
back the memory after each request. For these local insights, your scouting
data and the results stay on this computer and in your team's database.
[RunPod insights](cloud-gpus.md#ai-insights-on-runpod) are a separate choice
when starting a rented run.

The connect command downloads one Qwen2.5 Instruct model from Hugging Face,
using about **1–6 GB** of extra disk space. It chooses by total GPU memory;
each request checks what's free: **3B** needs 7.5 GB, **1.5B** needs 4 GB and
**0.5B** needs 2 GB. If the selected model isn't cached or there's too little
memory, insights wait rather than downloading during an event. To install a
smaller model, add `--insights-model Qwen/Qwen2.5-1.5B-Instruct` on Linux or
set `$env:RESONANCE_INSIGHTS_MODEL='Qwen/Qwen2.5-1.5B-Instruct'` in PowerShell.

To turn insights off, use the dashboard's **AI insights** switch (`aiInsights`).
To skip the model download and disable insights on this computer, add
`--no-insights` to the Linux connect command or set `$env:RESONANCE_NO_INSIGHTS='1'`
before running the Windows command.

## How it works

The connect command runs `connect-gpu.sh`, or `connect-gpu.ps1` on Windows, which
runs `connect-gpu.sh` inside WSL. The script:

1. installs Parallax from `github.com/Burger-tech/frc-vision-scorer` with the
   CUDA or ROCm build of PyTorch, as Parallax's README describes,
2. stores your keys in Parallax's `.env` and the agent key in
   `~/.config/resonance-runner/env`, readable only by you,
3. without a Jev token, sets up Parallax's own bumper reader in its own Python
   environment (`.venv-gemma4` in the Parallax folder),
4. installs two systemd user services: `parallax-app` (Parallax) and
   `resonance-runner`, the [runner](../agent/README.md#runner-runpod-gpus-from-the-gpu-page)
   with `--local-gpu`, which runs events here instead of renting. On AMD cards
   it also passes `--no-sam3-compile`, because compiling Parallax's tracker is
   very slow on AMD's software. On Windows with AMD, it also passes `--gpu-cmd`
   with a small script that reads the GPU from Windows, since AMD's own tool
   can't reach the card inside WSL.

On Windows it also puts a small hidden launcher in your Startup folder that keeps
WSL running while you're signed in. Without it, WSL stops the services soon after
the last Windows program using it closes.

Running the command again is safe. It skips finished steps and updates the
runner.

## Logs, stopping and disconnecting

```sh
journalctl --user -u resonance-runner -f      # the runner
journalctl --user -u parallax-app -f          # Parallax
systemctl --user stop resonance-runner parallax-app
```

On Windows, run these inside Ubuntu: put `wsl -d Ubuntu --` in front, using your
distro's name from `wsl -l`.

To disconnect the computer, revoke its key under **Settings → Parallax** (before
switching GPUs back to RunPod, which hides the card), then run
`systemctl --user disable --now resonance-runner parallax-app`. The runner's
files are in `~/.local/share/resonance-runner` and its settings in
`~/.config/resonance-runner`. On Windows, also delete `resonance-gpu-wsl.vbs`
from your Startup folder.
