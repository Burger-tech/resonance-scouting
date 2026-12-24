import { Questions, useDraft, Photo } from "../components/Questions";
import { useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { AiFacts, PitFacts } from "../components/ai";
import { Icon } from "../components/icons";
import {
  Card,
  Chip,
  EmptyStateCard,
  Filter,
  Meter,
  PageHeading,
  PrimaryButton,
  SecondaryButton,
  Skeleton,
  StatusPill,
  TextAction,
} from "../components/ui";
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
import { teamName, useOutsideNumbers } from "../lib/useOfficial";
import type { ReportFeed } from "../lib/useReports";
import { BigInput, UploadError, loadName, storeName, useWakeLock } from "./Scout";

type Show = "todo" | "done" | "all";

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

/** Pit scouting: a checklist of the event's teams, and the report form for one team. */
export function Pit(props: Props) {
  const { feed, outbox } = props;
  const pending = useMemo(() => outbox.pending.filter((d): d is PitDoc => d.type === "pit"), [outbox.pending]);
  // Reports still in the outbox count as visits, so the checklist moves the moment a scout saves.
  const pits = useMemo(() => latestPits([...feed.pits, ...pending.map((d) => ({ ...d, id: d._id }))]), [feed.pits, pending]);
  const waiting = useMemo(() => new Set(pending.map((d) => d.team)), [pending]);
  const list = useMemo(() => pitChecklist(feed), [feed.gpus, feed.ai, feed.reports, feed.pits, feed.plan]);

  if (props.team !== undefined) return <PitReportForm {...props} pits={pits} checklist={list.teams} />;
  return <PitList {...props} pits={pits} waiting={waiting} list={list} />;
}

function PitList({
  feed,
  outbox,
  now,
  pits,
  waiting,
  list,
}: Props & { pits: Map<string, PitReport>; waiting: Set<string>; list: ReturnType<typeof pitChecklist> }) {
  const outside = useOutsideNumbers(feed);
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<Show>("todo");
  const visited = list.teams.filter((t) => pits.has(t)).length;
  const extra = [...pits.keys()].filter((t) => !list.teams.includes(t)).length;
  const q = query.trim();
  const rows = list.teams.filter((t) => (!q || t.includes(q) || !!teamName(outside, t)?.toLowerCase().includes(q.toLowerCase())) && (show === "all" || (show === "done") === pits.has(t)));
  // Typing a team that isn't on the list offers to scout it anyway.
  const offerNew = /^\d{1,5}$/.test(q) && !list.teams.includes(q);

  const heading = (
    <PageHeading
      title="Pit scouting"
      subtitle={
        list.teams.length
          ? `${visited} of ${pluralize(list.teams.length, "team")} visited${extra ? `, plus ${extra} not on the list` : ""}.`
          : "Visit each team in the pits and record what their robot can do."
      }
      trailing={
        <>
          {outbox.pending.length > 0 && (
            <StatusPill text={outbox.sending ? "Uploading…" : `${outbox.pending.length} waiting to upload`} color="var(--warning)" />
          )}
          <PrimaryButton small href={href({ name: "pit", team: "new" })}>
            <Icon name="plus" size={14} /> New report
          </PrimaryButton>
        </>
      }
    />
  );

  if (!feed.loaded) {
    return (
      <div className="page narrow">
        {heading}
        <Skeleton height={360} />
      </div>
    );
  }

  return (
    <div className="page narrow">
      {heading}
      <UploadError outbox={outbox} />
      {list.teams.length > 0 && <Meter value={visited} max={list.teams.length} label={`${Math.round((visited / list.teams.length) * 100)}%`} />}
      <div className="toolbar">
        <Filter value={query} onChange={setQuery} placeholder="Find a team" />
        <Chip pressed={show === "todo"} onClick={() => setShow("todo")}>
          To visit
        </Chip>
        <Chip pressed={show === "done"} onClick={() => setShow("done")}>
          Visited
        </Chip>
        <Chip pressed={show === "all"} onClick={() => setShow("all")}>
          All
        </Chip>
      </div>

      {list.teams.length === 0 && !offerNew ? (
        <EmptyStateCard
          title="No team list yet"
          body="Import a roster in Events, connect Parallax or start scouting matches. You can still scout any team by number."
        >
          <PrimaryButton href={href({ name: "pit", team: "new" })}>New pit report</PrimaryButton>
        </EmptyStateCard>
      ) : (
        <Card flush>
          {offerNew && (
            <a className="pit-row" href={href({ name: "pit", team: q })}>
              <span className="pit-num-cell">
                <span className="pit-check" aria-hidden="true" />
                <span className="team-num">{q}</span>
              </span>
              <span className="t-body-sm c-muted">Not on the list. Scout it anyway</span>
              <Icon name="chevronRight" size={16} />
            </a>
          )}
          {rows.length === 0 && !offerNew ? (
            <div className="empty-note">{show === "todo" ? "Every team on the list has been visited." : "No teams match."}</div>
          ) : (
            rows.map((t) => {
              const p = pits.get(t);
              const state = waiting.has(t) ? "waiting" : p ? "done" : "";
              return (
                <a key={t} className="pit-row" href={href({ name: "pit", team: t })}>
                  <span className="pit-num-cell">
                    <span
                      className={`pit-check ${state}`}
                      aria-label={state === "waiting" ? "Saved, waiting to upload" : p ? "Visited" : "Not visited"}
                      role="img"
                    >
                      <Icon name="check" size={14} />
                    </span>
                    <span className="team-num">{t}</span>
                  </span>
                  <span className="list-main">
                    {teamName(outside, t) && <span className="t-label-lg ellipsis" style={{ display: "block" }}>{teamName(outside, t)}</span>}
                    {p ? (
                      <>
                        <span className="t-body-sm c-silver ellipsis" style={{ display: "block" }}>
                          {pitSummary(p) || "Visited"}
                        </span>
                        <span className="t-body-sm c-muted">
                          {p.scouterName} · {formatReportTime(p.timestamp, now)}
                        </span>
                      </>
                    ) : (
                      <span className="t-body-sm c-muted">Not visited yet</span>
                    )}
                  </span>
                  <Icon name="chevronRight" size={16} />
                </a>
              );
            })
          )}
        </Card>
      )}
      <div className="t-body-sm c-muted">
        {list.fromRoster
          ? `Team list from ${feed.plan?.roster.length ? "the imported event roster" : "Parallax"}${list.event ? ` (${list.event})` : ""}.`
          : "Team list from match reports and AI results so far."}
      </div>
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
}: Props & { pits: Map<string, PitReport>; checklist: string[] }) {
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
    <div className="page scout-page">
      <PageHeading
        title={team ? `Team ${team} pit report` : "Pit report"}
        crumbs={crumbs}
        subtitle={canSave ? `Reports go to ${destination}.` : "Fill in what the team told you."}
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
      <div className="scout-grid">
        <form className="card scout-form" onSubmit={submit} onKeyDown={onKeyDown} noValidate aria-label="Pit report">
          {saved && (
            <div className={`scout-saved ${uploaded ? "saved" : "queued"}`} role="status">
              <Icon name={uploaded ? "check" : "cloudOff"} size={18} />
              <div className="list-main">
                <div className="t-label-lg">
                  {uploaded ? "Saved" : "Saved in this browser"} · Team {saved.team}
                </div>
                <div className="t-body-sm c-muted">{uploaded ? "On to the next pit." : "Waiting for upload confirmation."}</div>
              </div>
              {nextTeam ? (
                <TextAction onClick={() => navigate({ name: "pit", team: nextTeam })}>Next: {nextTeam} →</TextAction>
              ) : (
                <TextAction href={href({ name: "pit" })}>Checklist →</TextAction>
              )}
            </div>
          )}

          <div className="scout-ids">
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
            <div className="weight-input">
              <label htmlFor="pit-weightLb" className="scout-label">
                Weight <span className="scout-hint">lb, without bumpers</span>
              </label>
              <input
                id="pit-weightLb"
                value={form.weightLb}
                inputMode="decimal"
                placeholder="e.g. 115"
                aria-invalid={!!errors.weightLb}
                onChange={(e) => set("weightLb", e.target.value.replace(/[^\d.]/g, ""))}
              />
              {errors.weightLb && <div className="field-error">{errors.weightLb}</div>}
            </div>
            <datalist id="pit-known-teams">
              {checklist.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>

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

          <Choice
            id="pit-drivetrain"
            label="Drivetrain"
            options={DRIVETRAINS}
            value={form.drivetrain}
            onChange={(v) => set("drivetrain", v)}
            error={errors.drivetrain}
          />

          <fieldset className="scout-block">
            <legend className="scout-label">
              Auto start positions <span className="scout-hint">Pick every one they can use</span>
            </legend>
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
          </fieldset>

          <Choice
            id="pit-autoRoutines"
            label="Auto routines"
            hint="How many they have ready"
            options={AUTO_ROUTINES}
            value={form.autoRoutines}
            onChange={(v) => set("autoRoutines", v)}
          />

          <label className="scout-block" htmlFor="pit-scoring">
            <span className="scout-label">Scoring</span>
            <textarea
              id="pit-scoring"
              className="scout-textarea"
              rows={2}
              value={form.scoring}
              placeholder="What it scores, from where, and how fast"
              onChange={(e) => set("scoring", e.target.value)}
            />
          </label>

          <Choice id="pit-endgame" label="Endgame" options={ENDGAMES} value={form.endgame} onChange={(v) => set("endgame", v)} />

          <label className="scout-block" htmlFor="pit-notes">
            <span className="scout-label">Notes</span>
            <textarea
              id="pit-notes"
              className="scout-textarea"
              rows={3}
              value={form.notes}
              placeholder="Repairs, driver experience, anything the drive team should know"
              onChange={(e) => set("notes", e.target.value)}
            />
          </label>

          {(saveError || draftError) && <p role="alert">{saveError || draftError}</p>}
          <Photo processing={processingPhoto} setProcessing={setProcessingPhoto} value={form.photo} change={(v) => set("photo", v)} />
          <Questions feed={feed} form="pit" answers={form.answers} change={(a) => set("answers", a)} />
          <div className="scout-foot">
            <div className="field scout-name">
              <label>
                Your name
                <input
                  id="pit-scouterName"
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
          </div>
        </form>

        <div className="scout-side">
          {!team ? (
            <Card title="This team">
              <div className="empty-note">Enter a team number to see what we already know.</div>
            </Card>
          ) : (
            <>
              <Card title="Last pit visit" subtitle={previous ? pitSummary(previous) : undefined}>
                {previous ? <PitFacts pit={previous} now={now} /> : <div className="empty-note">No pit report yet.</div>}
              </Card>
              {ai && (
                <Card title="AI match stats" subtitle="From Parallax" action={<TextAction href={href({ name: "teams", team })}>Team →</TextAction>}>
                  <AiFacts ai={ai} />
                </Card>
              )}
              {human && (
                <Card title="Match scouting" subtitle={`${pluralize(human.matches.length, "report")}, rank ${human.rank}`}>
                  <div className="card-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
                    <div className="kv">
                      <span className="kv-label">Avg auto</span>
                      <span className="kv-value tabular">{formatAverage(human.avgAuto)}</span>
                    </div>
                    <div className="kv">
                      <span className="kv-label">Avg teleop</span>
                      <span className="kv-value tabular">{formatAverage(human.avgTeleop)}</span>
                    </div>
                  </div>
                </Card>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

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
    <fieldset className="scout-block" aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="scout-label">
        {label} {hint && <span className="scout-hint">{hint}</span>}
      </legend>
      <div className="status-options" role="radiogroup" aria-invalid={!!error}>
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
    </fieldset>
  );
}
