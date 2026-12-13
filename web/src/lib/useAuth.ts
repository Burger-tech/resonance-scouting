import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AuthClient, AuthError, loadRefreshToken, saveRefreshToken, Session, type Me, type SessionResponse } from "./session";

export type AuthPhase =
  /** Local / self-hosted mode: no accounts. */
  | "off"
  | "loading"
  | "signed-out"
  /** A stored session exists, but the sign-in server can't be reached. */
  | "offline"
  | "signed-in";

export interface HostedAuth {
  phase: AuthPhase;
  client: AuthClient;
  session: Session | null;
  me: Me | null;
  error: string | null;
  signIn: (r: SessionResponse) => void;
  signOut: () => void;
  retry: () => void;
}

export function useHostedAuth(enabled: boolean, authUrl: string): HostedAuth {
  const client = useMemo(() => new AuthClient(authUrl), [authUrl]);
  const [phase, setPhase] = useState<AuthPhase>(enabled ? "loading" : "off");
  const [session, setSession] = useState<Session | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current = useRef<Session | null>(null);

  const reset = useCallback(() => {
    saveRefreshToken(null);
    current.current = null;
    setSession(null);
    setMe(null);
    setPhase("signed-out");
  }, []);

  const start = useCallback(
    (refreshToken: string) => {
      const s: Session = new Session(client, refreshToken, {
        onMe: (next) => {
          if (current.current === s) setMe(next);
        },
        onExpired: () => {
          if (current.current !== s) return;
          setError("Your session ended. Sign in again.");
          reset();
        },
      });
      current.current = s;
      setSession(s);
      return s;
    },
    [client, reset],
  );

  // Resume a stored session.
  useEffect(() => {
    if (!enabled) return;
    const stored = loadRefreshToken();
    if (!stored) {
      setPhase("signed-out");
      return;
    }
    setPhase("loading");
    const s = start(stored);
    s.refresh().then(
      () => {
        if (current.current !== s) return;
        setError(null);
        setPhase("signed-in");
      },
      (err: unknown) => {
        if (current.current !== s) return;
        if (err instanceof AuthError && err.status === 401) return; // onExpired already signed out
        setError((err as Error).message);
        setPhase("offline");
      },
    );
  }, [enabled, start, attempt]);

  const signIn = useCallback(
    (r: SessionResponse) => {
      saveRefreshToken(r.refreshToken);
      start(r.refreshToken).accept(r);
      setError(null);
      setPhase("signed-in");
    },
    [start],
  );

  const signOut = useCallback(() => {
    const s = current.current;
    if (s) client.logOut(s.refreshToken).catch(() => {});
    setError(null);
    reset();
  }, [client, reset]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { phase, client, session, me, error, signIn, signOut, retry };
}
