# Your own GPU

**Recommended: RunPod video + local AI insights.** Your PC uses a small
model to rank teams and suggest alliance partners, even when no pod is rented.
Parallax video analysis runs separately on [RunPod](cloud-gpus.md). You can
also run both jobs locally, or run Parallax locally and
[rank teams with a ChatGPT or Claude account](ai-scouting.md#parallax-on-your-gpu-rankings-from-an-account).
Keep the PC awake while you want it to work.

No GPU? The same app can use
[your ChatGPT or Claude account](ai-scouting.md#insights-with-a-chatgpt-or-claude-account)
instead. That option needs none of the requirements below. With both set up,
local AI takes over whenever the account can't rank.

## What the computer needs

For **AI insights only**, use a compatible NVIDIA or AMD GPU with at least
2 GiB of free GPU memory for the smallest model, current drivers, Linux or
Windows with WSL 2, and room for GPU libraries and the model. Windows AMD
requires Adrenalin 26.1.1 or newer. You do not need a local Parallax checkout.

For **Parallax** on this computer, whether local AI or an account ranks teams:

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
**RunPod video + local AI insights**, **Our own computer** for both jobs locally,
or **Parallax on our own GPU + ChatGPT or Claude account**.
Leave the dashboard open. If you already have an installation, run the latest
installer and open the app to upgrade the runner, then skip straight to verification. No new
connection key is needed. You can switch a full installation to the split
setup on the website without removing its local video tools.

1. On the computer with the GPU, download the installer for your system. It
   installs an app called **Resonance Desktop**. No terminal commands are
   needed. Only use downloads from the Resonance site.
   - **Windows x64:** open the `.exe` as your normal user and follow the
     installer, then open **Resonance Desktop** from the Start menu. The
     installer isn't code-signed, so Windows may say it protected your PC:
     choose **More info → Run anyway**.
   - **Debian / Ubuntu amd64 or Arch x86-64:** open the `.deb` or `.pkg.tar.zst`
     in your graphical package manager, then open **Resonance Desktop** from
     the applications menu. If your desktop doesn't handle local packages,
     use the portable Linux download and enable execution under **Properties →
     Permissions** before double-clicking it. Linux needs a graphical desktop,
     systemd, sudo access and the NVIDIA driver or AMD ROCm installed.
2. Press **Use the graphics card**. Choose **Local AI** for the recommended
   split, **Local AI and match video** to process videos here too, or **Match
   video and an AI account** to process videos here and rank teams with a
   ChatGPT or Claude account, which you sign in to next. The app
   looks for your graphics card; on Windows, check that it picked the right
   brand. Say whether your team uses the **Resonance website** or your own
   server. Then choose your folders:
   - **Linux disk** (Windows): press **Drive** to see free space and choose a
     local drive. Selecting `D:` fills in `D:\Resonance\WSL`. Use **Browse…**
     for a different empty folder. Setup creates a separate Ubuntu 24.04
     environment there, called `Resonance-GPU`, even if Windows still lists an
     old missing disk. Keeping an existing disk's folder reuses it. Choosing a
     new folder starts fresh without moving or deleting the old disk. To
     transfer a working installation, see
     [Moving the WSL disk](#moving-the-wsl-disk).
   - **Program files** (Linux): an empty folder for local AI, or an empty
     folder or existing Parallax checkout for match video.
   - **AI models**: a separate folder for Hugging Face (including Qwen, Gemma
     and Whisper), Torch and EasyOCR caches. Leave it blank to use the default
     cache in your Linux home or inside WSL. Changing folders does not move old
     files.
   - **Start with Windows** is on, so the runner comes back after a restart.
     If you turn it off, press **Start** on **Home** after each restart.
3. For the Resonance website, choose **Create connection key** in the
   dashboard, then copy the computer name and key to the app. The key is shown
   once; keep it private. Don't send it to teammates or paste it in a command.
   For a [self-hosted server](self-hosting.md), enter the full CouchDB address
   reachable from that computer, database name, team number (for picks) and
   login, if required.
4. For match video, enter the service keys below. Press **Install and
   connect**. This installs packages, downloads models and starts background
   services. Accept the Linux permission dialogs. On Windows, Ubuntu setup runs
   by itself. If WSL is missing, press **Install WSL**, accept Windows'
   permission prompt, restart, then open the app again.
5. Wait for your computer to appear under **Verify and enable**. Click
   **Enable AI insights** back on the dashboard. Select the active event under
   **Events**. No video run is needed for local AI rankings. To analyse match
   videos as well, start the event separately on the **AI** page.

In the split setup, add your video keys in the RunPod section of the website
when you need video analysis. **Start** on the AI page starts a rental for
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
  24 GB, or about 15 GB on AMD cards. AMD cards under 20 GB can't hold it, so
  setup leaves it off there. See [Bumper reader](#bumper-reader).

When it finishes, the computer shows up on the **AI** page within a minute,
with its GPU readings. Only a video runner gets **Start an event run**. On Windows with an AMD card,
the readings come from Windows: GPU load and memory, but no temperature or
power.

## The app

- **Home** shows whether the runner is working, what it's doing, and GPU and
  memory use. **Start**, **Stop** and **Restart** are here too. If you also
  use a [ChatGPT or Claude account](ai-scouting.md#insights-with-a-chatgpt-or-claude-account),
  it has its own card.
- **Performance** graphs the last ten minutes.
- **Help** checks for common problems and can fix some of them. It also shows
  the logs. **Save report…** puts both in one file for asking for help. Keys,
  passwords, email addresses and names are hidden, but read it before you share it.
- **Settings** changes everything you chose during setup. See
  [Changing your setup](#changing-your-setup). It also has updates, starting
  automatically, the [bumper reader](#bumper-reader) and moving the disk.

**Set up** is only there until something is set up on this computer. If you
disconnect everything, it comes back.

You can close the app. The runner keeps working in the background.

## Changing your setup

Each card in the app's **Settings** changes one thing. You don't need to enter
the rest again. Before version 2.3.0, this meant going through **Set up** again.

- **AI account → Change account or model…** switches between ChatGPT, Claude and
  an API key, or picks another model. The team connection stays the same. See
  [switching accounts](ai-scouting.md#insights-with-a-chatgpt-or-claude-account).
- **GPU runner → Change video keys…** replaces the Blue Alliance key, the
  Hugging Face token or the Jev token. Leave a field blank to keep what's saved.
  You can also stop using Jev here. That installs Parallax's own reader, about
  10 GB.
- **GPU runner → Add match video…** adds Parallax to a computer that only has
  local AI. It asks for folders and video keys, then takes as long as the full
  install.
- **GPU runner → Set up local AI…** adds the graphics card to a computer that
  only has an AI account. It uses the same team connection.
- **GPU runner → Install again…** repeats the installation with your saved
  settings, and skips what's already there. Use it after changing the graphics
  card, to use another folder for AI models, or if something is missing. Do it
  between events: it restarts the runner.
- **Team connection → Change name or key…** replaces the computer's name, its
  connection key or your server's address. If the computer has both a GPU runner
  and an AI account, choose which one to change. **Both** gives them the same
  name and connection. The app tries the new connection first, and keeps the old
  one if it's refused. A new name shows up on the **AI** page as a new computer.
  The old one disappears after a day.

New keys and names restart the runner right away if no event is running. During
an event they're saved, and apply once you press **Restart** on **Home**. The
runner has to be running to change them: press **Start** on **Home** first.

If you set up the runner with `connect-gpu.sh` in a terminal and your own server,
it has no saved team number. The app asks for it when it needs it.

## Bumper reader

Without a Jev token, Parallax names robots in two ways: a small digit reader
that always runs, and a large model that reads what the small one can't. The
large one needs about 15 GB of free GPU memory on AMD cards, or 9 GB on NVIDIA
cards under 24 GB, where it runs in a compressed form.

On a 16 GB AMD card it doesn't fit. It can crash, slow a match down many times
over, or use up the computer's memory and lose the match. Turn it off under
**Settings → Bumper reader** in the app. Matches also finish a few minutes
sooner without it.

- **With it off,** robots are still named, but more of each match has no team
  number. Check a team's numbers before you rely on them. In one run on a 16 GB
  card, where the large model never worked, about half of the short stretches
  Parallax labels had no team.
- **When it applies:** right away if no event is running, which restarts
  Parallax. During an event the choice is saved, and applies once Parallax
  restarts. Press **Restart** on **Home** between matches, or after the event.
- **Setup's choice:** new installs turn it off on AMD cards under 20 GB. So does
  **Settings → GPU runner → Install again…**, unless you've used the switch, which it keeps.
  Updating the app doesn't change it.
- The switch isn't shown with a Jev token, or when only AI insights are
  installed. The runner has to be running to change it.

Without the app, add these two lines to `~/.config/resonance-runner/env`, then
run `systemctl --user restart parallax-app` when no match is running. Remove
the second line and change `off` to `on` to turn it back on.

```sh
RESONANCE_BUMPER_READER=off
FRC_JUDGE_VENV=/nonexistent/bumper-reader-off
```

Don't remove `JEV_URL`: without it, Parallax doesn't name robots at all.

## Moving the WSL disk

On Windows, wait for any running job to finish. Under **Settings → Storage**,
press **Move to another drive…**. Choose a drive or browse to an empty folder,
then press **Move**. Check the old and new locations before confirming. The app
stops only `Resonance-GPU`. Leave the computer on until the move finishes; the
transfer cannot be cancelled.

The Ubuntu disk includes Parallax, your connection settings and any models
stored inside WSL. You don't need to enter keys again. Windows' WSL software,
other distributions and separate Windows model folders stay where they are.
Press **Start** on **Home** to start the runner again. If your WSL version
doesn't support moving disks, update WSL in the Microsoft Store.

If an old `Resonance-GPU` entry has lost its disk, **Remove old entries** clears
it from Windows. It never removes an entry that still has a disk.

## Watching progress

During setup, the window shows finished steps, the current one and the time so
far. The bar shows bytes or files for the **current download**, not the entire
install. When a tool doesn't report a total, the bar moves without claiming a
percentage. You can use the app's other pages meanwhile.

Once connected, **Home** shows the current event, match and processing stage,
and match progress when Parallax provides it. It also shows when the model is
loading, ranking teams, choosing partners, or waiting for Parallax. Text
generation has no known finish percentage, so the app shows the task and
elapsed time instead.

**Performance** shows GPU load, GPU memory, CPU, memory and disk usage, plus GPU
temperature and power when available. CPU, memory and disk on Windows refer to
WSL, not the whole PC. Readings come from the runner's heartbeat (normally
every 15 seconds). Select a tile to graph it. Hover over a point or focus the
chart and use the left and right arrow keys for exact readings. **Table** lists
all four counters, newest first. Missing readings leave gaps, not zeroes.
History starts over when the runner restarts.

Closing the app doesn't stop a run. Use the dashboard's **AI** page to start or
stop one, and to check RunPod activity.

## Cancelling and stopping WSL

During installation, press **Cancel**. Closing the window during setup asks for
the same confirmation. Finished downloads remain. Interrupting a system package
installation can require repairs; let that step finish if possible.

**Stop** on **Home** stops the runner. On Windows it also stops
`Resonance-GPU`, which frees its memory. The app asks first if a match is in
progress. Stopping doesn't uninstall anything, stop Docker or shut down other
distributions. WSL memory is shared, so Windows may still show `vmmemWSL` if
other workloads are using it. Looking at the app doesn't start a stopped
distribution.

## Updating the app

The app checks for a new version when it opens and shows a button when there is
one. You can also use **Settings → Check for updates**. It checks the download
against the site's SHA-256 manifest. On Windows it runs the new installer and
opens again by itself. Portable Linux copies replace themselves. Arch and Debian
packages open in your desktop software manager for approval.

Opening the new version also upgrades the connected runner. It keeps your
connection keys, service settings, Parallax checkout and model cache. Leave the
app open while the runner is busy: the upgrade waits for video and AI work to
finish. If the runner is stopped, it's upgraded when you press **Start**.

**From Resonance Setup 1.x on Windows:** press **Check for updates** there, or
download the installer from the website and run it. The installer opens, and
everything you set up stays. The old copy and its **Resonance Scouting** shortcut
are removed the first time you open Resonance Desktop.

## Running an event

In the split setup, use the [RunPod controls](cloud-gpus.md) instead. For local video:

On the AI page, type the event key (such as `2026cocc`) and the hours to follow
it, then press **Start**. First Parallax calibrates the event's cameras from its match
videos and confirms the result, which takes a few minutes. If the event has no
videos yet, it tries again every 10 minutes, and matches start once the main
camera is calibrated. Parallax follows the event on The Blue Alliance,
downloads each match video as it's posted, analyses it on the computer's GPU, and
sends the results to the team board. **Stop** ends the run; a match that's still
being analysed is lost.

Each **Start** begins a fresh run with the current settings. Matches that are
already on the team board aren't analysed again, whether this computer or a
[RunPod GPU](cloud-gpus.md) did them. See
[Using more than one GPU at an event](ai-scouting.md#using-more-than-one-gpu-at-an-event).

One computer analyses one match at a time. If matches pile up faster than it
clears them, it catches up during breaks, or you can switch to RunPod for the
event.

The GPU is busy for the whole run, so don't game on the computer at the same
time.

## A faster video engine (experimental)

[frc-vision-scout](https://github.com/jonathannorris/frc-vision-scout) is another
open-source program that finds robots in match videos. On a 16 GB AMD card it took
about a third of Parallax's time and followed robots for more of the match. It only
knows the 2026 game and some broadcast layouts, so it goes first and
Parallax analyses every match it can't handle or isn't sure of.

It's off until a team admin turns on **Settings → AI insights → Video
engine**, separately for each computer. It works on your own GPU only: rented
GPUs always use Parallax.

**If the switch is locked**, the runner on that computer is older than this feature:

1. Turn the computer on and open Resonance Desktop.
2. Go to **Settings → Check for updates** and press **Update now**. You need version
   2.2.0 or newer.
3. On **Home**, press **Start** if the GPU runner is stopped.
4. Leave the app open until it says **The GPU runner was updated**. If a match is being
   analysed, it finishes that first.
5. Go back to the website. The switch unlocks by itself, usually within a minute.

If you set the runner up without Resonance Desktop, run its setup command again instead.

Once it's on:

1. **It installs itself.** Turning it on downloads about 7 GB and needs 25 GB of
   free disk space, on top of Parallax. Matches run through Parallax until it's
   ready. Settings shows how far it is.
2. **You check the camera, once per event.** After the event's first match, the
   **AI** page and Settings show a picture with the field's lines drawn on it, and both
   ends enlarged. Press **They fit** only if the lines lie on the real walls, hubs and
   tags at both ends. A wrong position can look right at one end and be slightly beside
   the field at the other. If you see that, press **They don't fit** and it tries again
   with the next match. A camera that's wrong puts every robot in the
   wrong place, and only a person sees that reliably.
3. **Matches use it from then on.** If the camera moves, it notices, goes back to
   Parallax and asks again.

The computer's section on the **AI** page says what the faster engine is doing, what
happens next, how many matches each engine did, and why a match went to Parallax. A
match goes to Parallax when:

- the camera hasn't been approved yet, or four positions were wrong,
- the broadcast's layout or score bar is one it doesn't know,
- it isn't sure which robot is which, for example because a robot didn't show up,
- the teams on the score bar aren't the scheduled ones, or the video skips part of
  the match,
- it fails, or takes more than 30 minutes.

These matches take longer than with Parallax alone, because both run. If most of an
event ends up at Parallax, turn it off.

**What to know before you rely on it:**

- It can be wrong and sure of itself. In our trials it took a red panel at the edge of
  the field for a robot for several seconds, in two matches. It can also miss a robot
  for most of auto. Check a team's autonomous paths against the video.
- It has been tried on an AMD card under Windows. NVIDIA cards should work, but
  haven't been tested.
- Playing one of its matches in Parallax's own app shows the plain match video,
  without boxes around the robots.
- Turning it on, off, or answering the camera question applies from the next match. The
  match being analysed isn't interrupted. Matches already on the team board stay as
  they are.

Without the website's Settings, nothing turns it on. To free its disk space, turn it
off and delete `~/.local/share/frc-vision-scout`. It's published under the AGPL-3.0,
and Resonance downloads it from its own repository.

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

Setup downloads one Qwen2.5 Instruct model from Hugging Face,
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
   environment (`.venv-gemma4` in the Parallax folder), and turns it off on
   AMD cards under 20 GB,
4. installs two systemd user services: `parallax-app` (Parallax, which keeps
   running if only its reader runs out of memory) and
   `resonance-runner`, the [runner](../agent/README.md#runner-runpod-gpus-from-the-ai-page)
   with `--local-gpu`, which runs events here instead of renting. On AMD cards
   it also passes `--no-sam3-compile`, because compiling Parallax's tracker is
   very slow on AMD's software. On Windows with AMD, it also passes `--gpu-cmd`
   with a small script that reads the GPU from Windows, since AMD's own tool
   can't reach the card inside WSL.

On Windows the app keeps WSL running for the current session. With **Start with
Windows** on, it also adds a launcher to the Startup folder. Turning that off
removes it. It leaves customized launchers alone.

With the [faster video engine](#a-faster-video-engine-experimental) on, the runner
also installs frc-vision-scout in `~/.local/share/frc-vision-scout`, with its own
Python environment. It never gets your team's keys.

To repair or repeat the installation, use **Settings → GPU runner → Install
again…** between events. It reuses completed steps, keeps the saved connection and
keys and restarts the services. Updating the app is enough to update the runner.

## Logs, stopping and disconnecting

**Help** in the app shows the logs, and **Home** stops the runner. To do it in a
terminal:

```sh
journalctl --user -u resonance-runner -f      # the runner
journalctl --user -u parallax-app -f          # Parallax
systemctl --user stop resonance-runner parallax-app
```

On Windows, prefix these diagnostics with `wsl -d Resonance-GPU -u resonance --`.
If Windows already reserved that name, use the full name including the suffix
shown in the `distro` field of `%LOCALAPPDATA%\Resonance\folders.json`.

To disconnect the computer, press **Disconnect** under **Settings →
Team connection** in the app. It stops the runner and deletes its keys. Then revoke
the key on the website under **Settings → AI insights → Our own computer**.
The computer shows as offline on the **AI** page for a day, then disappears.

Without the app, run
`systemctl --user disable --now resonance-runner parallax-app`. The runner's
files are in `~/.local/share/resonance-runner` and its settings in
`~/.config/resonance-runner`. On Windows, also delete `resonance-setup-wsl.vbs` (or `resonance-gpu-wsl.vbs` for the older script)
from your Startup folder.

## Remove everything

On Windows, uninstall **Resonance Desktop** in Windows' **Settings → Apps**. That
stops the runner, turns off automatic startup, and disconnects a ChatGPT or
Claude account. It leaves the Linux environment and models, so installing again
is quick. To delete those too:

1. Find the `distro` name in `%LOCALAPPDATA%\Resonance\folders.json`. If there
   isn't one, it's `Resonance-GPU`.
2. In PowerShell, run `wsl --unregister` followed by that name. This erases its
   disk, including Parallax and its saved keys.
3. Delete `%LOCALAPPDATA%\Resonance`, and the models folder if you chose one.

On Linux, press **Disconnect** for each connection in the app, then remove the
`resonance-setup` package. Delete `~/.local/share/resonance-runner`,
`~/.config/Resonance` and the folders you chose during setup.
