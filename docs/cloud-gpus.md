# Cloud GPUs

Run [Parallax](ai-scouting.md) on GPUs rented on your team's own RunPod
account, with no computer of your own. An admin saves the team's keys once,
then presses **Start** on the AI page at each event. Resonance rents the GPUs,
runs Parallax on them, and gives them back when the event is done.

RunPod bills your team directly, by the hour, only while a run is going.
Resonance doesn't charge anything. To use a GPU your team already has instead,
see [Your own GPU](own-gpu.md).

## What you'll need

- **A RunPod account** with some credit on it, and an API key with read and
  write access (runpod.io → Settings → API Keys).
- **A Hugging Face token** (huggingface.co → Settings → Access Tokens, read).
  The same account must have access to
  [facebook/sam3](https://huggingface.co/facebook/sam3), which Parallax's
  tracker needs. Request it early: approval can take a while.
- **A The Blue Alliance read key** (thebluealliance.com/account → Read API
  Keys), to follow the event and find the match videos.
- **A Jev token** is optional. Without it, Parallax reads robot numbers with
  its own model on the GPU, which takes a few more minutes to set up.

## Save the keys

An admin enters the RunPod and Hugging Face keys under **Settings → AI insights →
RunPod**, and The Blue Alliance key under **Settings → The Blue Alliance** (the
dashboard uses that one for official scores and the Overall ranking too), and
chooses **Check and save**. You can also do this in the setup guide.

- Each key is checked with its service before it's saved.
- Keys are stored encrypted and never shown again. Settings only shows that a
  key is saved and its last four characters.
- The Hugging Face and The Blue Alliance keys are copied onto your team's GPUs,
  which only your RunPod account can reach. The RunPod key never leaves
  Resonance's runner.

## Start a run

On the **AI** page, under **Cloud GPUs**, fill in **Start an event run**:

| Field | What |
| --- | --- |
| **Event key** | The event's key from The Blue Alliance, like `2026cocc`. It's the end of the event's address there. |
| **GPU** | Which card to rent, with RunPod's price per GPU-hour. See [Choosing a GPU](#choosing-a-gpu). |
| **How many** | One L40S is enough for most events. It takes about 8 minutes a match, and quals come about every 7, so it falls about 10 minutes behind per hour of play, then catches up over lunch and overnight. Qualification data is usually all in before alliance selection, because lunch comes between the last qual and picks. Rent a second only for very tight schedules (6-minute cycles, a short lunch) or as a spare if a pod fails mid-event. An L40S costs about $1.09 an hour, about $11 for a 10-hour day. |
| **Follow the event for (hours)** | How long Parallax keeps watching for new match videos. |
| **AI insights on this run** | Optional. Use an idle rented GPU for rankings and pick suggestions. [What the runner sends and what it costs](#ai-insights-on-runpod). |

After you confirm, the GPUs start, Parallax sets itself up on them, and
**Cloud GPUs** shows the run's progress, each GPU, what it has cost so far, and when it
will give the GPUs back. Results reach the team board as matches finish.

Matches already on the team board are skipped, including ones
[your own GPU](own-gpu.md) analysed, so you don't pay for them twice. See
[Using more than one GPU at an event](ai-scouting.md#using-more-than-one-gpu-at-an-event).

Only admins can press **Start** and **Stop**.

Cloud runs use [our fork of Parallax](https://github.com/Burger-tech/frc-vision-scorer/blob/main/RESONANCE.md)
and turn off the parts Resonance doesn't read: fuel tracking, the match
commentary, the robot-height notes and the drawn overlay video. Robot
positions, paths, team numbers and auto paths are unchanged. SAM3, the model that
follows each robot, is compiled for the GPU, follows every robot through all of
auto, and in teleop only steps in for about a third of the hard moments (the rest come
from the per-frame robot detector). On an L40S a match took about 495 seconds
this way, against 1598 with Parallax's own settings.

#### Speed tests

We tested on 2026code qualification match 1 (an L40S), one run per setting.
**Time** is processing time; **wall** is from upload to finished results.
**Seen** counts robot-seconds where a robot was tracked (all six robots
together; higher is better), and **unidentified** counts teleop robot-seconds
with no team number (lower is better).

| Settings | Time | Wall | Seen in auto | Seen in teleop | Unidentified in teleop | Notes |
|---|---|---|---|---|---|---|
| Parallax's own settings | 1598 s | | | | | |
| Skip unused parts (no compile) | 929 s | | 92.7 | 562.5 | 133.0 | starting point for the rest |
| + compile SAM3 | 684 s | 742 s | 92.5 | 570.2 | 132.7 | same coverage |
| No compile, SAM3 on every frame | 851 s | | 76.6 | 584.5 | 192.5 | worse: lost auto paths, more unidentified robots |
| No compile, track at 5 frames a second | 473 s | 521 s | 83.7 | 589.6 | 130.7 | lost auto paths (7725: 3 s of 18.7) |
| No compile, SAM3 on half of hard moments | 379 s | 438 s | 74.0 | 570.1 | 142.2 | lost auto paths |
| Compile, SAM3 on half of hard moments but all of auto, batched detector | 579 s | 651 s | 92.7 | 586.2 | 126.8 | auto paths back |
| + batched robot IDs, SAM3 on a third of hard moments | 432 s | 495 s | 92.5 | 598.2 | 129.5 | **current settings** |

The first match on a fresh GPU takes about 3 minutes longer while SAM3
compiles. We also tried running two matches at once on one GPU (about 15% more
matches an hour, not worth the memory risk) and running SAM3 on several robots in
one pass (slower). The full write-up, with each setting's name, is in the fork's
[RESONANCE.md](https://github.com/Burger-tech/frc-vision-scorer/blob/main/RESONANCE.md).

### Match videos and calibration

Each GPU downloads its match videos from YouTube itself. YouTube blocks
data-center addresses, so the downloads go out through the Resonance runner's
connection instead, but nothing is saved on the runner: the video goes
straight to the GPU.
A runner can send them through a residential proxy instead
(`RESONANCE_VIDEO_PROXY`; see the agent README's
[Videos through a residential proxy](../agent/README.md#videos-through-a-residential-proxy)).

Before its first match, Parallax works out where the event's cameras are from
the first few qualification matches (camera calibration). That takes a few
minutes once those videos are out, and the GPU accepts the result itself, since
nobody is at the GPU to check it. If it can't work out the main camera, the
matches fail with "No calibration found"; see
[Troubleshooting](troubleshooting.md#matches-fail-with-no-calibration-found).

### Setup time

Each GPU downloads about 7 GB the first time it starts: Parallax's Python
packages, then the SAM 3 model. On a GPU with a fast connection that takes
10 to 15 minutes. RunPod picks the machine, and some have much slower internet,
so setup can take 40 minutes or more. The run's hours only start counting once
setup is done, but the GPU bills while it sets up too, so a slow machine costs
more.

If a GPU is still on **Setting up** after about 20 minutes, it's probably on a
slow machine. Press **Stop**, then **Start** again: RunPod will likely give you a
different machine. You only pay for the minutes the first one ran.

Press **Start** at least 20 minutes before the first match you want
analysed, so the GPUs are ready when its video comes out.

## AI insights on RunPod

If you chose **RunPod video + local AI insights**, the rental processes video
only. The [local runner](own-gpu.md#ai-insights) handles insights before,
during and after the rental. The per-run checkbox below is for teams running
both tasks on RunPod instead.

Finish **Settings → AI insights → RunPod** first. This checks your saved
keys without renting anything. On the **AI** page, check **AI insights on
this run** before **Start**. This
is optional for each run on both the hosted cloud runner and a standalone
RunPod runner. The box starts unchecked and is unavailable when the team's
**Settings → AI insights** switch is off. You need an updated server runner.
If you operate your own, [update the runner](../agent/README.md#runner-runpod-gpus-from-the-ai-page)
and restart it before the event.

- **Cost:** the runner never rents another GPU for insights. It uses an idle
  pod from this run and stops the analysis when Parallax needs it. The pod
  downloads and caches Qwen (about **1–6 GB**). RunPod may bill for setup
  and download time. A busy run may leave no time for insights.
- **Data:** the runner sends summaries over SSH to the rented pod: team
  numbers, ratings, issues, cycles, EPA and selected pit fields. For pick
  suggestions, these include your robot and eligible partners. The insights
  request doesn't include raw notes, photos or credentials. Parallax still
  needs the [keys described above](#save-the-keys) for match scouting.
- **Results:** check the **AI insights** status under the runner on the GPU
  page. Rankings appear on **Teams** and partner suggestions under
  **Strategy → Pick list**, just as they do with [local insights](ai-scouting.md#ai-insights).

## Choosing a GPU

The **GPU** list shows every NVIDIA card with 32 to 48 GB of memory that
RunPod rents, such as the RTX 5090, RTX PRO 4500, RTX A6000, A40 and L40S.
Each comes with RunPod's price for one GPU-hour, cheapest first.

- **Any free 48 GB card (Parallax picks)** is the default. Parallax rents
  whichever of the L40S, RTX A6000, A40 and RTX 6000 Ada RunPod has free, so
  it's the least likely to fail for lack of stock. The price shown is the
  range across those four.
- **A specific card** rents only that card. If RunPod runs out of it, no GPU
  comes up and the run stops without charging anything. Cards marked
  *few free* may run out; cards marked *none free now* can't be picked.
- **32 GB cards** (RTX 5090, RTX PRO 4500) work. Parallax spots the smaller
  card and analyses in smaller pieces, so a match can take a little longer.

Under the list, the form estimates the price × how many GPUs × the hours.
This isn't a cap: setup and finishing the last matches can add time, and
returning GPUs early can cost less. The prices are RunPod's list prices
on its secure cloud, looked up with your team's RunPod key and refreshed every
few minutes. RunPod's bill is what counts.

If the list only shows Parallax's choice and says why, the RunPod key may have
been revoked or RunPod may be down. Save the key again under **Settings →
AI insights → RunPod**, or try again later.

## Stop a run

The run ends on its own when its hours are up and the last matches are done.
To end it early, press **Stop and give the GPUs back**. A match that's still
being analysed is lost.

## Safety nets

Rented GPUs cost money every hour, so Resonance watches for runs that get stuck:

- If Resonance's runner goes quiet for 30 minutes during a run, the GPUs are
  shut down with your RunPod key.
- A run still going 3 hours past its time is shut down the same way.
- GPUs that still aren't ready 90 minutes after **Start** are given back.
- **Stop** still works while the runner is offline: Resonance asks RunPod to
  shut the GPUs down directly. If RunPod doesn't confirm, **Stop** says so;
  press it again, or stop them on runpod.io.
- If RunPod fails to shut a GPU down, Resonance keeps trying every 10 minutes
  until it does.
- While a run is going, you can't remove the keys it needs or delete your team.

It's still worth a glance at your RunPod console after an event, to be sure
nothing is left running.
