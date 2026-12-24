import { useMemo, useState, type ReactNode } from "react";
import { AI_METRICS, aiValue, type AiMetric } from "../components/ai";
import { insightsHint } from "../components/insights";
import { Icon } from "../components/icons";
import { ColumnHelp } from "../components/columnHelp";
import { SeriesKey } from "../components/tables";
import { Card, Chip, EmptyStateCard, Filter, Meter, PageHeading, Skeleton } from "../components/ui";
import { href, navigate } from "../lib/router";
import {
  formatAverage,
  formatScore,
  MAX_COMPOSITE,
  pluralize,
  sortTeamRows,
  type TeamRow,
  type TeamSortKey,
} from "../lib/stats";
import { currentAi } from "../lib/teamdocs";
import type { AiStats, MatchScoutingMode } from "../lib/types";
import type { ReportFeed } from "../lib/useReports";
import { formatEpa } from "../lib/statbotics";
import { outsideStatus, teamName, useOutsideNumbers, type OutsideNumbers } from "../lib/useOfficial";
import { formatOverall, useRankBy, type RankBy } from "../lib/overall";
import { useAiOverall, useOverall } from "../lib/useOverall";
import { overallTitle, Team } from "./Team";

export function Teams({
  feed,
  teams,
  team,
  now,
  mode = "both",
}: {
  feed: ReportFeed;
  teams: TeamRow[];
  team?: string;
  now: number;
  mode?: MatchScoutingMode;
}) {
  const outside = useOutsideNumbers(feed);
  if (team !== undefined) return <Team feed={feed} teams={teams} team={team} now={now} mode={mode} outside={outside} />;
  return <TeamTable feed={feed} teams={teams} mode={mode} outside={outside} />;
}

/** A team by any part of its number, or of its name in any case. */
const isTeam = (team: string, name: string | undefined, query: string) => !query || team.includes(query) || !!name?.toLowerCase().includes(query.toLowerCase());

const TeamName = ({ name }: { name?: string }) => (name ? <span className="team-name t-body-sm c-muted">{name}</span> : null);

type SortKey = TeamSortKey | "epa" | "opr" | "place" | "overall" | "aiRank";

function useAiRanks(feed: ReportFeed) {
  const insights = feed.aiInsights[0];
  return useMemo(() => new Map(insights?.rankings.map((r) => [r.team, r])), [insights]);
}

function BoardNote({ feed, outside }: { feed: ReportFeed; outside: OutsideNumbers }) {
  if (!feed.loaded) return null;
  const insights = feed.aiInsights[0];
  const text = [
    ...outsideStatus(outside),
    // Off is a choice, and then nothing here mentions them.
    !insights ? (feed.settings?.aiInsights ? insightsHint(feed) : "") : insights.source === "baseline" ? "AI rank shows the computed baseline, without AI adjustments." : "",
  ].filter(Boolean).join(" ");
  return text ? <div className="t-body-sm c-muted" role="status" style={{ margin: "-4px 0 10px" }}>{text}</div> : null;
}

const columns: { key: SortKey; label: string; num?: boolean; hideSm?: boolean; series?: "auto" | "teleop"; title?: string }[] = [
  { key: "place", label: "#" },
  { key: "team", label: "Team" },
  {
    key: "overall",
    label: "Overall",
    num: true,
    title: "Out of 100: your scouting (half), Statbotics EPA and TBA OPR (a quarter each), each as a percentile at this event",
  },
  { key: "aiRank", label: "AI rank", num: true, title: "Hover for the reason or open a team for its analysis" },
  { key: "reports", label: "Reports", num: true, hideSm: true },
  { key: "auto", label: "Auto", num: true, hideSm: true, series: "auto" },
  { key: "teleop", label: "Teleop", num: true, hideSm: true, series: "teleop" },
  { key: "rank", label: "Composite" },
  { key: "epa", label: "EPA", num: true, title: "Statbotics' expected points added at this event" },
  { key: "opr", label: "OPR", num: true, title: "The Blue Alliance's offensive power rating at this event" },
  { key: "spread", label: "Consistency", num: true, hideSm: true, title: "Spread (standard deviation) of per-match composite. Lower is steadier." },
  { key: "flagged", label: "Flags", num: true, hideSm: true },
];

/** Without room for column headings there is nothing to tap, so sorting gets a list of its own. */
function BoardSort({ value, options, dir, onChange, onFlip }: { value: string; options: [string, string][]; dir: "asc" | "desc"; onChange: (key: string) => void; onFlip: () => void }) {
  return (
    <div className="board-sort">
      <label>
        Sort by{" "}
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="icon-btn" aria-label={dir === "asc" ? "Lowest first. Reverse" : "Highest first. Reverse"} onClick={onFlip}>
        {dir === "asc" ? "▲" : "▼"}
      </button>
    </div>
  );
}

/** Sensible first direction per column: high-is-good columns start descending. */
const firstDir: Record<SortKey, "asc" | "desc"> = {
  place: "asc",
  aiRank: "asc",
  overall: "desc",
  epa: "desc",
  opr: "desc",
  rank: "asc",
  team: "asc",
  reports: "desc",
  auto: "desc",
  teleop: "desc",
  spread: "asc",
  flagged: "desc",
};

function TeamTable({ feed, teams, mode, outside }: { feed: ReportFeed; teams: TeamRow[]; mode: MatchScoutingMode; outside: OutsideNumbers }) {
  const ai = useMemo(() => currentAi(feed.ai), [feed.ai]);
  const [picked, setPicked] = useState<"people" | "ai" | null>(null);
  const hasAi = ai.byTeam.size > 0;
  const view = mode === "ai" ? "ai" : !hasAi ? "people" : (picked ?? (teams.length ? "people" : "ai"));
  const toggle = hasAi && mode !== "ai" ? (
    <div className="seg" role="group" aria-label="Board">
      <button type="button" aria-pressed={view === "people"} onClick={() => setPicked("people")}>
        People
      </button>
      <button type="button" aria-pressed={view === "ai"} onClick={() => setPicked("ai")}>
        AI
      </button>
    </div>
  ) : undefined;
  if (mode === "ai" && !hasAi) {
    return (
      <div className="page">
        <PageHeading title="Teams" />
        <BoardNote feed={feed} outside={outside} />
        {feed.loaded ? <EmptyStateCard title="Waiting for Parallax" body="Team rankings appear after the first AI results sync." /> : <Skeleton height={300} />}
      </div>
    );
  }
  if (view === "ai") return <AiBoard feed={feed} ai={[...ai.byTeam.values()]} event={ai.event} toggle={toggle} outside={outside} />;
  return <PeopleBoard feed={feed} teams={teams} toggle={toggle} outside={outside} />;
}

function PeopleBoard({ feed, teams, toggle, outside }: { feed: ReportFeed; teams: TeamRow[]; toggle?: ReactNode; outside: OutsideNumbers }) {
  const ranks = useAiRanks(feed);
  const [query, setQuery] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [minReports, setMinReports] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc"; col: string }>({ key: "place", dir: "asc", col: "#" });
  const [rankBy, setRankBy] = useRankBy();
  const epa = outside.epa.status === "ok" ? outside.epa.data : null;
  const standings = outside.standings.status === "ok" ? outside.standings.data : null;
  const overall = useOverall(feed, teams, outside);
  const place = (t: TeamRow) => (rankBy === "overall" ? (overall.get(t.robotNumber)?.rank ?? t.rank) : t.rank);
  const boardValue = (key: "epa" | "opr" | "overall" | "aiRank", team: string) => {
    if (key === "aiRank") return ranks.get(team)?.rank ?? null;
    return (key === "epa" ? epa?.get(team)?.total : key === "opr" ? standings?.get(team)?.opr?.opr : overall.get(team)?.score) ?? null;
  };

  // Composite sorts by its rank, where 1 is the highest score, so what's on screen runs the other way.
  const direction = sort.key !== "rank" ? sort.dir : sort.dir === "asc" ? "desc" : "asc";
  const shown = columns.filter((c) => c.key !== "aiRank" || ranks.size > 0);
  const rows = useMemo(() => {
    const q = query.trim();
    const filtered = teams.filter(
      (t) => isTeam(t.robotNumber, teamName(outside, t.robotNumber), q) && (!flaggedOnly || t.flagged > 0) && (!minReports || t.games >= 3),
    );
    if (sort.key === "place") return [...filtered].sort((a, b) => (sort.dir === "asc" ? place(a) - place(b) : place(b) - place(a)));
    if (sort.key !== "epa" && sort.key !== "opr" && sort.key !== "overall" && sort.key !== "aiRank") return sortTeamRows(filtered, sort.key, sort.dir);
    const key = sort.key;
    // Missing values go last either way.
    return [...filtered].sort((a, b) => {
      const va = boardValue(key, a.robotNumber);
      const vb = boardValue(key, b.robotNumber);
      if (va === null || vb === null) return va === vb ? a.rank - b.rank : va === null ? 1 : -1;
      return (sort.dir === "asc" ? va - vb : vb - va) || a.rank - b.rank;
    });
  }, [teams, query, flaggedOnly, minReports, sort, epa, standings, overall, rankBy, ranks, outside]);

  const toggleSort = (key: SortKey, col: string) =>
    setSort((s) => (s.col === col ? { key, col, dir: s.dir === "asc" ? "desc" : "asc" } : { key, col, dir: firstDir[key] }));

  return (
    <div className="page">
      <PageHeading
        title="Teams"
        subtitle={
          feed.loaded
            ? rankBy === "overall"
              ? `${pluralize(teams.length, "team")} ranked overall: your scouting composite, Statbotics EPA and TBA OPR together (${outsideNote(outside)}).`
              : `${pluralize(teams.length, "team")} ranked by composite: (avg auto × 0.75 + avg teleop) ÷ 2, the same formula the tablets use.`
            : "Loading reports…"
        }
        trailing={
          <div className="toolbar">
            <RankByToggle value={rankBy} onChange={setRankBy} />
            {toggle}
          </div>
        }
      />
      <div className="toolbar">
        <Filter value={query} onChange={setQuery} placeholder="Filter by team number or name" />
        <Chip pressed={flaggedOnly} onClick={() => setFlaggedOnly((v) => !v)}>
          <Icon name="flag" size={14} /> Has issues
        </Chip>
        <Chip pressed={minReports} onClick={() => setMinReports((v) => !v)}>
          3+ matches
        </Chip>
        <span className="toolbar-spacer" />
        <span className="t-body-sm c-muted">
          {rows.length === teams.length ? pluralize(teams.length, "team") : `${rows.length} of ${teams.length} teams`}
        </span>
      </div>

      <BoardNote feed={feed} outside={outside} />
      {!feed.loaded ? (
        <Skeleton height={360} />
      ) : teams.length === 0 ? (
        <EmptyStateCard title="No teams yet" body="Rankings fill in automatically as tablets sync match reports." />
      ) : rows.length === 0 ? (
        <EmptyStateCard title="No teams match" body="Clear the filters to see every team." />
      ) : (
        <>
        <ColumnHelp
          items={[
            ["Overall", "Out of 100: your scouting (half), Statbotics EPA and TBA OPR (a quarter each), each as a percentile at this event."],
            ...(ranks.size > 0 ? [["AI rank", "Parallax's ranking. Open a team for its reasons."] as [string, string]] : []),
            ["Reports", "Match reports from your scouts."],
            ["Auto and Teleop", "Your scouts' average ratings, out of 5."],
            ["Composite", "(avg auto × 0.75 + avg teleop) ÷ 2, the same on tablets."],
            ["EPA", "Statbotics' expected points added at this event."],
            ["OPR", "The Blue Alliance's offensive power rating at this event."],
            ["Consistency", "Spread of per-match composite. Lower is steadier."],
            ["Flags", "Matches where a scout reported a breakdown, a lost connection or a tip-over."],
          ]}
        />
        <div className="board-wrap">
        <BoardSort
          value={sort.key}
          options={shown.map((c) => [c.key, c.key === "place" ? "Rank" : c.label])}
          dir={direction}
          onChange={(key) => {
            const c = shown.find((x) => x.key === key)!;
            setSort({ key: c.key, col: c.label, dir: firstDir[c.key] });
          }}
          onFlip={() => toggleSort(sort.key, sort.col)}
        />
        <Card flush>
          <div className="table-wrap">
            <table className="data board">
              <thead>
                <tr>
                  {shown.map((c) => {
                    const active = sort.col === c.label;
                    return (
                      <th
                        key={c.label}
                        className={`${c.num ? "num" : ""} ${c.hideSm ? "hide-sm" : ""}`}
                        aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : undefined}
                        title={c.title}
                      >
                        <button type="button" className="sort-btn" onClick={() => toggleSort(c.key, c.label)}>
                          {c.series && <SeriesKey series={c.series} />}
                          {c.label}
                          <span className="sort-arrow" aria-hidden="true">
                            {active ? (direction === "asc" ? "▲" : "▼") : ""}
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
                      <span className={`rank tabular ${place(t) <= 3 ? "top" : ""}`}>{String(place(t)).padStart(2, "0")}</span>
                    </td>
                    <td>
                      <a className="team-num" href={href({ name: "teams", team: t.robotNumber })} onClick={(e) => e.stopPropagation()}>
                        {t.robotNumber}
                      </a>
                      <TeamName name={teamName(outside, t.robotNumber)} />
                    </td>
                    <td className="num main" data-label="Overall" title={overallTitle(overall.get(t.robotNumber))}>
                      {formatOverall(overall.get(t.robotNumber))}
                    </td>
                    {ranks.size > 0 && <td className="num" data-label="AI rank" title={ranks.get(t.robotNumber)?.reason}>{ranks.get(t.robotNumber)?.rank ?? "—"}</td>}
                    <td className="num hide-sm c-muted" data-label="Reports">{t.matches.length}</td>
                    <td className="num" data-label="Auto">{formatAverage(t.avgAuto)}</td>
                    <td className="num" data-label="Teleop">{formatAverage(t.avgTeleop)}</td>
                    <td className="board-composite" data-label="Composite">
                      <Meter value={t.totalPerformance} max={MAX_COMPOSITE} label={formatScore(t.totalPerformance)} />
                    </td>
                    <td className="num c-silver" data-label="EPA" title={outside.epa.status === "error" ? "Statbotics unavailable" : undefined}>
                      {formatEpa(epa?.get(t.robotNumber)?.total)}
                    </td>
                    <td className="num c-silver" data-label="OPR">{formatEpa(standings?.get(t.robotNumber)?.opr?.opr)}</td>
                    <td className="num hide-sm c-silver" data-label="Consistency">{t.games > 1 ? `±${t.spread.toFixed(2)}` : "—"}</td>
                    <td className={`num ${t.flagged > 0 ? "" : "hide-sm"}`} data-label="Flags">{t.flagged > 0 ? <span className="c-warning">{t.flagged}</span> : <span className="c-muted">0</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        </div>
        </>
      )}
    </div>
  );
}

/** Which outside numbers are in the overall ranking right now. */
function outsideNote(outside: OutsideNumbers): string {
  const opr = outside.standings.status === "ok" && [...outside.standings.data.values()].some((x) => x.opr?.opr != null);
  const have = [outside.epa.status === "ok" && outside.epa.data.size > 0 && "EPA", opr && "OPR"].filter(Boolean);
  if (have.length === 2) return "half scouting, a quarter each";
  if (have.length === 1) return `${have[0]} only so far; the rest isn't available`;
  return "neither is available yet, so it's your scouting alone";
}

function RankByToggle({ value, onChange }: { value: RankBy; onChange: (r: RankBy) => void }) {
  return (
    <div className="seg" role="group" aria-label="Rank by">
      <button type="button" aria-pressed={value === "overall"} onClick={() => onChange("overall")} title="Scouting, EPA and OPR together">
        Overall
      </button>
      <button type="button" aria-pressed={value === "scouting"} onClick={() => onChange("scouting")} title="Your scouting composite alone, as the tablets rank">
        Scouting only
      </button>
    </div>
  );
}

const SMALL_HIDDEN = new Set<string>(["cycleS", "movingFrac", "autoRoutines", "coverage", "cyclesAuto"]);

/** The board built from Parallax's numbers instead of scouts' ratings. */
type AiSortKey = AiMetric["key"] | "aiRank" | "team" | "overall" | "epa" | "opr";

function AiBoard({
  feed,
  ai,
  event,
  toggle,
  outside,
}: {
  feed: ReportFeed;
  ai: AiStats[];
  event: string | null;
  toggle?: ReactNode;
  outside: OutsideNumbers;
}) {
  const ranks = useAiRanks(feed);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: AiSortKey; dir: "asc" | "desc" }>({ key: "overall", dir: "desc" });
  const metrics = useMemo(() => AI_METRICS.filter((m) => ai.some((a) => aiValue(a, m.key) !== null)), [ai]);
  const epa = outside.epa.status === "ok" ? outside.epa.data : null;
  const standings = outside.standings.status === "ok" ? outside.standings.data : null;
  // Overall here weighs Parallax's teleop cycles (in place of people's ratings) with EPA and OPR.
  const overall = useAiOverall(feed, ai, outside);
  const rows = useMemo(() => {
    const q = query.trim();
    const value = (a: AiStats) => {
      if (sort.key === "team") return Number(a.team);
      if (sort.key === "overall") return overall.get(a.team)?.score ?? null;
      if (sort.key === "aiRank") return ranks.get(a.team)?.rank ?? null;
      if (sort.key === "epa") return epa?.get(a.team)?.total ?? null;
      if (sort.key === "opr") return standings?.get(a.team)?.opr?.opr ?? null;
      return aiValue(a, sort.key);
    };
    return ai
      .filter((a) => isTeam(a.team, teamName(outside, a.team), q))
      .sort((a, b) => {
        const va = value(a);
        const vb = value(b);
        if (va === null || vb === null) return va === vb ? Number(a.team) - Number(b.team) : va === null ? 1 : -1;
        return (sort.dir === "asc" ? va - vb : vb - va) || Number(a.team) - Number(b.team);
      });
  }, [ai, query, sort, overall, epa, standings, ranks, outside]);
  const sortedBy =
    sort.key === "team"
      ? "team number"
      : sort.key === "overall"
        ? "overall (teleop cycles, EPA and OPR)"
        : sort.key === "epa" || sort.key === "opr"
          ? sort.key.toUpperCase()
          : sort.key === "aiRank" ? "AI rank" : (AI_METRICS.find((m) => m.key === sort.key)?.label.toLowerCase() ?? "");
  const toggleSort = (key: AiSortKey, better: "high" | "low") =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "team" || better === "low" ? "asc" : "desc" }));
  const header = (key: AiSortKey, label: string, better: "high" | "low", extra = "", title?: string) => {
    const active = sort.key === key;
    return (
      <th key={key} className={extra} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined} title={title}>
        <button type="button" className="sort-btn" onClick={() => toggleSort(key, better)}>
          {label}
          <span className="sort-arrow" aria-hidden="true">
            {active ? (sort.dir === "asc" ? "▲" : "▼") : ""}
          </span>
        </button>
      </th>
    );
  };

  return (
    <div className="page">
      <PageHeading
        title="Teams"
        subtitle={`${pluralize(ai.length, "team")} from Parallax${event ? ` at ${event}` : ""}, sorted by ${sortedBy}.`}
        trailing={toggle}
      />
      <div className="toolbar">
        <Filter value={query} onChange={setQuery} placeholder="Filter by team number or name" />
        <span className="toolbar-spacer" />
        <span className="t-body-sm c-muted">{rows.length === ai.length ? pluralize(ai.length, "team") : `${rows.length} of ${ai.length} teams`}</span>
      </div>
      <BoardNote feed={feed} outside={outside} />
      {!feed.loaded ? (
        <Skeleton height={360} />
      ) : rows.length === 0 ? (
        <EmptyStateCard title="No teams match" body="Clear the filter to see every team." />
      ) : (
        <div className="board-wrap">
        <BoardSort
          value={sort.key}
          options={[["team", "Team"], ["overall", "Overall"], ...(ranks.size ? [["aiRank", "AI rank"] as [string, string]] : []), ["epa", "EPA"], ["opr", "OPR"], ...metrics.map((m): [string, string] => [m.key, m.label])]}
          dir={sort.dir}
          onChange={(key) => setSort({ key: key as AiSortKey, dir: key === "team" || key === "aiRank" || metrics.find((m) => m.key === key)?.better === "low" ? "asc" : "desc" })}
          onFlip={() => setSort((s) => ({ ...s, dir: s.dir === "asc" ? "desc" : "asc" }))}
        />
        <Card flush>
          <div className="table-wrap">
            <table className="data board">
              <thead>
                <tr>
                  <th>#</th>
                  {header("team", "Team", "low")}
                  {header("overall", "Overall", "high", "num", "Out of 100: Parallax's teleop cycles (half), Statbotics EPA and TBA OPR (a quarter each), as percentiles at this event")}
                  {ranks.size > 0 && header("aiRank", "AI rank", "low", "num", "Hover for the reason or open a team for its analysis")}
                  {header("epa", "EPA", "high", "num", "Statbotics' expected points added at this event")}
                  {header("opr", "OPR", "high", "num", "The Blue Alliance's offensive power rating at this event")}
                  <th className="num hide-sm">Matches</th>
                  {metrics.map((m) => header(m.key, m.short, m.better, `num ${SMALL_HIDDEN.has(m.key) ? "hide-sm" : ""}`, `${m.label}: ${m.hint}`))}
                </tr>
              </thead>
              <tbody>
                {rows.map((a, i) => (
                  <tr key={a.team} className="clickable" onClick={() => navigate({ name: "teams", team: a.team })}>
                    <td>
                      <span className={`rank tabular ${i < 3 && sort.key !== "team" ? "top" : ""}`}>{String(i + 1).padStart(2, "0")}</span>
                    </td>
                    <td>
                      <a className="team-num" href={href({ name: "teams", team: a.team })} onClick={(e) => e.stopPropagation()}>
                        {a.team}
                      </a>
                      <TeamName name={teamName(outside, a.team)} />
                      {a.summary.lowData && (
                        <span className="t-body-sm c-muted" title="Few matches tracked well enough to count">
                          {" "}
                          · few matches
                        </span>
                      )}
                    </td>
                    <td className="num main" data-label="Overall" title={overallTitle(overall.get(a.team))}>
                      {formatOverall(overall.get(a.team))}
                    </td>
                    {ranks.size > 0 && <td className="num" data-label="AI rank" title={ranks.get(a.team)?.reason}>{ranks.get(a.team)?.rank ?? "—"}</td>}
                    <td className="num c-silver" data-label="EPA">{formatEpa(epa?.get(a.team)?.total)}</td>
                    <td className="num c-silver" data-label="OPR">{formatEpa(standings?.get(a.team)?.opr?.opr)}</td>
                    <td className="num hide-sm c-muted" data-label="Matches">{aiValue(a, "matches") ?? a.matches.length}</td>
                    {metrics.map((m) => {
                      const v = aiValue(a, m.key);
                      return (
                        <td key={m.key} data-label={m.short} className={`num ${SMALL_HIDDEN.has(m.key) ? "hide-sm" : ""} ${sort.key === m.key ? "" : "c-silver"}`}>
                          {v === null ? "—" : m.format(v)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        </div>
      )}
    </div>
  );
}
