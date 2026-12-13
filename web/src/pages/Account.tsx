import { useState, type FormEvent } from "react";
import { Card, Field, PageHeading, PrimaryButton, SecondaryButton, SectionHeading, StatusPill } from "../components/ui";
import { changePassword, userDbName, type TeamSession } from "../lib/auth";
import { serverUrl } from "../lib/couch";
import type { ReportFeed } from "../lib/useReports";
import { feedPill } from "./feedPill";

/** Settings page of the public site: the signed-in team's account and tablet setup. */
export function Account({
  server,
  session,
  feed,
  onSessionChange,
  onSignOut,
}: {
  server: string;
  session: TeamSession;
  feed: ReportFeed;
  onSessionChange: (s: TeamSession) => void;
  onSignOut: () => void;
}) {
  const pill = feedPill(feed.status);
  const db = userDbName(session.username);
  return (
    <div className="page narrow">
      <PageHeading
        title="Settings"
        subtitle={`Signed in as team ${session.teamNumber}${session.teamName ? ` · ${session.teamName}` : ""}.`}
        trailing={<SecondaryButton onClick={onSignOut}>Sign out</SecondaryButton>}
      />

      <Card>
        <SectionHeading title="Team database" subtitle="Private to your team. Tablets sync reports into it." action={<StatusPill text={pill.text} color={pill.color} />} />
        <div style={{ marginTop: 12 }}>
          <div className="kv">
            <span className="kv-label">Reports</span>
            <span className="kv-value">{feed.reports.length}</span>
          </div>
          <div className="kv">
            <span className="kv-label">Database</span>
            <span className="kv-value">{db}</span>
          </div>
        </div>
        {feed.error && (
          <div className="t-body-sm c-warning" style={{ marginTop: 8 }}>
            {feed.error}
          </div>
        )}
      </Card>

      <Card>
        <SectionHeading title="Connect tablets" subtitle="Enter these in the tablet app's sync settings. The password is your team password." />
        <div style={{ marginTop: 12 }}>
          <div className="kv">
            <span className="kv-label">Server</span>
            <span className="kv-value">{serverUrl(server)}</span>
          </div>
          <div className="kv">
            <span className="kv-label">Database</span>
            <span className="kv-value">{db}</span>
          </div>
          <div className="kv">
            <span className="kv-label">Username</span>
            <span className="kv-value">{session.username}</span>
          </div>
        </div>
      </Card>

      <ChangePassword server={server} session={session} onChanged={onSessionChange} />
    </div>
  );
}

function ChangePassword({
  server,
  session,
  onChanged,
}: {
  server: string;
  session: TeamSession;
  onChanged: (s: TeamSession) => void;
}) {
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const ready = next.length >= 8 && next === confirm;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      onChanged(await changePassword(server, session, next));
      setNext("");
      setConfirm("");
      setMsg({ ok: true, text: "Password changed. Update it on your tablets too." });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <SectionHeading title="Change team password" subtitle="Every device signed in with the old password will need the new one." />
      <form className="auth-form" onSubmit={submit}>
        <div className="field-row">
          <Field label="New password" type="password" value={next} onChange={setNext} autoComplete="new-password" />
          <Field label="Confirm" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <div className={`t-body-sm ${msg ? (msg.ok ? "c-success" : "c-warning") : "c-muted"}`} style={{ flex: "1 1 240px" }}>
            {msg?.text ?? (next && next.length < 8 ? "At least 8 characters." : confirm && confirm !== next ? "Passwords don't match." : "")}
          </div>
          <PrimaryButton type="submit" disabled={!ready || busy}>
            {busy ? "Saving…" : "Change password"}
          </PrimaryButton>
        </div>
      </form>
    </Card>
  );
}
