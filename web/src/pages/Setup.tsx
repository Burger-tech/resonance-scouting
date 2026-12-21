import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../components/icons";
import { CloudGpuKeys, TbaKeyCard } from "../components/parallax";
import { InviteTeammates, Requests, TabletLoginFields, useRoster, useSyncLogin, type Roster, type SyncLoginState } from "../components/team";
import { Card, CopyBox, PageHeading, PrimaryButton, SecondaryButton, TextAction } from "../components/ui";
import { docsUrl, href, navigate } from "../lib/router";
import type { Me, Session } from "../lib/session";
import { pluralize } from "../lib/stats";
import { MODES, scoutingMode } from "../lib/teamdocs";
import type { MatchScoutingMode, TeamSettings } from "../lib/types";
import type { Cloud } from "../lib/useCloud";
import type { ReportFeed } from "../lib/useReports";

type TeamMe = Me & { team: NonNullable<Me["team"]> };

export type SetupStepId = "scouting" | "tablets" | "people" | "gpus" | "done";

const LABELS: Record<SetupStepId, string> = { scouting: "Scouting", tablets: "Tablets", people: "Team", gpus: "GPUs", done: "Done" };

/** The guide's steps. Cloud GPUs only when the site offers them and the team wants AI. */
export function setupSteps(mode: MatchScoutingMode, cloudOffered: boolean): SetupStepId[] {
  return ["scouting", "tablets", "people", ...(mode !== "people" && cloudOffered ? (["gpus"] as const) : []), "done"];
}

/** Whether to nudge an admin toward the guide: a team that hasn't finished or dismissed it and has nothing in it yet. */
export const needsSetup = (feed: ReportFeed) => feed.loaded && feed.status !== "error" && !feed.settings?.setupAt && feed.reports.length === 0;

/**
 * The setup guide for a new team's admin, opened right after the team is
 * registered (and from Settings or the Overview banner later): how the team
 * scouts matches, getting the tablets connected, bringing teammates in, and
 * cloud GPUs. Every step saves as it goes and can be skipped.
 */
export function Setup({
  session,
  me,
  feed,
  step,
  siteUrl,
  cloud,
  onSaveMode,
  onDone,
}: {
  session: Session;
  me: TeamMe;
  feed: ReportFeed;
  /** From the route; unknown or missing means the first step. */
  step?: string;
  /** The dashboard's address, for the app download and sign-up links. */
  siteUrl: string;
  cloud?: Cloud;
  onSaveMode?: (mode: MatchScoutingMode) => Promise<void>;
  /** Marks the guide done for the team, so the Overview stops offering it. */
  onDone?: () => Promise<void>;
}) {
  const team = me.team.number;
  const [chosen, setChosen] = useState<MatchScoutingMode | null>(null);
  const mode = chosen ?? scoutingMode(feed.settings);
  const steps = setupSteps(mode, !!cloud?.info);
  const index = Math.max(0, steps.indexOf(step as SetupStepId));
  const current = steps[index]!;
  const go = (i: number) => navigate({ name: "setup", step: steps[Math.min(Math.max(i, 0), steps.length - 1)] });
  const back = index > 0 ? () => go(index - 1) : undefined;
  const next = () => go(index + 1);
  const sync = useSyncLogin(session, team, true);
  // Faster while the admin is waiting for people to ask to join.
  const roster = useRoster(session, team, current === "people" ? 8_000 : 30_000);

  return (
    <div className="auth-page wizard">
      <Progress team={team} steps={steps} index={index} />
      {current === "scouting" && (
        <ScoutingStep
          settings={feed.settings}
          loaded={feed.loaded}
          cloudOffered={!!cloud?.info}
          onSave={onSaveMode}
          onNext={(m) => {
            setChosen(m);
            // The steps after this one depend on the choice.
            navigate({ name: "setup", step: setupSteps(m, !!cloud?.info)[1] });
          }}
        />
      )}
      {current === "tablets" && <TabletsStep team={team} appUrl={new URL("app/", siteUrl).toString()} sync={sync} back={back} next={next} />}
      {current === "people" && (
        <PeopleStep session={session} team={team} signupUrl={`${siteUrl}#/signup`} roster={roster} back={back} next={next} />
      )}
      {current === "gpus" && cloud?.info && (
        <>
          <PageHeading
            title="AI scouting on cloud GPUs"
            subtitle="Optional, and you can do it any time in Settings. Parallax watches each match's video on GPUs rented on your team's own RunPod account, billed by the hour only while an event is running."
          />
          <Card title="What you'll need">
            <ul className="wizard-needs">
              <li>
                <a href="https://www.runpod.io" target="_blank" rel="noreferrer">
                  A RunPod account
                </a>{" "}
                with some credit on it. RunPod bills it for the GPUs.
              </li>
              <li>
                <a href="https://huggingface.co/facebook/sam3" target="_blank" rel="noreferrer">
                  Access to facebook/sam3
                </a>{" "}
                for a Hugging Face account. Request it first, since approval can take a while.
              </li>
              <li>
                <a href="https://www.thebluealliance.com/account" target="_blank" rel="noreferrer">
                  A The Blue Alliance read key
                </a>
                , to follow the event and find the match videos.
              </li>
            </ul>
          </Card>
          <TbaKeyCard session={session} team={team} admin keys={cloud.keys} onSaved={cloud.setKeys} />
          <CloudGpuKeys session={session} team={team} admin info={cloud.info} keys={cloud.keys} onSaved={cloud.setKeys} />
          <Nav back={back}>
            <PrimaryButton onClick={next}>{cloud.keys?.ready ? "Continue" : "Skip for now"}</PrimaryButton>
          </Nav>
        </>
      )}
      {current === "done" && (
        <DoneStep
          team={team}
          settings={feed.settings}
          mode={mode}
          sync={sync}
          roster={roster}
          cloudReady={steps.includes("gpus") ? !!cloud?.keys?.ready : null}
          back={back}
          onDone={onDone}
        />
      )}
    </div>
  );
}

function Progress({ team, steps, index }: { team: number; steps: SetupStepId[]; index: number }) {
  return (
    <nav className="wizard-progress" aria-label="Setup steps">
      <div className="t-overline">
        Set up FRC {team} · Step {index + 1} of {steps.length}
      </div>
      <ol style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((s, i) => (
          <li key={s} className={i < index ? "done" : i === index ? "current" : undefined}>
            <a href={href({ name: "setup", step: s })} aria-current={i === index ? "step" : undefined}>
              <span className="wizard-bar" />
              <span className="wizard-label">{LABELS[s]}</span>
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Nav({ back, children }: { back?: () => void; children: ReactNode }) {
  return (
    <div className="wizard-nav">
      {back && <SecondaryButton onClick={back}>Back</SecondaryButton>}
      <span className="spacer" />
      <TextAction href="#/overview">Finish later</TextAction>
      {children}
    </div>
  );
}

function ScoutingStep({
  settings,
  loaded,
  cloudOffered,
  onSave,
  onNext,
}: {
  settings: TeamSettings | null;
  loaded: boolean;
  cloudOffered: boolean;
  onSave?: (mode: MatchScoutingMode) => Promise<void>;
  onNext: (mode: MatchScoutingMode) => void;
}) {
  const [pick, setPick] = useState<MatchScoutingMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selected = pick ?? scoutingMode(settings);

  async function next() {
    // Saved even when it's the default, so the team (and every tablet) has an explicit choice.
    if (onSave && (!settings?.updatedAt || selected !== settings.matchScouting)) {
      setBusy(true);
      setError(null);
      try {
        await onSave(selected);
      } catch (err) {
        setError((err as Error).message);
        setBusy(false);
        return;
      }
      setBusy(false);
    }
    onNext(selected);
  }

  return (
    <>
      <PageHeading title="How will you scout matches?" subtitle="Tablets follow this the next time they sync. You can change it any time in Settings." />
      <Card>
        <div className="mode-options" role="radiogroup" aria-label="Who scouts matches">
          {MODES.map((m) => (
            <label key={m.id} className="mode-option">
              <input type="radio" name="setup-match-scouting" checked={selected === m.id} disabled={busy} onChange={() => setPick(m.id)} />
              <span className="mode-text">
                <span className="t-label-lg">{m.label}</span>
                <span className="t-body-sm c-muted">{m.detail}</span>
              </span>
            </label>
          ))}
        </div>
        {selected !== "people" && (
          <div className="t-body-sm c-muted" style={{ marginTop: 12 }}>
            {cloudOffered
              ? "Parallax scouts from the match videos on rented GPUs. A later step sets that up, or you can skip it for now."
              : "Parallax runs on a GPU machine you connect later with an agent key, from Settings."}
          </div>
        )}
        {error && (
          <div className="t-body-sm c-warning" role="alert" style={{ marginTop: 10 }}>
            {error}
          </div>
        )}
      </Card>
      <Nav>
        <PrimaryButton onClick={() => void next()} disabled={busy || !loaded}>
          {busy ? "Saving…" : "Continue"}
        </PrimaryButton>
      </Nav>
    </>
  );
}

function TabletsStep({ team, appUrl, sync, back, next }: { team: number; appUrl: string; sync: SyncLoginState; back?: () => void; next: () => void }) {
  return (
    <>
      <PageHeading
        title="Get the tablets ready"
        subtitle="Scouts use the Resonance Scouting app on Android tablets and phones. Reports save on the device first, so scouting works without Wi-Fi, and upload when there's a connection."
      />
      <Card>
        <ol className="wizard-list">
          <li>
            <span className="wizard-num" aria-hidden="true">
              1
            </span>
            <div className="wizard-list-body">
            <div className="t-label-lg">Install the app on each tablet</div>
            <div className="t-body-sm c-muted">Open this address in the tablet's browser and download the app. Android asks to allow installs from the browser the first time.</div>
            <CopyBox label="App download link" text={appUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")} />
            </div>
          </li>
          <li>
            <span className="wizard-num" aria-hidden="true">
              2
            </span>
            <div className="wizard-list-body">
            <div className="t-label-lg">Connect it to FRC {team}</div>
            <div className="t-body-sm c-muted">
              Open the app and choose <strong className="c-silver">Cloud</strong>, then one of these:
            </div>
            <div className="wizard-option">
              <div className="t-label c-silver">A scout's own phone or tablet</div>
              <div className="t-body-sm c-muted">Sign in with their own account. They ask to join FRC {team} the same way as on this site, and you approve them in the next step.</div>
            </div>
            <div className="wizard-option">
              <div className="t-label c-silver">A shared team tablet</div>
              <div className="t-body-sm c-muted">
                Tap <strong className="c-silver">Use a tablet login</strong> and enter the team's tablet login. Make it here, then copy the password onto each shared tablet.
              </div>
              <TabletLoginFields state={sync} />
            </div>
            </div>
          </li>
        </ol>
      </Card>
      <Nav back={back}>
        <PrimaryButton onClick={next}>Continue</PrimaryButton>
      </Nav>
    </>
  );
}

function PeopleStep({
  session,
  team,
  signupUrl,
  roster,
  back,
  next,
}: {
  session: Session;
  team: number;
  signupUrl: string;
  roster: Roster;
  back?: () => void;
  next: () => void;
}) {
  const members = roster.data?.members.length;
  const requests = roster.data?.requests ?? [];
  return (
    <>
      <PageHeading
        title="Bring in your team"
        subtitle={`Scouts, drive team and mentors each get an account, so every report shows who scouted it. On the team so far: ${
          members === undefined ? "…" : members === 1 ? "just you" : pluralize(members, "member")
        }.`}
      />
      <InviteTeammates session={session} team={team} admin signupUrl={signupUrl} onChange={() => void roster.reload()} />
      {roster.error && !roster.data && <div className="t-body-sm c-warning">{roster.error}</div>}
      {requests.length ? (
        <Requests session={session} team={team} requests={requests} onChange={roster.reload} title="Waiting for you" />
      ) : (
        <Card>
          <div className="pending-row t-body-sm c-muted">
            <span className="dot pulse" style={{ background: "var(--muted)" }} />
            Join requests show up here as people ask.
          </div>
        </Card>
      )}
      <div className="t-body-sm c-muted">
        Make another mentor or student lead an admin in Settings → Members, so more than one person can let people in and change settings.
      </div>
      <Nav back={back}>
        <PrimaryButton onClick={next}>Continue</PrimaryButton>
      </Nav>
    </>
  );
}

function DoneStep({
  team,
  settings,
  mode,
  sync,
  roster,
  cloudReady,
  back,
  onDone,
}: {
  team: number;
  settings: TeamSettings | null;
  mode: MatchScoutingMode;
  sync: SyncLoginState;
  roster: Roster;
  /** Null when the guide had no cloud GPU step. */
  cloudReady: boolean | null;
  back?: () => void;
  onDone?: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const marked = useRef(false);
  // Reaching the end counts as done, even if the tab is closed here.
  useEffect(() => {
    if (marked.current || settings?.setupAt || !onDone) return;
    marked.current = true;
    void onDone().catch(() => {});
  }, [settings?.setupAt, onDone]);

  async function finish() {
    setBusy(true);
    if (!marked.current && onDone) await onDone().catch(() => {});
    navigate({ name: "overview" });
  }

  const members = roster.data?.members.length ?? 0;
  const waiting = roster.data?.requests.length ?? 0;
  const tablets = !!sync.login?.exists || !!sync.login?.password;
  const modeLabel = MODES.find((m) => m.id === mode)!.label;
  return (
    <>
      <PageHeading title={`FRC ${team} is set up`} subtitle="Here's where things stand. You can change any of it later in Settings." />
      <Card flush>
        <CheckRow ok label="Match scouting" value={modeLabel} step="scouting" />
        <CheckRow
          ok={tablets}
          label="Tablets"
          value={tablets ? "Tablet login made for shared tablets" : "No tablet login yet. Scouts can still sign in with their own accounts."}
          step="tablets"
        />
        <CheckRow
          ok={members > 1}
          label="Team"
          value={`${members > 1 ? pluralize(members, "member") : "Just you so far"}${waiting ? `, ${waiting} waiting for you` : ""}`}
          step="people"
        />
        {cloudReady !== null && (
          <CheckRow ok={cloudReady} label="Cloud GPUs" value={cloudReady ? "Keys saved. Start a run from the GPU page." : "Not set up yet"} step="gpus" />
        )}
      </Card>
      <div className="t-body-sm c-muted">Reports show up on the dashboard as the tablets sync. You can also scout a match from the dashboard's Scout page.</div>
      <div className="t-body-sm c-muted">
        Before your first event, walk your scouts through{" "}
        <a className="text-link" href={docsUrl("match-scouting")} target="_blank" rel="noreferrer">
          match scouting
        </a>{" "}
        and{" "}
        <a className="text-link" href={docsUrl("pit-scouting")} target="_blank" rel="noreferrer">
          pit scouting
        </a>{" "}
        in the docs.
      </div>
      <div className="wizard-nav">
        {back && <SecondaryButton onClick={back}>Back</SecondaryButton>}
        <span className="spacer" />
        <PrimaryButton onClick={() => void finish()} disabled={busy}>
          Open the dashboard
        </PrimaryButton>
      </div>
    </>
  );
}

function CheckRow({ ok, label, value, step }: { ok: boolean; label: string; value: string; step: SetupStepId }) {
  return (
    <div className="list-row">
      <span className={`check-mark ${ok ? "ok" : ""}`}>
        {ok && <Icon name="check" size={14} />}
        <span className="sr-only">{ok ? "Done:" : "Not done:"}</span>
      </span>
      <div className="list-main">
        <div className="t-label-lg">{label}</div>
        <div className="t-body-sm c-muted">{value}</div>
      </div>
      <TextAction href={href({ name: "setup", step })}>{ok ? "Change" : "Set up"}</TextAction>
    </div>
  );
}
