import { describe, expect, it } from "vitest";
import { demoGpus, demoPits, demoReports } from "./demo";
import type { PickEntry, Plan } from "./events";
import { eventGames } from "./games";
import { aboveLine, leaders, listOf, nth, placeIn, todos, trend } from "./overview";
import { teamRows } from "./stats";
import type { AiStats, MatchScoutingMode } from "./types";
import type { ReportFeed } from "./useReports";

const NOW = 1_750_000_000_000;

describe("wording", () => {
  it("writes places and lists", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 102, 111].map(nth)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "102nd", "111th"]);
    expect([[], ["1"], ["1", "2"], ["1", "2", "3"]].map(listOf)).toEqual(["", "1", "1 and 2", "1, 2 and 3"]);
  });
});

describe("placeIn", () => {
  it("gives ties the same place", () => {
    const values = new Map([["1", 5], ["2", 9], ["3", 5], ["4", 1]]);
    expect(placeIn(values, "2")).toEqual({ place: 1, of: 4 });
    expect(placeIn(values, "1")).toEqual(placeIn(values, "3"));
    expect(placeIn(values, "4")).toEqual({ place: 4, of: 4 });
    expect(placeIn(values, "5")).toBeNull();
    expect(placeIn(null, "1")).toBeNull();
  });
});

describe("leaders", () => {
  const ai = (team: string, summary: object) => ({ team, summary: { lowData: false, ...summary }, matches: [] }) as unknown as AiStats;

  it("ranks quick cycles low to high and leaves out what nobody has", () => {
    const out = leaders([], [ai("1", { cycleS: 30, cyclesTeleop: 2 }), ai("2", { cycleS: 20, cyclesTeleop: 4 })], null, new Set());
    expect(out.find((l) => l.label === "Quickest cycle")!.top.map((t) => t.team)).toEqual(["2", "1"]);
    expect(out.find((l) => l.label === "Teleop cycles")!.top[0]).toEqual({ team: "2", text: "4.0" });
    expect(out.map((l) => l.label)).not.toContain("Auto rating");
    expect(out.map((l) => l.label)).not.toContain("Endgame EPA");
  });

  it("doesn't crown a team on one good match", () => {
    const report = demoReports(NOW)[0]!;
    const played = (team: string, rating: string, n: number) => Array.from({ length: n }, (_, i) => ({ ...report, id: `${team}-${i}`, robotNumber: team, matchNumber: String(i + 1), autoPerformance: rating, pointScoring: rating }));
    const rows = teamRows([...played("1", "5", 1), ...played("2", "4", 3)]);
    expect(leaders(rows, [], null, new Set())[0]!.top.map((t) => t.team)).toEqual(["2"]);
    // Early on, everyone has played once.
    expect(leaders(teamRows(played("1", "5", 1)), [], null, new Set())[0]!.top.map((t) => t.team)).toEqual(["1"]);
  });

  it("prefers robots tracked in enough matches", () => {
    const out = leaders([], [ai("1", { cyclesTeleop: 9, lowData: true }), ai("2", { cyclesTeleop: 4 })], null, new Set());
    expect(out[0]!.top.map((t) => t.team)).toEqual(["2"]);
  });
});

describe("trend", () => {
  const points = Array.from({ length: 10 }, (_, i) => ({ team: String(i), x: i, y: i * 2 + 1 }));

  it("fits the line and finds who beats it", () => {
    expect(trend(points)!(4)).toBeCloseTo(9);
    const better = points.map((p) => (p.team === "3" ? { ...p, y: p.y + 5 } : p));
    expect(aboveLine(better, trend(better)!)[0]!.team).toBe("3");
  });

  it("has nothing to say with few teams or no upward trend", () => {
    expect(trend(points.slice(0, 7))).toBeNull();
    expect(trend(points.map((p) => ({ ...p, y: -p.y })))).toBeNull();
    expect(trend(points.map((p) => ({ ...p, x: 1 })))).toBeNull();
  });
});

describe("todos", () => {
  const roster = ["1", "2", "3", "4", "5", "6", "7", "8", "9068"];
  const lineup = ["1", "2", "9068", "4", "5", "6"];
  const plan = (n: number) => ({ event: "2026test", roster, schedule: Array.from({ length: n }, (_, i) => ({ match: String(i + 1), teams: lineup })) }) as unknown as Plan;
  const feed = (over: Partial<ReportFeed> = {}): ReportFeed => ({
    status: "live", event: "2026test", plan: plan(4), reports: [], pits: [], ai: [], aiMatches: [], aiInsights: [], gpus: [], settings: null, usb: null, loaded: true, error: null, errorStatus: null, lastSync: NOW, ...over,
  });
  const list = (f: ReportFeed, mode: MatchScoutingMode = "people", played: string[] = []) => {
    const games = eventGames(f, null).map((g) => (played.includes(g.match) ? { ...g, played: true } : g));
    return todos({ feed: f, games, team: "9068", mode, outside: { access: null, standings: { status: "idle" } } as unknown as Parameters<typeof todos>[0]["outside"], now: NOW });
  };
  const keys = (...args: Parameters<typeof list>) => list(...args).map((t) => t.key);

  it("starts with the event, then its schedule", () => {
    expect(keys(feed({ event: undefined, plan: undefined }))[0]).toBe("event");
    expect(keys(feed({ plan: { ...plan(0) } }))[0]).toBe("schedule");
    expect(keys(feed({ status: "demo", event: undefined, plan: undefined }))).toEqual([]);
  });

  it("sends people to the next match's pits first, partners before opponents", () => {
    const [first, rest] = list(feed({ pits: [{ ...demoPits(NOW)[0]!, team: "2" }] }));
    expect(first).toMatchObject({ key: "next-pits", text: "Visit 1, 4, 5 and 6 in the pits", href: "#/pit/1" });
    expect(rest).toMatchObject({ key: "pits", text: "Visit 3 more teams in the pits" });
    // Once it's all over there's nobody left to visit.
    expect(keys(feed(), "people", ["1", "2", "3", "4"])).toEqual([]);
  });

  it("says what Parallax needs", () => {
    const gpu = { ...demoGpus(NOW)[0]!, updatedAt: NOW };
    const idle = { ...gpu, parallax: { ...gpu.parallax!, job: null, failed: 0 } };
    const played = ["1", "2", "3"];
    const text = (gpus: ReportFeed["gpus"], mode: MatchScoutingMode = "ai") => list(feed({ gpus }), mode, played).find((t) => t.key === "gpu")?.text;
    expect(text([])).toBe("Connect a GPU for Parallax");
    expect(text([], "both")).toBeUndefined();
    expect(text([{ ...gpu, updatedAt: NOW - 30 * 60_000 }])).toBe("Get Parallax back online");
    expect(text([{ ...idle, parallax: { ...idle.parallax, reachable: false } }])).toBe("Restart Parallax");
    expect(text([idle])).toBe("Analyse 3 more matches");
    // Busy already.
    expect(text([{ ...gpu, parallax: { ...gpu.parallax!, job: { id: "j", status: "processing", match: "2026test_qm3", progress: 0.4 } as never } }])).toBeUndefined();
    expect(text([idle], "people")).toBeUndefined();
  });

  it("asks for the robots missed lately, not all day", () => {
    const report = demoReports(NOW)[0]!;
    const reports = lineup.slice(1).map((robotNumber) => ({ ...report, robotNumber, matchNumber: "4" }));
    const f = feed({ plan: plan(8), reports });
    // Matches 2 and 3 have nobody, and 4 is missing one robot.
    expect(list(f).find((t) => t.key === "missed")).toMatchObject({ text: "Fill in 13 missed robots", detail: "Not scouted in the last 3 matches." });
    expect(keys(f, "ai")).not.toContain("missed");
  });

  it("brings up the pick list half way through the qualifications", () => {
    expect(keys(feed(), "people", ["1"])).not.toContain("picks");
    expect(keys(feed(), "people", ["1", "2"])).toContain("picks");
    const picked: PickEntry = { type: "pick", team: "1", event: "2026test", preference: "First" };
    expect(keys(feed({ picks: [picked] }), "people", ["1", "2"])).not.toContain("picks");
  });
});
