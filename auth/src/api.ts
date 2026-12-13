import { origins, type Env } from "./env";
import { body, HttpError, json, str } from "./http";
import { secretBytes, signJwt, verifyJwt } from "./jwt";
import { authorizeUrl, configuredProviders, fetchProfile, provider, signState, verifyState } from "./oauth";
import { normalizeEmail, Store, teamCouchRole, teamDb, type Role, type User } from "./store";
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

async function requireUser(ctx: Ctx): Promise<User> {
  const header = ctx.req.headers.get("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const claims = token ? await verifyJwt(ctx.secret, token) : null;
  if (!claims || typeof claims.sub !== "string") throw new HttpError(401, "Sign in again.", "unauthorized");
  const user = await ctx.store.getUser(claims.sub);
  if (!user) throw new HttpError(401, "This account no longer exists.", "unauthorized");
  return user;
}

function requireMember(user: User, n: number): void {
  if (user.team !== n) throw new HttpError(403, `You're not on team ${n}.`, "forbidden");
}

function requireAdmin(user: User, n: number): void {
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

async function tokenResponse(ctx: Ctx, user: User) {
  return { ...(await accessToken(ctx, user)), me: await me(ctx, user) };
}

async function sessionResponse(ctx: Ctx, user: User) {
  return json({ refreshToken: await ctx.store.createSession(user.uid), ...(await tokenResponse(ctx, user)) });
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

export const config: Handler = async (ctx) =>
  json({ providers: configuredProviders(ctx.env), email: true });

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

export const login: Handler = async (ctx) => {
  const b = await body<{ email?: unknown; password?: unknown }>(ctx.req);
  const email = normalizeEmail(str(b.email, "email", 200));
  const password = str(b.password, "password", 200);
  const bad = new HttpError(401, "Wrong email or password.", "bad_credentials");
  const uid = await ctx.store.findLogin("email", email);
  if (!uid) throw bad;
  const result = await ctx.store.checkPassword(uid, password);
  if (result === "locked") throw new HttpError(429, "Too many attempts. Wait a few minutes and try again.", "locked");
  if (result !== "ok") throw bad;
  const user = await ctx.store.getUser(uid);
  if (!user) throw bad;
  return sessionResponse(ctx, user);
};

export const token: Handler = async (ctx) => {
  const b = await body<{ refreshToken?: unknown }>(ctx.req);
  const uid = typeof b.refreshToken === "string" ? await ctx.store.sessionUid(b.refreshToken) : null;
  const user = uid ? await ctx.store.getUser(uid) : null;
  if (!user) throw new HttpError(401, "Your session ended. Sign in again.", "session_expired");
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
  const current = str(b.current, "current password", 200);
  const password = checkPassword(b.password);
  const ok = await ctx.store.checkPassword(user.uid, current);
  if (ok === "locked") throw new HttpError(429, "Too many attempts. Wait a few minutes and try again.", "locked");
  if (ok !== "ok") throw new HttpError(401, "Your current password is wrong.", "bad_credentials");
  await ctx.store.setPassword(user.uid, password);
  return json({ ok: true });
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
function appReturnPage(target: string, setCookie: string): Response {
  const attr = target.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Back to Resonance Scouting</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0e10;color:#f3f4f5;font:16px/1.5 system-ui,sans-serif;text-align:center}
main{padding:24px}a{display:inline-block;margin-top:16px;padding:14px 22px;border-radius:8px;background:#b5121b;color:#fff;font-weight:600;text-decoration:none}</style>
</head><body><main><p>Returning to the Resonance Scouting app…</p><a href="${attr}">Open the app</a></main>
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
    return new Response("This sign-in link has expired. Go back to the dashboard and try again.", {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const clearCookie = `${OAUTH_COOKIE}=; Path=/oauth; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
  const back = (params: Record<string, string>) =>
    state.r === APP_RETURN
      ? appReturnPage(`${APP_RETURN}?${new URLSearchParams(params)}`, clearCookie)
      : new Response(null, {
          status: 302,
          headers: {
            Location: `${state.r}#/auth/callback?${new URLSearchParams(params)}`,
            "Set-Cookie": clearCookie,
            "Cache-Control": "no-store",
          },
        });

  if (ctx.url.searchParams.get("error")) return back({ error: "Sign-in was cancelled." });
  if (cookie(ctx.req, OAUTH_COOKIE) !== state.n) {
    return back({ error: "Sign-in started in a different browser or took too long. Try again." });
  }
  const code = ctx.url.searchParams.get("code");
  if (!code) return back({ error: "The sign-in provider didn't send a code." });

  try {
    const p = provider(state.p, ctx.env);
    const profile = await fetchProfile(p, ctx.env, code, `${ctx.url.origin}/oauth/${p}/callback`);
    let uid = await ctx.store.findLogin(p, profile.id);
    if (!uid) {
      const user = await ctx.store.createAccount({ name: profile.name, email: profile.email, login: { kind: p, key: profile.id } });
      uid = user?.uid ?? (await ctx.store.findLogin(p, profile.id));
    }
    if (!uid) return back({ error: "Couldn't create your account. Try again." });
    return back({ code: await ctx.store.createCode(uid, state.c) });
  } catch (e) {
    console.error("oauth callback", e);
    return back({ error: e instanceof HttpError ? e.message : "Sign-in failed. Try again." });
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
