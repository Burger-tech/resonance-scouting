/**
 * Accounts on the public site. Sign-in, teams and membership are handled by
 * the auth service (auth/ in this repo, a Cloudflare Worker); everything it
 * stores lives in CouchDB.
 *
 *  - A refresh token (30 days) is kept in localStorage.
 *  - Short-lived access tokens (JWTs, 15 minutes) are kept in memory. CouchDB
 *    checks them itself, so the dashboard reads its team's database directly
 *    with `Authorization: Bearer <token>`.
 */

import type { GpuPrices, RunnerCommand } from "./types";

export type Provider = "google" | "github";
export type LoginKind = "email" | Provider;
export type Role = "admin" | "member";

export interface Me {
  user: { id: string; name: string; email: string | null; logins: LoginKind[] };
  team: { number: number; name: string; role: Role; db: string } | null;
  request: { team: number; name: string; at: string } | null;
}

export interface TokenResponse {
  accessToken: string;
  /** ms since epoch */
  expiresAt: number;
  me: Me;
}

export interface SessionResponse extends TokenResponse {
  refreshToken: string;
}

export interface Member {
  id: string;
  name: string;
  email: string | null;
  logins: LoginKind[];
  role: Role;
  joinedAt: string | null;
}

export interface JoinRequest {
  id: string;
  name: string;
  email: string | null;
  logins: LoginKind[];
  at: string | null;
}

export interface SyncLogin {
  url: string;
  db: string;
  username: string;
  exists?: boolean;
  /** Only returned right after (re)creating the login. */
  password?: string;
}

/** A Parallax agent key (the secret itself is shown once, at creation). */
/** Cloud GPUs on the hosted site: whether the shared runner is up, and what it rents. */
export interface CloudInfo {
  online: boolean;
  gpus: string[];
  /** Teams may also pick any RunPod card with this much memory (GB). */
  memory?: [number, number] | null;
  cloud?: string;
  maxPods: number;
  maxHours: number;
  /** The runner can also generate insights with a team's own Claude or OpenAI key. */
  apiInsights?: boolean;
}

export type AiProvider = "anthropic" | "openai";
/** The team's Claude or OpenAI key: never the key itself, only what was saved, and the models to pick from. */
export interface AiKey {
  models: Record<AiProvider, { id: string; name: string; price: [number, number] }[]>;
  saved: { provider: AiProvider; model: string; last4: string; updatedAt: number; updatedBy: string } | null;
}

export type GpuKeyName = "runpod" | "hf" | "tba" | "jev";
export type GpuKeyStatus = { set: false } | { set: true; last4: string; checkedAt: number; detail: string | null };

/** A team's keys for cloud GPUs: never the keys themselves, only whether they're saved. */
export interface GpuKeys {
  configured: boolean;
  /** RunPod, Hugging Face and The Blue Alliance are all saved. */
  ready: boolean;
  keys: Record<GpuKeyName, GpuKeyStatus>;
  updatedAt: number | null;
  updatedBy: string | null;
}

export interface AgentKeyInfo {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface RevokedKeyInfo extends AgentKeyInfo {
  revokedAt: string;
  revokedBy: string;
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly code = "",
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export const providerLabel: Record<LoginKind, string> = { google: "Google", github: "GitHub", email: "Email" };

/** An email invite waiting to be used (admins see these). */
export interface Invite {
  id: string;
  email: string;
  invitedBy: string;
  createdAt: number;
  expiresAt: number;
  lastSentAt: number | null;
  sends: number;
}

export interface InviteList {
  /** Whether this server sends invite emails (otherwise admins copy the link). */
  email: boolean;
  days: number;
  invites: Invite[];
}

/** A new or re-sent invite. `link` is the only copy of it; it isn't shown again. */
export interface InviteResult {
  invite: Invite;
  link: string;
  emailed: boolean;
  emailError: string | null;
}

/** What an invite link is for, shown before sign-in. */
export interface InvitePreview {
  team: number;
  teamName: string;
  invitedBy: string;
  email: string;
  expiresAt: number;
}

/** How long an auth request may take before it's treated as no connection. */
export const AUTH_TIMEOUT_MS = 15_000;

/** Thin client for the auth service's JSON API. */
export class AuthClient {
  readonly base: string;

  constructor(base: string) {
    this.base = base.trim().replace(/\/+$/, "");
  }

  async call<T>(method: string, path: string, opts: { body?: unknown; token?: string } = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        // A connection that never answers counts as offline, not as loading forever.
        signal: AbortSignal.timeout?.(AUTH_TIMEOUT_MS),
      });
    } catch {
      throw new AuthError("Can't reach the sign-in server. Check your connection and try again.", 0, "offline");
    }
    const data = (await res.json().catch(() => null)) as { message?: string; error?: string } | null;
    if (!res.ok) throw new AuthError(data?.message ?? `Request failed (${res.status}).`, res.status, data?.error ?? "");
    return data as T;
  }

  providers = () => this.call<{ providers: Provider[] }>("GET", "/config").then((r) => r.providers);
  cloud = () => this.call<{ cloud?: CloudInfo | null }>("GET", "/config").then((r) => r.cloud ?? null);
  signUp = (input: { name: string; email: string; password: string }) => this.call<SessionResponse>("POST", "/signup", { body: input });
  logIn = (email: string, password: string) => this.call<SessionResponse>("POST", "/login", { body: { email, password } });
  exchange = (code: string) => this.call<SessionResponse>("POST", "/oauth/exchange", { body: { code } });
  refresh = (refreshToken: string) => this.call<TokenResponse>("POST", "/token", { body: { refreshToken } });
  logOut = (refreshToken: string) => this.call<{ ok: true }>("POST", "/logout", { body: { refreshToken } });
  /** Emails a reset link if there's an email account at that address (the answer doesn't say). */
  forgotPassword = (email: string, returnTo: string) => this.call<{ ok: true }>("POST", "/password/forgot", { body: { email, returnTo } });
  /** Sets the new password from the emailed link and signs in (every other session ends). */
  resetPassword = (token: string, password: string) => this.call<SessionResponse>("POST", "/password/reset", { body: { token, password } });
  team = (n: number) => this.call<{ number: number; name: string }>("GET", `/teams/${n}`);
  invite = (token: string) => this.call<InvitePreview>("GET", `/invites/${encodeURIComponent(token)}`);

  /** Where the browser goes to start Google/GitHub sign-in; it comes back to `returnTo`. */
  oauthUrl(p: Provider, returnTo: string): string {
    return `${this.base}/oauth/${p}/start?${new URLSearchParams({ return: returnTo })}`;
  }
}

export interface SessionListener {
  onMe(me: Me): void;
  /** The refresh token stopped working (signed out elsewhere, or expired). */
  onExpired(): void;
}

/** One signed-in browser session: hands out fresh access tokens on demand. */
export class Session {
  private access: { token: string; expiresAt: number } | null = null;
  private pending: Promise<TokenResponse> | null = null;

  constructor(
    readonly client: AuthClient,
    readonly refreshToken: string,
    private readonly listener: SessionListener,
  ) {}

  /** Takes a token response (sign-in, team changes) and publishes the new profile. */
  accept(r: TokenResponse): Me {
    this.access = { token: r.accessToken, expiresAt: r.expiresAt };
    this.listener.onMe(r.me);
    return r.me;
  }

  /** Publishes a profile returned by an API call that doesn't change tokens. */
  update(me: Me): Me {
    this.listener.onMe(me);
    return me;
  }

  /** New access token + profile. Concurrent callers share one request. */
  refresh(): Promise<TokenResponse> {
    this.pending ??= this.client
      .refresh(this.refreshToken)
      .then(
        (r) => {
          this.accept(r);
          return r;
        },
        (err: unknown) => {
          if (err instanceof AuthError && err.status === 401) this.listener.onExpired();
          throw err;
        },
      )
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  /** A valid access token, refreshed when it has under a minute left (or when forced). */
  async token(force = false): Promise<string> {
    if (!force && this.access && this.access.expiresAt - Date.now() > 60_000) return this.access.token;
    return (await this.refresh()).accessToken;
  }

  /**
   * Calls the auth API as this user, retrying once with a new token when the
   * token was refused. Other 401s (a wrong current password) aren't retried:
   * that would count as a second wrong try.
   */
  async api<T>(method: string, path: string, body?: unknown): Promise<T> {
    try {
      return await this.client.call<T>(method, path, { body, token: await this.token() });
    } catch (err) {
      if (!(err instanceof AuthError) || err.status !== 401 || err.code !== "unauthorized") throw err;
      return this.client.call<T>(method, path, { body, token: await this.token(true) });
    }
  }
}

/** Typed calls for the signed-in user. */
export const api = {
  rename: (s: Session, name: string) => s.api<Me>("PATCH", "/me", { name }).then((me) => s.update(me)),
  /** Signs out every other device: the answer is a new session for this one (see useHostedAuth's signIn). */
  changePassword: (s: Session, current: string, password: string) => s.api<SessionResponse>("POST", "/me/password", { current, password }),
  alerts: (s: Session, n: number) => s.api<AlertSettings>("GET", `/teams/${n}/alerts`),
  /** Where each kind of alert goes (only the ones given change), and who gets alert emails. */
  setAlerts: (s: Session, n: number, patch: { routes?: Partial<Record<AlertKind, Partial<Record<AlertChannel, boolean>>>>; emailRecipients?: string[] }) =>
    s.api<AlertSettings>("PATCH", `/teams/${n}/alerts`, patch),
  testAlerts: (s: Session, n: number) =>
    s.api<AlertSettings & { sent: { discord?: string; slack?: string; email?: string } }>("POST", `/teams/${n}/alerts/test`),
  setSlack: (s: Session, n: number, webhookUrl: string) => s.api<AlertSettings>("PUT", `/teams/${n}/alerts/slack`, { webhookUrl }),
  removeSlack: (s: Session, n: number) => s.api<AlertSettings>("DELETE", `/teams/${n}/alerts/slack`),
  /** Discord's own page for adding the bot to a server; it comes back to `returnTo#/settings?discord=…`. */
  discordInstallUrl: (s: Session, n: number, returnTo: string) =>
    s.api<{ url: string }>("POST", `/teams/${n}/alerts/discord`, { returnTo }).then((r) => r.url),
  removeDiscord: (s: Session, n: number) => s.api<AlertSettings>("DELETE", `/teams/${n}/alerts/discord`),
  createTeam: (s: Session, number: number, name: string) =>
    s.api<TokenResponse>("POST", "/teams", { number, name }).then((r) => s.accept(r)),
  requestJoin: (s: Session, n: number) => s.api<Me>("POST", `/teams/${n}/requests`).then((me) => s.update(me)),
  cancelRequest: (s: Session) => s.api<Me>("DELETE", "/me/request").then((me) => s.update(me)),
  members: (s: Session, n: number) => s.api<{ members: Member[]; requests: JoinRequest[] }>("GET", `/teams/${n}/members`),
  approve: (s: Session, n: number, uid: string) => s.api<Member>("POST", `/teams/${n}/requests/${encodeURIComponent(uid)}/approve`),
  deny: (s: Session, n: number, uid: string) => s.api<{ ok: true }>("DELETE", `/teams/${n}/requests/${encodeURIComponent(uid)}`),
  setRole: (s: Session, n: number, uid: string, role: Role) =>
    s.api<Member>("PATCH", `/teams/${n}/members/${encodeURIComponent(uid)}`, { role }),
  remove: (s: Session, n: number, uid: string) => s.api<{ ok: true }>("DELETE", `/teams/${n}/members/${encodeURIComponent(uid)}`),
  leave: (s: Session, n: number, uid: string) =>
    s.api<TokenResponse>("DELETE", `/teams/${n}/members/${encodeURIComponent(uid)}`).then((r) => s.accept(r)),
  renameTeam: (s: Session, n: number, name: string) => s.api<{ number: number; name: string }>("PATCH", `/teams/${n}`, { name }),
  deleteTeam: (s: Session, n: number) => s.api<TokenResponse>("DELETE", `/teams/${n}`).then((r) => s.accept(r)),
  syncLogin: (s: Session, n: number) => s.api<SyncLogin>("GET", `/teams/${n}/sync`),
  agents: (s: Session, n: number) => s.api<{ agents: AgentKeyInfo[]; revoked?: RevokedKeyInfo[] }>("GET", `/teams/${n}/agents`),
  createAgent: (s: Session, n: number, name: string) => s.api<{ agent: AgentKeyInfo; key: string }>("POST", `/teams/${n}/agents`, { name }),
  deleteAgent: (s: Session, n: number, id: string) => s.api<{ ok: true }>("DELETE", `/teams/${n}/agents/${encodeURIComponent(id)}`),
  resetSyncLogin: (s: Session, n: number) => s.api<SyncLogin>("POST", `/teams/${n}/sync`),
  invites: (s: Session, n: number) => s.api<InviteList>("GET", `/teams/${n}/invites`),
  /** Invites an email address (or sends its waiting invite again). */
  invite: (s: Session, n: number, email: string) => s.api<InviteResult>("POST", `/teams/${n}/invites`, { email }),
  resendInvite: (s: Session, n: number, id: string) => s.api<InviteResult>("POST", `/teams/${n}/invites/${encodeURIComponent(id)}/resend`),
  revokeInvite: (s: Session, n: number, id: string) => s.api<{ ok: true }>("DELETE", `/teams/${n}/invites/${encodeURIComponent(id)}`),
  /** Joins the team an invite link is for. */
  acceptInvite: (s: Session, token: string) => s.api<TokenResponse>("POST", `/invites/${encodeURIComponent(token)}/accept`).then((r) => s.accept(r)),
  gpuKeys: (s: Session, n: number) => s.api<GpuKeys>("GET", `/teams/${n}/gpu-keys`),
  gpuOptions: (s: Session, n: number) => s.api<GpuPrices>("GET", `/teams/${n}/gpu-options`),
  /** A string saves a key (the server checks it first), null removes it, absent leaves it. */
  saveGpuKeys: (s: Session, n: number, patch: Partial<Record<GpuKeyName, string | null>>) => s.api<GpuKeys>("PATCH", `/teams/${n}/gpu-keys`, patch),
  aiKey: (s: Session, n: number) => s.api<AiKey>("GET", `/teams/${n}/ai-key`),
  /** Without a key, changes the model and keeps the saved one. */
  saveAiKey: (s: Session, n: number, k: { provider: AiProvider; model: string; key?: string }) => s.api<AiKey>("PUT", `/teams/${n}/ai-key`, k),
  deleteAiKey: (s: Session, n: number) => s.api<AiKey>("DELETE", `/teams/${n}/ai-key`),
  /** Start or Stop for a Parallax runner (admins). */
  runnerCommand: (s: Session, n: number, runner: string, command: RunnerCommand) =>
    s.api<{ ok: true; command: { id: string } }>("POST", `/teams/${n}/runners/${encodeURIComponent(runner)}/command`, command),
};

// Storage ----------------------------------------------------------------------

const KEY = "resonance.auth";
const LEGACY_KEY = "resonance.session";

export function loadRefreshToken(): string | null {
  try {
    localStorage.removeItem(LEGACY_KEY);
    sessionStorage.removeItem(LEGACY_KEY);
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as { refreshToken?: unknown }) : null;
    return typeof parsed?.refreshToken === "string" ? parsed.refreshToken : null;
  } catch {
    return null;
  }
}

export function saveRefreshToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(KEY, JSON.stringify({ refreshToken: token }));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: the session lasts until reload */
  }
}

const ME_KEY = "resonance.me";

/**
 * The signed-in profile, kept so the dashboard can open offline (it knows the
 * team's database without the auth service). Cleared on sign-out.
 */
export function loadSavedMe(): Me | null {
  try {
    const raw = localStorage.getItem(ME_KEY);
    const me = raw ? (JSON.parse(raw) as Me) : null;
    return me && typeof me.user?.id === "string" ? me : null;
  } catch {
    return null;
  }
}

export function saveMe(me: Me | null): void {
  try {
    if (me) localStorage.setItem(ME_KEY, JSON.stringify(me));
    else localStorage.removeItem(ME_KEY);
  } catch {
    /* storage blocked: no offline start */
  }
}

const INVITE_KEY = "resonance.invite";

/** An invite link someone opened before signing in, so it survives the trip through sign-in (and Google/GitHub). */
export function pendingInvite(): string | null {
  try {
    return localStorage.getItem(INVITE_KEY);
  } catch {
    return null;
  }
}

export function setPendingInvite(token: string | null): void {
  try {
    if (token) localStorage.setItem(INVITE_KEY, token);
    else localStorage.removeItem(INVITE_KEY);
  } catch {
    /* storage blocked: they open the link again after signing in */
  }
}

/** The dashboard URL OAuth providers should send people back to. */
/** Where a team's alerts go (auth/src/alerts.ts publicAlerts). */
export interface AlertSettings {
  discord: {
    available: boolean;
    linked: { guildName: string; channelId: string; linkedBy: string; linkedAt: number; broken: boolean } | null;
  };
  slack: { available: boolean; linked: { last4: string; linkedBy: string; linkedAt: number; broken: boolean } | null };
  /** Alert emails: who gets them (user ids) and today's count against the daily limit. */
  email: { available: boolean; recipients: string[]; sentToday: number; perDay: number };
  /** For each kind of alert, which places it goes. */
  routes: Record<AlertKind, Record<AlertChannel, boolean>>;
}

export type AlertKind = "joins" | "gpu" | "usage" | "picks" | "underrated";
export type AlertChannel = "discord" | "slack" | "email";

export const returnAddress = () => `${window.location.origin}${window.location.pathname}`;

export const isValidTeamNumber = (t: string) => /^\d{1,5}$/.test(t.trim()) && Number(t) > 0;
