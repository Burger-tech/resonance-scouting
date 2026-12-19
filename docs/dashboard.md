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

## Events and strategy

Use [Running an event](events.md) for schedule imports, shifts, coverage,
report corrections, offline copies, match briefings and alliance selection.

## Pages

### Overview

The event at a glance: report totals, the top teams by composite score, a live
feed of incoming reports, **Needs attention** (breakdowns, disconnects, and tips), and how many reports each scout has made. With pit or AI
scouting it also shows pit progress, Parallax's progress, and the AI leaders.

Select **Flagged reports** to jump to the issues. **Show all** expands the
full list. The **Match performance** chart shows the average auto and teleop
ratings for each match. Choose a range to focus on recent matches, then tap a
point or use the arrow keys to read its values.

### Scout

Report a match from the browser. See
[Match scouting](match-scouting.md#in-a-browser).

### Teams

Every team, ranked by composite score. Sort by rank, team, reports, auto,
teleop, consistency or flags, and filter by team number.

A team's page has its ratings match by match as a chart (hover, or use the
arrow keys), its match history, scout notes, issues, and its latest pit
report. With AI scouting it adds Parallax's stats, a map of every auto it ran
(where each started and ended) with the auto routines it saw,
where the robot spends its time (a heatmap), its paths from every analysed
match on one field, and AI numbers for each match. Press **[** and **]** to step through the
rankings.

See [Scores and rankings](scores.md) for what the numbers mean.

### Matches

Every scouted match, plus each match Parallax analysed. Click a match to see
each robot's report, and click a team to open its page. With AI scouting, a
match's page also draws every robot's path in that match (pick a team to
single it out, or show only auto or teleop), each of its teams' autos at the
event, and where each of its teams usually drives.

### Pit

The pit scouting checklist. See [Pit scouting](pit-scouting.md).

### GPU

The GPUs running Parallax, and the controls to start and stop them. See
[Cloud GPUs](cloud-gpus.md), or [Your own GPU](own-gpu.md) for a computer of
your own.

### Settings

Your team, members, invites, the tablet login, who scouts matches, where
Parallax runs (RunPod or your own computer), GPU and Parallax keys, and your
profile. Most of it is for admins: see
[Your team and accounts](team-and-accounts.md).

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
- The active event plan is cached automatically. To keep rankings, pit reports,
  AI paths and pick lists, choose **Events → Download offline copy** on a
  trusted device before going offline. The timestamp shows how old the copy is.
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
