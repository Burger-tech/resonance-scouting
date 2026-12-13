# The dashboard

The dashboard at [scout.chatfieldrobotics.org](https://scout.chatfieldrobotics.org/)
shows everything your scouts have reported, live. It's built for a laptop or a
projector in the stands; on a phone the menu becomes a tab bar along the
bottom, with **Scout** in the middle.

New reports appear within a second or two of a tablet syncing, with no need to
reload. The dot next to your team number shows the connection:

| Dot | Meaning |
| --- | --- |
| **Live** | Connected and following new reports. |
| **Connecting…** / **Reconnecting…** | Getting (back) in touch with the database. |
| **Offline** | Can't reach the database. What's already loaded stays on screen. |

## Pages

### Overview

The event at a glance: report totals, the top teams by composite score, a live
feed of incoming reports, **Needs attention** (breakdowns, disconnects, tips
and heavy defense), and how many reports each scout has made. With pit or AI
scouting it also shows pit progress, Parallax's progress, and the AI leaders.

### Scout

Report a match from the browser. See
[Match scouting](match-scouting.md#in-a-browser).

### Teams

Every team, ranked by composite score. Sort by rank, team, reports, auto,
teleop, consistency or flags, and filter by team number.

A team's page has its ratings match by match as a chart (hover, or use the
arrow keys), its match history, scout notes, issues, and its latest pit
report. With AI scouting it adds Parallax's stats, the auto routines it saw,
and AI numbers for each match. Press **[** and **]** to step through the
rankings.

See [Scores and rankings](scores.md) for what the numbers mean.

### Matches

Every scouted match. Click a match to see each robot's report, and click a
team to open its page.

### Pit

The pit scouting checklist. See [Pit scouting](pit-scouting.md).

### GPU

The GPUs running Parallax, and the controls to start and stop them. See
[Cloud GPUs](cloud-gpus.md).

### Settings

Your team, members, invites, the tablet login, who scouts matches, GPU and
Parallax keys, and your profile. Most of it is for admins: see
[Your team and accounts](team-and-accounts.md).

On a [self-hosted](self-hosting.md) server, Settings instead holds the database
connection, who scouts matches, the Parallax command, and **Tablets over USB**:
the tablets plugged into the server computer and the reports copied off them.

## Search

Press **Ctrl K** (**⌘K** on a Mac) or **/** to jump to any team, match or page.
