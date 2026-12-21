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

## Strategy ratings

[Strategy](events.md#alliance-selection) uses adjustable weights and divides by
their sum for a five-point rating. Its confidence label counts distinct matches.
One or two is low, three or four is medium, and five or more is high. The label
describes sample size and makes no guarantee about the result.

## Reading it well

- **Early in an event, look at Reports.** A team with one great match can top
  the board until more data comes in.
- **Two strong numbers can hide different robots.** A team page's chart shows
  whether a team is steady or swings between great and poor.
- **Read the notes.** The scout notes and pit report say *why* a number is
  what it is.

## Official numbers

Beside your scouts' numbers, the dashboard shows what two public sites say
about each team at the event:

| Number | Where from | What it is |
| --- | --- | --- |
| **EPA** | [Statbotics](https://www.statbotics.io) | Expected points added: about how many points the robot adds to its alliance's score. Team pages split it into auto, teleop and endgame. |
| **OPR** | The Blue Alliance | Offensive power rating, worked out from the alliances' official scores. A team page also shows CCWM. |
| **Event rank** | The Blue Alliance | The official qualification ranking and win-loss-tie record. |

EPA and OPR are in points, and the composite is a rating out of 4.38, so
compare teams within a column and don't compare columns with each other.

Statbotics needs no key, so EPA appears on every dashboard. The Blue
Alliance needs a read key. On the hosted site an admin saves it once in
**Settings**, and the whole team uses it. Self-hosted, type a TBA read key
into a team's page or **Events → Accuracy** once. It's kept in that browser.

The numbers refresh every few minutes. When either site is down, its columns
show — and the rest of the dashboard carries on. They only appear for a real
FRC event key, not demo or practice data.

## AI numbers

When Parallax is running, it measures robots from match video instead of
rating them. The AI view of the team board ranks teams by teleop scoring
cycles per match, and a team's page shows:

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
