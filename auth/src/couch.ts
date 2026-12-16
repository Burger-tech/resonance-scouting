import { HttpError } from "./http";
import type { Env } from "./env";

/** Minimal CouchDB client that acts as server admin. */
export class Couch {
  private readonly base: string;
  private readonly auth: string;

  constructor(env: Env) {
    this.base = env.COUCHDB_URL.replace(/\/+$/, "");
    this.auth = `Basic ${btoa(`${env.COUCHDB_ADMIN_USER}:${env.COUCHDB_ADMIN_PASSWORD}`)}`;
  }

  /** `asAdmin` sends the server admin's login; a `bearer` token is sent instead when given. */
  async request(method: string, path: string, body?: unknown, asAdmin = true, bearer?: string): Promise<Response> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    else if (asAdmin) headers.Authorization = this.auth;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    try {
      return await fetch(`${this.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new HttpError(502, "The scouting database is unreachable.", "db_unreachable");
    }
  }

  private async ok<T>(res: Response, what: string): Promise<T> {
    if (res.ok) return (await res.json()) as T;
    const text = await res.text().catch(() => "");
    throw new HttpError(res.status === 409 ? 409 : 502, `CouchDB ${what} failed (${res.status}) ${text.slice(0, 200)}`, "db_error");
  }

  /** GET a document, or null when it doesn't exist. */
  async get<T>(db: string, id: string): Promise<(T & { _id: string; _rev: string }) | null> {
    const res = await this.request("GET", `/${enc(db)}/${enc(id)}`);
    if (res.status === 404) return null;
    return this.ok(res, `get ${db}/${id}`);
  }

  async put<D extends { _id: string }>(db: string, doc: D): Promise<{ rev: string }> {
    return this.ok(await this.request("PUT", `/${enc(db)}/${enc(doc._id)}`, doc), `put ${db}/${doc._id}`);
  }

  /** PUT that returns false instead of throwing when the document already exists. */
  async create<D extends { _id: string }>(db: string, doc: D): Promise<boolean> {
    const res = await this.request("PUT", `/${enc(db)}/${enc(doc._id)}`, doc);
    if (res.status === 409) return false;
    await this.ok(res, `create ${db}/${doc._id}`);
    return true;
  }

  async remove(db: string, id: string): Promise<void> {
    const doc = await this.get(db, id);
    if (!doc) return;
    const res = await this.request("DELETE", `/${enc(db)}/${enc(id)}?rev=${encodeURIComponent(doc._rev)}`);
    if (res.status !== 404) await this.ok(res, `delete ${db}/${id}`);
  }

  /** Read-modify-write with one retry on conflict. */
  async update<T extends object>(db: string, id: string, fn: (doc: T & { _id: string; _rev: string }) => T | null): Promise<T | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const doc = await this.get<T>(db, id);
      if (!doc) return null;
      const next = fn(doc);
      if (!next) return null;
      const res = await this.request("PUT", `/${enc(db)}/${enc(id)}`, { ...next, _id: id, _rev: doc._rev });
      if (res.status === 409) continue;
      await this.ok(res, `update ${db}/${id}`);
      return next;
    }
    throw new HttpError(409, "Someone else changed this at the same time. Try again.", "conflict");
  }

  /** Mango query: every doc matching an equality selector. */
  async find<T>(db: string, selector: Record<string, unknown>): Promise<T[]> {
    const res = await this.ok<{ docs: T[] }>(
      await this.request("POST", `/${enc(db)}/_find`, { selector, limit: 5000 }),
      `find in ${db}`,
    );
    return res.docs;
  }

  /** Deletes these documents (at the revisions given) in one request; says how many went. */
  async bulkDelete(db: string, docs: { _id: string; _rev: string }[]): Promise<number> {
    if (docs.length === 0) return 0;
    const rows = await this.ok<{ ok?: boolean }[]>(
      await this.request("POST", `/${enc(db)}/_bulk_docs`, { docs: docs.map((d) => ({ _id: d._id, _rev: d._rev, _deleted: true })) }),
      `delete in ${db}`,
    );
    return rows.filter((r) => r.ok).length;
  }

  /** Deletes whichever of these ids exist: two requests however many there are. */
  async removeAll(db: string, ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const res = await this.ok<{ rows: { id?: string; value?: { rev: string; deleted?: boolean } }[] }>(
      await this.request("POST", `/${enc(db)}/_all_docs`, { keys: ids }),
      `list ${db}`,
    );
    const live = res.rows.filter((r) => r.id && r.value && !r.value.deleted).map((r) => ({ _id: r.id!, _rev: r.value!.rev }));
    return this.bulkDelete(db, live);
  }

  /** All docs whose id starts with `prefix`. */
  async byPrefix<T>(db: string, prefix: string): Promise<T[]> {
    const q = new URLSearchParams({
      startkey: JSON.stringify(prefix),
      endkey: JSON.stringify(`${prefix}￰`),
      include_docs: "true",
    });
    const res = await this.ok<{ rows: { doc?: T }[] }>(await this.request("GET", `/${enc(db)}/_all_docs?${q}`), `list ${db}`);
    return res.rows.map((r) => r.doc).filter((d): d is T => !!d);
  }

  /** Create a database (no-op if it exists). */
  async ensureDb(db: string): Promise<boolean> {
    const res = await this.request("PUT", `/${enc(db)}`);
    if (res.status === 412) return false;
    await this.ok(res, `create db ${db}`);
    return true;
  }

  async deleteDb(db: string): Promise<void> {
    const res = await this.request("DELETE", `/${enc(db)}`);
    if (res.status !== 404) await this.ok(res, `delete db ${db}`);
  }

  async setSecurity(db: string, security: object): Promise<void> {
    await this.ok(await this.request("PUT", `/${enc(db)}/_security`, security), `security ${db}`);
  }

  /** Checks a password against _users without admin rights. */
  async checkPassword(name: string, password: string): Promise<"ok" | "bad" | "locked"> {
    const res = await this.request("POST", "/_session", { name, password }, false);
    if (res.ok) return "ok";
    if (res.status === 403) return "locked";
    return "bad";
  }
}

const enc = (s: string) => encodeURIComponent(s);
