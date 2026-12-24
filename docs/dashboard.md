# The dashboard

The dashboard at [scout.chatfieldrobotics.org](https://scout.chatfieldrobotics.org/)
shows everything your scouts have reported, live. It's built for a laptop or a
projector in the stands. On a phone or tablet the menu becomes a tab bar along
the bottom with the pages you use most, **Scout** highlighted. **More** has the
rest: Matches, Events, AI, Settings, these docs, high contrast and **Present**. If your team is set to **AI does
matches**, [the menu hides Scout](scouting-modes.md#what-changes-with-ai).

New reports appear within a second or two of a tablet syncing, with no need to
reload. The dot next to your team number shows the connection:

| Dot | Meaning |
| --- | --- |
| **Live** | Connected and following new reports. |
| **Connecting…** / **Reconnecting…** | Getting (back) in touch with the database. It tries every 5 seconds, and at once when the device comes back online. |
| **Offline** | Can't reach the database. What's already loaded stays on screen. |

On a phone the dot has a word beside it, and **N waiting** when reports or
taken marks saved on this device haven't uploaded yet.

## Events and strategy

Use [Running an event](events.md) for schedule imports, shifts, coverage,
report corrections, offline copies, match plans and alliance selection.
**Events → Accuracy** checks your scouting against the official scores: see
[Scouting accuracy](events.md#scouting-accuracy).

## Pages

### Overview

The event at a glance, and what to do next. From the top:

- **Progress**: matches played, robots scouted, matches Parallax has analysed
  and pits visited, out of how many. Select one to open its page.
- **Your next match**: when it starts, who's in it, and how the alliances
  compare. Each robot shows its place on the Teams page, its best-known numbers
  and whether it still needs a pit visit. **Plan this match** opens it in
  Strategy. Once every match is done, this shows your last one.
- **Your team**: event rank, record, Overall score (or composite, with
  **Scouting only**), ratings, cycles, EPA and OPR, and where each places you
  at the event.
- **To do**: what someone could go and do now, most pressing first. For example,
  visiting the pits of the robots in your next match, filling in robots your
  scouts missed, getting Parallax back online or starting your pick list.
- **Your matches**: results so far and who's in the rest. The color behind each
  match number is the bumpers to put on.
- **Top teams**: the first ten, in the same order as the Teams page (by
  **Overall** or **Scouting only**, whichever you chose there), with your own
  team below them if it isn't one of the ten.
- **Better than their EPA**: every team as a dot, with your scouts' composite (or
  Parallax's cycles in AI mode) against its EPA. Teams above the line do better
  at this event than others with the same EPA, so look at them before alliance
  selection. Point at a dot, or use the arrow keys, to read it. Select it or
  press Enter to open the team; on a touchscreen, tap it twice. Without EPA, or
  before there are enough teams to compare, the chart shows auto against teleop.
- **Best at the event**: the top three teams for each rating, cycle count and
  specialty.
- **Suggested partners**: the first few picks from
  [AI insights](ai-scouting.md#ai-insights), when they're on.
- **Latest reports**, **Robot problems** (breakdowns, disconnects and tips) and
  **Scouts** (how many reports each has sent in), when people scout matches.

Sections appear as there's something to put in them. The next match needs
[the event's schedule](events.md#set-up-the-event), and scores, event ranks,
OPR and EPA come from the [official numbers](scores.md#official-numbers).

### Scout

Report a match from the browser. See
[Match scouting](match-scouting.md#in-a-browser).

### Teams

Teams start in [Overall](scores.md#overall-ranking) order. Sort by a column,
or with **Sort by** above the list on smaller screens, and filter by team number
or name.
Names come from Statbotics. Both boards show **AI rank** once your own GPU or
RunPod has generated [AI insights](ai-scouting.md#ai-insights). Hover for the
reason or open a team's **AI analysis** to compare its rank with the baseline.

Beside the composite, **EPA** (from Statbotics) and **OPR** (from The Blue
Alliance) show what the official scores say. See
[Official numbers](scores.md#official-numbers).

A team's page opens with a card about the team: its robot's photo, its place
overall and in the official rankings, its latest pit report, the problems
scouts reported and the answers to your event's own questions.

- **Compared with the other teams** puts its ratings, EPA, OPR and AI cycles on
  a strip each. Every line is a team here, further right is better, and this
  team is the tall one. Hover a strip to see who is who. **More numbers** has
  the composite, consistency and EPA by period.
- **Match by match** lists every report, newest first: the ratings as blocks,
  anything that went wrong and what the scout wrote. Read down a column to see
  whether the team is steady. Select a match to open it.
- **From match video** appears with [AI scouting](ai-scouting.md). Switch the
  field between its **Autos**, **Where it drives** and **Typical paths**, and
  open **AI match by match** for the numbers behind the averages.

Press **[** and **]** to step through the rankings.

See [Scores and rankings](scores.md) for what the numbers mean.

### Strategy

- **Pick list:** teams sorted into first picks, second picks and ones to avoid,
  shared with your whole team. See
  [Build the list](events.md#build-the-list). Open **AI pick list** to
  see suggested partners for your robot; **Use this order** copies them to the
  shared list, and **1st**, **2nd** and **No** put a suggestion in a group.
- **Alliance selection:** who's left while teams are being picked. See
  [During alliance selection](events.md#during-alliance-selection).
- **Match plan:** your next match, robot by robot. See
  [Plan a match](events.md#plan-a-match).
- **Compare:** a few teams side by side.

### Matches

The whole event as a schedule, hour by hour. **Coming up** has start times and
**Played** has scores, newest first, with the winner's in white. A red or blue
dot marks each alliance, and your own matches have a box around them. Scores and
up-to-date times come from The Blue Alliance once a
[key is saved](scores.md#the-blue-alliance-key). Without an imported schedule,
the page shows the matches someone scouted or Parallax analysed.

A match that's missing reports says how many robots were scouted, with the ones
nobody watched underlined. The flag counts robots that broke down, tipped over
or lost connection. The buttons at the top narrow the page to your matches,
missing reports or robot problems.

Click a match for its page, where the six robots stand side by side:

- **The score**, or the start time and each alliance's strength before it's
  played.
- **In this match:** what scouts gave each robot and who watched it. **Scout it**
  opens the form for a robot nobody did.
- **Over the whole event:** place on the team board, average ratings, cycles and
  EPA. The best of the six is brighter on every line.
- **On the field** (with AI scouting): every robot's path in this match, each
  robot's latest auto together on one field, or where each one usually drives.
  Pick a robot to see it alone, or all of its autos.
- **Scout notes:** what scouts wrote and the problems they saw. It also warns you
  when a report names a team that wasn't in the match.

The arrows at the top go to the match before and after.

### Pit

The pit scouting checklist. See [Pit scouting](pit-scouting.md).

### AI

(This page used to be called GPU; old links still open it.) Everything the AI
is doing: what runs Parallax and your AI rankings, how far along they are, and
the controls to start and stop them. See
[Cloud GPUs](cloud-gpus.md), or [Your own GPU](own-gpu.md) for a computer of
your own. For RunPod, check **AI insights on this run** before **Start**
to [use an idle rented GPU](cloud-gpus.md#ai-insights-on-runpod) for rankings
and picks. On either runner, the **AI insights** line shows progress and
when it last updated.

A computer that hasn't reported for a day, because it's off or its key was
revoked, is hidden here and on Overview. It comes back by itself the next time
it connects. A RunPod run that may still be billing always stays visible.

### Settings

Pick a page from the sidebar that folds out beside the main menu. The arrow at
its top folds it down to icons, and this browser remembers that. On a phone or
tablet, tap the **Settings** bar at the top of the page to slide it out.

| Hosted site | |
| --- | --- |
| **Team** | Team details, Members (with join requests and invites), Alerts (admins) |
| **Scouting** | Match scouting, AI insights, The Blue Alliance |
| **Devices** | Tablets, Works offline |
| **You** | Your profile, where you also sign out |

Most settings on the hosted site are for admins: see [Your team and
accounts](team-and-accounts.md). A self-hosted dashboard has **Database**
(the connection and demo data), the same Scouting pages, **Tablets over USB**
and **Works offline**. Until a database is connected, only the pages that work
without one are listed.

Each page has its own link, and Ctrl/⌘K finds them by name.

**High contrast**, in the main menu (under **More** on a phone), darkens the background and brightens text and edges for bright venues.
This device remembers it. Actions that are hard to undo, like revoking a key or
renting GPUs, ask in a box that names what happens before they go ahead.

### AI insights settings

Open **Settings → AI insights** or search for **AI insights** with Ctrl/⌘K.
This page brings together GPU selection, downloads, keys and connection checks.
Choose **RunPod video + local AI insights** to keep your rankings on a local PC.
Select the active event under **Events**. The PC can run without a rental, and
the **Start** button on RunPod runs only Parallax. The **AI** page shows
whether the local computer is offline, waiting, working or up to date, and links
to rankings and picks for the active event. You don't need to start a rental
to refresh those results.
Choose **ChatGPT or Claude on a computer** to [rank teams with a plan you
already have](ai-scouting.md#insights-with-a-chatgpt-or-claude-account), using
Resonance Desktop on any computer you can leave on.
Choose **Parallax on our own GPU + ChatGPT or Claude account** to [analyse match
videos on your own computer and rank teams with an
account](ai-scouting.md#parallax-on-your-gpu-rankings-from-an-account). It can be
enabled once a computer with Parallax and one with the account are both online.
Choose **Claude or OpenAI API key** to [rank teams with your own API
account](ai-scouting.md#insights-with-an-api-key) and no GPU. With an API key, the GPU source for
Parallax stays as it was. To change only that, select a source and press **Use for
Parallax only**, which keeps insights on your account or key.
Choose **Our own computer** to [connect a computer](own-gpu.md#connect-it)
or **RunPod** to [prepare cloud GPUs](cloud-gpus.md#save-the-keys).

Selecting a source previews its setup. **Use for Parallax only** switches to
that source without generating rankings there. **Enable AI insights** requires a
verified setup and also saves your source. Neither action starts a rental.
Once configured, use the switch on this page to pause or resume insights.

### Alerts in Discord, Slack or email

Admins choose what the team hears about in **Settings → Alerts**, and where:
a grid with a row per kind of alert and a column each for Discord, Slack and
email.

| Alert | When |
| --- | --- |
| **Join requests** | Someone asks to join the team. |
| **Cloud GPUs** | A run starts, is running, stops or fails, or the failsafe stops it. |
| **Usage warnings** | A cloud run passes 80% of its time limit (it bills until then), or the team's alert emails run out for the day. |
| **Pick-list teams with problems** | A team you've marked as a favorite, or a first or second pick, and haven't seen drafted gets a new report with a breakdown or other issue. |
| **Teams that may be underrated** | Your scouts rate a team in their top quarter (after at least 3 matches) while Statbotics puts it in the event's bottom half. Each team is mentioned once per event; teams at their first event are noted, since Statbotics knows little about them yet. |

The last two watch the reports at your active event, checked every 10 minutes
or so, and come as one summary each time. **Send a test** checks every place
you've set up.

- **Discord:** press **Add to Discord**. Discord asks which server (you need
  *Manage Server* there) and which channel the alerts go to. That's all; there's
  nothing to host. Anyone in the server can then ask the bot:
  - `/scout next` (or `/scout next team:254`): a team's next match at the
    active event, with partners and opponents;
  - `/scout team 254`: how many reports, average ratings, breakdowns and the
    latest notes;
  - `/scout status`: the active event, report count and cloud GPUs.

  Since everyone in the server can see those answers, link a server that's just
  for your team. A server can belong to one team. **Remove** takes the bot out
  of the server.
- **Slack:** in Slack, create an app with *Incoming Webhooks*, add one to the
  channel you want, and paste its address. Slack has no `/scout`.
- **Email:** tick the teammates who should get alert emails, then tick the
  **Email** column for the alerts they should get (it starts off for every
  alert). Each alert is one email to everyone picked. A team gets at most 5
  alert emails a day (UTC); the fifth says it's the last, a usage warning goes
  to Discord or Slack, and alerts keep going there until the next day.

If a channel's webhook is deleted, Settings says the alerts need attention; add
the bot again (or paste a new Slack address).

On a [self-hosted](self-hosting.md) server, Settings instead holds the database
connection, who scouts matches, the Parallax command, and **Tablets over USB**:
the tablets plugged into the server computer and the reports copied off them.

## Scouting offline

Once you've signed in on a phone or laptop (or connected a self-hosted
dashboard), the browser keeps a copy of the dashboard, so it opens and the
**Scout** and **Pit** pages work with no signal:

- Reports you save offline wait in that browser, under **waiting to upload**.
  Closing the tab or the browser doesn't lose them.
- They upload by themselves once the connection is back. Signed-in scouts sign
  back in by themselves too.
- **Strategy → Alliance selection** also works: teams you mark as taken wait in
  the browser and sync the same way. See
  [During alliance selection](events.md#during-alliance-selection).
- The active event plan, and which teams are taken, are cached automatically.
  To keep rankings, pit reports, AI paths and pick lists, choose
  **Events → Download offline copy** on a trusted device before going offline.
  The timestamp shows how old the copy is.
- Team admin pages (members, invites, cloud GPUs) need a connection.

**Settings → Works offline** shows whether this device is ready. Open the
dashboard once while online after signing in, so it can save its copy.

> [!NOTE]
> Browsers only keep a site for offline use over https or on `localhost`. The
> hosted site is https, so it works on any phone or laptop, iPhones included. A
> [self-hosted](self-hosting.md) server is plain http on your network, so there
> it works through a USB cable, on Android only: see
> [Scouting in a browser](self-hosting.md#scouting-in-a-browser).

Reports wait in the browser they were saved in. Use the same browser on the
same device to upload them, and don't clear its site data before they've gone.

## Search

Press **Ctrl K** (**⌘K** on a Mac) or **/** to jump to any team, match or page.
