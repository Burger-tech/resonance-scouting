import { Fragment, useMemo, useState } from "react";
import { Icon } from "../components/icons";
import { ReportsTable, SeriesKey } from "../components/tables";
import { Card, Chip, EmptyStateCard, Filter, PageHeading, PrimaryButton, Skeleton, TextAction, Tiles } from "../components/ui";
import { href } from "../lib/router";
import { formatAverage, formatReportTime, pluralize, summarizeMatches } from "../lib/stats";
import type { MatchSummary } from "../lib/types";
import type { ReportFeed } from "../lib/useReports";

const avg = (values: string[]) => {
  const nums = values.map(Number.parseFloat).filter((n) => !Number.isNaN(n));
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
};

export function Matches({ feed, match, fresh, now }: { feed: ReportFeed; match?: string; fresh: Set<string>; now: number }) {
  const summaries = useMemo(() => summarizeMatches(feed.reports), [feed.reports]);
  if (match !== undefined) {
    return <MatchDetail match={match} summary={summaries.find((s) => s.matchNumber === match)} loaded={feed.loaded} fresh={fresh} now={now} />;
  }
  return <MatchList feed={feed} summaries={summaries} fresh={fresh} now={now} />;
}

function MatchList({ feed, summaries, fresh, now }: { feed: ReportFeed; summaries: MatchSummary[]; fresh: Set<string>; now: number }) {
  const [query, setQuery] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^m/, "");
    return summaries.filter(
      (s) => (!q || s.matchNumber.startsWith(q) || s.robots.some((r) => r.includes(q))) && (!flaggedOnly || s.flagged > 0),
    );
  }, [summaries, query, flaggedOnly]);

  const toggle = (m: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(m)) next.delete(m);
      else next.add(m);
      return next;
    });

  return (
    <div className="page">
      <PageHeading
        title="Matches"
        subtitle={feed.loaded ? `${pluralize(summaries.length, "match", "matches")} scouted, newest first. Click a row to see its reports.` : "Loading reports…"}
      />
      <div className="toolbar">
        <Filter value={query} onChange={setQuery} placeholder="Filter by match or team number" />
        <Chip pressed={flaggedOnly} onClick={() => setFlaggedOnly((v) => !v)}>
          <Icon name="flag" size={14} /> Has issues
        </Chip>
        <span className="toolbar-spacer" />
        {open.size > 0 && <TextAction onClick={() => setOpen(new Set())}>Collapse all</TextAction>}
      </div>

      {!feed.loaded ? (
        <Skeleton height={360} />
      ) : summaries.length === 0 ? (
        <EmptyStateCard title="No match reports yet" body="Matches appear here as tablets sync their reports." />
      ) : rows.length === 0 ? (
        <EmptyStateCard title="No matches match" body="Clear the filters to see every match." />
      ) : (
        <Card flush>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th style={{ width: 36 }} aria-label="Expand" />
                  <th>Match</th>
                  <th>Teams scouted</th>
                  <th className="num hide-sm">
                    <SeriesKey series="auto" />
                    Avg auto
                  </th>
                  <th className="num hide-sm">
                    <SeriesKey series="teleop" />
                    Avg teleop
                  </th>
                  <th className="num hide-sm">Flags</th>
                  <th className="num hide-sm">Updated</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => {
                  const isOpen = open.has(s.matchNumber);
                  const hasFresh = s.reports.some((r) => fresh.has(r.id));
                  return (
                    <Fragment key={s.matchNumber}>
                      <tr className={`clickable ${hasFresh ? "fresh" : ""}`} onClick={() => toggle(s.matchNumber)}>
                        <td>
                          <button
                            type="button"
                            className="sort-btn"
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? "Hide" : "Show"} reports for match ${s.matchNumber}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggle(s.matchNumber);
                            }}
                            style={{ transform: isOpen ? "rotate(0deg)" : "rotate(-90deg)", transition: "transform 0.15s" }}
                          >
                            <Icon name="expand" />
                          </button>
                        </td>
                        <td>
                          <a className="team-num" href={href({ name: "matches", match: s.matchNumber })} onClick={(e) => e.stopPropagation()}>
                            M{s.matchNumber}
                          </a>
                        </td>
                        <td>
                          <span className="c-silver">{s.robots.join(" · ")}</span>
                          <span className="t-body-sm c-muted"> · {pluralize(s.reports.length, "report")}</span>
                        </td>
                        <td className="num hide-sm">{formatAverage(avg(s.reports.map((r) => r.autoPerformance)))}</td>
                        <td className="num hide-sm">{formatAverage(avg(s.reports.map((r) => r.pointScoring)))}</td>
                        <td className="num hide-sm">{s.flagged ? <span className="c-warning">{s.flagged}</span> : <span className="c-muted">0</span>}</td>
                        <td className="num hide-sm c-muted">{formatReportTime(s.latest, now)}</td>
                      </tr>
                      {isOpen && (
                        <tr className="expand-row">
                          <td colSpan={7}>
                            <ReportsTable reports={s.reports} lead="team" fresh={fresh} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

function MatchDetail({
  match,
  summary,
  loaded,
  fresh,
  now,
}: {
  match: string;
  summary?: MatchSummary;
  loaded: boolean;
  fresh: Set<string>;
  now: number;
}) {
  const crumbs = (
    <>
      <a href={href({ name: "matches" })}>Matches</a>
      <Icon name="chevronRight" size={14} />
      <span>M{match}</span>
    </>
  );
  const scoutButton = (
    <PrimaryButton href={href({ name: "scout", match })}>
      <Icon name="scout" size={16} /> Scout this match
    </PrimaryButton>
  );
  if (!summary) {
    return (
      <div className="page">
        <PageHeading title={`Match ${match}`} crumbs={crumbs} trailing={scoutButton} />
        {loaded ? (
          <EmptyStateCard title="No reports for this match" body="No tablet has synced a report for this match yet." />
        ) : (
          <Skeleton height={240} />
        )}
      </div>
    );
  }
  return (
    <div className="page">
      <PageHeading
        title={`Match ${match}`}
        crumbs={crumbs}
        subtitle={`${pluralize(summary.reports.length, "report")} from ${summary.scouts.join(", ")} · updated ${formatReportTime(summary.latest, now)}`}
        trailing={scoutButton}
      />
      <Tiles
        items={[
          { label: "Teams scouted", value: String(summary.robots.length), accent: true },
          { label: "Avg auto", value: formatAverage(avg(summary.reports.map((r) => r.autoPerformance))) },
          { label: "Avg teleop", value: formatAverage(avg(summary.reports.map((r) => r.pointScoring))) },
          { label: "Issues", value: String(summary.flagged) },
        ]}
      />
      <Card title="Reports" subtitle="Click a team to open its page">
        <ReportsTable reports={summary.reports} lead="team" fresh={fresh} now={now} />
      </Card>
    </div>
  );
}
