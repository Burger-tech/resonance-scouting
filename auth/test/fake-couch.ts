/**
 * Just enough of CouchDB's HTTP API, in memory, to exercise the Worker:
 * documents with revisions, databases, _security, equality-only Mango _find,
 * _all_docs by keys, deletes through _bulk_docs,
 * a since-based _changes feed (documents written through PUT or write()),
 * and POST /_session password checks against _users.
 */
type Doc = Record<string, unknown> & { _id: string; _rev: string };

interface Db {
  docs: Map<string, Doc>;
  security: unknown;
  /** Update sequence: each write gets the next number. */
  seq: number;
  seqs: Map<string, number>;
}

export class FakeCouch {
  readonly dbs = new Map<string, Db>();
  constructor(
    readonly url = "https://couch.test",
    readonly admin = { user: "admin", password: "admin-pass" },
  ) {
    this.createDb("_users");
  }

  createDb(name: string): void {
    this.dbs.set(name, { docs: new Map(), security: { admins: { names: [], roles: [] }, members: { names: [], roles: ["_admin"] } }, seq: 0, seqs: new Map() });
  }

  /** Stores a document as a client's write would, so it shows up in _changes. */
  write(db: string, doc: Record<string, unknown> & { _id: string }): void {
    const d = this.dbs.get(db)!;
    const current = d.docs.get(doc._id);
    const n = current ? Number(current._rev.split("-")[0]) + 1 : 1;
    d.docs.set(doc._id, { ...doc, _rev: `${n}-w` } as Doc);
    d.seqs.set(doc._id, ++d.seq);
  }

  doc<T = Record<string, unknown>>(db: string, id: string): T | undefined {
    return this.dbs.get(db)?.docs.get(id) as T | undefined;
  }

  handles(url: string): boolean {
    return url.startsWith(this.url);
  }

  async fetch(input: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(input);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);

    if (parts[0] === "_session" && method === "POST") {
      const user = this.doc<{ password?: string }>("_users", `org.couchdb.user:${String(body?.name)}`);
      return user?.password !== undefined && user.password === body?.password
        ? res(200, { ok: true, name: body?.name })
        : res(401, { error: "unauthorized" });
    }

    const expected = `Basic ${btoa(`${this.admin.user}:${this.admin.password}`)}`;
    const authz = headers.get("Authorization") ?? "";
    // Bearer tokens act as their `_couchdb.roles` (signatures aren't checked here; the e2e run does that).
    let roles: string[] | null = null;
    if (authz.startsWith("Bearer ")) {
      try {
        const payload = JSON.parse(atob(authz.slice(7).split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
        roles = (payload["_couchdb.roles"] as string[] | undefined) ?? [];
      } catch {
        return res(401, { error: "unauthorized" });
      }
    } else if (authz !== expected) return res(401, { error: "unauthorized" });

    const [dbName, id, ...rest] = parts;
    if (roles) {
      const members = ((this.dbs.get(dbName ?? "")?.security as { members?: { roles?: string[] } } | undefined)?.members?.roles) ?? [];
      if (!dbName || !id || id.startsWith("_") || !roles.some((r) => members.includes(r))) return res(403, { error: "forbidden" });
    }
    // The agent guard's validate_doc_update, run for real (the server admin is "_admin").
    if ((method === "PUT" || method === "DELETE") && dbName && id && !id.startsWith("_")) {
      const guard = this.doc<{ validate_doc_update?: string }>(dbName, "_design/agent-guard");
      if (guard?.validate_doc_update) {
        const validate = new Function(`return (${guard.validate_doc_update});`)() as (n: unknown, o: unknown, u: unknown) => void;
        const old = this.dbs.get(dbName)?.docs.get(id) ?? null;
        try {
          validate(method === "DELETE" ? { _id: id, _deleted: true } : { ...(body ?? {}), _id: id }, old, { roles: roles ?? ["_admin"] });
        } catch (e) {
          const forbidden = (e as { forbidden?: string }).forbidden;
          if (!forbidden) throw e;
          return res(403, { error: "forbidden", reason: forbidden });
        }
      }
    }
    if (!dbName) return res(200, { couchdb: "Welcome" });
    const db = this.dbs.get(dbName);

    if (!id) {
      if (method === "PUT") {
        if (db) return res(412, { error: "file_exists" });
        this.createDb(dbName);
        return res(201, { ok: true });
      }
      if (method === "DELETE") {
        if (!db) return res(404, { error: "not_found" });
        this.dbs.delete(dbName);
        return res(200, { ok: true });
      }
      return db ? res(200, { db_name: dbName, doc_count: db.docs.size }) : res(404, { error: "not_found" });
    }
    if (!db) return res(404, { error: "not_found", reason: "Database does not exist." });

    if (id === "_security") {
      if (method === "PUT") db.security = body;
      return res(200, method === "PUT" ? { ok: true } : db.security);
    }
    if (id === "_all_docs" && method === "GET") {
      const start = JSON.parse(url.searchParams.get("startkey") ?? '""') as string;
      const end = JSON.parse(url.searchParams.get("endkey") ?? '"\ufff0"') as string;
      const rows = [...db.docs.values()]
        .filter((d) => d._id >= start && d._id <= end)
        .sort((a, b) => a._id.localeCompare(b._id))
        .map((d) => ({ id: d._id, key: d._id, value: { rev: d._rev }, doc: d }));
      return res(200, { rows });
    }
    if (id === "_all_docs" && method === "POST") {
      const keys = (body?.keys ?? []) as string[];
      const rows = keys.map((k) => {
        const d = db.docs.get(k);
        return d ? { id: k, key: k, value: { rev: d._rev } } : { key: k, error: "not_found" };
      });
      return res(200, { rows });
    }
    if (id === "_bulk_docs" && method === "POST") {
      const docs = (body?.docs ?? []) as (Doc & { _deleted?: boolean })[];
      return res(201, docs.map((d) => {
        const cur = db.docs.get(d._id);
        if (!d._deleted) return { id: d._id, error: "not_implemented" };
        if (!cur || cur._rev !== d._rev) return { id: d._id, error: "conflict", reason: "Document update conflict." };
        db.docs.delete(d._id);
        return { ok: true, id: d._id, rev: `${Number(cur._rev.split("-")[0]) + 1}-deleted` };
      }));
    }
    if (id === "_changes" && method === "GET") {
      const since = url.searchParams.get("since") ?? "0";
      if (since === "now") return res(200, { results: [], last_seq: String(db.seq) });
      const from = Number(since);
      const results = [...db.seqs.entries()]
        .filter(([, n]) => n > from)
        .sort((a, b) => a[1] - b[1])
        .map(([docId, n]) => ({ id: docId, seq: String(n), ...(url.searchParams.get("include_docs") === "true" ? { doc: db.docs.get(docId) } : {}) }));
      return res(200, { results, last_seq: String(db.seq) });
    }
    if (id === "_find" && method === "POST") {
      const selector = (body?.selector ?? {}) as Record<string, unknown>;
      const docs = [...db.docs.values()].filter((d) =>
        Object.entries(selector).every(([path, want]) => get(d, path) === want),
      );
      return res(200, { docs: docs.slice(0, Number(body?.limit ?? 25)) });
    }
    if (rest.length) return res(404, { error: "not_found" });

    const current = db.docs.get(id);
    if (method === "GET") return current ? res(200, current) : res(404, { error: "not_found", reason: "missing" });
    if (method === "PUT") {
      const rev = body?._rev;
      if (current ? rev !== current._rev : rev !== undefined) return res(409, { error: "conflict" });
      const n = current ? Number(current._rev.split("-")[0]) + 1 : 1;
      const doc = { ...body, _id: id, _rev: `${n}-${Math.random().toString(16).slice(2, 10)}` } as Doc;
      db.docs.set(id, doc);
      db.seqs.set(id, ++db.seq);
      return res(201, { ok: true, id, rev: doc._rev });
    }
    if (method === "DELETE") {
      if (!current) return res(404, { error: "not_found" });
      if (url.searchParams.get("rev") !== current._rev) return res(409, { error: "conflict" });
      db.docs.delete(id);
      return res(200, { ok: true });
    }
    return res(405, { error: "method_not_allowed" });
  }
}

function get(doc: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), doc);
}

const res = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
