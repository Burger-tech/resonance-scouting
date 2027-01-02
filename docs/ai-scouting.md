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
- **Where each robot drives.** Under **Where it drives**, a team's page shows a heatmap of where it spends
  its time, how its time splits between its own zone, the middle and the far
  zone. **Typical paths** draws its paths from every analysed match on one field, so the
  routes it repeats stand out. Both are drawn from the team's own alliance
  wall (left), so its red and blue matches line up.
- **Robot paths for each match.** A match's page draws where every robot
  drove, on an outline of the real field with the blue wall on the left. Pick
  a team to single it out (arrows show the way it drove), or show only auto or
  teleop. **Replay** plays the match back: each robot is a square driving in
  match time, with play, pause, a slider to jump around, and 1×, 2× and 4×
  speed. A faded, dashed square is where Parallax last saw a robot it lost.
  **Their autos** puts each robot's latest auto on one field, and all of one
  robot's autos when you pick it. **Where they drive** has a heatmap for each
  robot. Both work before a match is played, which helps when planning it.
  Matches only Parallax analysed are listed on **Matches** too.
- **The event's team list** for the [pit checklist](pit-scouting.md).
- **The AI page:** the match Parallax is watching and how long it has left,
  then every match of the event as a small frame: filled once it's analysed,
  red while it's being analysed, dashed when it's been played and is waiting,
  and crossed out in yellow if its video failed. Click a filled frame to open
  the match (while the dashboard is showing that event). **Latest videos** lists
  what finished last and how long it took.
- **Each computer**, below that: its event run, what it costs so far, and
  gauges for its GPU, memory and disk. **Last 30 minutes** opens the charts. A
  computer that has gone offline shows no gauges. A standalone agent excludes long gaps between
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

### Using more than one GPU at an event

You can analyse part of an event on RunPod and the rest on your own computer, or
switch back and forth. Each run checks the team board when it starts and every
minute after that, and skips matches that already have results there, whichever
machine did them. The team board adds the machines' results together:

- A match two machines both analysed counts once. If only one of them could follow
  a robot, that one's numbers are used for it.
- Totals and match lists are exact. Averages are weighted by how many matches
  each machine did, so they can differ slightly from what one machine with every
  match would show.
- Event ranks compare every team, not just the ones one machine saw.

Both machines need this version: update Resonance Desktop on your computer (the
hosted RunPod runner is updated for you). An older version still analyses every match
again and replaces the other machine's team numbers with its own. If that already
happened at an event, the next run fills in what's missing.

Don't run both at the same moment on the same event. Matches already waiting in
one machine's queue aren't taken out when the other finishes them. If the
database can't be reached for two minutes at the start of a run, the run goes
ahead with the last list it had.

Replays need each path point's match time, which agents from this release on
save. Cloud GPUs need nothing from you. If you run the agent yourself, update
it (`git pull` where it runs, then restart it). On its next import it fetches
the paths it already stored again, a dozen matches per import, so older matches get exact timing within a
few imports. Until then **Replay** still plays them with estimated timing (about
a second per path point, autos from the start of the match, teleop from the end
of auto), and says so under the field.

## AI insights

An AI model can rank teams and suggest partners for your robot. It runs on
your own ChatGPT or Claude account, an API key, your own GPU or a rented one. Insights start off for new teams. A team admin can
complete the guide when registering or open **Settings → AI insights** later.
Skipping does not enable insights. Once setup is complete you can turn them
off or resume them on that source. Turning them off stops new insights,
not Parallax match scouting. The last results stay visible.

- **[ChatGPT or Claude on a computer](#insights-with-a-chatgpt-or-claude-account):**
  sign in to a ChatGPT or Claude plan in Resonance Desktop. No GPU and no API
  bill, but that computer has to stay on.
- **[Claude or OpenAI API key](#insights-with-an-api-key):** use your team's
  own API account. No GPU, no rental and, on the hosted site, nothing to
  install. Parallax can still run on RunPod, your own computer or not at all.
- **[Parallax on your own GPU + a ChatGPT or Claude account](#parallax-on-your-gpu-rankings-from-an-account):**
  your computer analyses match videos, and your AI plan ranks teams. No rental.
- **RunPod video + local AI insights (recommended for a team with a GPU):** install **Local AI**
  on a local PC, or upgrade an existing runner. Choose an active event. Rankings
  work with or without a rental. Start video processing separately on RunPod;
  it does not send ranking prompts to the pod.
- **[Your own GPU](own-gpu.md#ai-insights):** the agent uses spare GPU memory
  on that computer. Set the active event under **Events**. The runner can
  generate insights while idle, even without starting Parallax video analysis.
- **[RunPod](cloud-gpus.md#ai-insights-on-runpod):** check **AI insights on
  this run** before pressing **Start** on the AI page. It's unchecked for
  every new run. An updated runner sends scouting summaries to a GPU you're
  already renting. Model setup time may be billed. If Parallax keeps the GPU
  busy, you may not get new insights that run.

Where to find the results:

- **Teams:** sort either board by **AI rank** or hover over a rank for the
  reason. Open a team to see **AI analysis**, including its baseline rank
  before the model reordered the teams. **Overall** stays the default.
- **Strategy → Pick list:** expand **AI pick list** for suggested first or
  second picks and why they might fit. The agent needs your team number for
  this. Teams you've marked as taken are crossed out. **Use this order**
  puts the suggestions at the top of your shared list. It asks before
  replacing a manual order and leaves notes and taken marks alone.
- **AI:** check the **AI insights** line under the runner for progress.
  Rankings appear after the first completed analysis. Check the model and
  generation time on a team page or pick list to see how recent the advice is.

The agent computes the numbers. The model suggests an order and writes the
reasons. Check those reasons against the numbers, pit notes and match video
before you pick. If the model can't give a usable order, the dashboard can
show the computed baseline instead.

### Insights with a ChatGPT or Claude account

Resonance Desktop, our app for Windows and Linux, can rank teams with a ChatGPT or Claude plan
you already have. It works on any 64-bit Windows or Linux computer that stays
on and online. It doesn't need a graphics card, WSL or a model download. Linux
needs a graphical desktop with systemd.

1. In the dashboard, open **Settings → AI insights** and choose **ChatGPT or
   Claude on a computer**. On the hosted site, a team admin then presses
   **Create connection key**. Download the installer from the same page.
2. Install and open Resonance Desktop on that computer and press **Use an AI
   account**.
3. Pick the account:
   - **ChatGPT:** press **Continue with ChatGPT**. OpenAI's page opens in your
     browser. Allow Resonance Scouting to use your plan, then go back to the app.
   - **Claude:** Resonance uses Claude Code, Anthropic's own app. If it's
     missing, press **Install Claude Code**. Then press **Sign in to Claude
     Code**: it opens in its own window and sends you to Anthropic's page. If
     that page shows a code, paste it in the Claude Code window. The app
     continues by itself once you're signed in.
   - **API key:** paste a Claude or OpenAI key. This one is billed per use.
4. Pick a model, then enter the connection key, or your server's address if you
   host it yourself. Press **Install and connect**.
5. Back in the dashboard, press **Enable AI insights** and choose the active
   event under **Events**.

Setup installs a small background program, so you can close the app. It starts
when you sign in to the computer, unless you turn that off, and runs while
you're signed in. Open Resonance Desktop again to see its status or stop it on
**Home**. **Disconnect** is under **Settings**. Updating the app also updates the
background program.

**Switching accounts or models:** in Resonance Desktop, open **Settings → AI
account** and press **Change account or model…**. Pick ChatGPT, Claude or an API
key, sign in if the app asks, and press **Save**. Rankings come from the new account
from then on. You don't need the connection key again, and nothing changes on the
website. Your ChatGPT sign-in stays on the computer when you switch to Claude, so
you can switch back. It lasts about a month unused. **Disconnect** removes it.

**Limits:** rankings count toward the same limits as everything else you do on
that plan. Insights check for new data at most every 15 minutes and only ask if
something changed. When the limit runs out they pause, say so on the **AI**
page and try again every hour. In
[ChatGPT's usage settings](https://chatgpt.com/settings/usage) you can cap how
much Resonance may use.

**Local AI as a backup:** if a computer on your team also runs
[local AI](own-gpu.md#ai-insights), it takes over within a few minutes when the
account hits its limit, needs a new sign-in, shows another error or goes
offline. There's nothing to turn on, and it can be the same computer or
another one. The **AI** page says when local AI has taken over, and the pick
list and team pages show which model ranked. The account takes back over when
it works again. Local models are smaller, so local AI only ranks when
there's new data and never replaces the account's ranking of the same data. It
also waits while Parallax is using the GPU. It needs version 1.6.0 or
newer of the app on each computer.

#### Parallax on your GPU, rankings from an account

A computer that can [run Parallax](own-gpu.md#what-the-computer-needs) can do
both jobs: Parallax analyses match videos on its GPU, and your ChatGPT or Claude
account ranks teams. Video and account requests don't compete for the GPU.

1. In the dashboard, open **Settings → AI insights** and choose **Parallax on
   our own GPU + ChatGPT or Claude account**. On the hosted site, press
   **Create connection key**. One key does both jobs.
2. In Resonance Desktop 2.1.0 or newer, press **Use the graphics card** and
   choose **Match video and an AI account**. Sign in to the account, choose
   folders, then enter the connection key and
   [video keys](own-gpu.md#connect-it). An API key works in place of a plan.
3. Press **Install and connect**. The account is connected first, so rankings
   can start while Parallax installs. If Parallax fails to install, press **Try
   again**. The account stays connected.
4. When the dashboard shows both parts as ready, press **Enable AI insights**.
   Choose the active event under **Events**, and start video analysis on the
   **AI** page.

If this computer already runs Parallax, open the latest app, press **Add an
account** on **Home**, then do steps 1 and 4. The account can also be on a different
computer from Parallax: choose **ChatGPT or Claude account** there and give it
its own connection key.

Setup also installs the local ranking model, which is the backup described
above. It only ranks when Parallax isn't using the GPU.

To go back, choose another option in **Settings → AI insights**. Choosing **ChatGPT
or Claude on a computer** by itself switches match video to RunPod.

**Whose account:** use your own, with its owner's agreement. Both companies
design these plans for one person's use, and neither says clearly whether
rankings shared with a whole team fit. Read your provider's terms, and use an
API key if you want an option made for this.

**Where the login stays:** on that computer only. Resonance's servers, your
database and your teammates never get it. ChatGPT's sign-in is a private file
in your user folder. Claude's belongs to Claude Code, and Resonance never reads
it. **Disconnect** signs Resonance out of ChatGPT. It leaves Claude Code
installed and signed in.

The model gets the [same summaries](#insights-with-an-api-key) as with an API
key. Claude Code runs with its tools, plugins and settings off, in an empty
folder, so nothing a scout types can make it touch your files.

### Insights with an API key

On the hosted site, as a team admin:

1. Make an API key at [platform.claude.com](https://platform.claude.com/settings/keys)
   or [platform.openai.com](https://platform.openai.com/api-keys). Add credit
   there, and set a monthly spending limit.
2. Open **Settings → AI insights** and choose **Claude or OpenAI API key**.
3. Pick the service and a model, paste the key and press **Check and save**.
4. Press **Enable AI insights**, and choose the active event under **Events**.

The **AI** page shows how the last check went. To change the model later,
pick another one and press **Check and save**; the saved key stays. **Remove**
deletes the key and turns these insights off.

**It has to be an API key.** A ChatGPT or Claude subscription is a separate
product and doesn't pay for API use. The website can't sign in to one: that
only works [on your own computer](#insights-with-a-chatgpt-or-claude-account).

**What it costs:** the service bills your API account. Insights check for new
data at most every 15 minutes, and ask the model only if something changed.
Each update is two requests: rankings, then picks. As a rough estimate for a
60-team event, expect 10 to 25 cents an update with Claude Opus 5.5, about half
that with Claude Sonnet 5.5 or GPT-6.2 Sol, and under a cent with Claude Haiku
5.5 or GPT-6 Luna. A 10-hour day has up to 40 updates. Your provider's usage
page has the real number. If a request fails, it tries again after 10 minutes.

**What gets sent:** team numbers, scouting averages and issue
counts, Statbotics EPA, Parallax cycle counts, and pit answers picked from a
list, such as the drivetrain. Notes, free-text answers, photos and scouts'
names stay in your database.

**Who can see the key:** nobody. It's stored encrypted, and only the shared
runner can fetch it, while these insights are on. The dashboard shows its last
four characters.

**Self-hosted servers** have no logins, so the key doesn't go in the database.
Choose the same option in **Settings → AI insights** to get a command for any
computer with Python 3.10 or newer (in Bash; on Windows use WSL). It asks for
the key and keeps it in memory, so you enter it again after a restart. Leave
it running. That computer needs internet at the event; without it, the last
results stay up.

## Ways to run it

| | What you need | Best for |
| --- | --- | --- |
| **Cloud GPUs** | Your team's RunPod, Hugging Face and The Blue Alliance keys. Nothing to install. | Teams on scout.chatfieldrobotics.org. See [Cloud GPUs](cloud-gpus.md). |
| **Your own GPU** | A computer with a 16 GB+ NVIDIA or AMD GPU (Linux, or Windows with WSL). Use the Resonance Desktop app. | Teams with a gaming PC or workstation. See [Your own GPU](own-gpu.md). |
| **Run Parallax yourself** | A laptop to set up Parallax, a rented GPU, and the Resonance agent. | Teams that already use Parallax, or want full control. |
| **A runner on your own computer** | An always-on Linux computer with Parallax set up. | Self-hosted servers that want Start and Stop on the AI page. |

The second and third ways are covered step by step in the
[event-day guide](../agent/README.md#event-day-guide) and the
[runner guide](../agent/README.md#runner-runpod-gpus-from-the-ai-page).

On your own GPU, you can also let
[a faster video engine](own-gpu.md#a-faster-video-engine-experimental) go first and
keep Parallax for the matches it can't do.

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
