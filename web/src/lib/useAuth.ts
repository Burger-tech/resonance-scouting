import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AuthClient, AuthError, loadRefreshToken, loadSavedMe, saveMe, saveRefreshToken, Session, type Me, type SessionResponse } from "./session";

export type AuthPhase =
  /** Local / self-hosted mode: no accounts. */
  | "off"
  | "loading"
  | "signed-out"
  /**
   * A stored session exists, but the sign-in server can't be reached. `me` is
   * the profile saved last time (when there is one), so scouting keeps working;
   * it signs back in by itself once the server answers.
   */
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

const OFFLINE_RETRY_MS = 30_000;
/** How long the dashboard waits on the sign-in server before opening with the saved profile. */
export const SLOW_START_MS = 4_000;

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
    saveMe(null);
    current.current = null;
    setSession(null);
    setMe(null);
    setPhase("signed-out");
  }, []);

  const start = useCallback(
    (refreshToken: string) => {
      const s: Session = new Session(client, refreshToken, {
        onMe: (next) => {
          if (current.current !== s) return;
          setMe(next);
          saveMe(next);
          // Any answer from the auth service (an upload's token, say) means it's reachable again.
          setPhase((p) => (p === "offline" ? "signed-in" : p));
        },
        onExpired: () => {
          if (current.current !== s) return;
          // Another tab changed the password (or signed in again) and saved a newer session: carry on with that
          // one rather than wiping it.
          const stored = loadRefreshToken();
          if (stored && stored !== s.refreshToken) {
            void start(stored).refresh().catch(() => {});
            return;
          }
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
    // Slow to answer (venue Wi-Fi that connects but goes nowhere): open with the profile saved last time
    // and carry on signing in behind it, so scouting doesn't wait.
    const slow = setTimeout(() => {
      const saved = loadSavedMe();
      if (current.current !== s || !saved) return;
      setMe(saved);
      setPhase((p) => (p === "loading" ? "offline" : p));
    }, SLOW_START_MS);
    s.refresh().then(
      () => {
        clearTimeout(slow);
        if (current.current !== s) return;
        setError(null);
        setPhase("signed-in");
      },
      (err: unknown) => {
        clearTimeout(slow);
        if (current.current !== s) return;
        if (err instanceof AuthError && err.status === 401) return; // onExpired already signed out
        setError((err as Error).message);
        setMe(loadSavedMe());
        setPhase("offline");
      },
    );
    return () => clearTimeout(slow);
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

  // Offline: keep trying in the background (without leaving the dashboard) until the server answers.
  useEffect(() => {
    if (phase !== "offline") return;
    const s = current.current;
    if (!s) return;
    let live = true;
    const attempt = () =>
      s.refresh().then(
        () => {
          if (!live || current.current !== s) return;
          setError(null);
          setPhase("signed-in");
        },
        () => {}, // still offline (a 401 signs out through onExpired)
      );
    const timer = setInterval(attempt, OFFLINE_RETRY_MS);
    window.addEventListener("online", attempt);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("online", attempt);
    };
  }, [phase]);

  return { phase, client, session, me, error, signIn, signOut, retry };
}
