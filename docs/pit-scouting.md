# Pit scouting

Pit scouting is talking to each team in their pit about their robot. In
Resonance it's a checklist of every team at the event, with a short form for
each.

## The checklist

The dashboard's **Pit** page and the app's **Pit** tab list the teams at the
event. An imported event roster takes priority. Otherwise the list comes from Parallax's event roster when you use
[AI scouting](ai-scouting.md), and otherwise from the match schedule and the
reports so far.

- A progress bar tracks how many teams have been visited, and each visited team
  shows who went and when.
- The dashboard lists the teams still to visit by number, with visited teams
  below them. When the event has a schedule, **Before your next match** puts
  the teams you're about to play with and against first.
- In the app, use **To visit** or **Visited** to filter the list.
- On Android, returning to **Checklist** without saving keeps your search,
  filter and scroll position. Tap **All** if a filter hides the team you need.
- A team that isn't on the list yet can still be scouted: search for its number
  and choose **Not on the list. Scout it anyway** on the dashboard (or select
  **Team not listed**), or tap **New report** in the app.

Everyone on the team sees everyone's pit reports, so split the list between
scouts instead of visiting the same pit twice.

## The form

| Field | What to ask |
| --- | --- |
| **Team** | Their team number. The dashboard only asks when you start from **Team not listed**. |
| **Weight** | The robot's weight. |
| **Drivetrain** | Swerve, Tank, Mecanum or Other. |
| **Auto starts** (**Auto start positions** in the app) | Left, Center, Right: pick every one they can start from. |
| **Auto routines** | How many autos are ready to run: None, 1, 2 or 3+. |
| **Scoring** | What it scores, from where, and how fast. |
| **Endgame** | None, Park, Low climb, Mid climb or High climb. |
| **Notes** | Repairs, driver experience, anything the drive team should know. |
| **Your name** (**Scout** in the app) | Who visited. |

You can add a robot photo and answer event-specific questions. Drafts are
kept on the device. In the Android app reopen the same team to resume a draft.

Photos are saved up to 1024 pixels wide or tall, and compressed until they fit
in the report. Tap or click a robot's photo to see it larger. Photos taken with
an older version of the app stay small; retake one to replace it.

On the dashboard, **What we already know** beside the form shows the team's AI
match stats, match ratings and last pit visit, so you can ask about the gaps.

## Visiting a team again

Robots change during an event. If a team already has a pit report, the form
shows the last visit, and **Start from it** fills the form with those answers
so you only change what's new. The newest visit is what the team's page shows.
On a tablet that can't reach the server, the last visit's photo can't load into
the form. The report still keeps it, if there was one: the tablet adds it when it
next syncs, even if the report went ahead by QR code.

In a browser, **Undo** restores your draft after **Clear** or **Start from it**,
including the photo. Use it before editing, saving, or leaving the form.

## After saving

The form offers the next team to visit, so you can walk the pits in order. The
dashboard starts with the teams in your next match.
On a tablet the report is kept on the device and uploads with the next sync.

> [!TIP]
> With AI scouting, the app puts pit scouting first: the **Pit** tab takes the
> **Scout** tab's place and Home points to the next pit to visit. See
> [People, AI or both](scouting-modes.md).
