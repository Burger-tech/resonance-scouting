import { useMemo } from "react";
import { Icon } from "../components/icons";
import { Card, EmptyStateCard, PageHeading, PrimaryButton, SecondaryButton, Skeleton, StatusPill, TextAction, Tiles } from "../components/ui";
import { href } from "../lib/router";
import {
  distinctMatchCount,
  formatReportTime,
  formatScore,
  isFlagged,
  MAX_COMPOSITE,
  pluralize,
  summarizeScouts,
  type TeamRow,
} from "../lib/stats";
import type { ReportFeed } from "../lib/useReports";
import { feedPill } from "./feedPill";

export function Overview({
  feed,
  teams,
  fresh,
  now,
  hosted,
}: {
  feed: ReportFeed;
  teams: TeamRow[];
  fresh: Set<string>;
  now: number;
  hosted: boolean;
}) {
  const { reports, loaded } = feed;
  const matchCount = useMemo(() => distinctMatchCount(reports), [reports]);
  const scouts = useMemo(() => summarizeScouts(reports), [reports]);
  const recent = useMemo(() => [...reports].sort((a, b) => b.timestamp - a.timestamp).slice(0, 8), [reports]);
  const flagged = useMemo(() => reports.filter(isFlagged).sort((a, b) => b.timestamp - a.timestamp), [reports]);
  const pill = feedPill(feed.status);
  const leader = teams[0];

  const heading = (
    <PageHeading
      title="Overview"
      subtitle={
        !loaded
          ? "Loading reports…"
          : reports.length === 0
            ? "Waiting for the first report from a tablet."
            : `${pluralize(reports.length, "report")} across ${pluralize(matchCount, "match", "matches")} and ${pluralize(teams.length, "team")}.`
      }
      trailing={<StatusPill text={pill.text} color={pill.color} />}
    />
  );

  if (!loaded) {
    return (
      <div className="page">
        {heading}
        <div className="tiles">
          {[0, 1, 2, 3].map((i) => (
            <div className="tile" key={i}>
              <Skeleton height={12} width="50%" />
              <div style={{ height: 10 }} />
              <Skeleton height={26} width="40%" />
            </div>
          ))}
        </div>
        <Skeleton height={260} />
      </div>
    );
  }

  if (reports.length === 0) {
    return (
      <div className="page">
        {heading}
        <EmptyStateCard
          title="No reports yet"
          body={
            hosted
              ? "Connect your team's tablets using the details on the Settings page. Reports show up here the moment they sync."
              : "Reports show up here the moment a tablet syncs to the database."
          }
        >
          <PrimaryButton href="#/settings">Open settings</PrimaryButton>
        </EmptyStateCard>
      </div>
    );
  }

  return (
    <div className="page">
      {heading}

      <Tiles
        items={[
          { label: "Reports", value: reports.length.toLocaleString(), note: `${pluralize(scouts.length, "scout")} reporting`, accent: true },
          { label: "Teams scouted", value: String(teams.length), note: leader ? `Leader: ${leader.robotNumber}` : undefined },
          { label: "Matches covered", value: String(matchCount) },
          {
            label: "Flagged reports",
            value: String(flagged.length),
            note: `${Math.round((flagged.length / reports.length) * 100)}% of reports`,
          },
        ]}
      />

      <div className="grid-2">
        <Card title="Top teams" subtitle="Composite score, out of a possible 4.38" action={<TextAction href={href({ name: "teams" })}>All teams →</TextAction>}>
          <div style={{ padding: "6px 0" }}>
            {teams.slice(0, 10).map((t) => (
              <a className="hbar-row" key={t.robotNumber} href={href({ name: "teams", team: t.robotNumber })}>
                <span className={`rank tabular ${t.rank === 1 ? "top" : ""}`}>{String(t.rank).padStart(2, "0")}</span>
                <span className="t-label-lg">{t.robotNumber}</span>
                <span className="hbar-track" aria-hidden="true">
                  <span className="hbar-fill" style={{ display: "block", width: `${(t.totalPerformance / MAX_COMPOSITE) * 100}%` }} />
                </span>
                <span className="t-label-lg tabular" style={{ textAlign: "right" }}>
                  {formatScore(t.totalPerformance)}
                </span>
              </a>
            ))}
          </div>
        </Card>

        <Card title="Live feed" subtitle="Newest reports from every tablet" action={<TextAction href={href({ name: "matches" })}>Matches →</TextAction>}>
          {recent.map((r) => (
            <a key={r.id} className={`list-row ${fresh.has(r.id) ? "fresh" : ""}`} href={href({ name: "teams", team: r.robotNumber })}>
              <div className="list-main">
                <div className="t-label-lg">
                  {r.robotNumber} <span className="c-muted t-label-sm">· M{r.matchNumber}</span>
                </div>
                <div className="t-body-sm c-muted ellipsis">
                  Auto {r.autoPerformance} · Teleop {r.pointScoring} · {r.scouterName}
                </div>
              </div>
              {isFlagged(r) && <Icon name="flag" size={14} />}
              <span className="t-body-sm c-muted" style={{ whiteSpace: "nowrap" }}>
                {formatReportTime(r.timestamp, now)}
              </span>
            </a>
          ))}
        </Card>
      </div>

      <div className="grid-2-even">
        <Card title="Needs attention" subtitle="Breakdowns, disconnects, tips and heavy defense">
          {flagged.length === 0 ? (
            <div className="empty-note">No issues reported.</div>
          ) : (
            flagged.slice(0, 6).map((r) => (
              <a key={r.id} className="list-row" href={href({ name: "teams", team: r.robotNumber })}>
                <div className="list-main">
                  <div className="t-label-lg">
                    {r.robotNumber} <span className="c-muted t-label-sm">· M{r.matchNumber}</span>
                  </div>
                  <div className="t-body-sm c-muted ellipsis">{r.text || `Reported by ${r.scouterName}`}</div>
                </div>
                <StatusPill text={r.special} color="var(--warning)" icon={<Icon name="flag" size={12} />} />
              </a>
            ))
          )}
        </Card>

        <Card title="Scouts" subtitle="Reports submitted per scout">
          {scouts.slice(0, 8).map((s) => (
            <div key={s.name} className="list-row">
              <div className="list-main">
                <div className="t-label-lg ellipsis">{s.name}</div>
                <div className="t-body-sm c-muted">Last report {formatReportTime(s.latest, now)}</div>
              </div>
              <span className="t-label-lg tabular">{s.reports}</span>
            </div>
          ))}
        </Card>
      </div>

      {feed.status === "demo" && (
        <div className="toolbar">
          <span className="t-body-sm c-muted">You're looking at sample data.</span>
          <SecondaryButton small href="#/settings">
            Connect a database
          </SecondaryButton>
        </div>
      )}
    </div>
  );
}
