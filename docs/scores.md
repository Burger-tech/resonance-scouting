# Scores and rankings

The team board ranks robots by a **composite score** built from the scouts'
ratings. The tablets and the dashboard compute it the same way, so the numbers
match everywhere.

## Composite score

For each team, first average the scouts' ratings for the same match.
Each match then contributes equally to average auto and average teleop.
Use those averages in this formula.

```
composite = (average auto × 0.75 + average teleop) ÷ 2
```

Autonomous counts three quarters as much as teleop. The highest possible
composite is **4.38** (5 in both), and a robot rated 3 in both scores **2.63**.

Rank 1 is the highest composite.

## The other columns

| Column | What it is |
| --- | --- |
| **Reports** | How many match reports the team has. More reports, more trustworthy numbers. |
| **Auto** | Average autonomous rating, 1 to 5. |
| **Teleop** | Average teleop scoring rating, 1 to 5. |
| **Consistency** | How much the team's composite moves from match to match (the standard deviation). Lower is more consistent. |
| **Flags** | Reports of a breakdown, disconnect or tip. See [Match scouting](match-scouting.md#robot-status). |

## Your own questions

If your event has [number, counter or rating questions](events.md#assign-scouts-and-customize-forms)
on the match form, a team's page lists its average for each one under **Your
questions**, with how many matches it covers and the lowest and highest match.
Yes-or-no questions show how often the answer was yes, choice questions the
usual choice with a count of each, and text questions the latest answer.
Scouts who watched the same match are combined first, so each match counts once:
numbers are averaged, and for the other kinds the most common answer counts,
with the latest report breaking a tie. A counter that's never tapped is saved
as 0 and an unticked yes-or-no box as No, so those matches count too. Blank
answers, and number answers that aren't plain numbers, are left out rather
than counted as zero. A question you've removed no longer shows here. None of this
changes the composite or the rankings.

## Strategy ratings

[Strategy](events.md#alliance-selection) uses adjustable weights and divides by
their sum for a five-point rating. A team seen in fewer than three matches is marked **Only 1
match** or **Only 2 matches**: treat its numbers as a first guess.

## Reading it well

- **Early in an event, look at Reports.** A team with one great match can top
  the board until more data comes in.
- **Two strong numbers can hide different robots.** **Match by match** on a
  team page shows whether a team is steady or swings between great and poor.
- **Read the notes.** The scout notes and pit report say *why* a number is
  what it is.

## Official numbers

Beside your scouts' numbers, the dashboard shows what two public sites say
about each team at the event:

| Number | Where from | What it is |
| --- | --- | --- |
| **EPA** | [Statbotics](https://www.statbotics.io) | Expected points added: about how many points the robot adds to its alliance's score. **More numbers** on a team page splits it into auto, teleop and endgame. |
| **OPR** | The Blue Alliance | Offensive power rating, worked out from the alliances' official scores. **More numbers** also shows CCWM. |
| **Event rank** | The Blue Alliance | The official qualification ranking and win-loss-tie record. |

EPA and OPR are in points, and the composite is a rating out of 4.38, so
don't compare those columns with each other directly. The **Overall** score
does that for you.

### Overall ranking

The Teams page, team pages and the Strategy pick list rank teams by
**Overall**, out of 100. It puts your scouting together with the outside
numbers:

- each measure becomes a percentile at the event (100 is the event's best,
  0 its worst), so ratings out of five and points can be weighed together;
- the composite counts half, EPA and OPR a quarter each;
- a measure a team doesn't have (Statbotics down, no TBA key yet) drops out,
  and the others carry its weight. With neither, Overall is your scouting alone.

Hover an Overall score to see its three percentiles. **Rank by → Scouting
only** on the Teams page goes back to the composite order the tablets show
(the tablets always rank by composite). On the Strategy page, the
**Statbotics EPA** and **TBA OPR** sliders under **How teams are ranked** set how much each counts against your
scouting (which counts 100); set both to 0 to rank by scouting alone. On the
AI board, Parallax's teleop cycles stand in for your scouting.

### The Blue Alliance key

Statbotics needs no key, so EPA appears on every dashboard. The Blue
Alliance needs a read key (thebluealliance.com/account → Read API Keys). On
the hosted site an admin saves it once in **Settings → The Blue Alliance**,
and the whole team uses it (cloud GPU runs use the same key). Self-hosted,
save it in **Settings → The Blue Alliance** on each laptop; it's kept in that
browser.

The numbers refresh every few minutes. When either site is down, its columns
show — and the rest of the dashboard carries on.

EPA is the team's number at your active event when Statbotics has one. With no
active event, or before Statbotics has the event, it's each team's **season**
EPA instead, and a line above the table says so. Overall then compares it
among the teams here (the roster, the schedule and everyone scouted), not all
of FRC. OPR only exists for an event:
it needs an active event (choose one on the Events page), the team's TBA key,
and the event's first qualification matches. When OPR is empty, the line above
the table says which of those is missing. Demo data has neither.

## AI numbers

When Parallax is running, it measures robots from match video instead of
rating them. The dashboard's AI team board ranks teams by **Overall**, with
teleop scoring cycles per match in place of your scouts' ratings and EPA and
OPR added as above. Click a column to sort by it instead. The tablets rank by
teleop cycles alone. A team's page shows:

| Stat | What it is |
| --- | --- |
| **Teleop cycles** | Scoring trips per match in teleop. |
| **Auto cycles** | Scoring trips per match in auto. |
| **Cycle time** | Median seconds per scoring trip. |
| **Average speed** | While on the field, in m/s. |
| **Time moving** | Share of the match spent driving. |
| **Time on the far side** | Seconds per match in the opponents' half, mostly defense. |
| **Auto routines** | Different auto paths seen. |
| **Tracked** | Share of match time Parallax could follow the robot. |

When Parallax could only follow a robot for a small part of a match, that
match is greyed out and left out of the averages. See
[AI scouting with Parallax](ai-scouting.md).
