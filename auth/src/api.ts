import { forgetAlerts, notify } from "./alerts";
import { emailConfigured, fromAddress, resetEmail, sendEmail } from "./email";
import { origins, type Env } from "./env";
import { body, HttpError, json, str } from "./http";
import { secretBytes, signJwt, verifyJwt } from "./jwt";
import { authorizeUrl, fetchProfile, provider, signState, verifyState } from "./oauth";
import { normalizeEmail, Store, teamCouchRole, teamDb, type AgentKey, type Role, type User } from "./store";
import { randomToken } from "./jwt";

export const ACCESS_TTL_S = 15 * 60;
const OAUTH_COOKIE = "resonance_oauth";
/**
 * Where Google/GitHub sign-ins started by the Android app return to: the app's
 * own URL scheme. Anyone could register that scheme, so app sign-ins also
 * need PKCE: the one-time code is useless without the verifier the app kept.
 */
export const APP_RETURN = "org.chatfieldrobotics.scouting://auth";

export interface Ctx {
  req: Request;
  env: Env;
  url: URL;
  params: Record<string, string>;
  store: Store;
  secret: Uint8Array;
}

export type Handler = (ctx: Ctx) => Promise<Response>;

export function context(req: Request, env: Env, params: Record<string, string>): Ctx {
  if (!env.JWT_SECRET) throw new HttpError(500, "JWT_SECRET is not configured.", "misconfigured");
  return { req, env, url: new URL(req.url), params, store: new Store(env), secret: secretBytes(env.JWT_SECRET) };
}

// Helpers -------------------------------------------------------------------

export function parseTeam(raw: unknown): number {
  const s = String(raw ?? "").trim();
  if (!/^\d{1,5}$/.test(s) || Number(s) < 1) throw new HttpError(400, "Team numbers are 1–99999.", "bad_team");
  return Number(s);
}

const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

function checkPassword(p: unknown): string {
  if (typeof p !== "string" || p.length < 8) throw new HttpError(400, "Use a password of at least 8 characters.", "weak_password");
  if (p.length > 200) throw new HttpError(400, "That password is too long.", "bad_request");
  return p;
}

/** A password as typed: unlike other fields it isn't trimmed, so what's saved is what signs in. */
function passwordInput(v: unknown, field: string): string {
  if (typeof v !== "string" || !v) throw new HttpError(400, `Missing ${field}.`, "bad_request");
  if (v.length > 200) throw new HttpError(400, `${field} is too long.`, "bad_request");
  return v;
}

/** The account's session generation (see Store.endSessions). */
const generation = (u: Pick<User, "sessionEpoch">) => u.sessionEpoch ?? 0;

export async function requireUser(ctx: Ctx): Promise<User> {
  const header = ctx.req.headers.get("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const claims = token ? await verifyJwt(ctx.secret, token) : null;
  if (!claims || typeof claims.sub !== "string") throw new HttpError(401, "Sign in again.", "unauthorized");
  const user = await ctx.store.getUser(claims.sub);
  if (!user) throw new HttpError(401, "This account no longer exists.", "unauthorized");
  // Tokens from before a password change or reset don't get new ones from here (tokens from before generations count as 0).
  if ((typeof claims.gen === "number" ? claims.gen : 0) !== generation(user)) throw new HttpError(401, "Sign in again.", "unauthorized");
  return user;
}

export function requireMember(user: User, n: number): void {
  if (user.team !== n) throw new HttpError(403, `You're not on team ${n}.`, "forbidden");
}

export function requireAdmin(user: User, n: number): void {
  requireMember(user, n);
  if (user.teamRole !== "admin") throw new HttpError(403, "Only team admins can do that.", "forbidden");
}

async function accessToken(ctx: Ctx, user: User): Promise<{ accessToken: string; expiresAt: number }> {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + ACCESS_TTL_S;
  const accessToken = await signJwt(ctx.secret, {
    sub: user.uid,
    // CouchDB's jwt_authentication_handler reads roles from this claim.
    "_couchdb.roles": user.team ? [teamCouchRole(user.team)] : [],
    team: user.team,
    gen: generation(user),
    iat: now,
    exp,
  });
  return { accessToken, expiresAt: exp * 1000 };
}

async function me(ctx: Ctx, user: User) {
  const team = user.team ? await ctx.store.getTeam(user.team) : null;
  return {
    user: { id: user.uid, name: user.name, email: user.email, logins: user.logins },
    team:
      user.team && user.teamRole
        ? { number: user.team, name: team?.name ?? `Team ${user.team}`, role: user.teamRole, db: teamDb(user.team) }
        : null,
    request: user.request,
  };
}

export async function tokenResponse(ctx: Ctx, user: User) {
  return { ...(await accessToken(ctx, user)), me: await me(ctx, user) };
}

async function sessionResponse(ctx: Ctx, user: User) {
  return json({ refreshToken: await ctx.store.createSession(user), ...(await tokenResponse(ctx, user)) });
}

async function loadMember(ctx: Ctx, n: number, uid: string): Promise<User> {
  const target = await ctx.store.getUser(uid);
  if (!target || target.team !== n) throw new HttpError(404, "That person isn't on this team.", "not_found");
  return target;
}

async function adminCount(ctx: Ctx, n: number): Promise<number> {
  return (await ctx.store.members(n)).filter((m) => m.teamRole === "admin").length;
}

const publicMember = (u: User) => ({
  id: u.uid,
  name: u.name,
  email: u.email,
  logins: u.logins,
  role: u.teamRole,
  joinedAt: u.joinedAt,
});

const nowIso = () => new Date().toISOString();

// Accounts --------------------------------------------------------------------

export const signup: Handler = async (ctx) => {
  const b = await body<{ email?: unknown; password?: unknown; name?: unknown }>(ctx.req);
  const email = normalizeEmail(str(b.email, "email", 200));
  if (!isEmail(email)) throw new HttpError(400, "That doesn't look like an email address.", "bad_email");
  const password = checkPassword(b.password);
  const name = str(b.name, "name", 80);
  const user = await ctx.store.createAccount({ name, email, login: { kind: "email", key: email }, password });
  if (!user) throw new HttpError(409, "There's already an account with that email. Sign in instead.", "email_taken");
  return sessionResponse(ctx, user);
};

/** The caller's address (Cloudflare sets it); attempts are counted per address. */
const clientIp = (ctx: Ctx) => ctx.req.headers.get("CF-Connecting-IP") ?? "unknown";

/**
 * Wrong passwords are counted per address and account, and per address. Both
 * limits trip before CouchDB's own lockout (setup-couchdb.mjs sets it high),
 * which counts per account only: from behind the Worker every sign-in looks
 * like it comes from the same few addresses, so someone guessing would lock
 * the owner out too.
 */
const PASSWORD_TRIES = 5;
const PASSWORD_TRIES_PER_IP = 30;
const PASSWORD_WINDOW_MS = 15 * 60 * 1000;
const tooMany = () => new HttpError(429, "Too many attempts. Wait a few minutes and try again.", "locked");

/**
 * Checks a password with the limits above. `uid` null (no such account) is
 * counted exactly like a wrong password, so the limits don't tell anyone
 * which addresses have accounts.
 */
async function checkPasswordThrottled(ctx: Ctx, uid: string | null, account: string, password: string): Promise<boolean> {
  const ip = clientIp(ctx);
  const keys = { account: `pw|${ip}|${account}`, ip: `pw-ip|${ip}` };
  const [mine, all] = await Promise.all([ctx.store.throttleCount(keys.account), ctx.store.throttleCount(keys.ip)]);
  if (mine >= PASSWORD_TRIES || all >= PASSWORD_TRIES_PER_IP) throw tooMany();
  const result = uid ? await ctx.store.checkPassword(uid, password) : "bad";
  if (result === "locked") throw tooMany();
  if (result === "ok") {
    if (mine) await ctx.store.throttleClear(keys.account);
    return true;
  }
  await Promise.all([ctx.store.throttleBump(keys.account, PASSWORD_WINDOW_MS), ctx.store.throttleBump(keys.ip, PASSWORD_WINDOW_MS)]);
  return false;
}

export const login: Handler = async (ctx) => {
  const b = await body<{ email?: unknown; password?: unknown }>(ctx.req);
  const email = normalizeEmail(str(b.email, "email", 200));
  const password = passwordInput(b.password, "password");
  const bad = new HttpError(401, "Wrong email or password.", "bad_credentials");
  const uid = await ctx.store.findLogin("email", email);
  // Read before the check: if a reset lands in between, this session is from the old generation and won't refresh.
  const user = uid ? await ctx.store.getUser(uid) : null;
  if (!(await checkPasswordThrottled(ctx, user ? uid : null, email, password)) || !user) throw bad;
  return sessionResponse(ctx, user);
};

export const token: Handler = async (ctx) => {
  const b = await body<{ refreshToken?: unknown }>(ctx.req);
  const session = typeof b.refreshToken === "string" ? await ctx.store.session(b.refreshToken) : null;
  const user = session ? await ctx.store.getUser(session.uid) : null;
  // A password change or reset ends the sessions started before it.
  if (!user || session!.epoch !== (user.sessionEpoch ?? 0)) {
    throw new HttpError(401, "Your session ended. Sign in again.", "session_expired");
  }
  await ctx.store.renewSession(b.refreshToken as string, session!.expiresAt);
  return json(await tokenResponse(ctx, user));
};

export const logout: Handler = async (ctx) => {
  const b = await body<{ refreshToken?: unknown }>(ctx.req);
  if (typeof b.refreshToken === "string") await ctx.store.deleteSession(b.refreshToken);
  return json({ ok: true });
};

export const getMe: Handler = async (ctx) => json(await me(ctx, await requireUser(ctx)));

export const patchMe: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const b = await body<{ name?: unknown }>(ctx.req);
  const name = str(b.name, "name", 80);
  const next = await ctx.store.updateUser(user.uid, (u) => ({ ...u, name }));
  return json(await me(ctx, next ?? user));
};

export const changePassword: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  if (!user.logins.includes("email")) throw new HttpError(400, "This account signs in with Google or GitHub, so it has no password.", "no_password");
  const b = await body<{ current?: unknown; password?: unknown }>(ctx.req);
  const current = passwordInput(b.current, "current password");
  const password = checkPassword(b.password);
  if (!(await checkPasswordThrottled(ctx, user.uid, user.uid, current))) {
    throw new HttpError(401, "Your current password is wrong.", "bad_credentials");
  }
  // Sessions end first: if saving the password then fails, the worst case is signing in again with the old one.
  const next = await ctx.store.endSessions(user.uid, generation(user));
  if (!next) throw new HttpError(409, "Your password changed somewhere else just now. Sign in again.", "conflict");
  await ctx.store.setPassword(user.uid, password);
  // This device gets a fresh session in the new generation.
  return json({ ok: true, refreshToken: await ctx.store.createSession(next), ...(await tokenResponse(ctx, next)) });
};

// Password resets --------------------------------------------------------------

const RESET_EMAILS_PER_HOUR = 3;
const RESET_REQUESTS_PER_IP = 10;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Emails a one-time reset link to an email account. The answer is the same
 * whether or not the account exists, so it can't be used to find accounts.
 */
export const forgotPassword: Handler = async (ctx) => {
  const b = await body<{ email?: unknown; returnTo?: unknown }>(ctx.req);
  const email = normalizeEmail(str(b.email, "email", 200));
  if (!isEmail(email)) throw new HttpError(400, "That doesn't look like an email address.", "bad_email");
  const back = returnUrl(typeof b.returnTo === "string" ? b.returnTo : null, ctx.env);
  if (!emailConfigured(ctx.env)) {
    throw new HttpError(503, "This site can't send email, so passwords can't be reset here. Ask whoever runs it.", "email_off");
  }
  const ipKey = `reset-ip|${clientIp(ctx)}`;
  const emailKey = `reset|${email}`;
  if ((await ctx.store.throttleCount(ipKey)) >= RESET_REQUESTS_PER_IP) throw tooMany();
  await ctx.store.throttleBump(ipKey, HOUR_MS);
  const uid = await ctx.store.findLogin("email", email);
  const user = uid ? await ctx.store.getUser(uid) : null;
  // A few emails an hour per address, so nobody can flood someone's inbox.
  if (user && (await ctx.store.throttleCount(emailKey)) < RESET_EMAILS_PER_HOUR) {
    await ctx.store.throttleBump(emailKey, HOUR_MS);
    const token = await ctx.store.createReset(user);
    const link = `${back.origin}${back.pathname}#/reset/${token}`;
    const mail = resetEmail({ name: user.name, link, minutes: 60 });
    const sent = await sendEmail(ctx.env, {
      from: fromAddress(ctx.env, "Resonance Scouting"),
      to: email,
      ...mail,
      tags: [{ name: "kind", value: "password_reset" }],
    });
    if (!sent.ok) console.error(`reset email to ${user.uid} failed: ${sent.reason} ${sent.message}`);
  }
  return json({ ok: true });
};

/** Sets a new password from a reset link, ends every old session, and signs this device in. */
export const resetPassword: Handler = async (ctx) => {
  const b = await body<{ token?: unknown; password?: unknown }>(ctx.req);
  const token = str(b.token, "reset link", 200);
  const password = checkPassword(b.password);
  const expired = new HttpError(400, "That reset link has expired or was already used. Ask for a new one.", "bad_reset");
  const reset = await ctx.store.redeemReset(token);
  const user = reset ? await ctx.store.getUser(reset.uid) : null;
  if (!reset || !user || !user.logins.includes("email")) throw expired;
  // Moving to the next generation only works from the one the link was made in: a password change or
  // another link used since makes this one stale, and of two links used at once only one gets through.
  const next = await ctx.store.endSessions(user.uid, reset.epoch);
  if (!next) throw expired;
  await ctx.store.setPassword(user.uid, password);
  if (next.email) await ctx.store.throttleClear(`reset|${next.email}`);
  return sessionResponse(ctx, next);
};

// OAuth ---------------------------------------------------------------------

function returnUrl(raw: string | null, env: Env): URL {
  let url: URL;
  try {
    url = new URL(raw ?? "");
  } catch {
    throw new HttpError(400, "Missing return address.", "bad_request");
  }
  if (!origins(env).includes(url.origin)) throw new HttpError(400, "That return address isn't allowed.", "bad_request");
  url.hash = "";
  url.search = "";
  return url;
}

export const oauthStart: Handler = async (ctx) => {
  const p = provider(ctx.params.provider, ctx.env);
  const raw = ctx.url.searchParams.get("return");
  let back: string;
  let challenge: string | undefined;
  if (raw === APP_RETURN) {
    challenge = ctx.url.searchParams.get("challenge") ?? "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw new HttpError(400, "App sign-in needs a PKCE challenge.", "bad_request");
    back = APP_RETURN;
  } else {
    back = returnUrl(raw, ctx.env).toString();
  }
  const nonce = randomToken(16);
  const state = await signState(ctx.secret, { p, r: back, n: nonce, e: Date.now() + 10 * 60_000, ...(challenge ? { c: challenge } : {}) });
  const redirectUri = `${ctx.url.origin}/oauth/${p}/callback`;
  return new Response(null, {
    status: 302,
    headers: {
      Location: authorizeUrl(p, ctx.env, redirectUri, state),
      "Set-Cookie": `${OAUTH_COOKIE}=${nonce}; Path=/oauth; Max-Age=600; HttpOnly; Secure; SameSite=Lax`,
      "Cache-Control": "no-store",
    },
  });
};

/**
 * Hands the result back to the app. A page rather than a bare redirect: Chrome
 * may refuse to open an app from a redirect nobody tapped (GitHub skips its
 * consent screen for returning users), so there's a button as a fallback.
 */
function appReturnPage(target: string, setCookie: string, error?: string): Response {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const attr = esc(target);
  const lead = error ? `Sign-in didn't work: ${esc(error)}` : "Signed in. Returning to the Resonance Scouting app…";
  const hint = error
    ? "Go back to the app and try again."
    : "If the app doesn't open, close this page or switch back to the app yourself. It finishes signing in there.";
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Back to Resonance Scouting</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0e10;color:#f3f4f5;font:16px/1.5 system-ui,sans-serif;text-align:center}
main{padding:24px}a{display:inline-block;margin-top:16px;padding:14px 22px;border-radius:8px;background:#b5121b;color:#fff;font-weight:600;text-decoration:none}</style>
</head><body><main><p>${lead}</p><a href="${attr}">Open the app</a>
<p style="color:#9aa0a6;font-size:14px;margin-top:20px">${hint}</p></main>
<script>location.replace(${JSON.stringify(target).replace(/</g, "\\u003c")});</script></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Set-Cookie": setCookie,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

function cookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

export const oauthCallback: Handler = async (ctx) => {
  const state = await verifyState(ctx.secret, ctx.url.searchParams.get("state"));
  if (!state || state.p !== ctx.params.provider) {
    return new Response("This sign-in link has expired. Go back to where you started signing in and try again.", {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const clearCookie = `${OAUTH_COOKIE}=; Path=/oauth; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
  // The Android app, with its PKCE challenge: only the app holding the verifier can use the result.
  const app = state.r === APP_RETURN && !!state.c;
  const back = (params: Record<string, string>) =>
    state.r === APP_RETURN
      ? appReturnPage(`${APP_RETURN}?${new URLSearchParams(params)}`, clearCookie, params.error)
      : new Response(null, {
          status: 302,
          headers: {
            Location: `${state.r}#/auth/callback?${new URLSearchParams(params)}`,
            "Set-Cookie": clearCookie,
            "Cache-Control": "no-store",
          },
        });

  // The app may never get the link back from the browser, so its claim carries the error too.
  const fail = async (error: string) => {
    if (app) await ctx.store.failClaim(state.c!, error).catch((e) => console.error("oauth failClaim", e));
    return back({ error });
  };

  if (ctx.url.searchParams.get("error")) return fail("Sign-in was cancelled.");
  // The cookie ties a dashboard sign-in to the browser that started it. The app's PKCE verifier does
  // that job for the app, and the browser an app opens doesn't always keep the cookie.
  if (!app && cookie(ctx.req, OAUTH_COOKIE) !== state.n) {
    return back({ error: "Sign-in started in a different browser or took too long. Try again." });
  }
  const code = ctx.url.searchParams.get("code");
  if (!code) return fail("The sign-in provider didn't send a code.");

  try {
    const p = provider(state.p, ctx.env);
    const profile = await fetchProfile(p, ctx.env, code, `${ctx.url.origin}/oauth/${p}/callback`);
    let uid = await ctx.store.findLogin(p, profile.id);
    if (uid && !(await ctx.store.getUser(uid))) {
      // The login outlived its account: let it start a fresh one.
      await ctx.store.forgetLogin(p, profile.id);
      uid = null;
    }
    if (!uid) {
      // The same 80-character cap as names typed in (GitHub allows 255).
      const name = profile.name.trim().slice(0, 80) || `${p === "google" ? "Google" : "GitHub"} user`;
      const user = await ctx.store.createAccount({ name, email: profile.email, login: { kind: p, key: profile.id } });
      uid = user?.uid ?? (await ctx.store.findLogin(p, profile.id));
    }
    if (!uid) return fail("Couldn't create your account. Try again.");
    return back({ code: await ctx.store.createCode(uid, state.c) });
  } catch (e) {
    console.error("oauth callback", e);
    return fail(e instanceof HttpError ? e.message : "Sign-in failed. Try again.");
  }
};

export const oauthExchange: Handler = async (ctx) => {
  const b = await body<{ code?: unknown; verifier?: unknown }>(ctx.req);
  const verifier = typeof b.verifier === "string" ? b.verifier : undefined;
  const uid = typeof b.code === "string" ? await ctx.store.redeemCode(b.code, verifier) : null;
  const user = uid ? await ctx.store.getUser(uid) : null;
  if (!user) throw new HttpError(401, "That sign-in link was already used or expired. Try again.", "bad_code");
  return sessionResponse(ctx, user);
};

/**
 * The app collects a finished browser sign-in with its PKCE verifier. For when
 * the browser didn't open the app (or the app restarted meanwhile): the app
 * calls this when the person switches back to it.
 */
export const oauthClaim: Handler = async (ctx) => {
  const b = await body<{ verifier?: unknown }>(ctx.req);
  if (typeof b.verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(b.verifier)) {
    throw new HttpError(400, "That isn't a sign-in verifier.", "bad_request");
  }
  const claim = await ctx.store.claimCode(b.verifier);
  if (claim && "error" in claim) throw new HttpError(400, claim.error, "sign_in_failed");
  if (!claim) throw new HttpError(404, "Sign-in hasn't finished in the browser yet.", "pending");
  const user = await ctx.store.getUser(claim.uid);
  if (!user) throw new HttpError(400, "That account no longer exists. Try signing in again.", "sign_in_failed");
  return sessionResponse(ctx, user);
};

// Teams ---------------------------------------------------------------------

export const teamInfo: Handler = async (ctx) => {
  const n = parseTeam(ctx.params.team);
  const team = await ctx.store.getTeam(n);
  if (!team) throw new HttpError(404, `Team ${n} isn't on Resonance yet.`, "no_team");
  return json({ number: team.number, name: team.name });
};

export const createTeam: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  if (user.team) throw new HttpError(409, `You're already on team ${user.team}.`, "already_on_team");
  const b = await body<{ number?: unknown; name?: unknown }>(ctx.req);
  const n = parseTeam(b.number);
  const name = str(b.name, "team name", 80);

  if (!(await ctx.store.createTeam(n, name, user.uid))) {
    // Only the person who registered it may finish a half-finished setup.
    const existing = await ctx.store.getTeam(n);
    const resumable = existing?.createdBy === user.uid && (await ctx.store.members(n)).length === 0;
    if (!resumable) throw new HttpError(409, `Team ${n} is already on Resonance. Ask to join it instead.`, "team_exists");
  }
  await ctx.store.provisionTeamDb(n);
  // Even older agents treated an absent switch as enabled. Skipping setup must be safe.
  await ctx.store.couch.create(teamDb(n), { _id: "team-settings", aiInsights: false });
  // AI results and GPU status come only from agents, from the start. A database that can't run
  // the guard still works; keys just can't be made until it can (see ensureAgentGuard).
  await ensureAgentGuard(ctx, n).catch((e) => console.error(`agent guard for team ${n}`, e));
  const next = await ctx.store.updateUser(user.uid, (u) =>
    u.team ? null : { ...u, team: n, teamRole: "admin", joinedAt: nowIso(), request: null },
  );
  if (!next) throw new HttpError(409, "Your account changed while setting up the team. Reload and try again.", "conflict");
  return json(await tokenResponse(ctx, next), 201);
};

export const renameTeam: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const b = await body<{ name?: unknown }>(ctx.req);
  const name = str(b.name, "team name", 80);
  await ctx.store.renameTeam(n, name);
  return json({ number: n, name });
};

export const deleteTeam: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const members = await ctx.store.members(n);
  if (members.some((m) => m.uid !== user.uid)) {
    throw new HttpError(409, "Remove the other members before deleting the team.", "team_not_empty");
  }
  if (await ctx.store.cloudRunActive(n)) {
    throw new HttpError(409, "Stop the team's cloud GPUs on the AI page before deleting the team.", "busy");
  }
  await forgetAlerts(ctx.env, ctx.store, n);
  await ctx.store.deleteTeam(n);
  const next = await ctx.store.updateUser(user.uid, (u) => ({ ...u, team: null, teamRole: null, joinedAt: null }));
  return json(await tokenResponse(ctx, next ?? user));
};

export const requestJoin: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  if (user.team) throw new HttpError(409, `You're already on team ${user.team}.`, "already_on_team");
  const team = await ctx.store.getTeam(n);
  if (!team) throw new HttpError(404, `Team ${n} isn't on Resonance yet. You can set it up instead.`, "no_team");
  const next = await ctx.store.updateUser(user.uid, (u) => ({ ...u, request: { team: n, name: team.name, at: nowIso() } }));
  // Only the first ask; asking again doesn't ping the team again.
  if (user.request?.team !== n) {
    await notify(ctx.env, ctx.store, n, {
      kind: "joins",
      title: `${user.name} asked to join FRC ${n}`,
      body: "An admin can approve or deny it in Settings → Members.",
      path: "#/settings",
    });
  }
  return json(await me(ctx, next ?? user), 201);
};

export const cancelRequest: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const next = await ctx.store.updateUser(user.uid, (u) => ({ ...u, request: null }));
  return json(await me(ctx, next ?? user));
};

export const members: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireMember(user, n);
  const order = (u: User) => (u.teamRole === "admin" ? 0 : 1);
  const list = (await ctx.store.members(n)).sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  const requests =
    user.teamRole === "admin"
      ? (await ctx.store.requests(n))
          .filter((u) => !u.team)
          .sort((a, b) => (a.request?.at ?? "").localeCompare(b.request?.at ?? ""))
          .map((u) => ({ id: u.uid, name: u.name, email: u.email, logins: u.logins, at: u.request?.at ?? null }))
      : [];
  return json({ members: list.map(publicMember), requests });
};

export const approve: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const next = await ctx.store.updateUser(ctx.params.uid ?? "", (u) =>
    u.request?.team === n && !u.team ? { ...u, team: n, teamRole: "member", joinedAt: nowIso(), request: null } : null,
  );
  if (!next) throw new HttpError(404, "That request is gone. They may have cancelled it.", "not_found");
  return json(publicMember(next));
};

export const deny: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  await ctx.store.updateUser(ctx.params.uid ?? "", (u) => (u.request?.team === n ? { ...u, request: null } : null));
  return json({ ok: true });
};

export const setRole: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const b = await body<{ role?: unknown }>(ctx.req);
  if (b.role !== "admin" && b.role !== "member") throw new HttpError(400, "Role must be admin or member.", "bad_request");
  const role: Role = b.role;
  const target = await loadMember(ctx, n, ctx.params.uid ?? "");
  if (target.teamRole === "admin" && role === "member" && (await adminCount(ctx, n)) <= 1) {
    throw new HttpError(409, "A team needs at least one admin. Make someone else an admin first.", "last_admin");
  }
  const next = await ctx.store.updateUser(target.uid, (u) => (u.team === n ? { ...u, teamRole: role } : null));
  if (!next) throw new HttpError(404, "That person isn't on this team.", "not_found");
  return json(publicMember(next));
};

export const removeMember: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  const self = ctx.params.uid === user.uid;
  if (self) requireMember(user, n);
  else requireAdmin(user, n);
  const target = await loadMember(ctx, n, ctx.params.uid ?? "");
  if (target.teamRole === "admin" && (await adminCount(ctx, n)) <= 1) {
    const alone = (await ctx.store.members(n)).length <= 1;
    throw new HttpError(
      409,
      alone
        ? "You're the only member. Delete the team instead if you want to leave."
        : "A team needs at least one admin. Make someone else an admin first.",
      "last_admin",
    );
  }
  const next = await ctx.store.updateUser(target.uid, (u) =>
    u.team === n ? { ...u, team: null, teamRole: null, joinedAt: null } : null,
  );
  if (self && next) return json(await tokenResponse(ctx, next));
  return json({ ok: true });
};

// Parallax agent keys --------------------------------------------------------

/** CouchDB role on agent tokens; the guard below limits what it can write. */
export const AGENT_ROLE = "resonance-agent";
const MAX_AGENT_KEYS = 10;
const AGENT_GUARD_ID = "_design/agent-guard";
const AGENT_GUARD_VERSION = 8;
/**
 * validate_doc_update for team databases: agent tokens (GPU machines, often
 * rented from strangers) may only write AI results and GPU status, never
 * people's reports. Only agents write those (v3), so a member can't post
 * made-up AI numbers or a fake GPU, and the document's type must match its
 * id (v4), since the dashboard sorts documents by type.
 * v5 adds `ai-insights` for event rankings and pick lists.
 * v6 reserves insights enrollment and GPU source changes for this API.
 * v7 adds `ai-camera`, the picture an admin checks before frc-vision-scout is used.
 * v8 adds `ai-recheck`, how the matches someone asked to have checked again went.
 * A runner's Start/Stop
 * document (`runner-*`) rents GPUs with the team's money, so only this
 * service writes it, after checking the person is a team admin.
 */
export const AGENT_GUARD = `function (newDoc, oldDoc, userCtx) {
  if (userCtx.roles.indexOf("_admin") !== -1) return;
  var id = newDoc._id || "";
  if (id.indexOf("runner-") === 0) {
    throw({ forbidden: "Only team admins can start or stop a Parallax runner, from the GPU page." });
  }
  if (id === "team-settings") {
    var old = oldDoc || {};
    if (newDoc.aiInsights !== old.aiInsights || newDoc.aiInsightsSetup !== old.aiInsightsSetup || newDoc.gpuSource !== old.gpuSource) {
      throw({ forbidden: "Only a team admin can configure AI insights and GPUs through Settings." });
    }
  }
  var MACHINE_TYPES = ["ai", "ai-match", "ai-insights", "ai-camera", "ai-recheck", "gpu"];
  var isMachineType = function (doc) { return !!doc && MACHINE_TYPES.indexOf(doc.type) !== -1; };
  var agent = userCtx.roles.indexOf("${AGENT_ROLE}") !== -1;
  var machineId = id.indexOf("ai-") === 0 || id.indexOf("gpu-") === 0;
  if (agent) {
    if (!machineId) throw({ forbidden: "Agent keys can only write AI results and GPU status." });
    if (!newDoc._deleted && !isMachineType(newDoc)) throw({ forbidden: "Agent keys can only write AI results and GPU status." });
    return;
  }
  if (machineId || isMachineType(newDoc) || isMachineType(oldDoc)) {
    throw({ forbidden: "Only Parallax's agent writes AI results and GPU status." });
  }
}`;

const publicAgent = (a: AgentKey) => ({ id: a.id, name: a.name, createdAt: a.createdAt, lastUsedAt: a.lastUsedAt });
const KEY_HELP = "Make a new one in Settings → AI insights → Our own computer.";

/**
 * Installs the agent guard in a team database. A validate function that can't
 * run would block every write, tablets included, so a member token test-writes
 * afterwards; if that fails (or can't be tried), the previous guard goes back
 * (or none, if there wasn't one) and keys aren't issued.
 */
export async function ensureAgentGuard(ctx: Pick<Ctx, "store" | "secret">, n: number): Promise<void> {
  const couch = ctx.store.couch;
  const db = teamDb(n);
  const current = await couch.get<{ version?: number } & Record<string, unknown>>(db, AGENT_GUARD_ID);
  if (current?.version === AGENT_GUARD_VERSION) return;
  const { rev } = await couch.put(db, {
    _id: AGENT_GUARD_ID,
    ...(current ? { _rev: current._rev } : {}),
    version: AGENT_GUARD_VERSION,
    language: "javascript",
    validate_doc_update: AGENT_GUARD,
  });
  const now = Math.floor(Date.now() / 1000);
  const member = await signJwt(ctx.secret, { sub: "guard-check", "_couchdb.roles": [teamCouchRole(n)], iat: now, exp: now + 60 });
  const probe = `guard-check-${randomToken(6)}`;
  let status = 0;
  try {
    const res = await couch.request("PUT", `/${encodeURIComponent(db)}/${probe}`, { type: "guard-check" }, false, member);
    if (res.ok) {
      await couch.remove(db, probe).catch(() => {});
      return;
    }
    status = res.status;
  } catch {
    // Couldn't test it: don't leave an untested guard in place.
  }
  console.error(`agent guard v${AGENT_GUARD_VERSION} failed its test write to ${db} (HTTP ${status || "unreachable"}); putting back the previous one`);
  if (current) {
    const { _rev: _old, ...previous } = current;
    await couch.put(db, { ...previous, _id: AGENT_GUARD_ID, _rev: rev });
  } else {
    await couch.remove(db, AGENT_GUARD_ID);
  }
  throw new HttpError(502, "The database can't limit what agent keys write, so no key was made. Check that CouchDB's JavaScript engine is on.", "guard_failed");
}

export const listAgents: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const agents = (await ctx.store.agents(n)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return json({
    agents: agents.filter((a) => !a.revokedAt).map(publicAgent),
    revoked: agents
      .filter((a) => a.revokedAt)
      .sort((a, b) => b.revokedAt!.localeCompare(a.revokedAt!))
      .map((a) => ({ ...publicAgent(a), revokedAt: a.revokedAt, revokedBy: a.revokedBy })),
  });
};

export const createAgent: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const b = await body<{ name?: unknown }>(ctx.req);
  const name = b.name === undefined ? "GPU" : str(b.name, "name", 60);
  if ((await ctx.store.agents(n)).filter((a) => !a.revokedAt).length >= MAX_AGENT_KEYS) {
    throw new HttpError(409, `A team can have ${MAX_AGENT_KEYS} agent keys. Revoke an old one first.`, "too_many_keys");
  }
  await ensureAgentGuard(ctx, n);
  const { agent, key } = await ctx.store.createAgent(n, name, user.uid);
  return json({ agent: publicAgent(agent), key }, 201);
};

export const deleteAgent: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  if (!(await ctx.store.revokeAgent(n, ctx.params.id ?? "", user.name))) throw new HttpError(404, "No such agent key.", "not_found");
  return json({ ok: true });
};

/** The agent trades its key for a 15-minute token for its team's database. */
export const agentToken: Handler = async (ctx) => {
  const b = await body<{ key?: unknown }>(ctx.req);
  const key = typeof b.key === "string" ? b.key : "";
  const agent = key ? await ctx.store.agentForKey(key) : null;
  if (!agent || !(await ctx.store.getTeam(agent.team))) {
    throw new HttpError(401, `That agent key isn't on record. It may be mistyped, or its team was deleted. ${KEY_HELP}`, "unauthorized");
  }
  if (agent.revokedAt) {
    // No names, of the person or the computer: this goes into logs people share. Admins see both in Settings.
    const at = `${agent.revokedAt.slice(0, 16).replace("T", " ")} UTC`;
    throw new HttpError(401, `That agent key was revoked at ${at}. ${KEY_HELP}`, "key_revoked");
  }
  const now = Math.floor(Date.now() / 1000);
  const exp = now + ACCESS_TTL_S;
  const accessToken = await signJwt(ctx.secret, {
    sub: `agent:${agent.id}`,
    "_couchdb.roles": [teamCouchRole(agent.team), AGENT_ROLE],
    team: agent.team,
    iat: now,
    exp,
  });
  // Keeps the guard current where agents run (older databases have v1, without the runner rule).
  await ensureAgentGuard(ctx, agent.team);
  await ctx.store.touchAgent(agent);
  return json({ accessToken, expiresAt: exp * 1000, couchUrl: ctx.env.COUCHDB_URL, db: teamDb(agent.team), team: agent.team });
};

/** TBA event keys: a year and a short code. */
const EVENT_KEY = /^20\d\d[a-z0-9]{2,16}$/;
const RUNNER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export type RunnerCommandBody = { action?: unknown; event?: unknown; gpu?: unknown; count?: unknown; hours?: unknown; runpodInsights?: unknown; engine?: unknown; fit?: unknown; approve?: unknown };

/** A Start or Stop from the dashboard, checked, with who sent it and when. */
export function parseRunnerCommand(b: RunnerCommandBody, user: User): Record<string, unknown> {
  const command: Record<string, unknown> = { id: randomToken(8), requestedBy: user.name, requestedAt: Date.now() };
  if (b.action === "stop") {
    command.action = "stop";
  } else if (b.action === "start") {
    const event = typeof b.event === "string" ? b.event.trim().toLowerCase() : "";
    if (!EVENT_KEY.test(event)) throw new HttpError(400, "Use a Blue Alliance event key, like 2026cocc.", "bad_event");
    const count = Number(b.count ?? 1);
    if (!Number.isInteger(count) || count < 1 || count > 8) throw new HttpError(400, "Rent 1 to 8 GPUs.", "bad_request");
    const hours = Number(b.hours ?? 10);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 24) throw new HttpError(400, "Run for up to 24 hours.", "bad_request");
    const gpu = b.gpu === undefined || b.gpu === null || b.gpu === "" ? null : str(b.gpu, "gpu", 80);
    if (b.runpodInsights !== undefined && typeof b.runpodInsights !== "boolean") {
      throw new HttpError(400, "runpodInsights must be a boolean.", "bad_request");
    }
    Object.assign(command, { action: "start", event, gpu, count, hours });
    if (b.runpodInsights === true) command.runpodInsights = true;
  } else {
    throw new HttpError(400, "The action is start or stop.", "bad_request");
  }
  return command;
}

/**
 * What an admin decides about frc-vision-scout on a team's own GPU (agent/fvs_engine.py): whether it goes
 * first (`engine`), and whether the camera position it found is right (`camera`). Each has its own field in
 * the runner's document, so neither replaces a Start or Stop the runner hasn't read yet.
 */
function parseEngineCommand(b: RunnerCommandBody, user: User): Record<string, unknown> | null {
  const by = { id: randomToken(8), requestedBy: user.name, requestedAt: Date.now() };
  if (b.action === "engine") {
    if (b.engine !== "fvs" && b.engine !== "parallax") throw new HttpError(400, "The engine is fvs or parallax.", "bad_request");
    return { engine: { ...by, choice: b.engine } };
  }
  if (b.action === "camera") {
    if (typeof b.fit !== "string" || !/^[a-z0-9_-]{1,80}$/.test(b.fit) || typeof b.approve !== "boolean") {
      throw new HttpError(400, "Say which camera position, and whether it's right.", "bad_request");
    }
    return { camera: { ...by, fit: b.fit, approve: b.approve } };
  }
  return null;
}

/**
 * Start or Stop for a Parallax runner (agent/parallax_runner.py), which rents
 * RunPod GPUs: team admins only. The runner watches `runner-<id>` and applies
 * its own limits (GPU types, how many, how long) on top of these checks.
 */
export const runnerCommand: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const runner = String(ctx.params.runner ?? "");
  if (!RUNNER_ID.test(runner)) throw new HttpError(400, "That isn't a runner name.", "bad_request");
  const sent = await body<RunnerCommandBody>(ctx.req);
  const decision = parseEngineCommand(sent, user);
  const command = decision ? (Object.values(decision)[0] as Record<string, unknown>) : parseRunnerCommand(sent, user);
  const couch = ctx.store.couch;
  const db = teamDb(n);
  const status = await couch.get<{ runner?: {mode?: string; insightsOnly?: boolean; engine?: object | null} }>(db, `gpu-${runner}`);
  if (!status?.runner) throw new HttpError(404, `No runner called ${runner} has reported in.`, "not_found");
  await ensureAgentGuard(ctx, n);
  if (decision && (status.runner.mode !== "local" || !status.runner.engine)) {
    throw new HttpError(409, "Only a team's own GPU computer can use frc-vision-scout, once Resonance Desktop on it is up to date.", "engine_unsupported");
  }
  if (command.action === "start" && status.runner.mode === "local") {
    const settings = await couch.get<{aiInsightsSetup?: string; gpuSource?: string}>(db, "team-settings");
    if (status.runner.insightsOnly || (settings?.aiInsightsSetup === "hybrid" && settings.gpuSource === "cloud")) {
      throw new HttpError(409, "This computer is assigned to AI insights. Start Parallax on RunPod.", "insights_only");
    }
  }
  if (command.runpodInsights) await requireCloudInsights(ctx, n);
  const id = `runner-${runner}`;
  const doc = { _id: id, type: "runner", runner, ...(decision ?? { command }), updatedAt: Date.now() };
  for (let attempt = 0; ; attempt++) {
    const current = await couch.get(db, id);
    try {
      await couch.put(db, { ...current, ...doc });
      break;
    } catch (e) {
      if (attempt >= 2 || !(e instanceof HttpError) || e.status !== 409) throw e;
    }
  }
  return json({ ok: true, command }, 202);
};

export const getSync: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  return json({ ...(await ctx.store.syncLogin(n)), url: ctx.env.COUCHDB_URL, db: teamDb(n) });
};

export const resetSync: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  return json({ ...(await ctx.store.resetSyncLogin(n)), url: ctx.env.COUCHDB_URL, db: teamDb(n) });
};

/**
 * The cron brings team databases' guards up to date (older teams predate the
 * current version, or never made an agent key). Teams already marked current
 * are skipped. An upgrade costs about eight database requests, so only a few
 * go per run (a Worker run has a subrequest budget the GPU failsafe shares),
 * picked at random so a team that keeps failing can't hold up the rest.
 */
export async function sweepAgentGuards(env: Env, batch = 3): Promise<number> {
  const ctx = { store: new Store(env), secret: secretBytes(env.JWT_SECRET) };
  let updated = 0;
  const stale = (await ctx.store.teams())
    .filter((t) => t.guardVersion !== AGENT_GUARD_VERSION)
    .map((t) => ({ t, r: Math.random() }))
    .sort((a, b) => a.r - b.r)
    .map(({ t }) => t)
    .slice(0, batch);
  for (const { number: n } of stale) {
    try {
      await ensureAgentGuard(ctx, n);
      await ctx.store.markGuard(n, AGENT_GUARD_VERSION);
      updated++;
    } catch (e) {
      console.error(`agent guard for team ${n}`, e);
    }
  }
  return updated;
}

/** Older teams that explicitly enabled insights keep working until switched off. */
export async function requireCloudInsights(ctx: Ctx, n: number) {
  const settings = await ctx.store.couch.get<{ aiInsights?: boolean; aiInsightsSetup?: string; gpuSource?: string }>(teamDb(n), "team-settings");
  if (settings?.aiInsights !== true || (settings.aiInsightsSetup && (settings.aiInsightsSetup !== "cloud" || settings.gpuSource !== "cloud"))) {
    throw new HttpError(409, "Set up AI insights for RunPod in Settings first.", "setup_required");
  }
}
