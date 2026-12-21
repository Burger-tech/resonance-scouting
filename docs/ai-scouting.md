# AI scouting with Parallax

Let Parallax scout matches from video while your people cover the pits.
[Parallax](https://github.com/Paradox2102/frc-vision-scorer) is FRC 2102's
open-source vision scorer. It watches each match's video on a GPU and measures
every robot: scoring cycles, cycle time, speed, time spent defending, and auto
routines.

Resonance runs Parallax for you, or alongside you, and brings its results into
your team's database, where the dashboard and the tablets show them. Cloud GPU
runs use [our fork of Parallax](https://github.com/Burger-tech/frc-vision-scorer/blob/main/RESONANCE.md),
which skips work Resonance doesn't need so each match finishes sooner. When you
run Parallax yourself, any copy of it works.

## What you get

- **An AI team board.** The team board gets an **AI** view that ranks teams by
  [Overall](scores.md#overall-ranking), using teleop scoring cycles in place of scout ratings.
- **AI stats on each team's page:** averages, the auto routines it ran, and
  numbers for every match. See [Scores and rankings](scores.md#ai-numbers).
- **A map of each team's autos.** A team's page draws every auto it ran at
  the event on one field, with the field's hubs, bumps, trenches, depots and
  towers outlined: a ring where each auto started and a dot where it ended, so
  its starting spots and the routes it repeats stand out. Pick a match (or
  hover one) to see that auto alone, with arrows the way it drove and a dot
  every 5 seconds. **Replay** plays all of its autos at once, in match time.
  Under it are the distinct auto routines Parallax found.
- **Where each robot drives.** A team's page shows a heatmap of where it spends
  its time, how its time splits between its own zone, the middle and the far
  zone, and its paths from every analysed match drawn on one field, so the
  routes it repeats stand out. Both are drawn from the team's own alliance
  wall (left), so its red and blue matches line up.
- **Robot paths for each match.** A match's page draws where every robot
  drove, on an outline of the real field with the blue wall on the left. Pick
  a team to single it out (arrows show the way it drove), or show only auto or
  teleop. **Replay** plays the match back: each robot is a square driving in
  match time, with play, pause, a slider to jump around, and 1×, 2× and 4×
  speed. A faded, dashed square is where Parallax last saw a robot it lost. Below that are each team's auto
  map and a heatmap of where it usually drives, which helps when planning
  for the next match against it. Matches only Parallax analysed are listed on
  **Matches** too.
- **The event's team list** for the [pit checklist](pit-scouting.md).
- **The GPU page:** how hard the GPUs are working, what they cost so far, and
  what Parallax is working on. A standalone agent excludes long gaps between
  updates from its session time and estimated cost. For RunPod, time counts
  while at least one GPU is rented, and costs add up across all rented GPUs.
  Stopped GPUs don't count toward compute costs, but storage may still cost
  money. If updates stop, the page freezes its estimates. Check RunPod for
  actual charges: losing contact with the runner doesn't stop a rental.

Results come in as matches finish: Parallax follows the event on The Blue
Alliance and starts on each match as soon as its video is posted. One L40S takes
about 8 minutes a match. It falls a little behind during each session and catches up over lunch and overnight, so one GPU is enough for most events (see [Cloud GPUs](cloud-gpus.md)).
Cloud runs skip what Resonance doesn't use (fuel tracking, the match
commentary and the drawn overlay video), compile the tracking model for the GPU
and use it more sparingly in teleop, which together save about 70% of the time.

Results are saved with the event's key, so one event's numbers never mix with
the next.

Replays need each path point's match time, which agents from this release on
save. Cloud GPUs need nothing from you. If you run the agent yourself, update
it (`git pull` where it runs, then restart it). On its next import it fetches
the paths it already stored again, a dozen matches per import, so older matches get exact timing within a
few imports. Until then **Replay** still plays them with estimated timing (about
a second per path point, autos from the start of the match, teleop from the end
of auto), and says so under the field.

## AI insights

Between Parallax jobs, a small language model can rank teams and suggest
partners for your robot. Insights start off for new teams. A team admin can
complete the guide when registering or open **Settings → AI insights** later.
Skipping does not enable insights. Once setup is complete you can turn them
off or resume them on that source. Turning them off stops new insights,
not Parallax match scouting. The last results stay visible.

- **RunPod video + local AI insights (recommended):** install **AI insights only**
  on a local PC, or upgrade an existing runner. Choose an active event. Rankings
  work with or without a rental. Start video processing separately on RunPod;
  it does not send ranking prompts to the pod.
- **[Your own GPU](own-gpu.md#ai-insights):** the agent uses spare GPU memory
  on that computer. Set the active event under **Events**. The runner can
  generate insights while idle, even without starting Parallax video analysis.
- **[RunPod](cloud-gpus.md#ai-insights-on-runpod):** check **AI insights on
  this run** before pressing **Start** on the GPU page. It's unchecked for
  every new run. An updated runner sends scouting summaries to a GPU you're
  already renting. Model setup time may be billed. If Parallax keeps the GPU
  busy, you may not get new insights that run.

Where to find the results:

- **Teams:** sort either board by **AI rank** or hover over a rank for the
  reason. Open a team to see **AI analysis**, including its baseline rank
  before the model reordered the teams. **Overall** stays the default.
- **Strategy → Pick list:** expand **AI pick list** for suggested first or
  second picks and why they might fit. The agent needs your team number for
  this. Teams you've marked as drafted are crossed out. **Apply AI order**
  puts the suggestions at the top of your shared list. It asks before
  replacing a manual order and leaves notes and drafted marks alone.
- **GPU:** check the **AI insights** line under the runner for progress.
  Rankings appear after the first completed analysis. Check the model and
  generation time on a team page or pick list to see how recent the advice is.

The agent computes the numbers. The model suggests an order and writes the
reasons. Check those reasons against the numbers, pit notes and match video
before you pick. If the model can't give a usable order, the dashboard can
show the computed baseline instead.

## Ways to run it

| | What you need | Best for |
| --- | --- | --- |
| **Cloud GPUs** | Your team's RunPod, Hugging Face and The Blue Alliance keys. Nothing to install. | Teams on scout.chatfieldrobotics.org. See [Cloud GPUs](cloud-gpus.md). |
| **Your own GPU** | A computer with a 16 GB+ NVIDIA or AMD GPU (Linux, or Windows with WSL). Use the Resonance Setup app. | Teams with a gaming PC or workstation. See [Your own GPU](own-gpu.md). |
| **Run Parallax yourself** | A laptop to set up Parallax, a rented GPU, and the Resonance agent. | Teams that already use Parallax, or want full control. |
| **A runner on your own computer** | An always-on Linux computer with Parallax set up. | Self-hosted servers that want Start and Stop on the GPU page. |

The second and third ways are covered step by step in the
[event-day guide](../agent/README.md#event-day-guide) and the
[runner guide](../agent/README.md#runner-runpod-gpus-from-the-gpu-page).

## Running Parallax yourself

The short version:

1. Set up Parallax on a laptop and rent a GPU, following Parallax's README.
2. On the dashboard, an admin picks **Our own computer** under
   **Settings → AI insights** and clicks **Create connection key**. It's shown
   once. Expand **Advanced: standalone Parallax agent** for the commands. The agent can read team data for insights. It can write
   GPU status and AI results, but can't change people's reports.
3. Start the Resonance agent on the GPU machine. It sends the GPU's status every
   15 seconds while Parallax is analysing a match (once a minute while it waits,
   or straight away when something changes) and copies Parallax's results into
   your team's database.
4. When the event is over, stop the GPU (it bills until you do) and revoke the
   key under **Settings → AI insights → Our own computer**.

Self-hosted servers don't need an agent key; **Settings → AI insights →
Advanced: standalone Parallax agent** shows the command with your server’s address.

## Choosing AI for matches

To let Parallax take over match scouting, set **Settings → Match scouting** to
**AI does matches**. See [People, AI or both](scouting-modes.md).
