# Match scouting

A match report rates one robot in one match. Each scout watches one robot,
fills in a short form, and saves. It takes about 20 seconds after the match
ends.

## The form

The tablet app and the dashboard's **Scout** page ask for the same things.

| Field | What to enter |
| --- | --- |
| **Match** | The match number. |
| **Team** | The team number of the robot you watched. Leading zeros are dropped, so `09068` is saved as `9068`. |
| **Autonomous** | How well the robot did on its own at the start of the match, 1 to 5. |
| **Teleop scoring** | How well it scored once the drivers took over, 1 to 5. |
| **Robot status** | Anything that went wrong, or *None / Normal Operation*. |
| **Notes** | What the drive team should know. |
| **Scout** | Your name. The app remembers it. |

Check the match and team numbers before saving. Drafts are saved on the
device. If you spot an error after sync, ask the coordinator to correct or remove
the report under [Events → Reports](events.md#reports-and-transfers).

## Ratings

Rate against the other robots at this event, not against the best robot you've
ever seen. **3 is a typical robot here.**

| Rating | Means |
| --- | --- |
| 1 | Poor: did little or nothing. |
| 2 | Below average. |
| 3 | Average for this event. |
| 4 | Strong. |
| 5 | Elite: one of the best here. |

Ratings from different scouts only line up if everyone agrees on what a 3
looks like, so talk it through before the event. The dashboard turns ratings
into a composite score: see [Scores and rankings](scores.md).

## Robot status

Leave it on **Normal** unless something went wrong. Pick every problem that
happened, since a robot can tip over and then lose connection in the same match:

- Broke Down (Mechanical)
- Lost Connection / Died
- Tipped Over

Choosing **Normal** clears the problems. Breakdowns, disconnects and tips count
as flags under **Robot problems**.

**Played heavy defense** is a separate switch, because defense isn't a problem
and a robot can play defense and still break down. It appears in Strategy and
the match history. Reports saved before this change, with defense picked as the
status, read as a normal match with defense.

## Good notes

Short and specific beats long. Useful things to note:

- How fast it cycles, and where it scores from.
- Whether it played defense, or how it handled being defended.
- What broke, and whether it came back.
- Anything that would change how you'd pick or play against it.

## On a tablet

Open the **Scout** tab, or tap **Scout match** on Home. After you save, the
banner says **Saved** and whether the report has uploaded yet. The form then
moves to your next match and clears the ratings, ready for the next robot. If
you're staying on the same match, tap **Back to M12** (with the match you
saved) in the banner to go back to it.

Spotted a mistake? For 30 minutes after saving, tap **Fix** in the saved
banner. The form fills with the report you saved; change what's wrong and tap
**Save fix**. It replaces that report instead of adding a second one. The fix
goes up on the next sync, changing only what you changed, and the server's
earlier values are kept in the report's history, the same as a correction on
the dashboard. **Fix** shows only while the banner does, and goes away once you
start rating the next robot, so that work isn't lost. On a USB cable, the app
sends the fix itself while it's open; the server computer's own copy of the
tablet's files only adds reports it doesn't have yet.

- When the event has scout shifts, tap your name in **Who's scouting?** so your
  seat matches the shift list. A typed name that isn't on any shift gets no
  seat.
- A ✓ on an alliance button means that robot already has a report in this
  match. Saving another adds a second opinion.
- With a schedule, the form warns you when the match isn't on it or isn't due
  for more than an hour, or when the team isn't in that match. You can still
  save, for a late substitute or a schedule that changed.
- Tap a chosen rating again to clear it.
- The screen stays on while the form is open.
- **Settings → High contrast** brightens text and edges for bright venues.

A fresh form suggests a match. With a schedule, it looks from the latest match
anyone has reported and picks the first one where your robot still needs a
report. Your robot is the one in your shift's seat, or else in the seat chosen
on this tablet; with neither, any robot that nobody has reported counts. So if
you join in the afternoon you start where everyone is, matches on your break
are passed over, and a mistyped match number doesn't move you. The form
stays on a match until a later one has been reported, so it doesn't change
while you watch, and catches up after a break. Once you rate something or pick a
match or robot yourself, it leaves your choice alone. A tablet that hasn't synced only knows its own reports, so check the
match number there. With no schedule, it suggests the match after your last one.

With the event's schedule on the tablet, "next" follows the schedule into the
playoffs (Q80, then SF1-1, SF2-1, …, then the finals). Past the last scheduled
match the field is left blank for you to type the match, such as `sf3m1`; the
keyboard switches to letters once playoffs are on the schedule.

Reports save on the tablet first, so you can keep scouting with no Wi-Fi. See
[Tablets and the app](tablets.md#syncing).

## In a browser

The dashboard's **Scout** page works on a laptop or phone, for scouts without a
tablet.

- A fresh form suggests the first match where your assigned robot still needs
  a report. Without an assignment, it starts from the latest match anyone has
  reported and suggests the first one with a robot still to scout. Opening
  **Scout** from a team page limits suggestions to that team's matches. With
  no schedule imported, it starts at the last match you reported.
- Leaving the page keeps a form once you've rated or noted something. A form
  with only a match, team or name isn't kept, so next time you get a fresh
  suggestion.
- Use the arrows to step through the schedule, or type a match number or
  playoff ID (such as `sf2m1`, in capitals or not).
- With a schedule, the form warns you when the match isn't on it or isn't due
  for more than an hour, or when the team isn't in that match. You can still
  save, for a late substitute or a schedule that changed.
- Tap the robot you're watching. The six robots of the match are listed under
  **Red** and **Blue**. A ✓ and a name means that scout already reported it.
  For any other robot, or with no schedule, type the team number. Known teams
  are suggested as you type.
- If you tap **Clear** by mistake, tap **Undo** before editing or leaving the form.
- **Ctrl + Enter** (**⌘ + Enter** on a Mac) saves.
- Without a shift assignment, pick a robot and tick **Always scout Blue 2** (or
  whichever seat it's in). The team then fills in for every match, and this
  device remembers the seat. With no schedule, choose it under **Your seat**.
- With a shift assignment or a seat, saving advances to the next match.
  Otherwise the form keeps the match number for the next robot.
- Your name shows as **Scouting as**. Tap **Change** if someone else takes
  over. When the event has scout shifts, pick your name from the list so your
  seat matches the shifts. Playoff matches keep the last shift's seats.
- Tap a chosen rating again to clear it. The screen stays on while the form is
  open, in browsers that allow it.
- **Your reports**, under the form, lists what you've saved. Tap **Fix** within
  30 minutes of saving to correct a mistake.
- Saving in the browser frees the form for your next report while the upload
  runs. Queued reports count toward match coverage on this device and trigger
  the same duplicate warning as uploaded reports.
- If a report can't upload (no connection, or you were signed out), it waits in
  the browser and retries every 20 seconds and when the connection is back.
- Once you've signed in, the dashboard opens even with no connection, so you
  can keep scouting in the stands. See
  [Scouting offline](dashboard.md#scouting-offline).

The **Scout** buttons on a team's page and a match's page open the form with
the team or match already filled in.
