/**
 * The overall ranking: your scouting together with Statbotics' EPA and The
 * Blue Alliance's OPR, so outside numbers move teams up or down the board.
 *
 * Each measure becomes a percentile within the event (1 = the event's best,
 * 0 = its worst), so ratings out of five and points can be weighed together.
 * A team's overall score is the weighted average of the measures it has, out
 * of 100; a missing measure (Statbotics down, no TBA key, an unscouted team)
 * just drops out and the others carry its weight.
 */
import { useEffect, useState } from "react";

export interface Weights {
  scouting: number;
  epa: number;
  opr: number;
}

/** Scouting counts as much as the two outside numbers together. */
export const DEFAULT_WEIGHTS: Weights = { scouting: 50, epa: 25, opr: 25 };

export interface Overall {
  /** 0–100, or null with no measure at all. */
  score: number | null;
  /** 1 = best, among the teams ranked. */
  rank: number;
  /** Each measure's percentile (0–1), null when the team doesn't have it. */
  parts: { scouting: number | null; epa: number | null; opr: number | null };
}

/** Percentile of each value among all of them: the best is 1, the worst 0, ties share. */
export function percentiles(values: Map<string, number>): Map<string, number> {
  const sorted = [...values.values()].sort((a, b) => a - b);
  const n = sorted.length;
  const out = new Map<string, number>();
  for (const [team, v] of values) {
    if (n === 1) {
      out.set(team, 1);
      continue;
    }
    const below = sorted.findIndex((x) => x >= v);
    const last = sorted.length - 1 - [...sorted].reverse().findIndex((x) => x <= v);
    out.set(team, (below + last) / 2 / (n - 1));
  }
  return out;
}

/**
 * Overall scores and ranks for `teams` (in the order to break ties by).
 * Percentiles for EPA and OPR are taken over every team at the event, not
 * just these, so a team's place is the same whichever list it's in.
 */
export function overallRanks(
  teams: { team: string; scouting: number | null }[],
  epa: Map<string, number> | null,
  opr: Map<string, number> | null,
  weights: Weights = DEFAULT_WEIGHTS,
): Map<string, Overall> {
  const scouted = new Map(teams.filter((t) => t.scouting !== null).map((t) => [t.team, t.scouting!]));
  const p = { scouting: percentiles(scouted), epa: epa ? percentiles(epa) : new Map(), opr: opr ? percentiles(opr) : new Map() };
  const scored = teams.map((t, i) => {
    const parts = {
      scouting: p.scouting.get(t.team) ?? null,
      epa: (p.epa.get(t.team) as number | undefined) ?? null,
      opr: (p.opr.get(t.team) as number | undefined) ?? null,
    };
    let sum = 0,
      weight = 0;
    for (const k of ["scouting", "epa", "opr"] as const) {
      if (parts[k] === null || weights[k] <= 0) continue;
      sum += parts[k]! * weights[k];
      weight += weights[k];
    }
    return { team: t.team, order: i, parts, score: weight > 0 ? (sum / weight) * 100 : null };
  });
  const ranked = [...scored].sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.order - b.order);
  return new Map(ranked.map((s, i) => [s.team, { score: s.score, rank: i + 1, parts: s.parts }]));
}

/**
 * The event's EPA totals and OPRs as plain numbers per team, or null when
 * there are none. Season EPA covers every team in FRC, so only `teams` (the
 * ones here) count from it: a percentile is a place among the teams at the event.
 */
export function eventMeasures(
  epa: Map<string, { total: number | null; scope?: "event" | "season" }> | null,
  standings: Map<string, { opr: { opr: number | null } | null }> | null,
  teams: Iterable<string>,
): { epa: Map<string, number> | null; opr: Map<string, number> | null } {
  const pick = <T,>(m: Map<string, T> | null, get: (v: T) => number | null | undefined) => {
    if (!m) return null;
    const out = new Map<string, number>();
    for (const [team, v] of m) {
      const n = get(v);
      if (typeof n === "number" && Number.isFinite(n)) out.set(team, n);
    }
    return out.size ? out : null;
  };
  const here = new Set(teams);
  const local = epa && new Map([...epa].filter(([team, e]) => e.scope !== "season" || here.has(team)));
  return { epa: pick(local, (e) => e.total), opr: pick(standings, (s) => s.opr?.opr) };
}

export const formatOverall = (o: Overall | undefined) => (o?.score == null ? "—" : Math.round(o.score).toString());

/** What a ranking is by: everything together, or your scouting alone (the composite the tablets show). */
export type RankBy = "overall" | "scouting";
const RANK_BY_KEY = "resonance.rankBy";

/** The board's ranking choice, kept in this browser and shared by the pages that rank. */
export function useRankBy(): [RankBy, (r: RankBy) => void] {
  const [rankBy, set] = useState<RankBy>(() => (typeof localStorage !== "undefined" && localStorage.getItem(RANK_BY_KEY) === "scouting" ? "scouting" : "overall"));
  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === RANK_BY_KEY && set(e.newValue === "scouting" ? "scouting" : "overall");
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  return [
    rankBy,
    (r) => {
      set(r);
      try {
        localStorage.setItem(RANK_BY_KEY, r);
      } catch {
        /* private mode: just this page */
      }
    },
  ];
}
