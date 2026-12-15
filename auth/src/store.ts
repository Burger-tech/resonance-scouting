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
}

export interface Team {
  _id: string;
  _rev?: string;
  type: "team";
  number: number;
  name: string;
  createdAt: string;
  createdBy: string;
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
}

interface Expiring {
  _id: string;
  _rev?: string;
  type: "session" | "code" | "claim";
  uid: string;
  expiresAt: number;
}

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 2 * 60 * 1000;
/** How long the app can collect a finished browser sign-in with its PKCE verifier alone (see claimCode). */
export const CLAIM_TTL_MS = 10 * 60 * 1000;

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
  async cloudRunActive(n: number): Promise<boolean> {
    const run = await this.couch.get<{ status?: { state?: string } | null }>(this.db, `cloudrun:${n}`);
    return CLOUD_ACTIVE.includes(run?.status?.state ?? "");
  }

  async deleteTeam(n: number): Promise<void> {
    await this.couch.deleteDb(teamDb(n));
    await this.couch.remove("_users", couchUserId(syncUsername(n)));
    for (const a of await this.agents(n)) await this.couch.remove(this.db, a._id);
    // Cloud GPUs: the team's sealed keys and its run (cloud.ts).
    await this.couch.remove(this.db, `gpukeys:${n}`);
    await this.couch.remove(this.db, `cloudrun:${n}`);
    // Invites (invites.ts) and their daily email count.
    for (const d of await this.couch.find<{ _id: string }>(this.db, { type: "invite", team: n })) await this.couch.remove(this.db, d._id);
    await this.couch.remove(this.db, `invitequota:${n}`);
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

  async agentForKey(key: string): Promise<AgentKey | null> {
    const m = /^rsa_([0-9a-f]{16})_([A-Za-z0-9_-]{16,64})$/.exec(key.trim());
    if (!m) return null;
    const agent = await this.couch.get<AgentKey>(this.db, `agent:${m[1]}`);
    if (!agent || agent.type !== "agent") return null;
    return (await sha256(m[2]!)) === agent.secretHash ? agent : null;
  }

  async removeAgent(n: number, id: string): Promise<boolean> {
    const agent = await this.couch.get<AgentKey>(this.db, `agent:${id}`);
    if (!agent || agent.team !== n) return false;
    await this.couch.remove(this.db, agent._id);
    return true;
  }

  /** Records use at most every 10 minutes (the agent refreshes its token every ~13). */
  async touchAgent(agent: AgentKey): Promise<void> {
    if (agent.lastUsedAt && Date.now() - Date.parse(agent.lastUsedAt) < 10 * 60 * 1000) return;
    await this.couch.update<AgentKey>(this.db, agent._id, (a) => ({ ...a, lastUsedAt: nowIso() })).catch(() => {});
  }

  // Sessions & one-time codes ------------------------------------------------

  async createSession(uid: string): Promise<string> {
    const token = randomToken(32);
    await this.couch.put(this.db, { _id: `session:${await sha256(token)}`, type: "session", uid, expiresAt: Date.now() + SESSION_TTL_MS });
    return token;
  }

  async sessionUid(token: string): Promise<string | null> {
    const doc = await this.couch.get<Expiring>(this.db, `session:${await sha256(token)}`);
    if (!doc || doc.type !== "session") return null;
    if (doc.expiresAt < Date.now()) {
      await this.couch.remove(this.db, doc._id).catch(() => {});
      return null;
    }
    return doc.uid;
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
   * without being used again (cron, see index.ts). At most `limit` go per run
   * so one sweep stays inside the Worker's subrequest budget; the next run
   * takes the rest.
   */
  async sweepExpiredSignIns(now = Date.now(), limit = 200): Promise<number> {
    let removed = 0;
    for (const prefix of ["code:", "claim:", "session:"]) {
      for (const doc of await this.couch.byPrefix<Expiring & { _id: string }>(this.db, prefix)) {
        if (removed >= limit) return removed;
        if (!(doc.expiresAt < now)) continue;
        const del = await this.couch.request("DELETE", `/${encodeURIComponent(this.db)}/${encodeURIComponent(doc._id)}?rev=${encodeURIComponent(doc._rev ?? "")}`);
        if (del.ok) removed++;
      }
    }
    return removed;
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
