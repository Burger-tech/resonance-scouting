import { useMemo } from "react";
import { roster } from "./events";
import { eventMeasures, overallRanks, type Overall } from "./overall";
import type { TeamRow } from "./stats";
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
