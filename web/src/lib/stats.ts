import { NORMAL_STATUS, type MatchReport, type MatchSummary, type RobotStats } from "./types";

const matchOrder = (m: MatchReport) => {
  const n = Number.parseInt(m.matchNumber, 10);
  return Number.isNaN(n) ? 0 : n;
};

export const sortByMatch = (reports: MatchReport[]) =>
  [...reports].sort((a, b) => matchOrder(a) - matchOrder(b) || a.timestamp - b.timestamp);

const average = (values: string[]) => {
  const nums = values.map(Number.parseFloat).filter((n) => !Number.isNaN(n));
  return nums.length === 0 ? 0 : nums.reduce((a, b) => a + b, 0) / nums.length;
};

/** Mirrors processRobotStats() in the tablet app's Stats.kt so both rank identically. */
export function processRobotStats(reports: MatchReport[]): RobotStats[] {
  const byRobot = new Map<string, MatchReport[]>();
  for (const r of reports) {
    const list = byRobot.get(r.robotNumber);
    if (list) list.push(r);
    else byRobot.set(r.robotNumber, [r]);
  }
  return [...byRobot.entries()]
    .map(([robotNumber, matches]) => {
      const avgAuto = average(matches.map((m) => m.autoPerformance));
      const avgTeleop = average(matches.map((m) => m.pointScoring));
      return {
        robotNumber,
        matches: sortByMatch(matches),
        avgAuto,
        avgTeleop,
        totalPerformance: (avgAuto * 0.75 + avgTeleop) / 2,
      };
    })
    .sort((a, b) => b.totalPerformance - a.totalPerformance);
}

export function summarizeMatches(reports: MatchReport[]): MatchSummary[] {
  const byMatch = new Map<string, MatchReport[]>();
  for (const r of reports) {
    const key = r.matchNumber.trim();
    if (!key) continue;
    const list = byMatch.get(key);
    if (list) list.push(r);
    else byMatch.set(key, [r]);
  }
  return [...byMatch.entries()]
    .map(([matchNumber, list]) => ({
      matchNumber,
      reports: [...list].sort((a, b) => a.robotNumber.localeCompare(b.robotNumber, undefined, { numeric: true })),
      robots: [...new Set(list.map((r) => r.robotNumber))],
      scouts: [...new Set(list.map((r) => r.scouterName))],
      flagged: list.filter(isFlagged).length,
      latest: Math.max(...list.map((r) => r.timestamp)),
    }))
    .sort((a, b) => (Number.parseInt(b.matchNumber, 10) || 0) - (Number.parseInt(a.matchNumber, 10) || 0));
}

export const isFlagged = (r: MatchReport) => r.special.trim() !== "" && r.special !== NORMAL_STATUS && r.special !== "None";

export function reportMatchesQuery(r: MatchReport, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [r.matchNumber, r.robotNumber, r.scouterName, r.special, r.text].some((f) =>
    f.toLowerCase().includes(needle),
  );
}

export const filterReports = (reports: MatchReport[], query: string) =>
  query.trim() ? reports.filter((r) => reportMatchesQuery(r, query)) : reports;

export const distinctMatchCount = (reports: MatchReport[]) =>
  new Set(reports.map((r) => r.matchNumber.trim()).filter(Boolean)).size;

export const pluralize = (count: number, singular: string, plural = `${singular}s`) =>
  `${count} ${count === 1 ? singular : plural}`;

export const formatScore = (v: number) => v.toFixed(2);
export const formatAverage = (v: number) => v.toFixed(1);

export function formatReportTime(timestamp: number, now = Date.now()): string {
  if (timestamp <= 0) return "time unavailable";
  const age = Math.max(0, now - timestamp);
  if (age < 60_000) return "just now";
  if (age < 3_600_000) return `${Math.floor(age / 60_000)}m ago`;
  if (age < 86_400_000) return `${Math.floor(age / 3_600_000)}h ago`;
  return new Date(timestamp).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
