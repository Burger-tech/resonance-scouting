import { describe, expect, it } from "vitest";
import {
  answerAverages,
  distinctMatchCount,
  filterReports,
  formatReportTime,
  isFlagged,
  processRobotStats,
  summarizeMatches,
} from "./stats";
import { NORMAL_STATUS, type MatchReport } from "./types";

const report = (over: Partial<MatchReport>): MatchReport => ({
  id: Math.random().toString(36),
  matchNumber: "1",
  scouterName: "Avery",
  scoutingTeam: "9068",
  robotNumber: "9068",
  autoPerformance: "3",
  pointScoring: "3",
  special: NORMAL_STATUS,
  text: "",
  timestamp: 1_000,
  ...over,
});

describe("processRobotStats", () => {
  it("uses the tablet composite formula and ranks by it", () => {
    const stats = processRobotStats([
      report({ robotNumber: "1", autoPerformance: "4", pointScoring: "2" }),
      report({ robotNumber: "1", autoPerformance: "2", pointScoring: "4" }),
      report({ robotNumber: "2", autoPerformance: "5", pointScoring: "5" }),
    ]);
    expect(stats.map((s) => s.robotNumber)).toEqual(["2", "1"]);
    const one = stats[1]!;
    expect(one.avgAuto).toBe(3);
    expect(one.avgTeleop).toBe(3);
    expect(one.totalPerformance).toBeCloseTo((3 * 0.75 + 3) / 2);
  });

  it("ignores non-numeric ratings instead of counting them as zero", () => {
    const [s] = processRobotStats([report({ autoPerformance: "x" }), report({ autoPerformance: "4" })]);
    expect(s!.avgAuto).toBe(4);
  });

  it("sorts each robot's matches numerically", () => {
    const [s] = processRobotStats([report({ matchNumber: "10" }), report({ matchNumber: "2" })]);
    expect(s!.matches.map((m) => m.matchNumber)).toEqual(["2", "10"]);
  });
});

describe("answerAverages", () => {
  const fuel = { label: "Fuel", kind: "number", form: "match" };
  it("averages scouts within a match, then matches, and skips blanks and words", () => {
    const rows = [
      report({ matchNumber: "1", answers: { Fuel: "10" } }),
      report({ matchNumber: "1", answers: { Fuel: "20" } }),
      report({ matchNumber: "2", answers: { Fuel: " 3.5 " } }),
      report({ matchNumber: "3", answers: { Fuel: "" } }),
      report({ matchNumber: "4", answers: { Fuel: "lots" } }),
      report({ matchNumber: "5" }),
    ];
    expect(answerAverages(rows, [fuel])).toEqual([{ label: "Fuel", average: 9.25, min: 3.5, max: 15, games: 2 }]);
  });

  it("keeps the form's order and leaves out other questions and ones nobody answered", () => {
    const rows = [report({ answers: { Fuel: "0", Climbs: "1", Color: "2" } })];
    const questions = [
      { label: "Climbs", kind: "number", form: "match" },
      fuel,
      { label: "Color", kind: "text", form: "match" },
      { label: "Weight", kind: "number", form: "pit" },
      { label: "Hoops", kind: "number", form: "match" },
    ];
    expect(answerAverages(rows, questions).map((a) => [a.label, a.average])).toEqual([["Climbs", 1], ["Fuel", 0]]);
  });
});

describe("filters and summaries", () => {
  const reports = [
    report({ matchNumber: "1", robotNumber: "254", text: "Fast cycles" }),
    report({ matchNumber: "1", robotNumber: "1678", special: "Tipped Over", scouterName: "Sam" }),
    report({ matchNumber: "2", robotNumber: "254", timestamp: 5_000 }),
  ];

  it("searches team, match, scout, status and notes case-insensitively", () => {
    expect(filterReports(reports, "FAST")).toHaveLength(1);
    expect(filterReports(reports, "sam")).toHaveLength(1);
    expect(filterReports(reports, "254")).toHaveLength(2);
    expect(filterReports(reports, "  ")).toHaveLength(3);
  });

  it("flags anything other than normal operation", () => {
    expect(reports.filter(isFlagged)).toHaveLength(1);
    expect(isFlagged(report({ special: "None" }))).toBe(false);
  });

  it("groups by match, newest match first", () => {
    const s = summarizeMatches(reports);
    expect(s.map((m) => m.matchNumber)).toEqual(["2", "1"]);
    expect(s[1]!.robots).toEqual(["254", "1678"]);
    expect(s[1]!.flagged).toBe(1);
    expect(distinctMatchCount(reports)).toBe(2);
  });
});

describe("formatReportTime", () => {
  const now = 10 * 86_400_000;
  it("formats relative ages like the tablet", () => {
    expect(formatReportTime(0, now)).toBe("time unavailable");
    expect(formatReportTime(now - 30_000, now)).toBe("just now");
    expect(formatReportTime(now - 5 * 60_000, now)).toBe("5m ago");
    expect(formatReportTime(now - 3 * 3_600_000, now)).toBe("3h ago");
  });
});

import { issueBreakdown, MAX_COMPOSITE, reportComposite, sortTeamRows, summarizeScouts, teamRows } from "./stats";

describe("dashboard views", () => {
  const reports = [
    report({ robotNumber: "1", autoPerformance: "5", pointScoring: "5", scouterName: "A" }),
    report({ robotNumber: "1", autoPerformance: "1", pointScoring: "1", scouterName: "A", special: "Tipped Over", matchNumber: "3" }),
    report({ robotNumber: "2", autoPerformance: "3", pointScoring: "3", scouterName: "B", matchNumber: "2" }),
  ];

  it("computes per-report composite on the team scale", () => {
    expect(reportComposite(reports[0]!)).toBe(MAX_COMPOSITE);
    expect(reportComposite(report({ autoPerformance: "x", pointScoring: "y" }))).toBeNull();
  });

  it("builds ranked team rows with spread, flags and last match", () => {
    const rows = teamRows(reports);
    expect(rows.map((r) => [r.robotNumber, r.rank])).toEqual([["1", 1], ["2", 2]]);
    expect(rows[0]!.flagged).toBe(1);
    expect(rows[0]!.lastMatch).toBe("3");
    expect(rows[0]!.spread).toBeGreaterThan(0);
    expect(rows[1]!.spread).toBe(0);
  });

  it("sorts rows by any column, falling back to rank", () => {
    const rows = teamRows(reports);
    expect(sortTeamRows(rows, "spread", "asc").map((r) => r.robotNumber)).toEqual(["2", "1"]);
    expect(sortTeamRows(rows, "team", "desc").map((r) => r.robotNumber)).toEqual(["2", "1"]);
  });

  it("summarizes scouts and issues", () => {
    expect(summarizeScouts(reports)).toMatchObject([{ name: "A", reports: 2 }, { name: "B", reports: 1 }]);
    expect(issueBreakdown(reports)).toEqual([{ label: "Tipped Over", count: 1 }]);
    const both = reports.map((r, i) => (i ? r : { ...r, special: "Tipped Over + Broke Down (Mechanical)" }));
    expect(issueBreakdown(both).map((b) => b.label).sort()).toEqual(["Broke Down (Mechanical)", "Tipped Over"]);
  });
});

describe("match order", () => {
  it("puts playoffs after qualifications, in playing order", async () => {
    const { matchRank } = await import("./stats");
    const order = ["f1m1", "sf13m1", "80", "sf1m1", "2", "sf2m1"].sort((a, b) => matchRank(a) - matchRank(b));
    expect(order).toEqual(["2", "80", "sf1m1", "sf2m1", "sf13m1", "f1m1"]);
  });
});
