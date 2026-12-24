import { describe, expect, it } from "vitest";
import type { Plan } from "./events";
import { eventGames, formatStart, formatUntil, nextGame, resultFor, sideOf } from "./games";
import type { TbaMatch } from "./tba";
import type { MatchReport } from "./types";

const A = ["1", "2", "3", "4", "5", "6"];
const B = ["7", "8", "9", "10", "11", "12"];
const plan = (...schedule: { match: string; teams: string[]; time?: number }[]) => ({ schedule }) as Plan;
const feed = (p: Plan, reported: string[] = []) => ({ plan: p, reports: reported.map((matchNumber) => ({ matchNumber }) as MatchReport), ai: [], aiMatches: [] });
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
