import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { AutoMap } from "../components/ai";
import { Icon } from "../components/icons";
import { outsideLine } from "../components/official";
import { Card, EmptyStateCard, PageHeading, PrimaryButton, SecondaryButton, SelectField, StatusPill, TextAction } from "../components/ui";
import type { Write } from "../lib/events";
import { summarizeAnswers } from "../lib/answers";
import { DEFAULT_WEIGHTS, eventMeasures, overallRanks, type Overall } from "../lib/overall";
import type { Marks } from "../lib/marks";
import { GROUPS, groupOf, usePickEdits } from "../lib/picks";
import { href, type StrategyTab } from "../lib/router";
import { answerAverages, formatAverage, isFlagged, pluralize, reportComposite } from "../lib/stats";
import { autoRisks, candidates, forecast, matchup, one, seenMatches, starts, type Candidate, type Forecast } from "../lib/strategy";
import { outsideStatus, useOutsideNumbers, type OutsideNumbers } from "../lib/useOfficial";
import type { ReportFeed } from "../lib/useReports";
import { AiPickList, MarksStatus, PickList, Selection } from "./PickList";

const TABS: { tab?: StrategyTab; label: string; /** For phones, so every tab fits. */ short?: string; about: string }[] = [
  { label: "Pick list", about: "Sort teams into first picks, second picks and teams to avoid. Everyone on the team shares this list." },
  { tab: "selection", label: "Alliance selection", short: "Selection", about: "Your list during the draft: mark teams as they're taken, and see who's left." },
  { tab: "match", label: "Match plan", about: "Who you're playing with and against, and what to agree on before the match." },
  { tab: "compare", label: "Compare", about: "Put a few teams side by side. The best number in each row is highlighted." },
];

interface Rating {
  auto: number;
  teleop: number;
  epa: number;
  opr: number;
  /** Only the last this-many matches; 0 for all. */
  recent: number;
}
/** Scouting counts 100, so the outside numbers are on the same scale. */
const STANDARD: Rating = { auto: 75, teleop: 100, epa: DEFAULT_WEIGHTS.epa * 2, opr: DEFAULT_WEIGHTS.opr * 2, recent: 0 };

/** Which numbers decide the order. Closed most of the time, so it says what it's set to. */
function RankingSettings({ rating, onChange, outside }: { rating: Rating; onChange: (r: Rating) => void; outside: OutsideNumbers }) {
  const standard = (Object.keys(STANDARD) as (keyof Rating)[]).every((k) => rating[k] === STANDARD[k]);
  const weights = (["auto", "teleop", "epa", "opr"] as const).every((k) => rating[k] === STANDARD[k]);
  const slider = (key: "auto" | "teleop" | "epa" | "opr", label: string) => (
    <label className="strategy-slider">
      <span>{label}</span>
      <input type="range" min={0} max={100} step={5} value={rating[key]} style={{ "--pos": `${rating[key]}%` } as CSSProperties} onChange={(e) => onChange({ ...rating, [key]: +e.target.value })} />
      <output className={rating[key] ? "" : "off"}>{rating[key] || "Off"}</output>
    </label>
  );
  const notes = outsideStatus(outside);
  return (
    <details className="card flush strategy-settings">
      <summary>
        <Icon name="settings" size={18} />
        <span className="t-label-lg">How teams are ranked</span>
        <span className="t-body-sm c-muted">
          {rating.recent ? `Last ${rating.recent} matches` : "All matches"} · {weights ? "standard mix" : "your own mix"}
        </span>
      </summary>
      <div className="card-body stack" style={{ gap: 16 }}>
        <p className="t-body-sm c-muted">
          <b className="c-silver">Overall</b> runs from 0 to 100. It compares each team with the rest of the event, using your scouts' ratings and the public EPA and
          OPR numbers. Changes here only affect this page, on this device.
        </p>
        <div className="toolbar">
          <span className="t-label">Matches to count</span>
          <div className="seg" role="group" aria-label="Matches to count">
            {[0, 5, 3].map((n) => (
              <button key={n} type="button" aria-pressed={rating.recent === n} onClick={() => onChange({ ...rating, recent: n })}>
                {n ? `Last ${n}` : "All"}
              </button>
            ))}
          </div>
        </div>
        <div className="grid-2-even strategy-sliders">
          <div className="strategy-weights">
            <div className="t-label">Your scouts' ratings</div>
            <div className="t-body-sm c-muted">Which matters more to you?</div>
            {slider("auto", "Auto")}
            {slider("teleop", "Teleop")}
          </div>
          <div className="strategy-weights">
            <div className="t-label">Public numbers</div>
            <div className="t-body-sm c-muted">How much they count next to your scouting, which is 100.</div>
            {slider("epa", "Statbotics EPA")}
            {slider("opr", "TBA OPR")}
          </div>
        </div>
        {notes.length > 0 && <p className="t-body-sm c-muted">{notes.join(" ")}</p>}
        {!standard && (
          <div>
            <SecondaryButton small onClick={() => onChange(STANDARD)}>
              Back to standard
            </SecondaryButton>
          </div>
        )}
      </div>
    </details>
  );
}

/* ---------- Match plan ---------- */

function Robot({ c, start, feed, outside, rank, own, partner }: { c: Candidate; start: string; partner: boolean; feed: ReportFeed; outside: OutsideNumbers; rank?: Overall; own: boolean }) {
  const official = outsideLine(c.team, outside);
  const problems = c.notes.filter(isFlagged).slice(0, 2);
  const note = c.notes.find((r) => r.text)?.text;
  const paths = feed.aiMatches.some((m) => m.robots.some((r) => r.team === c.team));
  const facts: [string, ReactNode][] = [
    ["Start", start || <span className="c-muted">{partner ? "Ask their drivers" : "Unknown"}</span>],
    ["Endgame", c.pit?.endgame || <span className="c-muted">{c.pit ? "Not recorded" : "No pit visit"}</span>],
    ...(c.pit?.scoring ? ([["Scoring", c.pit.scoring]] as [string, ReactNode][]) : []),
  ];
  return (
    <div className="plan-robot">
      <div className="plan-robot-head">
        <a className="team-num" href={href({ name: "teams", team: c.team })}>
          {c.team}
        </a>
        {own && <StatusPill text="You" color="var(--accent)" />}
        {c.defense && <StatusPill text="Defense" />}
        <span className="t-body-sm c-muted">{rank?.score != null ? `#${rank.rank} overall` : ""}</span>
      </div>
      <div className="plan-numbers">
        {c.stats && (
          <>
            <span>
              <b>{one(c.stats.avgAuto)}</b> auto
            </span>
            <span>
              <b>{one(c.stats.avgTeleop)}</b> teleop
            </span>
          </>
        )}
        {c.cycles != null && (
          <span>
            <b>{one(c.cycles)}</b> cycles
          </span>
        )}
        <span className={seenMatches(c) < 3 ? "c-warning" : "c-muted"}>{seenMatches(c) ? `from ${pluralize(seenMatches(c), "match", "matches")}` : "Not seen yet"}</span>
      </div>
      {official && <div className="t-body-sm c-muted">{official}</div>}
      <dl className="plan-facts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {problems.map((r) => (
        <div key={r.id} className="t-body-sm c-warning">
          Match {r.matchNumber}: {r.special}
        </div>
      ))}
      {note && <div className="t-body-sm">“{note}”</div>}
      {c.pick?.note && <div className="t-body-sm c-success">Our note: {c.pick.note}</div>}
      {(paths || c.pit?.photo) && (
        <details>
          <summary className="text-action">{[paths && "Auto paths", c.pit?.photo && "photo"].filter(Boolean).join(" and ").replace(/^p/, "P")}</summary>
          {c.pit?.photo && <img className="robot-photo" src={c.pit.photo} alt={"Robot " + c.team} />}
          {paths && <AutoMap team={c.team} paths={feed.aiMatches} compact />}
        </details>
      )}
    </div>
  );
}

const forecastText = (f: Forecast | null) => (!f ? "Not enough data" : f.unit === "rating" ? `${f.value.toFixed(1)} / 5 average rating` : `${f.value.toFixed(1)} teleop cycles together`);

function Alliance({
  color,
  group,
  team,
  feed,
  outside,
  overall,
  opponents,
}: {
  color: "Red" | "Blue";
  group: Candidate[];
  team: string;
  feed: ReportFeed;
  outside: OutsideNumbers;
  overall: Map<string, Overall>;
  /** Playing against you: their autos are theirs to sort out. */
  opponents: boolean;
}) {
  const ours = group.some((c) => c.team === team);
  const positions = starts(group.map((c) => c.pit));
  const risks = useMemo(
    () =>
      autoRisks(
        group.map((c) => c.team),
        feed.aiMatches,
      ),
    [group, feed.aiMatches],
  );
  const clashes = risks.filter((r) => r.close);
  const unknown = risks.filter((r) => !r.compared);
  return (
    <section className={`card flush plan-alliance ${color.toLowerCase()}`} aria-label={`${color} alliance`}>
      <div className="plan-alliance-head">
        <h2 className="t-title">{color} alliance</h2>
        {ours && <StatusPill text="Your alliance" color="var(--accent)" />}
        {opponents && <span className="t-body-sm c-muted">Opponents</span>}
        <span className="t-label-lg">{forecastText(forecast(group))}</span>
      </div>
      <div className="plan-robots">
        {group.map((c, i) => (
          <Robot key={c.team} c={c} start={positions[i] ?? ""} feed={feed} outside={outside} rank={overall.get(c.team)} own={c.team === team} partner={ours} />
        ))}
      </div>
      {!opponents && <div className="plan-autos">
        <h3 className="t-label">Could their autos collide?</h3>
        {clashes.map((r) => (
          <div key={r.teams.join()} className="t-body-sm c-warning">
            {r.teams.join(" and ")} came within 1 m in {r.close} of {r.compared} compared autos ({r.example}).
          </div>
        ))}
        <div className="t-body-sm c-muted">
          {!feed.aiMatches.length
            ? "No autos have been tracked by the AI yet. Ask the drivers."
            : unknown.length
              ? `Not enough tracking to tell for ${unknown.map((r) => r.teams.join(" and ")).join(", ")}. Ask the drivers.`
              : clashes.length
                ? "Agree on who goes where."
                : "None came close in the autos tracked so far."}
        </div>
      </div>}
    </section>
  );
}

function MatchPlan({ feed, all, team, outside, overall }: { feed: ReportFeed; all: Candidate[]; team: string; outside: OutsideNumbers; overall: Map<string, Overall> }) {
  const [match, setMatch] = useState("");
  const games = feed.plan?.schedule ?? [];
  const played = new Set([...feed.reports.map((r) => r.matchNumber), ...feed.aiMatches.map((m) => m.match), ...feed.ai.flatMap((a) => a.matches.map((m) => m.match))]);
  const pending = games.slice(games.map((m) => played.has(m.match)).lastIndexOf(true) + 1);
  const next = pending.find((m) => m.teams.includes(team)) ?? pending[0];
  const current = games.find((m) => m.match === match) ?? next ?? games.at(-1);
  if (!current)
    return (
      <EmptyStateCard title="No schedule yet" body="Once the event's match schedule is imported, your next match shows up here with everyone in it.">
        <PrimaryButton href="#/events">Import a schedule</PrimaryButton>
      </EmptyStateCard>
    );
  const at = games.indexOf(current);
  const robots = (from: number) => current.teams.slice(from, from + 3).flatMap((t) => all.find((c) => c.team === t) ?? []);
  const red = robots(0),
    blue = robots(3);
  const forecasts = [forecast(red), forecast(blue)] as const;
  const verdict = matchup(...forecasts);
  // Counted in whatever the forecast used: scouted matches, or tracked ones for AI cycles.
  const seen = Math.min(...forecasts.map((f) => f?.seen ?? 0));
  const sides = [
    { color: "Red" as const, group: red },
    { color: "Blue" as const, group: blue },
  ];
  // Your own alliance comes first.
  if (blue.some((c) => c.team === team)) sides.reverse();
  return (
    <>
      <Card className="plan-match">
        <button type="button" className="icon-btn" aria-label="Previous match" disabled={at <= 0} onClick={() => setMatch(games[at - 1]!.match)}>
          <Icon name="chevronLeft" size={20} />
        </button>
        <SelectField
          label={current === next ? (current.teams.includes(team) ? "Your next match" : "Next match") : "Match"}
          value={current.match}
          onChange={setMatch}
          options={games.map((m) => ({
            value: m.match,
            label: [`Match ${m.match}`, m.time && new Date(m.time * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), m.teams.includes(team) && "you play", played.has(m.match) && "played"]
              .filter(Boolean)
              .join(" · "),
          }))}
        />
        <button type="button" className="icon-btn" aria-label="Next match" disabled={at >= games.length - 1} onClick={() => setMatch(games[at + 1]!.match)}>
          <Icon name="chevronRight" size={20} />
        </button>
        <div className="plan-verdict">
          <div className="t-title-lg">{verdict ?? "Too early to call"}</div>
          <div className="t-body-sm c-muted">
            {!verdict
              ? "Some robots here haven't been seen enough to compare the alliances."
              : seen < 3
                ? "A rough guess: at least one robot has been seen fewer than 3 times."
                : "Going by scouting, not a prediction of the score."}
          </div>
        </div>
        {current !== next && next && <TextAction onClick={() => setMatch("")}>Back to {next.teams.includes(team) ? "your next match" : "the next match"}</TextAction>}
      </Card>
      {sides.map((s) => (
        <Alliance key={s.color} {...s} team={team} feed={feed} outside={outside} overall={overall} opponents={current.teams.includes(team) && !s.group.some((c) => c.team === team)} />
      ))}
    </>
  );
}

/* ---------- Compare ---------- */

function Compare({
  all,
  team,
  overall,
  epa,
  standings,
  teams,
  onChange,
  feed,
}: {
  all: Candidate[];
  team: string;
  overall: Map<string, Overall>;
  epa: Map<string, { total: number | null }> | null;
  standings: Map<string, { opr: { opr: number | null } | null }> | null;
  teams: string[];
  feed: ReportFeed;
  onChange: (teams: string[]) => void;
}) {
  const chosen = teams.flatMap((t) => all.find((c) => c.team === t) ?? []);
  const rest = all.filter((c) => !teams.includes(c.team));
  const favorites = rest.filter((c) => c.pick?.favorite && !c.pick.selected).map((c) => c.team);
  const best = rest.filter((c) => !c.pick?.selected && !c.pick?.avoid && c.team !== team).slice(0, 3).map((c) => c.team);

  const numbers: { label: string; of: (c: Candidate) => number | null | undefined; show?: (n: number) => string; low?: boolean }[] = [
    { label: "Overall (0 to 100)", of: (c) => overall.get(c.team)?.score, show: (n) => String(Math.round(n)) },
    { label: "Auto (out of 5)", of: (c) => c.stats?.avgAuto },
    { label: "Teleop (out of 5)", of: (c) => c.stats?.avgTeleop },
    { label: "Teleop cycles (AI)", of: (c) => c.cycles },
    { label: "Seconds per cycle (AI)", of: (c) => c.ai?.summary.cycleS, low: true },
    { label: "Statbotics EPA", of: (c) => epa?.get(c.team)?.total },
    { label: "TBA OPR", of: (c) => standings?.get(c.team)?.opr?.opr },
    { label: "Matches seen", of: (c) => seenMatches(c), show: String },
    // Problems and defense come from scouts; the AI tracking a robot says nothing about either.
    { label: "Matches with problems", of: (c) => (c.games.length ? c.issues : null), show: String, low: true },
  ];
  const answers = new Map(
    chosen.map((c) => {
      const reports = feed.reports.filter((r) => r.robotNumber === c.team);
      const fields = feed.plan?.fields ?? [];
      return [
        c.team,
        [...answerAverages(reports, fields).map((a) => ({ label: a.label, value: formatAverage(a.average) })), ...summarizeAnswers(reports, fields)],
      ] as const;
    }),
  );
  const answerLabels = [...new Set([...answers.values()].flatMap((rows) => rows.map((r) => r.label)))];
  const facts: { label: string; key?: string; of: (c: Candidate) => ReactNode }[] = [
    {
      label: "Last 5 matches",
      of: (c) =>
        c.games
          .slice(-5)
          .map((g) => reportComposite(g)?.toFixed(1) ?? "—")
          .join(" → "),
    },
    { label: "Drivetrain", of: (c) => c.pit?.drivetrain },
    { label: "Endgame", of: (c) => c.pit?.endgame },
    { label: "Scoring", of: (c) => c.pit?.scoring },
    { label: "Plays defense", of: (c) => (c.defense ? "Yes" : c.games.length ? "Not seen" : null) },
    { label: "Latest scout note", of: (c) => c.notes.find((r) => r.text)?.text },
    { label: "Our note", of: (c) => c.pick?.note },
    // The event's own questions, one row each, from every match scouted.
    ...answerLabels.map((label) => ({ label, key: "q:" + label, of: (c: Candidate) => answers.get(c.team)?.find((a) => a.label === label)?.value })),
    { label: "Photo", of: (c) => c.pit?.photo && <img className="robot-photo" src={c.pit.photo} alt={"Robot " + c.team} /> },
  ];

  return (
    <>
      <div className="toolbar">
        <select className="compare-add" aria-label="Add a team" value="" disabled={!rest.length} onChange={(e) => onChange([...teams, e.target.value])}>
          <option value="">Add a team…</option>
          {[...rest]
            .sort((a, b) => Number(a.team) - Number(b.team))
            .map((c) => (
              <option key={c.team} value={c.team}>
                {c.team}
              </option>
            ))}
        </select>
        {!chosen.length && best.length > 0 && <SecondaryButton onClick={() => onChange(best)}>Top {best.length} available</SecondaryButton>}
        {favorites.length > 0 && <SecondaryButton onClick={() => onChange([...teams, ...favorites])}>Add favorites</SecondaryButton>}
        {chosen.length > 0 && <TextAction onClick={() => onChange([])}>Clear</TextAction>}
      </div>
      {!chosen.length ? (
        <EmptyStateCard title="Pick teams to compare" body={all.length ? "Add two or more teams above." : "Teams show up here once an event is set up or a robot is scouted."} />
      ) : (
        <Card flush>
          <div className="table-wrap">
            <table className="data compare-table">
              <thead>
                <tr>
                  <th>
                    <span className="sr-only">Measure</span>
                  </th>
                  {chosen.map((c) => (
                    <th key={c.team} scope="col">
                      <a className="team-num" href={href({ name: "teams", team: c.team })}>
                        {c.team}
                      </a>
                      <button type="button" className="compare-remove" aria-label={"Remove " + c.team} onClick={() => onChange(teams.filter((t) => t !== c.team))}>
                        <Icon name="close" size={14} />
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {numbers.map((m) => {
                  const values = chosen.map((c) => m.of(c) ?? null);
                  const known = values.filter((v) => v !== null);
                  if (!known.length) return null;
                  const top = m.low ? Math.min(...known) : Math.max(...known);
                  // Nothing stands out when everyone's the same.
                  const differ = known.some((v) => v !== top);
                  return (
                    <tr key={m.label}>
                      <th scope="row">{m.label}</th>
                      {values.map((v, i) => (
                        <td key={chosen[i]!.team} className={differ && v === top ? "best" : ""}>
                          {v === null ? "—" : (m.show ?? one)(v)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
                {facts.map((f) => {
                  const values = chosen.map(f.of);
                  if (!values.some(Boolean)) return null;
                  return (
                    <tr key={f.key ?? f.label}>
                      <th scope="row">{f.label}</th>
                      {values.map((v, i) => (
                        <td key={chosen[i]!.team}>{v || "—"}</td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}

/* ---------- Page ---------- */

interface StrategyProps {
  feed: ReportFeed;
  write?: Write;
  /** "Taken" marks, which also work offline. Without them (practice), they're saved like other edits. */
  marks?: Marks;
  team: string;
  tab?: StrategyTab;
}

export function Strategy({ feed: saved, write, marks, team, tab }: StrategyProps) {
  const [rating, setRating] = useState(STANDARD);
  const [compare, setCompare] = useState<string[]>([]);
  const edits = usePickEdits(saved, write, marks);
  const feed = edits.view;
  const { auto, teleop, epa: epaWeight, opr: oprWeight, recent } = rating;
  const scouted = useMemo(() => candidates(feed, recent, auto, teleop), [feed, recent, auto, teleop]);
  const outside = useOutsideNumbers(feed);
  const epa = outside.epa.status === "ok" ? outside.epa.data : null;
  const standings = outside.standings.status === "ok" ? outside.standings.data : null;
  // Scouting weighed with Statbotics EPA and TBA OPR (each a percentile at the event).
  const overall = useMemo(() => {
    const m = eventMeasures(epa, standings, scouted.map((c) => c.team));
    return overallRanks(
      scouted.map((c) => ({ team: c.team, scouting: c.score })),
      m.epa,
      m.opr,
      { scouting: auto + teleop > 0 ? 100 : 0, epa: epaWeight, opr: oprWeight },
    );
  }, [scouted, epa, standings, auto, teleop, epaWeight, oprWeight]);
  const all = useMemo(() => [...scouted].sort((a, b) => overall.get(a.team)!.rank - overall.get(b.team)!.rank), [scouted, overall]);
  const order = feed.plan?.order ?? [];
  const placed = (t: string) => (order.includes(t) ? order.indexOf(t) : order.length);
  const groupAt = (c: Candidate) => GROUPS.findIndex((g) => g.group === groupOf(c.pick));
  // By group, then your team's order, then the ranking.
  const ranked = [...all].sort((a, b) => groupAt(a) - groupAt(b) || placed(a.team) - placed(b.team));

  const open = TABS.find((t) => t.tab === tab) ?? TABS[0]!;
  const list = { team, ranked, overall, epa, standings, mark: write || marks ? edits.mark : undefined };
  const settings = <RankingSettings rating={rating} onChange={setRating} outside={outside} />;
  return (
    <div className="page strategy">
      <PageHeading title="Strategy" subtitle={feed.plan?.title || feed.event || "Unassigned reports"} />
      <div>
        <nav className="page-tabs" aria-label="Strategy">
          {TABS.map((t) => (
            <a key={t.label} href={href({ name: "strategy", tab: t.tab })} aria-current={t === open ? "page" : undefined}>
              {t.short ? (
                <>
                  <span className="tab-long">{t.label}</span>
                  <span className="tab-short">{t.short}</span>
                </>
              ) : (
                t.label
              )}
            </a>
          ))}
        </nav>
        <p className="t-body-sm c-muted" style={{ marginTop: 10 }}>
          {open.about}
        </p>
      </div>
      {edits.error && (
        <div className="c-warning" role="alert">
          {edits.error}
        </div>
      )}
      {/* Alliance selection says it beside its count. Teams can be put back from the list too. */}
      {tab !== "selection" && !!marks?.waiting && <MarksStatus queue={marks} offline={!write} />}
      {tab === "match" ? (
        <MatchPlan feed={feed} all={all} team={team} outside={outside} overall={overall} />
      ) : tab === "compare" ? (
        <Compare all={ranked} team={team} overall={overall} epa={epa} standings={standings} teams={compare} onChange={setCompare} feed={feed} />
      ) : tab === "selection" ? (
        <Selection {...list} offline={!write} queue={marks} />
      ) : (
        <PickList
          {...list}
          feed={feed}
          edits={write && edits}
          compared={compare}
          onCompare={(t) => setCompare((teams) => [...teams, t])}
          tools={
            <>
              {feed.loaded && <AiPickList feed={feed} team={team} edits={write && edits} />}
              {settings}
            </>
          }
        />
      )}
      {(tab === "match" || tab === "compare") && settings}
    </div>
  );
}
