import { useEffect, useState } from "react";
import { Card, PageHeading, PrimaryButton, SecondaryButton, Skeleton, TextAction } from "../components/ui";
import { navigate } from "../lib/router";
import { api, setPendingInvite, type AuthClient, type InvitePreview, type Me, type Session } from "../lib/session";

type Loaded = { state: "loading" } | { state: "ok"; invite: InvitePreview } | { state: "gone"; message: string };

/**
 * Where an invite email's link lands (#/invite/<token>). Shows who's inviting
 * them to which team; signed out, it sends them to sign in or sign up and
 * remembers the link for when they're back; signed in, one button joins.
 */
export function InvitePage({
  client,
  token,
  session,
  me,
  onSignIn,
  onSignUp,
  onSignOut,
  preview,
}: {
  client: AuthClient;
  token: string;
  /** Null when signed out. */
  session: Session | null;
  me: Me | null;
  onSignIn: () => void;
  onSignUp: () => void;
  onSignOut: () => void;
  /** Already known (skips loading it). */
  preview?: InvitePreview;
}) {
  const [loaded, setLoaded] = useState<Loaded>(preview ? { state: "ok", invite: preview } : { state: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setPendingInvite(token);
    if (preview) return;
    client.invite(token).then(
      (invite) => live && setLoaded({ state: "ok", invite }),
      (err: Error) => {
        if (!live) return;
        setPendingInvite(null);
        setLoaded({ state: "gone", message: err.message });
      },
    );
    return () => {
      live = false;
    };
  }, [client, token, preview]);

  const done = () => {
    setPendingInvite(null);
    navigate({ name: "overview" }, { replace: true });
  };

  async function join() {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      await api.acceptInvite(session, token);
      done();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  if (loaded.state === "loading") {
    return (
      <div className="auth-page" aria-busy="true">
        <Skeleton height={36} width="60%" />
        <Skeleton height={160} />
      </div>
    );
  }
  if (loaded.state === "gone") {
    return (
      <div className="auth-page">
        <PageHeading title="This invite can't be used" />
        <Card>
          <div className="t-body c-silver">{loaded.message}</div>
          <div style={{ marginTop: 14 }}>
            <PrimaryButton href="#/overview">Go to Resonance Scouting</PrimaryButton>
          </div>
        </Card>
      </div>
    );
  }

  const inv = loaded.invite;
  const team = `FRC ${inv.team}`;
  const onTeam = me?.team?.number ?? null;
  return (
    <div className="auth-page">
      <PageHeading title={`Join ${team}`} subtitle={`${inv.invitedBy} invited you to the team's scouting on Resonance Scouting.`} />
      <Card>
        <div className="t-overline">Invite</div>
        <div className="t-title-lg" style={{ marginTop: 4 }}>
          {team} · {inv.teamName}
        </div>
        <div className="kv" style={{ marginTop: 8 }}>
          <span className="kv-label">From</span>
          <span className="kv-value">{inv.invitedBy}</span>
        </div>
        <div className="kv">
          <span className="kv-label">Sent to</span>
          <span className="kv-value">{inv.email}</span>
        </div>
        <div className="kv">
          <span className="kv-label">Works until</span>
          <span className="kv-value">{new Date(inv.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
        </div>

        <div className="onboard-step">
          {!me ? (
            <>
              <div className="t-body-sm c-muted">Create an account or sign in, and you'll join {team} right after. Any sign-in works: Google, GitHub or email.</div>
              <div className="toolbar">
                <PrimaryButton onClick={onSignUp}>Create account</PrimaryButton>
                <SecondaryButton onClick={onSignIn}>Sign in</SecondaryButton>
              </div>
            </>
          ) : onTeam === inv.team ? (
            <>
              <div className="t-body-sm c-muted">You're already on {team}.</div>
              <div>
                <PrimaryButton onClick={done}>Open the dashboard</PrimaryButton>
              </div>
            </>
          ) : onTeam !== null ? (
            <>
              <div className="t-body-sm c-warning">
                You're on FRC {onTeam}. To join {team}, leave FRC {onTeam} in Settings first, then open this link again.
              </div>
              <div>
                <SecondaryButton onClick={done}>Open the dashboard</SecondaryButton>
              </div>
            </>
          ) : (
            <>
              <div className="t-body-sm c-muted">
                You'll join as a member.
                {me.request && me.request.team !== inv.team ? ` Your request to join FRC ${me.request.team} is cancelled.` : ""}
              </div>
              <div>
                <PrimaryButton onClick={() => void join()} disabled={busy}>
                  {busy ? "Joining…" : `Join ${team}`}
                </PrimaryButton>
              </div>
            </>
          )}
          {error && (
            <div className="t-body-sm c-warning" role="alert">
              {error}
            </div>
          )}
        </div>
      </Card>
      {me && (
        <div className="auth-foot">
          <span className="t-body-sm c-muted ellipsis">Signed in as {me.user.email ?? me.user.name}</span>
          <span className="spacer" />
          <TextAction onClick={onSignOut}>Sign out</TextAction>
        </div>
      )}
    </div>
  );
}
