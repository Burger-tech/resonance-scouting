import { Questions, useDraft, Photo } from "../components/Questions";
import { useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { PitFacts } from "../components/ai";
import { Icon } from "../components/icons";
import {
  EmptyStateCard,
  Filter,
  PageHeading,
  PrimaryButton,
  SecondaryButton,
  Skeleton,
  StatusPill,
  TextAction,
} from "../components/ui";
import { eventGames, formatUntil, nextGame, sideOf } from "../lib/games";
import { href, navigate } from "../lib/router";
import { formatAverage, formatReportTime, pluralize, type TeamRow } from "../lib/stats";
import {
  AUTO_ROUTINES,
  AUTO_STARTS,
  blankPitForm,
  buildPitDoc,
  currentAi,
  DRIVETRAINS,
  ENDGAMES,
  latestPits,
  matchName,
  pitChecklist,
  pitFormFrom,
  pitSummary,
  validatePit,
  type PitDoc,
  type PitErrors,
  type PitForm,
} from "../lib/teamdocs";
import { pitFormStarted } from "../lib/scout";
import type { PitReport } from "../lib/types";
import type { Outbox } from "../lib/useOutbox";
import type { TbaMatch } from "../lib/tba";
import { teamName, useOutsideNumbers, useTbaResults, type OutsideNumbers } from "../lib/useOfficial";
import type { ReportFeed } from "../lib/useReports";
import { BigInput, UploadError, loadName, storeName, useWakeLock } from "./Scout";

interface Props {
  feed: ReportFeed;
  outbox: Outbox;
  canSave: boolean;
  blocked?: ReactNode;
  destination: string;
  scoutingTeam: string;
  accountName?: string;
  /** Team from the route (`#/pit/<team>`); "new" opens a blank form. */
  team?: string;
  teams: TeamRow[];
  now: number;
}

/** The teams to see before our next match, partners first, and which side each is on. */
interface Soon {
  match: string;
  time?: number;
  teams: { team: string; withUs: boolean }[];
}

function soonFor(feed: ReportFeed, official: TbaMatch[] | null, us: string): Soon | null {
  const next = nextGame(eventGames(feed, official), us);
  const side = next && sideOf(next, us);
  if (!next || !side) return null;
  const teams = next.teams.map((team, i) => ({ team, withUs: (i < 3 ? "red" : "blue") === side })).filter((t) => t.team !== us);
  return { match: next.match, time: next.time, teams: teams.sort((a, b) => Number(b.withUs) - Number(a.withUs)) };
}

/** Pit scouting: a checklist of the event's teams, and the report form for one team. */
export function Pit(props: Props) {
  const { feed, outbox } = props;
  const pending = useMemo(() => outbox.pending.filter((d): d is PitDoc => d.type === "pit"), [outbox.pending]);
  // Reports still in the outbox count as visits, so the checklist moves the moment a scout saves.
  const pits = useMemo(() => latestPits([...feed.pits, ...pending.map((d) => ({ ...d, id: d._id }))]), [feed.pits, pending]);
  const waiting = useMemo(() => new Set(pending.map((d) => d.team)), [pending]);
  const list = useMemo(() => pitChecklist(feed), [feed.gpus, feed.ai, feed.reports, feed.pits, feed.plan]);

  const outside = useOutsideNumbers(feed);
  const results = useTbaResults(outside.access, outside.event);
  // The official results say what's been played even when nobody scouted it, as on Overview.
  const official = results.status === "ok" ? results.data : null;
  const soon = useMemo(() => soonFor(feed, official, props.scoutingTeam), [feed, official, props.scoutingTeam]);
  // By number, which is how most events lay out the pits; the next match's teams come first.
  const order = useMemo(() => {
    const first = soon?.teams.map((t) => t.team).filter((t) => list.teams.includes(t)) ?? [];
    return [...first, ...list.teams.filter((t) => !first.includes(t)).sort((a, b) => Number(a) - Number(b))];
  }, [soon, list]);

  if (props.team !== undefined) return <PitReportForm {...props} pits={pits} checklist={order} soon={soon} outside={outside} />;
  return <PitList {...props} pits={pits} waiting={waiting} list={list} order={order} soon={soon} outside={outside} />;
}

function PitList({
  feed,
  outbox,
  now,
  pits,
  waiting,
  list,
  order,
  soon,
  outside,
}: Props & { pits: Map<string, PitReport>; waiting: Set<string>; list: ReturnType<typeof pitChecklist>; order: string[]; soon: Soon | null; outside: OutsideNumbers }) {
  const [query, setQuery] = useState("");
  const visited = list.teams.filter((t) => pits.has(t)).length;
  const extra = [...pits.keys()].filter((t) => !list.teams.includes(t)).sort((a, b) => Number(a) - Number(b));
  const q = query.trim();
  const found = (t: string) => !q || t.includes(q) || !!teamName(outside, t)?.toLowerCase().includes(q.toLowerCase());
  const first = soon?.teams.filter(({ team }) => !pits.has(team) && found(team)) ?? [];
  const todo = order.filter((t) => !pits.has(t) && found(t) && !first.some((f) => f.team === t));
  const done = [...order.filter((t) => pits.has(t)).sort((a, b) => Number(a) - Number(b)), ...extra].filter(found);
  // Typing a team that isn't on the list offers to scout it anyway.
  const offerNew = /^\d{1,5}$/.test(q) && !list.teams.includes(q) && !pits.has(q);
  const until = soon?.time ? formatUntil(soon.time, now) : "";

  const heading = (
    <PageHeading
      title="Pit scouting"
      subtitle="Pick a team to record what their robot can do."
      trailing={
        <>
          {outbox.pending.length > 0 && (
            <StatusPill text={outbox.sending ? "Uploading…" : `${outbox.pending.length} waiting to upload`} color="var(--warning)" />
          )}
          <SecondaryButton small href={href({ name: "pit", team: "new" })}>
            <Icon name="plus" size={14} /> Team not listed
          </SecondaryButton>
        </>
      }
    />
  );

  if (!feed.loaded) {
    return (
      <div className="page">
        {heading}
        <Skeleton height={360} />
      </div>
    );
  }

  const tile = (team: string, note?: string) => (
    <li key={team}>
      <a className="pit-tile" href={href({ name: "pit", team })}>
        <span className="team-num">{team}</span>
        {teamName(outside, team) && <span className="pit-name">{teamName(outside, team)}</span>}
        {note && <span className="pit-side">{note}</span>}
      </a>
    </li>
  );

  return (
    <div className="page pit-page">
      {heading}
      <UploadError outbox={outbox} />
      {list.teams.length === 0 && !offerNew && !done.length ? (
        <EmptyStateCard
          title="No team list yet"
          body="Import a roster in Events, connect Parallax or start scouting matches. You can still scout any team by number."
        >
          <PrimaryButton href={href({ name: "pit", team: "new" })}>New pit report</PrimaryButton>
        </EmptyStateCard>
      ) : (
        <>
          <div className="pit-bar">
            <div className="pit-count">
              <b>{visited}</b> of {pluralize(list.teams.length, "team")} visited
              <div className="meter-track" aria-hidden="true">
                <div className="meter-fill" style={{ width: `${(visited / Math.max(1, list.teams.length)) * 100}%` }} />
              </div>
            </div>
            <Filter value={query} onChange={setQuery} placeholder="Find a team" />
          </div>

          {offerNew && (
            <a className="pit-new" href={href({ name: "pit", team: q })}>
              <span className="team-num">{q}</span>
              <span>Not on the list. Scout it anyway</span>
              <Icon name="chevronRight" size={18} />
            </a>
          )}

          {first.length > 0 && (
            <section aria-label={`Before ${matchName(soon!.match)}`}>
              <h2>
                Before your next match, {matchName(soon!.match)} {until && <span>{until}</span>}
              </h2>
              <ul className="pit-wall soon">{first.map(({ team, withUs }) => tile(team, withUs ? "With you" : "Against you"))}</ul>
            </section>
          )}
          {todo.length > 0 && (
            <section aria-label="To visit">
              <h2>
                To visit <span>{todo.length}</span>
              </h2>
              <ul className="pit-wall">{todo.map((t) => tile(t))}</ul>
            </section>
          )}
          {!todo.length && !first.length && !offerNew && (
            <p className="t-body c-silver">{q ? "No team left to visit matches that." : "Every team on the list has been visited."}</p>
          )}
          {done.length > 0 && (
            <section aria-label="Visited">
              <h2>
                Visited <span>{done.length}</span>
              </h2>
              <ul className="pit-done">
                {done.map((t) => {
                  const p = pits.get(t)!;
                  return (
                    <li key={t}>
                      <a href={href({ name: "pit", team: t })}>
                        <span className="team-num">{t}</span>
                        <span className="list-main">
                          <span className="ellipsis">{pitSummary(p) || teamName(outside, t) || "No details"}</span>
                          <span className="ellipsis c-muted">
                            {waiting.has(t) ? <span className="c-warning">Waiting to upload</span> : [p.scouterName, formatReportTime(p.timestamp, now)].filter(Boolean).join(", ")}
                          </span>
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          <div className="t-body-sm c-muted">
            {list.fromRoster
              ? `Team list from ${feed.plan?.roster.length ? "the imported event roster" : "Parallax"}${list.event ? ` (${list.event})` : ""}.`
              : "Team list from match reports and AI results so far."}
          </div>
        </>
      )}
    </div>
  );
}

function PitReportForm({
  feed,
  outbox,
  canSave,
  blocked,
  destination,
  scoutingTeam,
  accountName,
  team: routeTeam,
  teams,
  now,
  pits,
  checklist,
  soon,
  outside,
}: Props & { pits: Map<string, PitReport>; checklist: string[]; soon: Soon | null; outside: OutsideNumbers }) {
  const startTeam = routeTeam && routeTeam !== "new" ? routeTeam : "";
  const [form, setForm, draftError, replaceDraft, undo] = useDraft<PitForm>(
    feed,
    "pit-" + startTeam,
    () => blankPitForm(startTeam, loadName() || accountName || ""),
    pitFormStarted,
  );
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<PitDoc | null>(null);
  const uploaded = !outbox.pending.some((d) => d._id === saved?._id);
  const [processingPhoto, setProcessingPhoto] = useState(false);
  const teamInput = useRef<HTMLInputElement>(null);
  useWakeLock();

  const [saveError, setError] = useState("");
  const errors: PitErrors = showErrors ? validatePit(form) : {};
  const set = <K extends keyof PitForm>(key: K, value: PitForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const team = form.team.trim();
  const previous = team ? pits.get(team) : undefined;
  const human = teams.find((t) => t.robotNumber === team);
  const ai = useMemo(() => (team ? currentAi(feed.ai).byTeam.get(team) : undefined), [feed.ai, team]);
  const facing = soon?.teams.find((t) => t.team === team);
  const name = teamName(outside, team);
  const meets = facing && `${facing.withUs ? "with" : "against"} you in ${matchName(soon!.match)}, your next match`;
  const about = name && meets ? `${name} is ${meets}` : name || (meets && `This team is ${meets}`);
  const nextTeam = checklist.find((t) => !pits.has(t) && t !== saved?.team);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSave || saving || processingPhoto) return;
    const problems = validatePit(form);
    if (Object.keys(problems).length) {
      setShowErrors(true);
      document.getElementById(`pit-${Object.keys(problems)[0]}`)?.focus();
      return;
    }
    setSaving(true);
    try {
      const doc = buildPitDoc(form, scoutingTeam, Date.now());
      if (feed.event) doc.event = feed.event;
      doc.answers = form.answers;
      doc.photo = form.photo;
      setError("");
      if (feed.scope !== "practice") storeName(doc.scouterName);
      await outbox.submit(doc);
      setSaved(doc);
      navigator.vibrate?.(45);
      setShowErrors(false);
      setForm((f) => blankPitForm(startTeam, f.scouterName));
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      setError(String(error));
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit();
    }
  };

  const crumbs = (
    <>
      <a href={href({ name: "pit" })}>Pit scouting</a>
      <Icon name="chevronRight" size={14} />
      <span>{team || "New report"}</span>
    </>
  );

  return (
    <div className={`page scout-page ${about ? "about-team" : ""}`}>
      <PageHeading
        title={team ? `Team ${team} pit report` : "Pit report"}
        crumbs={crumbs}
        subtitle={about || (canSave ? `Reports go to ${destination}.` : "Fill in what the team told you.")}
        trailing={
          outbox.pending.length > 0 ? (
            <StatusPill text={outbox.sending ? "Uploading…" : `${outbox.pending.length} waiting to upload`} color="var(--warning)" />
          ) : undefined
        }
      />

      {!canSave && blocked && (
        <div className="banner" role="status">
          <div className="banner-main">{blocked}</div>
        </div>
      )}

      <UploadError outbox={outbox} />
      <div className="pit-sheet">
        <form className="card scout-form spec" onSubmit={submit} onKeyDown={onKeyDown} noValidate aria-label="Pit report">
          {saved && (
            <div className={`scout-saved ${uploaded ? "saved" : "queued"}`} role="status">
              <Icon name={uploaded ? "check" : "cloudOff"} size={18} />
              <div className="list-main">
                <div className="t-label-lg">
                  {uploaded ? "Saved" : "Saved in this browser"}: team {saved.team}
                </div>
                <div className="t-body-sm c-muted">{uploaded ? "On to the next pit." : "Waiting for upload confirmation."}</div>
              </div>
              {nextTeam ? (
                <TextAction onClick={() => navigate({ name: "pit", team: nextTeam })}>Next: {nextTeam}</TextAction>
              ) : (
                <TextAction href={href({ name: "pit" })}>All teams</TextAction>
              )}
            </div>
          )}
          {previous && !processingPhoto && (
            <div className="scout-note" role="note">
              <Icon name="info" size={16} />
              <span style={{ flex: 1 }}>
                {previous.scouterName || "Someone"} visited {formatReportTime(previous.timestamp, now)}. Saving adds a newer report.
              </span>
              {undo ? (
                <TextAction onClick={undo}>Undo</TextAction>
              ) : (
                <TextAction onClick={() => replaceDraft(pitFormFrom(previous, form.scouterName))}>Start from it</TextAction>
              )}
            </div>
          )}

          {/* The page is about one team already, unless this is a blank report. */}
          {(!startTeam || form.team !== startTeam) && (
            <div className="spec-row">
              <BigInput
                id="pit-team"
                label="Team"
                value={form.team}
                onChange={(v) => set("team", v.replace(/\D/g, ""))}
                error={errors.team}
                placeholder="Team #"
                inputRef={teamInput}
                inputMode="numeric"
                list="pit-known-teams"
              />
              <datalist id="pit-known-teams">
                {checklist.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </div>
          )}

          <Choice
            id="pit-drivetrain"
            label="Drivetrain"
            options={DRIVETRAINS}
            value={form.drivetrain}
            onChange={(v) => set("drivetrain", v)}
            error={errors.drivetrain}
          />
          <div className="spec-row">
            <label htmlFor="pit-weightLb" className="spec-label">
              Weight <span>Without bumpers</span>
            </label>
            <div>
              <span className="weight-input">
                <input
                  id="pit-weightLb"
                  value={form.weightLb}
                  inputMode="decimal"
                  placeholder="115"
                  aria-invalid={!!errors.weightLb}
                  onChange={(e) => set("weightLb", e.target.value.replace(/[^\d.]/g, ""))}
                />
                lb
              </span>
              {errors.weightLb && <div className="field-error">{errors.weightLb}</div>}
            </div>
          </div>
          <div className="spec-row" role="group" aria-labelledby="pit-autoStarts">
            <div className="spec-label" id="pit-autoStarts">
              Auto starts <span>Every spot they can use</span>
            </div>
            <div className="status-options">
              {AUTO_STARTS.map((s) => (
                <label key={s} className="status-option">
                  <input
                    type="checkbox"
                    checked={form.autoStarts.includes(s)}
                    onChange={(e) => set("autoStarts", e.target.checked ? [...form.autoStarts, s] : form.autoStarts.filter((x) => x !== s))}
                  />
                  <span>{s}</span>
                </label>
              ))}
            </div>
          </div>
          <Choice
            id="pit-autoRoutines"
            label="Auto routines"
            hint="Ready to run"
            options={AUTO_ROUTINES}
            value={form.autoRoutines}
            onChange={(v) => set("autoRoutines", v)}
          />
          <Choice id="pit-endgame" label="Endgame" options={ENDGAMES} value={form.endgame} onChange={(v) => set("endgame", v)} />
          <label className="spec-row" htmlFor="pit-scoring">
            <span className="spec-label">Scoring</span>
            <textarea
              id="pit-scoring"
              className="scout-textarea"
              rows={2}
              value={form.scoring}
              placeholder="What it scores, from where, and how fast"
              onChange={(e) => set("scoring", e.target.value)}
            />
          </label>
          <label className="spec-row" htmlFor="pit-notes">
            <span className="spec-label">Notes</span>
            <textarea
              id="pit-notes"
              className="scout-textarea"
              rows={2}
              value={form.notes}
              placeholder="Repairs, driver experience, anything the drive team should know"
              onChange={(e) => set("notes", e.target.value)}
            />
          </label>
          <div className="spec-row">
            <div className="spec-label">Photo</div>
            <Photo processing={processingPhoto} setProcessing={setProcessingPhoto} value={form.photo} change={(v) => set("photo", v)} />
          </div>
          <Questions feed={feed} form="pit" answers={form.answers} change={(a) => set("answers", a)} />
          <div className="spec-row">
            <label className="spec-label" htmlFor="pit-scouterName">
              Your name
            </label>
            <div className="field">
              <input
                id="pit-scouterName"
                value={form.scouterName}
                onChange={(e) => set("scouterName", e.target.value)}
                autoComplete="name"
                aria-invalid={!!errors.scouterName}
                placeholder="Scout name"
              />
              {errors.scouterName && <div className="field-error">{errors.scouterName}</div>}
            </div>
          </div>

          {(saveError || draftError) && <p role="alert">{saveError || draftError}</p>}
          <div className="scout-actions">
            <SecondaryButton
              disabled={processingPhoto || saving}
              onClick={
                undo ??
                (() => {
                  setSaved(null);
                  setShowErrors(false);
                  setError("");
                  replaceDraft(blankPitForm(form.team, form.scouterName));
                })
              }
            >
              {undo ? "Undo" : "Clear"}
            </SecondaryButton>
            <PrimaryButton type="submit" disabled={!canSave || saving || processingPhoto}>
              {processingPhoto ? "Processing photo…" : saving ? "Saving…" : "Save pit report"}
            </PrimaryButton>
          </div>
        </form>

        <aside className="known" aria-label="What we already know">
          <h2 className="t-title-lg">What we already know</h2>
          {!team ? (
            <p className="c-muted">Enter a team number to see it here.</p>
          ) : !previous && !ai && !human ? (
            <p className="c-muted">Nothing yet. You&apos;re the first to scout this team.</p>
          ) : (
            <>
              {ai && (
                <Known
                  title="AI match stats"
                  more={href({ name: "teams", team })}
                  caution={ai.summary.lowData ? "Only a few matches were tracked well enough to count, so treat these numbers with care." : undefined}
                >
                  {(
                    [
                      ["Teleop cycles a match", ai.summary.cyclesTeleop?.toFixed(1)],
                      ["Seconds a cycle", ai.summary.cycleS?.toFixed(1)],
                      ["Auto cycles a match", ai.summary.cyclesAuto?.toFixed(1)],
                      ["Seconds on the far side", ai.summary.oppSideS?.toFixed(0)],
                    ] as const
                  ).map(([k, v]) => v !== undefined && <Fact key={k} label={k} value={v} />)}
                </Known>
              )}
              {human && (
                <Known title="From match scouts" more={ai ? undefined : href({ name: "teams", team })}>
                  <Fact label={`Auto, from ${pluralize(human.matches.length, "report")}`} value={`${formatAverage(human.avgAuto)} of 5`} />
                  <Fact label="Teleop" value={`${formatAverage(human.avgTeleop)} of 5`} />
                </Known>
              )}
              {previous && (
                <section>
                  <h3 className="t-label-lg">Last pit visit</h3>
                  <PitFacts pit={previous} now={now} />
                </section>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

function Known({ title, more, caution, children }: { title: string; more?: string; caution?: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="t-label-lg">
        {title}
        {more && <TextAction href={more}>Team page</TextAction>}
      </h3>
      {caution && (
        <p className="known-caution" role="note">
          {caution}
        </p>
      )}
      <dl>{children}</dl>
    </section>
  );
}

const Fact = ({ label, value }: { label: string; value: string }) => (
  <div>
    <dt>{label}</dt>
    <dd className="tabular">{value}</dd>
  </div>
);

function Choice({
  id,
  label,
  hint,
  options,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  hint?: string;
  options: readonly string[];
  value: string;
  onChange: (v: string) => void;
  error?: string;
}) {
  return (
    <div className="spec-row">
      <div className="spec-label" id={`${id}-label`}>
        {label} {hint && <span>{hint}</span>}
      </div>
      <div>
        <div
          className="status-options"
          role="radiogroup"
          aria-labelledby={`${id}-label`}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
        >
          {options.map((o, i) => (
            <label key={o} className="status-option">
              <input type="radio" id={i === 0 ? id : undefined} name={id} value={o} checked={value === o} onChange={() => onChange(o)} />
              <span>{o}</span>
            </label>
          ))}
        </div>
        {error && (
          <div className="field-error" id={`${id}-error`}>
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
