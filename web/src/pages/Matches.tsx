import { Fragment, useMemo, useState } from "react";
import { AutoMap, DriveHeatmap, MatchPaths } from "../components/ai";
import { Icon } from "../components/icons";
import { ReportsTable, SeriesKey } from "../components/tables";
import { Card, Chip, EmptyStateCard, Filter, PageHeading, PrimaryButton, Skeleton, TextAction, Tiles } from "../components/ui";
import { lineupFor } from "../lib/events";
import { href } from "../lib/router";
import { perMatch, averageRating, formatAverage, formatReportTime, matchRank, pluralize, summarizeMatches } from "../lib/stats";
import { currentAi } from "../lib/teamdocs";
import type { AiMatchPaths, AiStats, MatchSummary } from "../lib/types";
import { teamName, useOutsideNumbers } from "../lib/useOfficial";
import type { ReportFeed } from "../lib/useReports";

const rating = (values: string[]) => {
  const mean = averageRating(values);
  return mean === null ? "—" : formatAverage(mean);
};

export function Matches({ feed, match, fresh, now }: { feed: ReportFeed; match?: string; fresh: Set<string>; now: number }) {
  const summaries = useMemo(() => summarizeMatches(feed.reports), [feed.reports]);
  const aiMatches = useMemo(() => {
    const { event } = currentAi(feed.ai);
    return new Map(feed.aiMatches.filter((m) => !event || m.event === event).map((m) => [m.match, m]));
  }, [feed.ai, feed.aiMatches]);
  // Matches only Parallax analysed get a row too, so their paths can be opened.
  const rows = useMemo(() => {
    const have = new Set(summaries.map((s) => s.matchNumber));
    const extra = [...aiMatches.values()]
      .filter((m) => !have.has(m.match))
      .map((m): MatchSummary => ({ matchNumber: m.match, reports: [], robots: m.robots.map((r) => r.team), scouts: [], flagged: 0, latest: m.updatedAt }));
    return [...summaries, ...extra].sort((a, b) => matchRank(b.matchNumber) - matchRank(a.matchNumber));
  }, [summaries, aiMatches]);
  if (match !== undefined) {
    return <MatchDetail match={match} summary={summaries.find((s) => s.matchNumber === match)} feed={feed} fresh={fresh} now={now} />;
  }
  if (feed.settings?.matchScouting === "ai") return <AiMatches loaded={feed.loaded} rows={rows} now={now} />;
  return <MatchList feed={feed} summaries={rows} withPaths={aiMatches} fresh={fresh} now={now} />;
}

function AiMatches({ loaded, rows, now }: { loaded: boolean; rows: MatchSummary[]; now: number }) {
  const [query, setQuery] = useState("");
  const visible = filterMatches(rows, query);
  return (
    <div className="page">
      <PageHeading title="Matches" subtitle={rows.length ? `${pluralize(rows.length, "match", "matches")} from Parallax` : undefined} />
      {rows.length > 0 && <div className="toolbar"><Filter value={query} onChange={setQuery} placeholder="Filter by match or team number" /></div>}
      {!loaded ? (
        <Skeleton height={360} />
      ) : !rows.length ? (
        <EmptyStateCard title="Waiting for Parallax" body="Matches appear when robot paths sync." />
      ) : !visible.length ? (
        <EmptyStateCard title="No matching results" body="Try a different match or team number." />
      ) : (
        <Card flush>
          {visible.map((row) => (
            <a className="ai-match-link" key={row.matchNumber} href={href({ name: "matches", match: row.matchNumber })}>
              <strong className="team-num">M{row.matchNumber}</strong>
              <span className="c-silver">{row.robots.join(" · ")}</span>
              <span className="c-muted hide-sm">{formatReportTime(row.latest, now)}</span>
              <Icon name="chevronRight" size={16} />
            </a>
          ))}
        </Card>
      )}
    </div>
  );
}

function filterMatches(rows: MatchSummary[], query: string, flaggedOnly = false, robots = (s: MatchSummary) => s.robots) {
  const q = query.trim().toLowerCase().replace(/^m/, "");
  return rows.filter((s) =>
    (!q || s.matchNumber.startsWith(q) || robots(s).some((r) => r.includes(q))) && (!flaggedOnly || s.flagged > 0),
  );
}

/** Robots with reports that the lineup doesn't have: a wrong team number, or a late substitute. */
const unexpected = (robots: string[], lineup: string[]) => robots.filter((t) => !lineup.includes(t));

/** All six robots by alliance, with the ones nobody scouted dimmed. */
function LineupLine({ lineup, summary }: { lineup: string[]; summary: MatchSummary }) {
  const scouted = new Set(summary.reports.map((r) => r.robotNumber));
  const extra = unexpected([...scouted], lineup);
  const seen = lineup.filter((t) => scouted.has(t)).length;
  return (
    <>
      {(["red", "blue"] as const).map((side, i) => (
        <span key={side} className={`lineup-side ${side}`}>
          <span className="sr-only">{side === "red" ? "Red: " : "Blue: "}</span>
          {lineup.slice(i * 3, i * 3 + 3).map((t) => (
            <span key={t} className={scouted.has(t) ? "c-silver" : "lineup-missing"} title={scouted.has(t) ? undefined : "Not scouted"}>
              {t}
              {!scouted.has(t) && <span className="sr-only"> (not scouted)</span>}
            </span>
          ))}
        </span>
      ))}
      <span className="lineup-count t-body-sm c-muted">
        {seen} of 6 scouted
        {extra.length > 0 && <span className="c-warning"> · also {extra.join(", ")}</span>}
        {summary.reports.length !== seen && ` · ${pluralize(summary.reports.length, "report")}`}
      </span>
    </>
  );
}

/** A match's six robots by alliance: what your scouts have on each, and who's missing. */
function LineupCard({ match, lineup, summary, feed }: { match: string; lineup: string[]; summary?: MatchSummary; feed: ReportFeed }) {
  const outside = useOutsideNumbers(feed);
  const reports = summary?.reports ?? [];
  const extra = unexpected([...new Set(reports.map((r) => r.robotNumber))], lineup);
  return (
    <Card title="Robots">
      <div className="lineup">
        {(["Red", "Blue"] as const).map((side, i) => (
          <section key={side} className={side.toLowerCase()} aria-label={`${side} alliance`}>
            <h3 className="t-label">{side} alliance</h3>
            {lineup.slice(i * 3, i * 3 + 3).map((t) => {
              const count = reports.filter((r) => r.robotNumber === t).length;
              return (
                <div key={t} className="lineup-robot">
                  <a className="team-num" href={href({ name: "teams", team: t })}>
                    {t}
                  </a>
                  <span className="t-body-sm c-muted ellipsis">{teamName(outside, t)}</span>
                  {count ? (
                    <span className="t-body-sm c-success">{pluralize(count, "report")}</span>
                  ) : (
                    <a className="t-body-sm" href={href({ name: "scout", match, team: t })} aria-label={`Not scouted. Scout ${t} in match ${match}`}>
                      <span className="c-warning">Not scouted</span> · Scout
                    </a>
                  )}
                </div>
              );
            })}
          </section>
        ))}
      </div>
      {extra.length > 0 && (
        <p className="lineup-extra t-body-sm c-warning">
          Reports also name {extra.join(", ")}, not in this lineup. Check the team number, unless it was a late substitute.
        </p>
      )}
    </Card>
  );
}

function MatchList({
  feed,
  summaries,
  withPaths,
  fresh,
  now,
}: {
  feed: ReportFeed;
  summaries: MatchSummary[];
  withPaths: Map<string, AiMatchPaths>;
  fresh: Set<string>;
  now: number;
}) {
  const [query, setQuery] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());

  // Finds a robot's matches even when nobody scouted it there.
  const rows = useMemo(
    () => filterMatches(summaries, query, flaggedOnly, (s) => [...s.robots, ...(lineupFor(feed, s.matchNumber, withPaths.get(s.matchNumber)) ?? [])]),
    [summaries, query, flaggedOnly, feed, withPaths],
  );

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
        subtitle={feed.loaded ? `${pluralize(summaries.length, "match", "matches")} scouted · newest first` : "Loading reports…"}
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
                  <th>Teams</th>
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
                  const lineup = lineupFor(feed, s.matchNumber, withPaths.get(s.matchNumber));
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
                          {lineup && s.reports.length ? (
                            <LineupLine lineup={lineup} summary={s} />
                          ) : (
                            <>
                              <span className="c-silver">{s.robots.join(" · ")}</span>
                              <span className="t-body-sm c-muted"> · {s.reports.length ? pluralize(s.reports.length, "report") : "no reports"}</span>
                            </>
                          )}
                          {withPaths.has(s.matchNumber) && <span className="t-body-sm c-muted"> · robot paths</span>}
                        </td>
                        <td className="num hide-sm">{s.reports.length ? rating(perMatch(s.reports).map((r) => r.autoPerformance)) : "—"}</td>
                        <td className="num hide-sm">{s.reports.length ? rating(perMatch(s.reports).map((r) => r.pointScoring)) : "—"}</td>
                        <td className="num hide-sm">{s.flagged ? <span className="c-warning">{s.flagged}</span> : <span className="c-muted">0</span>}</td>
                        <td className="num hide-sm c-muted">{formatReportTime(s.latest, now)}</td>
                      </tr>
                      {isOpen && (
                        <tr className="expand-row">
                          <td colSpan={7}>
                            {s.reports.length ? (
                              <ReportsTable reports={s.reports} lead="team" fresh={fresh} />
                            ) : (
                              <div className="empty-note">
                                No reports. <a href={href({ name: "matches", match: s.matchNumber })}>Open the match</a> for Parallax's robot paths.
                              </div>
                            )}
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

/** Parallax's paths for this match at the current event, and its teams' usual spots. */
interface MatchAiData {
  paths: AiMatchPaths | null;
  /** The match's teams with a heatmap. */
  teams: AiStats[];
  /** The match's teams with an auto tracked anywhere at the event. */
  autos: string[];
  /** Every analysed match at the event, for the auto maps. */
  event: AiMatchPaths[];
}

function useMatchAi(feed: ReportFeed, match: string, summary?: MatchSummary): MatchAiData {
  return useMemo(() => {
    const { event, byTeam } = currentAi(feed.ai);
    const atEvent = feed.aiMatches.filter((m) => !event || m.event === event);
    const paths = atEvent.filter((m) => m.match === match).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
    // Paths list the lineup (red 1-3, then blue); otherwise the scouted robots.
    const order = paths ? paths.robots.map((r) => r.team) : (summary?.robots ?? []);
    const teams = order.map((t) => byTeam.get(t)).filter((a): a is AiStats => !!a?.heatmap);
    const autos = order.filter((t) => atEvent.some((m) => m.robots.some((r) => r.team === t && r.pieces.some((p) => p.auto))));
    return { paths, teams, autos, event: atEvent };
  }, [feed.ai, feed.aiMatches, match, summary]);
}

function MatchAi({ paths, teams, autos, event }: MatchAiData) {
  return (
    <>
      {paths && (
        <Card title="Robot paths" subtitle="Where each robot drove this match, from Parallax">
          <MatchPaths paths={paths} />
        </Card>
      )}
      {autos.length > 0 && (
        <Card title="Their autos" subtitle="Every auto each team ran at this event, from its own alliance wall (left). Rings are starts, dots are ends">
          <div className="heatmaps">
            {autos.map((team) => (
              <figure key={team}>
                <AutoMap team={team} paths={event} compact />
                <figcaption className="t-body-sm">
                  <a className="team-num" href={href({ name: "teams", team })}>
                    {team}
                  </a>
                  <span className="c-muted"> · {event.filter((m) => m.robots.some((r) => r.team === team && r.pieces.some((p) => p.auto))).length} autos</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </Card>
      )}
      {teams.length > 0 && (
        <Card title="Where these teams usually drive" subtitle="Over all their analysed matches, each from its own alliance wall (left)">
          <div className="heatmaps">
            {teams.map((ai) => (
              <figure key={ai.team}>
                <DriveHeatmap ai={ai} compact />
                <figcaption className="t-body-sm">
                  <a className="team-num" href={href({ name: "teams", team: ai.team })}>
                    {ai.team}
                  </a>
                  <span className="c-muted"> · {ai.summary.matches ?? "?"} matches</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}

function MatchDetail({
  match,
  summary,
  feed,
  fresh,
  now,
}: {
  match: string;
  summary?: MatchSummary;
  feed: ReportFeed;
  fresh: Set<string>;
  now: number;
}) {
  const ai = useMatchAi(feed, match, summary);
  const crumbs = (
    <>
      <a href={href({ name: "matches" })}>Matches</a>
      <Icon name="chevronRight" size={14} />
      <span>M{match}</span>
    </>
  );
  const aiOnly = feed.settings?.matchScouting === "ai";
  // With AI doing matches, nobody is missing a report.
  const lineup = aiOnly ? undefined : lineupFor(feed, match, ai.paths);
  const robots = lineup && feed.loaded && <LineupCard match={match} lineup={lineup} summary={summary} feed={feed} />;
  const scoutButton = !aiOnly && (
    <PrimaryButton href={href({ name: "scout", match })}>
      <Icon name="scout" size={16} /> Scout this match
    </PrimaryButton>
  );
  if (!summary) {
    return (
      <div className="page">
        <PageHeading title={`Match ${match}`} crumbs={crumbs} trailing={scoutButton} />
        {!feed.loaded ? (
          <Skeleton height={240} />
        ) : aiOnly ? (
          !ai.paths && <EmptyStateCard title="No AI results for this match" body="Robot paths appear when Parallax syncs." />
        ) : (
          <EmptyStateCard title="No reports for this match" body="No tablet has synced a report for this match yet." />
        )}
        {robots}
        <MatchAi {...ai} />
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
          { label: "Teams scouted", value: lineup ? `${lineup.filter((t) => summary.robots.includes(t)).length} of 6` : String(summary.robots.length), accent: true },
          { label: "Avg auto", value: rating(perMatch(summary.reports).map((r) => r.autoPerformance)) },
          { label: "Avg teleop", value: rating(perMatch(summary.reports).map((r) => r.pointScoring)) },
          { label: "Issues", value: String(summary.flagged) },
        ]}
      />
      {robots}
      <Card title="Reports" subtitle="Click a team to open its page">
        <ReportsTable reports={summary.reports} lead="team" fresh={fresh} now={now} />
      </Card>
      <MatchAi {...ai} />
    </div>
  );
}
