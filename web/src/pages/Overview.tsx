import { useMemo } from "react";
import { Icon } from "../components/icons";
import { Card, EmptyStateCard, Meter, PageHeading, PrimaryButton, SecondaryButton, Skeleton, StatusPill, TextAction, Tiles } from "../components/ui";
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
import { currentAi, gpuOnline, latestPits, matchName, pitChecklist } from "../lib/teamdocs";
import type { MatchScoutingMode } from "../lib/types";
import type { ReportFeed } from "../lib/useReports";
import { feedPill } from "./feedPill";

export function Overview({
  feed,
  teams,
  fresh,
  now,
  hosted,
  mode = "both",
}: {
  feed: ReportFeed;
  teams: TeamRow[];
  fresh: Set<string>;
  now: number;
  hosted: boolean;
  mode?: MatchScoutingMode;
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
            ? mode === "ai"
              ? "Parallax scouts the matches; people cover the pits."
              : "Waiting for the first report from a tablet."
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

  const eventDay = <EventDay feed={feed} now={now} mode={mode} />;
  const hasAi = feed.ai.length > 0;

  if (reports.length === 0 && (hasAi || feed.pits.length > 0 || feed.gpus.length > 0)) {
    return (
      <div className="page">
        {heading}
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
          title="No reports yet"
          body={
            hosted
              ? "Connect your team's tablets using the details on the Settings page. Reports show up here the moment they sync."
              : "Reports show up here the moment a tablet syncs to the database, over Wi-Fi or by plugging it into the server computer by USB."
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

      {eventDay}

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

/** Parallax and pit scouting at a glance, when either is in play. */
function EventDay({ feed, now, mode }: { feed: ReportFeed; now: number; mode: MatchScoutingMode }) {
  const pits = useMemo(() => latestPits(feed.pits), [feed.pits]);
  const list = useMemo(() => pitChecklist(feed), [feed]);
  if (mode === "people" && feed.gpus.length === 0 && feed.pits.length === 0) return null;

  const machines = [...feed.gpus].sort((a, b) => b.updatedAt - a.updatedAt);
  const live = machines.filter((g) => gpuOnline(g, now));
  const p = (live[0] ?? machines[0])?.parallax ?? null;
  const visited = list.teams.filter((t) => pits.has(t)).length;
  const next = list.teams.filter((t) => !pits.has(t)).slice(0, 5);

  return (
    <div className="grid-2-even">
      <Card
        title="Parallax"
        subtitle={machines.length === 0 ? "No GPU machine reporting" : live.length ? `${live.length} GPU machine${live.length > 1 ? "s" : ""} online` : "GPU machine offline"}
        action={<TextAction href={href({ name: "gpu" })}>GPU →</TextAction>}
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
          next.map((t) => (
            <a key={t} className="list-row" href={href({ name: "pit", team: t })}>
              <span className="t-label-lg list-main">{t}</span>
              <span className="t-body-sm c-muted">Not visited</span>
            </a>
          ))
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
