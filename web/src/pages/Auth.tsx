import { useState, type FormEvent } from "react";
import { Card, Field, PageHeading, PrimaryButton, SecondaryButton, SectionHeading, TextAction } from "../components/ui";
import { isValidTeamNumber, logIn, signUp, waitForTeamDb, type TeamSession } from "../lib/auth";
import { href } from "../lib/router";

interface AuthProps {
  server: string;
  onSignedIn: (session: TeamSession, remember: boolean) => void;
  onDemo: () => void;
}

const MIN_PASSWORD = 8;

function RememberToggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="check t-body-sm c-silver">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      Keep this device signed in
    </label>
  );
}

export function Login({ server, onSignedIn, onDemo }: AuthProps) {
  const [team, setTeam] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = isValidTeamNumber(team) && password.length > 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await logIn(server, team, password), remember);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page auth-page">
      <PageHeading title="Sign in" subtitle="Your team's scouting reports, live from the stands." />
      <Card>
        <SectionHeading title="Team account" subtitle="Every scout and tablet on your team uses the same login." />
        <form className="auth-form" onSubmit={submit}>
          <Field label="Team number" value={team} onChange={(v) => setTeam(v.replace(/\D/g, ""))} placeholder="9068" autoComplete="username" />
          <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
          <RememberToggle checked={remember} onChange={setRemember} />
          {error && <div className="t-body-sm c-warning">{error}</div>}
          <PrimaryButton type="submit" block disabled={!ready || busy}>
            {busy ? "Signing in…" : "Sign in"}
          </PrimaryButton>
        </form>
      </Card>
      <div className="auth-foot">
        <span className="t-body-sm c-muted">New team?</span>
        <TextAction href={href({ name: "signup" })}>Create an account →</TextAction>
        <span className="topbar-spacer" />
        <TextAction onClick={onDemo}>Explore demo data</TextAction>
      </div>
    </div>
  );
}

export function SignUp({ server, onSignedIn, onDemo }: AuthProps) {
  const [team, setTeam] = useState("");
  const [teamName, setTeamName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const problem =
    team && !isValidTeamNumber(team)
      ? "Enter your FRC team number."
      : password && password.length < MIN_PASSWORD
        ? `Use at least ${MIN_PASSWORD} characters. The whole team will share this password.`
        : confirm && confirm !== password
          ? "Passwords don't match."
          : null;
  const ready = isValidTeamNumber(team) && password.length >= MIN_PASSWORD && confirm === password;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setError(null);
    try {
      setBusy("Creating account…");
      const session = await signUp(server, { teamNumber: team, teamName, password });
      setBusy("Setting up your team database…");
      await waitForTeamDb(server, session);
      onSignedIn(session, remember);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page auth-page">
      <PageHeading
        title="Create team account"
        subtitle="One account per FRC team. Your reports are stored in a private database only your team can read."
      />
      <Card>
        <form className="auth-form" onSubmit={submit}>
          <div className="field-row">
            <Field label="Team number" value={team} onChange={(v) => setTeam(v.replace(/\D/g, ""))} placeholder="9068" autoComplete="username" />
            <Field label="Team name" value={teamName} onChange={setTeamName} placeholder="Optional" autoComplete="organization" />
          </div>
          <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="new-password" hint={`At least ${MIN_PASSWORD} characters. Shared by your scouts and tablets.`} />
          <Field label="Confirm password" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
          <RememberToggle checked={remember} onChange={setRemember} />
          {(error ?? problem) && <div className="t-body-sm c-warning">{error ?? problem}</div>}
          <PrimaryButton type="submit" block disabled={!ready || busy !== null}>
            {busy ?? "Create account"}
          </PrimaryButton>
        </form>
      </Card>
      <div className="auth-foot">
        <span className="t-body-sm c-muted">Already registered?</span>
        <TextAction href={href({ name: "login" })}>Sign in →</TextAction>
        <span className="topbar-spacer" />
        <TextAction onClick={onDemo}>Explore demo data</TextAction>
      </div>
      <Card>
        <SectionHeading
          title="Rather run it yourself?"
          subtitle="Install the database and dashboard on a laptop in your pit. No accounts, nothing leaves your network."
        />
        <div className="code-box" style={{ marginTop: 12 }}>
          <pre>curl -fsSL {typeof window === "undefined" ? "" : window.location.origin}/install.sh | sh</pre>
        </div>
        <div style={{ marginTop: 10 }}>
          <SecondaryButton href="https://github.com/Burger-tech/resonance-scouting/tree/main/selfhost">Self-hosting guide</SecondaryButton>
        </div>
      </Card>
    </div>
  );
}
