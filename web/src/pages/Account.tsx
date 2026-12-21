import { OfflineCard } from "../components/offline";
import type { OfflineSupport } from "../lib/offline";
import { useState, type FormEvent } from "react";
import { AgentKeys, CloudGpuKeys, GpuSourceCard, ModeCard, OwnGpuConnect, TbaKeyCard } from "../components/parallax";
import { gpuSource } from "../lib/teamdocs";
import { Avatar, InviteTeammates, Requests, TabletLoginFields, useRoster, useSyncLogin, via, type Roster } from "../components/team";
import { Card, DangerButton, Field, PageHeading, PrimaryButton, SecondaryButton, StatusPill } from "../components/ui";
import { serverUrl } from "../lib/couch";
import { dashboardUrl, docsUrl } from "../lib/router";
import { api, type Me, type Session, type SessionResponse } from "../lib/session";
import { AlertsCard } from "../components/alerts";
import { pluralize } from "../lib/stats";
import type { Cloud } from "../lib/useCloud";
import { useNow } from "../lib/useNow";
import type { GpuSource, MatchScoutingMode } from "../lib/types";
import type { ReportFeed } from "../lib/useReports";
import { InsightsSetup, type SaveInsights } from "../components/InsightsSetup";
import { feedPill } from "./feedPill";

type TeamMe = Me & { team: NonNullable<Me["team"]> };

/** Settings on the public site: team, members, tablets and the signed-in profile. */
export function Account({
  session,
  me,
  feed,
  couchUrl,
  authUrl,
  onSignOut,
  onSaveMode,
  onSaveAiInsights,
  onSaveGpuSource,
  cloud,
  offline,
  onNewSession,
  discordResult,
}: {
  session: Session;
  me: TeamMe;
  feed: ReportFeed;
  couchUrl: string;
  authUrl: string;
  onSignOut: () => void;
  /** Saves who scouts matches into the team settings document. */
  onSaveMode?: (mode: MatchScoutingMode) => Promise<void>;
  onSaveAiInsights?: SaveInsights;
  /** Saves where Parallax runs (RunPod or the team's own computer). */
  onSaveGpuSource?: (source: GpuSource) => Promise<void>;
  /** Cloud GPUs, when the site offers them. */
  cloud?: Cloud;
  /** Whether this browser keeps the dashboard for offline scouting. */
  offline?: OfflineSupport;
  /** A password change ends every session; this browser carries on with the new one. */
  onNewSession?: (r: SessionResponse) => void;
  /** How adding the Discord bot went (`#/settings?discord=…`), shown once on the Alerts card. */
  discordResult?: string;
}) {
  const admin = me.team.role === "admin";
  const now = useNow();
  const roster = useRoster(session, me.team.number);
  const alone = roster.data?.members.length === 1;
  const [settingUp, setSettingUp] = useState(false);

  return (
    <div className="page narrow">
      <PageHeading
        title="Settings"
        subtitle={`Signed in as ${me.user.name}${me.user.email ? ` · ${me.user.email}` : ""}`}
        trailing={
          <div className="toolbar">
            <a className="text-action" href={docsUrl()} target="_blank" rel="noreferrer">
              Docs
            </a>
            <SecondaryButton onClick={onSignOut}>Sign out</SecondaryButton>
          </div>
        }
      />
      <TeamCard session={session} me={me} feed={feed} />
      {admin && !!roster.data?.requests.length && (
        <Requests session={session} team={me.team.number} requests={roster.data.requests} onChange={roster.reload} />
      )}
      <Members session={session} me={me} roster={roster} />
      <InviteTeammates session={session} team={me.team.number} admin={admin} signupUrl={`${dashboardUrl()}#/signup`} onChange={() => void roster.reload()} />
      {admin && <AlertsCard session={session} team={me.team.number} discordResult={discordResult} />}
      {/* Official scores, OPR and rankings for everyone, whatever runs Parallax (and cloud runs use the same key). */}
      {!settingUp && <TbaKeyCard
        session={session}
        team={me.team.number}
        admin={admin}
        keys={cloud?.keys}
        onSaved={cloud?.info ? cloud.setKeys : undefined}
      />}
      <ModeCard settings={feed.settings} canEdit={admin && !!onSaveMode && feed.loaded} onSave={onSaveMode ?? (async () => {})} now={now} />
      <Tablets session={session} me={me} couchUrl={couchUrl} />
      {offline && <OfflineCard state={offline} hosted />}
      {!settingUp && <GpuSourceCard settings={feed.settings} canEdit={admin && !!onSaveGpuSource && feed.loaded} onSave={onSaveGpuSource ?? (async () => {})} now={now} />}
      <InsightsSetup onOpenChange={setSettingUp} feed={feed} hosted={{ session, team: me.team.number, cloud }} onSave={admin && feed.loaded ? onSaveAiInsights : undefined} />
      {/* Agent keys only connect a team's own computer; RunPod runs get their database tokens from the server. */}
      {!settingUp && (gpuSource(feed.settings) === "own" ? (
        <>
          <OwnGpuConnect session={session} team={me.team.number} admin={admin} authUrl={authUrl} />
          <AgentKeys session={session} team={me.team.number} admin={admin} authUrl={authUrl} now={now} />
        </>
      ) : (
        cloud?.info && <CloudGpuKeys session={session} team={me.team.number} admin={admin} info={cloud.info} keys={cloud.keys} onSaved={cloud.setKeys} />
      ))}

      <Profile session={session} me={me} onNewSession={onNewSession} />
      {admin && alone && <DeleteTeam session={session} team={me.team.number} />}
    </div>
  );
}

function TeamCard({ session, me, feed }: { session: Session; me: TeamMe; feed: ReportFeed }) {
  const pill = feedPill(feed.status);
  const admin = me.team.role === "admin";
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(me.team.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.renameTeam(session, me.team.number, name.trim());
      await session.refresh();
      setEditing(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={`FRC ${me.team.number}`} subtitle={me.team.name} action={<StatusPill text={pill.text} color={pill.color} />}>
      <div className="card-body">
      <div className="kv">
        <span className="kv-label">Your role</span>
        <span className="kv-value">{admin ? "Admin" : "Member"}</span>
      </div>
      <div className="kv">
        <span className="kv-label">Reports</span>
        <span className="kv-value">{feed.reports.length}</span>
      </div>
      <div className="kv">
        <span className="kv-label">Database</span>
        <span className="kv-value mono">{me.team.db}</span>
      </div>
      {feed.error && <div className="t-body-sm c-warning" style={{ marginTop: 8 }}>{feed.error}</div>}
      {admin &&
        (editing ? (
          <form className="inline-form" onSubmit={save}>
            <Field label="Team name" value={name} onChange={setName} autoComplete="organization" />
            <PrimaryButton type="submit" disabled={!name.trim() || busy}>
              {busy ? "Saving…" : "Save"}
            </PrimaryButton>
            <SecondaryButton
              onClick={() => {
                setEditing(false);
                setName(me.team.name);
              }}
            >
              Cancel
            </SecondaryButton>
          </form>
        ) : (
          <div className="toolbar" style={{ marginTop: 10 }}>
            <SecondaryButton small onClick={() => setEditing(true)}>
              Rename team
            </SecondaryButton>
            <SecondaryButton small href="#/setup">
              Setup guide
            </SecondaryButton>
          </div>
        ))}
      {error && <div className="t-body-sm c-warning" style={{ marginTop: 8 }}>{error}</div>}
      </div>
    </Card>
  );
}

function Members({
  session,
  me,
  roster,
}: {
  session: Session;
  me: TeamMe;
  roster: Roster;
}) {
  const team = me.team.number;
  const admin = me.team.role === "admin";
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const members = roster.data?.members;
  const admins = members?.filter((m) => m.role === "admin").length ?? 0;

  async function act(id: string, fn: () => Promise<unknown>, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(id);
    setError(null);
    try {
      await fn();
      await roster.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card
      flush
      title="Members"
      subtitle={members ? pluralize(members.length, "member") : "Loading…"}
    >
      {roster.error && !members && <div className="t-body-sm c-warning" style={{ padding: "12px 16px" }}>{roster.error}</div>}
      {members?.map((m) => {
        const you = m.id === me.user.id;
        const lastAdmin = m.role === "admin" && admins <= 1;
        return (
          <div className="list-row" key={m.id}>
            <Avatar name={m.name} />
            <div className="list-main">
              <div className="t-label-lg ellipsis">
                {m.name}
                {you && <span className="c-muted"> (you)</span>}
              </div>
              <div className="t-body-sm c-muted ellipsis">{m.email ?? `via ${via(m.logins)}`}</div>
            </div>
            <StatusPill text={m.role === "admin" ? "Admin" : "Member"} color={m.role === "admin" ? "var(--accent)" : "var(--silver)"} />
            <div className="row-actions">
              {admin && !lastAdmin && (
                <SecondaryButton
                  small
                  disabled={busy === m.id}
                  onClick={() =>
                    act(m.id, async () => {
                      await api.setRole(session, team, m.id, m.role === "admin" ? "member" : "admin");
                      if (you) await session.refresh();
                    })
                  }
                >
                  {m.role === "admin" ? "Make member" : "Make admin"}
                </SecondaryButton>
              )}
              {admin && !you && (
                <SecondaryButton
                  small
                  disabled={busy === m.id}
                  onClick={() => act(m.id, () => api.remove(session, team, m.id), `Remove ${m.name} from FRC ${team}?`)}
                >
                  Remove
                </SecondaryButton>
              )}
              {you && !lastAdmin && (
                <SecondaryButton
                  small
                  disabled={busy === m.id}
                  onClick={() => act(m.id, () => api.leave(session, team, m.id), `Leave FRC ${team}? You'll need an admin's approval to come back.`)}
                >
                  Leave
                </SecondaryButton>
              )}
            </div>
          </div>
        );
      })}
      {error && <div className="t-body-sm c-warning" style={{ padding: "0 16px 12px" }}>{error}</div>}
      {admin && admins <= 1 && members && members.length > 1 && (
        <div className="t-body-sm c-muted" style={{ padding: "10px 16px 14px" }}>
          You're the only admin. Make someone else an admin before you leave.
        </div>
      )}
    </Card>
  );
}

function Tablets({ session, me, couchUrl }: { session: Session; me: TeamMe; couchUrl: string }) {
  const admin = me.team.role === "admin";
  const sync = useSyncLogin(session, me.team.number, admin);
  const server = sync.login?.url ?? serverUrl(couchUrl);

  return (
    <Card
      title="Tablets"
      subtitle={
        admin
          ? "Tablets sync into your team's database with a shared tablet login. Enter these in the tablet app's sync settings."
          : "Tablets sync with a shared tablet login. A team admin can create it or show it again."
      }
    >
      <div className="card-body">
        <div className="kv">
          <span className="kv-label">Server</span>
          <span className="kv-value mono">{server}</span>
        </div>
        <div className="kv">
          <span className="kv-label">Database</span>
          <span className="kv-value mono">{me.team.db}</span>
        </div>
        {admin && <TabletLoginFields state={sync} />}
      </div>
    </Card>
  );
}

function Profile({ session, me, onNewSession }: { session: Session; me: TeamMe; onNewSession?: (r: SessionResponse) => void }) {
  const [name, setName] = useState(me.user.name);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const changed = name.trim() !== "" && name.trim() !== me.user.name;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!changed || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.rename(session, name.trim());
      setMsg({ ok: true, text: "Saved." });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Your profile" subtitle={`Signs in with ${via(me.user.logins)}`}>
      <div className="card-body">
      <form className="inline-form" style={{ marginTop: 0 }} onSubmit={save}>
        <Field label="Name" value={name} onChange={setName} autoComplete="name" />
        <PrimaryButton type="submit" disabled={!changed || busy}>
          {busy ? "Saving…" : "Save"}
        </PrimaryButton>
      </form>
      {msg && <div className={`t-body-sm ${msg.ok ? "c-success" : "c-warning"}`} style={{ marginTop: 8 }}>{msg.text}</div>}
      {me.user.logins.includes("email") && <ChangePassword session={session} onNewSession={onNewSession} />}
      </div>
    </Card>
  );
}

function ChangePassword({ session, onNewSession }: { session: Session; onNewSession?: (r: SessionResponse) => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const ready = current.length > 0 && next.length >= 8;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.changePassword(session, current, next);
      setCurrent("");
      setNext("");
      setMsg({ ok: true, text: "Password changed. Other devices are signed out." });
      // Last: the new session replaces this component's.
      onNewSession?.(r);
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={submit} style={{ borderTop: "1px solid var(--line-soft)", paddingTop: 14 }}>
      <div className="t-label c-silver">Change password</div>
      <div className="field-row">
        <Field label="Current password" type="password" value={current} onChange={setCurrent} autoComplete="current-password" />
        <Field label="New password" type="password" value={next} onChange={setNext} autoComplete="new-password" hint="At least 8 characters." />
      </div>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <div className={`t-body-sm ${msg ? (msg.ok ? "c-success" : "c-warning") : "c-muted"}`} style={{ flex: "1 1 240px" }}>
          {msg?.text}
        </div>
        <PrimaryButton type="submit" disabled={!ready || busy}>
          {busy ? "Saving…" : "Change password"}
        </PrimaryButton>
      </div>
    </form>
  );
}

function DeleteTeam({ session, team }: { session: Session; team: number }) {
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (confirm !== String(team) || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteTeam(session, team);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Card className="danger-card" title="Delete team" subtitle={`Removes FRC ${team} from Resonance, including its database and every report in it. This can't be undone.`}>
      <div className="card-body">
      <form className="inline-form" style={{ marginTop: 0 }} onSubmit={submit}>
        <Field label={`Type ${team} to confirm`} value={confirm} onChange={setConfirm} autoComplete="off" />
        <DangerButton type="submit" disabled={confirm !== String(team) || busy}>
          {busy ? "Deleting…" : "Delete team"}
        </DangerButton>
      </form>
      {error && <div className="t-body-sm c-warning" style={{ marginTop: 8 }}>{error}</div>}
      </div>
    </Card>
  );
}
