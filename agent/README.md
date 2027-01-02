# Resonance agent: Parallax and GPU status

[Parallax](https://github.com/Paradox2102/frc-vision-scorer) (FRC 2102's
open-source vision scorer) watches match video and measures every robot:
scoring cycles, speed, time on the far side of the field, auto routines. Run it
on a rented GPU and it can scout the matches, so your people only have to cover
the pits.

`resonance_agent.py` is the glue. It runs next to Parallax and every 15 seconds
it writes to your team's scouting database (once a minute while Parallax has no
match to analyse, unless something changes; see `--idle-interval`):

- **GPU status** (`gpu-<machine>`): load, VRAM, temperature, power, CPU, memory
  and disk, the last 30 minutes of readings, running cost, and what Parallax is
  working on. The dashboard's **GPU** page draws it.
- **AI results** (`ai-<event>-<team>`): whenever Parallax finishes a match, one
  summary per team, read from Parallax's scouting API. The dashboard and the
  tablets show them on the team board and on each team's page.

It only reads Parallax's local HTTP API. It doesn't change Parallax's code or
files, and it includes none of Parallax's code. It is one file, needs only the
Python 3.10+ standard library, and you can download it from the dashboard:
`https://scout.chatfieldrobotics.org/resonance-agent.py`.

### Several machines, one event

Parallax only knows the matches in its own database, so `parallax_runner.py` and
`cloud_runner.py` also skip the ones any machine has put on the team board:

- Before live mode starts, and every minute while it runs, the runner saves the
  match keys in the event's `ai-<event>-<team>` documents to
  `<name>-analysed.json` in its state folder. It starts live mode through itself
  (`parallax_runner.py swarm live ...`) or `pod_videos.py`, which add that list to
  Parallax's own check for finished matches. Parallax's code isn't changed.
- A saved RunPod queue that's resumed drops the matches finished elsewhere since.
- If the database can't be read, the run waits up to two minutes, then goes ahead
  with the last list.

### Checking a match again

An admin can ask for matches AI did badly to be checked again (**Events** →
**Coverage**), which the dashboard saves in `recheck-<event>`. During a run the
runner writes the ones still to do to `<name>-recheck.json`, and live mode queues
one of them whenever no match is waiting and a GPU is free, as
`<match key>@r<when it was asked>`. Its video is downloaded again. It runs with
`RECHECK_KNOBS`: tracking isn't thinned out in teleop. On a computer with
frc-vision-scout turned on, the program that didn't do the match last time goes
first.

The runner reports on each in `ai-recheck-<event>`, so another machine leaves
finished ones alone, and ones in progress for 90 minutes. A Stop in the middle of
one puts it back in line. A robot the second look lost keeps its first result.

Machines share each team's document. With one, `by` names it. With more, `parts`
holds each machine's own numbers and the top level combines them, so an import
replaces only that machine's part. A team number corrected in Parallax, or a
replay deleted there, reaches the board on that machine's next import. If none of
its earlier replays are left, Parallax was set up again (each part's `install`
tells which setup it came from), and the earlier results stay as `<name>~before`. Agents from before this replace the whole
document, so update every machine that analyses the event.

## Event-day guide

### Before the event

1. **Set up Parallax** on a laptop by following its README: clone it, run its
   setup, and get the three keys it asks for. You need a
   [The Blue Alliance](https://www.thebluealliance.com/account) read key
   (required), a Hugging Face token with access to SAM 3 (otherwise tracking
   falls back to a weaker tracker), and the robot-identity token its README
   names (otherwise robots stay unnamed).
2. **Make a cloud GPU account.** An RTX 5090 is the card to rent: about
   5 minutes of processing per match, and Parallax's README rates two 5090s at
   roughly $40 to $55 of GPU time for a whole event. Vast.ai is usually
   cheapest. Add a little credit and register your SSH public key there (Console
   → Keys). RunPod works too. Parallax needs Ampere or newer (RTX 30xx, A-series,
   40xx, 50xx, H100); older cards such as the V100 aren't supported by its
   PyTorch build.
3. **Choose who scouts matches.** On the dashboard open **Settings** →
   *Match scouting*:
   - **People**: scouts on tablets, as before.
   - **AI**: Parallax scouts every match. On tablets the Pit tab takes the
     Scout tab's place and Home points to the next pit to visit (scouting a
     match by hand is still a tap away, for one Parallax missed).
   - **People and AI** (the default): both, shown side by side.

   Tablets pick up the change at their next sync.
4. **Make an agent key** (hosted site only): in **Settings → AI insights**, pick
   **Our own computer**, then **Create connection key**.
   Admins only. The key is shown once, with the exact commands to run. It can
   read team data for insights, but can only write GPU status and AI results;
   it can't change people's reports. Self-hosted servers don't need a key; see
   [Self-hosted server](#self-hosted-server).
5. **Rehearse.** Parallax's README has a rehearsal mode that replays a past
   event at high speed. Run it once with the agent attached and watch the GPU
   page fill in.

### At the event

1. **Rent the GPU.** From your Parallax checkout:

   ```sh
   rp vast-offers --gpu "RTX 5090" --max-dph 0.8   # pick an offer id
   rp up --provider vast --offer <id>              # type "rent" to confirm
   ```

   (`rp up --gpu "NVIDIA GeForce RTX 5090"` does the same on RunPod.) Parallax
   asks for its keys and installs itself on the machine.
2. **Start the agent on the GPU machine** so it sees the GPU and Parallax
   directly:

   ```sh
   rp ssh
   curl -fsSL https://scout.chatfieldrobotics.org/resonance-agent.py -o resonance_agent.py
   RESONANCE_AGENT_KEY='rsa_…' nohup python3 resonance_agent.py \
       --name "Vast 5090" --cost-per-hour 0.62 > agent.log 2>&1 &
   ```

   Use the price you rented at for `--cost-per-hour`. The AI page shows the
   machine within 15 seconds. Run with `--once` first if you want a quick
   connection test.

   **Or run the agent on a laptop** instead, through Parallax's tunnel. The key
   then never touches the rented machine, but the laptop has to stay on:

   ```sh
   rp tunnel --reconnect &      # Parallax at http://localhost:8014
   RESONANCE_AGENT_KEY='rsa_…' python3 resonance_agent.py --name "Vast 5090" \
       --parallax http://localhost:8014 \
       --gpu-cmd "rp ssh -- nvidia-smi --query-gpu=\$QUERY --format=csv,noheader,nounits"
   ```
3. **Point Parallax at the event** (its live mode follows the schedule on The
   Blue Alliance and processes each match as its video appears). As matches
   finish, the team board's **AI** view fills in.
4. **Scout the pits.** The **Pit** page (dashboard) and **Pit** tab (tablets)
   list every team at the event, taken from Parallax's event roster or, without
   Parallax, from the match schedule and reports. Pick a team, fill in
   drivetrain, weight, auto starts and routines, endgame and notes, and save.
   Visited teams get a check. Everyone sees everyone's pit reports.

### Watching it

The dashboard's **GPU** page shows, for each machine:

- Online or offline (offline after three missed updates, 45 seconds at the
  default interval), what the session has cost so far, and any `nvidia-smi`
  error.
- GPU load, VRAM, temperature and power as numbers and as 30-minute charts,
  plus CPU, memory and disk.
- What Parallax is processing, how far along it is, the time per match, how
  many matches it has analysed, and the latest results it sent.

Parallax is CPU-bound: the GPU often sits around 25% busy while a match runs.
That is normal. If matches pile up faster than one machine clears them, rent a
second one and start an agent with a different `--name` on it.

### After the event

1. Stop the machine from your Parallax checkout (`rp terminate`, see its
   README). Rented GPUs keep billing until you do. The AI page shows the
   machine offline within a minute.
2. Revoke the key: **Settings → AI insights → Our own computer → Revoke**. Make a fresh one for the
   next event.

The AI results stay in your team's database with the event key in their ids, so
the next event's numbers don't mix with these.

## Runner: RunPod GPUs from the AI page

Instead of renting and starting a GPU yourself, leave a runner on an always-on
Linux computer (a home server or an old laptop; it needs no GPU) and press
**Start** on the AI page. `parallax_runner.py` then uses Parallax's own swarm
tooling:

1. It loads the event into a Parallax install on that computer.
2. It rents the GPUs on RunPod and sets Parallax up on them
   (`rp swarm up`, about 10 minutes).
3. It follows the event (`rp swarm live`): when The Blue Alliance posts a
   match video, it hands the match to an idle GPU, then pulls the results
   back into the local Parallax. The GPU downloads the video itself, through
   an SSH tunnel to this computer (YouTube blocks data-center addresses), so
   videos never touch this computer's disk. A residential proxy can carry the
   downloads instead; see [Videos through a residential proxy](#videos-through-a-residential-proxy). Before the first match, the GPU
   calibrates the event's cameras from the first four qualification matches.
4. After the hours you chose, it finishes the last matches and gives the GPUs
   back. **Stop** does that right away.

Meanwhile the AI page shows the run (state, GPUs, cost so far, Parallax's
output), each rented GPU as its own machine, and the results reach the team
board like the agent's. On the hosted site only team admins can press Start or
Stop.

**Cost.** Parallax's swarm is tuned for 48 GB cards. An A40 is about $0.59/h on
RunPod's secure cloud, and one GPU takes about 7 minutes a match, so one or two
cover a regional. The Start form lists every 32-48 GB card RunPod rents with its
price per GPU-hour (looked up with `RUNPOD_API` from Parallax's `.env`), and the
AI page shows the real rate once they're rented. 32 GB cards such as the RTX
5090 work; Parallax uses smaller pieces on them, so matches can take a little
longer.

### Setting up the computer

1. Install Parallax following its README: clone it with Git LFS, then make its
   `.venv`. A CPU-only PyTorch is enough here, since nothing runs on this
   computer's GPU. Put the keys in Parallax's `.env` (`chmod 600`):
   `RUNPOD_API`, `TBA_API_KEY`, `HF_TOKEN` (with access to `facebook/sam3`)
   and `JEV_TYPESAFE_API_TOKEN`. The runner downloads `yolo26n.pt` into the
   checkout when it starts: Parallax ships it to every GPU but only fetches it
   the first time it runs detection, which never happens here.
2. Install `ffmpeg` and `deno`, which the video downloads need. Make an SSH key
   for the pods: `ssh-keygen -t ed25519 -N "" -f ~/.ssh/resonance_runpod`.
3. Make an agent key (hosted): pick **Our own computer** under **Settings → AI insights**,
   then **Create connection key** for a machine called, for example, "Home server".
4. Copy `parallax_runner.py`, `pod_videos.py`, `resonance_agent.py`, `insights.py`,
   `insights_llm.py` and `pod_insights.py` into one folder (`~/parallax/runner`
   in the example units), then start Parallax's app and the runner. The
   `systemd/` folder here has user units for both:

   ```sh
   mkdir -p ~/.config/systemd/user ~/.config/resonance-runner
   cp systemd/*.service ~/.config/systemd/user/     # edit the paths and --name first
   printf 'RESONANCE_AGENT_KEY=%s\n' 'rsa_…' > ~/.config/resonance-runner/env
   chmod 600 ~/.config/resonance-runner/env
   systemctl --user daemon-reload
   systemctl --user enable --now parallax-app resonance-runner
   loginctl enable-linger "$USER"     # keep them running after you log out
   ```

The runner shows up on the AI page as **Idle** with a Start form. Parallax's
app listens on `127.0.0.1` only. It has no login, so don't expose it.

### Videos through a residential proxy

By default the GPUs download match videos through this computer's internet
connection. To take this computer out of that, buy a residential proxy (billed
per GB) and add it to the runner's env file as a URL:

```sh
printf 'RESONANCE_VIDEO_PROXY=%s\n' 'http://USER:PASSWORD@HOST:PORT' >> ~/.config/resonance-runner/env
systemctl --user restart resonance-runner
```

Providers often show the login as `host:port:user:password`; reorder it into
the URL above, and percent-encode an `@`, `:` or `/` in the password (`@` is
`%40`). `socks5h://` proxies work too. The runner's log then says *the GPUs
download match videos through the proxy at HOST:PORT*, and no SSH tunnel is
opened. Remove the line and restart to go back to this computer's connection.

Each GPU reads the proxy's address over SSH for each download. It's never
written to the GPU's disk, and it's blanked out of error messages. A match
video is about 130 MB, so an event is about 13-21 GB (80-140 matches, plus 4
calibration videos per GPU). Set a spending cap with the provider.

The proxy only helps if YouTube treats its addresses as homes. Before an
event, check it from a data-center machine (any RunPod pod with Parallax set
up), which uses only a few MB:

```sh
cd /workspace/frc && .venv/bin/python -m yt_dlp --proxy 'http://USER:PASSWORD@HOST:PORT' --simulate \
  'https://www.youtube.com/watch?v=VIDEO_ID'    # any match video
```

*Sign in to confirm you're not a bot* means YouTube blocks that proxy.

### Your own GPU instead of RunPod

With `--local-gpu` the runner rents nothing: **Start** runs the event on its own
machine's GPU, and the AI page shows that machine's GPU readings under the Event
run card. They come from `nvidia-smi`, `rocm-smi` for AMD, or `--gpu-cmd`.

A Start:

1. loads the event into the local Parallax app, waiting up to 5 minutes for the app
   to start listening (after a reboot it starts alongside the runner),
2. has the app calibrate the event's cameras and confirms the result, since
   nobody is at the app. Until the main camera is calibrated, no match starts,
   and the runner tries again every 10 minutes (an event with no videos yet),
3. runs Parallax's `swarm live --local`, which sends each match to the app on
   the same machine.

Each Start uses a new Parallax swarm (`rs-<event>-local-<MMDDHHMM>`), so it runs
with that Start's settings instead of resuming an earlier run. Matches already
finished in the local database or [on the team board](#several-machines-one-event)
are skipped. Stop ends the run; there's nothing to give back.
As a safety net, the runner restarts the `parallax-app` service between matches if GPU
memory is at least 90% full (`--app-restart-vram PCT`) or the computer's own memory is
at least 85% full (`--app-restart-ram PCT`, at most every 30 minutes); `0` turns either
off. Parallax fixed its per-job GPU memory leak, so normally this never happens. Each
time memory reaches 85%, during a match too, the runner's log says which processes hold
it. Local AI insights wait while a match is running or queued.
`connect-gpu.sh` (Linux, WSL) and `connect-gpu.ps1` (Windows) set this up from
scratch: Parallax, its keys, and systemd user services for the app and the
runner. The dashboard serves both scripts and gives the exact command under
**Settings → AI insights → Our own computer**. See [Your own GPU](../docs/own-gpu.md).

On AMD GPUs under WSL, Parallax loads the local bumper reader's weights one at
a time (`HF_DEACTIVATE_ASYNC_LOAD=1`). Concurrent copies can crash the AMD
bridge (`librocdxg`) during loading, leaving tracking running without bumper
reads. Desktop updates the launcher when the runner is idle. If the managed
Parallax service is running without the setting, Desktop checks for an active
job before restarting it. It leaves a stopped runner stopped.
This changes how the weights load, not how much GPU memory the model needs.

The reader needs about 15 GB in full precision (AMD), so `connect-gpu.sh` turns
it off on AMD cards under 20 GB. `RESONANCE_BUMPER_READER=on` or `off` in
`~/.config/resonance-runner/env` records a choice made in Desktop, which later
setups keep. Off means `FRC_JUDGE_VENV` points nowhere, so Parallax's
`start_judge.sh` gives up at once. `JEV_URL` must stay set: without a reader
address or token, Parallax aborts its whole naming step, including the small
local digit reader. See [Bumper reader](../docs/own-gpu.md#bumper-reader).

`parallax-app.service` has `OOMPolicy=continue`. The reader runs inside that
service, and systemd's default stops the whole service when the kernel kills one
of its processes for memory, which loses the match. Desktop's runner upgrade adds
the line to older installs. It only needs a `daemon-reload`, not a restart.

### frc-vision-scout in front of Parallax

`fvs_engine.py` (next to the runner, `--local-gpu` only) lets
[frc-vision-scout](https://github.com/jonathannorris/frc-vision-scout) try each match
before Parallax does. [The user docs](../docs/own-gpu.md#a-faster-video-engine-experimental)
say what people see. How it fits together:

- **The driver.** Live mode starts one driver per match. `parallax_runner.py swarm live`
  points Parallax's `swarm.LOCAL_POD_JOB` at `fvs_engine.py`, which takes the same
  arguments as Parallax's `pod_job.py` and writes the same `--out` file. It either stores
  a result, or replaces itself (`exec`) with `pod_job.py`. With the engine off it does
  that at once. Parallax's code isn't changed.
- **The result** becomes an ordinary Parallax replay: `web/replays/<id>/meta.json` and a
  row in `frc_scorer.db`. Metrics, match paths, "already analysed" and the team board
  work as they do for Parallax's own. Positions it only estimated are used for one
  second, like a coasting robot, and robots it lost the name of have no team.
- **When Parallax takes over:** any verdict except `ok`, `ok_auto_identity` and
  `ok_matcher_identity`, a robot marked doubtful, a clock that doesn't match the game's
  20 and 140 seconds, no approved camera, a crash, or 30 minutes. Parallax's own second
  try of a match goes straight to Parallax.
- **The camera.** A position waiting for its answer is kept in the state folder, because
  frc-vision-scout reuses any position in its own folder, approved or not. Once approved,
  matches run with `--no-auto-calibration`.
- **Choice and answers** are the `engine` and `camera` fields of `runner-<name>`, next to
  `command`. On the hosted site only admins can write them, through
  `POST /teams/:team/runners/:runner/command`. The picture is `ai-camera-<name>`, deleted
  once it's answered.
- **Files:** the program, its Python and models in `~/.local/share/frc-vision-scout`
  (`RESONANCE_FVS_DIR` moves it), and `~/.local/state/resonance-runner/fvs` for the
  choice, waiting cameras, reasons and a log per match. The version and the models'
  revision are pinned at the top of `fvs_engine.py`, and the models are checked against
  their published SHA-256 sums. It runs with a cleaned environment, so it never sees the
  team's keys. It's AGPL-3.0 as a whole: install and run it as its own program, and don't
  copy its code here.

### Limits and safety

| Option | What |
| --- | --- |
| `--gpu` | GPU types the Start form offers first (repeatable). `default` (the default) lets Parallax pick a 48 GB card; add e.g. `--gpu "NVIDIA A100 80GB PCIe"` to offer a card outside `--gpu-memory` |
| `--gpu-memory` | Also offer any RunPod NVIDIA card with this much memory, with its price (default `32-48`; `none` offers only `--gpu`) |
| `--max-pods` | Most GPUs one run may rent (default 2) |
| `--max-hours` | Longest run (default 10). The form's hours can't exceed it |
| `--cloud` | `SECURE` or `COMMUNITY` (default: Parallax's choice) |
| `--ssh-key` | The pods' SSH key (passed to Parallax as `RUNPOD_SSH_KEY`) |
| `--parallax-dir`, `--app` | The Parallax checkout, and its local app (default `http://127.0.0.1:8004`) |
| `--local-gpu` | Rent nothing: run events on this machine's GPU (see [Your own GPU instead of RunPod](#your-own-gpu-instead-of-runpod)) |
| `--no-sam3-compile` | With `--local-gpu`: don't compile SAM 3 (`torch.compile` is very slow on AMD GPUs) |
| `--gpu-cmd` | With `--local-gpu`: a command printing this machine's GPU as `nvidia-smi` CSV, as for the agent. `connect-gpu.sh` uses it for AMD under WSL |

- If GPUs don't come up, anything that was created is terminated, and the
  card says why.
- **Stop** pulls the results that are done, then terminates the GPUs. If
  Parallax refuses because a match was mid-analysis, it terminates anyway.
- A run that is still going 2 hours past its time limit is stopped.
- A Start sent while the runner was off is ignored after 15 minutes, instead
  of renting GPUs hours later. A Stop always counts.
- If the runner restarts mid-run (a reboot, an update), it picks the run up
  again. While it's down, rented GPUs keep running and billing, so check
  RunPod's console if the computer may stay off.
- Logs: `journalctl --user -u resonance-runner`, plus Parallax's full output
  in `~/.local/state/resonance-runner/logs/`.

## Cloud GPUs (hosted site)

On the hosted site a team doesn't need a computer of its own. A team admin saves
the team's keys in **Settings → AI insights → RunPod**:

- a RunPod API key (read and write), which pays for the GPUs,
- a Hugging Face token whose account has been let into
  [facebook/sam3](https://huggingface.co/facebook/sam3),
- a The Blue Alliance read key,
- optionally a Jev token (without it, Parallax reads robot numbers with its own
  model on the GPU).

Then **Start** on the AI page rents the GPUs on the team's own RunPod account,
and they're given back when the event's done or on **Stop**. Each key is
checked with its service when saved, stored encrypted by the sign-in service,
and never shown again.

### Running the cloud runner (site operators)

`cloud_runner.py` does this for every team from one always-on Linux machine.
It needs `cloud_runner.py`, `parallax_runner.py`, `pod_videos.py`,
`resonance_agent.py`, `insights.py`, `insights_api.py`, `insights_llm.py` and `pod_insights.py` in
one folder, a Parallax checkout with its `.venv` (as in the
runner setup above, but with no `.env`: each team's keys come from the sign-in
service), `ffmpeg` and `deno`, and an SSH key for the pods. Each team with a run
gets its own workspace (a copy of the checkout's code, about 140 MB, with the
model weights hard-linked) with its own `.env`, database and swarm
state, and its own Parallax app on
`127.0.0.1:8100` and up while the run lasts.

```sh
mkdir -p ~/.config/resonance-cloud
printf 'RESONANCE_RUNNER_SERVICE_TOKEN=%s\n' '…' > ~/.config/resonance-cloud/env   # = the Worker's RUNNER_SERVICE_TOKEN
chmod 600 ~/.config/resonance-cloud/env
cp systemd/resonance-cloud.service ~/.config/systemd/user/
systemctl --user enable --now resonance-cloud
```

| Option | What |
| --- | --- |
| `--max-runs` | Teams' runs at once (default 2). Each takes about 0.5 GB of memory here. Its GPUs' video downloads pass through this machine's connection (about 125 MB a match) but aren't stored |
| `--max-pods`, `--max-hours`, `--gpu`, `--gpu-memory` | What a team may rent, as for the runner. Prices come from RunPod with the team's own key |
| `--workspaces`, `--port-base` | Where teams' workspaces go (`~/parallax/teams`), and their apps' first port (8100) |

The sign-in service hands a team's keys and a database token (read team data,
write AI results and GPU status only) to the runner only while that team has a run. (With a saved [Claude or OpenAI key](#claude-or-openai-api-key), it can get that key and
a database token without one, while those insights are on.) After a run the
workspace's `.env` is deleted. If the runner goes quiet for 30
minutes during a run, or a run goes 3 hours past its limit, the sign-in
service terminates the team's GPUs itself with the team's RunPod key. A Stop
while the runner is offline does the same.

## Self-hosted server

Talk to CouchDB directly instead of using a key. The GPU machine must be able
to reach the server. A rented GPU usually can't reach a stands network, so for
a cloud GPU run the agent on a laptop on the stands network with `rp tunnel`
(as above):

```sh
python3 resonance_agent.py --couch http://192.168.1.20:5984 --db scouting \
    --parallax http://localhost:8014 \
    --gpu-cmd "rp ssh -- nvidia-smi --query-gpu=\$QUERY --format=csv,noheader,nounits"
```

Add `--user` and `--password` (or `RESONANCE_COUCH_PASSWORD`) if your CouchDB
needs a login. **Settings** on the self-hosted dashboard shows these commands
with your server's address filled in.

## AI insights

Insights start off. Use the team setup guide or **Settings → AI insights**
to connect a machine and enable them. For desktop installation, see
[Resonance Desktop](../desktop/README.md).

With your **own API key**, on your **own GPU** or on an **idle GPU in your RunPod run**, a model ranks up to 60 teams and suggests up
to 16 undrafted partners for your robot. The agent calculates the numbers, not
the model. Its baseline weighs scouting at 50%, Statbotics EPA at 25% and
Parallax teleop cycles at 25%, dropping missing measures. The model orders
teams and explains its choices. If it returns too few valid teams, you get the
baseline order instead. Check the reasons against your scouts' reports.

Updates require changed inputs and run at most every 15 minutes
(`--insights-every MINUTES`). The AI page shows the status. Disable new
insights in **Settings → AI insights** or with `--no-insights` on the runner.
`--no-results` disables both results imports and insights. Hosted credentials
supply your team number. Self-hosted, give `--team NUMBER` or `RESONANCE_TEAM`
for picks; without it you get rankings only. Only the public event key or year
goes to Statbotics for EPA. Only the API key option sends summaries to a model service.

### Claude or OpenAI API key

`insights_api.py` sends the same prompt to a hosted model instead of a GPU,
with the free-text answers left out as for RunPod.

- **Hosted site:** `cloud_runner.py` does this for every team with a saved key
  and `aiInsightsSetup: "api"`. It needs no run, checks each team's settings
  every 30 seconds, and writes its status to `gpu-ai-insights`.
- **Self-hosted, or your own computer:** put `insights.py` and
  `insights_api.py` beside `resonance_agent.py`, set `ANTHROPIC_API_KEY` or
  `OPENAI_API_KEY`, and add `--insights-provider anthropic` (or `openai`).
  `--insights-model` picks another model. Add `--no-parallax` if this computer
  has no Parallax. Then enable **Claude or OpenAI API key** in the dashboard.

**Updating the hosted runner for this:** copy `insights_api.py` along with the
other files and restart `resonance-cloud`. Until then the dashboard doesn't
offer the option.

### Local AI as a backup for an account

With `aiInsightsSetup: "account"`, Resonance Desktop's background program ranks.
A local GPU agent stands by, reading the `gpu-*` status docs with
`insights.via` about once a minute. If none is online without an error, it
ranks the active event from the same summaries the account gets and reports
`insights.covering: true`. `dataHash` in `ai-insights-*` identifies the data
apart from the model, so it skips data the account already ranked.
`scoutingHash` leaves EPA out, for when the backup can't reach Statbotics. RunPod and API key
runners never do this.

**Parallax on our own GPU + ChatGPT or Claude account** in the dashboard is this same setup with
`gpuSource: "own"`. The local runner takes video commands as usual.

### RunPod

Check **AI insights on this run** before **Start** (hosted: team admins only).
Both the cloud runner and the standalone RunPod runner require the Start
command's `runpodInsights: true` for **each run**. The choice survives a
runner restart. If the dashboard's active event differs from the live run,
insights wait until they match.

The runner sends summarized stats and fixed-choice pit answers for that event
only over SSH to one idle pod in the team's swarm, not raw notes, photos or
Resonance credentials. The GPU downloads and caches the model there. Setup
can use billed time. No extra pod is rented, no GPU or `--insights-python` is
needed on the coordinator, and a match assignment or Stop takes priority.
A busy run may never produce insights. Failures don't stop scouting.

**Updating an existing runner:** between runs, copy all six files from the
[runner setup](#setting-up-the-computer) together from the same release,
including `insights.py`, `insights_llm.py` and `pod_insights.py`. Include
`cloud_runner.py` and `insights_api.py` too for the hosted service. Restart the matching service
(`systemctl --user restart resonance-runner` or `systemctl --user restart resonance-cloud`).
Older installs without the helpers can still scout, but can't generate RunPod insights.

### Own GPU

The recommended split uses `gpuSource: "cloud"` and `aiInsightsSetup: "hybrid"`.
Only the local agent generates rankings. The desktop's **AI insights only** option
adds `--insights-only` to `--local-gpu`, skips the Parallax checkout and server,
and ignores video commands. An existing full local runner can use the same split
without reinstalling; it refuses new local video starts in this mode.

The standalone agent and `--local-gpu` runner check between Parallax jobs.
An idle local runner uses the team's active event, even without a video run;
it never silently reuses the previous run's event. During a live run, Parallax's
event is the fallback. Calibration, video jobs and shutdown preempt inference.
Your prompts stay on your machine.

For manual setup, put `insights.py` and `insights_llm.py` beside
`resonance_agent.py`. Set `--insights-python PATH` or `RESONANCE_INSIGHTS_PYTHON`
to the Python with GPU PyTorch, Transformers and a cached model. Without it,
local insights are off.

## Options

| Option | What |
| --- | --- |
| `--key` / `RESONANCE_AGENT_KEY` | Agent key from Settings → AI insights → Our own computer (hosted site) |
| `--couch URL --db NAME` | Write to a self-hosted CouchDB instead (`--user`, `--password` if needed) |
| `--auth-url` | Sign-in server, if not `https://auth.chatfieldrobotics.org` |
| `--parallax URL` | Parallax's API (default `http://127.0.0.1:8004`; `http://localhost:8014` through `rp tunnel`) |
| `--no-parallax` | GPU status only |
| `--no-results` | Report status but don't copy results |
| `--name` | Machine name on the AI page (default: hostname) |
| `--cost-per-hour` | $/hour, for the running cost |
| `--gpu-cmd` | A command that prints `nvidia-smi` CSV, for a GPU on another machine (`$QUERY` becomes the field list) |
| `--interval` | Seconds between updates (default 15) |
| `--idle-interval` | While Parallax has no job running, seconds between updates unless something changes (default 60; `0` sends every `--interval`). The agent still takes a reading every `--interval`, so the charts keep their detail. Every update is downloaded by every open dashboard and tablet, so fewer of them while idle saves event Wi-Fi |
| `--insights-provider`, `--insights-model` | Rank teams with a [Claude or OpenAI API key](#claude-or-openai-api-key) instead of a GPU |
| `--once` | Send one update and exit |

## What it writes

```jsonc
// gpu-vast-5090: replaced every 15 s (every 60 s while Parallax is idle; intervalS says which)
{
  "type": "gpu", "name": "Vast 5090", "provider": "vast", "updatedAt": 1765500000000,
  "startedAt": 1765490000000, "uptimeMs": 10000000, "costPerHour": 0.62,
  "gpus": [{ "name": "NVIDIA GeForce RTX 5090", "util": 31, "memUsedMb": 12900, "memTotalMb": 32607, "tempC": 61, "powerW": 212 }],
  "cpu": { "util": 88, "cores": 32 }, "memory": { … }, "disk": { … },
  "parallax": { "reachable": true, "event": "2026cocc", "teams": ["118", "254", …], "job": { "match": "2026cocc_qm42", "progress": 0.4, … },
                "analysed": 41, "failed": 0, "avgMatchS": 298, "recent": [ … ] },
  "historyFields": ["t", "gpuUtil", "memUsedMb", "tempC", "powerW", "cpuUtil"],
  "history": [[1765499985, 30, 12850, 61, 210, 86], …]
}

// ai-2026cocc-254: rewritten when Parallax finishes a match with team 254 in it
{
  "type": "ai", "source": "parallax", "event": "2026cocc", "team": "254",
  "summary": { "cyclesTeleop": 7.2, "cyclesAuto": 1, "cycleS": 13.6, "avgSpeed": 1.25, "movingFrac": 0.65,
               "oppSideS": 13, "autoRoutines": 2, "coverage": 0.7, "matches": 6 },
  "ranks": { "cycles": { "rank": 2, "of": 40 } },
  "routines": [ … ], "matches": [ … ],
  // Parallax's shift_heatmap, every shift summed: seconds per 0.5 m cell, own wall at x = 0
  "heatmap": { "cellM": 0.5, "seconds": 410.2, "cells": [[1, 5, 10.4], …] }
}

// ai-match-2026cocc-qm42: written once per analysed match (again if it's re-analysed)
{
  "type": "ai-match", "source": "parallax", "event": "2026cocc", "key": "2026cocc_qm42", "match": "42",
  "replay": "…", "field": [16.541, 8.069], "autoS": 20,
  // Each robot's whole-match path in field metres (blue wall at x = 0), about one point a second,
  // in pieces that never join across a gap, split where auto ends.
  "robots": [{ "team": "254", "alliance": "red", "station": 1, "seenS": 118.5,
               "pieces": [{ "auto": true, "points": [[13.1, 4.2], …] }, …] }, …]
}
```

While matches are checked again the runner writes `ai-recheck-<event>`: `{ "type": "ai-recheck",
"event", "matches": { "23": { "asked": <ms>, "state": "running" | "done" | "failed", "by", "at" } } }`.

With `--local-gpu` the runner also writes `ai-camera-<name>` while frc-vision-scout waits
for someone to check the camera: `{ "type": "ai-camera", "runner", "fit", "event", "match",
"image": "data:image/jpeg;base64,…", "updatedAt" }`. It's deleted once that's answered. The
`gpu-<name>` document's `runner.engine` block has the choice, the install state, the counts
and the reasons.

A match's paths come from Parallax's single-match file
(`/api/scouting/<event>/match/<match>`), cut from about 2 MB to about 12 KB.

Parallax's metrics are written for the 2026 game. If its payload versions
change, the agent skips metrics it doesn't recognise instead of guessing.

## Development

```sh
python3 -m unittest -v      # from agent/: the agent, the runner and the cloud runner
```

CI runs the tests on every change to `agent/` (`.github/workflows/agent-ci.yml`).
