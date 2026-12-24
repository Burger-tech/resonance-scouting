import { useMemo, useState, type ReactNode } from "react";
import { TeamScatter } from "../components/charts";
import { MatchSheet, Standing, TeamMatches, type Duel, type Figure, type RobotLine } from "../components/event";
import { Icon } from "../components/icons";
import { InsightsCredit } from "../components/insights";
import { Card, EmptyStateCard, Meter, PrimaryButton, SecondaryButton, Skeleton, StatusPill, TextAction } from "../components/ui";
import { roster } from "../lib/events";
import { analysedMatches, eventGames, nextGame, resultFor, type Game } from "../lib/games";
import { eventMeasures, formatOverall, useRankBy, type Overall as Score } from "../lib/overall";
import { aboveLine, leaders, listOf, nth, placeIn, todos, trend, type Leaders, type TeamPoint, type Todo } from "../lib/overview";
import { href, navigate } from "../lib/router";
import { formatEpa } from "../lib/statbotics";
import { formatAverage, formatReportTime, formatScore, isFlagged, MAX_COMPOSITE, pluralize, summarizeMatches, summarizeScouts, type TeamRow } from "../lib/stats";
import { candidates, forecast, matchup, one, suggestedPicks } from "../lib/strategy";
import { currentAi, gpuGone, gpuOnline, latestPits, matchName, pitChecklist, type AiInsights } from "../lib/teamdocs";
import type { AiStats, MatchReport, MatchScoutingMode, MatchSummary } from "../lib/types";
import { teamName, useOutsideNumbers, useTbaResults } from "../lib/useOfficial";
import { useAiOverall, useOverall } from "../lib/useOverall";
import type { ReportFeed } from "../lib/useReports";
import { feedPill } from "./feedPill";

interface OverviewProps {
  feed: ReportFeed;
  teams: TeamRow[];
  matches?: MatchSummary[];
  fresh: Set<string>;
  now: number;
  hosted: boolean;
  mode?: MatchScoutingMode;
  /** Your team's number, when the dashboard knows it. */
  team?: string;
}

export function Overview(props: OverviewProps) {
  const { feed, hosted, now, mode = "both" } = props;
  const { reports, loaded } = feed;
  const pill = feedPill(feed.status);
  const inDemo = feed.status === "demo";
  const canScout = loaded && feed.status !== "unconfigured" && feed.status !== "error";
  const machines = feed.gpus.some((g) => g.role !== "insights" && !gpuGone(g, now));
  const started = mode === "ai" || reports.length > 0 || feed.ai.length > 0 || feed.pits.length > 0 || machines || !!feed.plan?.roster.length || !!feed.plan?.schedule.length;

  return (
    <div className="page overview">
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
      {!loaded ? (
        <>
          <span className="sr-only">Loading reports…</span>
          <Skeleton height={92} />
          <Skeleton height={320} />
          <Skeleton height={260} />
        </>
      ) : started ? (
        <Event {...props} mode={mode} />
      ) : (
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
      )}
    </div>
  );
}

const total = (values: (number | null | undefined)[]) => (values.length && values.every((v) => v != null) ? values.reduce<number>((a, b) => a + b!, 0) : null);

/** The page once there's anything to show about the event. */
function Event({ feed, teams, matches, fresh, now, mode = "both", team: known = "" }: OverviewProps) {
  // The demo's own team, for people looking around without one.
  const team = known || (feed.status === "demo" ? "9068" : "");
  const outside = useOutsideNumbers(feed);
  const results = useTbaResults(outside.access, outside.event);
  const official = results.status === "ok" ? results.data : null;
  const games = useMemo(() => eventGames(feed, official), [feed, official]);
  const here = useMemo(() => new Set(roster(feed)), [feed]);

  // The same board, in the same order, as the Teams page opens on.
  const ai = useMemo(() => [...currentAi(feed.ai).byTeam.values()], [feed.ai]);
  const byAi = mode === "ai" || (!teams.length && ai.length > 0);
  const [rankBy] = useRankBy();
  const peopleScores = useOverall(feed, teams, outside);
  const aiScores = useAiOverall(feed, ai, outside);
  const scores = byAi ? aiScores : peopleScores;
  /** Ranked by the scouts' composite alone, as chosen on the Teams page. */
  const byScouting = !byAi && rankBy === "scouting";
  const board = useMemo(() => {
    const place = (t: TeamRow) => (rankBy === "overall" ? (peopleScores.get(t.robotNumber)?.rank ?? t.rank) : t.rank);
    const rows: { team: string; people?: TeamRow; ai?: AiStats }[] = byAi
      ? [...ai].sort((a, b) => (aiScores.get(b.team)?.score ?? -1) - (aiScores.get(a.team)?.score ?? -1) || Number(a.team) - Number(b.team)).map((a) => ({ team: a.team, ai: a }))
      : [...teams].sort((a, b) => place(a) - place(b)).map((t) => ({ team: t.robotNumber, people: t, ai: ai.find((a) => a.team === t.robotNumber) }));
    return rows.map((r, i) => ({ ...r, place: i + 1 }));
  }, [byAi, ai, teams, aiScores, peopleScores, rankBy]);

  const epa = outside.epa.status === "ok" ? outside.epa.data : null;
  const standings = outside.standings.status === "ok" ? outside.standings.data : null;
  const measures = useMemo(() => eventMeasures(epa, standings, here), [epa, standings, here]);
  const pits = useMemo(() => latestPits(feed.pits), [feed.pits]);

  const next = nextGame(games, team);
  const game = next ?? games.filter((g) => g.teams.includes(team)).at(-1) ?? games.at(-1);
  const all = useMemo(() => candidates(feed), [feed]);
  const rowOf = (t: string) => board.find((r) => r.team === t);
  const robot = (t: string): RobotLine => {
    const r = rowOf(t);
    const c = all.find((x) => x.team === t);
    const points = measures.epa?.get(t);
    return {
      name: teamName(outside, t),
      place: r && `${nth(r.place)}\u00a0${byScouting ? "by\u00a0scouting" : "overall"}`,
      numbers: [
        ...(!byAi && r?.people ? [`${formatAverage(r.people.avgAuto)}\u00a0auto`, `${formatAverage(r.people.avgTeleop)}\u00a0teleop`] : c?.cycles != null ? [`${one(c.cycles)}\u00a0cycles`] : []),
        ...(points !== undefined ? [`${formatEpa(points)}\u00a0EPA`] : []),
      ],
      // Before anyone's been to the pits it would be on every robot.
      noPit: pits.size > 0 && !pits.has(t),
    };
  };
  const sides = game && [game.teams.slice(0, 3), game.teams.slice(3)].map((side) => side.flatMap((t) => all.find((c) => c.team === t) ?? []));
  const [red, blue] = [forecast(sides?.[0] ?? []), forecast(sides?.[1] ?? [])];
  const duels: Duel[] = [];
  if (game && red && blue && red.unit === blue.unit)
    duels.push({ label: red.unit === "rating" ? "Average scout rating" : "Teleop cycles together", red: red.value, blue: blue.value, format: (v) => v.toFixed(1) });
  const epas = game && [game.teams.slice(0, 3), game.teams.slice(3)].map((side) => total(side.map((t) => measures.epa?.get(t))));
  if (epas?.[0] && epas[1]) duels.push({ label: "EPA together", red: epas[0], blue: epas[1], format: formatEpa });

  const todo = todos({ feed, games, team, mode, outside, now });
  const best = useMemo(() => leaders(byAi ? [] : teams, ai, epa, here), [byAi, teams, ai, epa, here]);
  const figures = ownFigures();
  const insights = feed.aiInsights[0];

  /** Your team's place in everything we know, skipping what nobody has numbers for. */
  function ownFigures(): Figure[] {
    const out: Figure[] = [];
    if (!team) return out;
    const of = (values: Map<string, number> | null) => {
      const p = placeIn(values, team);
      return p ? `${nth(p.place)} of ${p.of}` : undefined;
    };
    const rank = standings?.get(team)?.rank;
    const atEvent = epa?.get(team);
    if (rank) out.push({ label: "Event rank", value: String(rank.rank), note: `of ${rank.of}` });
    else if (atEvent?.scope === "event" && atEvent.rank) out.push({ label: "Event rank", value: String(atEvent.rank) });
    const played = games.map((g) => resultFor(g, team)).filter(Boolean);
    const count = (r: string) => played.filter((x) => x === r).length;
    if (played.length) out.push({ label: "Record", value: `${count("Won")}–${count("Lost")}${count("Tied") ? `–${count("Tied")}` : ""}`, note: count("Tied") ? "won, lost, tied" : "won, lost" });
    else if (rank?.wins != null) out.push({ label: "Record", value: `${rank.wins}–${rank.losses ?? 0}`, note: "won, lost" });
    const mine = rowOf(team);
    // By the same ranking as the board and the match sheet, so one team never has two places.
    const place = mine && `${nth(mine.place)} of ${board.length}`;
    if (byScouting && mine?.people) out.push({ label: "Composite", value: formatScore(mine.people.totalPerformance), note: place });
    else if (scores.get(team)?.score != null) out.push({ label: "Overall", value: formatOverall(scores.get(team)), note: place });
    if (mine?.people) {
      out.push({ label: "Auto rating", value: formatAverage(mine.people.avgAuto), note: of(new Map(teams.map((t) => [t.robotNumber, t.avgAuto]))) });
      out.push({ label: "Teleop rating", value: formatAverage(mine.people.avgTeleop), note: of(new Map(teams.map((t) => [t.robotNumber, t.avgTeleop]))) });
    }
    const cycles = new Map(ai.flatMap((a) => (a.summary.cyclesTeleop != null ? [[a.team, a.summary.cyclesTeleop] as const] : [])));
    if (cycles.has(team)) out.push({ label: "Teleop cycles", value: one(cycles.get(team)), note: of(cycles) });
    if (measures.epa?.has(team)) out.push({ label: "EPA", value: formatEpa(measures.epa.get(team)), note: of(measures.epa) });
    if (measures.opr?.has(team)) out.push({ label: "OPR", value: formatEpa(measures.opr.get(team)), note: of(measures.opr) });
    return out;
  }

  return (
    <>
      <Progress feed={feed} games={games} mode={mode} now={now} next={next} team={team} />
      <div className="overview-columns">
        {(game || figures.length > 0) && (
          <section className="card flush sheet-card" aria-label={game ? "Match" : "Your team"}>
            {game && <MatchSheet game={game} team={team} now={now} robot={robot} verdict={matchup(red, blue)} duels={duels} />}
            {figures.length > 0 && <Standing team={team} name={teamName(outside, team)} figures={figures} />}
          </section>
        )}
        <div className="overview-main">
          {board.length > 0 && (
            <TopTeams
              rows={board}
              scores={scores}
              byScouting={byScouting}
              byAi={byAi}
              team={team}
              name={(t) => teamName(outside, t)}
              epa={measures.epa}
              opr={measures.opr}
              rank={(t) => standings?.get(t)?.rank?.rank}
            />
          )}
          <Comparison rows={board} byAi={byAi} epa={measures.epa} team={team} name={(t) => teamName(outside, t)} />
        </div>
        <div className="overview-rail">
          <ToDo items={todo} />
          {team && <TeamMatches games={games} team={team} now={now} />}
          {insights && <Partners data={insights} team={team} />}
        </div>
        {best.length > 0 && <Best leaders={best} />}
      </div>
      {feed.reports.length > 0 && <Reports reports={feed.reports} matches={matches} fresh={fresh} now={now} />}
    </>
  );
}

/** How far along the event is, one measure each. */
function Progress({ feed, games, mode, now, next, team }: { feed: ReportFeed; games: Game[]; mode: MatchScoutingMode; now: number; next?: Game; team: string }) {
  const cells: { label: string; value: number; of?: number; note: string; href: string }[] = [];
  const played = games.filter((g) => g.played);
  if (games.length)
    cells.push({
      label: "Matches played",
      value: played.length,
      of: games.length,
      note: next ? `${matchName(games.find((g) => !g.played)!.match)} is up next` : "Every match is done",
      href: href({ name: "matches" }),
    });

  if (mode !== "ai" && feed.reports.length > 0) {
    const scouts = pluralize(new Set(feed.reports.map((r) => r.scouterName)).size, "scout");
    const seen = new Set(feed.reports.map((r) => `${r.matchNumber}:${r.robotNumber}`));
    const robots = played.flatMap((g) => g.teams.map((t) => `${g.match}:${t}`));
    cells.push(
      robots.length
        ? { label: "Robots scouted", value: robots.filter((r) => seen.has(r)).length, of: robots.length, note: `${pluralize(feed.reports.length, "report")} from ${scouts}`, href: href({ name: "matches" }) }
        : { label: "Match reports", value: feed.reports.length, note: `From ${scouts}`, href: href({ name: "matches" }) },
    );
  }

  // API key insights report a status too, but there's no machine behind it.
  const machines = feed.gpus.filter((g) => g.role !== "insights" && !gpuGone(g, now)).sort((a, b) => b.updatedAt - a.updatedAt);
  if (mode !== "people" ? mode === "ai" || machines.length > 0 || feed.ai.length > 0 : machines.length > 0) {
    const online = machines.filter((g) => gpuOnline(g, now));
    const p = (online[0] ?? machines[0])?.parallax ?? null;
    const job = online.find((g) => g.parallax?.job)?.parallax?.job;
    cells.push({
      label: "Analysed by Parallax",
      // A machine counts only what it did itself, which is nothing right after a restart.
      value: Math.max(analysedMatches(feed).size, p?.analysed ?? 0),
      of: games.length || p?.scheduled || undefined,
      note: job
        ? `Working on ${matchName(job.match)}${job.progress != null ? `, ${Math.round(job.progress * 100)}%` : ""}`
        : !machines.length
          ? "No GPU machine connected"
          : !online.length
            ? "GPU machine offline"
            : p?.reachable === false
              ? "Can't reach Parallax"
              : `${pluralize(online.length, "GPU machine")} online, idle`,
      href: href({ name: "ai" }),
    });
  }

  const pits = latestPits(feed.pits);
  const list = pitChecklist(feed).teams;
  if (list.length && (mode !== "people" || feed.pits.length > 0 || !!feed.plan?.roster.length)) {
    const rest = list.filter((t) => !pits.has(t) && t !== team);
    cells.push({
      label: "Pits visited",
      value: list.filter((t) => pits.has(t)).length,
      of: list.length,
      note: !rest.length ? "Every team visited" : games.length && !next ? `${pluralize(rest.length, "team")} not visited` : `Next: ${rest.slice(0, 3).join(", ")}`,
      href: href({ name: "pit" }),
    });
  }
  if (!cells.length) return null;
  return (
    <nav className="card flush progress" aria-label="Event progress">
      {cells.map((c) => (
        <a key={c.label} href={c.href}>
          <span className="t-label c-silver">{c.label}</span>
          <span className="progress-value">
            <b>{c.value}</b>
            {c.of !== undefined && <span>of {c.of}</span>}
          </span>
          {c.of !== undefined && (
            <span className="meter-track" aria-hidden="true">
              <span className="meter-fill" style={{ width: `${Math.min(1, c.value / c.of) * 100}%` }} />
            </span>
          )}
          <span className="t-body-sm c-muted">{c.note}</span>
        </a>
      ))}
    </nav>
  );
}

function ToDo({ items }: { items: Todo[] }) {
  return (
    <Card title="To do" className="to-do">
      {items.length === 0 ? (
        <div className="empty-note">You're all caught up.</div>
      ) : (
        items.map((t) => (
          <a className="list-row todo" key={t.key} href={t.href}>
            <span className="list-main">
              <span className="t-label-lg">{t.text}</span>
              <span className="t-body-sm c-muted">{t.detail}</span>
            </span>
            <Icon name="chevronRight" size={18} />
          </a>
        ))
      )}
    </Card>
  );
}

const TOP = 10;

interface BoardRow {
  team: string;
  place: number;
  people?: TeamRow;
  ai?: AiStats;
}

/** The head of the team board, with your own team below it when it isn't up there. */
function TopTeams({
  rows,
  scores,
  byScouting,
  byAi,
  team,
  name,
  epa,
  opr,
  rank,
}: {
  rows: BoardRow[];
  scores: Map<string, Score>;
  /** Ranked by the scouts' composite alone, as chosen on the Teams page. */
  byScouting: boolean;
  byAi: boolean;
  team: string;
  name: (team: string) => string | undefined;
  epa: Map<string, number> | null;
  opr: Map<string, number> | null;
  rank: (team: string) => number | undefined;
}) {
  const s = (key: keyof AiStats["summary"], unit = "") => (r: BoardRow) => {
    const v = r.ai?.summary[key];
    return typeof v === "number" ? v.toFixed(1) + unit : null;
  };
  // `keep`: how narrow the table can get before the column goes.
  const columns: { label: string; title: string; keep: "narrow" | "medium" | "wide"; of: (r: BoardRow) => ReactNode }[] = [
    { label: "Auto", title: "Your scouts' average, out of 5", keep: "medium", of: (r: BoardRow) => (r.people ? formatAverage(r.people.avgAuto) : null) },
    { label: "Teleop", title: "Your scouts' average, out of 5", keep: "narrow", of: (r: BoardRow) => (r.people ? formatAverage(r.people.avgTeleop) : null) },
    { label: "Cycles", title: "Scoring trips per match in teleop, from Parallax", keep: byAi ? "narrow" : "medium", of: s("cyclesTeleop") },
    { label: "Cycle time", title: "Median seconds per scoring trip, from Parallax", keep: "wide", of: s("cycleS", " s") },
    { label: "EPA", title: "Statbotics' expected points added", keep: "narrow", of: (r: BoardRow) => epa?.get(r.team)?.toFixed(1) },
    { label: "OPR", title: "The Blue Alliance's offensive power rating", keep: "medium", of: (r: BoardRow) => opr?.get(r.team)?.toFixed(1) },
    { label: "Event rank", title: "Official qualification rank", keep: "wide", of: (r: BoardRow) => rank(r.team) },
  ];
  const shown = columns.filter((c) => rows.some((r) => c.of(r) != null));
  const own = rows.find((r) => r.team === team);
  const list = [...rows.slice(0, TOP), ...(own && own.place > TOP ? [own] : [])];
  return (
    <Card
      className="leaders"
      title="Top teams"
      subtitle={
        byScouting
          ? "By your scouts' composite, as on the Teams page"
          : byAi
            ? `Overall score out of 100, from Parallax's cycles${epa || opr ? ` with ${listOf([epa && "EPA", opr && "OPR"].filter((x): x is string => !!x))}` : ""}`
            : "Overall score out of 100, as on the Teams page"
      }
      action={<TextAction href={href({ name: "teams" })}>All {rows.length} teams →</TextAction>}
    >
      <div className="leaders-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>#</th>
              <th>Team</th>
              <th>{byScouting ? "Composite" : "Overall"}</th>
              {shown.map((c) => (
                <th key={c.label} className={`num keep-${c.keep}`} title={c.title}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.map((r) => {
              const score = byScouting ? r.people?.totalPerformance : scores.get(r.team)?.score;
              return (
                <tr key={r.team} className={`clickable ${r.team === team ? "own" : ""} ${r.place > TOP ? "apart" : ""}`} onClick={() => navigate({ name: "teams", team: r.team })}>
                  <td>
                    <span className="rank tabular">{r.place}</span>
                  </td>
                  <td>
                    <span className="leader-team">
                      <a className="team-num" href={href({ name: "teams", team: r.team })} onClick={(e) => e.stopPropagation()}>
                        {r.team}
                      </a>
                      <span className="t-body-sm c-muted ellipsis">{name(r.team)}</span>
                    </span>
                  </td>
                  <td className="leader-score">
                    <Meter value={score ?? 0} max={byScouting ? MAX_COMPOSITE : 100} label={score == null ? "—" : byScouting ? formatScore(score) : String(Math.round(score))} />
                  </td>
                  {shown.map((c) => (
                    <td key={c.label} className={`num keep-${c.keep}`}>
                      {c.of(r) ?? <span className="c-muted">—</span>}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/**
 * Every team as a dot: what we've seen of them against their EPA, so the ones
 * doing better than the public numbers say stand out. Without EPA, auto against teleop.
 */
function Comparison({ rows, byAi, epa, team, name }: { rows: BoardRow[]; byAi: boolean; epa: Map<string, number> | null; team: string; name: (team: string) => string | undefined }) {
  const ours = (r: BoardRow) => (byAi ? r.ai?.summary.cyclesTeleop : r.people?.totalPerformance);
  const plot = (x: (r: BoardRow) => number | null | undefined, y: (r: BoardRow) => number | null | undefined): TeamPoint[] =>
    rows.flatMap((r) => {
      const [px, py] = [x(r), y(r)];
      return px == null || py == null ? [] : [{ team: r.team, name: name(r.team), x: px, y: py }];
    });
  const withEpa = plot((r) => epa?.get(r.team), ours);
  const line = trend(withEpa);
  const points = line ? withEpa : byAi ? plot((r) => r.ai?.summary.cyclesAuto, ours) : plot((r) => r.people?.avgAuto, (r) => r.people?.avgTeleop);
  if (points.length < 4) return null;
  const above = line ? aboveLine(points, line).map((p) => p.team) : [];
  const fixed = (v: number) => v.toFixed(1);
  const x = line ? "Statbotics EPA" : byAi ? "Auto cycles per match" : "Auto rating";
  const y = byAi ? "Teleop cycles per match" : line ? "Scouting composite" : "Teleop rating";
  return (
    <Card
      className="comparison"
      title={line ? "Better than their EPA" : "Auto and teleop"}
      subtitle={
        line
          ? above.length > 0 && `Teams above the line ${byAi ? "run more cycles" : "rate higher with your scouts"} than others with the same EPA. ${listOf(above)} stand out most.`
          : "The strongest teams are toward the top right."
      }
    >
      <div className="card-body">
        <TeamScatter
          title={`${y} against ${x} for every team`}
          points={points}
          own={team}
          labelled={[...above, ...rows.slice(0, 6).map((r) => r.team)]}
          line={line}
          lineLabel="Usual for the EPA"
          x={{ label: x, format: fixed }}
          y={{ label: y, format: fixed }}
          onOpen={(t) => navigate({ name: "teams", team: t })}
        />
      </div>
    </Card>
  );
}

/** The three best teams at each thing: down the side on a wide screen, in a band across a narrower one. */
function Best({ leaders }: { leaders: Leaders[] }) {
  return (
    <Card title="Best at the event" className="best">
      <div className="best-list">
        {leaders.map((l) => (
          <div className="best-row" key={l.label}>
            <span className="t-body-sm c-muted">{l.label}</span>
            <span className="best-teams">
              {l.top.map((t) => (
                <a key={t.team} href={href({ name: "teams", team: t.team })}>
                  <b>{t.team}</b> <span className="c-muted tabular">{t.text}</span>
                </a>
              ))}
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}

const ROLES = { first: "First pick", second: "Second pick", either: "Either pick" };

function Partners({ data, team }: { data: AiInsights; team: string }) {
  const picks = suggestedPicks(data, team).slice(0, 3);
  if (!picks.length && !data.summary) return null;
  return (
    <Card title="Suggested partners" className="partners" action={<TextAction href={href({ name: "strategy" })}>Pick list →</TextAction>}>
      {data.summary && <p className="partners-summary">{data.summary}</p>}
      {picks.map((p) => (
        <a className="list-row partner" key={p.team} href={href({ name: "teams", team: p.team })}>
          <span className="team-num">{p.team}</span>
          <span className="list-main">
            <span className="t-label c-silver">{ROLES[p.role]}</span>
            <span className="t-body-sm c-muted">{p.reason}</span>
          </span>
        </a>
      ))}
      <div className="partners-credit">
        <InsightsCredit data={data} />
      </div>
    </Card>
  );
}

/** What your scouts have sent in: the latest reports, robots with problems, and who's been scouting. */
function Reports({ reports, matches, fresh, now }: { reports: MatchReport[]; matches?: MatchSummary[]; fresh: Set<string>; now: number }) {
  const [allIssues, setAllIssues] = useState(false);
  const [allScouts, setAllScouts] = useState(false);
  const covered = useMemo(() => (matches ?? summarizeMatches(reports)).length, [matches, reports]);
  const scouts = useMemo(() => summarizeScouts(reports), [reports]);
  const recent = useMemo(() => [...reports].sort((a, b) => b.timestamp - a.timestamp).slice(0, 6), [reports]);
  const flagged = useMemo(() => reports.filter(isFlagged).sort((a, b) => b.timestamp - a.timestamp), [reports]);
  return (
    <div className="overview-reports">
      <Card title="Latest reports" subtitle={`${reports.length} from ${pluralize(covered, "match", "matches")}`} action={<TextAction href="#/matches">All matches →</TextAction>}>
        {recent.map((r) => (
          <div key={r.id} className={`list-row report-row ${fresh.has(r.id) ? "fresh" : ""}`}>
            <a className="match-tag" href={href({ name: "matches", match: r.matchNumber })}>{matchName(r.matchNumber)}</a>
            <a className="report-team" href={href({ name: "teams", team: r.robotNumber })}>
              <span className="t-label-lg">Team {r.robotNumber}</span>
              {isFlagged(r) && <span className="c-warning" title={r.special}><Icon name="flag" /><span className="sr-only">{r.special}</span></span>}
              <span className="c-muted t-body-sm ellipsis">{r.scouterName}, {formatReportTime(r.timestamp, now)}</span>
            </a>
            <span className="report-ratings tabular">
              <span>Auto <b>{r.autoPerformance}</b></span>
              <span>Teleop <b>{r.pointScoring}</b></span>
            </span>
          </div>
        ))}
      </Card>

      <Card
        title="Robot problems"
        subtitle={flagged.length ? `In ${flagged.length} of ${reports.length} reports` : "Breakdowns, disconnects and tips"}
        action={flagged.length > 6 && <TextAction onClick={() => setAllIssues(!allIssues)}>{allIssues ? "Show less" : `Show all ${flagged.length}`}</TextAction>}
      >
        {flagged.length === 0 ? (
          <div className="empty-note">No problems reported.</div>
        ) : (
          flagged.slice(0, allIssues ? undefined : 6).map((r) => (
            <a key={r.id} className="list-row" href={href({ name: "teams", team: r.robotNumber })}>
              <span className="match-tag">{matchName(r.matchNumber)}</span>
              <span className="list-main">
                <span className="t-label-lg">Team {r.robotNumber}</span>
                <span className="t-body-sm c-warning">{r.special}</span>
                {r.text && <span className="t-body-sm c-muted">{r.text}</span>}
              </span>
            </a>
          ))
        )}
      </Card>

      <Card
        title="Scouts"
        className="scouts"
        subtitle="Reports each has sent in"
        action={scouts.length > 6 && <TextAction onClick={() => setAllScouts(!allScouts)}>{allScouts ? "Show less" : `Show all ${scouts.length}`}</TextAction>}
      >
        <div className="scouts-list">
          {scouts.slice(0, allScouts ? undefined : 6).map((s) => (
            <div key={s.name} className="list-row">
              <span className="list-main">
                <span className="t-label-lg ellipsis">{s.name}</span>
                <span className="t-body-sm c-muted">Last report {formatReportTime(s.latest, now)}</span>
              </span>
              <span className="t-label-lg tabular">{s.reports}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
