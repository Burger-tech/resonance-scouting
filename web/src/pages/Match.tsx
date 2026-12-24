/** One match: its six robots column by column, then where they drive and what scouts said. */
import { useMemo, useState, type ReactNode } from "react";
import { AllianceAutos, AutoMap, DriveHeatmap, MatchPaths, teamPieces } from "../components/ai";
import { Icon } from "../components/icons";
import { IssuePill } from "../components/tables";
import { EmptyStateCard, PageHeading, PrimaryButton, Skeleton } from "../components/ui";
import { lineupFor } from "../lib/events";
import { formatStart, formatUntil, sideOf, type Game, type Side } from "../lib/games";
import { nth } from "../lib/overview";
import { href } from "../lib/router";
import { problemsOf } from "../lib/scout";
import { formatEpa } from "../lib/statbotics";
import { formatAverage, formatReportTime, matchRank, pluralize, type TeamRow } from "../lib/stats";
import { currentAi, matchName } from "../lib/teamdocs";
import type { AiMatchPaths, AiStats, MatchReport, MatchSummary } from "../lib/types";
import { useBoard } from "../lib/useBoard";
import { teamName } from "../lib/useOfficial";
import type { ReportFeed } from "../lib/useReports";

type Board = ReturnType<typeof useBoard>;

/** The robot's alliance from its place in the lineup (red 1 to 3, then blue 1 to 3). */
const seatSide = (lineup: string[] | undefined, team: string): Side | null => {
  const seat = lineup?.indexOf(team) ?? -1;
  return seat < 0 ? null : seat < 3 ? "red" : "blue";
};

/** A team's number, with a dot in its alliance's color. */
function Robot({ team, side }: { team: string; side: Side | null }) {
  return (
    <a className="team-num robot-num" href={href({ name: "teams", team })}>
      {side && (
        <span className={`alliance-dot ${side}`}>
          <span className="sr-only">{side === "red" ? "Red " : "Blue "}</span>
        </span>
      )}
      {team}
    </a>
  );
}

export function MatchPage({
  match,
  feed,
  teams,
  team,
  summaries,
  paths: byMatch,
  fresh,
  now,
}: {
  match: string;
  feed: ReportFeed;
  teams: TeamRow[];
  team: string;
  summaries: MatchSummary[];
  paths: Map<string, AiMatchPaths>;
  fresh: Set<string>;
  now: number;
}) {
  const aiOnly = feed.settings?.matchScouting === "ai";
  const board = useBoard(feed, teams, aiOnly ? "ai" : "both");
  const { games } = board;
  const summary = summaries.find((s) => s.matchNumber === match);
  const paths = byMatch.get(match);
  const scheduled = games.find((g) => g.match === match);
  const lineup = scheduled?.teams ?? lineupFor(feed, match, paths);
  const game = scheduled ?? (lineup && { match, teams: lineup, red: null, blue: null, played: !!summary || !!paths });
  const reports = summary?.reports ?? [];
  // Without a lineup, everyone Parallax or a scout saw: Parallax can miss a robot someone reported on.
  const robots = lineup ?? [...new Set([...(paths?.robots.map((r) => r.team) ?? []), ...(summary?.robots ?? [])])];
  const extra = lineup ? [...new Set(reports.map((r) => r.robotNumber))].filter((t) => !lineup.includes(t)) : [];

  // The same matches as the Matches page, so the arrows follow it.
  const known = [...new Set([...games.map((g) => g.match), ...summaries.map((s) => s.matchNumber), ...byMatch.keys()])].sort((a, b) => matchRank(a) - matchRank(b));
  const at = known.indexOf(match);
  const step = (to: string | undefined, label: string, icon: "chevronLeft" | "chevronRight") =>
    to ? (
      <a className="icon-btn" href={href({ name: "matches", match: to })} aria-label={`${label} match, ${matchName(to)}`} title={matchName(to)}>
        <Icon name={icon} />
      </a>
    ) : (
      <button type="button" className="icon-btn" disabled aria-label={`${label} match`}>
        <Icon name={icon} />
      </button>
    );

  return (
    <div className="page">
      <PageHeading
        title={`Match ${/^\d+$/.test(match) ? match : matchName(match)}`}
        crumbs={
          <>
            <a href={href({ name: "matches" })}>Matches</a>
            <Icon name="chevronRight" size={14} />
            <span>{matchName(match)}</span>
          </>
        }
        trailing={
          <>
            {!aiOnly && (
              <PrimaryButton href={href({ name: "scout", match })}>
                <Icon name="scout" size={16} /> Scout this match
              </PrimaryButton>
            )}
            {at >= 0 && (
              <>
                {step(known[at - 1], "Previous", "chevronLeft")}
                {step(known[at + 1], "Next", "chevronRight")}
              </>
            )}
          </>
        }
      />
      {!feed.loaded ? (
        <Skeleton height={320} />
      ) : (
        <>
          {robots.length > 0 && <FaceOff match={match} game={game} robots={robots} team={team} reports={reports} aiOnly={aiOnly} board={board} now={now} />}
          {!aiOnly && !summary && (!game || game.played) && (
            <EmptyStateCard title="No reports for this match" body={lineup ? "Nobody scouted it. Pick a robot above to add a report from a recording." : "Nobody has scouted this match yet."} />
          )}
          {aiOnly && !paths && (!game || game.played) && <EmptyStateCard title="No AI results for this match" body="Robot paths appear when Parallax syncs." />}
          <div className="match-below">
            <OnTheField feed={feed} paths={paths} robots={robots} lineup={lineup} />
            {!aiOnly && summary && <Said reports={reports} robots={[...robots, ...extra]} extra={extra} lineup={lineup} fresh={fresh} now={now} latest={summary.latest} />}
          </div>
        </>
      )}
    </div>
  );
}

const average = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

interface Line {
  label: string;
  value: (team: string) => number | null | undefined;
  format: (v: number) => string;
  /** Places: first is best. */
  low?: boolean;
}

/**
 * Red's robots on the left, blue's on the right and what's being compared down
 * the middle, under the score. The best of the six stands out on each line.
 */
function FaceOff({
  match,
  game,
  robots,
  team,
  reports,
  aiOnly,
  board,
  now,
}: {
  match: string;
  game?: Game;
  robots: string[];
  team: string;
  reports: MatchReport[];
  aiOnly: boolean;
  board: Board;
  now: number;
}) {
  const { rowOf, candidate, measures, outside, compare } = board;
  const of = (t: string) => reports.filter((r) => r.robotNumber === t);
  const rated = (t: string, key: "autoPerformance" | "pointScoring") => average(of(t).map((r) => Number(r[key])).filter(Number.isFinite));
  const usual: Line[] = [
    { label: "Place", value: (t) => rowOf(t)?.place, format: nth, low: true },
    ...(aiOnly
      ? []
      : [
          { label: "Auto", value: (t: string) => rowOf(t)?.people?.avgAuto, format: formatAverage },
          { label: "Teleop", value: (t: string) => rowOf(t)?.people?.avgTeleop, format: formatAverage },
        ]),
    { label: "Cycles", value: (t) => candidate(t)?.cycles, format: (v) => v.toFixed(1) },
    { label: "EPA", value: (t) => measures.epa?.get(t), format: formatEpa },
  ];
  const here: Line[] = [
    ...(aiOnly
      ? []
      : [
          { label: "Auto", value: (t: string) => rated(t, "autoPerformance"), format: (v: number) => String(+v.toFixed(1)) },
          { label: "Teleop", value: (t: string) => rated(t, "pointScoring"), format: (v: number) => String(+v.toFixed(1)) },
        ]),
    { label: "Cycles", value: (t) => candidate(t)?.ai?.matches.find((m) => m.match === match && m.counted)?.cyclesTeleop, format: (v) => String(+v.toFixed(1)) },
  ];
  const red = game ? robots.slice(0, 3) : [];
  const blue = game ? robots.slice(3) : robots;
  const known = (lines: Line[]) => lines.filter((l) => robots.some((t) => l.value(t) != null));
  const played = !game || game.played;

  const row = (l: Line) => {
    const values = robots.map(l.value).filter((v): v is number => v != null);
    const best = values.length > 1 ? Math[l.low ? "min" : "max"](...values) : null;
    const cell = (t: string) => {
      const v = l.value(t);
      return (
        <td key={t} className={v != null && v === best ? "best" : ""}>
          {v == null ? <span className="c-muted">–</span> : l.format(v)}
        </td>
      );
    };
    return (
      <tr key={l.label}>
        {red.map(cell)}
        <th scope="row">{l.label}</th>
        {blue.map(cell)}
      </tr>
    );
  };
  const group = (title: string, body: ReactNode) => (
    <tbody>
      <tr className="face-group">
        <th colSpan={robots.length + 1} scope="rowgroup">
          {title}
        </th>
      </tr>
      {body}
    </tbody>
  );
  const head = (t: string, side: Side | null) => (
    <th key={t} scope="col" className={t === team ? "own" : ""}>
      <Robot team={t} side={side} />
      <span className="face-name">{teamName(outside, t)}</span>
    </th>
  );
  const scouts = (t: string) => {
    const names = [...new Set(of(t).map((r) => r.scouterName))].join(", ");
    return (
      <td key={t} className="face-scout" title={names || undefined}>
        {names || (
          <a className="text-action" href={href({ name: "scout", match, team: t })} aria-label={`Not scouted. Scout ${t} in match ${match}`}>
            Scout it
          </a>
        )}
      </td>
    );
  };
  const usualLines = known(usual);
  const hereLines = known(here);
  return (
    <section className={`face-off ${game ? "" : "loose"}`} aria-label="The robots compared">
      {game && <Score game={game} team={team} now={now} {...compare(game)} />}
      <table>
        <thead>
          <tr>
            {red.map((t) => head(t, "red"))}
            <td />
            {blue.map((t) => head(t, game ? "blue" : null))}
          </tr>
        </thead>
        {played && (hereLines.length > 0 || !aiOnly) &&
          group(
            "In this match",
            <>
              {hereLines.map(row)}
              {!aiOnly && (
                <tr>
                  {red.map(scouts)}
                  <th scope="row">Scout</th>
                  {blue.map(scouts)}
                </tr>
              )}
            </>,
          )}
        {usualLines.length > 0 && group(played ? "Over the whole event" : "At this event so far", usualLines.map(row))}
      </table>
    </section>
  );
}

/** The result in big type over the table, or when it starts and what to expect. */
function Score({ game, team, now, duels, verdict }: { game: Game; team: string; now: number } & ReturnType<Board["compare"]>) {
  const ours = sideOf(game, team);
  const scored = game.red !== null && game.blue !== null;
  const winner = !scored || game.red === game.blue ? null : game.red! > game.blue! ? "red" : "blue";
  const expected = !game.played ? duels[duels.length - 1] : undefined;
  const until = !game.played && game.time ? formatUntil(game.time, now) : "";
  const side = (color: Side) => (
    <div className={`score-side ${color} ${winner && winner !== color ? "lost" : ""}`}>
      <span className="score-name">
        {color === "red" ? "Red" : "Blue"} alliance{ours === color && <small>your alliance</small>}
      </span>
      {scored ? <b>{game[color]}</b> : expected && <b className="expected">{expected.format(expected[color])}</b>}
    </div>
  );
  return (
    <div className="score">
      {side("red")}
      <div className="score-mid">
        {game.played ? (
          <>
            <h2>{winner ? `${winner === "red" ? "Red" : "Blue"} won` : scored ? "Tied" : "Played"}</h2>
            <span>{winner ? `by ${Math.abs(game.red! - game.blue!)}` : !scored && "No score yet"}</span>
          </>
        ) : (
          <>
            <h2>{game.time ? formatStart(game.time, now) : "To play"}</h2>
            {until && <span>{until}</span>}
          </>
        )}
      </div>
      {side("blue")}
      {!game.played && (
        <p>
          {verdict ?? "Too early to call"}
          {expected && <span className="c-muted"> ({expected.label})</span>}
        </p>
      )}
    </div>
  );
}

type View = "match" | "autos" | "driving";

/** The field, as big as it fits: this match's paths, or how these robots usually play. */
function OnTheField({ feed, paths, robots, lineup }: { feed: ReportFeed; paths?: AiMatchPaths; robots: string[]; lineup?: string[] }) {
  const { event, byTeam } = useMemo(() => currentAi(feed.ai), [feed.ai]);
  const atEvent = useMemo(() => feed.aiMatches.filter((m) => !event || m.event === event), [feed.aiMatches, event]);
  const withAutos = useMemo(() => robots.filter((t) => teamPieces(atEvent, t).some((p) => p.auto && p.points.length > 1)), [robots, atEvent]);
  const heat = robots.map((t) => byTeam.get(t)).filter((a): a is AiStats => !!a?.heatmap);
  const [picked, setPicked] = useState<View>("match");
  const views: { view: View; label: string }[] = [
    ...(paths ? [{ view: "match" as const, label: "This match" }] : []),
    ...(withAutos.length ? [{ view: "autos" as const, label: "Their autos" }] : []),
    ...(heat.length ? [{ view: "driving" as const, label: "Where they drive" }] : []),
  ];
  if (!views.length) return null;
  const view = views.find((v) => v.view === picked)?.view ?? views[0]!.view;
  const caption = (t: string, note: string) => (
    <figcaption className="t-body-sm">
      <Robot team={t} side={seatSide(lineup, t)} />
      <span className="c-muted">{note}</span>
    </figcaption>
  );
  return (
    <section className="match-field" aria-labelledby="match-field">
      <div className="part-head">
        <h2 id="match-field">On the field</h2>
        {views.length > 1 && (
          <div className="seg" role="group" aria-label="What to show on the field">
            {views.map((v) => (
              <button key={v.view} type="button" aria-pressed={v.view === view} onClick={() => setPicked(v.view)}>
                {v.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {view === "match" ? (
        <MatchPaths paths={paths!} />
      ) : view === "autos" && lineup ? (
        <AllianceAutos lineup={lineup} paths={atEvent} />
      ) : (
        <div className="heatmaps">
          {view === "autos"
            ? withAutos.map((t) => (
                <figure key={t}>
                  <AutoMap team={t} paths={atEvent} compact />
                  {caption(t, "Every auto, from its own wall")}
                </figure>
              ))
            : heat.map((ai) => (
                <figure key={ai.team}>
                  <DriveHeatmap ai={ai} compact />
                  {caption(ai.team, pluralize(ai.summary.matches ?? 0, "match", "matches"))}
                </figure>
              ))}
        </div>
      )}
    </section>
  );
}

/** What scouts wrote or flagged, and nothing for robots that simply played. */
function Said({
  reports,
  robots,
  extra,
  lineup,
  fresh,
  now,
  latest,
}: {
  reports: MatchReport[];
  robots: string[];
  extra: string[];
  lineup?: string[];
  fresh: Set<string>;
  now: number;
  latest: number;
}) {
  const text = (r: MatchReport) => [r.text, ...Object.entries(r.answers ?? {}).map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join(" · ");
  const noted = robots.flatMap((t) => reports.filter((r) => r.robotNumber === t && (text(r) || r.defense || r.special === "Played Heavy Defense" || problemsOf(r.special).length > 0)));
  return (
    <section className="match-said" aria-labelledby="match-said">
      <div className="part-head">
        <h2 id="match-said">Scout notes</h2>
        <span className="t-body-sm c-muted">Last report {formatReportTime(latest, now)}</span>
      </div>
      {noted.length ? (
        <ul>
          {noted.map((r) => {
            const flagged = r.defense || r.special === "Played Heavy Defense" || problemsOf(r.special).length > 0;
            return (
              <li key={r.id} className={fresh.has(r.id) ? "fresh" : ""}>
                <div className="said-who">
                  <Robot team={r.robotNumber} side={seatSide(lineup, r.robotNumber)} />
                  <span className="t-body-sm c-muted">{r.scouterName}</span>
                </div>
                {text(r) && <p>{text(r)}</p>}
                {flagged && (
                  <div className="said-flags">
                    <IssuePill report={r} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="c-muted">No notes or problems in {reports.length === 1 ? "the one report" : `any of the ${reports.length} reports`}.</p>
      )}
      {extra.length > 0 && (
        <p className="c-warning t-body-sm">Reports also name {extra.join(", ")}, not in this lineup. Check the team number, unless it was a late substitute.</p>
      )}
    </section>
  );
}
