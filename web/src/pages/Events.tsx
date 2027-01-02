import { Fragment, useEffect, useMemo, useState } from "react";
import { ScoutingAccuracy } from "../components/official";
import { visibleReports, download, type Write, eventKey, fieldSchema, QUESTION_KINDS, importEvent, planSchema, scoutNames, seasonEvents, seats, shiftFor, shiftSchema, showsPlayed, type Plan, type Tablet } from "../lib/events";
import { eventGames } from "../lib/games";
import { presence, type Presence } from "../lib/noshow";
import { askAgain, cancelRecheck, rechecks, sayAbsent, videoRun } from "../lib/rechecks";
import { href, type EventsTab } from "../lib/router";
import { downloadSnapshot, removeSnapshot, type ReportFeed } from "../lib/useReports";
import { distinctMatchCount, formatReportTime, pluralize, processRobotStats } from "../lib/stats";
import { reviewIndex } from "../lib/strategy";
import { isFrcEventKey } from "../lib/statbotics";
import type { TbaAccess } from "../lib/tba";
import { latestPits, matchName } from "../lib/teamdocs";
import { officialEvent, useTbaAccess, useTbaMatches } from "../lib/useOfficial";
import type { Outbox } from "../lib/useOutbox";
import { ReportTools } from "./ReportTools";

/** "Red 1", for seats written "R1" on tablets. */
const seatName = (seat: string) => (/^[RB][1-3]$/.test(seat) ? `${seat[0] === "R" ? "Red" : "Blue"} ${seat[1]}` : seat);

/** Runs a job and shows how it went: the text it returns, or `message`. */
type Run = (job: () => Promise<unknown>, message?: string) => void;
/** Imports an event and makes it the team's. */
function AddEvent({ raw, write, run, saved, done }: { raw: ReportFeed; write: Write; run: Run; saved: TbaAccess | null; done: (summary: string) => void }) {
  const [key, setKey] = useState("");
  const [token, setToken] = useState("");
  const [title, setTitle] = useState("");
  const [manual, setManual] = useState("");
  const [options, setOptions] = useState<{ key: string; name: string }[]>([]);
  const [year, setYear] = useState(new Date().getFullYear());
  // A key typed here is used once, ahead of the saved one.
  const access: TbaAccess | null = token.trim() ? { kind: "direct", key: token } : saved?.kind === "none" ? null : saved;
  const save = (from: TbaAccess | null) =>
    run(async () => {
      if (!eventKey.safeParse(key).success || ["practice", "unassigned"].includes(key))
        throw Error("Enter a valid event key, such as 2026cocc.");
      const existing = raw.plans?.find((p) => p.event === key);
      const patch: Partial<Plan> = {
        type: "event",
        event: key,
        title: title.trim() || existing?.title || options.find((o) => o.key === key)?.name || key,
        archived: false,
      };
      if (manual.trim()) {
        const lines = manual.trim().split(/\r?\n/);
        const schedule = lines.map((line) => {
          const [match, ...teams] = line.trim().split(/[,\s]+/);
          return { match: match!, teams };
        });
        if (new Set(schedule.map((m) => m.match)).size !== schedule.length) throw Error("Match numbers must be unique.");
        patch.schedule = schedule;
        patch.roster = [...new Set(schedule.flatMap((m) => m.teams))].sort((a, b) => +a - +b);
      }
      let summary = "Event activated.";
      if (from) {
        const imported = await importEvent(key, from);
        Object.assign(patch, imported.patch);
        summary = "Event activated. " + imported.summary;
      }
      if (!planSchema.safeParse(patch).success) throw Error("Each line needs a match number and six different team numbers.");
      await write("event-" + key, patch);
      await write("team-settings", { activeEvent: key });
      setToken("");
      setManual("");
      setTitle("");
      summary += " Tablets will update on their next sync.";
      done(summary);
      return summary;
    });
  const hasKey = !!saved && saved.kind !== "none";
  const tbaKey = (
    <label>
      Blue Alliance read key
      <input
        type="password"
        autoComplete="off"
        value={token}
        onChange={(e) => setToken(e.target.value)}
        placeholder={hasKey ? "Blank: the saved key" : "Used for this import only"}
      />
    </label>
  );
  return (
    <section className="add-event">
      <h2>Add an event</h2>
      <p>
        Its teams and schedule come from The Blue Alliance. The whole team moves to it, and tablets follow on their next sync. Adding the same event
        again updates it and keeps its reports, shifts and questions.
      </p>
      {!hasKey && tbaKey}
      <ol>
        <li>
          <h3>Choose the event</h3>
          <div className="add-choices">
            <div className="work-row">
              <label>
                Season
                <input type="number" min="2000" max="2099" value={year} onChange={(e) => setYear(+e.target.value)} />
              </label>
              <button
                disabled={!access}
                onClick={() =>
                  run(async () => {
                    setOptions(await seasonEvents(year, access!));
                  }, "Choose an event from the list.")
                }
              >
                Find events
              </button>
            </div>
            <span className="c-muted">or</span>
            <label>
              Event key
              <input value={key} onChange={(e) => setKey(e.target.value.trim().toLowerCase())} placeholder="2026cocc" />
            </label>
          </div>
          {options.length > 0 && (
            <select
              aria-label="TBA events"
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setTitle("");
              }}
            >
              <option value="">Choose event</option>
              {options.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.name} · {o.key}
                </option>
              ))}
            </select>
          )}
        </li>
        <li>
          <h3>Make it your team's event</h3>
          <button className="primary" disabled={!key || !access || !!manual.trim()} onClick={() => save(access)}>
            Import and activate
          </button>
        </li>
      </ol>
      <details className="event-more">
        <summary>Not on The Blue Alliance, or no internet?</summary>
        <p>Type an event key of your own above, such as 2026practice1. Then add the schedule here, or leave it empty.</p>
        <label>
          Display name
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Optional" />
        </label>
        <label>
          Schedule
          <textarea rows={4} placeholder="1,9068,254,1619,2102,111,222" value={manual} onChange={(e) => setManual(e.target.value)} />
        </label>
        <p>One line per match: the match number, then red 1 to 3 and blue 1 to 3. This replaces the event's schedule.</p>
        <button disabled={!key} onClick={() => save(null)}>
          Save without importing
        </button>
      </details>
      {hasKey && (
        <details className="event-more">
          <summary>Use another Blue Alliance key this once</summary>
          {tbaKey}
        </details>
      )}
    </section>
  );
}
function Builder({ plan, write, run, raw }: { plan?: Plan; write: Write; run: Run; raw: ReportFeed }) {
  // The newest saved plan, as read just before writing (this page's copy if it can't be read).
  const current = (cur: Record<string, unknown> | null): Plan => {
    const parsed = planSchema.safeParse(cur);
    return parsed.success ? parsed.data : plan!;
  };
  const save = (patch: Partial<Plan> | ((current: Plan) => Partial<Plan>)) =>
    write("event-" + plan!.event, typeof patch === "function" ? (cur) => patch(current(cur)) : patch);
  const names = useMemo(() => scoutNames(raw), [raw]);
  return (
    <>
      {plan && (
        <section>
          <h3>Scout shifts</h3>
          <p>Who watches which robot, by match range. A scout on another range but not this one has a break. Names have to match the ones on the tablets.</p>
          {plan.shifts.length > 0 && (
            <div className="table-wrap">
              <table className="data shift-table">
                <thead>
                  <tr>
                    <th>Matches</th>
                    {seats.map((s) => (
                      <th key={s}>{seatName(s)}</th>
                    ))}
                    <th>
                      <span className="sr-only">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {plan.shifts.map((s) => (
                    <tr key={s.from}>
                      <th scope="row">
                        {s.from}–{s.to}
                      </th>
                      {s.names.map((n, i) => (
                        <td key={i}>{n || <span className="c-muted">Open</span>}</td>
                      ))}
                      <td>
                        <button
                          aria-label={`Remove the shift for matches ${s.from} to ${s.to}`}
                          onClick={() => run(() => save((cur) => ({ shifts: cur.shifts.filter((x) => x.from !== s.from || x.to !== s.to) })))}
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              run(async () => {
                const shift = shiftSchema.safeParse({
                  from: Number(f.get("from")),
                  to: Number(f.get("to")),
                  names: seats.map((s) => f.get(s)),
                }).data;
                const overlaps = (shifts: Plan["shifts"]) => !shift || shifts.some((s) => s.from <= shift.to && s.to >= shift.from);
                if (overlaps(plan.shifts)) throw Error("Check the match range, overlapping shifts or duplicate names.");
                await save((cur) => {
                  // Checked again against the newest plan: another coordinator may have just added one.
                  if (overlaps(cur.shifts)) throw Error("Another coordinator just added an overlapping shift. Check the list and try again.");
                  return { shifts: [...cur.shifts, shift!].sort((a, b) => a.from - b.from) };
                });
                form.reset();
              });
            }}
          >
            <div className="shift-form">
              {["from", "to", ...seats].map((s, i) => (
                <label key={s}>
                  {i === 0 ? "From match" : i === 1 ? "To match" : seatName(s)}
                  {i < 2 ? <input name={s} type="number" min="1" required /> : <input name={s} list="scout-names" autoComplete="off" />}
                </label>
              ))}
            </div>
            <datalist id="scout-names">
              {names.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            <button>Add shift</button>
          </form>
        </section>
      )}
      {plan && (
        <section>
          <h3>Your own questions</h3>
          <p>Extra questions on the match or pit form at this event. Removing one keeps the answers scouts already gave.</p>
          {raw.plans?.some((p) => p.event !== plan.event && p.fields.length > 0) && (
            <label>
              Copy questions from another event
              <select
                value=""
                onChange={(e) => {
                  const other = raw.plans?.find((p) => p.event === e.target.value);
                  if (other)
                    run(() => save((cur) => ({ fields: [...cur.fields, ...other.fields.filter((q) => !cur.fields.some((x) => x.label === q.label))] })));
                }}
              >
                <option value="">Choose event</option>
                {raw.plans
                  .filter((p) => p.event !== plan.event && p.fields.length)
                  .map((p) => (
                    <option key={p.event} value={p.event}>
                      {p.title || p.event}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {plan.fields.map((q) => (
            <div key={q.label} className="question-row">
              <strong>{q.label}</strong>
              <span className="c-muted">
                {q.form === "pit" ? "Pit form" : "Match form"}, {KIND_LABELS[q.kind].toLowerCase()}
                {q.options?.length ? `: ${q.options.join(", ")}` : ""}
              </span>
              <button aria-label={`Remove ${q.label}`} onClick={() => run(() => save((cur) => ({ fields: cur.fields.filter((x) => x.label !== q.label) })))}>Remove</button>
            </div>
          ))}
          <form
            className="work-row"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              run(async () => {
                const { options, ...rest } = Object.fromEntries(f) as Record<string, string>;
                const choices = String(options ?? "").split(",").map((o) => o.trim()).filter(Boolean);
                const q = fieldSchema.parse({ ...rest, ...(rest.kind === "choice" && { options: choices }) });
                if (plan.fields.some((x) => x.label === q.label)) throw Error("Choose a unique question.");
                await save((cur) => ({ fields: [...cur.fields.filter((x) => x.label !== q.label), q] }));
              });
            }}
          >
            <input name="label" aria-label="Question" placeholder="Fuel scored" maxLength={50} required />
            <select name="form" aria-label="Form">
              <option value="match">Match form</option>
              <option value="pit">Pit form</option>
            </select>
            <select name="kind" aria-label="Answer type">
              {QUESTION_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
            <input name="options" aria-label="Choices, separated by commas" placeholder="Choices: Left, Center, Right" maxLength={250} />
            <button>Add question</button>
          </form>
        </section>
      )}
      <section>
        <h3>Team name and color</h3>
        <form
          className="work-row"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            run(() => write("team-settings", Object.fromEntries(f)));
          }}
        >
          <label>
            Team name
            <input name="brand" maxLength={32} defaultValue={raw.settings?.brand} />
          </label>
          <label>
            Accent
            <input type="color" name="color" defaultValue={raw.settings?.color ?? "#d82b39"} />
          </label>
          <button>Save branding</button>
        </form>
      </section>
    </>
  );
}
/** What's keeping a tablet from being ready, in words. */
function tabletProblems(t: Tablet, event: string, now: number): string[] {
  if (now - t.at >= 150_000) return [`Last seen ${formatReportTime(t.at, now)}`];
  return [
    t.event !== event && "On another event",
    !t.ready && "Needs a schedule, scout or seat",
    t.battery < 25 && "Low battery",
    t.pending > 0 && `${t.pending} waiting to upload`,
  ].filter((p): p is string => !!p);
}

type Show = "gaps" | "coming" | "all";

/** What "Check again" needs: only an admin at a live event has it. */
interface Again {
  write: Write;
  run: Run;
  by: string;
}

/** Who's on which robot, and what's been missed: one line a match, one column a seat. */
function Coverage({ feed, now, tba, again }: { feed: ReportFeed; now: number; tba: TbaAccess | null; again?: Again }) {
  const review = useMemo(() => reviewIndex(feed), [feed]);
  const [picked, setPicked] = useState<Show | null>(null);
  const aiOnly = feed.settings?.matchScouting === "ai";
  const games = feed.plan?.schedule ?? [];
  const [through, mark] = useState(-1);
  const last = Math.max(
    through,
    games
      .map(
        (m) =>
          feed.reports.some((r) => r.matchNumber === m.match && showsPlayed(r, m)) ||
          feed.aiMatches.some((a) => a.match === m.match) ||
          feed.gpus.some((g) => g.parallax?.recent.some((j) => j.match?.split("_").pop()?.replace(/^qm/, "") === m.match)),
      )
      .lastIndexOf(true),
  );
  const scouts = useMemo(() => new Map(feed.reports.map((r) => [`${r.matchNumber}/${r.robotNumber}`, r.scouterName])), [feed.reports]);
  // Parallax catches up by itself, so waiting for it isn't something to act on.
  const waiting = (review: string) => review === "Awaiting AI";
  type Cell = ReturnType<typeof review> & Partial<Presence>;
  const missing = (c: Cell) => !c.done && !c.absent && !(aiOnly && waiting(c.review));
  const played = games.map((m, i): Cell[] => m.teams.map((team) => (i <= last ? review(m.match, team) : { team, done: false, review: "" })));
  // Only worth asking The Blue Alliance about when there's a robot to explain.
  const official = useTbaMatches(tba, played.some((cells, i) => i <= last && cells.some(missing)) ? officialEvent(feed) : null);
  const event = feed.event ?? "";
  const was = useMemo(() => presence(feed, event, official.status === "ok" ? official.data : []), [feed, event, official]);
  const rows = games.map((m, i) => ({
    match: m.match,
    played: i <= last,
    shift: shiftFor(feed.plan, m.match),
    cells: played[i]!.map((c): Cell => {
      if (i > last || !missing(c)) return c;
      const found = was(m.match, c.team);
      // Nothing for AI or a scout to find, so it needs no review either.
      return { ...c, ...found, ...(found.absent ? { review: "" } : found.unseen && { review: "Not seen" }) };
    }),
  }));
  const absent = rows.flatMap((r) => r.cells.filter((c) => c.absent).map((c) => ({ match: r.match, team: c.team, said: c.absent === "said" })));
  const gaps = rows.filter((r) => r.played && r.cells.some((c) => missing(c) || (c.review && !waiting(c.review))));
  const lists: Record<Show, typeof rows> = { gaps: [...gaps].reverse(), coming: rows.filter((r) => !r.played), all: rows };
  const show = picked ?? (gaps.length ? "gaps" : lists.coming.length ? "coming" : "all");
  const labels: Record<Show, string> = { gaps: "Needs a look", coming: "Coming up", all: "All matches" };
  const count = (test: (c: Cell) => boolean) => rows.reduce((n, r) => n + (r.played ? r.cells.filter(test).length : 0), 0);
  const missed = count(missing);
  // With people scouting too, a robot Parallax hasn't got to is covered or missing on their account.
  const later = count((c) => !c.done && !c.absent && !missing(c));
  // Matches AI did badly. A missing person's report or a rating that differs isn't something it can fix,
  // nor is a robot its camera never saw.
  const poor = gaps.filter((r) => r.cells.some((c) => c.review === "Low tracking" || c.review === "AI failed")).map((r) => r.match);
  const asked = rechecks(feed, event, now);
  const unasked = poor.filter((m) => !asked.has(m));
  const queued = games.filter((m) => asked.get(m.match)?.state === "waiting").length;
  const gpu = videoRun(feed, event, now);
  const ask = (matches: string[]) =>
    again!.run(
      () => again!.write(`recheck-${event}`, askAgain(event, matches, again!.by, Date.now())),
      `${matches.length === 1 ? `${matchName(matches[0]!)} is` : `${matches.length} matches are`} in line for AI to check again.`,
    );
  /** Seconds AI followed each robot for, by Parallax's share of a 160 s match. */
  const seconds = useMemo(
    () => new Map(feed.ai.flatMap((a) => a.matches.filter((m) => m.coverage != null).map((m) => [`${m.match}/${a.team}`, Math.round(m.coverage! * 160)] as const))),
    [feed.ai],
  );
  const settle = (match: string, team: string, out: boolean) =>
    again!.run(
      () => again!.write(`recheck-${event}`, sayAbsent(event, match, team, out, again!.by, Date.now())),
      out ? `${team} is marked as not playing in ${matchName(match)}.` : `${team} is back on the list for ${matchName(match)}.`,
    );
  /** Where AI's second look at a match is, and what can be done about it. */
  const second = (match: string, cells: Cell[]) => {
    const last = asked.get(match);
    const button = (label: string, act: () => void) =>
      again && (
        <button type="button" aria-label={`${label}: ${matchName(match)}`} onClick={act}>
          {label}
        </button>
      );
    if (!last) return button("Have AI check again", () => ask([match]));
    if (last.state === "running") return <p>AI is checking it again now.</p>;
    if (last.state === "waiting")
      return (
        <>
          <p>Waiting for AI to check it again.</p>
          {button("Cancel", () => again!.run(() => again!.write(`recheck-${event}`, cancelRecheck(event, match)), `AI won't check ${matchName(match)} again.`))}
        </>
      );
    if (last.state === "failed")
      return (
        <>
          <p>AI couldn't check it again {formatReportTime(last.at, now)}.</p>
          {button("Try again", () => ask([match]))}
        </>
      );
    // The same video gives the same answer, so a third look isn't offered.
    const lost = cells.filter((c) => missing(c) && c.review === "Low tracking");
    return (
      <p>
        AI checked it again {formatReportTime(last.at, now)}.
        {now - last.at < 5 * 60_000
          ? " Its new numbers can take a few minutes to get here."
          : lost.length > 0 &&
            ` The most it could follow was ${new Intl.ListFormat("en").format(lost.map((c) => `${c.team} for ${seconds.get(`${match}/${c.team}`) ?? 0} s`))}. Scout ${lost.length === 1 ? "it" : "them"} by hand.`}
      </p>
    );
  };
  return (
    <>
      <section>
        <h3>Tablets</h3>
        {!feed.tablets?.length ? (
          <p>None has checked in yet. Tablets show up here when they sync.</p>
        ) : (
          <ul className="tablets">
            {feed.tablets.map((t) => {
              const problems = tabletProblems(t, feed.event ?? "", now);
              return (
                <li key={t._id}>
                  <strong>{t.scout || `Tablet ${t._id.slice(-5)}`}</strong>
                  <span className="c-muted">
                    {t.seat ? seatName(t.seat) : "No seat"}, {t.battery}%
                  </span>
                  <span className={problems.length ? "c-warning" : "c-success"}>{problems.join(", ") || "Ready"}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section>
        <div className="event-part">
          <h3>{aiOnly ? "Tracked robots" : "Scouted robots"}</h3>
          {games.length > 0 && (
            <label className="played-through">
              Played through
              <select value={through} onChange={(e) => mark(+e.target.value)}>
                <option value="-1">Detect from reports</option>
                {games.map((m, i) => (
                  <option key={m.match} value={i}>
                    {matchName(m.match)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {!games.length ? (
          <p>Import the event's schedule to see who's on which robot, and what's been missed.</p>
        ) : (
          <>
            <p>
              {last < 0
                ? "Nothing's been played yet."
                : missed
                  ? `${pluralize(missed, "robot")} missed in ${pluralize(last + 1, "played match", "played matches")}. Pick one to ${aiOnly ? "scout it by hand" : "scout it from a recording"}.`
                  : later || absent.length
                    ? `Nothing missed in ${pluralize(last + 1, "played match", "played matches")}.`
                    : `Every robot covered in ${pluralize(last + 1, "played match", "played matches")}.`}
              {later > 0 && ` Parallax has ${pluralize(later, "robot")} still to do.`}
            </p>
            {absent.length > 0 && (
              <p>
                Not counted as missed, because {absent.length === 1 ? "it" : "they"} didn't play:{" "}
                {absent.map((a, i) => (
                  <Fragment key={`${a.match}/${a.team}`}>
                    {i > 0 && ", "}
                    <a href={href({ name: "scout", match: a.match, team: a.team })}>
                      {a.team} in {matchName(a.match)}
                    </a>
                    {a.said && again && (
                      <button type="button" className="inline-undo" aria-label={`Undo: ${a.team} didn't play in ${matchName(a.match)}`} onClick={() => settle(a.match, a.team, false)}>
                        Undo
                      </button>
                    )}
                  </Fragment>
                ))}
                .
              </p>
            )}
            <div className="seg" role="group" aria-label="Which matches">
              {(["gaps", "coming", "all"] as const).map((s) => (
                <button key={s} type="button" aria-pressed={show === s} onClick={() => setPicked(s)}>
                  {labels[s]} ({lists[s].length})
                </button>
              ))}
            </div>
            {show === "gaps" && again && (unasked.length > 0 || queued > 0) && (
              <div className="ai-again">
                {unasked.length > 0 && (
                  <button type="button" onClick={() => ask(unasked)}>
                    Have AI check {unasked.length === 1 ? matchName(unasked[0]!) : `${unasked.length} matches`} again
                  </button>
                )}
                <p>
                  {queued > 0 && `${pluralize(queued, "match is", "matches are")} waiting. `}
                  {gpu === "on" ? (
                    "The GPU does these when it has no new match to do."
                  ) : gpu === "old" ? (
                    "The computer analysing this event needs its Resonance update before it can do these."
                  ) : (
                    <>
                      No GPU is analysing this event now. These wait until <a href={href({ name: "ai" })}>someone starts one</a>.
                    </>
                  )}
                </p>
              </div>
            )}
            {!lists[show].length ? (
              <p>{show === "gaps" ? "No gaps." : "No matches left to play."}</p>
            ) : (
              <div className="table-wrap">
                <table className="coverage">
                  <thead>
                    <tr>
                      <th>Match</th>
                      {seats.map((s) => (
                        <th key={s}>{seatName(s)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {lists[show].map((r) => (
                      <Fragment key={r.match}>
                        <tr>
                          <th scope="row">
                            <a href={href({ name: "matches", match: r.match })}>{matchName(r.match)}</a>
                          </th>
                          {r.cells.map((c, j) => (
                            <td key={c.team} className={!r.played ? "" : c.done ? "done" : c.absent ? "absent" : missing(c) ? "missing" : ""}>
                              <a href={href({ name: "scout", match: r.match, team: c.team })}>
                                <b>{c.team}</b>
                                <span>
                                  {c.done ? (
                                    scouts.get(`${r.match}/${c.team}`) || "Covered"
                                  ) : c.absent ? (
                                    "Didn't play"
                                  ) : r.played && missing(c) ? (
                                    <>
                                      Missing{r.shift?.names[j] && <i>, {r.shift.names[j]}</i>}
                                    </>
                                  ) : (
                                    r.shift?.names[j]
                                  )}
                                </span>
                                {c.review && <small className={waiting(c.review) ? "c-muted" : "c-warning"}>{c.review}</small>}
                                {c.dq && !c.absent && <small className="c-warning">Disqualified</small>}
                              </a>
                            </td>
                          ))}
                        </tr>
                        {show === "gaps" && (again || asked.has(r.match)) && (poor.includes(r.match) || r.cells.some((c) => c.unseen)) && (
                          <tr className="ai-look">
                            <td />
                            <td colSpan={6}>
                              <div>
                                {poor.includes(r.match) && second(r.match, r.cells)}
                                {again &&
                                  r.cells
                                    .filter((c) => c.unseen)
                                    .map((c) => (
                                      <button key={c.team} type="button" aria-label={`Mark ${c.team} as not playing in ${matchName(r.match)}`} onClick={() => settle(r.match, c.team, true)}>
                                        Mark {c.team} as not playing
                                      </button>
                                    ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}

/** How each answer type reads in the builder. Counters and choices are taps, so they're quickest to fill during a match. */
const KIND_LABELS: Record<(typeof QUESTION_KINDS)[number], string> = {
  counter: "Counter (+ and −)",
  choice: "Choice (tap one)",
  rating: "Rating 1 to 5",
  number: "Number (typed)",
  text: "Text",
  check: "Yes or no",
};

export function Events({
  raw,
  feed,
  write,
  admin,
  view,
  practice,
  toggle,
  now,
  outbox,
  by,
  correct,
  team,
  tab,
  added,
  onAdded,
}: {
  tab?: EventsTab;
  /** What adding an event did, for the page that opens once it's the active one. */
  added?: string;
  onAdded: (summary: string) => void;
  raw: ReportFeed;
  feed: ReportFeed;
  write?: Write;
  admin: boolean;
  view: (v?: string) => void;
  practice: boolean;
  toggle: () => void;
  now: number;
  outbox: Outbox;
  by: string;
  correct?: Write;
  team: string;
}) {
  const [message, setMessage] = useState(""),
    [robot, setRobot] = useState("");
  useEffect(() => setMessage(""), [tab]);
  const run: Run = async (job, msg = "Saved") => {
    setMessage("Working…");
    try {
      const done = await job();
      setMessage(typeof done === "string" ? done : msg);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };
  const reports = visibleReports(raw);
  const active = raw.settings?.activeEvent ?? "";
  const viewing = feed.event ?? "";
  const aiOnly = feed.settings?.matchScouting === "ai";
  const canEdit = admin && write && !practice;
  const tba = useTbaAccess();
  const planFor = (k: string) => raw.plans?.find((p) => p.event === k);
  const loose = [...reports, ...raw.pits].some((r) => !r.event);
  const keys = [
    ...new Set([
      active,
      viewing,
      ...(raw.plans ?? []).map((p) => p.event),
      ...reports.map((r) => r.event ?? ""),
      ...raw.pits.map((p) => p.event ?? ""),
      ...raw.ai.map((a) => a.event),
    ]),
  ]
    // Reports from before events existed. Without any there's nothing to look at.
    .filter((k) => k || loose)
    .sort((a, b) => Number(!!planFor(a)?.archived) - Number(!!planFor(b)?.archived));
  const plan = feed.plan;
  const games = useMemo(() => eventGames(feed, null), [feed]);
  const nameOf = (k: string) => planFor(k)?.title || k || "Unassigned reports";
  /** Nothing to show until there's an event, so the form comes first. */
  const adding = canEdit && (tab === "add" || (!viewing && !loose));
  const shown = message || (!tab && added);
  const finished = (summary: string) => {
    view();
    onAdded(summary);
    // A slow import can finish after they've gone to another page.
    if (window.location.hash === href({ name: "events", tab: "add" })) window.location.hash = href({ name: "events" });
  };
  const facts = [
    plan?.roster.length && pluralize(plan.roster.length, "team"),
    games.length && pluralize(games.length, "match", "matches"),
    games.length && `${games.filter((g) => g.played).length} played`,
    aiOnly ? feed.aiMatches.length && `${feed.aiMatches.length} analysed` : pluralize(feed.reports.length, "match report"),
    feed.pits.length && pluralize(latestPits(feed.pits).size, "pit visit"),
  ].filter(Boolean);
  const tabs: [EventsTab | undefined, string][] = [
    [undefined, "Coverage"],
    ["shifts", "Shifts and questions"],
    ["reports", "Reports"],
    ...(aiOnly ? [] : ([["accuracy", "Accuracy"]] as [EventsTab, string][])),
  ];
  const exports = (aiOnly ? ["pit"] : ["match", "pit"]).map((type) => (
    <button
      key={type}
      onClick={() => {
        const rows = type === "match" ? feed.reports : feed.pits;
        const records = rows.map((r) =>
          Object.fromEntries([
            ...Object.entries(r).filter(([k]) => !["answers", "history", "rev", "photo"].includes(k)),
            ...Object.entries(r.answers ?? {}).map(([k, v]) => ["Custom · " + k, v]),
          ]),
        );
        const headers = [...new Set(records.flatMap(Object.keys))];
        download(type + "-" + (feed.event || "legacy"), [headers, ...records.map((r) => headers.map((h) => r[h]))]);
      }}
    >
      Export {type} CSV
    </button>
  ));
  return (
    <div className="page work events-page">
      <header className="events-list">
        <h1>Events</h1>
        {practice ? (
          <p>You're on made-up data. Nothing here is saved.</p>
        ) : (
          <nav aria-label="Events">
            {keys.map((k) => {
              const stats = robot ? processRobotStats(reports.filter((r) => (r.event ?? "") === k && r.robotNumber === robot))[0] : undefined;
              const ai = robot ? raw.ai.find((a) => a.event === k && a.team === robot) : undefined;
              const count = aiOnly ? raw.aiMatches.filter((m) => m.event === k).length : reports.filter((r) => (r.event ?? "") === k).length;
              return (
                <button key={k} data-event={k} aria-pressed={!adding && k === viewing} onClick={() => { view(k === active ? undefined : k); if (tab === "add") window.location.hash = href({ name: "events" }); }}>
                  <b>{nameOf(k)}</b>
                  <span>
                    {robot
                      ? [stats && `${distinctMatchCount(stats.matches)} matches, ${stats.totalPerformance.toFixed(2)} composite`, ai && `${ai.summary.cyclesTeleop} cycles`]
                          .filter(Boolean)
                          .join(", ") || `No ${robot} here`
                      : pluralize(count, aiOnly ? "AI match" : "report", aiOnly ? "AI matches" : "reports")}
                  </span>
                  {k === active && k && <em>Active</em>}
                  {planFor(k)?.archived && <span>Archived</span>}
                </button>
              );
            })}
          </nav>
        )}
        {canEdit && (
          <a className="add-link" href={href({ name: "events", tab: "add" })} aria-current={adding ? "page" : undefined}>
            + Add an event
          </a>
        )}
      </header>
      <div className="event-detail">
        {shown && (
          <div role="status" className="work-message">
            {shown}
          </div>
        )}
        {adding ? (
          <AddEvent raw={raw} write={write} run={run} saved={tba} done={finished} />
        ) : (
          <>
            <div className="event-title">
              <div>
                <h2>{plan?.title || nameOf(viewing)}</h2>
                <p>
                  {viewing && viewing !== nameOf(viewing) && !practice ? `${viewing}. ` : ""}
                  {facts.join(", ")}
                  {facts.length > 0 && "."}
                </p>
              </div>
              <div className="event-actions">
                {canEdit && viewing === active && isFrcEventKey(viewing) && tba && tba.kind !== "none" && (
                  <button
                    onClick={() =>
                      run(async () => {
                        const { patch, summary } = await importEvent(viewing, tba);
                        await write("event-" + viewing, { type: "event", event: viewing, ...patch });
                        return summary;
                      })
                    }
                  >
                    Update from TBA
                  </button>
                )}
                {canEdit && planFor(viewing) && viewing !== active && (
                  <>
                    {!planFor(viewing)!.archived && (
                      <button
                        onClick={() =>
                          run(async () => {
                            await write("team-settings", { activeEvent: viewing });
                            view();
                          })
                        }
                      >
                        Make this the active event
                      </button>
                    )}
                    <button onClick={() => run(() => write("event-" + viewing, { archived: !planFor(viewing)!.archived }))}>
                      {planFor(viewing)!.archived ? "Restore" : "Archive"}
                    </button>
                  </>
                )}
              </div>
            </div>
            <nav className="page-tabs" aria-label="This event">
              {tabs.map(([t, label]) => (
                <a key={label} href={href({ name: "events", tab: t })} aria-current={tab === t || (!t && tab === "add") ? "page" : undefined}>
                  {label}
                </a>
              ))}
            </nav>
            {(!tab || tab === "add") && <Coverage feed={feed} now={now} tba={tba} again={canEdit && viewing === active && viewing ? { write, run, by } : undefined} />}
            {tab === "shifts" &&
              (canEdit && active === viewing ? (
                <>
                  <Builder raw={raw} plan={plan} write={write} run={run} />
                  {!plan && <p>Add an event first to set up shifts and questions.</p>}
                </>
              ) : (
                <p>{canEdit ? "Shifts and questions can only be changed on the active event." : "Only an admin can change shifts and questions, on the active event."}</p>
              ))}
            {tab === "accuracy" && <ScoutingAccuracy feed={feed} />}
            {tab === "reports" && (
              <ReportTools
                feed={feed}
                outbox={outbox}
                correct={correct}
                by={by}
                team={team}
                run={run}
                now={now}
                action={<div className="event-actions">{exports}</div>}
                transferable={!practice && raw.status !== "demo" && viewing === active}
              />
            )}
          </>
        )}
      </div>
      <aside className="events-more" aria-label="More">
        {!practice && keys.length > 1 && (
          <label>
            Look a team up at every event
            <input placeholder="Team number" inputMode="numeric" value={robot} onChange={(e) => setRobot(e.target.value.trim())} />
          </label>
        )}
        <div>
          <button onClick={toggle}>{practice ? "End practice" : "Start practice"}</button>
          {!practice && <p>Try scouting and strategy on made-up data.</p>}
        </div>
        {!practice && raw.scope && raw.status !== "demo" && (
          <details>
            <summary>Offline copy</summary>
            <p>Keeps every event, report, pick list and path on this device, for when there's no internet. Save it again before you go. Use a device you trust.</p>
            <div className="event-actions">
              <button disabled={raw.status !== "live"} onClick={() => run(() => downloadSnapshot(raw), "Offline copy saved.")}>
                Download offline copy
              </button>
              <button onClick={() => run(() => removeSnapshot(raw.scope!), "Offline copy removed. Reload to clear the current view.")}>
                Remove copy
              </button>
            </div>
          </details>
        )}
      </aside>
    </div>
  );
}
