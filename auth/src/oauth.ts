import type { Env } from "./env";
import { HttpError } from "./http";
import { b64url, b64urlDecode, hmac, hmacVerify } from "./jwt";

export type Provider = "google" | "github";

export interface Profile {
  id: string;
  email: string | null;
  name: string;
}

export function configuredProviders(env: Env): Provider[] {
  const out: Provider[] = [];
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) out.push("google");
  if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) out.push("github");
  return out;
}

export function provider(name: string | undefined, env: Env): Provider {
  const p = configuredProviders(env).find((x) => x === name);
  if (!p) throw new HttpError(404, `Sign-in with ${name ?? "that provider"} isn't set up.`, "unknown_provider");
  return p;
}

export function authorizeUrl(p: Provider, env: Env, redirectUri: string, state: string): string {
  if (p === "google") {
    const q = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID!,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state,
      prompt: "select_account",
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
  }
  const q = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID!,
    redirect_uri: redirectUri,
    scope: "read:user user:email",
    state,
    allow_signup: "true",
  });
  return `https://github.com/login/oauth/authorize?${q}`;
}

async function getJson<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new HttpError(502, `${what} failed (${res.status}).`, "oauth_failed");
  return (await res.json()) as T;
}

/** Trades the provider's authorization code for the signed-in person's profile. */
export async function fetchProfile(p: Provider, env: Env, code: string, redirectUri: string): Promise<Profile> {
  if (p === "google") {
    const token = await getJson<{ access_token?: string }>(
      await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
          code,
          client_id: env.GOOGLE_CLIENT_ID!,
          client_secret: env.GOOGLE_CLIENT_SECRET!,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
      }),
      "Google sign-in",
    );
    if (!token.access_token) throw new HttpError(502, "Google didn't return an access token.", "oauth_failed");
    const info = await getJson<{ sub: string; email?: string; email_verified?: boolean; name?: string }>(
      await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: `Bearer ${token.access_token}` },
      }),
      "Google profile",
    );
    const email = info.email && info.email_verified ? info.email.toLowerCase() : null;
    return { id: info.sub, email, name: info.name || email?.split("@")[0] || "Google user" };
  }

  const token = await getJson<{ access_token?: string; error_description?: string }>(
    await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        code,
        client_id: env.GITHUB_CLIENT_ID!,
        client_secret: env.GITHUB_CLIENT_SECRET!,
        redirect_uri: redirectUri,
      }),
    }),
    "GitHub sign-in",
  );
  if (!token.access_token) throw new HttpError(502, token.error_description || "GitHub didn't return an access token.", "oauth_failed");
  const headers = {
    Authorization: `Bearer ${token.access_token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "resonance-scouting-auth",
  };
  const user = await getJson<{ id: number; login: string; name: string | null }>(
    await fetch("https://api.github.com/user", { headers }),
    "GitHub profile",
  );
  let email: string | null = null;
  const emails = await fetch("https://api.github.com/user/emails", { headers });
  if (emails.ok) {
    const list = (await emails.json()) as { email: string; primary: boolean; verified: boolean }[];
    email = list.find((e) => e.primary && e.verified)?.email.toLowerCase() ?? null;
  }
  return { id: String(user.id), email, name: user.name || user.login };
}

// Signed, expiring OAuth state ------------------------------------------------

export interface State {
  /** provider */
  p: Provider;
  /** dashboard URL to come back to, or APP_RETURN for the Android app */
  r: string;
  /** PKCE challenge (base64url SHA-256 of the app's verifier); app sign-ins only */
  c?: string;
  /** nonce, also stored in a cookie on this domain */
  n: string;
  /** expiry, ms since epoch */
  e: number;
}

export async function signState(secret: Uint8Array, state: State): Promise<string> {
  const payload = b64url(JSON.stringify(state));
  return `${payload}.${await hmac(secret, `oauth-state.${payload}`)}`;
}

export async function verifyState(secret: Uint8Array, raw: string | null, now = Date.now()): Promise<State | null> {
  if (!raw) return null;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig || !(await hmacVerify(secret, `oauth-state.${payload}`, sig))) return null;
  try {
    const state = JSON.parse(new TextDecoder().decode(b64urlDecode(payload))) as State;
    return state.e >= now ? state : null;
  } catch {
    return null;
  }
}
