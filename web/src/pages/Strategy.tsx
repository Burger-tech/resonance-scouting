import { useMemo, useState } from "react";
import { Card, PageHeading } from "../components/ui";
import { AutoMap } from "../components/ai";
import { download, type Patch, type Write, type PickEntry } from "../lib/events";
import { aiOrderPatch, autoRisks, candidates, confidence, prediction, starts, suggestedPicks, type Candidate } from "../lib/strategy";
import { InsightsCredit, insightsHint } from "../components/insights";
import { isFlagged } from "../lib/stats";
import type { ReportFeed } from "../lib/useReports";
import { outsideLine } from "../components/official";
import { formatEpa } from "../lib/statbotics";
import { outsideStatus, useOutsideNumbers, type OutsideNumbers } from "../lib/useOfficial";
import { DEFAULT_WEIGHTS, eventMeasures, formatOverall, overallRanks } from "../lib/overall";

function Detail({ c, outside }: { c: Candidate; outside: OutsideNumbers }) {
  const stats = c.stats;
  const official = outsideLine(c.team, outside);
  return (
    <article className="robot-summary">
      <h3>
        <a href={"#/teams/" + c.team}>{c.team}</a> <small>{c.games.length} matches</small>
      </h3>
      {c.pit?.photo && <img src={c.pit.photo} alt={"Robot " + c.team} />}
      <p>
        Auto {stats?.avgAuto.toFixed(1) ?? "—"} · Teleop {stats?.avgTeleop.toFixed(1) ?? "—"}
      </p>
      {stats && (
        <p>
          Recent ratings{" "}
          {c.games
            .slice(-5)
            .map((g) => ((Number(g.autoPerformance) * 0.75 + Number(g.pointScoring)) / 1.75).toFixed(1))
            .join(" → ")}
        </p>
      )}
      {official && <p title="Statbotics EPA, The Blue Alliance OPR and event rank">{official}</p>}
      {c.ai && (
        <p>
          {c.cycles ?? "—"} cycles · {c.ai.summary.cycleS ?? "—"} s per trip
        </p>
      )}
      <p>{c.pit ? [c.pit.drivetrain, c.pit.endgame, c.pit.scoring].filter(Boolean).join(" · ") : "No pit visit"}</p>
      <p>
        {c.defense ? "Heavy defense · " : ""}
        {c.issues} matches with issues
      </p>
      {c.notes
        .filter(isFlagged)
        .slice(0, 2)
        .map((r) => (
          <p key={r.id} className="c-warning">
            M{r.matchNumber} · {r.special}
          </p>
        ))}
      {c.notes.find((r) => r.text)?.text && <p>{c.notes.find((r) => r.text)?.text}</p>}
      {c.pick?.note && <p className="c-success">{c.pick.note}</p>}
    </article>
  );
}
function Alliance({ feed, group, title, outside }: { feed: ReportFeed; group: Candidate[]; title: string; outside: OutsideNumbers }) {
  const risks = useMemo(
    () =>
      autoRisks(
        group.map((c) => c.team),
        feed.aiMatches,
      ),
    [group, feed.aiMatches],
  );
  const positions = starts(group.map((c) => c.pit));
  return (
    <Card>
      <h2 className="t-title">{title}</h2>
      <p className="forecast">{prediction(group)}</p>
      <div className="work-grid">
        {group.map((c, i) => (
          <div key={c.team}>
            <Detail c={c} outside={outside} />
            <strong>Start · {positions[i] || "Confirm with drivers"}</strong>
            {feed.aiMatches.some((m) => m.robots.some((r) => r.team === c.team)) && <AutoMap team={c.team} paths={feed.aiMatches} compact />}
          </div>
        ))}
      </div>
      <h3>Autonomous compatibility</h3>
      {risks.length ? (
        risks.map((r) => (
          <p key={r} className="c-warning">
            {r}
          </p>
        ))
      ) : (
        <p>No close approaches in compared paths.</p>
      )}
    </Card>
  );
}
function Briefing({ feed, all, team, outside }: { feed: ReportFeed; all: Candidate[]; team: string; outside: OutsideNumbers }) {
  const [match, set] = useState("");
  const games = feed.plan?.schedule ?? [];
  const played = new Set([
    ...feed.reports.map((r) => r.matchNumber),
    ...feed.aiMatches.map((m) => m.match),
    ...feed.ai.flatMap((a) => a.matches.map((m) => m.match)),
  ]);
  const pending = games.slice(games.map((m) => played.has(m.match)).lastIndexOf(true) + 1);
  const current = games.find((m) => m.match === match) ?? pending.find((m) => m.teams.includes(team)) ?? pending[0] ?? games.at(-1);
  if (!current)
    return (
      <Card>
        <a href="#/events">Import a schedule in Events</a> for upcoming alliance briefings.
      </Card>
    );
  return (
    <>
      <label>
        Match{" "}
        <select value={current.match} onChange={(e) => set(e.target.value)}>
          {games.map((m) => (
            <option key={m.match} value={m.match}>
              M{m.match} {m.teams.includes(team) ? "· Your match" : ""} {m.time ? new Date(m.time * 1000).toLocaleTimeString() : ""}
            </option>
          ))}
        </select>
      </label>
      <p>
        Forecast uses your weighted ratings or AI cycles if all three robots have tracking. Confidence follows the least observed robot.
        Suggested starts come from pit visits. Confirm routines with your partners.
      </p>
      {["Red", "Blue"].map((title, i) => {
        const lineup = current.teams.slice(i * 3, i * 3 + 3);
        return (
          <Alliance
            key={title}
            title={title + (lineup.includes(team) ? " · Your alliance" : "")}
            feed={feed}
            outside={outside}
            group={lineup.map((t) => all.find((c) => c.team === t)!)}
          />
        );
      })}
    </>
  );
}

function AiPickList({ feed, team, save }: { feed: ReportFeed; team: string; save?: Write }) {
  const [saving, setSaving] = useState(false);
  const data = feed.aiInsights[0];
  const plan = feed.plan;
  if (!data || !data.ownTeam) {
    return (
      <Card>
        <strong>AI pick list</strong> · <small>{data ? "The agent doesn’t know your team number yet." : insightsHint(feed)}</small>
      </Card>
    );
  }
  const picks = suggestedPicks(data, team);
  const drafted = new Set(feed.picks?.filter((p) => p.selected).map((p) => p.team));
  async function apply() {
    if (!save || !plan || !data || saving) return;
    if (plan.order.length && !window.confirm("Replace your team’s manual pick order with this list? Unlisted teams stay at the end. Notes and drafted marks won’t change.")) return;
    setSaving(true);
    try {
      await save("event-" + plan.event, aiOrderPatch(plan, data, team));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Card>
      <details style={{ border: 0, padding: 0 }}>
        <summary><strong>AI pick list</strong> · For team {data.ownTeam}</summary>
        <InsightsCredit data={data} />
        {data.summary && <p>{data.summary}</p>}
        {data.notes.length > 0 && <p>{data.notes.join(" ")}</p>}
        {picks.length === 0 ? <p>No partners suggested yet.</p> : (
          <>
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Rank</th><th>Team</th><th>Role</th><th>Reason</th></tr></thead>
                <tbody>
                  {picks.map((p) => (
                    <tr key={p.team} className={drafted.has(p.team) ? "drafted" : ""}>
                      <td>{p.rank}</td>
                      <td><a className="team-num" href={"#/teams/" + p.team}>{p.team}</a>{drafted.has(p.team) && " · Drafted"}</td>
                      <td>{p.role === "first" ? "First" : p.role === "second" ? "Second" : "Either"}</td>
                      <td style={{ overflowWrap: "anywhere" }}>{p.reason || "No reason supplied."}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="work-row">
              {save && plan && !plan.archived && plan.event === data.event ? (
                <button onClick={apply} disabled={saving}>{saving ? "Saving…" : "Apply AI order"}</button>
              ) : <small>{!plan ? "Set up an event to apply this order." : "Read only"}</small>}
            </div>
          </>
        )}
      </details>
    </Card>
  );
}

export function Strategy({ feed, write, team }: { feed: ReportFeed; write?: Write; team: string }) {
  const [tab, change] = useState("Pick list");
  const [auto, setAuto] = useState(75),
    [tele, setTele] = useState(100),
    [epaWeight, setEpaWeight] = useState(DEFAULT_WEIGHTS.epa * 2),
    [oprWeight, setOprWeight] = useState(DEFAULT_WEIGHTS.opr * 2),
    [recent, setRecent] = useState(0);
  const [filters, setFilters] = useState<string[]>([]);
  const [compare, setCompare] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [drag, setDrag] = useState("");
  const scouted = useMemo(() => candidates(feed, recent, auto, tele), [feed, recent, auto, tele]);
  const outside = useOutsideNumbers(feed);
  const epa = outside.epa.status === "ok" ? outside.epa.data : null;
  const standings = outside.standings.status === "ok" ? outside.standings.data : null;
  // Score order: scouting weighed with Statbotics EPA and TBA OPR (each a percentile at the event).
  // Scouting counts 100; the sliders set the outside numbers against it.
  const overall = useMemo(() => {
    const m = eventMeasures(epa, standings);
    return overallRanks(
      scouted.map((c) => ({ team: c.team, scouting: c.score })),
      m.epa,
      m.opr,
      { scouting: auto + tele > 0 ? 100 : 0, epa: epaWeight, opr: oprWeight },
    );
  }, [scouted, epa, standings, auto, tele, epaWeight, oprWeight]);
  const all = useMemo(() => [...scouted].sort((a, b) => overall.get(a.team)!.rank - overall.get(b.team)!.rank), [scouted, overall]);
  const order = feed.plan?.order ?? [];
  const ranked = [...all].sort(
    (a, b) => (order.includes(a.team) ? order.indexOf(a.team) : Infinity) - (order.includes(b.team) ? order.indexOf(b.team) : Infinity),
  );
  const tests: Record<string, (c: Candidate) => boolean> = {
    Available: (c) => !c.pick?.selected,
    Favorites: (c) => !!c.pick?.favorite,
    First: (c) => c.pick?.preference === "First",
    Second: (c) => c.pick?.preference === "Second",
    Reliable: (c) => c.games.length >= 3 && !c.issues,
    "Auto 4+": (c) => (c.stats?.avgAuto ?? 0) >= 4,
    Defense: (c) => c.defense,
    "Teleop 4+": (c) => (c.stats?.avgTeleop ?? 0) >= 4,
  };
  const visible = ranked.filter((c) => filters.every((f) => tests[f]!(c)));
  const save = async (id: string, patch: Patch) => {
    setError("");
    try {
      await write?.(id, patch);
    } catch (e) {
      setError(String(e));
    }
  };
  const patch = (team: string, p: Partial<PickEntry>) =>
    save("pick-" + (feed.event || "unassigned") + "-" + team, { type: "pick", team, event: feed.event ?? "", ...p });
  function move(from: string, to: string) {
    const next = ranked.map((c) => c.team);
    const i = next.indexOf(from),
      j = next.indexOf(to);
    if (i < 0 || j < 0 || i === j) return;
    next.splice(i, 1);
    next.splice(j, 0, from);
    // Moved within the newest saved order, so another coordinator's move just before isn't undone.
    void save("event-" + feed.event, (cur) => {
      const saved = Array.isArray(cur?.order) ? (cur.order as unknown[]).filter((t): t is string => typeof t === "string") : [];
      const shown = ranked.map((c) => c.team); // as on screen, before this move
      const base = [...saved.filter((t) => shown.includes(t)), ...shown.filter((t) => !saved.includes(t))];
      const a = base.indexOf(from),
        b = base.indexOf(to);
      if (a < 0 || b < 0) return { order: next };
      base.splice(a, 1);
      base.splice(b, 0, from);
      return { order: base };
    });
  }
  const sortable = !!write && !!feed.plan;
  return (
    <div className="page work">
      <PageHeading title="Strategy" subtitle={feed.plan?.title || feed.event || "Unassigned reports"} />
      <div className="work-row">
        {["Pick list", "Compare", "Match briefing"].map((t) => (
          <button key={t} aria-pressed={t === tab} onClick={() => change(t)}>
            {t}
            {t === "Compare" ? " · " + compare.length : ""}
          </button>
        ))}
      </div>
      {tab === "Pick list" && feed.loaded && <AiPickList feed={feed} team={team} save={write && save} />}
      {error && <p role="alert">{error}</p>}
      <Card>
        <div className="work-row">
          <label>
            Match window
            <select value={recent} onChange={(e) => setRecent(+e.target.value)}>
              <option value="0">Full event</option>
              <option value="3">Last three</option>
              <option value="5">Last five</option>
            </select>
          </label>
          <label>
            Auto weight · {auto}
            <input type="range" value={auto} onChange={(e) => setAuto(+e.target.value)} />
          </label>
          <label>
            Teleop weight · {tele}
            <input type="range" value={tele} onChange={(e) => setTele(+e.target.value)} />
          </label>
          <label title="How much Statbotics' EPA counts against your scouting (which counts 100)">
            EPA weight · {epaWeight}
            <input type="range" value={epaWeight} onChange={(e) => setEpaWeight(+e.target.value)} />
          </label>
          <label title="How much The Blue Alliance's OPR counts against your scouting (which counts 100)">
            OPR weight · {oprWeight}
            <input type="range" value={oprWeight} onChange={(e) => setOprWeight(+e.target.value)} />
          </label>
          <button
            onClick={() => {
              setAuto(75);
              setTele(100);
              setEpaWeight(DEFAULT_WEIGHTS.epa * 2);
              setOprWeight(DEFAULT_WEIGHTS.opr * 2);
              setRecent(0);
            }}
          >
            Reset weights
          </button>
        </div>
        <small>
          {auto + tele
            ? "Scores use a weighted average out of five. Confidence is low for 1–2 matches, medium for 3–4 and high from 5."
            : "Increase a weight to see ratings."}{" "}
          The list is ranked by Overall: your score with Statbotics EPA and TBA OPR, each as a percentile at the event, weighed by the sliders (scouting counts 100).
          {outsideStatus(outside).length ? " " + outsideStatus(outside).join(" ") : ""}
        </small>
      </Card>
      {tab === "Match briefing" ? (
        <Briefing feed={feed} all={all} team={team} outside={outside} />
      ) : tab === "Compare" ? (
        <>
          <div className="work-row">
            {all.map((c) => (
              <button
                key={c.team}
                aria-pressed={compare.includes(c.team)}
                onClick={() => setCompare(compare.includes(c.team) ? compare.filter((t) => t !== c.team) : [...compare, c.team])}
              >
                {c.team}
              </button>
            ))}
          </div>
          {!compare.length && <p>Choose teams to compare their current form, pit capabilities and reliability.</p>}
          <div className="work-grid">
            {all
              .filter((c) => compare.includes(c.team))
              .map((c) => (
                <Card key={c.team}>
                  <Detail c={c} outside={outside} />
                </Card>
              ))}
          </div>
        </>
      ) : (
        <>
          <div className="work-row">
            {Object.keys(tests).map((f) => (
              <button
                key={f}
                aria-pressed={filters.includes(f)}
                onClick={() => setFilters(filters.includes(f) ? filters.filter((x) => x !== f) : [...filters, f])}
              >
                {f}
              </button>
            ))}
          </div>
          <div className="work-row">
            <button
              onClick={() =>
                download("picks-" + (feed.event || "legacy"), [
                  ["Rank", "Team", "Overall", "Score", "EPA", "OPR", "Matches", "Auto", "Teleop", "Cycles", "Issues", "Defense", "Favorite", "Pick", "Selected", "Notes"],
                  ...visible.map((c) => [
                    ranked.indexOf(c) + 1,
                    c.team,
                    overall.get(c.team)?.score == null ? "" : Math.round(overall.get(c.team)!.score!),
                    c.score,
                    epa?.get(c.team)?.total ?? "",
                    standings?.get(c.team)?.opr?.opr ?? "",
                    c.games.length,
                    c.stats?.avgAuto,
                    c.stats?.avgTeleop,
                    c.cycles,
                    c.issues,
                    c.defense,
                    !!c.pick?.favorite,
                    c.pick?.preference,
                    !!c.pick?.selected,
                    c.pick?.note,
                  ]),
                ])
              }
            >
              Export visible CSV
            </button>
            {sortable && order.length > 0 && <button onClick={() => save("event-" + feed.event, { order: [] })}>Return to score order</button>}
            <small>
              {order.length ? "Manual order" : "Overall order (scouting, EPA and OPR) · AI cycles break ties"}
              {sortable ? " · Drag or use arrows to reorder" : !feed.plan ? " · Set up an event for manual ordering" : " · Read only"}
            </small>
          </div>
          <Card flush>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    {["Rank", "Team", "Overall", "Score / 5", "Confidence", "Issues", "Favorite", "Pick", "Drafted", "Shared notes"].map((t) => (
                      <th key={t}>{t}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((c, i) => (
                    <tr
                      key={c.team}
                      className={c.pick?.selected ? "drafted" : ""}
                      draggable={sortable}
                      onDragStart={() => setDrag(c.team)}
                      onDragEnd={() => setDrag("")}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        move(drag, c.team);
                      }}
                    >
                      <td>
                        {ranked.indexOf(c) + 1}{" "}
                        {sortable && (
                          <>
                            {[-1, 1].map((d) => (
                              <button
                                key={d}
                                aria-label={(d < 0 ? "Move up " : "Move down ") + c.team}
                                disabled={!visible[i + d]}
                                onClick={() => move(c.team, visible[i + d]!.team)}
                              >
                                {d < 0 ? "↑" : "↓"}
                              </button>
                            ))}
                          </>
                        )}
                      </td>
                      <td>
                        <a className="team-num" href={"#/teams/" + c.team}>
                          {c.team}
                        </a>
                      </td>
                      <td title="Out of 100: your score, EPA and OPR as percentiles at this event, weighed by the sliders">
                        {formatOverall(overall.get(c.team))}
                      </td>
                      <td>
                        {c.score?.toFixed(2) ?? "—"}
                        {c.ai && <small> · {c.cycles ?? "—"} cycles</small>}
                        {epa?.get(c.team)?.total != null && <small title="Statbotics EPA"> · EPA {formatEpa(epa.get(c.team)!.total)}</small>}
                        {standings?.get(c.team)?.opr?.opr != null && (
                          <small title="The Blue Alliance OPR"> · OPR {formatEpa(standings.get(c.team)!.opr!.opr)}</small>
                        )}
                      </td>
                      <td>
                        {confidence(c.games.length || c.trackedCount)} · {c.games.length || c.trackedCount}
                        {!c.games.length && c.trackedCount > 0 ? " AI" : ""}
                      </td>
                      <td>
                        {c.issues}
                        {c.defense ? " · DEF" : ""}
                      </td>
                      <td>
                        <button
                          aria-label={"Favorite " + c.team}
                          disabled={!write}
                          aria-pressed={!!c.pick?.favorite}
                          onClick={() => patch(c.team, { favorite: !c.pick?.favorite })}
                        >
                          {c.pick?.favorite ? "★" : "☆"}
                        </button>
                      </td>
                      <td>
                        <select
                          aria-label={"Pick " + c.team}
                          disabled={!write}
                          value={c.pick?.preference ?? "Any"}
                          onChange={(e) => patch(c.team, { preference: e.target.value as PickEntry["preference"] })}
                        >
                          {["Any", "First", "Second"].map((v) => (
                            <option key={v}>{v}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input
                          aria-label={"Drafted " + c.team}
                          type="checkbox"
                          disabled={!write}
                          checked={!!c.pick?.selected}
                          onChange={(e) => patch(c.team, { selected: e.target.checked })}
                        />
                      </td>
                      <td>
                        <input
                          aria-label={"Notes " + c.team}
                          key={c.pick?.note}
                          readOnly={!write}
                          placeholder="Add note"
                          defaultValue={c.pick?.note}
                          onBlur={(e) => {
                            if (e.target.value !== (c.pick?.note ?? "")) void patch(c.team, { note: e.target.value });
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!visible.length && (
              <p className="card-body">
                {all.length ? "No teams match those filters." : "Import an event or scout a robot to start your list."}
              </p>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
