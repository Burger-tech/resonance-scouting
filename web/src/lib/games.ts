/**
 * The event's matches as one list: the imported schedule joined with The Blue
 * Alliance's results, so every page agrees on what's been played and what's next.
 */
import { EARLY_MS, showsPlayed, type Plan } from "./events";
import { matchRank } from "./stats";
import type { TbaMatch } from "./tba";
import { matchName } from "./teamdocs";
import type { ReportFeed } from "./useReports";

export interface Game {
  /** "12", or "sf2m1" in the playoffs. */
  match: string;
  /** Red 1 to 3, then blue 1 to 3. */
  teams: string[];
  /** When it starts (or started), epoch ms: TBA's prediction, or else the schedule. */
  time?: number;
  /** Official scores, null until TBA has them. */
  red: number | null;
  blue: number | null;
  played: boolean;
}

type Seen = Pick<ReportFeed, "plan" | "reports" | "ai" | "aiMatches">;

/** Every match Parallax has results or paths for. */
export const analysedMatches = (feed: Pick<ReportFeed, "ai" | "aiMatches">) =>
  new Set([...feed.aiMatches.map((m) => m.match), ...feed.ai.flatMap((a) => a.matches.map((m) => m.match))]);

/** The schedule in order. Playoffs TBA lists that nobody has imported yet are added to it. */
export function eventGames(feed: Seen, official: TbaMatch[] | null): Game[] {
  const analysed = analysedMatches(feed);
  const reported = (m: { match: string; teams: string[] }, time?: number) => feed.reports.some((r) => r.matchNumber === m.match && showsPlayed(r, { teams: m.teams, time }));
  const results = new Map(official?.map((m) => [m.label, m]));
  const planned = feed.plan?.schedule ?? [];
  const listed = new Set(planned.map((m) => m.match));
  const added = (official ?? []).filter((m) => !listed.has(m.label) && m.red.teams.length === 3 && m.blue.teams.length === 3);
  const games = [
    ...planned.map((m) => ({ match: m.match, teams: m.teams, time: m.time })),
    ...added.map((m) => ({ match: m.label, teams: [...m.red.teams, ...m.blue.teams], time: undefined })),
  ].map((m): Game => {
    const r = results.get(m.match);
    const start = r?.time ?? m.time;
    const scored = !!r && r.red.score !== null && r.blue.score !== null;
    return {
      match: m.match,
      teams: m.teams,
      time: start ? start * 1000 : undefined,
      red: scored ? r.red.score : null,
      blue: scored ? r.blue.score : null,
      played: scored || analysed.has(m.match) || reported(m, start),
    };
  });
  if (added.length) games.sort((a, b) => matchRank(a.match) - matchRank(b.match));
  // Nobody may have scouted a match, but once a later one is done, so is it.
  const last = games.map((g) => g.played).lastIndexOf(true);
  return games.map((g, i) => (i <= last ? { ...g, played: true } : g));
}

/** The team's next match, or the event's when the team has none left. */
export function nextGame(games: Game[], team: string): Game | undefined {
  const pending = games.filter((g) => !g.played);
  return pending.find((g) => g.teams.includes(team)) ?? pending[0];
}

export type Side = "red" | "blue";
export const sideOf = (g: Game, team: string): Side | null => {
  const seat = g.teams.indexOf(team);
  return seat < 0 ? null : seat < 3 ? "red" : "blue";
};

/** How a scored match went for a team in it. */
export function resultFor(g: Game, team: string): "Won" | "Lost" | "Tied" | null {
  const side = sideOf(g, team);
  if (!side || g.red === null || g.blue === null) return null;
  if (g.red === g.blue) return "Tied";
  return (g.red > g.blue) === (side === "red") ? "Won" : "Lost";
}

/** "2:14 PM", with the weekday when it isn't today. */
export function formatStart(time: number, now: number): string {
  const at = new Date(time);
  const clock = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return at.toDateString() === new Date(now).toDateString() ? clock : `${at.toLocaleDateString([], { weekday: "short" })} ${clock}`;
}

/** "in 12 min" while it's close enough to matter, or nothing. */
export function formatUntil(time: number, now: number): string {
  const min = Math.round((time - now) / 60_000);
  if (min > 12 * 60 || min < -5) return "";
  if (min < 1) return "about now";
  return min < 60 ? `in ${min} min` : `in ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
}

/** Why the match or team on a report looks mistyped, or "". It only warns: substitutes and moved schedules are real. */
export function entryWarning(plan: Plan | undefined, match: string, robot: string, now: number): string {
  if (!plan?.schedule.length || !match) return "";
  const row = plan.schedule.find((m) => m.match === match);
  // Playoffs come later than the import, and are typed by hand until then.
  if (!row) return /^\d+$/.test(match) ? `${matchName(match)} isn't on the schedule. Check the match number.` : "";
  const start = row.time && row.time * 1000;
  if (start && now < start - EARLY_MS) return `${matchName(match)} isn't due until ${formatStart(start, now)}. Check the match number.`;
  if (robot && !row.teams.includes(robot)) return `Team ${robot} isn't in ${matchName(match)}. Check both numbers, unless it's a late substitute.`;
  return "";
}
