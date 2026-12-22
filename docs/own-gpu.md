# Your own GPU

**Recommended: RunPod video + local AI insights.** Your PC uses a small
model to rank teams and suggest alliance partners, even when no pod is rented.
Parallax video analysis runs separately on [RunPod](cloud-gpus.md). You can
also run both jobs locally. Keep the PC awake while you want it to work.

No GPU? The same app can use
[your ChatGPT or Claude account](ai-scouting.md#insights-with-a-chatgpt-or-claude-account)
instead. That option needs none of the requirements below. With both set up,
local AI takes over whenever the account can't rank.

## What the computer needs

For **AI insights only**, use a compatible NVIDIA or AMD GPU with at least
2 GiB of free GPU memory for the smallest model, current drivers, Linux or
Windows with WSL 2, and room for GPU libraries and the model. Windows AMD
requires Adrenalin 26.1.1 or newer. You do not need a local Parallax checkout.

For **Parallax + AI insights** on this computer:

- **A GPU with 16 GB of memory or more.** NVIDIA RTX 3090, 4090 or 5090 class, or
  an AMD Radeon RX 7900 or 7800 XT (RDNA3). Parallax's README measures an
  RX 7900 XTX at about 22 minutes a match. Smaller or older cards may not work.
- **Linux**, or **Windows 10/11**, which runs Parallax inside WSL (Ubuntu).
  On Windows with an AMD card, you need the Adrenalin driver 26.1.1 or newer.
- About **60 GB free** for Parallax, its models and match videos, plus 32 GB of
  RAM.
- A home or school internet connection. YouTube blocks data-center addresses, but
  a normal connection can download the match videos.

## Connect it

Open **AI insights** in your team's setup guide or **Settings → AI insights**. On the hosted site, use a team admin account. Choose
**RunPod video + local AI insights** or **Our own computer** for both jobs locally.
Leave the dashboard open. If you already have an installation, open the latest
installer to upgrade the runner, then skip straight to verification. No new
connection key is needed. You can switch a full installation to the split
setup on the website without removing its local video tools.

1. On the computer with the GPU, download **Resonance Setup** for your system.
   No terminal commands are needed. Only use downloads from the Resonance site.
   - **Windows x64:** open the `.exe` as your normal user. Choose NVIDIA or
     AMD. If prompted, click **Install WSL**, accept Windows' permission prompt,
     restart, then reopen Setup. It uses a separate Ubuntu 24.04 distribution
     called `Resonance-GPU` and requires a current Microsoft Store version of
     WSL 2. The app isn't code-signed; Windows may warn about the publisher.
   - **Debian / Ubuntu amd64 or Arch x86-64:** open the `.deb` or `.pkg.tar.zst`
     in your graphical package manager, then launch **Resonance Setup** from
     the applications menu. If your desktop doesn't handle local packages,
     use the portable Linux download and enable execution under **Properties →
     Permissions** before double-clicking it. Linux needs a graphical desktop,
     systemd, sudo access and the NVIDIA driver or AMD ROCm installed.
2. Choose **AI insights only** for the recommended split, or **Parallax + AI
   insights** to process videos locally. Pick **Hosted** or **Self-hosted**,
   then choose your folders:
   - **WSL disk folder** (Windows): open **WSL drive** to see free space and
     choose a local drive. Selecting `D:` fills in `D:\Resonance\WSL`. Use
     **Browse…** for a different empty folder. Setup installs Ubuntu directly
     there, even if Windows still lists an old missing disk. Keeping an existing
     disk's folder reuses it. Choosing a new folder starts fresh without moving
     or deleting the old disk. Only use [Move WSL disk](#moving-the-wsl-disk)
     if you want to transfer a working installation.
   - **Installation folder** (Linux): choose an empty folder for local AI or
     an empty folder or existing Parallax checkout for the full install. Tracking weights from Git LFS stay with Parallax.
   - **Model downloads**: a separate folder for Hugging Face (including
     Qwen, Gemma and Whisper), Torch and EasyOCR caches. Leave blank to use
     the default cache in your Linux home or inside WSL. Changing folders
     does not move old files. The services and installer share this location.
   - On Windows, **Start Resonance when I sign in** is optional and starts off.
     To start it manually, use **Performance dashboard → Start Resonance**.
3. For **Hosted**, in the dashboard choose **Create connection key**, then
   copy the computer name and agent key to the app. The key is shown once;
   keep it private. Don't send the key to teammates or paste it in a command.
   On a [self-hosted server](self-hosting.md), choose **Self-hosted** instead.
   Use the full CouchDB address reachable from that computer, database name,
   team number (for picks) and login, if required.
4. For **AI insights only**, skip the video keys. For the full installation,
   enter the service keys below. Click **Install and connect**. This
   installs packages, downloads models and starts background services. Accept
   the Linux permission dialogs. On Windows, Ubuntu setup runs automatically.
5. Wait for your computer to appear under **Verify and enable**. Click
   **Enable AI insights** back on the dashboard. Select the active event under
   **Events**. No video run is needed for local AI rankings. To analyse match
   videos as well, start the event separately on the **GPU** page.

In the split setup, add your video keys in the RunPod section of the website
when you need video analysis. **Start** on the GPU page starts a rental for
video only; the local model reads the synced results from your team database.

The full local Parallax install takes 20 to 40 minutes and downloads about 20 GB. It asks for:

- on Linux, your password for system packages,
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
with its GPU readings. Only a video runner gets an **Event run** card. On Windows with an AMD card,
the readings come from Windows: GPU load and memory, but no temperature or
power.

## Moving the WSL disk

On Windows, wait for any running job to finish. Open Resonance Setup and
choose **Move WSL disk** on the first screen. Choose a **WSL drive** or
browse to an empty folder, then select **Move disk**. Check the old and new
locations before confirming. Setup stops only `Resonance-GPU`. Leave the
computer on until the move finishes; the transfer cannot be cancelled.

The Ubuntu disk includes Parallax, your connection settings and any models
stored inside WSL. You don't need to enter keys again. Windows' WSL software,
other distributions and separate Windows model folders stay where they are.
Use **Performance dashboard → Start Resonance** to start it again. If your WSL
version doesn't support moving disks, update WSL in the Microsoft Store.

## Watching progress

During setup, the window shows the current step and elapsed time. The progress
bar shows bytes or files for the **current download**, not the entire install.
When a tool doesn't report a total, the bar moves without claiming a percentage.

On a connected computer the app opens the **Performance dashboard**. You can
also choose it from Setup. It shows GPU load, VRAM, CPU, RAM and disk usage,
plus GPU temperature and power when available. CPU, RAM and disk on Windows
refer to WSL, not the whole PC. Readings come from the runner's heartbeat
(normally every 15 seconds). Select a tile to graph the last ten minutes.
Hover over a point or focus the chart and use the left and right arrow keys
for exact readings. **Table** lists all four counters, newest first. Missing
readings leave gaps, not zeroes. History starts over when the runner restarts.

The display shows the current event,
camera calibration, match and processing stage, and match progress when
Parallax provides it. It also shows when the model is loading, ranking teams,
choosing partners, or waiting for Parallax. Text generation has no known
finish percentage, so the app shows the task and elapsed time instead.

Closing the activity view doesn't stop a run. Use the dashboard's **GPU**
page to start or stop it, and to check RunPod activity. Older installations
need an update before they can report local activity.

## Cancelling and stopping WSL

During installation, choose **Cancel & exit** on Linux or **Cancel & stop WSL**
on Windows. Closing the window during setup asks for the same confirmation.
Partial downloads remain. Interrupting a system package installation can
require repairs; let that step finish if possible.

On Windows, **Done** leaves the services running. Use **Stop WSL & exit**
from the welcome, activity or completion screen to stop `Resonance-GPU` and
exit. This interrupts any match in progress. It doesn't uninstall anything,
stop Docker or shut down other distributions. WSL memory is shared, so Windows
may still show `vmmemWSL` if other workloads are using it. Checking activity
doesn't start a stopped distribution.

## Updating Resonance Setup

Choose **Check for updates** on the first screen. Confirm to download the
newer build. Setup checks the download against the site's SHA-256 manifest.
Windows and portable Linux copies replace and relaunch the app. Arch and
Debian packages open in your desktop software manager for approval.

Opening the new installer also upgrades the connected runner. It keeps your
connection keys, service settings, Parallax checkout and model cache. Leave the
app open if it says an upgrade is pending: it waits for video and AI work to
finish before restarting the runner. If WSL is stopped, choose **Start Resonance**.
You can also download the latest build under **Settings → AI insights → Our own
computer**. The Windows and portable Linux builds keep an application-menu
shortcut to a stable copy so you don't need to keep launching from Downloads.

## Running an event

In the split setup, use the [RunPod controls](cloud-gpus.md) instead. For local video:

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

With insights enabled, an idle runner checks your team's active event even
when no Parallax video run has started. It needs scouting, pit, EPA or Parallax
data to rank teams. Results refresh at most every 15 minutes, and only when
the inputs change. The desktop shows why it is waiting and when it will check
again. Video analysis and calibration take priority. To pause idle generation,
turn off **Settings → AI insights**; stopping video analysis alone won't do that.

A small language model uses spare GPU memory to rank teams, explain the
rankings and suggest a pick list for your robot. It gives
back the memory after each request. For these local insights, your scouting
data and the results stay on this computer and in your team's database.
[RunPod insights](cloud-gpus.md#ai-insights-on-runpod) are a separate choice
when starting a rented run.

Resonance Setup downloads one Qwen2.5 Instruct model from Hugging Face,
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

The desktop app includes the installer and runner. It runs `connect-gpu.sh`
on Linux or inside WSL. The existing command-line tools are still available
under **Advanced** when creating a key. The installer:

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

On Windows the installer keeps WSL running for the current session. Only if
you opt into automatic startup does it also add a launcher to the Startup
folder. Completing setup with the box unchecked removes the original Setup
launcher if present. It leaves customized launchers alone.

Run Setup again between events to update the runner. It reuses completed
steps, replaces the saved connection and keys and restarts the services.

## Logs, stopping and disconnecting

```sh
journalctl --user -u resonance-runner -f      # the runner
journalctl --user -u parallax-app -f          # Parallax
systemctl --user stop resonance-runner parallax-app
```

On Windows, prefix these diagnostics with `wsl -d Resonance-GPU -u resonance --`.
If Windows already reserved that name, use the full name including the suffix
shown in the `distro` field of `%LOCALAPPDATA%\Resonance\folders.json`.

To disconnect the computer, revoke its key under **Settings → AI insights →
Our own computer**, then run
`systemctl --user disable --now resonance-runner parallax-app`. The runner's
files are in `~/.local/share/resonance-runner` and its settings in
`~/.config/resonance-runner`. On Windows, also delete `resonance-setup-wsl.vbs` (or `resonance-gpu-wsl.vbs` for the older script)
from your Startup folder.
