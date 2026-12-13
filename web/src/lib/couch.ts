import type { MatchReport } from "./types";

export interface Connection {
  /** Server root, e.g. http://stands-mini-server:5984 */
  url: string;
  /** Database the tablets sync into. */
  db: string;
  username: string;
  password: string;
}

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

export function dbUrl(conn: Pick<Connection, "url" | "db">): string {
  const base = conn.url.trim().replace(/\/+$/, "");
  return `${base}/${encodeURIComponent(conn.db.trim())}`;
}

function headers(conn: Connection): HeadersInit {
  const h: Record<string, string> = { Accept: "application/json" };
  if (conn.username) {
    h.Authorization = `Basic ${btoa(`${conn.username}:${conn.password}`)}`;
  }
  return h;
}

async function getJson<T>(conn: Connection, url: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { headers: headers(conn), signal });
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
    if (res.status === 401) reason = "CouchDB rejected the username or password.";
    if (res.status === 404) reason = `Database "${conn.db}" does not exist on this server.`;
    throw new CouchError(reason, res.status);
  }
  return (await res.json()) as T;
}

export interface DbInfo {
  db_name: string;
  doc_count: number;
  update_seq: string | number;
}

export const getDbInfo = (conn: Connection, signal?: AbortSignal) =>
  getJson<DbInfo>(conn, dbUrl(conn), signal);

/**
 * Reads the changes feed. With no `since` this returns every live document
 * (one round trip instead of _all_docs + a separate seq lookup). With
 * `longpoll` the request is held open until something changes or the
 * timeout elapses, which is how the dashboard stays live.
 */
export function getChanges(
  conn: Connection,
  opts: { since?: string | number; longpoll?: boolean; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ChangesResponse> {
  const params = new URLSearchParams({ include_docs: "true", style: "main_only" });
  if (opts.since !== undefined) params.set("since", String(opts.since));
  if (opts.longpoll) {
    params.set("feed", "longpoll");
    params.set("timeout", String(opts.timeoutMs ?? 25_000));
  }
  return getJson<ChangesResponse>(conn, `${dbUrl(conn)}/_changes?${params}`, opts.signal);
}

const str = (v: unknown, fallback: string) =>
  v === undefined || v === null ? fallback : String(v).trim() || fallback;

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
  return {
    id,
    matchNumber: str(doc.matchNumber, "N/A"),
    scouterName: str(doc.scouterName, "Unknown"),
    scoutingTeam: str(doc.scoutingTeam, "Unknown"),
    robotNumber: str(doc.robotNumber, "Unknown"),
    autoPerformance: str(doc.autoPerformance, "0"),
    pointScoring: str(doc.pointScoring, "0"),
    special: str(doc.special, "None"),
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
