import { useMemo, useState } from "react";
import { PerformanceChart, ReportTable, TeamBoardTable } from "../components/reports";
import { Card, EmptyStateCard, PageHeading, SearchField, SectionHeading, StatStrip, StatusPill, TextAction } from "../components/ui";
import { href } from "../lib/router";
import { filterReports, formatAverage, formatScore, isFlagged, pluralize, processRobotStats } from "../lib/stats";
import type { RobotStats } from "../lib/types";
import type { ReportFeed } from "../lib/useReports";

export function Teams({ feed, team }: { feed: ReportFeed; team?: string }) {
  const allStats = useMemo(() => processRobotStats(feed.reports), [feed.reports]);
  if (team !== undefined) {
    const rank = allStats.findIndex((s) => s.robotNumber === team);
    const stats = allStats[rank];
    if (!stats) {
      return (
        <div className="page">
          <PageHeading title={`Team ${team}`} trailing={<TextAction href={href({ name: "teams" })}>← Rankings</TextAction>} />
          <EmptyStateCard
            title={feed.loaded ? "No reports for this team" : "Loading reports"}
            body={feed.loaded ? "Nobody has scouted this robot yet." : "Reading reports from the stands database."}
          />
        </div>
      );
    }
    return <TeamDetail stats={stats} rank={rank + 1} of={allStats.length} />;
  }
  return <Leaderboard feed={feed} allStats={allStats} />;
}

function Leaderboard({ feed, allStats }: { feed: ReportFeed; allStats: RobotStats[] }) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => filterReports(feed.reports, query), [feed.reports, query]);
  const stats = useMemo(() => (query.trim() ? processRobotStats(filtered) : allStats), [query, filtered, allStats]);
  const top = stats[0];

  return (
    <div className="page">
      <SearchField
        value={query}
        onChange={setQuery}
        trailing={query.trim() ? pluralize(filtered.length, "matching report") : pluralize(feed.reports.length, "synced report")}
      />
      <PageHeading
        title="Team board"
        subtitle={
          !feed.loaded
            ? "Reading reports."
            : allStats.length === 0
              ? "Match reports synced from every tablet."
              : query.trim()
                ? `${pluralize(filtered.length, "report")} matching this search across ${pluralize(stats.length, "team")}.`
                : `${feed.reports.length} reports · ${allStats.length} teams · leader ${top?.robotNumber ?? "—"} at ${top ? formatScore(top.totalPerformance) : "—"}`
        }
        trailing={
          <StatusPill
            text={feed.loaded ? pluralize(stats.length, "team") : "Reading"}
            color={feed.loaded ? "var(--accent)" : "var(--warning)"}
          />
        }
      />
      {stats.length === 0 ? (
        <EmptyStateCard
          title={!feed.loaded ? "Loading reports" : allStats.length ? "No matching teams" : "No match reports yet"}
          body={
            !feed.loaded
              ? "Reading reports from the stands database."
              : allStats.length
                ? "Clear the search to return to the full team board."
                : "Rankings fill in automatically as tablets sync their match reports."
          }
        />
      ) : (
        <Card flush>
          <TeamBoardTable stats={stats} />
        </Card>
      )}
      <div className="t-body-sm c-muted">
        Composite = (avg auto × 0.75 + avg teleop) ÷ 2 — the same formula the tablets use.
      </div>
    </div>
  );
}

function TeamDetail({ stats, rank, of }: { stats: RobotStats; rank: number; of: number }) {
  const flagged = stats.matches.filter(isFlagged).length;
  const scouts = new Set(stats.matches.map((m) => m.scouterName)).size;
  return (
    <div className="page">
      <PageHeading
        title={`Team ${stats.robotNumber}`}
        subtitle={`${pluralize(stats.matches.length, "report")} from ${pluralize(scouts, "scout")} · composite ${formatScore(stats.totalPerformance)} · rank ${rank} of ${of}`}
        trailing={<TextAction href={href({ name: "teams" })}>← Rankings</TextAction>}
      />
      <Card flush>
        <StatStrip
          items={[
            { label: "Composite", value: formatScore(stats.totalPerformance), accent: "var(--accent)" },
            { label: "Avg auto", value: formatAverage(stats.avgAuto) },
            { label: "Avg teleop", value: formatAverage(stats.avgTeleop) },
            { label: "Reports", value: String(stats.matches.length) },
          ]}
        />
      </Card>
      {flagged > 0 && (
        <div className="t-body-sm c-warning">
          {pluralize(flagged, "report")} flagged an issue (breakdown, disconnect, tip, or defense).
        </div>
      )}
      <SectionHeading title="Performance" subtitle="Auto is blue. Teleop is silver." />
      <PerformanceChart matches={stats.matches} />
      <SectionHeading title="Match history" subtitle="Every synced report for this robot." />
      <ReportTable reports={stats.matches} by="match" />
    </div>
  );
}
