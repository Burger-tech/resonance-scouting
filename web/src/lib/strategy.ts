import { FIELD_2026, poseAt, timeline, type Pt } from "../components/field";
import { CouchError } from "./couch";
import { readPlan, roster, type Plan } from "./events";
import { matchRank, perMatch, isFlagged, processRobotStats } from "./stats";
import { latestPits, matchName, type AiInsights } from "./teamdocs";
import type { AiMatchPaths, PitReport } from "./types";
import type { ReportFeed } from "./useReports";

export function suggestedPicks(data: AiInsights, team: string) {
  return data.picks.filter((p) => p.team !== data.ownTeam && p.team !== team).sort((a, b) => a.rank - b.rank);
}

/** Only replace the order the coordinator saw. Keep unlisted partners in their original order. */
export function aiOrderPatch(plan: Plan, data: AiInsights, team: string) {
  return (current: Record<string, unknown> | null) => {
    const latest = readPlan(current);
    if (!latest || latest.event !== plan.event || latest.event !== data.event || latest.archived ||
        latest.order.length !== plan.order.length || latest.order.some((t, i) => t !== plan.order[i])) {
      throw new CouchError("The event or pick order changed. Review the latest list and try again.", 409);
    }
    const suggested = suggestedPicks(data, team).map((p) => p.team);
    const rest = latest.order.filter((t) => t !== team && t !== data.ownTeam && !suggested.includes(t));
    return { order: [...suggested, ...rest] };
  };
}

export function candidates(feed: ReportFeed, recent = 0, autoWeight = 75, teleWeight = 100) {
  const pits = latestPits(feed.pits);
  const sequence = new Map(feed.plan?.schedule.map((m, i) => [m.match, i]));
  const ordered = (a: string, b: string) => {
    const left = sequence.get(a),
      right = sequence.get(b);
    return left !== undefined && right !== undefined ? left - right : matchRank(a) - matchRank(b) || a.localeCompare(b, undefined, { numeric: true });
  };
  return roster(feed)
    .map((team) => {
      const all = feed.reports.filter((r) => r.robotNumber === team);
      const games = perMatch(all)
        .sort((a, b) => ordered(a.matchNumber, b.matchNumber))
        .slice(-recent);
      const included = all.filter((r) => games.some((g) => g.matchNumber === r.matchNumber));
      const stats = processRobotStats(games)[0];
      const ai = feed.ai.find((a) => a.team === team);
      const tracked =
        ai?.matches
          .filter((m) => m.counted && m.cyclesTeleop != null)
          .sort((a, b) => ordered(a.match, b.match))
          .slice(-recent) ?? [];
      const cycles = recent
        ? tracked.length
          ? Number((tracked.reduce((sum, m) => sum + m.cyclesTeleop!, 0) / tracked.length).toFixed(2))
          : undefined
        : ai?.summary.cyclesTeleop;
      const trackedCount = recent ? tracked.length : (ai?.summary.counted ?? tracked.length);
      const issues = new Set(included.filter(isFlagged).map((r) => r.matchNumber)).size;
      const defended = new Set(included.filter((r) => r.defense || r.special === "Played Heavy Defense").map((r) => r.matchNumber)).size;
      const pick = feed.picks?.find((p) => p.team === team);
      const score =
        stats && autoWeight + teleWeight > 0 ? (stats.avgAuto * autoWeight + stats.avgTeleop * teleWeight) / (autoWeight + teleWeight) : null;
      return {
        team,
        ai,
        pit: pits.get(team),
        pick,
        cycles,
        trackedCount,
        issues,
        /** Matches it played defense in, by its scouts. */
        defended,
        defense: defended > 0,
        stats,
        games,
        score,
        notes: included.sort((a, b) => b.timestamp - a.timestamp).filter((r) => r.text || isFlagged(r)),
      };
    })
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.cycles ?? -1) - (a.cycles ?? -1));
}
export type Candidate = ReturnType<typeof candidates>[number];

export const seenMatches = (c: Candidate) => c.games.length || c.trackedCount;
/** One decimal, or a dash. */
export const one = (n: number | null | undefined) => (n == null ? "—" : n.toFixed(1));

export interface Forecast {
  value: number;
  /** Compare only forecasts in the same unit. */
  unit: "rating" | "cycles";
  /** Matches seen of the least-seen robot. */
  seen: number;
}

/** The alliance's average rating, or its summed teleop cycles when only the AI has seen all three. */
export function forecast(group: Candidate[]): Forecast | null {
  if (group.length !== 3) return null;
  if (group.every((c) => c.score !== null))
    return { value: group.reduce((n, c) => n + c.score!, 0) / 3, unit: "rating", seen: Math.min(...group.map((c) => c.games.length)) };
  if (group.every((c) => c.cycles != null))
    return { value: group.reduce((n, c) => n + c.cycles!, 0), unit: "cycles", seen: Math.min(...group.map((c) => c.trackedCount)) };
  return null;
}

/** What two forecasts say about each other, or null when they can't be compared. */
export function matchup(red: Forecast | null, blue: Forecast | null): string | null {
  if (!red || !blue || red.unit !== blue.unit) return null;
  const gap = red.value - blue.value;
  // About a tenth of a typical alliance: smaller than the numbers can tell apart.
  if (Math.abs(gap) < 0.1 * Math.max(red.value, blue.value)) return "Looks close";
  return `${gap > 0 ? "Red" : "Blue"} looks stronger`;
}

// Normalize red paths to the same wall, then compare simultaneous samples only.
export interface AutoRisk {
  teams: [string, string];
  /** Pairs of tracked autos that came within a metre, of the pairs that could be compared (0: none could). */
  close: number;
  compared: number;
  /** The first close one, e.g. "Q3 / Q7 at 4.2s". */
  example: string;
}

export function autoRisks(teams: string[], paths: AiMatchPaths[]): AutoRisk[] {
  const runs = teams.map((team) =>
    paths.flatMap((m) => {
      const robot = m.robots.find((r) => r.team === team);
      if (!robot?.alliance) return [];
      const [l, w] = m.field ?? FIELD_2026;
      const parts = robot.pieces
        .filter((p) => p.auto && p.points.length > 1)
        .map((p) => ({ ...p, points: p.points.map(([x, y]): Pt => (robot.alliance === "red" ? [l - x, w - y] : [x, y])) }));
      if (!parts.length) return [];
      const path = timeline(parts, m.autoS ?? 20);
      const samples = Array.from({ length: Math.min(151, Math.ceil((m.autoS ?? 20) * 5) + 1) }, (_, i) => {
        const pose = poseAt(path.pieces, i / 5);
        return pose?.seen ? pose.at : null;
      });
      return [{ match: m.match, samples, estimated: path.estimated }];
    }),
  );
  const risks: AutoRisk[] = [];
  runs.forEach((left, i) =>
    runs.forEach((right, j) => {
      if (j <= i) return;
      let close = 0,
        compared = 0,
        example = "";
      for (const a of left)
        for (const b of right) {
          let overlap = false;
          const hit = a.samples.findIndex((p, k) => {
            const q = b.samples[k];
            if (!p || !q) return false;
            overlap = true;
            return Math.hypot(p[0] - q[0], p[1] - q[1]) < 1;
          });
          if (overlap) compared++;
          if (hit >= 0) {
            close++;
            example ||= matchName(a.match) + " / " + matchName(b.match) + " at " + hit / 5 + "s" + (a.estimated || b.estimated ? " (estimated)" : "");
          }
        }
      if (close || !compared) risks.push({ teams: [teams[i]!, teams[j]!], close, compared, example });
    }),
  );
  return risks;
}

// Maximize the number of robots assigned a distinct, pit-confirmed start.
export function starts(pits: (PitReport | undefined)[]) {
  let best: string[] = [];
  function search(chosen: string[]) {
    if (chosen.length === pits.length) {
      if (!best.length || chosen.filter(Boolean).length > best.filter(Boolean).length) best = chosen;
      return;
    }
    for (const pos of [...(pits[chosen.length]?.autoStarts ?? []), ""]) {
      if (!pos || !chosen.includes(pos)) search([...chosen, pos]);
    }
  }
  search([]);
  return best;
}

export function reviewIndex(feed: ReportFeed) {
  const values = feed.ai
    .flatMap((a) => a.matches.filter((m) => m.counted && m.cyclesTeleop != null).map((m) => m.cyclesTeleop!))
    .sort((a, b) => a - b);
  const humans = new Map(perMatch(feed.reports).map((r) => [r.matchNumber + "/" + r.robotNumber, r]));
  const rows = new Map(feed.ai.flatMap((a) => a.matches.map((m) => [m.match + "/" + a.team, m] as const)));
  return (match: string, team: string) => {
    const key = match + "/" + team;
    const human = humans.get(key);
    const row = rows.get(key);
    const result = (review: string) => ({ team, done: feed.settings?.matchScouting === "ai" ? !!row?.counted : !!human, review });
    if (
      feed.gpus.some((g) =>
        g.parallax?.recent.some((j) => j.match?.split("_").pop()?.replace(/^qm/, "") === match && ["error", "failed"].includes(j.status ?? "")),
      )
    )
      return result("AI failed");

    if (row && !row.counted) return result("Low tracking");
    if (!row && feed.settings?.matchScouting !== "people" && (feed.ai.length || feed.settings?.matchScouting === "ai"))
      return result("Awaiting AI");
    if (!row || !human || row.cyclesTeleop == null) return result("");
    // Compare relative performance within this event. Never equate cycles with points.
    if (values.length < 6) return result("");
    if (
      (+human.pointScoring >= 4 && row.cyclesTeleop < values[Math.floor(values.length * 0.25)]!) ||
      (+human.pointScoring <= 2 && row.cyclesTeleop > values[Math.floor(values.length * 0.75)]!)
    )
      return result("Ratings differ");
    return result("");
  };
}
