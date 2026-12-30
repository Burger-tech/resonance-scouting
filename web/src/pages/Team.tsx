import { useEffect, useMemo, useState, type PointerEvent, type ReactNode } from "react";
import { AI_METRICS, AiFacts, AiMatchTable, aiValue, AutoMap, AutoRoutines, DriveHeatmap, PitFacts, TypicalPaths } from "../components/ai";
import { Icon } from "../components/icons";
import { InsightsCredit, insightsHint } from "../components/insights";
import { TbaNotice } from "../components/official";
import { IssuePill } from "../components/tables";
import { EmptyStateCard, SecondaryButton, Skeleton, TextAction } from "../components/ui";
import { summarizeAnswers } from "../lib/answers";
import { roster } from "../lib/events";
import { eventMeasures, formatOverall, useRankBy, type Overall } from "../lib/overall";
import { href, navigate } from "../lib/router";
import { LEGACY_DEFENSE } from "../lib/scout";
import { ordinal, standing, type Mark, type Standing } from "../lib/standing";
import { formatEpa } from "../lib/statbotics";
import { answerAverages, formatAverage, formatReportTime, formatScore, isFlagged, issueBreakdown, MAX_COMPOSITE, pluralize, type TeamRow } from "../lib/stats";
import { currentAi, latestPits, matchName } from "../lib/teamdocs";
import type { AiMatchPaths, AiStats, MatchReport, MatchScoutingMode } from "../lib/types";
import { teamName, type OutsideNumbers } from "../lib/useOfficial";
import { useAiOverall, useOverall } from "../lib/useOverall";
import type { ReportFeed } from "../lib/useReports";
import { RobotPhoto } from "../components/photo";

const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}`);
export const overallTitle = (o: Overall | undefined) =>
  o ? `Scouting ${pct(o.parts.scouting)} · EPA ${pct(o.parts.epa)} · OPR ${pct(o.parts.opr)} (percentiles at this event)` : undefined;

/** Shown among the comparisons, so the video section's list leaves them out. */
const COMPARED = ["cyclesTeleop", "cycleS"] as const;

/** One team: who they are and their robot, how they compare, then each match and what the video shows. */
export function Team({
  feed,
  teams,
  team,
  now,
  mode,
  outside,
}: {
  feed: ReportFeed;
  teams: TeamRow[];
  team: string;
  now: number;
  mode: MatchScoutingMode;
  outside: OutsideNumbers;
}) {
  const allAi = useMemo(() => [...currentAi(feed.ai).byTeam.values()], [feed.ai]);
  const ai = allAi.find((a) => a.team === team);
  const paths = useMemo(
    () => (ai ? feed.aiMatches.filter((m) => m.event === ai.event && m.robots.some((r) => r.team === team)) : []),
    [feed.aiMatches, ai, team],
  );
  const pit = useMemo(() => latestPits(feed.pits).get(team), [feed.pits, team]);
  const [rankBy] = useRankBy();
  const byPeople = useOverall(feed, teams, outside);
  const byAi = useAiOverall(feed, allAi, outside);
  // Without scouts' reports the board ranks by Parallax's numbers, and so does this page.
  const fromAi = mode === "ai" || teams.length === 0;
  const overall = fromAi ? byAi : byPeople;
  // Stepping through teams follows the ranking the board shows.
  const order = useMemo(() => {
    const listed = fromAi ? allAi.map((a) => a.team) : teams.map((t) => t.robotNumber);
    if (!fromAi && rankBy === "scouting") return listed;
    const place = (t: string) => overall.get(t)?.rank ?? Infinity;
    return [...listed].sort((a, b) => place(a) - place(b));
  }, [fromAi, allAi, teams, overall, rankBy]);
  const idx = order.indexOf(team);
  const prev = idx > 0 ? order[idx - 1] : undefined;
  const next = idx >= 0 ? order[idx + 1] : undefined;
  const t = teams.find((x) => x.robotNumber === team);
  const mine = overall.get(team);
  const name = teamName(outside, team);
  const official = outside.standings.status === "ok" ? outside.standings.data.get(team)?.rank : undefined;

  // [ and ] (or ← →) step through the rankings.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      // Alt+← and ⌘+[ are the browser's Back. Many keyboards type brackets with AltGr or Option, so those still count.
      if (e.metaKey || ((e.altKey || e.ctrlKey || e.shiftKey) && e.key.startsWith("Arrow"))) return;
      if (el && (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.closest("svg"))) return;
      if ((e.key === "[" || e.key === "ArrowLeft") && prev) navigate({ name: "teams", team: prev });
      if ((e.key === "]" || e.key === "ArrowRight") && next) navigate({ name: "teams", team: next });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prev, next]);

  const step = (to: string | undefined, label: string, key: string, icon: "chevronLeft" | "chevronRight") => (
    <button
      type="button"
      className="icon-btn"
      disabled={!to}
      title={to ? `${label}: ${to}  ${key}` : undefined}
      aria-label={`${label} team`}
      onClick={() => to && navigate({ name: "teams", team: to })}
    >
      <Icon name={icon} />
    </button>
  );
  const insight = feed.aiInsights[0]?.rankings.find((r) => r.team === team);
  const known = !!t || !!ai || !!pit || !!insight;
  const place = rankBy === "scouting" && !fromAi ? t && { rank: t.rank, of: teams.length, by: "by scouting alone" } : mine && { rank: mine.rank, of: order.length, by: "overall" };
  const alsoRanked = [
    place?.by === "overall" && mine?.score != null && `Scores ${formatOverall(mine)} out of 100`,
    place?.by === "overall" && !fromAi && t && `${ordinal(t.rank)} by scouting alone`,
    official && `${ordinal(official.rank)} in the official rankings${official.wins !== null ? `, ${official.wins}-${official.losses ?? 0}-${official.ties ?? 0}` : ""}`,
  ].filter(Boolean);

  return (
    <div className="page team-page">
      <div className="team-top">
        <div className="crumbs t-label">
          <a href={href({ name: "teams" })}>Teams</a>
          <Icon name="chevronRight" size={14} />
          <span>{team}</span>
        </div>
        {mode !== "ai" && (
          <SecondaryButton small href={href({ name: "scout", team })}>
            <Icon name="scout" size={14} /> Scout
          </SecondaryButton>
        )}
        {step(prev, "Previous", "[", "chevronLeft")}
        {step(next, "Next", "]", "chevronRight")}
      </div>

      <div className="team-profile">
        <div className="team-card">
          <header>
            {pit?.photo && <RobotPhoto src={pit.photo} alt={`Team ${team}'s robot`} />}
            <h1>
              <span className="sr-only">Team </span>
              {team}
            </h1>
            {name && <p className="team-card-name">{name}</p>}
            {place && (
              <p className="team-place" title={place.by === "overall" ? overallTitle(mine) : undefined}>
                <b>{ordinal(place.rank)}</b> of {place.of} {place.by}
              </p>
            )}
            {alsoRanked.map((line) => (
              <p className="c-muted" key={String(line)}>
                {line}
              </p>
            ))}
          </header>
          {(known || feed.loaded) && (
            <section>
              <h2>
                The robot
                <TextAction href={href({ name: "pit", team })}>{pit ? "Update" : "Scout their pit"}</TextAction>
              </h2>
              {pit ? <PitFacts pit={pit} now={now} photo={false} /> : <p className="c-muted">Nobody has visited this team&apos;s pit yet.</p>}
            </section>
          )}
          {t && <Problems reports={t.matches} />}
          {t && <Questions reports={t.matches} feed={feed} />}
        </div>

        <div className="team-main">
          {!feed.loaded ? (
            <Skeleton height={300} />
          ) : (
            <>
              <Compared feed={feed} teams={teams} team={team} allAi={allAi} outside={outside} row={t} />
              <Analysis feed={feed} team={team} />
              {!known && <EmptyStateCard title="No reports for this team" body="Nobody has scouted this robot yet." />}
              {t ? (
                <Matches reports={t.matches} games={t.games} now={now} />
              ) : (
                known &&
                mode !== "ai" && (
                  <section>
                    <h2>Match by match</h2>
                    <p className="c-muted">No match reports from scouts yet.</p>
                  </section>
                )
              )}
            </>
          )}
        </div>
      </div>

      {ai && <Video ai={ai} paths={paths} open={fromAi} />}
    </div>
  );
}

/** One measure against every other team: this team's number, its place, and where everyone stands. */
function Strip({ label, hint, s, format, team }: { label: string; hint: string; s: Standing; format: (v: number) => string; team: string }) {
  const [over, setOver] = useState<Mark | null>(null);
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / Math.max(1, box.width);
    setOver(s.marks.reduce((best, m) => (Math.abs(m.at - x) < Math.abs(best.at - x) ? m : best)));
  };
  return (
    <li className="strip-row">
      <span className="strip-label">
        {label} <span>{hint}</span>
      </span>
      <b className="tabular">{format(s.value)}</b>
      {/* The number and place beside it say the same in words. */}
      <div className="strip" aria-hidden="true" onPointerMove={point} onPointerDown={point} onPointerLeave={() => setOver(null)}>
        {s.of > 1 && s.marks.map((m) => <i key={m.team} className={m.team === team ? "own" : m === over ? "over" : undefined} style={{ left: `${m.at * 100}%` }} />)}
        {over && (
          <span className="strip-tip" style={{ left: `${over.at * 100}%`, translate: `${-over.at * 100}%` }}>
            <b>{over.team}</b> {format(over.value)}
          </span>
        )}
      </div>
      <span className="strip-place">
        {ordinal(s.rank)} <span>of {s.of}</span>
      </span>
    </li>
  );
}

function Compared({
  feed,
  teams,
  team,
  allAi,
  outside,
  row,
}: {
  feed: ReportFeed;
  teams: TeamRow[];
  team: string;
  allAi: AiStats[];
  outside: OutsideNumbers;
  row: TeamRow | undefined;
}) {
  const epas = outside.epa.status === "ok" ? outside.epa.data : null;
  const standings = outside.standings.status === "ok" ? outside.standings.data : null;
  const strips = useMemo(() => {
    const rated = (get: (t: TeamRow) => number) => new Map(teams.filter((t) => get(t) > 0).map((t) => [t.robotNumber, get(t)]));
    const { epa, opr } = eventMeasures(epas, standings, roster(feed));
    const metrics = AI_METRICS.filter((m) => (COMPARED as readonly string[]).includes(m.key));
    return [
      { label: "Auto", hint: "Scouts' rating, out of 5", format: formatAverage, s: standing(rated((t) => t.avgAuto), team) },
      { label: "Teleop", hint: "Scouts' rating, out of 5", format: formatAverage, s: standing(rated((t) => t.avgTeleop), team) },
      { label: "EPA", hint: epas?.get(team)?.scope === "season" ? "Points added, this season" : "Points added, from Statbotics", format: formatEpa, s: epa && standing(epa, team) },
      { label: "OPR", hint: "Points added, from TBA", format: formatEpa, s: opr && standing(opr, team) },
      ...metrics.map((m) => ({
        label: m.label,
        hint: m.hint,
        format: m.format,
        s: standing(new Map(allAi.flatMap((a) => (aiValue(a, m.key) === null ? [] : [[a.team, aiValue(a, m.key)!] as const]))), team, m.better),
      })),
    ].flatMap(({ s, ...m }) => (s ? [{ ...m, s }] : []));
  }, [feed, teams, team, allAi, epas, standings]);

  const e = epas?.get(team);
  const ccwm = standings?.get(team)?.opr?.ccwm;
  const more: [string, string, string][] = [
    ...(row
      ? ([
          ["Composite", `${formatScore(row.totalPerformance)} of ${formatScore(MAX_COMPOSITE)}`, "Auto and teleop ratings together"],
          ["Consistency", row.games > 1 ? `±${row.spread.toFixed(2)}` : "—", row.games > 1 ? "How far its composite swings between matches" : "Needs two matches"],
        ] as [string, string, string][])
      : []),
    ...(["auto", "teleop", "endgame"] as const).flatMap((k): [string, string, string][] => (e?.[k] == null ? [] : [[`${k[0]!.toUpperCase()}${k.slice(1)} EPA`, formatEpa(e[k]), "Points added, from Statbotics"]])),
    ...(ccwm != null ? [["CCWM", ccwm.toFixed(1), "Winning margin added, from The Blue Alliance"] as [string, string, string]] : []),
  ];
  const loading = outside.epa.status === "loading" || outside.standings.status === "loading";
  const failed = outside.epa.status === "error";
  const compares = strips.some((x) => x.s.of > 1);
  if (!strips.length && !more.length && !loading && !failed && !outside.event) return null;

  return (
    <section>
      {strips.length > 0 && (
        <>
          <h2>Compared with the other teams</h2>
          {compares && <p className="c-muted">Each line is a team here, better to the right. Team {team} is the tall one.</p>}
          <ul className="strips">
            {strips.map((x) => (
              <Strip key={x.label} {...x} team={team} />
            ))}
          </ul>
        </>
      )}
      {loading && <p className="c-muted">Loading EPA and OPR…</p>}
      {failed && <p className="c-muted">Statbotics is unavailable, so there&apos;s no EPA.</p>}
      {more.length > 0 && (
        <details className="team-more">
          <summary>More numbers</summary>
          <dl>
            {more.map(([k, v, hint]) => (
              <div key={k}>
                <dt>
                  {k} <span>{hint}</span>
                </dt>
                <dd className="tabular">{v}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {outside.event && <TbaNotice access={outside.access} state={outside.standings} />}
    </section>
  );
}

function Analysis({ feed, team }: { feed: ReportFeed; team: string }) {
  const data = feed.aiInsights[0];
  const entry = data?.rankings.find((r) => r.team === team);
  // Nothing to say about a team the analysis left out, or with insights off.
  if (data ? !entry : !feed.settings?.aiInsights) return null;
  return (
    <section>
      <h2>AI analysis</h2>
      {data && entry ? (
        <>
          <p className="team-reason">{entry.reason || "No reason supplied."}</p>
          <p>
            AI rank #{entry.rank} <span className="c-muted">Baseline rank #{entry.baselineRank}</span>
          </p>
          <InsightsCredit data={data} />
        </>
      ) : (
        <p className="c-muted">{insightsHint(feed)}</p>
      )}
    </section>
  );
}

function Problems({ reports }: { reports: MatchReport[] }) {
  const issues = issueBreakdown(reports);
  return (
    <section>
      <h2>Problems</h2>
      {issues.length === 0 ? (
        <p className="c-muted">None in {pluralize(reports.length, "report")}.</p>
      ) : (
        <ul className="team-problems">
          {issues.map((i) => (
            <li key={i.label}>
              <Icon name="flag" size={14} />
              <span>{i.label}</span>
              <span className="c-muted tabular">
                {i.count} of {pluralize(reports.length, "report")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The event's own questions: averages per match, how often, the usual choice and the latest text. */
function Questions({ reports, feed }: { reports: MatchReport[]; feed: ReportFeed }) {
  const fields = feed.plan?.fields ?? [];
  const averages = answerAverages(reports, fields);
  const answered = summarizeAnswers(reports, fields);
  if (!averages.length && !answered.length) return null;
  return (
    <section>
      <h2>Your questions</h2>
      <dl>
        {averages.map((a) => (
          <div key={a.label}>
            <dt>
              {a.label}{" "}
              <span>
                Average of {pluralize(a.games, "match", "matches")}
                {a.games > 1 && `, ${formatAverage(a.min)} to ${formatAverage(a.max)}`}
              </span>
            </dt>
            <dd className="tabular">{formatAverage(a.average)}</dd>
          </div>
        ))}
        {answered.map((a) => (
          <div key={a.label}>
            <dt>
              {a.label} <span>{a.detail}</span>
            </dt>
            <dd>{a.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** A 1–5 rating as its number and five blocks, so a column of them reads as a trend. */
function Rating({ value }: { value: string }) {
  const n = Number.parseFloat(value);
  if (Number.isNaN(n)) return <span className="c-muted">—</span>;
  return (
    <span className="blocks">
      <b className="tabular">{value}</b>
      <span aria-hidden="true">
        {[1, 2, 3, 4, 5].map((i) => (
          <i key={i} className={i <= Math.round(n) ? "on" : undefined} />
        ))}
      </span>
    </span>
  );
}

/** Every report, newest first: ratings, what went wrong and what the scout wrote, in one place. */
function Matches({ reports, games, now }: { reports: MatchReport[]; games: number; now: number }) {
  const scouts = new Set(reports.map((r) => r.scouterName)).size;
  return (
    <section>
      <h2>Match by match</h2>
      <p className="c-muted">
        {pluralize(reports.length, "report")} across {pluralize(games, "match", "matches")} from {pluralize(scouts, "scout")}, newest first
      </p>
      <table className="team-matches">
        <thead>
          <tr>
            <th>Match</th>
            <th>Auto</th>
            <th>Teleop</th>
            <th>What the scout saw</th>
          </tr>
        </thead>
        <tbody>
          {[...reports].reverse().map((r) => {
            const answers = Object.entries(r.answers ?? {}).filter(([, v]) => v);
            return (
              <tr key={r.id} onClick={() => navigate({ name: "matches", match: r.matchNumber })}>
                <td>
                  <a href={href({ name: "matches", match: r.matchNumber })} onClick={(e) => e.stopPropagation()}>
                    {matchName(r.matchNumber)}
                  </a>
                </td>
                <td data-label="Auto">
                  <Rating value={r.autoPerformance} />
                </td>
                <td data-label="Teleop">
                  <Rating value={r.pointScoring} />
                </td>
                <td>
                  {(isFlagged(r) || r.defense || r.special === LEGACY_DEFENSE) && (
                    <span className="team-flags">
                      <IssuePill report={r} />
                    </span>
                  )}
                  {r.text.trim() && <p>{r.text}</p>}
                  {answers.length > 0 && <p className="c-silver">{answers.map(([k, v]) => `${k}: ${v}`).join(", ")}</p>}
                  <p className="c-muted">
                    {r.scouterName || "Unknown scout"}, {formatReportTime(r.timestamp, now)}
                  </p>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** What Parallax saw: one field to look at at a time, with the numbers beside it. */
function Video({ ai, paths, open }: { ai: AiStats; paths: AiMatchPaths[]; open: boolean }) {
  const ranAutos = paths.some((m) => m.robots.some((r) => r.team === ai.team && r.pieces.some((p) => p.auto)));
  const views: { id: string; label: string; body: ReactNode }[] = [
    ...(ranAutos || ai.routines.length
      ? [
          {
            id: "autos",
            label: "Autos",
            body: (
              <>
                {ranAutos && <AutoMap team={ai.team} paths={paths} field={ai.field} />}
                {ai.routines.length > 0 && (
                  <>
                    <h3>Auto routines</h3>
                    <AutoRoutines ai={ai} />
                  </>
                )}
              </>
            ),
          },
        ]
      : []),
    ...(ai.heatmap ? [{ id: "drives", label: "Where it drives", body: <DriveHeatmap ai={ai} /> }] : []),
    ...(paths.length ? [{ id: "paths", label: "Typical paths", body: <TypicalPaths ai={ai} paths={paths} /> }] : []),
  ];
  const [picked, setPicked] = useState("");
  const shown = views.find((v) => v.id === picked) ?? views[0];
  return (
    <section className="team-section">
      <h2>From match video</h2>
      <p className="c-muted">Measured by Parallax.{views.length > 0 && " Fields are drawn from the team's own alliance wall, on the left."}</p>
      <div className={views.length ? "team-split" : "team-wide"}>
        {shown && (
          <div className="team-field">
            {views.length > 1 && (
              <div className="seg" role="group" aria-label="Show on the field">
                {views.map((v) => (
                  <button key={v.id} type="button" aria-pressed={v === shown} onClick={() => setPicked(v.id)}>
                    {v.label}
                  </button>
                ))}
              </div>
            )}
            {/* All drawn, so a replay keeps its place when you look at another view. */}
            {views.map((v) => (
              <div key={v.id} hidden={v !== shown}>
                {v.body}
              </div>
            ))}
          </div>
        )}
        <aside aria-label="AI match stats">
          <h3>AI match stats</h3>
          <AiFacts ai={ai} skip={COMPARED} />
        </aside>
      </div>
      <details className="team-more" open={open}>
        <summary>AI match by match</summary>
        <p className="c-muted">Greyed rows had too little tracking to count toward averages.</p>
        <AiMatchTable ai={ai} />
      </details>
    </section>
  );
}
