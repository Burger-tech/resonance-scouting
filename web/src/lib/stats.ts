import { NORMAL_STATUS, type MatchReport, type MatchSummary, type RobotStats } from "./types";

const PLAYOFF_LEVELS = ["ef", "qf", "sf", "f"];

/**
 * Where a match falls in an event: qualifications by number ("12"), then
 * playoffs ("sf2m1", as imported from The Blue Alliance) by round, set and
 * game; anything else after those. The tablet app orders matches the same way.
 */
export function matchRank(match: string): number {
  const m = match.trim().toLowerCase();
  if (/^\d+$/.test(m)) return Number(m);
  const po = /^(ef|qf|sf|f)(\d+)m(\d+)$/.exec(m);
  if (!po) return Number.MAX_SAFE_INTEGER;
  return 1_000_000 + PLAYOFF_LEVELS.indexOf(po[1]!) * 100_000 + Number(po[2]) * 100 + Number(po[3]);
}

export const sortByMatch = (reports: MatchReport[]) =>
  [...reports].sort((a, b) => matchRank(a.matchNumber) - matchRank(b.matchNumber) || a.timestamp - b.timestamp);

export const averageRating = (values: string[]) => {
  const nums = values.map(Number.parseFloat).filter((n) => !Number.isNaN(n));
  return nums.length === 0 ? null : nums.reduce((a, b) => a + b, 0) / nums.length;
};

/** Combine observers before averaging games. Raw reports remain available for notes and issue review. */
export function perMatch(reports: MatchReport[]) {
  const groups = new Map<string, MatchReport[]>();
  for (const r of sortByMatch(reports)) {
    const key = JSON.stringify([r.event, r.robotNumber, r.matchNumber]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  return [...groups.values()].map((rows) => ({
    ...rows[0]!,
    scouterName: [...new Set(rows.map((r) => r.scouterName))].join(", "),
    autoPerformance: String(averageRating(rows.map((r) => r.autoPerformance)) ?? ""),
    pointScoring: String(averageRating(rows.map((r) => r.pointScoring)) ?? ""),
  }));
}

export interface AnswerAverage {
  label: string;
  average: number;
  min: number;
  max: number;
  /** Matches with at least one usable answer. */
  games: number;
}

const DECIMAL = /^-?(\d+(\.\d*)?|\.\d+)$/;

/**
 * One robot's average for each number, counter and rating question on the match form, in the
 * form's order. Scouts who watched the same match are averaged first, like the
 * ratings. Blank and non-number answers don't count. The tablet does the same
 * (Stats.kt).
 */
export function answerAverages(reports: MatchReport[], questions: readonly { label: string; kind: string; form: string }[]): AnswerAverage[] {
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  return questions
    .filter((q) => q.form === "match" && (q.kind === "number" || q.kind === "counter" || q.kind === "rating"))
    .flatMap(({ label }) => {
      const byMatch = new Map<string, number[]>();
      for (const r of reports) {
        const answer = r.answers?.[label]?.trim() ?? "";
        if (!DECIMAL.test(answer)) continue;
        const key = JSON.stringify([r.event, r.matchNumber]);
        byMatch.set(key, [...(byMatch.get(key) ?? []), Number(answer)]);
      }
      const games = [...byMatch.values()].map(mean);
      return games.length ? [{ label, average: mean(games), min: Math.min(...games), max: Math.max(...games), games: games.length }] : [];
    });
}

export function processRobotStats(reports: MatchReport[]): RobotStats[] {
  const byRobot = new Map<string, MatchReport[]>();
  for (const r of reports) {
    const list = byRobot.get(r.robotNumber);
    if (list) list.push(r);
    else byRobot.set(r.robotNumber, [r]);
  }
  return [...byRobot.entries()]
    .map(([robotNumber, matches]) => {
      const distinct = perMatch(matches);
      const avgAuto = averageRating(distinct.map((m) => m.autoPerformance)) ?? 0;
      const avgTeleop = averageRating(distinct.map((m) => m.pointScoring)) ?? 0;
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
    .sort((a, b) => matchRank(b.matchNumber) - matchRank(a.matchNumber));
}

export const isFlagged = (r: MatchReport) =>
  r.special.trim() !== "" && r.special !== NORMAL_STATUS && r.special !== "None" && r.special !== "Played Heavy Defense";

export function reportMatchesQuery(r: MatchReport, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [r.matchNumber, r.robotNumber, r.scouterName, r.special, r.text].some((f) => f.toLowerCase().includes(needle));
}

export const filterReports = (reports: MatchReport[], query: string) =>
  query.trim() ? reports.filter((r) => reportMatchesQuery(r, query)) : reports;

export const distinctMatchCount = (reports: MatchReport[]) => new Set(reports.map((r) => r.matchNumber.trim()).filter(Boolean)).size;

export const pluralize = (count: number, singular: string, plural = `${singular}s`) => `${count} ${count === 1 ? singular : plural}`;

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

// ---------- Derived views used by the web dashboard ----------

const num = (v: string) => {
  const n = Number.parseFloat(v);
  return Number.isNaN(n) ? null : n;
};

/** Composite for a single report, same weighting as the team composite. */
export function reportComposite(r: MatchReport): number | null {
  const a = num(r.autoPerformance);
  const t = num(r.pointScoring);
  if (a === null && t === null) return null;
  return ((a ?? 0) * 0.75 + (t ?? 0)) / 2;
}

/** Highest composite a team can reach (5 auto, 5 teleop). */
export const MAX_COMPOSITE = (5 * 0.75 + 5) / 2;

export interface TeamRow extends RobotStats {
  /** 1 = best composite. */
  rank: number;
  flagged: number;
  games: number;
  /** Standard deviation of per-match composites; lower = more consistent. */
  spread: number;
  lastMatch: string;
  lastSeen: number;
}

export function teamRows(reports: MatchReport[]): TeamRow[] {
  return processRobotStats(reports).map((s, i) => {
    const comps = perMatch(s.matches)
      .map(reportComposite)
      .filter((c): c is number => c !== null);
    const mean = comps.reduce((a, b) => a + b, 0) / (comps.length || 1);
    const spread = comps.length > 1 ? Math.sqrt(comps.reduce((a, c) => a + (c - mean) ** 2, 0) / (comps.length - 1)) : 0;
    const last = s.matches[s.matches.length - 1];
    return {
      ...s,
      rank: i + 1,
      games: distinctMatchCount(s.matches),
      flagged: s.matches.filter(isFlagged).length,
      spread,
      lastMatch: last?.matchNumber ?? "",
      lastSeen: Math.max(0, ...s.matches.map((m) => m.timestamp)),
    };
  });
}

export type TeamSortKey = "rank" | "team" | "reports" | "auto" | "teleop" | "spread" | "flagged";

export function sortTeamRows(rows: TeamRow[], key: TeamSortKey, dir: "asc" | "desc"): TeamRow[] {
  const val = (r: TeamRow): number | string => {
    switch (key) {
      case "rank":
        return r.rank;
      case "team":
        return Number.parseInt(r.robotNumber, 10) || 0;
      case "reports":
        return r.matches.length;
      case "auto":
        return r.avgAuto;
      case "teleop":
        return r.avgTeleop;
      case "spread":
        return r.spread;
      case "flagged":
        return r.flagged;
    }
  };
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = val(a);
    const vb = val(b);
    return (va < vb ? -1 : va > vb ? 1 : 0) * sign || a.rank - b.rank;
  });
}

export interface ScoutSummary {
  name: string;
  reports: number;
  latest: number;
}

export function summarizeScouts(reports: MatchReport[]): ScoutSummary[] {
  const by = new Map<string, ScoutSummary>();
  for (const r of reports) {
    const s = by.get(r.scouterName) ?? { name: r.scouterName, reports: 0, latest: 0 };
    s.reports += 1;
    s.latest = Math.max(s.latest, r.timestamp);
    by.set(r.scouterName, s);
  }
  return [...by.values()].sort((a, b) => b.reports - a.reports || a.name.localeCompare(b.name));
}

/** Count of each non-normal status across reports, most common first. */
export function issueBreakdown(reports: MatchReport[]): { label: string; count: number }[] {
  const by = new Map<string, number>();
  for (const r of reports) if (isFlagged(r)) by.set(r.special, (by.get(r.special) ?? 0) + 1);
  return [...by.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
}
