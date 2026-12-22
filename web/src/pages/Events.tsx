import { useMemo, useState } from "react";
import { Card, PageHeading } from "../components/ui";
import { ScoutingAccuracy } from "../components/official";
import { visibleReports, download, type Write, eventKey, fieldSchema, QUESTION_KINDS, importEvent, planSchema, scoutNames, seasonEvents, seats, shiftFor, shiftSchema, type Plan } from "../lib/events";
import { downloadSnapshot, removeSnapshot, type ReportFeed } from "../lib/useReports";

import { distinctMatchCount, formatReportTime, processRobotStats } from "../lib/stats";
import { reviewIndex } from "../lib/strategy";
import { isFrcEventKey } from "../lib/statbotics";
import type { TbaAccess } from "../lib/tba";
import { useTbaAccess } from "../lib/useOfficial";
import type { Outbox } from "../lib/useOutbox";
import { ReportTools } from "./ReportTools";

/** Runs a job and shows how it went: the text it returns, or `message`. */
type Run = (job: () => Promise<unknown>, message?: string) => void;
function Setup({ raw, write, run, saved }: { raw: ReportFeed; write: Write; run: Run; saved: TbaAccess | null }) {
  const [key, setKey] = useState(raw.settings?.activeEvent ?? "");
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
      return summary + " Tablets will update on their next sync.";
    });
  return (
    <Card>
      <h2>Set active event</h2>
      <p>Import from The Blue Alliance, or save a key of your own without importing. Importing the same event again updates its schedule and keeps reports and assignments.</p>
      <div className="work-row">
        <label>
          TBA read key
          <input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={saved?.kind === "auth" ? "Blank: the team's saved key" : saved?.kind === "direct" ? "Blank: the key saved here" : "Used for this import only"}
          />
        </label>
        <label>
          Season
          <input type="number" min="2000" max="2099" value={year} onChange={(e) => setYear(+e.target.value)} />
        </label>
        <button
          disabled={!access}
          onClick={() =>
            run(async () => {
              setOptions(await seasonEvents(year, access!));
            }, "Choose an event below.")
          }
        >
          Find events
        </button>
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
      <div className="work-row">
        <label>
          Event key
          <input value={key} onChange={(e) => setKey(e.target.value.trim().toLowerCase())} placeholder="2026cocc" />
        </label>
        <label>
          Display name
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Optional" />
        </label>
        <button disabled={!key || !access || !!manual.trim()} onClick={() => save(access)}>
          Import and activate
        </button>
        <button disabled={!key} onClick={() => save(null)}>
          Save without importing
        </button>
      </div>
      <details>
        <summary>Enter schedule manually</summary>
        <p>One line per match, in order M, R1, R2, R3, B1, B2, B3. This replaces the schedule. Then choose Save without importing.</p>
        <textarea rows={4} placeholder="1,9068,254,1619,2102,111,222" value={manual} onChange={(e) => setManual(e.target.value)} />
      </details>
    </Card>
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
        <Card>
          <h2>Scout rotations</h2>
          <p>
            Assign each qualification range once. Use scout names as entered on the tablets. Leave seats blank for open shifts. Scouts omitted
            from a shift have a break.
          </p>
          {plan.shifts.map((s) => (
            <div className="work-row" key={s.from}>
              <strong>
                M{s.from}–{s.to}
              </strong>
              {s.names.map((n, i) => (
                <span key={i}>
                  {seats[i]} · {n || "Open"}
                </span>
              ))}
              <button onClick={() => run(() => save((cur) => ({ shifts: cur.shifts.filter((x) => x.from !== s.from || x.to !== s.to) })))}>Remove</button>
            </div>
          ))}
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
            <div className="work-grid">
              {["from", "to", ...seats].map((s, i) => (
                <label key={s}>
                  {i === 0 ? "From match" : i === 1 ? "To match" : s}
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
        </Card>
      )}
      {plan && (
        <Card>
          <h2>Season form builder</h2>
          <p>Add event questions to the standard match and pit forms. Removing a question preserves recorded answers.</p>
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
            <div key={q.label} className="work-row">
              <strong>{q.label}</strong>
              {q.form} · {KIND_LABELS[q.kind]}
              {q.options?.length ? ` (${q.options.join(", ")})` : ""}
              <button onClick={() => run(() => save((cur) => ({ fields: cur.fields.filter((x) => x.label !== q.label) })))}>Remove</button>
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
              <option>match</option>
              <option>pit</option>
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
        </Card>
      )}
      <Card>
        <h2>Team branding</h2>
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
      </Card>
    </>
  );
}
function Coverage({ feed, now }: { feed: ReportFeed; now: number }) {
  const review = useMemo(() => reviewIndex(feed), [feed]);
  const [only, toggle] = useState(false);
  const games = feed.plan?.schedule ?? [];
  const [through, mark] = useState(-1);
  const last = Math.max(
    through,
    games
      .map(
        (m) =>
          feed.reports.some((r) => r.matchNumber === m.match) ||
          feed.aiMatches.some((a) => a.match === m.match) ||
          feed.gpus.some((g) => g.parallax?.recent.some((j) => j.match?.split("_").pop()?.replace(/^qm/, "") === m.match)),
      )
      .lastIndexOf(true),
  );
  return (
    <>
      <Card>
        <h2>Tablet readiness</h2>
        <p>Tablets report after syncing. Check the active event, schedule, scout, charge and pending uploads before the first match.</p>
        {!feed.tablets?.length && <p>No tablet has checked in yet.</p>}
        {feed.tablets?.map((t) => {
          const live = now - t.at < 150000;
          const good = live && t.ready && t.battery >= 25 && !t.pending && t.event === (feed.event ?? "");
          return (
            <div className="work-row" key={t._id}>
              <strong className={good ? "c-success" : "c-warning"}>{good ? "Ready" : live ? "Check" : "Offline"}</strong>
              {t.scout || "Unnamed"} · {t._id.slice(-5)} · {t.seat || "No seat"} · {t.event || "Unassigned"} · {t.battery}% · {t.pending} pending
              · {formatReportTime(t.at, now)}
            </div>
          );
        })}
      </Card>
      <Card>
        <h2>Match coverage</h2>
        <p>
          {feed.settings?.matchScouting === "ai"
            ? "Coverage is based on Parallax tracking."
            : "Choose an uncovered robot to scout it. AI review compares strong and weak ratings against opposite event quartiles of tracked cycles."}
        </p>
        {games.length > 0 && (
          <label>
            Played through
            <select value={through} onChange={(e) => mark(+e.target.value)}>
              <option value="-1">Detect from reports</option>
              {games.map((m, i) => (
                <option key={m.match} value={i}>
                  M{m.match}
                </option>
              ))}
            </select>
          </label>
        )}
        <button aria-pressed={only} onClick={() => toggle(!only)}>
          Only gaps and reviews
        </button>
        {!games.length && <p>Import a schedule to check coverage.</p>}
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Match</th>
                {seats.map((s) => (
                  <th key={s}>{s}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {games.map((m, i) => {
                const cells = m.teams.map((team) => (i <= last ? review(m.match, team) : { team, done: false, review: "" }));
                if (only && (i > last || cells.every((c) => c.done && !c.review))) return null;
                const shift = shiftFor(feed.plan, m.match);
                return (
                  <tr key={m.match}>
                    <td>
                      <a href={"#/matches/" + m.match}>M{m.match}</a>
                    </td>
                    {cells.map((c, j) => (
                      <td key={c.team}>
                        <a href={"#/scout?match=" + m.match + "&team=" + c.team}>{c.team}</a>
                        <br />
                        {shift?.names[j]}
                        <div className={c.done ? "c-success" : "c-muted"}>{c.done ? "Covered" : i <= last ? "Missing" : "Upcoming"}</div>
                        <small className="c-warning">{c.review}</small>
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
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
}: {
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
  const [tab, setTab] = useState("Events"),
    [message, setMessage] = useState(""),
    [robot, setRobot] = useState("");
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
  const keys = [
    ...new Set([
      active,
      "",
      ...(raw.plans ?? []).map((p) => p.event),
      ...reports.map((r) => r.event ?? ""),
      ...raw.pits.map((p) => p.event ?? ""),
      ...raw.ai.map((a) => a.event),
    ]),
  ];
  const canEdit = admin && write && !practice;
  const tba = useTbaAccess();
  return (
    <div className="page work">
      <PageHeading
        title="Events"
        subtitle={practice ? "Local simulation · reports disappear when you exit" : feed.plan?.title || feed.event || "Unassigned reports"}
        trailing={<button onClick={toggle}>{practice ? "End practice" : "Start practice"}</button>}
      />
      <div className="work-row">
        {["Events", "Coordinator", "Forms & shifts", "Reports", ...(feed.settings?.matchScouting === "ai" ? [] : ["Accuracy"])].map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            onClick={() => {
              setTab(t);
              setMessage("");
            }}
          >
            {t}
          </button>
        ))}
      </div>
      {message && (
        <div role="status" className="work-message">
          {message}
        </div>
      )}
      {tab === "Events" && (
        <>
          {!practice && (
            <Card>
              <h2>Event history</h2>
              {keys.map((k) => {
                const p = raw.plans?.find((x) => x.event === k);
                const stats = processRobotStats(reports.filter((r) => (r.event ?? "") === k && r.robotNumber === robot))[0];
                const ai = raw.ai.find((a) => a.event === k && a.team === robot);
                return (
                  <div className="work-row" key={k}>
                    <strong>{p?.title || k || "Unassigned"}</strong>
                    {p?.title && p.title !== k ? k : ""} {k === active ? "Active" : p?.archived ? "Archived" : ""}
                    {robot ? (
                      <span>
                        {stats
                          ? distinctMatchCount(stats.matches) + " matches · " + stats.totalPerformance.toFixed(2) + " composite"
                          : "No ratings"}
                        {ai ? " · " + ai.summary.cyclesTeleop + " cycles" : ""}
                      </span>
                    ) : (
                      <small>
                        {raw.settings?.matchScouting === "ai"
                          ? `${raw.aiMatches.filter((m) => m.event === k).length} AI matches`
                          : `${reports.filter((r) => (r.event ?? "") === k).length} reports`} · {p?.schedule.length ?? 0} scheduled
                      </small>
                    )}
                    <button aria-pressed={k === (feed.event ?? "")} onClick={() => view(k === active ? undefined : k)}>
                      View
                    </button>
                    {canEdit && k === active && isFrcEventKey(k) && tba && tba.kind !== "none" && (
                      <button
                        onClick={() =>
                          run(async () => {
                            const { patch, summary } = await importEvent(k, tba);
                            await write("event-" + k, { type: "event", event: k, ...patch });
                            return summary;
                          })
                        }
                      >
                        Update from TBA
                      </button>
                    )}
                    {canEdit && p && k !== active && (
                      <>
                        <button onClick={() => run(() => write("event-" + k, { archived: !p.archived }))}>
                          {p.archived ? "Restore" : "Archive"}
                        </button>
                        {!p.archived && (
                          <button
                            onClick={() =>
                              run(async () => {
                                await write("team-settings", { activeEvent: k });
                                view();
                              })
                            }
                          >
                            Activate
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
              <label>
                Compare across events
                <input placeholder="Team number" value={robot} onChange={(e) => setRobot(e.target.value)} />
              </label>
            </Card>
          )}
          {canEdit && <Setup raw={raw} write={write} run={run} saved={tba} />}
          {!practice && !canEdit && <p>Connect as an administrator to import schedules or activate events.</p>}
          {!practice && raw.scope && raw.status !== "demo" && (
            <Card>
              <h2>Offline strategy</h2>
              <p>Save all loaded events, reports, pick lists and paths on this device. Refresh before going offline. Use a trusted device.</p>
              <div className="work-row">
                <button disabled={raw.status !== "live"} onClick={() => run(() => downloadSnapshot(raw), "Offline copy saved.")}>
                  Download offline copy
                </button>
                <button onClick={() => run(() => removeSnapshot(raw.scope!), "Offline copy removed. Reload to clear the current view.")}>
                  Remove copy
                </button>
              </div>
            </Card>
          )}
        </>
      )}
      {tab === "Forms & shifts" &&
        (canEdit && active===(feed.event??"") ? (
          <>
            <Builder raw={raw} plan={feed.plan} write={write} run={run} />
            {!feed.plan && <p>Create an event first to configure shifts and questions.</p>}
          </>
        ) : (
          <p>Connect as an administrator and view the active event to change these settings.</p>
        ))}
      {tab === "Coordinator" && <Coverage feed={feed} now={now} />}
      {tab === "Accuracy" && <ScoutingAccuracy feed={feed} />}
      {tab === "Reports" && (
        <>
          <div className="work-row">
            {(feed.settings?.matchScouting === "ai" ? ["pit"] : ["match", "pit"]).map((type) => (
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
            ))}
          </div>
          <ReportTools
            feed={feed}
            outbox={outbox}
            correct={correct}
            by={by}
            team={team}
            run={run}
            transferable={!practice && raw.status !== "demo" && (feed.event ?? "") === active}
          />
        </>
      )}
    </div>
  );
}
