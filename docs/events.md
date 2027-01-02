# Running an event

Use **Events** to set up a competition, coordinate scouts and check reports.
Your events are listed on the left (along the top on a phone). Pick one to see
its coverage, shifts, reports and accuracy; the active one opens first.
Open **Strategy** to plan a match or run alliance selection. On a phone,
Strategy is in the tab bar and Events is under **More**.

## Try it before the competition

Choose **Events → Start practice**. The simulated regional has 14 matches of
sample reports and a schedule through match 24. On **Scout** you're assigned
Red 1 as Practice scout. Save a report, check **Coverage**, then try
drafting teams under **Strategy**. Practice reports and picks live only in
this tab. Ending practice or reloading discards them. Real reports already
waiting to upload continue to sync.

## Set up the event

1. Update the tablets and the dashboard together. Older clients can still
   upload reports, but their reports go into **Unassigned**.
2. On the hosted dashboard sign in as a team admin. On a self-hosted server
   use a connection with write access.
3. In **Events**, choose **Add an event**. Pick a season and choose **Find
   events** to select the competition, or type its key, such as `2026cocc`, then
   **Import and activate**. This uses the Blue Alliance key saved under
   [**Settings → The Blue Alliance**](scores.md#official-numbers): the team's on
   the hosted site, this browser's on a self-hosted server. Without a saved key,
   paste a [read key](https://www.thebluealliance.com/account) into **Blue
   Alliance read key**. It's sent to The Blue Alliance for this import only and isn't saved.
   The event opens once it's active, with what was imported at the top.
4. If the qualification schedule isn't published yet, import the roster now.
   When matches are published, changed or added for playoffs, press **Update
   from TBA** at the top of the active event (it needs a saved key), or add it
   again. Reports, assignments and questions stay. An empty schedule never
   replaces the one you have. A match with anything but six plain team numbers
   (an off-season `9999B` robot, say) is left out, and the message says how many.
5. Without TBA, give the event a unique lowercase key and open **Not on The Blue
   Alliance, or no internet?** Paste one row per match under **Schedule**, with
   the match number followed by Red 1–3 and Blue 1–3. For example, `1,9068,254,1619,2102,111,222`.
   Pasting replaces that event's schedule. Then choose **Save without
   importing**. You can also start without a schedule.
6. For AI, use the same event key when starting Parallax. Activating an event
   does not start or change a GPU rental.

The active event applies to the whole team. Check each device has synced
before leaving Wi-Fi. A report saved offline retains its event when it uploads.
A tablet still on yesterday's schedule will keep reporting to yesterday's event.

Pick another event from the list to browse it on this dashboard. Scouting and
pick edits are disabled while browsing history. **Return to active** brings
you back. **Make this the active event** moves the whole team to it. **Archive**
marks an inactive event as finished, and **Restore** makes it available again. To
compare a robot across events, enter its number under **Look a team up at every
event**, and the list shows how it did at each. Old reports without an event key
are under **Unassigned reports**. They aren't automatically attributed to a
competition.

## Assign scouts and customize forms

Under **Events → Shifts and questions**, enter a qualification range and a different
scout name for each staffed seat. As you type, the box suggests everyone who has
scouted, checked in on a tablet or been on a shift before. Pick a suggestion so
the name matches the one on their device. Case doesn't matter. Add consecutive ranges to rotate scouts. A scout assigned in another
range but omitted from the current one is on break. Ranges cannot overlap.
A missing assignment leaves manual selection available.

Add questions to the standard match or pit form. **Counter** gives big + and −
buttons (pieces scored), **Choice** a row of options to tap (type them
separated by commas), **Rating 1 to 5** five buttons, and **Number**, **Text**
and **Yes or no** the usual fields. Counters and choices are quickest during a
match. Copy questions from a previous event to reuse a season's form. Labels
must be unique. Removing a question keeps earlier answers.

Match-form answers are summed up under **Your questions** on every team's page,
on the dashboard and the tablets, and as rows in **Strategy → Compare**:
averages for counters, ratings and numbers, how often for yes or no, the usual
choice, and the latest text. See
[Your own questions](scores.md#your-own-questions).

**Team name and color** changes the name in the dashboard event bar and the accent
color.

## Check coverage

Open **Events** on a laptop; it starts on **Coverage**. Under **Tablets** is each
one's scout, seat and battery as of its last sync, and either **Ready** or what's
in the way: low battery (under 25%), reports waiting to upload, another event, or
no schedule, scout or seat. A tablet that hasn't synced for 150 seconds shows
when it was last seen. One that has never connected won't appear.

**Scouted robots** has a line for each match and a column for each seat, with who
scouted each robot, or who's on it next. Robots nobody scouted are filled in
amber. **Needs a look** lists played matches with a gap or something to check,
**Coming up** shows who's on what next, and **All matches** is everything.
**Played through** lets you mark how far the event has progressed on this screen
if an entire match was missed. Select a robot to prefill Scout.

- **Missing** means no human report has arrived for this robot. Check for
  offline tablets before sending a second scout. When only AI scouts, it means
  the AI couldn't cover the robot, so scout it by hand.
- **AI failed** and **Low tracking** point to matches for human review.
  **Awaiting AI** only means Parallax hasn't finished the match, so it doesn't
  put a match under **Needs a look**. When only AI scouts your matches, those
  robots aren't counted as missing either.
  An admin can have AI [check them again](#have-ai-check-a-match-again).
- **Ratings differ** flags a human teleop rating of 4–5 with cycles below
  the event's lower quartile, or 1–2 with cycles above the upper quartile.
  This check needs at least six counted robot observations. Read the notes
  and check video before changing a rating.

### Robots that didn't play

A robot that never came to its match isn't a gap to fill, but nothing records it
for certain. The Blue Alliance has no mark for a no-show: the robot is listed in
the match and gets its alliance's score like the others.

Video analysis gives a hint. A robot says **Not seen** when AI followed
it for less than two seconds and at least three others in the same match
properly. Either it wasn't there, or it sat where the camera couldn't see it, so
it still counts as missed until someone settles it:

- **It wasn't there:** an admin presses **Mark 1410 as not playing** under the
  match.
  Coverage stops counting it as missed and lists it above the matches, with
  **Undo**.
- **It played:** pick it from the list and scout it from a recording.

The Blue Alliance settles two cases by itself. A robot AI never saw that is also
disqualified in that match counts as not having played. One credited with a
climb or an auto of its own played, so it isn't marked. A missing robot that was
disqualified but may have played says **Disqualified**. This needs a
[Blue Alliance key](scores.md#official-numbers); without one you get the hint
from the video alone.

### Have AI check a match again

Under **Needs a look**, an admin can press **Have AI check 7 matches again** to
put every match marked **Low tracking** or **AI failed** in line for a second
look, or **Have AI check again** under a single match. **Cancel** takes a match
out of the line until AI starts on it.

- **When it happens:** while video analysis runs for the event, on RunPod or on
  your own computer, a GPU with no new match to do takes the next one in line.
  Nothing starts a GPU by itself. If none is running, the matches wait until
  someone presses Start on the **AI** page. A RunPod GPU bills until the run
  ends, so if you start one only for this, stop it once they're done.
- **What's different the second time:** the video is downloaded again and
  tracking is more thorough, so it takes longer than usual. If your computer has
  the [faster video engine](own-gpu.md#a-faster-video-engine-experimental) on, the
  program that didn't do the match last time gets to try first.
- **Afterwards:** robots it found drop off the list. Each robot keeps the numbers
  from whichever look followed it for longer, so a second look can't lose a robot
  the first one had. For the rest, Coverage says how many seconds AI managed, and
  you scout them by hand. It doesn't offer a third look, because the same video
  gives the same answer. If the check itself failed, press **Try again**.

A computer you connected yourself needs Resonance Desktop 2.4.0 or later for
this. RunPod runs on the hosted site need nothing from you.

## Reports and transfers

Under **Events → Reports**, search by match or team, expand the report and
read its history. On the active event an admin, or a self-hosted writer, can
correct a synced report. The previous fields, editor and time are recorded.
If someone edited it first, review the new version and try again. A fresh
pit visit can also be saved as a separate report.

To take out a report that should never have counted (a joke, a test, the wrong
event), expand it and choose **Remove report**. It leaves the rankings, coverage,
exports, AI insights and Discord's answers, and its robot can be suggested to
scouts again. Nothing is erased: it moves to **Removed reports** at the bottom of
the tab, with who removed it and when, and **Restore** puts it back. Sending the
same report again from a tablet or QR code doesn't bring it back; use **Restore**.

Tablets drop a removed report on their next sync, including the tablet that
scouted it. That tablet keeps its own copy, so if the app restarts where it can't
sync, its board counts the report again until it can. Tablets on an app version
from before this feature keep counting their own copy.

Scouts can fix their own match reports for 30 minutes after saving: on the
**Scout** page, tap **Fix** next to the report under **Your reports**, change the
team, ratings, status or notes, and save. It's recorded in the report's history
the same way as an admin's correction.

Use **Export match CSV** and **Export pit CSV** for spreadsheets. These
include custom answers. Photos and correction history stay in the dashboard.

When a scouting device can't reach the network, open **Settings → QR transfer**
in Android, or **Events → Reports → Move reports without a connection** for a
browser's queued reports. Android
lists only reports that haven't uploaded yet unless you untick that. Tap
**Play all codes** to show every code of every report in turn. On a second
device in the same event, open the same section, choose **Scan with camera** and
point it at the playing codes: each finished report is listed, and **Import
all** queues them. You can also tap **Scan code** and photograph each code in
a set by hand. Confirm the scout and robot before importing. The receiving
browser can queue reports while offline. The original ID prevents a later sync
from counting a report twice. A tablet's codes carry a small copy of a robot
photo, so they don't take minutes to play; the tablet replaces it with the full
one the next time it syncs.

For a browser-to-browser transfer, expand a queued report and select
**Download report file**. Move that file to the receiving device and open
**Events → Reports → Move reports without a connection**, then **Choose report
file** to review and import it. This saves
scanning multiple codes for photos. The file includes the scout’s name, notes
and any robot photo, so share it only with your team.

## Scouting accuracy

**Events → Accuracy** checks your scouting against the official scores from
The Blue Alliance. It needs the event in view to be a real FRC event key, such
as `2026cocc`. On the hosted site it uses the TBA key an admin saved in
**Settings** (see [Official numbers](scores.md#official-numbers)). Self-hosted,
type a TBA read key here or in **Settings** once. It stays in that browser.

Scouts rate robots from 1 to 5 and don't count points. So for each played
qualification match, the page adds up the three robots' composites for that
match, then turns that total into points with one factor fitted to the whole
event. It compares the result with the alliance's official score. Foul points
the alliance was given come off the official score when TBA's breakdown lists
them. Scores marked * still include them.

- **By match** shows each alliance's scouted points, official score and error.
  An alliance with a robot nobody scouted is skipped. ⚑ marks an error more
  than two standard deviations from the rest. This needs at least six
  alliances. Use **Outliers only** to list just those.
- **By scout** shows each scout's alliances, average miss and bias. A bias
  above zero means their alliances came out higher than the official score.
  **⚑ check** marks a scout whose average miss is half again the team's,
  after at least three alliances.

A miss isn't always the scout's fault. Defense, penalties the breakdown
doesn't list, and the 1 to 5 scale itself all move the numbers. Use it to
find matches worth a second look on video.

## Plan a match

Open **Strategy → Match plan**. It starts on your next match, the same one
Overview shows. A match counts as played once it has a report, AI results or an
official score, or a later match does. A report doesn't count if its team isn't
in that match, or if it was saved more than an hour before the match was due:
its match number is probably mistyped. Use the arrows or the list to look at
another match. Your alliance comes first, then your opponents, with each robot's
ratings, endgame, problems and latest scout note. **Auto paths** shows where it
has driven in auto.

The line at the top says which alliance looks stronger. It averages the three
robots' ratings on a five-point scale. If those are incomplete and all three
have AI data, it adds up their average teleop cycles instead. When neither set
is complete, or the two alliances would be measured differently, it says **Too
early to call**. Within a tenth of each other, it says **Looks close**. These
estimates don't predict official points or who wins, and the page says so when
a robot has been seen fewer than three times.

Suggested starts assign distinct left, center and right positions to as many
partners as possible using their pit answers. The autonomous check rotates
historical paths to a common wall and samples every 0.2 seconds. It flags
pairs whose tracked centers come within one metre at the same time. Older
paths may have estimated timing. A missing track cannot rule out a collision.
Confirm actual routes and starts with the other drivers.

## Alliance selection

Build the list in **Strategy → Pick list** during the event, then use
**Strategy → Alliance selection** while teams are being picked. The whole team
shares both, and everyone sees changes as they're made.

### Build the list

Every team but yours is in one of four groups: **First picks**, **Second
picks**, **Undecided** and **Don't pick**. Teams start in Undecided, best
**Overall** first.

- Press **1st**, **2nd** or **No** on a team to put it in a group. Press it
  again to put the team back in Undecided.
- Drag a team by the dots at the start of its row, with a mouse or a finger, to
  change its place or move it to another group. The team follows your pointer,
  and a red line shows where it will land. Press Esc to put it back. You can
  also tap its place number and type a new one, or press the up and down arrow
  keys on the dots.
- Teams you place by hand stay put. Everyone below them in the group keeps
  following the ranking as new reports come in. **Back to automatic** forgets
  the places set by hand, for everyone, and keeps the groups.
- The arrow at the end of a row opens your team's note, the last five matches,
  problems, what scouts wrote and the pit report. Notes save when you leave the
  field, and show under the team number.
- Star favorites to find them quickly. **No** clears a team's star, so it no
  longer sends [pick-list alerts](dashboard.md#alerts-in-discord-slack-or-email).
- Filter by favorites, strong auto or teleop, or defense. **No problems** needs
  at least three matches seen and none with an issue. **Export CSV** downloads
  the teams shown, with their groups.
- **What the columns mean**, above the list, explains each number; the Teams
  page has the same.
- **How teams are ranked** sets how much auto, teleop, EPA and OPR count, and
  whether to use every match or only the last three or five. This only changes
  what you see on this page. The Teams page keeps its usual formula.

### During alliance selection

**Strategy → Alliance selection** (**Selection** on a phone) shows who's left in
your team's order, with the best one at the top.

- Type a team's number and press Enter as it's announced, tap its tile under
  **Every team**, or press **Taken** beside it. Mark captains too. **Undo** takes
  back your last mark.
- Tiles are underlined in the color of the team's group. Tap a taken team again
  to put it back.
- **Don't pick** teams are listed at the bottom, so nobody suggests one by
  accident.
- **Clear all** puts every team back, for example after a practice run.
- **No connection?** Keep marking. Marks are kept on this device, even if you
  close the page, and sync by themselves when it's back and the dashboard is
  open. The page shows how many are waiting. Until then nobody else sees them
  and you don't see theirs, so have one person mark, or compare notes. If two
  people marked the same team differently, the one that synced last counts.

### Compare and present

- **Compare** puts teams side by side, with the best number in each row
  highlighted.
- **Present** (under **More** on a phone or tablet) hides navigation and
  enlarges the dashboard. Use **Exit
  presentation** or Escape to return.

Before losing connectivity, check **Settings → Works offline**, then save
**Events → Download offline copy** on a trusted device. This saves all loaded
events, including team reports, pit photos, paths and picks. Download again
to refresh it. Offline, you can [mark taken teams](#during-alliance-selection),
but the rest of the pick list is read-only. Live data replaces the snapshot
on reconnect. Use **Remove copy** before handing off a shared computer.
