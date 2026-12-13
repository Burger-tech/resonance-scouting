import { couchFetch, CouchError, serverUrl, type Credentials } from "./couch";

/**
 * Team accounts for the public site, stored entirely in CouchDB:
 *
 *  - Sign up creates a document in CouchDB's built-in `_users` database
 *    (anonymous sign-up is allowed by CouchDB for docs with no roles).
 *  - One account per team, named `frc<number>`; every tablet and dashboard for
 *    the team signs in with it.
 *  - With `[couch_peruser] enable = true` on the server, CouchDB creates a
 *    private database for each account (`userdb-<hex of name>`) that only that
 *    account can read or write. That database holds the team's reports.
 *
 * Requests use HTTP Basic auth rather than session cookies because the site and
 * the database live on different domains, where browsers block third-party cookies.
 */

export interface TeamSession extends Credentials {
  teamNumber: string;
  teamName: string;
}

const SESSION_KEY = "resonance.session";

export const isValidTeamNumber = (t: string) => /^\d{1,5}$/.test(t.trim()) && Number(t) > 0;

export const teamUsername = (team: string) => `frc${Number.parseInt(team.trim(), 10)}`;

/** Database name couch_peruser creates for a user: "userdb-" + hex(utf8(name)). */
export function userDbName(username: string): string {
  const hex = [...new TextEncoder().encode(username)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `userdb-${hex}`;
}

const userDocUrl = (server: string, username: string) =>
  `${serverUrl(server)}/_users/${encodeURIComponent(`org.couchdb.user:${username}`)}`;

interface UserDoc {
  _id: string;
  _rev?: string;
  name: string;
  type: "user";
  roles: string[];
  password?: string;
  teamNumber?: string;
  teamName?: string;
  [k: string]: unknown;
}

export async function signUp(
  server: string,
  input: { teamNumber: string; teamName: string; password: string },
): Promise<TeamSession> {
  const teamNumber = String(Number.parseInt(input.teamNumber.trim(), 10));
  const username = teamUsername(teamNumber);
  const doc: UserDoc = {
    _id: `org.couchdb.user:${username}`,
    name: username,
    type: "user",
    roles: [],
    password: input.password,
    teamNumber,
    teamName: input.teamName.trim(),
  };
  try {
    await couchFetch(userDocUrl(server, username), { method: "PUT", body: JSON.stringify(doc) });
  } catch (err) {
    if (err instanceof CouchError && err.status === 409) {
      throw new CouchError(`Team ${teamNumber} already has an account. Sign in instead.`, 409);
    }
    if (err instanceof CouchError && (err.status === 401 || err.status === 403)) {
      throw new CouchError("This server isn't accepting new sign-ups right now.", err.status);
    }
    throw err;
  }
  return { username, password: input.password, teamNumber, teamName: doc.teamName ?? "" };
}

export async function logIn(server: string, teamNumber: string, password: string): Promise<TeamSession> {
  const username = teamUsername(teamNumber);
  const creds = { username, password };
  let session: { userCtx: { name: string | null } };
  try {
    session = await couchFetch(`${serverUrl(server)}/_session`, { creds });
  } catch (err) {
    if (err instanceof CouchError && err.status === 401) {
      throw new CouchError("Wrong team number or password.", 401);
    }
    throw err;
  }
  if (session.userCtx.name !== username) throw new CouchError("Wrong team number or password.", 401);
  // Users can read their own _users doc; it carries the team name from sign-up.
  const doc = await couchFetch<UserDoc>(userDocUrl(server, username), { creds }).catch(() => null);
  return {
    username,
    password,
    teamNumber: doc?.teamNumber ?? String(Number.parseInt(teamNumber, 10)),
    teamName: doc?.teamName ?? "",
  };
}

export async function changePassword(server: string, session: TeamSession, next: string): Promise<TeamSession> {
  const url = userDocUrl(server, session.username);
  const doc = await couchFetch<UserDoc>(url, { creds: session });
  // CouchDB hashes `password` on write and drops the old derived key.
  await couchFetch(url, { method: "PUT", creds: session, body: JSON.stringify({ ...doc, password: next }) });
  return { ...session, password: next };
}

/** Polls until the team's database exists (couch_peruser creates it a moment after sign-up). */
export async function waitForTeamDb(server: string, session: TeamSession, timeoutMs = 8_000): Promise<boolean> {
  const url = `${serverUrl(server)}/${userDbName(session.username)}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await couchFetch(url, { creds: session });
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 600));
    }
  }
  return false;
}

function storages(): Storage[] {
  const out: Storage[] = [];
  try {
    out.push(sessionStorage);
  } catch {
    /* unavailable */
  }
  try {
    out.push(localStorage);
  } catch {
    /* unavailable */
  }
  return out;
}

/** Remembered sessions go to localStorage; otherwise sessionStorage (cleared when the browser closes). */
export function saveSession(session: TeamSession, remember: boolean): void {
  clearSession();
  try {
    (remember ? localStorage : sessionStorage).setItem(SESSION_KEY, JSON.stringify({ ...session, remember }));
  } catch {
    /* storage blocked: the session lasts until reload */
  }
}

export function loadSession(): (TeamSession & { remember?: boolean }) | null {
  for (const s of storages()) {
    try {
      const raw = s.getItem(SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as TeamSession & { remember?: boolean };
        if (parsed.username && parsed.password) return parsed;
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

export function clearSession(): void {
  for (const s of storages()) {
    try {
      s.removeItem(SESSION_KEY);
    } catch {
      /* ignore */
    }
  }
}
