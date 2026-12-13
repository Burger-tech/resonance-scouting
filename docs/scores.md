# Scores and rankings

The team board ranks robots by a **composite score** built from the scouts'
ratings. The tablets and the dashboard compute it the same way, so the numbers
match everywhere.

## Composite score

For each team, average all of its autonomous ratings and all of its teleop
scoring ratings, then:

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
| **Flags** | Reports with a robot status other than normal. See [Match scouting](match-scouting.md#robot-status). |

## Reading it well

- **Early in an event, look at Reports.** A team with one great match can top
  the board until more data comes in.
- **Two strong numbers can hide different robots.** A team page's chart shows
  whether a team is steady or swings between great and poor.
- **Read the notes.** The scout notes and pit report say *why* a number is
  what it is.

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
