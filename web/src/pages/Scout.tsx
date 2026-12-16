import {useEffect} from "react";
import {assigned} from "../lib/events";
import {Questions,useDraft} from "../components/Questions";
import { useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Icon } from "../components/icons";
import { Card, PrimaryButton, PageHeading, SecondaryButton, StatusPill, TextAction } from "../components/ui";
import { href } from "../lib/router";
import {
  blankForm,
  buildDoc,
  nextMatch,
  RATING_HINTS,
  STATUS_OPTIONS,
  validate,
  type FormErrors,
  type MatchDoc,
  type ScoutForm,
} from "../lib/scout";
import { formatReportTime, isFlagged, pluralize } from "../lib/stats";
import type { MatchReport } from "../lib/types";
import type { Outbox } from "../lib/useOutbox";
import type { ReportFeed } from "../lib/useReports";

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

type Saved = { kind: "saved" | "queued"; doc: MatchDoc };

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
}: {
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
  const [form,setForm,draftError]=useDraft<ScoutForm>(feed,"match-"+JSON.stringify(prefill),() => ({
    ...blankForm(feed.scope==="practice"?"Practice scout":loadName() || accountName || "", prefill.match ?? feed.plan?.schedule.find(m=>!feed.reports.some(r=>r.matchNumber===m.match))?.match??""),
    robotNumber: prefill.team ?? "",
  }));
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const teamInput = useRef<HTMLInputElement>(null);
  const matchInput = useRef<HTMLInputElement>(null);

  const [saveError,setError]=useState("");
  const errors: FormErrors = showErrors ? validate(form) : {};
  const set = <K extends keyof ScoutForm>(key: K, value: ScoutForm[K]) => setForm((f) => ({ ...f, [key]: value }));

  const knownTeams = useMemo(
    () => [...new Set(feed.reports.map((r) => r.robotNumber))].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b)),
    [feed.reports],
  );
  const match = form.matchNumber.trim();
  const robot = form.robotNumber.trim();
  const inMatch = useMemo(
    () => (match ? feed.reports.filter((r) => r.matchNumber === match).sort((a, b) => b.timestamp - a.timestamp) : []),
    [feed.reports, match],
  );
  const duplicate = robot ? inMatch.filter((r) => r.robotNumber === robot) : [];
  const name = form.scouterName.trim();
  const assignment=assigned(feed.plan,match,name);
  useEffect(()=>{
    if(assignment.team&&!prefill.team)setForm(f=>f.auto||f.teleop||f.text||f.robotNumber?f:{...f,robotNumber:assignment.team!});
  },[match,assignment.team,prefill.team,setForm]);
  const mine = useMemo(() => {
    const pendingIds = new Set(outbox.pending.map((d) => d._id));
    const synced = feed.reports.filter((r) => r.scouterName === name && !pendingIds.has(r.id));
    const rows: (MatchReport & { waiting?: boolean })[] = [
      ...outbox.pending
        .filter((d): d is MatchDoc => d.type === "match" && d.scouterName === name)
        .map((d) => ({ ...d, id: d._id, waiting: true })),
      ...synced,
    ];
    return rows.sort((a, b) => b.timestamp - a.timestamp).slice(0, 8);
  }, [feed.reports, outbox.pending, name]);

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
      if(feed.event)doc.event=feed.event;
      doc.answers=form.answers;
      setError("");
      if(feed.scope!=="practice")storeName(doc.scouterName);
      const kind = await outbox.submit(doc);
      setSaved({ kind, doc });
      navigator.vibrate?.(45);
      setShowErrors(false);
      const next=assignment.team?nextMatch(doc.matchNumber):doc.matchNumber;
      setForm(f=>({...blankForm(f.scouterName,next),robotNumber:assigned(feed.plan,next,name).team??""}));
      teamInput.current?.focus();
    } catch(error){setError(String(error))} finally {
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
      <StatusPill
        text={outbox.sending ? "Uploading…" : `${outbox.pending.length} waiting to upload`}
        color="var(--warning)"
      />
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
          feed.scope==="practice"?"Simulated match · You are watching Red 1. Saves stay in this session.":canSave ? (
            <>
              Reports go to {destination} and show up on every dashboard and tablet. <span className="hide-sm">Press <kbd>Ctrl</kbd> + <kbd>Enter</kbd> to save.</span>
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

      {outbox.error && (
        <div className="banner" role="alert">
          <div className="banner-main">
            <div className="t-title">{pluralize(outbox.pending.length, "report")} saved in this browser, not uploaded yet</div>
            <div className="t-body-sm c-muted">{outbox.error} They'll upload on their own once the database is reachable.</div>
          </div>
          <SecondaryButton onClick={outbox.retry} disabled={outbox.sending}>
            {outbox.sending ? "Retrying…" : "Retry now"}
          </SecondaryButton>
        </div>
      )}

      <div className="scout-grid">
        <form className="card scout-form" onSubmit={submit} onKeyDown={onKeyDown} noValidate aria-label="Match report">
          {saved && (
            <div className={`scout-saved ${saved.kind}`} role="status">
              <Icon name={saved.kind === "saved" ? "check" : "cloudOff"} size={18} />
              <div className="list-main">
                <div className="t-label-lg">
                  {saved.kind === "saved" ? "Saved" : "Saved in this browser"} · Team {saved.doc.robotNumber} in M{saved.doc.matchNumber}
                </div>
                <div className="t-body-sm c-muted">
                  {saved.kind === "saved" ? saved.doc.matchNumber===match?"The match number is kept.":"Ready for the next match." : "It uploads when the connection is back."}
                </div>
              </div>
              <TextAction
                onClick={() => {
                  set("matchNumber", nextMatch(saved.doc.matchNumber));
                  setSaved(null);
                  teamInput.current?.focus();
                }}
              >
                Next match →
              </TextAction>
            </div>
          )}

          <div className="scout-ids">
            <BigInput
              id="scout-matchNumber"
              label="Match"
              value={form.matchNumber}
              onChange={v=>setForm(f=>({...f,matchNumber:v,robotNumber:assigned(feed.plan,v,name).team??(assignment.seat?"":f.robotNumber)}))}
              error={errors.matchNumber}
              placeholder="Match #"
              inputRef={matchInput}
              inputMode="numeric"
            />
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
          {feed.plan?.schedule.find(s=>s.match===match)&&<div className="work work-row">
          {feed.plan.schedule.find(s=>s.match===match)!.teams.map((t,i)=><button key={t} type="button" aria-pressed={robot===t} onClick={()=>set("robotNumber",t)}>{i<3?"R":"B"}{i%3+1} · {t}</button>)}</div>}
          {assignment.seat&&<div className="scout-note">Assigned {assignment.seat} · Team {assignment.team}{assignment.team!==robot?" · Manual override":""}</div>}
          {assignment.onBreak&&<div className="scout-note">You are on break this match.</div>}
          {duplicate.length > 0 && (
            <div className="scout-note" role="note">
              <Icon name="info" size={16} />
              <span>
                Team {robot} in M{match} already has {pluralize(duplicate.length, "report")} (
                {duplicate.map((r) => r.scouterName).join(", ")}). Saving adds a second opinion.
              </span>
            </div>
          )}

          <Rating id="scout-auto" label="Autonomous" hint="Moving and scoring on its own" value={form.auto} onChange={(v) => set("auto", v)} error={errors.auto} />
          <Rating id="scout-teleop" label="Teleop scoring" hint="Points put up with drivers in control" value={form.teleop} onChange={(v) => set("teleop", v)} error={errors.teleop} />

          <fieldset className="scout-block">
            <legend className="scout-label">Robot status</legend>
            <div className="status-options" role="radiogroup">
              {STATUS_OPTIONS.map((s, i) => (
                <label key={s} className={`status-option ${i === 0 || s==="Played Heavy Defense" ? "normal" : "flag"}`}>
                  <input type="radio" name="scout-status" value={s} checked={form.special === s} onChange={() => set("special", s)} />
                  <span>{i === 0 ? "Normal" : s}</span>
                </label>
              ))}
            </div>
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

          {(saveError||draftError)&&<p role="alert">{saveError||draftError}</p>}
          <Questions feed={feed} form="match" answers={form.answers} change={a=>set("answers",a)}/>
          <div className="scout-foot">
            <div className="field scout-name">
              <label>
                Your name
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
            </div>
            <div className="scout-actions">
              <SecondaryButton onClick={() => setForm((f) => blankForm(f.scouterName, f.matchNumber))}>Clear</SecondaryButton>
              <PrimaryButton type="submit" disabled={!canSave || saving}>
                {saving ? "Saving…" : "Save report"}
              </PrimaryButton>
            </div>
          </div>
        </form>

        <div className="scout-side">
          <Card
            title={match ? `Match ${match}` : "This match"}
            subtitle={match ? (inMatch.length ? `${pluralize(inMatch.length, "report")} so far` : "No reports yet") : "Enter a match number to see who's covered"}
            action={match && inMatch.length > 0 ? <TextAction href={href({ name: "matches", match })}>Open →</TextAction> : undefined}
          >
            {inMatch.length > 0 &&
              inMatch.map((r) => (
                <div key={r.id} className={`list-row ${r.robotNumber === robot ? "is-current" : ""}`}>
                  <div className="list-main">
                    <div className="t-label-lg">{r.robotNumber}</div>
                    <div className="t-body-sm c-muted ellipsis">
                      Auto {r.autoPerformance} · Teleop {r.pointScoring} · {r.scouterName}
                    </div>
                  </div>
                  {isFlagged(r) && <Icon name="flag" size={14} />}
                </div>
              ))}
          </Card>

          <Card title="Your reports" subtitle={name ? `Newest from ${name}` : "Add your name to see your reports"}>
            {mine.length === 0 ? (
              <div className="empty-note">Nothing yet. Your saved reports show up here.</div>
            ) : (
              mine.map((r) => (
                <a key={r.id} className="list-row" href={href({ name: "teams", team: r.robotNumber })}>
                  <div className="list-main">
                    <div className="t-label-lg">
                      {r.robotNumber} <span className="c-muted t-label-sm">· M{r.matchNumber}</span>
                    </div>
                    <div className="t-body-sm c-muted ellipsis">
                      Auto {r.autoPerformance} · Teleop {r.pointScoring}
                    </div>
                  </div>
                  {r.waiting ? (
                    <StatusPill text="Waiting" color="var(--warning)" />
                  ) : (
                    <span className="t-body-sm c-muted" style={{ whiteSpace: "nowrap" }}>
                      {formatReportTime(r.timestamp, now)}
                    </span>
                  )}
                </a>
              ))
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
  onChange: (v: number) => void;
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
              <input type="radio" id={n === 1 ? id : undefined} name={id} value={n} checked={value === n} onChange={() => onChange(n)} />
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
