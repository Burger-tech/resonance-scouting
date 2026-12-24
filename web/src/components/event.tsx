/** Matches as people see them on the field: two alliances of three, by the numbers on their bumpers. */
import { useState, type ReactNode } from "react";
import { formatStart, formatUntil, resultFor, sideOf, type Game, type Side } from "../lib/games";
import { nth } from "../lib/overview";
import { href } from "../lib/router";
import { matchName } from "../lib/teamdocs";
import { Card, SecondaryButton, TextAction } from "./ui";

/** A team's number on its alliance's bumpers. Your own robot is outlined. */
export function Bumper({ team, side, own = false }: { team: string; side: Side; own?: boolean }) {
  return (
    <a className={`bumper ${side} ${own ? "own" : ""}`} href={href({ name: "teams", team })}>
      {team}
    </a>
  );
}

/** What the sheet says about each robot. */
export interface RobotLine {
  name?: string;
  /** Place on the team board. */
  place?: number;
  /** Its best-known numbers, like "3.5 cycles". */
  numbers: string[];
  /** Still to be visited in the pits. */
  noPit: boolean;
}

/** Red's number against blue's. `share` is out of both together. */
export interface Duel {
  label: string;
  red: number;
  blue: number;
  format: (v: number) => string;
}

export function MatchSheet({
  game,
  team,
  now,
  robot,
  verdict,
  duels,
}: {
  game: Game;
  team: string;
  now: number;
  robot: (team: string) => RobotLine;
  verdict: string | null;
  duels: Duel[];
}) {
  const ours = sideOf(game, team);
  const result = resultFor(game, team);
  const title = game.played ? (ours ? "Your last match" : "Last match") : ours ? "Your next match" : "Next match";
  const until = game.time && !game.played ? formatUntil(game.time, now) : "";
  const winner = game.red === null || game.blue === null || game.red === game.blue ? null : game.red > game.blue ? "red" : "blue";
  const side = (color: Side) => {
    const score = color === "red" ? game.red : game.blue;
    return (
      <section className={`sheet-side ${color}`} aria-label={`${color === "red" ? "Red" : "Blue"} alliance`}>
        <div className="sheet-side-head">
          <h3>
            {color === "red" ? "Red" : "Blue"} alliance{ours === color && <span className="sheet-yours"> (yours)</span>}
          </h3>
          {score !== null && <span className={`sheet-score ${winner === color ? "won" : ""}`}>{score}</span>}
        </div>
        {(color === "red" ? game.teams.slice(0, 3) : game.teams.slice(3)).map((t) => {
          const r = robot(t);
          return (
            <div className="sheet-robot" key={t}>
              <Bumper team={t} side={color} own={t === team} />
              <div className="sheet-about">
                <div className="t-label-lg ellipsis">{r.name ?? `Team ${t}`}</div>
                <div className="t-body-sm c-muted">
                  {[r.place && `${nth(r.place)}\u00a0overall`, ...r.numbers].filter(Boolean).join(", ") || "No numbers yet"}
                  {r.noPit && t !== team && !game.played && <span className="c-warning sheet-pit">No pit visit</span>}
                </div>
              </div>
            </div>
          );
        })}
      </section>
    );
  };
  return (
    <div className="sheet">
      {side("red")}
      <div className="sheet-mid">
        <h2 className="t-label c-silver">{title}</h2>
        <a className="sheet-match" href={href({ name: "matches", match: game.match })}>
          {matchName(game.match)}
        </a>
        {result ? (
          <div className="t-title">{result}</div>
        ) : game.time ? (
          <div className="t-title">
            {formatStart(game.time, now)}
            {until && <span className="sheet-until">{until}</span>}
          </div>
        ) : null}
        {!game.played && <div className="t-body-sm c-muted">{verdict ?? "Too early to call"}</div>}
        <SecondaryButton small href={game.played ? href({ name: "matches", match: game.match }) : href({ name: "strategy", tab: "match" })}>
          {game.played ? "See the match" : "Plan this match"}
        </SecondaryButton>
      </div>
      {side("blue")}
      {duels.length > 0 && (
        <div className="sheet-duels">
          {duels.map((d) => (
            <div className="duel" key={d.label}>
              <b className="tabular">{d.format(d.red)}</b>
              <span className="t-body-sm c-silver">{d.label}</span>
              <b className="tabular">{d.format(d.blue)}</b>
              <span className="duel-bar" aria-hidden="true">
                <span className="red" style={{ flexGrow: d.red }} />
                <span className="blue" style={{ flexGrow: d.blue }} />
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export interface Figure {
  label: string;
  value: string;
  /** What it means here, like "5th of 54". */
  note?: string;
}

/** Your team's numbers in one line. */
export function Standing({ team, name, figures }: { team: string; name?: string; figures: Figure[] }) {
  return (
    <div className="standing">
      <div className="standing-team">
        <a className="standing-number" href={href({ name: "teams", team })}>
          {team}
        </a>
        <span className="t-body-sm c-muted">{name ?? "Your team"}</span>
      </div>
      <dl>
        {figures.map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd>
              <b>{f.value}</b>
              {f.note && <span>{f.note}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const SHOWN = 8;

/** One team's matches: how the played ones went, and who's in the rest. The tag's color is the bumpers to put on. */
export function TeamMatches({ games, team, now }: { games: Game[]; team: string; now: number }) {
  const [all, setAll] = useState(false);
  const mine = games.filter((g) => g.teams.includes(team));
  if (!mine.length) return null;
  const left = mine.filter((g) => !g.played).length;
  // The next match and what follows, with the latest results above them.
  const from = Math.max(0, Math.min(mine.length - left - 2, mine.length - SHOWN));
  const shown = all ? mine : mine.slice(from, from + SHOWN);
  const next = mine.find((g) => !g.played);
  return (
    <Card
      className="rail-matches"
      title={`${team}'s matches`}
      subtitle={left ? `${left} of ${mine.length} still to play` : `All ${mine.length} played`}
      action={mine.length > SHOWN && <TextAction onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${mine.length}`}</TextAction>}
    >
      {shown.map((g) => {
        const side = sideOf(g, team)!;
        const with_ = (side === "red" ? g.teams.slice(0, 3) : g.teams.slice(3)).filter((t) => t !== team);
        const against = side === "red" ? g.teams.slice(3) : g.teams.slice(0, 3);
        const result = resultFor(g, team);
        let status: ReactNode = g.played ? <span className="c-muted">Played</span> : g.time ? formatStart(g.time, now) : <span className="c-muted">To play</span>;
        if (result)
          status = (
            <>
              <b className={result === "Won" ? "c-success" : result === "Lost" ? "c-silver" : ""}>{result}</b>{" "}
              <span className="tabular">
                {side === "red" ? g.red : g.blue}–{side === "red" ? g.blue : g.red}
              </span>
            </>
          );
        return (
          <a className={`own-match ${g === next ? "next" : ""}`} key={g.match} href={href({ name: "matches", match: g.match })}>
            <span className={`bumper small ${side}`} title={`${side === "red" ? "Red" : "Blue"} bumpers`}>
              {matchName(g.match)}
              <span className="sr-only">, {side} alliance</span>
            </span>
            <span className="own-match-status">{status}</span>
            <span className="t-body-sm c-muted own-match-teams">
              <span>with {with_.join(", ")}</span>
              <span>against {against.join(", ")}</span>
            </span>
          </a>
        );
      })}
    </Card>
  );
}
