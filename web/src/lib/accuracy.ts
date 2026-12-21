/**
 * Scouting accuracy: how well our scouts' numbers line up with the official
 * score of each played qualification match.
 *
 * Scouts don't count points; they rate auto and teleop from 1 to 5. So each
 * robot's number for a match is its composite for that match (stats.ts:
 * observers combined with perMatch, then reportComposite), an alliance's
 * scouted total is the sum over its three robots, and one factor for the
 * whole event turns that into points: the least-squares fit (through zero) of
 * official score on scouted total. Error = scouted points − official points,
 * with the foul points the alliance was given taken off the official score
 * when TBA's breakdown has them.
 */
import { perMatch, reportComposite } from "./stats";
import type { TbaAlliance, TbaMatch } from "./tba";
import type { MatchReport } from "./types";

/** An alliance is an outlier when its error is this many standard deviations out. */
export const OUTLIER_SD = 2;
/** Too few alliances and the standard deviation means little. */
export const MIN_FOR_OUTLIERS = 6;
/** A scout is flagged when their average miss is this much bigger than everyone's. */
export const SCOUT_FLAG_RATIO = 1.5;
export const MIN_FOR_SCOUT_FLAG = 3;

export interface AllianceCheck {
  color: "red" | "blue";
  teams: string[];
  /** Teams with no scouted rating for this match. */
  missing: string[];
  /** Sum of the robots' match composites; null when a robot is missing. */
  scouted: number | null;
  /** `scouted` turned into points with the event's factor. */
  predicted: number | null;
  /** Official score without the fouls this alliance was given (when TBA says). */
  official: number;
  foulsRemoved: boolean;
  error: number | null;
  outlier: boolean;
  scouts: string[];
}

export interface MatchCheck {
  key: string;
  label: string;
  matchNumber: number;
  alliances: [AllianceCheck, AllianceCheck];
}

export interface ScoutCheck {
  name: string;
  /** Alliances (with all three robots scouted) this scout covered a robot in. */
  alliances: number;
  /** Mean signed error: above zero, their alliances came out higher than the official score. */
  bias: number;
  /** Mean absolute error. */
  mae: number;
  outliers: number;
  flagged: boolean;
}

export interface AccuracyReport {
  matches: MatchCheck[];
  scouts: ScoutCheck[];
  /** Points per composite point; null until a full alliance has been checked. */
  factor: number | null;
  /** Alliances with all three robots scouted. */
  compared: number;
  /** Played alliances skipped because a robot had no rating. */
  incomplete: number;
  mae: number | null;
  rmse: number | null;
  /** Standard deviation of the errors (for outliers). */
  sd: number | null;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Each robot's combined rating and scouts per match, from the reports. */
function robotsByMatch(reports: MatchReport[]) {
  const out = new Map<string, { value: number | null; scouts: string[] }>();
  const groups = new Map<string, MatchReport[]>();
  for (const r of reports) {
    const k = `${r.matchNumber.trim()}:${r.robotNumber.trim()}`;
    const list = groups.get(k);
    if (list) list.push(r);
    else groups.set(k, [r]);
  }
  for (const [k, rows] of groups) {
    const combined = perMatch(rows);
    const values = combined.map(reportComposite).filter((v): v is number => v !== null);
    out.set(k, {
      value: values.length ? mean(values) : null,
      scouts: [...new Set(rows.map((r) => r.scouterName.trim()).filter(Boolean))],
    });
  }
  return out;
}

/** Compares the event's played qualification matches with our reports for them. */
export function scoutingAccuracy(reports: MatchReport[], matches: TbaMatch[]): AccuracyReport {
  const robots = robotsByMatch(reports);
  const played = matches
    .filter((m) => m.compLevel === "qm" && m.red.score !== null && m.blue.score !== null)
    .sort((a, b) => a.matchNumber - b.matchNumber);

  const check = (m: TbaMatch, color: "red" | "blue", a: TbaAlliance): AllianceCheck => {
    const rows = a.teams.map((t) => ({ team: t, row: robots.get(`${m.label}:${t}`) }));
    const missing = rows.filter((r) => r.row?.value === null || r.row === undefined).map((r) => r.team);
    const scouted = missing.length || !rows.length ? null : rows.reduce((s, r) => s + r.row!.value!, 0);
    const foulsRemoved = a.fouls !== null;
    return {
      color,
      teams: a.teams,
      missing,
      scouted,
      predicted: null,
      official: a.score! - (a.fouls ?? 0),
      foulsRemoved,
      error: null,
      outlier: false,
      scouts: [...new Set(rows.flatMap((r) => r.row?.scouts ?? []))],
    };
  };

  const checks: MatchCheck[] = played.map((m) => ({
    key: m.key,
    label: m.label,
    matchNumber: m.matchNumber,
    alliances: [check(m, "red", m.red), check(m, "blue", m.blue)],
  }));
  const all = checks.flatMap((m) => m.alliances);
  const full = all.filter((a) => a.scouted !== null);

  // Least squares through zero: official ≈ factor × scouted.
  const sxx = full.reduce((s, a) => s + a.scouted! ** 2, 0);
  const factor = sxx > 0 ? full.reduce((s, a) => s + a.scouted! * a.official, 0) / sxx : null;
  if (factor !== null) {
    for (const a of full) {
      a.predicted = factor * a.scouted!;
      a.error = a.predicted - a.official;
    }
  }
  const errors = full.map((a) => a.error).filter((e): e is number => e !== null);
  const mae = errors.length ? mean(errors.map(Math.abs)) : null;
  const rmse = errors.length ? Math.sqrt(mean(errors.map((e) => e * e))) : null;
  const avg = mean(errors);
  const sd = errors.length > 1 ? Math.sqrt(errors.reduce((s, e) => s + (e - avg) ** 2, 0) / (errors.length - 1)) : null;
  if (sd !== null && sd > 0 && errors.length >= MIN_FOR_OUTLIERS) {
    for (const a of full) a.outlier = Math.abs(a.error! - avg) > OUTLIER_SD * sd;
  }

  const byScout = new Map<string, AllianceCheck[]>();
  for (const a of full) {
    if (a.error === null) continue;
    for (const s of a.scouts) {
      const list = byScout.get(s);
      if (list) list.push(a);
      else byScout.set(s, [a]);
    }
  }
  const scouts = [...byScout.entries()]
    .map(([name, list]): ScoutCheck => {
      const e = list.map((a) => a.error!);
      const scoutMae = mean(e.map(Math.abs));
      return {
        name,
        alliances: list.length,
        bias: mean(e),
        mae: scoutMae,
        outliers: list.filter((a) => a.outlier).length,
        flagged: mae !== null && mae > 0 && list.length >= MIN_FOR_SCOUT_FLAG && scoutMae > SCOUT_FLAG_RATIO * mae,
      };
    })
    .sort((a, b) => b.mae - a.mae || a.name.localeCompare(b.name));

  return {
    matches: checks,
    scouts,
    factor,
    compared: full.length,
    incomplete: all.length - full.length,
    mae,
    rmse,
    sd,
  };
}
