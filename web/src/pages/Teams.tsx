import { useEffect, useMemo, useState } from "react";
import { RatingChart } from "../components/charts";
import { Icon } from "../components/icons";
import { ReportsTable, SeriesKey } from "../components/tables";
import { Card, Chip, EmptyStateCard, Filter, Meter, PageHeading, SecondaryButton, Skeleton, StatusPill, Tiles } from "../components/ui";
import { href, navigate } from "../lib/router";
import {
  formatAverage,
  formatScore,
  issueBreakdown,
  MAX_COMPOSITE,
  pluralize,
  sortTeamRows,
  type TeamRow,
  type TeamSortKey,
} from "../lib/stats";
import type { ReportFeed } from "../lib/useReports";

export function Teams({ feed, teams, team, now }: { feed: ReportFeed; teams: TeamRow[]; team?: string; now: number }) {
  if (team !== undefined) return <TeamDetail feed={feed} teams={teams} team={team} now={now} />;
  return <TeamTable feed={feed} teams={teams} />;
}

const columns: { key: TeamSortKey; label: string; num?: boolean; hideSm?: boolean; series?: "auto" | "teleop"; title?: string }[] = [
  { key: "rank", label: "#" },
  { key: "team", label: "Team" },
  { key: "reports", label: "Reports", num: true, hideSm: true },
  { key: "auto", label: "Auto", num: true, hideSm: true, series: "auto" },
  { key: "teleop", label: "Teleop", num: true, hideSm: true, series: "teleop" },
  { key: "rank", label: "Composite" },
  { key: "spread", label: "Consistency", num: true, hideSm: true, title: "Spread (standard deviation) of per-match composite. Lower is steadier." },
  { key: "flagged", label: "Flags", num: true, hideSm: true },
];

/** Sensible first direction per column: high-is-good columns start descending. */
const firstDir: Record<TeamSortKey, "asc" | "desc"> = {
  rank: "asc",
  team: "asc",
  reports: "desc",
  auto: "desc",
  teleop: "desc",
  spread: "asc",
  flagged: "desc",
};

function TeamTable({ feed, teams }: { feed: ReportFeed; teams: TeamRow[] }) {
  const [query, setQuery] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [minReports, setMinReports] = useState(false);
  const [sort, setSort] = useState<{ key: TeamSortKey; dir: "asc" | "desc"; col: number }>({ key: "rank", dir: "asc", col: 0 });

  const rows = useMemo(() => {
    const q = query.trim();
    const filtered = teams.filter(
      (t) => (!q || t.robotNumber.includes(q)) && (!flaggedOnly || t.flagged > 0) && (!minReports || t.matches.length >= 3),
    );
    return sortTeamRows(filtered, sort.key, sort.dir);
  }, [teams, query, flaggedOnly, minReports, sort]);

  const toggleSort = (key: TeamSortKey, col: number) =>
    setSort((s) => (s.col === col ? { key, col, dir: s.dir === "asc" ? "desc" : "asc" } : { key, col, dir: firstDir[key] }));

  return (
    <div className="page">
      <PageHeading
        title="Teams"
        subtitle={
          feed.loaded
            ? `${pluralize(teams.length, "team")} ranked by composite: (avg auto × 0.75 + avg teleop) ÷ 2, the same formula the tablets use.`
            : "Loading reports…"
        }
      />
      <div className="toolbar">
        <Filter value={query} onChange={setQuery} placeholder="Filter by team number" />
        <Chip pressed={flaggedOnly} onClick={() => setFlaggedOnly((v) => !v)}>
          <Icon name="flag" size={14} /> Has issues
        </Chip>
        <Chip pressed={minReports} onClick={() => setMinReports((v) => !v)}>
          3+ reports
        </Chip>
        <span className="toolbar-spacer" />
        <span className="t-body-sm c-muted">
          {rows.length === teams.length ? pluralize(teams.length, "team") : `${rows.length} of ${teams.length} teams`}
        </span>
      </div>

      {!feed.loaded ? (
        <Skeleton height={360} />
      ) : teams.length === 0 ? (
        <EmptyStateCard title="No teams yet" body="Rankings fill in automatically as tablets sync match reports." />
      ) : rows.length === 0 ? (
        <EmptyStateCard title="No teams match" body="Clear the filters to see every team." />
      ) : (
        <Card flush>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  {columns.map((c, i) => {
                    const active = sort.col === i;
                    return (
                      <th
                        key={c.label}
                        className={`${c.num ? "num" : ""} ${c.hideSm ? "hide-sm" : ""}`}
                        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                        title={c.title}
                      >
                        <button type="button" className="sort-btn" onClick={() => toggleSort(c.key, i)}>
                          {c.series && <SeriesKey series={c.series} />}
                          {c.label}
                          <span className="sort-arrow" aria-hidden="true">
                            {active ? (sort.dir === "asc" ? "▲" : "▼") : ""}
                          </span>
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.robotNumber} className="clickable" onClick={() => navigate({ name: "teams", team: t.robotNumber })}>
                    <td>
                      <span className={`rank tabular ${t.rank <= 3 ? "top" : ""}`}>{String(t.rank).padStart(2, "0")}</span>
                    </td>
                    <td>
                      <a className="team-num" href={href({ name: "teams", team: t.robotNumber })} onClick={(e) => e.stopPropagation()}>
                        {t.robotNumber}
                      </a>
                    </td>
                    <td className="num hide-sm c-muted">{t.matches.length}</td>
                    <td className="num hide-sm">{formatAverage(t.avgAuto)}</td>
                    <td className="num hide-sm">{formatAverage(t.avgTeleop)}</td>
                    <td style={{ width: 220 }}>
                      <Meter value={t.totalPerformance} max={MAX_COMPOSITE} label={formatScore(t.totalPerformance)} />
                    </td>
                    <td className="num hide-sm c-silver">{t.matches.length > 1 ? `±${t.spread.toFixed(2)}` : "—"}</td>
                    <td className="num hide-sm">{t.flagged > 0 ? <span className="c-warning">{t.flagged}</span> : <span className="c-muted">0</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

function TeamDetail({ feed, teams, team, now }: { feed: ReportFeed; teams: TeamRow[]; team: string; now: number }) {
  const idx = teams.findIndex((t) => t.robotNumber === team);
  const t = teams[idx];
  const prev = idx > 0 ? teams[idx - 1] : undefined;
  const next = idx >= 0 && idx < teams.length - 1 ? teams[idx + 1] : undefined;

  // [ and ] (or ← →) step through the rankings.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.closest("svg"))) return;
      if ((e.key === "[" || e.key === "ArrowLeft") && prev) navigate({ name: "teams", team: prev.robotNumber });
      if ((e.key === "]" || e.key === "ArrowRight") && next) navigate({ name: "teams", team: next.robotNumber });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prev, next]);

  const crumbs = (
    <>
      <a href={href({ name: "teams" })}>Teams</a>
      <Icon name="chevronRight" size={14} />
      <span>{team}</span>
    </>
  );

  if (!t) {
    return (
      <div className="page">
        <PageHeading title={`Team ${team}`} crumbs={crumbs} />
        {feed.loaded ? (
          <EmptyStateCard title="No reports for this team" body="Nobody has scouted this robot yet." />
        ) : (
          <Skeleton height={300} />
        )}
      </div>
    );
  }

  const issues = issueBreakdown(t.matches);
  const notes = [...t.matches].filter((m) => m.text.trim()).reverse();
  const scouts = new Set(t.matches.map((m) => m.scouterName)).size;

  return (
    <div className="page">
      <PageHeading
        title={`Team ${t.robotNumber}`}
        crumbs={crumbs}
        subtitle={`${pluralize(t.matches.length, "report")} from ${pluralize(scouts, "scout")} · last seen in M${t.lastMatch}`}
        trailing={
          <>
            <StatusPill text={`Rank ${t.rank} of ${teams.length}`} color="var(--accent)" />
            <SecondaryButton small href={href({ name: "scout", team: t.robotNumber })}>
              <Icon name="scout" size={14} /> Scout
            </SecondaryButton>
            <button
              type="button"
              className="icon-btn"
              disabled={!prev}
              title={prev ? `Previous: ${prev.robotNumber}  [` : undefined}
              aria-label="Previous team"
              onClick={() => prev && navigate({ name: "teams", team: prev.robotNumber })}
            >
              <Icon name="chevronLeft" />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={!next}
              title={next ? `Next: ${next.robotNumber}  ]` : undefined}
              aria-label="Next team"
              onClick={() => next && navigate({ name: "teams", team: next.robotNumber })}
            >
              <Icon name="chevronRight" />
            </button>
          </>
        }
      />

      <Tiles
        items={[
          { label: "Composite", value: formatScore(t.totalPerformance), note: `of ${formatScore(MAX_COMPOSITE)} possible`, accent: true },
          { label: "Avg auto", value: formatAverage(t.avgAuto), note: "1–5 rating" },
          { label: "Avg teleop", value: formatAverage(t.avgTeleop), note: "1–5 rating" },
          {
            label: "Consistency",
            value: t.matches.length > 1 ? `±${t.spread.toFixed(2)}` : "—",
            note: t.matches.length > 1 ? "spread of match composites" : "needs 2+ reports",
          },
          { label: "Issues", value: String(t.flagged), note: t.flagged ? `in ${pluralize(t.matches.length, "report")}` : "none reported" },
        ]}
      />

      <Card title="Ratings by match" subtitle="Hover or focus the chart and use ← → to read each match.">
        <div className="card-body">
          <RatingChart
            title={`Team ${t.robotNumber} auto and teleop ratings by match`}
            points={t.matches.map((m) => ({
              key: m.id,
              label: `M${m.matchNumber}`,
              auto: Number.isNaN(Number.parseFloat(m.autoPerformance)) ? null : Number.parseFloat(m.autoPerformance),
              teleop: Number.isNaN(Number.parseFloat(m.pointScoring)) ? null : Number.parseFloat(m.pointScoring),
              meta: m.scouterName,
            }))}
          />
        </div>
      </Card>

      <div className="grid-2">
        <Card title="Match history" subtitle="Every synced report for this robot">
          <ReportsTable reports={t.matches} lead="match" now={now} />
        </Card>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <Card title="Scout notes" subtitle={notes.length ? `${pluralize(notes.length, "note")}, newest first` : undefined}>
            {notes.length === 0 ? (
              <div className="empty-note">No notes yet.</div>
            ) : (
              notes.map((m) => (
                <div className="note" key={m.id}>
                  <div className="note-text">{m.text}</div>
                  <div className="note-meta">
                    M{m.matchNumber} · {m.scouterName}
                  </div>
                </div>
              ))
            )}
          </Card>
          <Card title="Issues" subtitle="Non-normal match status">
            {issues.length === 0 ? (
              <div className="empty-note">No issues reported.</div>
            ) : (
              issues.map((i) => (
                <div className="list-row" key={i.label}>
                  <Icon name="flag" size={14} />
                  <span className="list-main">{i.label}</span>
                  <span className="t-label-lg tabular">{i.count}</span>
                </div>
              ))
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
