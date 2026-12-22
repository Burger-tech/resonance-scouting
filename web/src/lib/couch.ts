import {metadata} from "./events";
import { NORMAL_STATUS, type MatchReport } from "./types";

export interface Connection {
  /** Server root, e.g. http://stands-mini-server:5984 or a relative proxy path like /couchdb */
  url: string;
  /** Database the tablets sync into. */
  db: string;
  username: string;
  password: string;
  /** Bearer token (JWT). When set, it's used instead of username/password. */
  token?: string;
}

export type Credentials = Pick<Connection, "username" | "password" | "token">;

export interface ChangeRow {
  id: string;
  seq: string | number;
  deleted?: boolean;
  doc?: Record<string, unknown>;
}

export interface ChangesResponse {
  results: ChangeRow[];
  last_seq: string | number;
}

export class CouchError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "CouchError";
  }
}

/** The changes feed stopped answering without closing its connection. */
export class QuietError extends CouchError {
  constructor() {
    super("The database stopped answering. Check this device's connection.");
  }
}

/**
 * Absolute server root without a trailing slash. Paths starting with "/"
 * resolve against the page; an address typed without a scheme
 * ("192.168.1.5:5984") gets http://, since otherwise the browser would treat it
 * as a path on the dashboard's own server.
 */
export function serverUrl(url: string): string {
  let base = url.trim();
  if (base && !base.startsWith("/") && !/^https?:\/\//i.test(base)) base = `http://${base}`;
  if (base.startsWith("/") && typeof window !== "undefined") {
    base = new URL(base, window.location.href).toString();
  }
  return base.replace(/\/+$/, "");
}

export function dbUrl(conn: Pick<Connection, "url" | "db">): string {
  return `${serverUrl(conn.url)}/${encodeURIComponent(conn.db.trim())}`;
}

export function authHeaders(creds?: Partial<Credentials>): Record<string, string> {
  const h: Record<string, string> = { Accept: "application/json" };
  if (creds?.token) {
    h.Authorization = `Bearer ${creds.token}`;
  } else if (creds?.username) {
    // btoa only handles Latin-1; encode as UTF-8 first so any password works.
    const raw = new TextEncoder().encode(`${creds.username}:${creds.password ?? ""}`);
    h.Authorization = `Basic ${btoa(String.fromCharCode(...raw))}`;
  }
  return h;
}

/** The whole body as text, calling `onData` for each piece that arrives. */
async function readText(res: Response, onData: () => void): Promise<string> {
  if (!res.body) return res.text();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    onData();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
  }
}

/** fetch + CouchDB error handling. `notFound` customizes the 404 message; `onData` hears about each piece of the answer. */
export async function couchFetch<T>(
  url: string,
  init: RequestInit & { creds?: Partial<Credentials>; notFound?: string; onData?: () => void } = {},
): Promise<T> {
  const { creds, notFound, onData, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      headers: { ...authHeaders(creds), ...(rest.body ? { "Content-Type": "application/json" } : {}), ...headers },
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new CouchError(
      "Could not reach CouchDB. Check the URL, that the server is on this network, and that CORS is enabled.",
    );
  }
  if (!res.ok) {
    let reason = res.statusText;
    try {
      const body = (await res.json()) as { reason?: string; error?: string };
      reason = body.reason ?? body.error ?? reason;
    } catch {
      /* non-JSON error body */
    }
    if (res.status === 401) {
      reason = creds?.token ? "The database didn't accept your sign-in." : "CouchDB rejected the username or password.";
    }
    if (res.status === 404 && notFound) reason = notFound;
    throw new CouchError(reason, res.status);
  }
  try {
    return (onData ? JSON.parse(await readText(res, onData)) : await res.json()) as T;
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new CouchError("That address answered, but it isn't a CouchDB server. Check the URL.");
  }
}

export interface DbInfo {
  db_name: string;
  doc_count: number;
  update_seq: string | number;
}

const missingDb = (db: string) => `Database "${db}" does not exist on this server.`;

export const getDbInfo = (conn: Connection, signal?: AbortSignal) =>
  couchFetch<DbInfo>(dbUrl(conn), { creds: conn, signal, notFound: missingDb(conn.db) });

/**
 * Reads the changes feed. With no `since` this returns every live document
 * (one round trip instead of _all_docs + a separate seq lookup). With
 * `longpoll` the request is held open until something changes or the
 * timeout elapses, which is how the dashboard stays live. Wi-Fi can drop
 * without closing the connection, so after `giveUpMs` with nothing arriving
 * the request fails with a QuietError instead of looking live forever. A big
 * answer on slow Wi-Fi is fine: every piece of it restarts the wait.
 */
export async function getChanges(
  conn: Connection,
  opts: { since?: string | number; longpoll?: boolean; timeoutMs?: number; giveUpMs?: number; signal?: AbortSignal } = {},
): Promise<ChangesResponse> {
  const params = new URLSearchParams({ include_docs: "true", style: "main_only" });
  if (opts.since !== undefined) params.set("since", String(opts.since));
  if (opts.longpoll) {
    params.set("feed", "longpoll");
    params.set("timeout", String(opts.timeoutMs ?? 25_000));
  }
  const stop = new AbortController();
  const cancel = () => stop.abort();
  if (opts.signal?.aborted) cancel();
  opts.signal?.addEventListener("abort", cancel);
  let quiet = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = () => {
    clearTimeout(timer);
    if (!opts.giveUpMs) return;
    timer = setTimeout(() => {
      quiet = true;
      cancel();
    }, opts.giveUpMs);
  };
  wait();
  try {
    return await couchFetch<ChangesResponse>(`${dbUrl(conn)}/_changes?${params}`, {
      creds: conn,
      signal: stop.signal,
      onData: wait,
      notFound: missingDb(conn.db),
    });
  } catch (err) {
    if (quiet && !opts.signal?.aborted) throw new QuietError();
    throw err;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", cancel);
  }
}

/**
 * Creates or updates a document. CouchDB answers 409 when the id already
 * exists. Only CouchDB's own `{ok: true, id}` for this document counts as
 * saved: a Wi-Fi sign-in page or proxy can answer 200 with other JSON, and
 * the outbox would otherwise drop a report that never arrived.
 */
export async function putDoc(conn: Connection, doc: { _id: string }, signal?: AbortSignal) {
  const res = await couchFetch<{ ok?: unknown; id?: unknown; rev?: unknown }>(`${dbUrl(conn)}/${encodeURIComponent(doc._id)}`, {
    method: "PUT",
    signal,
    body: JSON.stringify(doc),
    creds: conn,
    notFound: missingDb(conn.db),
  });
  if (res?.ok !== true || res.id !== doc._id || typeof res.rev !== "string") {
    throw new CouchError("The server answered, but didn't confirm it saved this. It'll be sent again.");
  }
  return { ok: true as const, id: res.id, rev: res.rev };
}

/** Reads a document, or null when it doesn't exist yet. */
export async function getDoc<T extends object = Record<string, unknown>>(conn: Connection, id: string): Promise<(T & { _id: string; _rev: string }) | null> {
  try {
    return await couchFetch<T & { _id: string; _rev: string }>(`${dbUrl(conn)}/${encodeURIComponent(id)}`, { creds: conn });
  } catch (err) {
    if ((err as CouchError).status === 404) return null;
    throw err;
  }
}

/**
 * Writes `patch` over the newest version of a document (creating it if
 * needed), re-reading and trying again if someone else saved it in between.
 */
export async function upsertDoc(
  conn: Connection,
  id: string,
  change: Record<string, unknown> | ((current: Record<string, unknown> | null) => Record<string, unknown>),
) {
  for (let attempt = 0; ; attempt++) {
    const cur = await getDoc(conn, id);
    // A function is worked out again from each fresh read, so a list someone else just added to keeps their entry.
    const patch = typeof change === "function" ? change(cur) : change;
    if ("_rev" in patch && (!cur || patch._rev !== cur._rev)) throw new CouchError("Report changed. Review the latest values and try again.", 409);
    try {
      return await putDoc(conn, { ...(cur ?? {}), ...patch, _id: id, ...(cur ? { _rev: cur._rev } : {}) });
    } catch (err) {
      if ((err as CouchError).status !== 409 || attempt >= 2) throw err;
    }
  }
}

const str = (v: unknown, fallback: string) =>
  v === undefined || v === null ? fallback : String(v).trim() || fallback;

/** "09068" → "9068", so one team's reports group together; anything but plain digits is kept. */
export const canonicalNumber = (s: string) => (/^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, "") : s);

/**
 * Turns a CouchDB document into a match report, or null when the document is
 * not one (design docs, pit reports, schedules, …). Field defaults match the
 * tablet's loadAllMatchesLocally().
 */
export function toMatchReport(doc: Record<string, unknown> | undefined): MatchReport | null {
  if (!doc) return null;
  const id = String(doc._id ?? "");
  if (id.startsWith("_design/")) return null;
  if (doc.type !== undefined && doc.type !== "match") return null;
  if (doc.robotNumber === undefined || doc.matchNumber === undefined) return null;
  const ts = Number(doc.timestamp);
  // Older reports put defense in `special`; it's its own field now, and not a problem.
  const legacyDefense = doc.special === "Played Heavy Defense";
  return {
    ...metadata(doc),
    ...((doc.defense === true || legacyDefense) && { defense: true }),
    id,
    matchNumber: canonicalNumber(str(doc.matchNumber, "N/A")),
    scouterName: str(doc.scouterName, "Unknown"),
    scoutingTeam: str(doc.scoutingTeam, "Unknown"),
    robotNumber: canonicalNumber(str(doc.robotNumber, "Unknown")),
    autoPerformance: str(doc.autoPerformance, "0"),
    pointScoring: str(doc.pointScoring, "0"),
    special: legacyDefense ? NORMAL_STATUS : str(doc.special, "None"),
    text: doc.text === undefined || doc.text === null ? "" : String(doc.text),
    timestamp: Number.isFinite(ts) ? ts : 0,
  };
}

/** Applies a batch of change rows to an id → report map, returning a new map. */
export function applyChanges(
  current: ReadonlyMap<string, MatchReport>,
  rows: ChangeRow[],
): Map<string, MatchReport> {
  const next = new Map(current);
  for (const row of rows) {
    const report = row.deleted ? null : toMatchReport(row.doc);
    if (report) next.set(row.id, report);
    else next.delete(row.id);
  }
  return next;
}
