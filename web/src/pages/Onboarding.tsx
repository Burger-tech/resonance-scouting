import { useEffect, useState, type FormEvent } from "react";
import { Card, Field, PageHeading, PrimaryButton, SecondaryButton, TextAction } from "../components/ui";
import { navigate } from "../lib/router";
import { api, AuthError, isValidTeamNumber, type Me, type Session } from "../lib/session";
import { formatReportTime } from "../lib/stats";
import { useNow } from "../lib/useNow";

type Lookup =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "found"; number: number; name: string }
  | { state: "new"; number: number }
  | { state: "error"; message: string };

/**
 * Shown after sign-in until the person is on a team. The first person from a
 * team registers it (number + name) and becomes its admin; everyone after asks
 * to join and waits for an admin to approve.
 */
export function Onboarding({ session, me, onSignOut }: { session: Session; me: Me; onSignOut: () => void }) {
  return (
    <div className="auth-page">
      {me.request ? <Pending session={session} request={me.request} /> : <ChooseTeam session={session} me={me} />}
      <div className="auth-foot">
        <span className="t-body-sm c-muted ellipsis">Signed in as {me.user.email ?? me.user.name}</span>
        <span className="spacer" />
        <TextAction onClick={onSignOut}>Sign out</TextAction>
      </div>
    </div>
  );
}

function ChooseTeam({ session, me }: { session: Session; me: Me }) {
  const [number, setNumber] = useState("");
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  const [teamName, setTeamName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstName = me.user.name.split(/\s+/)[0] || me.user.name;

  async function find(e: FormEvent) {
    e.preventDefault();
    if (!isValidTeamNumber(number)) return;
    const n = Number(number);
    setError(null);
    setLookup({ state: "checking" });
    try {
      const team = await session.client.team(n);
      setLookup({ state: "found", number: n, name: team.name });
    } catch (err) {
      if (err instanceof AuthError && err.status === 404) setLookup({ state: "new", number: n });
      else setLookup({ state: "error", message: (err as Error).message });
    }
  }

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeading title={`Welcome, ${firstName}`} subtitle="Scouting data belongs to a team. Find yours to get started." />
      <Card>
        <form className="auth-form" style={{ marginTop: 0 }} onSubmit={find}>
          <div className="field-row" style={{ alignItems: "flex-end" }}>
            <Field
              label="FRC team number"
              value={number}
              onChange={(v) => {
                setNumber(v.replace(/\D/g, "").slice(0, 5));
                setLookup({ state: "idle" });
                setError(null);
              }}
              placeholder="9068"
              autoComplete="off"
            />
            <PrimaryButton type="submit" disabled={!isValidTeamNumber(number) || lookup.state === "checking"}>
              {lookup.state === "checking" ? "Looking…" : "Continue"}
            </PrimaryButton>
          </div>
        </form>

        {lookup.state === "found" && (
          <div className="onboard-step">
            <div className="t-overline">Already on Resonance</div>
            <div className="t-title-lg">
              FRC {lookup.number} · {lookup.name}
            </div>
            <div className="t-body-sm c-muted">Ask to join and one of the team's admins will let you in. You'll get access as soon as they approve.</div>
            <div>
              <PrimaryButton disabled={busy} onClick={() => run(() => api.requestJoin(session, lookup.number))}>
                {busy ? "Sending…" : "Ask to join"}
              </PrimaryButton>
            </div>
          </div>
        )}

        {lookup.state === "new" && (
          <form
            className="onboard-step"
            onSubmit={(e) => {
              e.preventDefault();
              if (!teamName.trim()) return;
              void run(async () => {
                await api.createTeam(session, lookup.number, teamName.trim());
                // Straight into the setup guide (replace: the change lands in the same render as the new team).
                navigate({ name: "setup" }, { replace: true });
              });
            }}
          >
            <div className="t-overline">New team</div>
            <div className="t-title-lg">Set up FRC {lookup.number}</div>
            <div className="t-body-sm c-muted">
              You're the first one here from team {lookup.number}, so you'll be its admin. Next, a short setup guide gets your tablets
              connected and your teammates in.
            </div>
            <Field label="Team name" value={teamName} onChange={setTeamName} placeholder="Resonance" autoComplete="organization" />
            <div>
              <PrimaryButton type="submit" disabled={!teamName.trim() || busy}>
                {busy ? "Creating…" : "Create team"}
              </PrimaryButton>
            </div>
          </form>
        )}

        {lookup.state === "error" && <div className="t-body-sm c-warning" style={{ marginTop: 12 }}>{lookup.message}</div>}
        {error && <div className="t-body-sm c-warning" style={{ marginTop: 12 }}>{error}</div>}
      </Card>
    </>
  );
}

const POLL_MS = 8_000;

function Pending({ session, request }: { session: Session; request: NonNullable<Me["request"]> }) {
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Refreshing the session also picks up the approval (and the new database access).
  useEffect(() => {
    const t = setInterval(() => void session.refresh().catch(() => {}), POLL_MS);
    return () => clearInterval(t);
  }, [session]);

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      await api.cancelRequest(session);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const at = Date.parse(request.at);
  return (
    <>
      <PageHeading title="Waiting for approval" subtitle="A team admin approves join requests in Settings. This page opens the dashboard as soon as you're in." />
      <Card>
        <div className="onboard-step" style={{ marginTop: 0, paddingTop: 0, borderTop: "none" }}>
          <div className="t-overline">Request sent{Number.isFinite(at) ? ` ${formatReportTime(at, now)}` : ""}</div>
          <div className="t-title-lg">
            FRC {request.team} · {request.name}
          </div>
          <div className="pending-row t-body-sm c-muted">
            <span className="dot pulse" style={{ background: "var(--warning)" }} />
            Waiting for an admin
          </div>
          {error && <div className="t-body-sm c-warning">{error}</div>}
          <div>
            <SecondaryButton disabled={busy} onClick={cancel}>
              {busy ? "Cancelling…" : "Cancel request"}
            </SecondaryButton>
          </div>
        </div>
      </Card>
    </>
  );
}
