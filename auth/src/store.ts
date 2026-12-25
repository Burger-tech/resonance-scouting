import { Couch } from "./couch";
import { appDb, type Env } from "./env";
import { b64url, randomToken, sha256 } from "./jwt";

export type Role = "admin" | "member";
export type LoginKind = "email" | "google" | "github";

export interface User {
  _id: string;
  _rev?: string;
  type: "user";
  uid: string;
  name: string;
  email: string | null;
  logins: LoginKind[];
  team: number | null;
  teamRole: Role | null;
  joinedAt: string | null;
  request: { team: number; name: string; at: string } | null;
  createdAt: string;
  /** Sessions refresh only in this generation; a password change or reset moves to the next (0 if unset). */
  sessionEpoch?: number;
}

export interface Team {
  _id: string;
  _rev?: string;
  type: "team";
  number: number;
  name: string;
  createdAt: string;
  createdBy: string;
  /** The agent guard version last confirmed in the team's database (the cron skips teams already current). */
  guardVersion?: number;
}

/**
 * A key for the Resonance agent (agent/resonance_agent.py) on a GPU machine
 * running Parallax. It is traded for 15-minute database tokens that can only
 * write AI results and GPU status (see AGENT_GUARD in api.ts).
 */
export interface AgentKey {
  _id: string;
  _rev?: string;
  type: "agent";
  id: string;
  team: number;
  name: string;
  secretHash: string;
  createdAt: string;
  createdBy: string;
  lastUsedAt: string | null;
  /** Revoked keys stay on record, so admins can see who did it and the computer using one is told when. */
  revokedAt?: string;
  revokedBy?: string;
}

/** Revoked keys kept per team; older ones are deleted. */
const REVOKED_KEPT = 10;

interface Expiring {
  _id: string;
  _rev?: string;
  type: "session" | "code" | "claim" | "reset";
  uid: string;
  expiresAt: number;
  /** Sessions and resets: the user's generation when it was made. */
  epoch?: number;
}

/** Failed attempts at something (sign-in, reset emails), counted per key until the window ends. */
interface Throttle {
  _id: string;
  _rev?: string;
  type: "throttle";
  count: number;
  expiresAt: number;
}

/** How long a session lasts after it was last used (see renewSession). */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A session in use is renewed at most this often, not on every token refresh. */
const SESSION_RENEW_MS = 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 2 * 60 * 1000;
/** How long the app can collect a finished browser sign-in with its PKCE verifier alone (see claimCode). */
export const CLAIM_TTL_MS = 10 * 60 * 1000;
/** How long a password reset link works. */
export const RESET_TTL_MS = 60 * 60 * 1000;

export const teamDb = (n: number) => `team-${n}`;
export const teamCouchRole = (n: number) => `team-${n}`;
export const syncUsername = (n: number) => `team-${n}-sync`;
export const couchUserId = (name: string) => `org.couchdb.user:${name}`;
const userId = (uid: string) => `user:${uid}`;
const loginId = (kind: LoginKind, key: string) => `login:${kind}:${key}`;
const nowIso = () => new Date().toISOString();

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** A cloud run in one of these states may have GPUs billing on the team's RunPod account. */
export const CLOUD_ACTIVE = ["starting", "running", "stopping", "finishing"];

/** A run whose GPUs may still bill: still going, or ended (an error) with pods it couldn't give back. */
export const cloudRunBilling = (st: { state?: string; pods?: string[] } | null | undefined) =>
  !!st && (CLOUD_ACTIVE.includes(st.state ?? "") || (st.state === "error" && !!st.pods?.length));

/** Everything the auth service keeps in CouchDB, behind one small API. */
export class Store {
  readonly couch: Couch;
  readonly db: string;

  constructor(env: Env) {
    this.couch = new Couch(env);
    this.db = appDb(env);
  }

  // Accounts --------------------------------------------------------------

  getUser(uid: string) {
    return this.couch.get<User>(this.db, userId(uid));
  }

  updateUser(uid: string, fn: (u: User) => User | null) {
    return this.couch.update<User>(this.db, userId(uid), fn);
  }

  async findLogin(kind: LoginKind, key: string): Promise<string | null> {
    const doc = await this.couch.get<{ uid: string }>(this.db, loginId(kind, key));
    return doc?.uid ?? null;
  }

  forgetLogin(kind: LoginKind, key: string) {
    return this.couch.remove(this.db, loginId(kind, key));
  }

  /**
   * Creates an account and claims its first login. Returns null when the login
   * is already taken (the partial account is cleaned up).
   */
  async createAccount(opts: {
    name: string;
    email: string | null;
    login: { kind: LoginKind; key: string };
    password?: string;
  }): Promise<User | null> {
    const uid = `u_${randomHex(12)}`;
    if (opts.password !== undefined) {
      // Passwords live in CouchDB's own _users database, hashed by CouchDB.
      await this.couch.put("_users", { _id: couchUserId(uid), name: uid, type: "user", roles: [], password: opts.password });
    }
    const user: User = {
      _id: userId(uid),
      type: "user",
      uid,
      name: opts.name,
      email: opts.email,
      logins: [opts.login.kind],
      team: null,
      teamRole: null,
      joinedAt: null,
      request: null,
      createdAt: nowIso(),
    };
    await this.couch.put(this.db, user);
    const claimed = await this.couch.create(this.db, { _id: loginId(opts.login.kind, opts.login.key), type: "login", uid });
    if (!claimed) {
      await this.couch.remove(this.db, user._id).catch(() => {});
      if (opts.password !== undefined) await this.couch.remove("_users", couchUserId(uid)).catch(() => {});
      return null;
    }
    return { ...user };
  }

  checkPassword(uid: string, password: string) {
    return this.couch.checkPassword(uid, password);
  }

  /** Sets a CouchDB password, keeping the user's roles unless new ones are given. */
  async setPassword(username: string, password: string, roles?: string[]): Promise<void> {
    const id = couchUserId(username);
    const existing = await this.couch.get<{ roles?: string[] }>("_users", id);
    await this.couch.put("_users", {
      ...(existing ?? {}),
      _id: id,
      name: username,
      type: "user",
      roles: roles ?? existing?.roles ?? [],
      password,
    });
  }

  // Teams -----------------------------------------------------------------

  getTeam(n: number) {
    return this.couch.get<Team>(this.db, `team:${n}`);
  }

  /** Every registered team. */
  async teams(): Promise<Team[]> {
    return (await this.couch.byPrefix<Team>(this.db, "team:")).filter((t) => t.type === "team");
  }

  async markGuard(n: number, version: number): Promise<void> {
    await this.couch.update<Team>(this.db, `team:${n}`, (t) => (t.guardVersion === version ? null : { ...t, guardVersion: version })).catch(() => {});
  }

  /** False when the team number is already registered. */
  createTeam(n: number, name: string, createdBy: string) {
    return this.couch.create(this.db, { _id: `team:${n}`, type: "team", number: n, name, createdAt: nowIso(), createdBy });
  }

  renameTeam(n: number, name: string) {
    return this.couch.update<Team>(this.db, `team:${n}`, (t) => ({ ...t, name }));
  }

  members(n: number) {
    return this.couch.find<User>(this.db, { type: "user", team: n });
  }

  requests(n: number) {
    return this.couch.find<User>(this.db, { type: "user", "request.team": n });
  }

  /** The team's private scouting database, readable only by its members. */
  async provisionTeamDb(n: number): Promise<void> {
    await this.couch.ensureDb(teamDb(n));
    await this.couch.setSecurity(teamDb(n), {
      admins: { names: [], roles: [] },
      members: { names: [], roles: [teamCouchRole(n)] },
    });
  }

  /** Whether the team's cloud GPUs are running (cloud.ts): its keys and run record must stay until they're given back. */
  /** True while GPUs may be billing: a run in progress, or one that ended with pods RunPod hasn't let go of. */
  async cloudRunActive(n: number): Promise<boolean> {
    const run = await this.couch.get<{ status?: { state?: string; pods?: string[] } | null }>(this.db, `cloudrun:${n}`);
    return cloudRunBilling(run?.status);
  }

  async deleteTeam(n: number): Promise<void> {
    await this.couch.deleteDb(teamDb(n));
    await this.couch.remove("_users", couchUserId(syncUsername(n)));
    // Agent keys, cloud GPUs (the team's sealed keys and its run, cloud.ts), invites (invites.ts) and their daily email count.
    const agents = await this.agents(n);
    const invites = await this.couch.find<{ _id: string }>(this.db, { type: "invite", team: n });
    await this.couch.removeAll(this.db, [
      ...agents.map((a) => a._id),
      ...invites.map((d) => d._id),
      `gpukeys:${n}`,
      `aikey:${n}`,
      `cloudrun:${n}`,
      `invitequota:${n}`,
    ]);
    for (const u of await this.requests(n)) {
      await this.updateUser(u.uid, (doc) => (doc.request?.team === n ? { ...doc, request: null } : null));
    }
    await this.couch.remove(this.db, `team:${n}`);
  }

  async syncLogin(n: number): Promise<{ username: string; exists: boolean }> {
    const username = syncUsername(n);
    return { username, exists: !!(await this.couch.get("_users", couchUserId(username))) };
  }

  /** (Re)creates the tablet login for a team and returns its new password. */
  async resetSyncLogin(n: number): Promise<{ username: string; password: string }> {
    const username = syncUsername(n);
    const password = randomToken(18);
    await this.setPassword(username, password, [teamCouchRole(n)]);
    return { username, password };
  }

  // Agent keys ----------------------------------------------------------------

  /** Every key on record, revoked ones included. */
  agents(n: number) {
    return this.couch.find<AgentKey>(this.db, { type: "agent", team: n });
  }

  /** A new key. The secret is returned once; only its hash is kept. */
  async createAgent(n: number, name: string, createdBy: string): Promise<{ agent: AgentKey; key: string }> {
    const id = randomHex(8);
    const secret = randomToken(24);
    const agent: AgentKey = {
      _id: `agent:${id}`,
      type: "agent",
      id,
      team: n,
      name,
      secretHash: await sha256(secret),
      createdAt: nowIso(),
      createdBy,
      lastUsedAt: null,
    };
    await this.couch.put(this.db, agent);
    return { agent, key: `rsa_${id}_${secret}` };
  }

  /** The key's record, or null if there's none. Check `revokedAt`: only a key without it works. */
  async agentForKey(key: string): Promise<AgentKey | null> {
    const m = /^rsa_([0-9a-f]{16})_([A-Za-z0-9_-]{16,64})$/.exec(key.trim());
    if (!m) return null;
    const agent = await this.couch.get<AgentKey>(this.db, `agent:${m[1]}`);
    if (!agent || agent.type !== "agent") return null;
    return (await sha256(m[2]!)) === agent.secretHash ? agent : null;
  }

  async revokeAgent(n: number, id: string, by: string): Promise<boolean> {
    const revoked = await this.couch.update<AgentKey>(this.db, `agent:${id}`, (a) =>
      a.type !== "agent" || a.team !== n || a.revokedAt ? null : { ...a, revokedAt: nowIso(), revokedBy: by },
    );
    if (!revoked) return false;
    const old = (await this.agents(n)).filter((a) => a.revokedAt).sort((a, b) => b.revokedAt!.localeCompare(a.revokedAt!)).slice(REVOKED_KEPT);
    await this.couch.removeAll(this.db, old.map((a) => a._id)).catch(() => {});
    return true;
  }

  /** Records use at most every 10 minutes (the agent refreshes its token every ~13). */
  async touchAgent(agent: AgentKey): Promise<void> {
    if (agent.lastUsedAt && Date.now() - Date.parse(agent.lastUsedAt) < 10 * 60 * 1000) return;
    await this.couch.update<AgentKey>(this.db, agent._id, (a) => (a.revokedAt ? null : { ...a, lastUsedAt: nowIso() })).catch(() => {});
  }

  // Sessions & one-time codes ------------------------------------------------

  /** A session in the user's current generation (see endSessions). */
  async createSession(user: Pick<User, "uid" | "sessionEpoch">): Promise<string> {
    const token = randomToken(32);
    await this.couch.put(this.db, {
      _id: `session:${await sha256(token)}`,
      type: "session",
      uid: user.uid,
      epoch: user.sessionEpoch ?? 0,
      expiresAt: Date.now() + SESSION_TTL_MS,
    });
    return token;
  }

  /** The session's user, generation (sessions from before generations existed are 0) and end. */
  async session(token: string): Promise<{ uid: string; epoch: number; expiresAt: number } | null> {
    const doc = await this.couch.get<Expiring>(this.db, `session:${await sha256(token)}`);
    if (!doc || doc.type !== "session") return null;
    if (doc.expiresAt < Date.now()) {
      await this.couch.remove(this.db, doc._id).catch(() => {});
      return null;
    }
    return { uid: doc.uid, epoch: doc.epoch ?? 0, expiresAt: doc.expiresAt };
  }

  /**
   * Starts the session's 30 days over, so only a device that goes unused is signed out.
   * Failing is fine: the session still works, and the next refresh tries again.
   */
  async renewSession(token: string, expiresAt: number): Promise<void> {
    const next = Date.now() + SESSION_TTL_MS;
    if (next - expiresAt < SESSION_RENEW_MS) return;
    // A session signed out meanwhile is gone, and update() doesn't bring it back.
    await this.couch.update<Expiring>(this.db, `session:${await sha256(token)}`, (d) => ({ ...d, expiresAt: next })).catch(() => {});
  }

  /**
   * Ends every session the user has: they move to a new generation, and older
   * sessions stop refreshing (access tokens already out run out within 15 minutes).
   */
  async endSessions(uid: string, from?: number): Promise<User | null> {
    // With `from`, only from that generation (null otherwise): the update re-reads on conflict, so two at once can't both move it.
    return this.updateUser(uid, (u) => (from !== undefined && (u.sessionEpoch ?? 0) !== from ? null : { ...u, sessionEpoch: (u.sessionEpoch ?? 0) + 1 }));
  }

  // Password resets -----------------------------------------------------------

  /** A one-time reset token for the user, tied to their current session generation; only its hash is stored. */
  async createReset(user: Pick<User, "uid" | "sessionEpoch">): Promise<string> {
    const token = randomToken(32);
    await this.couch.put(this.db, {
      _id: `reset:${await sha256(token)}`,
      type: "reset",
      uid: user.uid,
      epoch: user.sessionEpoch ?? 0,
      expiresAt: Date.now() + RESET_TTL_MS,
    });
    return token;
  }

  /** Uses up a reset token: who it was for and their generation then, or null if it's unknown, used or expired. */
  async redeemReset(token: string): Promise<{ uid: string; epoch: number } | null> {
    const id = `reset:${await sha256(token)}`;
    const doc = await this.couch.get<Expiring>(this.db, id);
    if (!doc || doc.type !== "reset") return null;
    // Delete first, by revision: of two tries at once, only one gets through.
    const res = await this.couch.request("DELETE", `/${encodeURIComponent(this.db)}/${encodeURIComponent(id)}?rev=${encodeURIComponent(doc._rev)}`);
    if (!res.ok) return null;
    return doc.expiresAt < Date.now() ? null : { uid: doc.uid, epoch: doc.epoch ?? 0 };
  }

  // Throttles -----------------------------------------------------------------

  private throttleId = async (key: string) => `throttle:${await sha256(key)}`;

  /** How many times [key] was counted in its current window. */
  async throttleCount(key: string, now = Date.now()): Promise<number> {
    const doc = await this.couch.get<Throttle>(this.db, await this.throttleId(key));
    return doc && doc.expiresAt > now ? doc.count : 0;
  }

  /** Counts one more for [key]; a new window starts once the last one ended. */
  async throttleBump(key: string, windowMs: number, now = Date.now()): Promise<void> {
    const _id = await this.throttleId(key);
    for (let attempt = 0; attempt < 3; attempt++) {
      const doc = await this.couch.get<Throttle>(this.db, _id);
      const live = doc && doc.expiresAt > now;
      const next: Throttle = { _id, type: "throttle", count: live ? doc.count + 1 : 1, expiresAt: live ? doc.expiresAt : now + windowMs };
      const res = await this.couch.request("PUT", `/${encodeURIComponent(this.db)}/${encodeURIComponent(_id)}`, doc ? { ...next, _rev: doc._rev } : next);
      if (res.status !== 409) return;
    }
  }

  async throttleClear(key: string): Promise<void> {
    await this.couch.remove(this.db, await this.throttleId(key)).catch(() => {});
  }

  async deleteSession(token: string): Promise<void> {
    await this.couch.remove(this.db, `session:${await sha256(token)}`);
  }

  /** A one-time sign-in code. `challenge` (PKCE, app sign-ins) must be matched by the verifier at redemption. */
  async createCode(uid: string, challenge?: string): Promise<string> {
    const code = randomToken(24);
    const id = `code:${await sha256(code)}`;
    await this.couch.put(this.db, {
      _id: id,
      type: "code",
      uid,
      expiresAt: Date.now() + CODE_TTL_MS,
      ...(challenge ? { challenge } : {}),
    });
    if (challenge) {
      // Some browsers won't open the app from the sign-in page, so the app can
      // also collect this sign-in with its verifier when the person switches back.
      const claim = { _id: `claim:${challenge}`, type: "claim" as const, uid, code: id, expiresAt: Date.now() + CLAIM_TTL_MS };
      if (!(await this.couch.create(this.db, claim))) await this.couch.update(this.db, claim._id, () => claim);
    }
    return code;
  }

  /** Redeems a one-time sign-in code. A code works once, within two minutes. */
  async redeemCode(code: string, verifier?: string): Promise<string | null> {
    const id = `code:${await sha256(code)}`;
    const doc = await this.couch.get<Expiring & { challenge?: string }>(this.db, id);
    if (!doc || doc.type !== "code") return null;
    const del = await this.couch.request("DELETE", `/${encodeURIComponent(this.db)}/${encodeURIComponent(id)}?rev=${encodeURIComponent(doc._rev ?? "")}`);
    if (!del.ok) return null;
    if (doc.challenge && (!verifier || (await pkceChallenge(verifier)) !== doc.challenge)) {
      // Someone without the app's verifier tried the link: the sign-in is spent for everyone.
      await this.couch.remove(this.db, `claim:${doc.challenge}`).catch(() => {});
      return null;
    }
    // The app's claim stays (see claimCode): if this answer never reaches the app, its verifier still collects the sign-in.
    return doc.expiresAt >= Date.now() ? doc.uid : null;
  }

  /**
   * The app's way back when the browser couldn't open it, or when the answer to
   * its link code got lost: the PKCE verifier (which never left the app)
   * collects the sign-in it started, as often as it needs to until the claim
   * expires. Spends the matching link code. A failure is reported once.
   */
  async claimCode(verifier: string): Promise<{ uid: string } | { error: string } | null> {
    const id = `claim:${await pkceChallenge(verifier)}`;
    const doc = await this.couch.get<Expiring & { code?: string; error?: string }>(this.db, id);
    if (!doc || doc.type !== "claim") return null;
    if (doc.error || doc.expiresAt < Date.now() || !doc.uid) {
      const del = await this.couch.request("DELETE", `/${encodeURIComponent(this.db)}/${encodeURIComponent(id)}?rev=${encodeURIComponent(doc._rev ?? "")}`);
      if (!del.ok || doc.expiresAt < Date.now()) return null;
      return doc.error ? { error: doc.error } : null;
    }
    if (doc.code) await this.couch.remove(this.db, doc.code).catch(() => {});
    return { uid: doc.uid };
  }

  /**
   * Sign-in codes and app claims nobody collected, and sessions that ran out
   * without being used again (cron, see index.ts): four requests a run (three
   * listings, one bulk delete). At most `limit` go per run to keep that delete
   * small; the next run takes the rest.
   */
  async sweepExpiredSignIns(now = Date.now(), limit = 1000): Promise<number> {
    const expired: { _id: string; _rev: string }[] = [];
    for (const prefix of ["code:", "claim:", "session:", "reset:", "throttle:"]) {
      for (const doc of await this.couch.byPrefix<Expiring & { _id: string; _rev: string }>(this.db, prefix)) {
        if (expired.length >= limit) break;
        if (doc.expiresAt < now) expired.push(doc);
      }
    }
    // One request for the lot; a document someone changed meanwhile stays for the next run.
    return this.couch.bulkDelete(this.db, expired);
  }

  /**
   * A browser sign-in the app started went wrong. The app may never get the
   * link back from the browser, so its claim says why instead of waiting.
   */
  async failClaim(challenge: string, error: string): Promise<void> {
    const claim = { _id: `claim:${challenge}`, type: "claim" as const, uid: "", error, expiresAt: Date.now() + CLAIM_TTL_MS };
    // A reloaded callback page fails (the provider's code is spent) but mustn't undo the sign-in that already finished.
    if (!(await this.couch.create(this.db, claim))) await this.couch.update<{ uid?: string }>(this.db, claim._id, (doc) => (doc.uid ? null : claim));
  }
}

/** PKCE S256: base64url(SHA-256(verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

export function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}
