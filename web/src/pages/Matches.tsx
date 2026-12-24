import { useMemo, useState } from "react";
import { Icon } from "../components/icons";
import { Chip, EmptyStateCard, Filter, PageHeading, PrimaryButton, Skeleton, TextAction } from "../components/ui";
import { lineupFor } from "../lib/events";
import { analysedMatches, eventGames, formatStart, sideOf, type Game, type Side } from "../lib/games";
import { href } from "../lib/router";
import { matchRank, pluralize, summarizeMatches, type TeamRow } from "../lib/stats";
import { currentAi, matchName } from "../lib/teamdocs";
import type { AiMatchPaths, MatchReport, MatchSummary } from "../lib/types";
import { ownTeam } from "../lib/useBoard";
import { useOutsideNumbers, useTbaResults } from "../lib/useOfficial";
import type { ReportFeed } from "../lib/useReports";
import { MatchPage } from "./Match";

interface Props {
  feed: ReportFeed;
  teams?: TeamRow[];
  match?: string;
  fresh: Set<string>;
  now: number;
  /** Your team's number, when the dashboard knows it. */
  team?: string;
}

export function Matches({ feed, teams = [], match, fresh, now, team }: Props) {
  const summaries = useMemo(() => summarizeMatches(feed.reports), [feed.reports]);
  const paths = useMemo(() => {
    const { event } = currentAi(feed.ai);
    const atEvent = feed.aiMatches.filter((m) => !event || m.event === event).sort((a, b) => a.updatedAt - b.updatedAt);
    return new Map(atEvent.map((m) => [m.match, m]));
  }, [feed.ai, feed.aiMatches]);
  const shared = { feed, fresh, now, team: ownTeam(feed, team), summaries, paths };
  // Keyed, so what you picked out on one match doesn't dim the next one.
  return match === undefined ? <Schedule {...shared} /> : <MatchPage key={match} {...shared} match={match} teams={teams} />;
}

/** A match on the schedule: from the schedule, or only known from a report or Parallax. */
interface Item {
  match: string;
  /** The six robots with any score, or undefined when nobody has the lineup. */
  game?: Game;
  robots: string[];
  reports: MatchReport[];
  /** Robots in the lineup nobody scouted. */
  missing: string[];
  /** Robots with reports that the lineup doesn't have: a wrong team number, or a late substitute. */
  extra: string[];
  flagged: number;
}

function toItem(match: string, lineup: string[] | undefined, game: Game | undefined, summary: MatchSummary | undefined, paths: AiMatchPaths | undefined): Item {
  const reports = summary?.reports ?? [];
  const scouted = new Set(reports.map((r) => r.robotNumber));
  return {
    match,
    game: game ?? (lineup && { match, teams: lineup, red: null, blue: null, played: true }),
    robots: lineup ?? summary?.robots ?? paths?.robots.map((r) => r.team) ?? [],
    reports,
    missing: lineup?.filter((t) => !scouted.has(t)) ?? [],
    extra: lineup ? [...scouted].filter((t) => !lineup.includes(t)) : [],
    flagged: summary?.flagged ?? 0,
  };
}

/** A played match somebody should have scouted. Few teams scout the playoffs, so those count once someone starts. */
const hasGap = (r: Item) => (!r.game || r.game.played) && r.missing.length > 0 && (r.reports.length > 0 || /^\d+$/.test(r.match));

/** Matches in a row that start in the same hour, or everything together when nothing has a time. */
function byHour(items: Item[], now: number): { label: string; items: Item[] }[] {
  const days = new Set(items.flatMap((r) => (r.game?.time ? [new Date(r.game.time).toDateString()] : [])));
  const otherDay = days.size > 1 || (days.size === 1 && !days.has(new Date(now).toDateString()));
  const groups: { label: string; items: Item[] }[] = [];
  for (const r of items) {
    const at = r.game?.time ? new Date(r.game.time) : null;
    const last = groups[groups.length - 1];
    // One without a time stays with its neighbors.
    const label = at ? `${otherDay ? `${at.toLocaleDateString([], { weekday: "short" })} ` : ""}${at.toLocaleTimeString([], { hour: "numeric" })}` : (last?.label ?? "");
    if (last?.label === label) last.items.push(r);
    else groups.push({ label, items: [r] });
  }
  return groups;
}

const COMING = 12;

/** The event as a schedule, hour by hour: what's coming up, then what's been played. */
function Schedule({
  feed,
  fresh,
  now,
  team,
  summaries,
  paths,
}: {
  feed: ReportFeed;
  fresh: Set<string>;
  now: number;
  team: string;
  summaries: MatchSummary[];
  paths: Map<string, AiMatchPaths>;
}) {
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<"mine" | "missing" | "flagged" | null>(null);
  const [allComing, setAllComing] = useState(false);
  const outside = useOutsideNumbers(feed);
  const results = useTbaResults(outside.access, outside.event);
  const official = results.status === "ok" ? results.data : null;
  const aiOnly = feed.settings?.matchScouting === "ai";
  const analysed = useMemo(() => analysedMatches(feed), [feed]);

  const items = useMemo(() => {
    const games = new Map(eventGames(feed, official).map((g) => [g.match, g]));
    const summary = new Map(summaries.map((s) => [s.matchNumber, s]));
    // Matches that aren't on the schedule still get a place when someone, or Parallax, saw them.
    return [...new Set([...games.keys(), ...summary.keys(), ...paths.keys()])]
      .sort((a, b) => matchRank(a) - matchRank(b))
      .map((m) => {
        const game = games.get(m);
        return toItem(m, game?.teams ?? lineupFor(feed, m, paths.get(m)), game, summary.get(m), paths.get(m));
      });
  }, [feed, official, summaries, paths]);

  const isPlayed = (r: Item) => !r.game || r.game.played;
  const q = query.trim().toLowerCase().replace(/^[mq](?=\d)/, "");
  const found = items.filter(
    (r) =>
      (!q || r.match.startsWith(q) || [...r.robots, ...r.extra].some((t) => t.includes(q))) &&
      (only !== "mine" || r.robots.includes(team)) &&
      (only !== "missing" || hasGap(r)) &&
      (only !== "flagged" || r.flagged > 0),
  );
  const coming = found.filter((r) => !isPlayed(r));
  const played = found.filter(isPlayed).reverse();
  // Someone looking for something in particular gets all of it.
  const long = coming.length > COMING && !q && !only;
  const done = items.filter(isPlayed);
  const gaps = aiOnly ? 0 : done.filter(hasGap).length;
  const toggle = (f: NonNullable<typeof only>) => setOnly((v) => (v === f ? null : f));
  const hours = (list: Item[]) =>
    byHour(list, now).map((h) => (
      <div className="hour" key={h.label + h.items[0]!.match}>
        {h.label && <h3>{h.label}</h3>}
        <div className="hour-matches">
          {h.items.map((r) => (
            <MatchEntry key={r.match} item={r} team={team} now={now} aiOnly={aiOnly} analysed={analysed.has(r.match)} fresh={r.reports.some((x) => fresh.has(x.id))} />
          ))}
        </div>
      </div>
    ));

  return (
    <div className="page schedule-page">
      <PageHeading
        title="Matches"
        subtitle={
          !feed.loaded
            ? "Loading matches…"
            : items.length > 0 &&
              [
                done.length < items.length ? `${done.length} of ${items.length} played` : pluralize(items.length, "match", "matches"),
                gaps && `${gaps} missing a report`,
              ]
                .filter(Boolean)
                .join(", ")
        }
      />
      {!feed.loaded ? (
        <Skeleton height={360} />
      ) : !items.length ? (
        aiOnly ? (
          <EmptyStateCard title="Waiting for Parallax" body="Matches appear when robot paths sync, or once you import the event's schedule." />
        ) : (
          <EmptyStateCard title="No matches yet" body="Import the event's schedule to see every match here. Without one, matches appear as reports come in.">
            <PrimaryButton href={href({ name: "events" })}>Open Events</PrimaryButton>
          </EmptyStateCard>
        )
      ) : (
        <>
          <div className="toolbar">
            <Filter value={query} onChange={setQuery} placeholder="Filter by match or team number" />
            {team && items.some((r) => r.robots.includes(team)) && (
              <Chip pressed={only === "mine"} onClick={() => toggle("mine")}>
                {team}'s matches
              </Chip>
            )}
            {/* One that's on stays, so it can be turned off after its last match is dealt with. */}
            {(gaps > 0 || only === "missing") && (
              <Chip pressed={only === "missing"} onClick={() => toggle("missing")}>
                Missing reports
              </Chip>
            )}
            {(only === "flagged" || items.some((r) => r.flagged > 0)) && (
              <Chip pressed={only === "flagged"} onClick={() => toggle("flagged")}>
                Robot problems
              </Chip>
            )}
          </div>
          {!found.length && <EmptyStateCard title="No matches found" body="Clear the filters to see every match." />}
          {coming.length > 0 && (
            <section aria-labelledby="matches-coming">
              <div className="part-head">
                <h2 id="matches-coming">Coming up</h2>
                {long && <TextAction onClick={() => setAllComing(!allComing)}>{allComing ? "Show fewer" : `Show all ${coming.length}`}</TextAction>}
              </div>
              {hours(long && !allComing ? coming.slice(0, COMING) : coming)}
            </section>
          )}
          {played.length > 0 && (
            <section aria-labelledby="matches-played">
              <div className="part-head">
                <h2 id="matches-played">Played</h2>
                <span className="t-body-sm c-muted">Newest first</span>
              </div>
              {hours(played)}
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** One match: its two alliances with their scores, red's first as on every schedule. */
function MatchEntry({ item, team, now, aiOnly, analysed, fresh }: { item: Item; team: string; now: number; aiOnly: boolean; analysed: boolean; fresh: boolean }) {
  const { game, reports } = item;
  const played = !game || game.played;
  const missing = new Set(reports.length && !aiOnly ? item.missing : []);
  const seen = game ? 6 - item.missing.length : 0;
  const line = (color: Side) => {
    const teams = color === "red" ? game!.teams.slice(0, 3) : game!.teams.slice(3);
    const [score, other] = color === "red" ? [game!.red, game!.blue] : [game!.blue, game!.red];
    return (
      <span className={`entry-side ${score !== null && other !== null && score > other ? "won" : ""}`}>
        <span className={`alliance-dot ${color}`} title={color === "red" ? "Red" : "Blue"}>
          <span className="sr-only">{color === "red" ? "Red: " : "Blue: "}</span>
        </span>
        {teams.map((t) => (
          <span key={t} className={`${t === team ? "own" : ""} ${missing.has(t) ? "lineup-missing" : ""}`} title={missing.has(t) ? "Not scouted" : undefined}>
            {t}
            {missing.has(t) && <span className="sr-only"> (not scouted)</span>}
          </span>
        ))}
        {score !== null && <b>{score}</b>}
      </span>
    );
  };
  return (
    <a className={`match-entry ${game && sideOf(game, team) ? "ours" : ""} ${fresh ? "fresh" : ""}`} href={href({ name: "matches", match: item.match })}>
      <span className="entry-head">
        <b>{matchName(item.match)}</b>
        <span className="t-body-sm c-muted">
          {!played ? (
            game?.time ? (
              formatStart(game.time, now)
            ) : null
          ) : aiOnly ? (
            !analysed && <span className="c-warning">Not analysed</span>
          ) : !reports.length ? (
            hasGap(item) && <span className="c-warning">Not scouted</span>
          ) : !game ? (
            pluralize(reports.length, "report")
          ) : (
            seen < 6 && <span className="c-warning">{seen} of 6 scouted</span>
          )}
          {item.flagged > 0 && (
            <span className="entry-flags" title={pluralize(item.flagged, "robot problem")}>
              <Icon name="flag" size={12} /> {item.flagged}
              <span className="sr-only"> robot {item.flagged === 1 ? "problem" : "problems"}</span>
            </span>
          )}
        </span>
      </span>
      {game ? (
        <>
          {line("red")}
          {line("blue")}
        </>
      ) : (
        <span className="entry-loose">
          {item.robots.map((t) => (
            <span key={t} className={t === team ? "own" : ""}>
              {t}
            </span>
          ))}
        </span>
      )}
      {item.extra.length > 0 && <span className="t-body-sm c-warning">Also reported: {item.extra.join(", ")}</span>}
    </a>
  );
}
