import { fillUntouched } from "../lib/answers";
import { canonicalNumber } from "../lib/couch";
import { assigned, roster, seats, shiftNames, suggestedMatch } from "../lib/events";
import { Questions, useDraft } from "../components/Questions";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Icon } from "../components/icons";
import { Card, PrimaryButton, PageHeading, SecondaryButton, StatusPill, TextAction } from "../components/ui";
import { href } from "../lib/router";
import { blankForm, buildDoc, formStarted, matchId, nextMatch, RATING_HINTS, STATUS_OPTIONS, joinProblems, problemsOf, validate, type FormErrors, type MatchDoc, type ScoutForm } from "../lib/scout";
import { formatReportTime, isFlagged, pluralize } from "../lib/stats";
import { NORMAL_STATUS, type MatchReport } from "../lib/types";
import type { Outbox } from "../lib/useOutbox";
import type { ReportFeed } from "../lib/useReports";
import type { Write } from "../lib/events";
import { canFix, FixReport } from "../components/FixReport";

const NAME_KEY = "resonance.scoutName";
export const loadName = () => {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
};
export const storeName = (name: string) => {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    /* private mode */
  }
};

const SEAT_KEY = "resonance.seat";
const loadSeat = () => {
  try {
    const seat = localStorage.getItem(SEAT_KEY) ?? "";
    return seats.includes(seat) ? seat : "";
  } catch {
    return "";
  }
};
const storeSeat = (seat: string) => {
  try {
    if (seat) localStorage.setItem(SEAT_KEY, seat);
    else localStorage.removeItem(SEAT_KEY);
  } catch {
    /* private mode */
  }
};

/** Keeps the screen on while a form is open: scouts watch the field, not the phone. */
export function useWakeLock() {
  useEffect(() => {
    const lock = (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock;
    if (!lock) return;
    let held: { release(): Promise<void> } | undefined;
    let done = false;
    const take = () => {
      if (document.visibilityState !== "visible") return;
      lock.request("screen").then(
        (l) => (done ? void l.release() : (held = l)),
        () => undefined,
      );
    };
    // The browser lets go when the tab is hidden, so ask again on return.
    document.addEventListener("visibilitychange", take);
    take();
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", take);
      void held?.release().catch(() => undefined);
    };
  }, []);
}

/** No keyboard popping up on a phone right after Save; a laptop keeps the quick focus. */
const focusIfKeyboard = (el: HTMLElement | null) => {
  if (!window.matchMedia?.("(pointer: coarse)").matches) el?.focus();
};

export function UploadError({ outbox }: { outbox: Outbox }) {
  if (!outbox.error || !outbox.pending.length) return null;
  return (
    <div className="banner" role="alert">
      <div className="banner-main">
        <div className="t-title">{pluralize(outbox.pending.length, "report")} saved in this browser, awaiting upload</div>
        <div className="t-body-sm c-muted">{outbox.error} Automatic retries are on. For offline transfer, open Events → Reports.</div>
      </div>
      <SecondaryButton onClick={outbox.retry} disabled={outbox.sending}>
        {outbox.sending ? "Retrying…" : "Retry now"}
      </SecondaryButton>
    </div>
  );
}

export function Scout({
  feed,
  outbox,
  canSave,
  blocked,
  destination,
  scoutingTeam,
  accountName,
  prefill,
  now,
  fix,
}: {
  /** Writes a correction to one of this scout's own reports; absent when it can't be saved. */
  fix?: Write;
  feed: ReportFeed;
  outbox: Outbox;
  /** False in demo mode or when no database is connected. */
  canSave: boolean;
  /** Shown instead of the save button's normal hint when saving isn't possible. */
  blocked?: ReactNode;
  /** Where reports go, for the page subtitle. */
  destination: string;
  scoutingTeam: string;
  /** Signed-in user's name, used when this browser has no scout name yet. */
  accountName?: string;
  prefill: { match?: string; team?: string };
  now: number;
}) {
  const reports = useMemo(() => {
    const pending = outbox.pending.filter((d): d is MatchDoc => d.type === "match");
    const ids = new Set(pending.map((d) => d._id));
    return [...pending.map((d) => ({ ...d, id: d._id, waiting: true })), ...feed.reports.filter((r) => !ids.has(r.id))].sort(
      (a, b) => b.timestamp - a.timestamp,
    );
  }, [feed.reports, outbox.pending]);
  const [form, setForm, draftError, replaceDraft, undo] = useDraft<ScoutForm>(
    feed,
    "match-" + JSON.stringify(prefill),
    () => {
      const name = feed.scope === "practice" ? "Practice scout" : loadName() || accountName || "";
      // Without a schedule, carry on with the match this scout reported last.
      const last = prefill.team || feed.plan?.schedule.length ? undefined : reports.find((r) => r.scouterName === name)?.matchNumber;
      const match = prefill.match ?? (suggestedMatch(feed.plan, reports, name, prefill.team) || last || "");
      return { ...blankForm(name, match), robotNumber: prefill.team ?? assigned(feed.plan, match, name).team ?? "" };
    },
    formStarted,
  );
  const [showErrors, setShowErrors] = useState(false);
  const [fixing, setFixing] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<MatchDoc | null>(null);
  const teamInput = useRef<HTMLInputElement>(null);
  const matchInput = useRef<HTMLInputElement>(null);
  const [seat, setSeat] = useState(loadSeat);
  useWakeLock();

  const [saveError, setError] = useState("");
  const errors: FormErrors = showErrors ? validate(form) : {};
  const set = <K extends keyof ScoutForm>(key: K, value: ScoutForm[K]) => setForm((f) => ({ ...f, [key]: value }));

  const knownTeams = useMemo(() => roster(feed), [feed]);
  const match = matchId(form.matchNumber);
  const robot = canonicalNumber(form.robotNumber.trim());
  const inMatch = match ? reports.filter((r) => r.matchNumber === match) : [];
  const uploaded = !outbox.pending.some((d) => d._id === saved?._id);
  const lineup = feed.plan?.schedule.find((row) => row.match === match);
  const duplicate = robot ? inMatch.filter((r) => r.robotNumber === robot) : [];
  const name = form.scouterName.trim();
  const assignment = assigned(feed.plan, match, name);
  /** The robot in this scout's own seat, when no shift assigns one. */
  const seatTeam = (id: string) =>
    seat && !assigned(feed.plan, id, name).onBreak ? feed.plan?.schedule.find((row) => row.match === id)?.teams[seats.indexOf(seat)] : undefined;
  const autoTeam = assignment.team ?? seatTeam(match);
  useEffect(() => {
    if (autoTeam && !prefill.team) setForm((f) => (f.auto || f.teleop || f.text || f.robotNumber ? f : { ...f, robotNumber: autoTeam }));
  }, [match, autoTeam, prefill.team, setForm]);
  const names = useMemo(() => shiftNames(feed.plan), [feed.plan]);
  const offShifts = names.length > 0 && !!name && !names.some((n) => n.toLowerCase() === name.toLowerCase());
  const mine: (MatchReport & { waiting?: boolean })[] = reports.filter((r) => r.scouterName === name).slice(0, 8);
  const following = (number: string) => {
    const schedule = feed.plan?.schedule ?? [];
    const index = schedule.findIndex((row) => row.match === number);
    return (index >= 0 && schedule[index + 1]?.match) || nextMatch(number);
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSave || saving) return;
    const problems = validate(form);
    if (Object.keys(problems).length) {
      setShowErrors(true);
      const first = Object.keys(problems)[0];
      document.getElementById(`scout-${first}`)?.focus();
      return;
    }
    setSaving(true);
    try {
      const doc = buildDoc(form, scoutingTeam, Date.now());
      if (feed.event) doc.event = feed.event;
      doc.answers = fillUntouched(form.answers, feed.plan?.fields);
      setError("");
      if (feed.scope !== "practice") storeName(doc.scouterName);
      await outbox.submit(doc);
      setSaved(doc);
      navigator.vibrate?.(45);
      setShowErrors(false);
      // With a seat, from a shift or picked here, move on to the next match like the tablets do.
      const next = assignment.team || seat ? following(doc.matchNumber) : doc.matchNumber;
      setForm((f) => ({ ...blankForm(f.scouterName, next), robotNumber: assigned(feed.plan, next, name).team ?? seatTeam(next) ?? "" }));
      focusIfKeyboard(teamInput.current);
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

  const syncPill =
    outbox.pending.length > 0 ? (
      <StatusPill text={outbox.sending ? "Uploading…" : `${outbox.pending.length} waiting to upload`} color="var(--warning)" />
    ) : canSave ? (
      <StatusPill text="Ready" color="var(--success)" />
    ) : (
      <StatusPill text="Not saving" color="var(--muted)" />
    );

  return (
    <div className="page scout-page">
      <PageHeading
        title="Scout a match"
        subtitle={
          feed.scope === "practice" ? (
            "Simulated match · You are watching Red 1. Saves stay in this session."
          ) : canSave ? (
            <>
              Reports go to {destination} and show up on every dashboard and tablet.{" "}
              <span className="hide-sm">
                Press <kbd>Ctrl</kbd> + <kbd>Enter</kbd> to save.
              </span>
            </>
          ) : (
            "Fill in what you saw in the match."
          )
        }
        trailing={syncPill}
      />

      {!canSave && blocked && (
        <div className="banner" role="status">
          <div className="banner-main">{blocked}</div>
        </div>
      )}

      <UploadError outbox={outbox} />

      <div className="scout-grid">
        <form className="card scout-form" onSubmit={submit} onKeyDown={onKeyDown} noValidate aria-label="Match report">
          {saved && (
            <div className={`scout-saved ${uploaded ? "saved" : "queued"}`} role="status">
              <Icon name={uploaded ? "check" : "cloudOff"} size={18} />
              <div className="list-main">
                <div className="t-label-lg">
                  {uploaded ? "Saved" : "Saved in this browser"} · Team {saved.robotNumber} in M{saved.matchNumber}
                </div>
                <div className="t-body-sm c-muted">
                  {uploaded
                    ? saved.matchNumber === match
                      ? "The match number is kept."
                      : "Ready for the next match."
                    : "Waiting for upload confirmation."}
                </div>
              </div>
              {match === saved.matchNumber && following(match) !== match && (
                <TextAction
                  onClick={() => {
                    const next = following(match);
                    setForm((f) => ({ ...f, matchNumber: next, robotNumber: assigned(feed.plan, next, name).team ?? seatTeam(next) ?? "" }));
                    setSaved(null);
                    focusIfKeyboard(teamInput.current);
                  }}
                >
                  Next match →
                </TextAction>
              )}
            </div>
          )}

          <div className="scout-ids">
            <BigInput
              id="scout-matchNumber"
              label="Match"
              value={form.matchNumber}
              onChange={(v) => {
                const id = matchId(v);
                const scheduled = feed.plan?.schedule.some((row) => row.match === id);
                const nextTeam = assigned(feed.plan, id, name).team ?? seatTeam(id);
                setForm((f) => ({
                  ...f,
                  matchNumber: scheduled ? v.toLowerCase() : v,
                  // A seat only clears the team it filled in, never a typed one.
                  robotNumber: prefill.team && f.robotNumber === prefill.team ? f.robotNumber : (nextTeam ?? (assignment.seat || (seat && f.robotNumber === seatTeam(matchId(f.matchNumber))) ? "" : f.robotNumber)),
                }));
              }}
              error={errors.matchNumber}
              placeholder="Match #"
              inputRef={matchInput}
              inputMode={feed.plan?.schedule.some((row) => /[a-z]/.test(row.match)) ? "text" : "numeric"}
              list="scout-schedule"
            />
            <datalist id="scout-schedule">
              {feed.plan?.schedule.map(({ match }) => (
                <option key={match} value={match} />
              ))}
            </datalist>
            <BigInput
              id="scout-robotNumber"
              label="Team"
              value={form.robotNumber}
              onChange={(v) => set("robotNumber", v.replace(/\D/g, ""))}
              error={errors.robotNumber}
              placeholder="Team #"
              inputRef={teamInput}
              inputMode="numeric"
              list="scout-known-teams"
            />
            <datalist id="scout-known-teams">
              {knownTeams.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>
          {lineup && (
            <div className="work work-row">
              {lineup.teams.map((t, i) => (
                <button key={t} type="button" aria-pressed={robot === t} onClick={() => set("robotNumber", t)}>
                  {i < 3 ? "R" : "B"}
                  {(i % 3) + 1} · {t}
                </button>
              ))}
            </div>
          )}
          {!assignment.seat && !assignment.onBreak && (
            <fieldset className="scout-block">
              <legend className="scout-label">
                Your seat <span className="scout-hint">{feed.plan?.schedule.length ? "Fills in the team from the schedule" : "Remembered on this device"}</span>
              </legend>
              <div className="seat-options" role="radiogroup" aria-label="Your seat">
                {seats.map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={seat === s}
                    className={`seat-option ${s.startsWith("R") ? "red" : "blue"}`}
                    onClick={() => {
                      const value = seat === s ? "" : s;
                      setSeat(value);
                      storeSeat(value);
                      const team = value ? feed.plan?.schedule.find((row) => row.match === match)?.teams[seats.indexOf(value)] : undefined;
                      if (team) set("robotNumber", team);
                    }}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
          {assignment.team && (
            <div className="scout-note">
              Assigned {assignment.seat} · Team {assignment.team}
              {assignment.team !== robot ? " · Manual override" : ""}
            </div>
          )}
          {assignment.onBreak && <div className="scout-note">You are on break this match.</div>}
          {duplicate.length > 0 && (
            <div className="scout-note" role="note">
              <Icon name="info" size={16} />
              <span>
                Team {robot} in M{match} already has {pluralize(duplicate.length, "report")} ({duplicate.map((r) => r.scouterName).join(", ")}). Saving
                adds a second opinion.
              </span>
            </div>
          )}

          <p className="scout-scale">1 is poor, 3 is typical at this event, 5 is elite. Tap a rating again to clear it.</p>
          <Rating
            id="scout-auto"
            label="Autonomous"
            hint="Moving and scoring on its own"
            value={form.auto}
            onChange={(v) => set("auto", v)}
            error={errors.auto}
          />
          <Rating
            id="scout-teleop"
            label="Teleop scoring"
            hint="Points put up with drivers in control"
            value={form.teleop}
            onChange={(v) => set("teleop", v)}
            error={errors.teleop}
          />

          <Questions feed={feed} form="match" answers={form.answers} change={(a) => set("answers", a)} />

          <fieldset className="scout-block">
            <legend className="scout-label">Robot status</legend>
            <div className="status-options">
              {STATUS_OPTIONS.map((s, i) => {
                const problems = problemsOf(form.special);
                const on = i === 0 ? !problems.length : problems.includes(s);
                const toggle = () =>
                  set("special", i === 0 ? NORMAL_STATUS : joinProblems(on ? problems.filter((p) => p !== s) : [...problems, s]));
                return (
                  <label key={s} className={`status-option ${i === 0 ? "normal" : "flag"}`}>
                    <input type="checkbox" checked={on} onChange={toggle} />
                    <span>{i === 0 ? "Normal" : s}</span>
                  </label>
                );
              })}
            </div>
            <label className="status-option normal status-defense">
              <input type="checkbox" checked={!!form.defense} onChange={(e) => set("defense", e.target.checked)} />
              <span>Played heavy defense</span>
            </label>
          </fieldset>

          <label className="scout-block" htmlFor="scout-text">
            <span className="scout-label">Notes</span>
            <textarea
              id="scout-text"
              className="scout-textarea"
              rows={3}
              value={form.text}
              placeholder="Cycle speed, where it scores, defense, anything the drive team should know"
              onChange={(e) => set("text", e.target.value)}
            />
          </label>

          {(saveError || draftError) && <p role="alert">{saveError || draftError}</p>}
          <div className="scout-foot">
            <div className="field scout-name">
              {names.length > 0 && (
                <div className="scout-names" role="radiogroup" aria-label="Who's scouting?">
                  {names.map((n) => (
                    <button key={n} type="button" role="radio" aria-checked={n.toLowerCase() === name.toLowerCase()} onClick={() => set("scouterName", n)}>
                      {n}
                    </button>
                  ))}
                </div>
              )}
              <label>
                {names.length ? "Or type a name" : "Your name"}
                <input
                  id="scout-scouterName"
                  value={form.scouterName}
                  onChange={(e) => set("scouterName", e.target.value)}
                  autoComplete="name"
                  aria-invalid={!!errors.scouterName}
                  placeholder="Scout name"
                />
              </label>
              {errors.scouterName && <div className="field-error">{errors.scouterName}</div>}
              {offShifts && <div className="field-hint">Not on this event's shifts, so no seat is assigned. Pick your name above if it's there.</div>}
            </div>
            <div className="scout-actions">
              <SecondaryButton
                disabled={saving}
                onClick={
                  undo ??
                  (() => {
                    setSaved(null);
                    setShowErrors(false);
                    setError("");
                    replaceDraft({ ...blankForm(form.scouterName, form.matchNumber), robotNumber: autoTeam ?? "" });
                  })
                }
              >
                {undo ? "Undo" : "Clear"}
              </SecondaryButton>
              <PrimaryButton type="submit" disabled={!canSave || saving}>
                {saving ? "Saving…" : "Save report"}
              </PrimaryButton>
            </div>
          </div>
        </form>

        <div className="scout-side">
          <Card
            title={match ? `Match ${match}` : "This match"}
            subtitle={
              match ? (inMatch.length ? `${pluralize(inMatch.length, "report")} so far` : "No reports yet") : "Enter a match number to see who's covered"
            }
            action={match && inMatch.length > 0 ? <TextAction href={href({ name: "matches", match })}>Open →</TextAction> : undefined}
          >
            {inMatch.length > 0 &&
              inMatch.map((r) => (
                <div key={r.id} className={`list-row ${r.robotNumber === robot ? "is-current" : ""}`}>
                  <div className="list-main">
                    <div className="t-label-lg">
                      {r.robotNumber}
                      {"waiting" in r && " · Queued"}
                    </div>
                    <div className="t-body-sm c-muted ellipsis">
                      Auto {r.autoPerformance} · Teleop {r.pointScoring} · {r.scouterName}
                    </div>
                  </div>
                  {isFlagged(r) && <Icon name="flag" size={14} />}
                </div>
              ))}
          </Card>

          <Card
            title="Your reports"
            subtitle={name ? `Newest from ${name}${fix ? ". Fix a mistake for 30 minutes after saving." : ""}` : "Add your name to see your reports"}
          >
            {mine.length === 0 ? (
              <div className="empty-note">Nothing yet. Your saved reports show up here.</div>
            ) : (
              mine.map((r) =>
                fixing === r.id && fix ? (
                  <FixReport key={r.id} report={r} by={name} fix={fix} onDone={() => setFixing("")} />
                ) : (
                  <div key={r.id} className="list-row">
                    <a className="list-main" href={href({ name: "teams", team: r.robotNumber })}>
                      <div className="t-label-lg">
                        {r.robotNumber} <span className="c-muted t-label-sm">· M{r.matchNumber}</span>
                      </div>
                      <div className="t-body-sm c-muted ellipsis">
                        Auto {r.autoPerformance} · Teleop {r.pointScoring}
                      </div>
                    </a>
                    {r.waiting ? (
                      <StatusPill text="Waiting" color="var(--warning)" />
                    ) : (
                      <>
                        {fix && canFix(r, now) && <TextAction onClick={() => setFixing(r.id)}>Fix</TextAction>}
                        <span className="t-body-sm c-muted" style={{ whiteSpace: "nowrap" }}>
                          {formatReportTime(r.timestamp, now)}
                        </span>
                      </>
                    )}
                  </div>
                ),
              )
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

export function BigInput({
  id,
  label,
  value,
  onChange,
  error,
  placeholder,
  inputRef,
  inputMode,
  list,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  placeholder: string;
  inputRef?: Ref<HTMLInputElement>;
  inputMode?: "numeric" | "text";
  list?: string;
}) {
  return (
    <div className="big-input">
      <label htmlFor={id} className="scout-label">
        {label}
      </label>
      <input
        id={id}
        ref={inputRef}
        value={value}
        placeholder={placeholder}
        inputMode={inputMode}
        autoComplete="off"
        list={list}
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && (
        <div className="field-error" id={`${id}-error`}>
          {error}
        </div>
      )}
    </div>
  );
}

function Rating({
  id,
  label,
  hint,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  hint: string;
  value: number | null;
  onChange: (v: number | null) => void;
  error?: string;
}) {
  return (
    <fieldset className="scout-block" aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="scout-label">
        {label} <span className="scout-hint">{hint}</span>
      </legend>
      <div className="rating" role="radiogroup" aria-invalid={!!error}>
        {RATING_HINTS.map((h, i) => {
          const n = i + 1;
          return (
            <label key={n} className="rating-option" title={`${n}: ${h}`}>
              <input
                type="radio"
                id={n === 1 ? id : undefined}
                name={id}
                value={n}
                checked={value === n}
                onChange={() => onChange(n)}
                // A checked radio fires no change, so a second tap clears it here.
                onClick={() => value === n && onChange(null)}
              />
              <span className="rating-num">{n}</span>
              <span className="rating-hint">{h}</span>
            </label>
          );
        })}
      </div>
      {error && (
        <div className="field-error" id={`${id}-error`}>
          {error}
        </div>
      )}
    </fieldset>
  );
}
