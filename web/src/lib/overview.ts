/** What the Overview works out from the event's data: who's best at what, and what needs doing. */
import { analysedMatches, nextGame, sideOf, type Game } from "./games";
import { groupOf } from "./picks";
import { href } from "./router";
import type { Epa } from "./statbotics";
import { pluralize, type TeamRow } from "./stats";
import { gpuGone, gpuOnline, latestPits, matchName, pitChecklist } from "./teamdocs";
import type { AiStats, MatchScoutingMode } from "./types";
import type { OutsideNumbers } from "./useOfficial";
import type { ReportFeed } from "./useReports";

/** "1st", "2nd", "11th". */
export function nth(n: number): string {
  const tens = n % 100;
  return `${n}${tens > 10 && tens < 14 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
}

/** "118, 159 and 662". */
export const listOf = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** Where a team's value places it, and among how many. */
export function placeIn(values: Map<string, number> | null, team: string): { place: number; of: number } | null {
  const mine = values?.get(team);
  if (!values || mine === undefined) return null;
  return { place: [...values.values()].filter((v) => v > mine).length + 1, of: values.size };
}

// Leaders ------------------------------------------------------------------------

export interface Leaders {
  label: string;
  top: { team: string; text: string }[];
}

/** The top three teams for each thing worth picking a team for. */
export function leaders(teams: TeamRow[], ai: AiStats[], epa: Map<string, Epa> | null, here: Set<string>): Leaders[] {
  const rank = <T,>(label: string, rows: T[], team: (r: T) => string, value: (r: T) => number | null | undefined, text: (v: number, r: T) => string, low = false): Leaders => ({
    label,
    top: rows
      .flatMap((r) => {
        const v = value(r);
        return v == null || (!low && v <= 0) ? [] : [{ r, v }];
      })
      .sort((a, b) => (low ? a.v - b.v : b.v - a.v) || Number(team(a.r)) - Number(team(b.r)))
      .slice(0, 3)
      .map(({ r, v }) => ({ team: team(r), text: text(v, r) })),
  });
  // One great match isn't a pattern: ask for three, or as many as anyone has.
  const enough = Math.min(3, Math.max(0, ...teams.map((t) => t.games)));
  const people = teams.filter((t) => t.games >= enough);
  const tracked = ai.some((a) => !a.summary.lowData) ? ai.filter((a) => !a.summary.lowData) : ai;
  const of5 = (v: number) => `${v.toFixed(1)} / 5`;
  const byTeam = (t: TeamRow) => t.robotNumber;
  const byAi = (a: AiStats) => a.team;
  return [
    rank("Auto rating", people, byTeam, (t) => t.avgAuto, of5),
    rank("Teleop rating", people, byTeam, (t) => t.avgTeleop, of5),
    rank("Teleop cycles", tracked, byAi, (a) => a.summary.cyclesTeleop, (v) => v.toFixed(1)),
    rank("Quickest cycle", tracked, byAi, (a) => a.summary.cycleS, (v) => `${v.toFixed(1)} s`, true),
    rank("Auto cycles", people.length ? [] : tracked, byAi, (a) => a.summary.cyclesAuto, (v) => v.toFixed(1)),
    rank("Endgame EPA", epa ? [...epa.values()].filter((e) => here.has(e.team)) : [], (e) => e.team, (e) => e.endgame, (v) => v.toFixed(1)),
    rank("Time on the far side", tracked, byAi, (a) => a.summary.oppSideS, (v) => `${Math.round(v)} s`),
  ].filter((l) => l.top.length > 0);
}

// The trend line -----------------------------------------------------------------

export interface TeamPoint {
  team: string;
  name?: string;
  x: number;
  y: number;
}

/** Least-squares line through the teams, or null when there are too few or no upward trend to compare against. */
export function trend(points: TeamPoint[]): ((x: number) => number) | null {
  if (points.length < 8) return null;
  const mean = (get: (p: TeamPoint) => number) => points.reduce((s, p) => s + get(p), 0) / points.length;
  const mx = mean((p) => p.x);
  const my = mean((p) => p.y);
  const sxx = points.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  const slope = sxx > 0 ? points.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / sxx : 0;
  return slope > 0 ? (x) => my + slope * (x - mx) : null;
}

/** The teams furthest above the line: better at the event than their number says. */
export const aboveLine = (points: TeamPoint[], line: (x: number) => number, count = 3) =>
  points
    .map((p) => ({ ...p, gap: p.y - line(p.x) }))
    .filter((p) => p.gap > 0)
    .sort((a, b) => b.gap - a.gap)
    .slice(0, count);

// To do --------------------------------------------------------------------------

export interface Todo {
  key: string;
  text: string;
  detail: string;
  href: string;
}

/** What someone on the team could go and do now, most pressing first. */
export function todos({
  feed,
  games,
  team,
  mode,
  outside,
  now,
}: {
  feed: ReportFeed;
  games: Game[];
  team: string;
  mode: MatchScoutingMode;
  outside: Pick<OutsideNumbers, "access" | "standings">;
  now: number;
}): Todo[] {
  const out: Todo[] = [];
  const live = feed.status === "live" || feed.status === "reconnecting";
  const next = nextGame(games, team);
  const over = games.length > 0 && !next;
  const pits = latestPits(feed.pits);
  const unvisited = pitChecklist(feed).teams.filter((t) => !pits.has(t) && t !== team);

  if (live && !feed.event) {
    out.push({ key: "event", text: "Choose your active event", detail: "Adds its teams, match schedule and official numbers.", href: href({ name: "events" }) });
  } else if (live && !games.length) {
    out.push({ key: "schedule", text: "Import the match schedule", detail: "Shows your next match here, and who you're with.", href: href({ name: "events" }) });
  }

  // Your partners first: you can plan with them.
  const side = next && sideOf(next, team);
  const nearby = side ? (side === "red" ? next.teams : [...next.teams.slice(3), ...next.teams.slice(0, 3)]).filter((t) => unvisited.includes(t)) : [];
  if (next && nearby.length) {
    out.push({
      key: "next-pits",
      text: `Visit ${listOf(nearby)} in the pits`,
      detail: `In your next match, ${matchName(next.match)}, with no pit report yet.`,
      href: href({ name: "pit", team: nearby[0] }),
    });
  }

  if (mode !== "people") {
    const analysed = analysedMatches(feed);
    const waiting = games.filter((g) => g.played && !analysed.has(g.match)).length;
    const machines = feed.gpus.filter((g) => g.role !== "insights" && !gpuGone(g, now));
    const online = machines.filter((g) => gpuOnline(g, now));
    const failed = Math.max(0, ...machines.map((g) => g.parallax?.failed ?? 0));
    const behind = waiting ? `${pluralize(waiting, "played match", "played matches")} still to analyse.` : "";
    if (!over || waiting) {
      if (machines.length && !online.length) out.push({ key: "gpu", text: "Get Parallax back online", detail: behind || "No GPU machine is reporting.", href: href({ name: "ai" }) });
      else if (online.length && online.every((g) => g.parallax?.reachable === false))
        out.push({ key: "gpu", text: "Restart Parallax", detail: `The GPU machine is on but can't reach it. ${behind}`.trim(), href: href({ name: "ai" }) });
      else if (waiting >= 3 && online.some((g) => g.parallax) && !online.some((g) => g.parallax?.job))
        out.push({ key: "gpu", text: `Analyse ${pluralize(waiting, "more match", "more matches")}`, detail: "They've been played, and Parallax has nothing to do.", href: href({ name: "ai" }) });
      else if (!machines.length && mode === "ai") out.push({ key: "gpu", text: "Connect a GPU for Parallax", detail: behind || "Match scouting is set to AI, but nothing is running it.", href: href({ name: "ai" }) });
    }
    if (failed) out.push({ key: "failed", text: `Check ${pluralize(failed, "failed match", "failed matches")}`, detail: "Parallax couldn't finish analysing them.", href: href({ name: "ai" }) });
  }

  if (mode !== "ai" && feed.reports.length) {
    const scouted = new Set(feed.reports.map((r) => `${r.matchNumber}:${r.robotNumber}`));
    const recent = games.filter((g) => g.played).slice(-3);
    const missed = recent.flatMap((g) => g.teams.filter((t) => !scouted.has(`${g.match}:${t}`)));
    if (missed.length)
      out.push({
        key: "missed",
        text: `Fill in ${pluralize(missed.length, "missed robot")}`,
        detail: `Not scouted in the last ${recent.length === 1 ? "match" : `${recent.length} matches`}.`,
        href: href({ name: "matches" }),
      });
  }

  const { access, standings } = outside;
  if ((access?.kind === "none" && access.reason === "no-key") || (standings.status === "error" && standings.code === "tba_key_missing"))
    out.push({ key: "tba", text: "Add a Blue Alliance key", detail: "For event ranks, OPR and match scores.", href: href({ name: "settings", page: "blue-alliance" }) });

  // Alliance selection comes right after the qualifications: half way through is time to start.
  const quals = games.filter((g) => /^\d+$/.test(g.match));
  const played = quals.filter((g) => g.played).length;
  if (live && played < quals.length && played >= quals.length / 2 && !feed.picks?.some((p) => ["first", "second"].includes(groupOf(p))))
    out.push({ key: "picks", text: "Start your pick list", detail: `${pluralize(quals.length - played, "qualification match", "qualification matches")} left before alliance selection.`, href: href({ name: "strategy" }) });

  const rest = unvisited.filter((t) => !nearby.includes(t));
  if (!over && rest.length)
    out.push({
      key: "pits",
      text: `Visit ${nearby.length ? `${rest.length} more` : rest.length} ${rest.length === 1 ? "team" : "teams"} in the pits`,
      detail: `Next on the list: ${listOf(rest.slice(0, 4))}.`,
      href: href({ name: "pit" }),
    });
  return out;
}
