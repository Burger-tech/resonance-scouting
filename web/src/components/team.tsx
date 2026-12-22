import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, providerLabel, type InviteList, type InviteResult, type JoinRequest, type Member, type Session, type SyncLogin } from "../lib/session";
import { formatReportTime, pluralize } from "../lib/stats";
import { useNow } from "../lib/useNow";
import { tabletSetupCode } from "../lib/transfer";
import { Card, CopyBox, Field, PrimaryButton, SecondaryButton, TextAction } from "./ui";
import { confirmAction } from "./confirm";

/** Team pieces shared by Settings and the setup guide: roster, join requests, the tablet login. */

export function useRoster(session: Session, team: number, pollMs = 30_000) {
  const [data, setData] = useState<{ members: Member[]; requests: JoinRequest[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await api.members(session, team));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [session, team]);
  useEffect(() => {
    void reload();
    const t = setInterval(() => void reload(), pollMs);
    return () => clearInterval(t);
  }, [reload, pollMs]);
  return { data, error, reload };
}

export type Roster = ReturnType<typeof useRoster>;

export function Avatar({ name }: { name: string }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
  return (
    <span className="avatar" aria-hidden="true">
      {initials || "?"}
    </span>
  );
}

export const via = (logins: string[]) => logins.map((l) => providerLabel[l as keyof typeof providerLabel] ?? l).join(", ");

export function Requests({
  session,
  team,
  requests,
  onChange,
  title = "Join requests",
}: {
  session: Session;
  team: number;
  requests: JoinRequest[];
  onChange: () => Promise<void>;
  title?: string;
}) {
  const now = useNow();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    setError(null);
    try {
      await fn();
      await onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card flush title={title} subtitle={`${pluralize(requests.length, "person", "people")} asking to join FRC ${team}`}>
      {requests.map((r) => {
        const at = r.at ? Date.parse(r.at) : NaN;
        return (
          <div className="list-row" key={r.id}>
            <Avatar name={r.name} />
            <div className="list-main">
              <div className="t-label-lg ellipsis">{r.name}</div>
              <div className="t-body-sm c-muted ellipsis">
                {r.email ?? `via ${via(r.logins)}`}
                {Number.isFinite(at) ? ` · asked ${formatReportTime(at, now)}` : ""}
              </div>
            </div>
            <div className="row-actions">
              <SecondaryButton small disabled={busy === r.id} onClick={() => act(r.id, () => api.deny(session, team, r.id))}>
                Deny
              </SecondaryButton>
              <PrimaryButton small disabled={busy === r.id} onClick={() => act(r.id, () => api.approve(session, team, r.id))}>
                Approve
              </PrimaryButton>
            </div>
          </div>
        );
      })}
      {error && <div className="t-body-sm c-warning" style={{ padding: "0 16px 12px" }}>{error}</div>}
    </Card>
  );
}

/** The team's shared tablet login (admins only): whether it exists, and making or resetting it. */
export function useSyncLogin(session: Session, team: number, admin: boolean) {
  const [login, setLogin] = useState<SyncLogin | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!admin) return;
    api.syncLogin(session, team).then(setLogin, (err: unknown) => setError((err as Error).message));
  }, [admin, session, team]);

  async function reset() {
    if (login?.exists && !(await confirmAction("Make a new tablet password? Tablets using the old one stop syncing until you update them.", { confirm: "Make new password", danger: true }))) return;
    setBusy(true);
    setError(null);
    try {
      setLogin(await api.resetSyncLogin(session, team));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return { login, busy, error, reset, username: login?.username ?? `team-${team}-sync` };
}

export type SyncLoginState = ReturnType<typeof useSyncLogin>;

/** Username, the password (once, right after it's made) and the button that makes or resets it. */
export function TabletLoginFields({ state }: { state: SyncLoginState }) {
  const { login, busy, error, reset, username } = state;
  const [copied, setCopied] = useState(false);
  return (
    <>
      <div className="kv">
        <span className="kv-label">Username</span>
        <span className="kv-value mono">{username}</span>
      </div>
      {login?.password ? (
        <div className="secret-box">
          <div className="t-body-sm c-muted">Password. Copy it now; it won't be shown again.</div>
          <div className="secret-row">
            <code className="mono">{login.password}</code>
            <SecondaryButton small onClick={() => void navigator.clipboard?.writeText(login.password ?? "").then(() => setCopied(true))}>
              {copied ? "Copied" : "Copy"}
            </SecondaryButton>
          </div>
          <TabletSetupCode username={username} password={login.password} />
        </div>
      ) : (
        <div className="kv">
          <span className="kv-label">Password</span>
          <span className="kv-value c-muted">{login ? (login.exists ? "Hidden. Reset to see a new one." : "Not created yet") : "…"}</span>
        </div>
      )}
      <div style={{ marginTop: 10 }}>
        <SecondaryButton
          small
          disabled={busy || !login}
          onClick={() => {
            setCopied(false);
            void reset();
          }}
        >
          {busy ? "Working…" : login?.exists || login?.password ? "Reset tablet password" : "Create tablet login"}
        </SecondaryButton>
      </div>
      {error && <div className="t-body-sm c-warning" style={{ marginTop: 8 }}>{error}</div>}
    </>
  );
}

/**
 * The tablet login as a QR code: on a tablet's Tablet login screen, Scan setup code fills it in.
 * Shown only alongside the password itself, which is on screen at the same moment.
 */
function TabletSetupCode({ username, password }: { username: string; password: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    void import("qrcode").then((q) => {
      if (canvas.current) void q.toCanvas(canvas.current, tabletSetupCode(username, password), { width: 220, margin: 2 }).catch(() => undefined);
    });
  }, [username, password]);
  return (
    <div style={{ marginTop: 10 }}>
      <canvas ref={canvas} style={{ maxWidth: "100%", height: "auto", borderRadius: 6 }} aria-label="Tablet setup code" role="img" />
      <div className="t-body-sm c-muted">On each tablet, open Tablet login and tap Scan setup code. Anyone who sees this code can sync as the team.</div>
    </div>
  );
}

const DAY_MS = 86_400_000;

/**
 * Getting people onto the team: the sign-up link anyone can pass on (they ask
 * to join and an admin approves), and for admins, email invites that let
 * someone straight in, with the ones still waiting.
 */
export function InviteTeammates({
  session,
  team,
  admin,
  signupUrl,
  onChange,
}: {
  session: Session;
  team: number;
  admin: boolean;
  signupUrl: string;
  /** After an invite is made, sent again or revoked (e.g. to reload the roster). */
  onChange?: () => void;
}) {
  const now = useNow();
  const [list, setList] = useState<InviteList | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<InviteResult | null>(null);

  const reload = useCallback(async () => {
    if (!admin) return;
    try {
      setList(await api.invites(session, team));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [admin, session, team]);
  useEffect(() => void reload(), [reload]);

  async function act(key: string, fn: () => Promise<InviteResult | null>) {
    setBusy(key);
    setError(null);
    try {
      const r = await fn();
      if (r) setResult(r);
      await reload();
      onChange?.();
      return r;
    } catch (err) {
      setError((err as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    const to = email.trim();
    if (!to || busy) return;
    setResult(null);
    if (await act("new", () => api.invite(session, team, to))) setEmail("");
  }

  const emailOn = list?.email ?? true;
  const invites = list?.invites ?? [];
  return (
    <Card
      title="Invite teammates"
      subtitle={
        admin
          ? emailOn
            ? "Email someone an invite. When they open it and sign in, they're on the team; no approval needed."
            : "Make a one-time invite link and send it to them yourself. When they open it and sign in, they're on the team."
          : "Send people the sign-up link. They ask to join, and a team admin lets them in."
      }
    >
      <div className="card-body stack" style={{ gap: 12 }}>
        {admin && (
          <form className="inline-form" style={{ marginTop: 0 }} onSubmit={send} aria-label="Invite by email">
            <Field label="Email address" type="email" value={email} onChange={setEmail} autoComplete="off" placeholder="scout@example.com" />
            <PrimaryButton type="submit" disabled={!email.trim() || !!busy}>
              {busy === "new" ? (emailOn ? "Sending…" : "Making…") : emailOn ? "Send invite" : "Make invite link"}
            </PrimaryButton>
          </form>
        )}
        {result && <InviteResultNote result={result} />}
        {error && (
          <div className="t-body-sm c-warning" role="alert">
            {error}
          </div>
        )}
        {admin && invites.length > 0 && (
          <div>
            <div className="t-label c-silver" style={{ marginBottom: 2 }}>
              Waiting for them
            </div>
            {invites.map((inv) => {
              const days = Math.max(1, Math.ceil((inv.expiresAt - now) / DAY_MS));
              return (
                <div className="kv" key={inv.id}>
                  <span className="kv-label">
                    <span className="c-silver">{inv.email}</span>
                    <span className="ai-hint">
                      {inv.lastSentAt ? `Emailed ${formatReportTime(inv.lastSentAt, now)}` : `Link made ${formatReportTime(inv.createdAt, now)}`} by {inv.invitedBy} · expires in{" "}
                      {pluralize(days, "day")}
                    </span>
                  </span>
                  <span className="row-actions">
                    <SecondaryButton small disabled={!!busy} onClick={() => void act(inv.id, () => api.resendInvite(session, team, inv.id))}>
                      {busy === inv.id ? "…" : emailOn ? "Send again" : "New link"}
                    </SecondaryButton>
                    <TextAction
                      onClick={async () => {
                        if (!(await confirmAction(`Revoke the invite for ${inv.email}? Its link stops working.`, { confirm: "Revoke", danger: true }))) return;
                        setResult((r) => (r?.invite.id === inv.id ? null : r));
                        void act(`x${inv.id}`, async () => (await api.revokeInvite(session, team, inv.id), null));
                      }}
                    >
                      Revoke
                    </TextAction>
                  </span>
                </div>
              );
            })}
          </div>
        )}
        <div className="stack" style={{ gap: 6, borderTop: admin ? "1px solid var(--line-soft)" : undefined, paddingTop: admin ? 12 : 0 }}>
          <div className="t-body-sm c-muted">
            {admin ? "Or share the sign-up link. People who use it ask to join FRC " + team + ", and you approve them above." : `They enter team number ${team} after signing up.`}
          </div>
          <CopyBox label="Sign-up link" text={signupUrl} />
        </div>
      </div>
    </Card>
  );
}

/** After an invite: sent, or the link to pass on (it's never shown again). */
function InviteResultNote({ result }: { result: InviteResult }) {
  const to = result.invite.email;
  return (
    <div className="secret-box" role="status">
      {result.emailed ? (
        <div className="t-body-sm c-success">Invite emailed to {to}.</div>
      ) : (
        <div className="t-body-sm c-muted">
          {result.emailError ? `${result.emailError} ` : ""}Send this link to {to} yourself. It works once, and only this copy is shown.
        </div>
      )}
      {!result.emailed && <CopyBox label={`Invite link for ${to}`} text={result.link} />}
    </div>
  );
}
