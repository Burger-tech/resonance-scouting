import { describe, expect, it } from "vitest";
import {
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
