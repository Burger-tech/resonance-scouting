import { describe, it, expect, vi, afterEach } from "vitest";
import { assigned, csv, importEvent, planSchema, scheduleFromTba, scopeFeed, seasonEvents, shiftNames, suggestedMatch } from "./events";
import { toTeamSettings } from "./teamdocs";
import { TeamDocs } from "./useReports";
import { simulation } from "./practice";
import { autoRisks, candidates, starts, reviewIndex, forecast, matchup } from "./strategy";
import { isFlagged, teamRows } from "./stats";
import { buildDoc, blankForm } from "./scout";
import { Assembly, decodeReport, frames } from "./transfer";
import { upsertDoc } from "./couch";
import type { AiMatchPaths } from "./types";

const event = "2026test";
const doc = { ...buildDoc({ ...blankForm("Ana", "1"), robotNumber: "7", auto: 5, teleop: 2 }, "9068", 10, "aaa"), event };
const teams = ["7", "2", "3", "4", "5", "6"];
const keys = teams.map((s) => "frc" + s);
const listed = keys.map((key) => ({ key }));
const game = {
  key: event + "_qm1",
  comp_level: "qm",
  match_number: 1,
  alliances: { red: { team_keys: keys.slice(0, 3) }, blue: { team_keys: keys.slice(3) } },
};
const plan = planSchema.parse({
  type: "event",
  event,
  ...scheduleFromTba([game], listed),
  shifts: [
    { from: 1, to: 1, names: ["Ana", "", "", "Kai", "", ""] },
    { from: 2, to: 3, names: ["Kai", "", "", "", "", ""] },
  ],
});
const sample = simulation(1700000000000);
afterEach(() => vi.unstubAllGlobals());
describe("competition workflow", () => {
  it("maps qualification and playoff lineups, handles shifts and breaks", () => {
    expect(plan.schedule[0]?.teams).toEqual(teams);
    expect(assigned(plan, "1", " kai ")).toMatchObject({ seat: "B1", team: "4" });
    expect(assigned(plan, "2", "Ana").onBreak).toBe(true);
    expect(scheduleFromTba([{ ...game, key: event + "_sf2m1", comp_level: "sf" }], listed).schedule[0]?.match).toBe("sf2m1");
  });
  it("leaves out matches it can't use instead of failing the import", () => {
    const none = { team_keys: [] };
    const r = scheduleFromTba(
      [
        game,
        { ...game, match_number: 2, alliances: { red: game.alliances.red, blue: game.alliances.red } },
        { ...game, match_number: 3, alliances: { ...game.alliances, red: { team_keys: ["frc9999B", ...keys.slice(1, 3)] } } },
        { ...game, key: event + "_sf1m1", comp_level: "sf", alliances: { red: none, blue: none } },
      ],
      [...listed, { key: "frc9999B" }],
    );
    expect(r.schedule.map((m) => m.match)).toEqual(["1"]);
    expect(r.roster).toEqual(["2", "3", "4", "5", "6", "7"]);
    // The semifinal is only waiting for alliance selection.
    expect(r.skipped).toBe(2);
  });
  it("imports teams and matches without keeping the read key, and never an empty schedule", async () => {
    let games: unknown[] = [game];
    const request = vi.fn(async (url: string) => Response.json(url.endsWith("teams/simple") ? listed : url.endsWith("events/2026/simple") ? [{ key: "2026b", name: "B" }, { key: "2026a", name: "A" }] : games));
    vi.stubGlobal("fetch", request);
    const access = { kind: "direct" as const, key: "secret" };
    const imported = await importEvent(event, access);
    expect(request).toHaveBeenCalledTimes(2);
    expect(imported.patch.schedule?.[0]?.teams).toEqual(teams);
    expect(imported.summary).toBe("6 teams and 1 match imported.");
    expect(JSON.stringify(imported)).not.toContain("secret");
    games = [];
    const early = await importEvent(event, access);
    expect(early.patch).toEqual({ roster: ["2", "3", "4", "5", "6", "7"] });
    expect(early.summary).toContain("isn't published yet");
    // Published, but nothing usable in it.
    games = [{ ...game, alliances: { red: game.alliances.red, blue: game.alliances.red } }];
    const unusable = await importEvent(event, access);
    expect(unusable.patch).not.toHaveProperty("schedule");
    expect(unusable.summary).toBe("6 teams imported. 1 match left out: the lineup isn't six plain team numbers.");
    expect((await seasonEvents(2026, access)).map((e) => e.key)).toEqual(["2026a", "2026b"]);
  });
  it("separates legacy, current and historical reports and keeps corrections", () => {
    const docs = new TeamDocs();
    const records = [
      doc,
      { ...doc, _id: "old", event: undefined },
      { ...doc, _id: "other", event: "2025test" },
      { _id: "team-settings", activeEvent: event },
      { _id: "event-" + event, ...plan },
      { _id: "p-1", type: "pit", event, team: "7", answers: { Fuel: "15" } },
      { _id: "pick-test", type: "pick", team: "7", event, favorite: true },
    ];
    docs.apply(records.map((d) => ({ id: d._id, doc: d, seq: 1 })));
    const raw = { ...sample, ...docs.snapshot(), status: "live" as const };
    const scoped = scopeFeed(raw, event);
    expect(scoped.reports.map((r) => r.id)).toEqual([doc._id]);
    expect(scoped.plan).toEqual(plan);
    expect(scoped.picks?.[0]?.favorite).toBe(true);
    expect(scoped.pits[0]?.answers).toEqual({ Fuel: "15" });
    expect(scopeFeed(raw, "").reports[0]?.id).toBe("old");
    expect(scopeFeed(raw, "2025test").pits).toHaveLength(0);
    docs.apply([{ id: doc._id, seq: 2, doc: { ...doc, robotNumber: "8", history: [{ at: 11, by: "A", before: "7" }] } }]);
    expect(docs.snapshot().reports.find((r) => r.robotNumber === "8")?.history?.[0]?.before).toBe("7");
  });
  it("rejects stale edits before PUT", async () => {
    const request = vi.fn(async () => Response.json({ _rev: "2-b" }));
    vi.stubGlobal("fetch", request);
    await expect(upsertDoc({ url: "/db", db: "test", username: "", password: "" }, doc._id, { _rev: "1-a" })).rejects.toThrow("changed");
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("counts distinct matches, separates defense, and supports custom weights and recent form", () => {
    const strong = { ...doc, id: "a", special: "Played Heavy Defense" };
    const weak = { ...strong, matchNumber: "2", timestamp: 20, autoPerformance: "1" };
    const reports = [strong, { ...strong, id: "b" }, weak];
    expect(teamRows(reports)[0]?.avgAuto).toBe(3);
    expect(isFlagged(strong)).toBe(false);
    const [c] = candidates({ ...sample, plan: undefined, reports, pits: [], ai: [] }, 1, 100, 0);
    expect(c?.score).toBe(1);
    expect(c?.issues).toBe(0);
    expect(c?.defense).toBe(true);
    // A final counts as later than a semifinal, with or without a schedule.
    const playoffs = [{ ...weak, matchNumber: "f1m1", autoPerformance: "5" }, { ...weak, id: "s", matchNumber: "sf1m1" }];
    expect(candidates({ ...sample, plan: undefined, reports: playoffs, pits: [], ai: [] }, 1, 100, 0)[0]?.score).toBe(5);
    const f = forecast([c!, c!, c!])!;
    expect(f).toMatchObject({ unit: "rating", seen: c!.games.length });
    expect(forecast([c!, c!])).toBeNull();
    expect(matchup(f, f)).toBe("Looks close");
    expect(matchup(f, { ...f, value: f.value * 2 })).toBe("Blue looks stronger");
    expect(matchup(f, { ...f, unit: "cycles" })).toBeNull();
  });
  it("counts tracked robots as covered without manual ratings in AI mode", () => {
    const team = sample.ai[0]!;
    const row = { ...team.matches[0]!, counted: true };
    const settings = toTeamSettings({ _id: "team-settings", matchScouting: "ai" });
    const review = reviewIndex({ ...sample, settings, reports: [], ai: [{ ...team, matches: [row] }] });
    expect(review(row.match, team.team).done).toBe(true);
    expect(review("9999", team.team).done).toBe(false);
  });
  it("asks for review when tracking is incomplete", () => {
    const a = sample.ai[0]!,
      row = a.matches[0]!;
    expect(reviewIndex({ ...sample, ai: [{ ...a, matches: [{ ...row, counted: false }] }] })(row.match, a.team).review).toBe("Low tracking");
  });
  it("checks simultaneous paths in alliance coordinates and avoids reusing starts", () => {
    const m: AiMatchPaths = {
      ...sample.aiMatches[0]!,
      field: [16, 8],
      robots: [
        {
          team: "1",
          alliance: "blue",
          station: 1,
          seenS: 2,
          pieces: [
            {
              auto: true,
              points: [
                [1, 2],
                [3, 2],
              ],
              times: [0, 2],
            },
          ],
        },
        {
          team: "2",
          alliance: "red",
          station: 2,
          seenS: 2,
          pieces: [
            {
              auto: true,
              points: [
                [15, 6],
                [13, 6],
              ],
              times: [0, 2],
            },
          ],
        },
      ],
    };
    expect(autoRisks(["1", "2"], [m])[0]).toMatchObject({ teams: ["1", "2"], close: 1, compared: 1 });
    m.robots[1]!.pieces[0]!.times = [3, 5];
    expect(autoRisks(["1", "2"], [m])[0]).toMatchObject({ close: 0, compared: 0 });
    const p = sample.pits[0]!;
    expect(
      starts([
        { ...p, autoStarts: ["Left", "Right"] },
        { ...p, autoStarts: ["Left"] },
      ]),
    ).toEqual(["Right", "Left"]);
  });
  it("round trips unordered UTF-8 QR frames, checks destination, and strips extra fields", () => {
    const report = { ...doc, text: "🏁".repeat(600) };
    const reader = new Assembly();
    const parts = frames(report).reverse();
    expect(parts.length).toBeGreaterThan(1);
    const value = parts.map((s) => reader.add(s)).at(-1)!.value!;
    expect(decodeReport(value, event, "9068")).toEqual(report);
    expect(() => decodeReport(value, "other", "9068")).toThrow("event");
    expect(() => decodeReport(value, event, "42")).toThrow("team");
    expect(() => decodeReport(JSON.stringify({ ...doc, _id: "team-settings" }), event, "")).toThrow();
    expect(decodeReport(JSON.stringify({ ...doc, _rev: "evil" }), event, "")).not.toHaveProperty("_rev");
  });
  it("quotes notes and escapes spreadsheet formulas", () => {
    expect(csv([['x,"y"', " =danger"]])).toContain('"x,""y""","\' =danger"');
  });
});

it("reads an encoded QR matrix using the dashboard scanner", async () => {
  const qr = await import("qrcode");
  const { default: scan } = await import("jsqr");
  const frame = frames(doc)[0]!;
  const { modules } = qr.create(frame);
  const side = (modules.size + 8) * 4;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const col = Math.floor(x / 4) - 4,
        row = Math.floor(y / 4) - 4;
      if (col >= 0 && row >= 0 && col < modules.size && row < modules.size && modules.get(row, col))
        pixels.fill(0, 4 * (side * y + x), 4 * (side * y + x) + 3);
    }
  expect(scan(pixels, side, side)?.data).toBe(frame);
});

it("keeps partial QR progress across duplicates and unrelated scans", () => {
  const reader = new Assembly();
  const parts = frames({ ...doc, text: "notes".repeat(300) });
  const first = reader.add(parts[0]!);
  expect(reader.add(parts[0]!)).toEqual(first);
  expect(() => reader.add(frames({ ...doc, _id: "m-other" })[0]!)).toThrow("Different report");
  expect(parts.slice(1).map((part) => reader.add(part)).at(-1)?.value).toContain(doc._id);
  expect(() => reader.add(frames(doc)[0]!.replace(doc._id, "m-other"))).toThrow("ID");
});


it("suggests uncovered assignments across breaks, partial matches and team links", () => {
  const schedule = ["1", "2", "3", "sf2m1"].map((match) => ({ match, teams }));
  const eventPlan = { ...plan, schedule };
  const reports = [{ matchNumber: "1", robotNumber: "7" }];
  expect(suggestedMatch(eventPlan, reports, "Kai")).toBe("1");
  // Playoffs keep the last shift's seats, where Ana is on break.
  expect(suggestedMatch(eventPlan, reports, "Ana")).toBe("");
  expect(assigned(eventPlan, "sf2m1", "Kai")).toMatchObject({ seat: "R1", team: "7" });
  expect(assigned(eventPlan, "sf2m1", "Ana").onBreak).toBe(true);
  expect(shiftNames(eventPlan)).toEqual(["Ana", "Kai"]);
  expect(assigned(eventPlan, "", "Kai").seat).toBeUndefined();
  expect(assigned(eventPlan, "sf", "Kai").seat).toBeUndefined();
  expect(suggestedMatch(eventPlan, reports, "New scout")).toBe("1");
  expect(suggestedMatch(eventPlan, reports, "Kai", "7")).toBe("2");
  expect(suggestedMatch(eventPlan, reports, "Kai", "999")).toBe("");
  const complete = teams.map((robotNumber) => ({ matchNumber: "1", robotNumber }));
  expect(suggestedMatch(eventPlan, complete, "Kai")).toBe("2");
  expect(suggestedMatch(eventPlan, complete, "New scout")).toBe("2");
  // Someone joining late starts where everyone is, not at the first gap.
  const later = [{ matchNumber: "1", robotNumber: "7" }, { matchNumber: "3", robotNumber: "7" }];
  expect(suggestedMatch(eventPlan, later, "New scout")).toBe("3");
  expect(suggestedMatch(eventPlan, later, "New scout", undefined, "R1")).toBe("sf2m1");
  expect(suggestedMatch(eventPlan, later, "New scout", undefined, "B3")).toBe("3");
  expect(suggestedMatch(eventPlan, ["1", "2", "3", "sf2m1"].map((matchNumber) => ({ matchNumber, robotNumber: "7" })), "New scout", undefined, "R1")).toBe("");
  // A mistyped match number doesn't skip everyone ahead: a robot that isn't in it, or a match hours away.
  expect(suggestedMatch(eventPlan, [...reports, { matchNumber: "3", robotNumber: "99" }], "New scout")).toBe("1");
  const timed = { ...eventPlan, schedule: schedule.map((row, i) => ({ ...row, time: 1_800_000_000 + i * 3 * 3600 })) };
  const early = { matchNumber: "3", robotNumber: "7", timestamp: 1_800_000_000_000 };
  expect(suggestedMatch(timed, [...reports, early], "New scout")).toBe("1");
  expect(suggestedMatch(timed, [...reports, { ...early, timestamp: early.timestamp + 6 * 3_600_000 }], "New scout")).toBe("3");
});
