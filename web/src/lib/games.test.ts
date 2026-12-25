import { describe, expect, it } from "vitest";
import type { Plan } from "./events";
import { entryWarning, eventGames, formatStart, formatUntil, nextGame, resultFor, sideOf } from "./games";
import type { TbaMatch } from "./tba";
import type { MatchReport } from "./types";

const A = ["1", "2", "3", "4", "5", "6"];
const B = ["7", "8", "9", "10", "11", "12"];
const plan = (...schedule: { match: string; teams: string[]; time?: number }[]) => ({ schedule }) as Plan;
const report = (matchNumber: string, robotNumber: string, timestamp = 0) => ({ matchNumber, robotNumber, timestamp }) as MatchReport;
/** [reported] matches each have a report on their first robot. */
const feed = (p: Plan, reported: string[] = [], reports: MatchReport[] = []) => ({
  plan: p,
  reports: [...reported.map((m) => report(m, p.schedule.find((row) => row.match === m)!.teams[0]!)), ...reports],
  ai: [],
  aiMatches: [],
});
const official = (label: string, teams: string[], scores: [number | null, number | null] = [null, null], time?: number): TbaMatch => ({
  key: `2026test_${label}`,
  compLevel: /^\d+$/.test(label) ? "qm" : "sf",
  matchNumber: 1,
  setNumber: 1,
  label,
  red: { teams: teams.slice(0, 3), score: scores[0], fouls: null },
  blue: { teams: teams.slice(3), score: scores[1], fouls: null },
  time,
});

describe("eventGames", () => {
  it("takes scores and times from The Blue Alliance over the schedule's", () => {
    const [first, second] = eventGames(feed(plan({ match: "1", teams: A, time: 100 }, { match: "2", teams: B, time: 200 })), [official("1", A, [50, 40], 130)]);
    expect(first).toMatchObject({ match: "1", red: 50, blue: 40, played: true, time: 130_000 });
    expect(second).toMatchObject({ match: "2", red: null, blue: null, played: false, time: 200_000 });
  });

  it("counts a match nobody scouted as played once a later one is", () => {
    const games = eventGames(feed(plan({ match: "1", teams: A }, { match: "2", teams: B }, { match: "3", teams: A }), ["2"]), null);
    expect(games.map((g) => g.played)).toEqual([true, true, false]);
  });

  it("isn't thrown off by a mistyped match number", () => {
    const at = Date.UTC(2027, 2, 5, 16) / 1000;
    const rows = Array.from({ length: 10 }, (_, i) => ({ match: String(i + 1), teams: i % 2 ? B : A, time: at + i * 20 * 60 }));
    const played = (...reports: MatchReport[]) => eventGames(feed(plan(...rows), ["1"], reports), null).filter((g) => g.played).length;
    const during = (at + 10 * 60) * 1000;
    // Match 2 typed as 9: a robot that isn't in it, or the one a seat filled in from it.
    expect(played(report("9", B[0]!, during))).toBe(1);
    expect(played(report("9", A[0]!, during))).toBe(1);
    // The same report once match 9 really is about to start, and a little early.
    expect(played(report("9", A[0]!, (at + 8 * 20 * 60) * 1000))).toBe(9);
    expect(played(report("2", B[0]!, during))).toBe(2);
    // The Blue Alliance's time wins when the event runs ahead of the imported one.
    const ahead = eventGames(feed(plan(...rows), [], [report("9", A[0]!, during)]), [official("9", A, [null, null], at + 15 * 60)]);
    expect(ahead.filter((g) => g.played)).toHaveLength(9);
  });

  it("adds playoffs nobody has imported, in order, and skips ones without alliances yet", () => {
    const games = eventGames(feed(plan({ match: "1", teams: A })), [official("sf2m1", B), official("sf1m1", A, [9, 9]), official("sf3m1", [])]);
    expect(games.map((g) => g.match)).toEqual(["1", "sf1m1", "sf2m1"]);
    expect(games.map((g) => g.played)).toEqual([true, true, false]);
  });

  it("is empty without a schedule", () => {
    expect(eventGames({ reports: [], ai: [], aiMatches: [] }, null)).toEqual([]);
  });
});

describe("a team's matches", () => {
  const games = eventGames(feed(plan({ match: "1", teams: A }, { match: "2", teams: B }, { match: "3", teams: A })), [official("1", A, [50, 40])]);

  it("finds the team's next match, or the event's when it has none", () => {
    expect(nextGame(games, "1")?.match).toBe("3");
    expect(nextGame(games, "8")?.match).toBe("2");
    expect(nextGame(games, "")?.match).toBe("2");
    expect(nextGame(games.slice(0, 1), "1")).toBeUndefined();
  });

  it("knows the side and the result from it", () => {
    const [scored, unplayed] = games;
    expect([sideOf(scored!, "3"), sideOf(scored!, "4"), sideOf(scored!, "99")]).toEqual(["red", "blue", null]);
    expect([resultFor(scored!, "1"), resultFor(scored!, "6"), resultFor(scored!, "99"), resultFor(unplayed!, "8")]).toEqual(["Won", "Lost", null, null]);
    expect(resultFor({ ...scored!, blue: 50 }, "1")).toBe("Tied");
  });
});

describe("match times", () => {
  const now = new Date(2026, 3, 3, 14, 0).getTime();
  const min = 60_000;

  it("counts down only while it's close", () => {
    expect(formatUntil(now + 12 * min, now)).toBe("in 12 min");
    expect(formatUntil(now + 60 * min, now)).toBe("in 1 h");
    expect(formatUntil(now + 95 * min, now)).toBe("in 1 h 35 min");
    expect(formatUntil(now - 2 * min, now)).toBe("about now");
    // Running late without a prediction, or tomorrow: the clock time is enough.
    expect(formatUntil(now - 20 * min, now)).toBe("");
    expect(formatUntil(now + 20 * 60 * min, now)).toBe("");
  });

  it("adds the weekday on another day", () => {
    const tomorrow = new Date(2026, 3, 4, 9, 5).getTime();
    expect(formatStart(tomorrow, now)).toContain(new Date(tomorrow).toLocaleDateString([], { weekday: "short" }));
    expect(formatStart(now, now)).not.toContain(new Date(now).toLocaleDateString([], { weekday: "short" }));
  });
});

describe("entryWarning", () => {
  const now = new Date(2027, 2, 5, 10, 0).getTime();
  const p = plan({ match: "6", teams: A, time: now / 1000 }, { match: "66", teams: B, time: now / 1000 + 5 * 3600 }, { match: "67", teams: A });

  it("points out a match or team that looks mistyped", () => {
    expect(entryWarning(p, "66", B[0]!, now)).toBe(`Q66 isn't due until ${formatStart(now + 5 * 3_600_000, now)}. Check the match number.`);
    expect(entryWarning(p, "6", "99", now)).toBe("Team 99 isn't in Q6. Check both numbers, unless it's a late substitute.");
    expect(entryWarning(p, "660", "", now)).toBe("Q660 isn't on the schedule. Check the match number.");
  });

  it("says nothing when it looks right or can't tell", () => {
    expect(entryWarning(p, "6", A[0]!, now)).toBe("");
    expect(entryWarning(p, "6", "", now)).toBe("");
    expect(entryWarning(p, "66", B[0]!, now + 4.5 * 3_600_000)).toBe("");
    // No time for this match, playoffs not imported yet, and no schedule at all.
    expect(entryWarning(p, "67", A[0]!, now)).toBe("");
    expect(entryWarning(p, "sf1m1", "99", now)).toBe("");
    expect(entryWarning(plan(), "6", "99", now)).toBe("");
    expect(entryWarning(undefined, "6", "99", now)).toBe("");
  });
});
