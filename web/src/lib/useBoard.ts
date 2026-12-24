/**
 * The event as Overview and a match's page show it: its matches with results,
 * the team board in the order the Teams page opens on, and what's known about
 * each robot. One place, so the pages can't disagree.
 */
import { useMemo } from "react";
import type { Duel, RobotLine } from "../components/event";
import { roster } from "./events";
import { eventGames, type Game } from "./games";
import { eventMeasures, useRankBy } from "./overall";
import { nth } from "./overview";
import { formatEpa } from "./statbotics";
import { formatAverage, type TeamRow } from "./stats";
import { candidates, forecast, matchup, one } from "./strategy";
import { currentAi, latestPits } from "./teamdocs";
import type { AiStats, MatchScoutingMode } from "./types";
import { teamName, useOutsideNumbers, useTbaResults } from "./useOfficial";
import { useAiOverall, useOverall } from "./useOverall";
import type { ReportFeed } from "./useReports";

export interface BoardRow {
  team: string;
  place: number;
  people?: TeamRow;
  ai?: AiStats;
}

/** Your team's number, or the demo's own team for people looking around without one. */
export const ownTeam = (feed: Pick<ReportFeed, "status">, team = "") => team || (feed.status === "demo" ? "9068" : "");

const total = (values: (number | null | undefined)[]) => (values.length && values.every((v) => v != null) ? values.reduce<number>((a, b) => a + b!, 0) : null);
const sides = (game: Game) => [game.teams.slice(0, 3), game.teams.slice(3)] as const;

export function useBoard(feed: ReportFeed, teams: TeamRow[], mode: MatchScoutingMode) {
  const outside = useOutsideNumbers(feed);
  const results = useTbaResults(outside.access, outside.event);
  const official = results.status === "ok" ? results.data : null;
  const games = useMemo(() => eventGames(feed, official), [feed, official]);
  const here = useMemo(() => new Set(roster(feed)), [feed]);

  const ai = useMemo(() => [...currentAi(feed.ai).byTeam.values()], [feed.ai]);
  const byAi = mode === "ai" || (!teams.length && ai.length > 0);
  const [rankBy] = useRankBy();
  const peopleScores = useOverall(feed, teams, outside);
  const aiScores = useAiOverall(feed, ai, outside);
  /** Ranked by the scouts' composite alone, as chosen on the Teams page. */
  const byScouting = !byAi && rankBy === "scouting";
  const board = useMemo((): BoardRow[] => {
    const place = (t: TeamRow) => (rankBy === "overall" ? (peopleScores.get(t.robotNumber)?.rank ?? t.rank) : t.rank);
    const rows: Omit<BoardRow, "place">[] = byAi
      ? [...ai].sort((a, b) => (aiScores.get(b.team)?.score ?? -1) - (aiScores.get(a.team)?.score ?? -1) || Number(a.team) - Number(b.team)).map((a) => ({ team: a.team, ai: a }))
      : [...teams].sort((a, b) => place(a) - place(b)).map((t) => ({ team: t.robotNumber, people: t, ai: ai.find((a) => a.team === t.robotNumber) }));
    return rows.map((r, i) => ({ ...r, place: i + 1 }));
  }, [byAi, ai, teams, aiScores, peopleScores, rankBy]);

  const epa = outside.epa.status === "ok" ? outside.epa.data : null;
  const standings = outside.standings.status === "ok" ? outside.standings.data : null;
  const measures = useMemo(() => eventMeasures(epa, standings, here), [epa, standings, here]);
  const pits = useMemo(() => latestPits(feed.pits), [feed.pits]);
  const all = useMemo(() => candidates(feed), [feed]);

  /** What scouts, Parallax and the pits have on a team. */
  const candidate = (team: string) => all.find((c) => c.team === team);
  const rowOf = (team: string) => board.find((r) => r.team === team);

  const robot = (team: string): RobotLine => {
    const r = rowOf(team);
    const c = candidate(team);
    const points = measures.epa?.get(team);
    return {
      name: teamName(outside, team),
      place: r && `${nth(r.place)}\u00a0${byScouting ? "by\u00a0scouting" : "overall"}`,
      numbers: [
        ...(!byAi && r?.people ? [`${formatAverage(r.people.avgAuto)}\u00a0auto`, `${formatAverage(r.people.avgTeleop)}\u00a0teleop`] : c?.cycles != null ? [`${one(c.cycles)}\u00a0cycles`] : []),
        ...(points !== undefined ? [`${formatEpa(points)}\u00a0EPA`] : []),
      ],
      // Before anyone's been to the pits it would be on every robot.
      noPit: pits.size > 0 && !pits.has(team),
    };
  };

  /** How a match's two alliances compare, going by everything seen so far. */
  const compare = (game: Game): { duels: Duel[]; verdict: string | null } => {
    const [red, blue] = sides(game).map((side) => forecast(side.flatMap((t) => candidate(t) ?? [])));
    const duels: Duel[] = [];
    if (red && blue && red.unit === blue.unit)
      duels.push({ label: red.unit === "rating" ? "Average scout rating" : "Teleop cycles together", red: red.value, blue: blue.value, format: (v) => v.toFixed(1) });
    const [redEpa, blueEpa] = sides(game).map((side) => total(side.map((t) => measures.epa?.get(t))));
    if (redEpa && blueEpa) duels.push({ label: "EPA together", red: redEpa, blue: blueEpa, format: formatEpa });
    return { duels, verdict: matchup(red ?? null, blue ?? null) };
  };

  return { outside, games, here, ai, byAi, byScouting, scores: byAi ? aiScores : peopleScores, board, epa, standings, measures, rowOf, candidate, robot, compare };
}
