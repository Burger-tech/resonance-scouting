import { useMemo, useState } from "react";
import { ReportTable } from "../components/reports";
import { Card, EmptyStateCard, PageHeading, SearchField, StatStrip, StatusPill, TextAction } from "../components/ui";
import { href } from "../lib/router";
import { filterReports, formatAverage, formatReportTime, pluralize, summarizeMatches } from "../lib/stats";
import type { MatchSummary } from "../lib/types";
import type { ReportFeed } from "../lib/useReports";
import { useNow } from "../lib/useNow";

const avg = (values: string[]) => {
  const nums = values.map(Number.parseFloat).filter((n) => !Number.isNaN(n));
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
};

export function Matches({ feed, match }: { feed: ReportFeed; match?: string }) {
  const [query, setQuery] = useState("");
  const now = useNow();
  const filtered = useMemo(() => filterReports(feed.reports, query), [feed.reports, query]);
  const summaries = useMemo(() => summarizeMatches(filtered), [filtered]);

  if (match !== undefined) {
    const summary = summarizeMatches(feed.reports).find((s) => s.matchNumber === match);
    return <MatchDetail match={match} summary={summary} loaded={feed.loaded} now={now} />;
  }

  return (
    <div className="page">
      <SearchField
        value={query}
        onChange={setQuery}
        trailing={query.trim() ? pluralize(filtered.length, "matching report") : pluralize(feed.reports.length, "synced report")}
      />
      <PageHeading
        title="Matches"
        subtitle={
          !feed.loaded
            ? "Reading reports."
            : feed.reports.length === 0
              ? "Reports grouped by match number, newest first."
              : `${pluralize(summaries.length, "match", "matches")} scouted · newest first.`
        }
        trailing={
          <StatusPill
            text={feed.loaded ? pluralize(summaries.length, "match", "matches") : "Reading"}
            color={feed.loaded ? "var(--accent)" : "var(--warning)"}
          />
        }
      />
      {summaries.length === 0 ? (
        <EmptyStateCard
          title={!feed.loaded ? "Loading reports" : feed.reports.length ? "No matching matches" : "No match reports yet"}
          body={
            !feed.loaded
              ? "Reading reports from the stands database."
              : feed.reports.length
                ? "Clear the search to see every match."
                : "Matches appear here as tablets sync their reports."
          }
        />
      ) : (
        <Card flush>
          <div className="table-head cols-matches">
            <span>Match</span>
            <span>Robots scouted</span>
            <span>Avg auto</span>
            <span>Avg teleop</span>
            <span>Updated</span>
            <span />
          </div>
          {summaries.map((s) => (
            <MatchRow key={s.matchNumber} summary={s} now={now} />
          ))}
        </Card>
      )}
    </div>
  );
}

function MatchRow({ summary: s, now }: { summary: MatchSummary; now: number }) {
  return (
    <a className="table-row cols-matches" href={href({ name: "matches", match: s.matchNumber })}>
      <span className="t-title-lg bold c-silver">M{s.matchNumber}</span>
      <span style={{ minWidth: 0 }}>
        <span className="ellipsis" style={{ display: "block" }}>
          {s.robots.join(" · ")}
        </span>
        <span className="t-body-sm c-muted">
          {pluralize(s.reports.length, "report")} · {pluralize(s.scouts.length, "scout")}
          {s.flagged > 0 && <span className="c-warning"> · {s.flagged} flagged</span>}
        </span>
      </span>
      <span className="hide-compact c-accent tabular">{formatAverage(avg(s.reports.map((r) => r.autoPerformance)))}</span>
      <span className="hide-compact c-silver tabular">{formatAverage(avg(s.reports.map((r) => r.pointScoring)))}</span>
      <span className="hide-compact t-body-sm c-muted">{formatReportTime(s.latest, now)}</span>
      <span className="chev">›</span>
    </a>
  );
}

function MatchDetail({
  match,
  summary,
  loaded,
  now,
}: {
  match: string;
  summary?: MatchSummary;
  loaded: boolean;
  now: number;
}) {
  const back = <TextAction href={href({ name: "matches" })}>← Matches</TextAction>;
  if (!summary) {
    return (
      <div className="page">
        <PageHeading title={`Match ${match}`} trailing={back} />
        <EmptyStateCard
          title={loaded ? "No reports for this match" : "Loading reports"}
          body={loaded ? "No tablet has synced a report for this match yet." : "Reading reports from the stands database."}
        />
      </div>
    );
  }
  return (
    <div className="page">
      <PageHeading
        title={`Match ${match}`}
        subtitle={`${pluralize(summary.reports.length, "report")} from ${summary.scouts.join(", ")} · updated ${formatReportTime(summary.latest, now)}`}
        trailing={back}
      />
      <Card flush>
        <StatStrip
          items={[
            { label: "Robots", value: String(summary.robots.length), accent: "var(--accent)" },
            { label: "Avg auto", value: formatAverage(avg(summary.reports.map((r) => r.autoPerformance))) },
            { label: "Avg teleop", value: formatAverage(avg(summary.reports.map((r) => r.pointScoring))) },
            {
              label: "Flagged",
              value: String(summary.flagged),
              accent: summary.flagged ? "var(--warning)" : undefined,
            },
          ]}
        />
      </Card>
      <ReportTable reports={summary.reports} by="robot" />
    </div>
  );
}
