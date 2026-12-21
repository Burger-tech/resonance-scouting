import { useEffect, useRef, useState, type FormEvent } from "react";
import { ProviderLogo } from "../components/icons";
import { Card, Field, PageHeading, PrimaryButton, SecondaryButton, SectionHeading, Skeleton, TextAction } from "../components/ui";
import { href } from "../lib/router";
import { AuthError, providerLabel, returnAddress, type AuthClient, type Provider, type SessionResponse } from "../lib/session";

interface AuthProps {
  client: AuthClient;
  onSignedIn: (r: SessionResponse) => void;
  onDemo: () => void;
  /** Shown above the form, e.g. "Your session ended." */
  notice?: string | null;
}

const MIN_PASSWORD = 8;

// One /config request per page load, shared by every screen that shows the buttons.
const providerCache = new Map<string, Promise<Provider[]>>();

function useProviders(client: AuthClient): { providers: Provider[] | null; error: string | null } {
  const [state, setState] = useState<{ providers: Provider[] | null; error: string | null }>({ providers: null, error: null });
  useEffect(() => {
    let live = true;
    let request = providerCache.get(client.base);
    if (!request) {
      request = client.providers();
      providerCache.set(client.base, request);
      request.catch(() => providerCache.delete(client.base));
    }
    request.then(
      (providers) => live && setState({ providers, error: null }),
      (err: unknown) => live && setState({ providers: [], error: (err as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [client]);
  return state;
}

function ProviderButtons({ client, verb }: { client: AuthClient; verb: string }) {
  const { providers, error } = useProviders(client);
  if (error) return <div className="t-body-sm c-warning">{error}</div>;
  if (!providers) {
    return (
      <div className="oauth-buttons" aria-busy="true">
        <Skeleton height={40} />
        <Skeleton height={40} />
      </div>
    );
  }
  if (!providers.length) return null;
  return (
    <>
      <div className="oauth-buttons">
        {providers.map((p) => (
          <a key={p} className="btn btn-secondary btn-block oauth-btn" href={client.oauthUrl(p, returnAddress())}>
            <ProviderLogo provider={p} />
            {verb} with {providerLabel[p]}
          </a>
        ))}
      </div>
      <div className="or-divider" role="separator">
        <span>or use email</span>
      </div>
    </>
  );
}

function Notice({ text }: { text?: string | null }) {
  if (!text) return null;
  return (
    <div className="banner" role="status">
      <div className="banner-main t-body-sm">{text}</div>
    </div>
  );
}

export function Login({ client, onSignedIn, onDemo, notice }: AuthProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = email.includes("@") && password.length > 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await client.logIn(email, password));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <PageHeading title="Sign in" subtitle="Your team's scouting reports, live from the stands." />
      <Notice text={notice} />
      <Card>
        <ProviderButtons client={client} verb="Continue" />
        <form className="auth-form" onSubmit={submit}>
          <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" />
          <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
          {error && <div className="t-body-sm c-warning">{error}</div>}
          <PrimaryButton type="submit" block disabled={!ready || busy}>
            {busy ? "Signing in…" : "Sign in"}
          </PrimaryButton>
          <TextAction href={href({ name: "forgot" })}>Forgot your password?</TextAction>
        </form>
      </Card>
      <div className="auth-foot">
        <span className="t-body-sm c-muted">New here?</span>
        <TextAction href={href({ name: "signup" })}>Create an account →</TextAction>
        <span className="spacer" />
        <TextAction onClick={onDemo}>Explore demo data</TextAction>
      </div>
    </div>
  );
}

export function SignUp({ client, onSignedIn, onDemo }: AuthProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const problem =
    password && password.length < MIN_PASSWORD
      ? `Use at least ${MIN_PASSWORD} characters.`
      : confirm && confirm !== password
        ? "Passwords don't match."
        : null;
  const ready = name.trim() !== "" && email.includes("@") && password.length >= MIN_PASSWORD && confirm === password;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await client.signUp({ name: name.trim(), email: email.trim(), password }));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <PageHeading
        title="Create account"
        subtitle="Everyone on your team gets their own login. Next you'll set up your team, or ask to join it if a teammate already has."
      />
      <Card>
        <ProviderButtons client={client} verb="Sign up" />
        <form className="auth-form" onSubmit={submit}>
          <Field label="Your name" value={name} onChange={setName} autoComplete="name" placeholder="Shown to your teammates" />
          <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" />
          <div className="field-row">
            <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="new-password" />
            <Field label="Confirm password" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
          </div>
          {(error ?? problem) && <div className="t-body-sm c-warning">{error ?? problem}</div>}
          <PrimaryButton type="submit" block disabled={!ready || busy}>
            {busy ? "Creating account…" : "Create account"}
          </PrimaryButton>
        </form>
      </Card>
      <div className="auth-foot">
        <span className="t-body-sm c-muted">Already have an account?</span>
        <TextAction href={href({ name: "login" })}>Sign in →</TextAction>
        <span className="spacer" />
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

// Codes are single-use; remember which ones this page already sent (React may run effects twice in development).
const exchanged = new Set<string>();

/** Where Google/GitHub sign-in lands: trades the one-time code for a session. */
export function AuthCallback({
  client,
  code,
  error,
  onSignedIn,
}: {
  client: AuthClient;
  code?: string;
  error?: string;
  onSignedIn: (r: SessionResponse) => void;
}) {
  const [failure, setFailure] = useState<string | null>(error ?? (code ? null : "The sign-in link is missing its code."));
  const done = useRef(onSignedIn);
  done.current = onSignedIn;

  useEffect(() => {
    if (!code || error || exchanged.has(code)) return;
    exchanged.add(code);
    client.exchange(code).then(
      (r) => done.current(r),
      (err: unknown) => setFailure(err instanceof AuthError ? err.message : "Sign-in failed. Try again."),
    );
  }, [client, code, error]);

  if (!failure) {
    return (
      <div className="auth-page">
        <PageHeading title="Signing you in…" />
        <Skeleton height={120} />
      </div>
    );
  }
  return (
    <div className="auth-page">
      <PageHeading title="Couldn't sign you in" />
      <Card>
        <div className="t-body c-silver">{failure}</div>
        <div style={{ marginTop: 14 }}>
          <PrimaryButton href={href({ name: "login" })}>Back to sign in</PrimaryButton>
        </div>
      </Card>
    </div>
  );
}

/** Asks for a reset email. The answer is the same whether or not there's an account, so it can't be used to find one. */
export function ForgotPassword({ client }: { client: AuthClient }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ready = email.includes("@");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.forgotPassword(email.trim(), returnAddress());
      setSentTo(email.trim());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <PageHeading title="Reset your password" subtitle="For accounts that sign in with an email and password." />
      <Card>
        {sentTo ? (
          <div className="auth-form">
            <div className="t-body">
              If there's an account for <b>{sentTo}</b>, a reset link is on its way. It works once, for an hour.
            </div>
            <div className="t-body-sm c-muted">
              Nothing after a few minutes? Check spam, and the address. Accounts made with Google or GitHub have no password: sign in with
              those instead.
            </div>
            <SecondaryButton onClick={() => setSentTo(null)}>Send again</SecondaryButton>
          </div>
        ) : (
          <form className="auth-form" onSubmit={submit}>
            <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" />
            {error && <div className="t-body-sm c-warning">{error}</div>}
            <PrimaryButton type="submit" block disabled={!ready || busy}>
              {busy ? "Sending…" : "Email me a reset link"}
            </PrimaryButton>
          </form>
        )}
      </Card>
      <div className="auth-foot">
        <TextAction href={href({ name: "login" })}>← Back to sign in</TextAction>
      </div>
    </div>
  );
}

/** The emailed link: choose a new password, which signs this browser in and every other device out. */
export function ResetPassword({ client, token, onSignedIn }: { client: AuthClient; token?: string; onSignedIn: (r: SessionResponse) => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; expired: boolean } | null>(null);
  const problem =
    password && password.length < MIN_PASSWORD
      ? `Use at least ${MIN_PASSWORD} characters.`
      : confirm && confirm !== password
        ? "Passwords don't match."
        : null;
  const ready = !!token && password.length >= MIN_PASSWORD && confirm === password;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy || !token) return;
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await client.resetPassword(token, password));
    } catch (err) {
      setError({ text: (err as Error).message, expired: err instanceof AuthError && err.code === "bad_reset" });
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <PageHeading title="Choose a new password" subtitle="This signs you in here and signs out every other device." />
      <Card>
        {!token ? (
          <div className="auth-form">
            <div className="t-body c-warning">This link is missing its code. Open the link from the email again, or ask for a new one.</div>
            <TextAction href={href({ name: "forgot" })}>Ask for a new link →</TextAction>
          </div>
        ) : (
          <form className="auth-form" onSubmit={submit}>
            <Field label="New password" type="password" value={password} onChange={setPassword} autoComplete="new-password" hint="At least 8 characters." />
            <Field label="Confirm password" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
            {(problem || error) && <div className="t-body-sm c-warning">{problem ?? error?.text}</div>}
            {error?.expired && <TextAction href={href({ name: "forgot" })}>Ask for a new link →</TextAction>}
            <PrimaryButton type="submit" block disabled={!ready || busy}>
              {busy ? "Saving…" : "Save and sign in"}
            </PrimaryButton>
          </form>
        )}
      </Card>
    </div>
  );
}
