import { useCallback, useEffect, useState } from "react";
import { api, providerLabel, type JoinRequest, type Member, type Session, type SyncLogin } from "../lib/session";
import { formatReportTime, pluralize } from "../lib/stats";
import { useNow } from "../lib/useNow";
import { Card, PrimaryButton, SecondaryButton } from "./ui";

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
    if (login?.exists && !window.confirm("Make a new tablet password? Tablets using the old one stop syncing until you update them.")) return;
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
