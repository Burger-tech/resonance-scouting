import { useMemo } from "react";
import { roster } from "./events";
import { eventMeasures, overallRanks, type Overall } from "./overall";
import type { TeamRow } from "./stats";
import type { AiStats } from "./types";
import type { OutsideNumbers } from "./useOfficial";
import type { ReportFeed } from "./useReports";

/** Overall scores for the scouted teams, from the event's EPA and OPR. */
export function useOverall(feed: ReportFeed, teams: TeamRow[], outside: OutsideNumbers): Map<string, Overall> {
  const epa = outside.epa.status === "ok" ? outside.epa.data : null;
  const standings = outside.standings.status === "ok" ? outside.standings.data : null;
  return useMemo(() => {
    const { epa: epaTotals, opr } = eventMeasures(epa, standings, roster(feed));
    return overallRanks(teams.map((t) => ({ team: t.robotNumber, scouting: t.games > 0 ? t.totalPerformance : null })), epaTotals, opr);
  }, [feed, teams, epa, standings]);
}

/** The same for the AI board: Parallax's teleop cycles stand in for people's ratings. */
export function useAiOverall(feed: ReportFeed, ai: AiStats[], outside: OutsideNumbers): Map<string, Overall> {
  const epa = outside.epa.status === "ok" ? outside.epa.data : null;
  const standings = outside.standings.status === "ok" ? outside.standings.data : null;
  return useMemo(() => {
    const m = eventMeasures(epa, standings, roster(feed));
    return overallRanks(ai.map((a) => ({ team: a.team, scouting: a.summary.cyclesTeleop ?? null })), m.epa, m.opr);
  }, [feed, ai, epa, standings]);
}
