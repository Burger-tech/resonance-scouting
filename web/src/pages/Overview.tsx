import { useMemo, useState } from "react";
import { RatingChart } from "../components/charts";
import { Icon, type IconName } from "../components/icons";
import { Card, EmptyStateCard, Meter, PrimaryButton, SecondaryButton, Skeleton, StatusPill, TextAction } from "../components/ui";
import { formatOverall, useRankBy } from "../lib/overall";
import { href } from "../lib/router";
import {
  summarizeMatches,
  perMatch,
  averageRating,
  formatReportTime,
  formatScore,
  isFlagged,
  MAX_COMPOSITE,
  pluralize,
  summarizeScouts,
  type TeamRow,
} from "../lib/stats";
import { currentAi, gpuGone, gpuOnline, latestPits, matchName, pitChecklist } from "../lib/teamdocs";
import type { MatchScoutingMode, MatchSummary } from "../lib/types";
import { useOutsideNumbers } from "../lib/useOfficial";
import { useOverall } from "../lib/useOverall";
import type { ReportFeed } from "../lib/useReports";
import { feedPill } from "./feedPill";

export function Overview({
  feed,
  teams,
  matches,
  fresh,
  now,
  hosted,
  mode = "both",
}: {
  feed: ReportFeed;
  teams: TeamRow[];
  matches?: MatchSummary[];
  fresh: Set<string>;
  now: number;
  hosted: boolean;
  mode?: MatchScoutingMode;
}) {
  const { reports, loaded } = feed;
  const [allIssues, setAllIssues] = useState(false);
  const [allScouts, setAllScouts] = useState(false);
  const summaries = useMemo(() => matches ?? summarizeMatches(reports), [matches, reports]);
  const numberedReports = summaries.reduce((count, m) => count + m.reports.length, 0);
  const scouts = useMemo(() => summarizeScouts(reports), [reports]);
  const recent = useMemo(() => [...reports].sort((a, b) => b.timestamp - a.timestamp).slice(0, 8), [reports]);
  const flagged = useMemo(() => reports.filter(isFlagged).sort((a, b) => b.timestamp - a.timestamp), [reports]);
  // The same ranking as the Teams page, including its Overall or Scouting only choice.
  const [rankBy] = useRankBy();
  const overall = useOverall(feed, teams, useOutsideNumbers(feed));
  const top = useMemo(() => {
    const place = (t: TeamRow) => (rankBy === "overall" ? (overall.get(t.robotNumber)?.rank ?? t.rank) : t.rank);
    return [...teams].sort((a, b) => place(a) - place(b)).slice(0, 6);
  }, [teams, overall, rankBy]);
  const pill = feedPill(feed.status);
  const inDemo = feed.status === "demo";
  const canScout = loaded && feed.status !== "unconfigured" && feed.status !== "error";

  const heading = (
    <header className="overview-heading">
      <div className={`overview-title${inDemo ? " demo" : ""}`}>
        <h1 className="page-title t-display">Overview</h1>
        <StatusPill text={pill.text} color={pill.color} icon={<span className="dot" />} />
      </div>
      <div className="toolbar">
        {inDemo && !hosted && (
          <SecondaryButton href="#/settings"><Icon name="database" /> Connect database</SecondaryButton>
        )}
        {canScout && (
          <PrimaryButton href={mode === "ai" ? "#/pit" : "#/scout"}>
            <Icon name="plus" size={18} /> {mode === "ai" ? "Scout pits" : "Scout match"}
          </PrimaryButton>
        )}
      </div>
    </header>
  );

  if (!loaded) {
    return (
      <div className="page">
        {heading}
        <span className="sr-only">Loading reports…</span>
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

  const eventDay = <EventDay feed={feed} now={now} mode={mode} />;
  const hasAi = feed.ai.length > 0;

  if (reports.length === 0 && (mode === "ai" || hasAi || feed.pits.length > 0 || feed.gpus.some((g) => g.role !== "insights"))) {
    return (
      <div className="page">
        {heading}
        {mode === "ai" && <div className="c-muted">Parallax scouts the matches. Your team covers the pits.</div>}
        {eventDay}
        {hasAi && <AiLeaders feed={feed} />}
      </div>
    );
  }

  if (reports.length === 0) {
    return (
      <div className="page">
        {heading}
        <EmptyStateCard
          title={!hosted && feed.status === "unconfigured" ? "Connect the stands database" : "No reports yet"}
          body={
            hosted
              ? "Connect your team's tablets using the details under Settings → Tablets. Reports show up here the moment they sync."
              : feed.status === "unconfigured"
                ? "Open Settings to connect to your team’s CouchDB server or load demo reports."
                : "Scout your first match here or sync reports from a tablet over Wi-Fi or USB."
          }
        >
          <PrimaryButton href={hosted ? "#/settings/tablets" : "#/settings"}>Open settings</PrimaryButton>
        </EmptyStateCard>
      </div>
    );
  }

  return (
    <div className="page overview">
      {heading}
      <div className="overview-stats">
        <Stat icon="reports" label="Reports" value={reports.length} note={`${pluralize(scouts.length, "scout")} reporting`} target="feed" />
        <Stat icon="teams" label="Teams scouted" value={teams.length} note={`Leader · ${top[0]?.robotNumber}`} target="#/teams" />
        <Stat icon="matches" label="Matches covered" value={summaries.length} note={summaries.length ? `${(numberedReports / summaries.length).toFixed(1)} reports per match` : "No matches yet"} target="#/matches" />
        <Stat icon="flagged" label="Flagged reports" value={flagged.length} note={`${Math.round((flagged.length / reports.length) * 100)}% of reports`} target="issues" />
      </div>

      <div className="overview-grid">
        <MatchPerformance matches={summaries} />
        <Card className="leaders" title="Top teams" subtitle={rankBy === "overall" ? "Overall score out of 100, as on the Teams page" : `Scouting composite out of ${formatScore(MAX_COMPOSITE)}`} action={<TextAction href="#/teams">All teams →</TextAction>}>
          {top.map((t, i) => (
            <a className="hbar-row" key={t.robotNumber} href={href({ name: "teams", team: t.robotNumber })}>
              <span className="rank tabular">{i + 1}</span>
              <span className="team-num">{t.robotNumber}</span>
              <span className="hbar-track" aria-hidden="true">
                <span className="hbar-fill" style={{ width: `${rankBy === "overall" ? (overall.get(t.robotNumber)?.score ?? 0) : (t.totalPerformance / MAX_COMPOSITE) * 100}%` }} />
              </span>
              <span className="t-label-lg tabular">{rankBy === "overall" ? formatOverall(overall.get(t.robotNumber)) : formatScore(t.totalPerformance)}</span>
            </a>
          ))}
        </Card>

        <div id="feed" tabIndex={-1}>
          <Card title={inDemo ? "Recent reports" : "Live feed"} action={<TextAction href="#/matches">All matches →</TextAction>}>
            {recent.map((r) => (
              <div key={r.id} className={`list-row report-row ${fresh.has(r.id) ? "fresh" : ""}`}>
                <a className="match-tag" href={href({ name: "matches", match: r.matchNumber })}>M{r.matchNumber}</a>
                <a className="report-team" href={href({ name: "teams", team: r.robotNumber })}>
                  <span className="t-label-lg">Team {r.robotNumber}</span>
                  {isFlagged(r) && <span className="c-warning" title={r.special}><Icon name="flag" /><span className="sr-only">{r.special}</span></span>}
                  <span className="c-muted t-body-sm ellipsis">{r.scouterName}</span>
                </a>
                <span className="report-ratings tabular">Auto <b>{r.autoPerformance}</b> · Teleop <b>{r.pointScoring}</b></span>
                <span className="t-body-sm c-muted report-time">{formatReportTime(r.timestamp, now)}</span>
              </div>
            ))}
          </Card>
        </div>
        {eventDay}
      </div>
      <div className="grid-2-even" id="issues" tabIndex={-1}>
        <Card
          title="Needs attention"
          subtitle="Breakdowns, disconnects and tips"
          action={flagged.length > 6 && (
            <TextAction onClick={() => setAllIssues(!allIssues)}>{allIssues ? "Show less" : `Show all ${flagged.length}`}</TextAction>
          )}
        >
          {flagged.length === 0 ? (
            <div className="empty-note">No issues reported.</div>
          ) : (
            flagged.slice(0, allIssues ? undefined : 6).map((r) => (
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

        <Card
          title="Scouts"
          subtitle="Reports submitted per scout"
          action={scouts.length > 8 && (
            <TextAction onClick={() => setAllScouts(!allScouts)}>{allScouts ? "Show less" : `Show all ${scouts.length}`}</TextAction>
          )}
        >
          {scouts.slice(0, allScouts ? undefined : 8).map((s) => (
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
    </div>
  );
}

function Stat({ icon, label, value, note, target }: {
  icon: IconName;
  label: string;
  value: number;
  note: string;
  target: string;
}) {
  const content = (
    <>
      <span className={`stat-icon ${icon}`}><Icon name={icon} size={20} /></span>
      <span className="stat-label">{label}</span>
      <strong className="tabular">{value.toLocaleString()}</strong>
      <span className="t-body-sm c-muted">{note}</span>
    </>
  );
  if (target.startsWith("#")) return <a className="card stat" href={target}>{content}</a>;
  return (
    <button type="button" className="card stat" onClick={() => {
      const section = document.getElementById(target);
      section?.focus({ preventScroll: true });
      section?.scrollIntoView({ block: "start" });
    }}>{content}</button>
  );
}

function MatchPerformance({ matches }: { matches: MatchSummary[] }) {
  const [limit, setLimit] = useState(0);
  const points = useMemo(() => matches.slice(0, limit || matches.length).reverse().map((m) => ({
    key: m.matchNumber,
    label: `M${m.matchNumber}`,
    auto: averageRating(perMatch(m.reports).map((r) => r.autoPerformance)),
    teleop: averageRating(perMatch(m.reports).map((r) => r.pointScoring)),
    meta: pluralize(m.reports.length, "report"),
  })), [matches, limit]);

  return (
    <Card
      className="performance"
      title="Match performance"
      subtitle="Average ratings by match"
      action={matches.length > 5 && (
        <select className="chart-range" aria-label="Match range" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
          <option value={0}>All matches</option>
          <option value={5}>Last 5</option>
          {matches.length > 10 && <option value={10}>Last 10</option>}
        </select>
      )}
    >
      <div className="card-body">
        {points.length ? <RatingChart key={limit} points={points} title="Average auto and teleop ratings by match" /> : <div className="empty-note">No numbered matches yet.</div>}
      </div>
    </Card>
  );
}

/** Parallax and pit scouting at a glance, when either is in play. */
function EventDay({ feed, now, mode }: { feed: ReportFeed; now: number; mode: MatchScoutingMode }) {
  const pits = useMemo(() => latestPits(feed.pits), [feed.pits]);
  const list = useMemo(() => pitChecklist(feed), [feed]);
  // API key insights report a status too, but there's no machine behind it.
  const machines = feed.gpus.filter((g) => g.role !== "insights" && !gpuGone(g, now)).sort((a, b) => b.updatedAt - a.updatedAt);
  if (mode === "people" && machines.length === 0 && feed.pits.length === 0) return null;

  const live = machines.filter((g) => gpuOnline(g, now));
  const p = (live[0] ?? machines[0])?.parallax ?? null;
  const visited = list.teams.filter((t) => pits.has(t)).length;
  const next = list.teams.filter((t) => !pits.has(t)).slice(0, 5);

  return (
    <div className="grid-2-even event-day">
      <Card
        title="Parallax"
        subtitle={machines.length === 0 ? "No GPU machine reporting" : live.length ? `${live.length} GPU machine${live.length > 1 ? "s" : ""} online` : "GPU machine offline"}
        action={<TextAction href={href({ name: "ai" })}>AI →</TextAction>}
      >
        <div className="card-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
          {machines.length === 0 ? (
            <div className="t-body c-muted" style={{ padding: "6px 0" }}>
              {mode === "ai" ? "Match scouting is set to AI, but no GPU machine has reported yet." : "Connect a GPU machine in Settings to add AI match stats."}
            </div>
          ) : (
            <>
              <div className="kv">
                <span className="kv-label">Working on</span>
                <span className="kv-value">{p?.job ? `${matchName(p.job.match)}${p.job.progress != null ? ` · ${Math.round(p.job.progress * 100)}%` : ""}` : p?.reachable === false ? "Can't reach Parallax" : "Idle"}</span>
              </div>
              <div className="kv">
                <span className="kv-label">Matches analysed</span>
                {p?.scheduled ? <Meter value={p.analysed} max={p.scheduled} label={`${p.analysed} / ${p.scheduled}`} /> : <span className="kv-value tabular">{p?.analysed ?? 0}</span>}
              </div>
              <div className="kv">
                <span className="kv-label">Teams with AI stats</span>
                <span className="kv-value tabular">{currentAi(feed.ai).byTeam.size}</span>
              </div>
            </>
          )}
        </div>
      </Card>
      <Card
        title="Pit scouting"
        subtitle={list.teams.length ? `${visited} of ${pluralize(list.teams.length, "team")} visited` : "No team list yet"}
        action={<TextAction href={href({ name: "pit" })}>Checklist →</TextAction>}
      >
        {list.teams.length > 0 && (
          <div className="card-body" style={{ paddingBottom: next.length ? 4 : 16 }}>
            <Meter value={visited} max={list.teams.length} label={`${Math.round((visited / list.teams.length) * 100)}%`} />
          </div>
        )}
        {next.length > 0 ? (
          <div className="pit-next">
            <span className="t-body-sm c-muted">To visit</span>
            {next.map((t) => <a key={t} className="match-tag" href={href({ name: "pit", team: t })}>{t}</a>)}
          </div>
        ) : list.teams.length > 0 ? null : (
          <div className="empty-note">Pit reports show up here as scouts save them.</div>
        )}
      </Card>
    </div>
  );
}

/** Top teams by Parallax's teleop cycles, for when people aren't scouting matches. */
function AiLeaders({ feed }: { feed: ReportFeed }) {
  const { event, byTeam } = useMemo(() => currentAi(feed.ai), [feed.ai]);
  const rows = [...byTeam.values()]
    .filter((a) => typeof a.summary.cyclesTeleop === "number")
    .sort((a, b) => (b.summary.cyclesTeleop ?? 0) - (a.summary.cyclesTeleop ?? 0))
    .slice(0, 10);
  const max = Math.max(1, ...rows.map((a) => a.summary.cyclesTeleop ?? 0));
  return (
    <Card title="Top teams" subtitle={`Teleop scoring cycles per match, from Parallax${event ? ` at ${event}` : ""}`} action={<TextAction href={href({ name: "teams" })}>All teams →</TextAction>}>
      <div style={{ padding: "6px 0" }}>
        {rows.map((a, i) => (
          <a className="hbar-row" key={a.team} href={href({ name: "teams", team: a.team })}>
            <span className={`rank tabular ${i === 0 ? "top" : ""}`}>{String(i + 1).padStart(2, "0")}</span>
            <span className="t-label-lg">{a.team}</span>
            <span className="hbar-track" aria-hidden="true">
              <span className="hbar-fill" style={{ display: "block", width: `${((a.summary.cyclesTeleop ?? 0) / max) * 100}%` }} />
            </span>
            <span className="t-label-lg tabular" style={{ textAlign: "right" }}>
              {(a.summary.cyclesTeleop ?? 0).toFixed(1)}
            </span>
          </a>
        ))}
      </div>
    </Card>
  );
}
