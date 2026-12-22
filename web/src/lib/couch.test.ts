import { afterEach, describe, expect, it, vi } from "vitest";
import { applyChanges, dbUrl, getChanges, getDbInfo, putDoc, QuietError, toMatchReport, upsertDoc } from "./couch";

const tabletDoc = {
  _id: "12_2026-03-01_10-15_Avery",
  _rev: "1-abc",
  matchNumber: "12",
  scouterName: "Avery",
  scoutingTeam: "9068",
  robotNumber: "254",
  autoPerformance: "4",
  pointScoring: "5",
  special: "None / Normal Operation",
  text: "Quick climb",
  timestamp: 1_740_000_000_000,
};

describe("toMatchReport", () => {
  it("reads a document in the tablet's JSON shape", () => {
    expect(toMatchReport(tabletDoc)).toMatchObject({
      id: tabletDoc._id,
      matchNumber: "12",
      robotNumber: "254",
      autoPerformance: "4",
      pointScoring: "5",
      timestamp: 1_740_000_000_000,
    });
  });

  it("accepts numeric fields and fills tablet defaults", () => {
    const r = toMatchReport({ _id: "a", matchNumber: 3, robotNumber: 1678, autoPerformance: 2 });
    expect(r).toMatchObject({ matchNumber: "3", robotNumber: "1678", autoPerformance: "2", pointScoring: "0", special: "None", text: "", timestamp: 0 });
  });

  it("drops leading zeros from numeric team and match numbers, so 09068 counts as 9068", () => {
    const r = toMatchReport({ ...tabletDoc, robotNumber: "09068", matchNumber: "007" });
    expect(r).toMatchObject({ robotNumber: "9068", matchNumber: "7" });
    // Anything that isn't plain digits is left alone.
    expect(toMatchReport({ ...tabletDoc, matchNumber: "QF1", robotNumber: "frc254" })).toMatchObject({ matchNumber: "QF1", robotNumber: "frc254" });
    expect(toMatchReport({ ...tabletDoc, robotNumber: "0", matchNumber: "000" })).toMatchObject({ robotNumber: "0", matchNumber: "0" });
  });

  it("skips design docs, other doc types and unrelated docs", () => {
    expect(toMatchReport({ ...tabletDoc, _id: "_design/views" })).toBeNull();
    expect(toMatchReport({ ...tabletDoc, type: "pit" })).toBeNull();
    expect(toMatchReport({ ...tabletDoc, type: "match" })).not.toBeNull();
    expect(toMatchReport({ _id: "registry", rows: [] })).toBeNull();
    expect(toMatchReport(undefined)).toBeNull();
  });
});

describe("applyChanges", () => {
  it("adds, updates and removes reports", () => {
    let docs = applyChanges(new Map(), [
      { id: "a", seq: 1, doc: { ...tabletDoc, _id: "a" } },
      { id: "b", seq: 2, doc: { ...tabletDoc, _id: "b", robotNumber: "1" } },
      { id: "_design/x", seq: 3, doc: { _id: "_design/x" } },
    ]);
    expect([...docs.keys()]).toEqual(["a", "b"]);
    docs = applyChanges(docs, [
      { id: "a", seq: 4, doc: { ...tabletDoc, _id: "a", pointScoring: "1" } },
      { id: "b", seq: 5, deleted: true },
    ]);
    expect([...docs.keys()]).toEqual(["a"]);
    expect(docs.get("a")!.pointScoring).toBe("1");
  });
});

describe("HTTP", () => {
  afterEach(() => vi.unstubAllGlobals());
  const conn = { url: "http://stands:5984/", db: "scouting", username: "scout", password: "pw" };

  it("builds database URLs", () => {
    expect(dbUrl(conn)).toBe("http://stands:5984/scouting");
    expect(dbUrl({ url: "http://x", db: "a/b" })).toBe("http://x/a%2Fb");
  });

  it("requests the changes feed with docs and basic auth", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ results: [], last_seq: "9-x" })));
    vi.stubGlobal("fetch", fetchMock);
    const res = await getChanges(conn, { since: "5-x", longpoll: true, timeoutMs: 1000 });
    expect(res.last_seq).toBe("9-x");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.pathname).toBe("/scouting/_changes");
    expect(u.searchParams.get("include_docs")).toBe("true");
    expect(u.searchParams.get("feed")).toBe("longpoll");
    expect(u.searchParams.get("since")).toBe("5-x");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa("scout:pw")}`);
  });

  it("gives up on a feed that goes quiet, but not when it's closed on purpose", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))),
      ),
    );
    await expect(getChanges(conn, { since: "5-x", longpoll: true, giveUpMs: 10 })).rejects.toBeInstanceOf(QuietError);
    const closed = new AbortController();
    const waiting = getChanges(conn, { since: "5-x", longpoll: true, giveUpMs: 1000, signal: closed.signal });
    closed.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  });

  it("waits out a slow answer as long as some of it keeps arriving", async () => {
    const parts = ['{"results":[', '{"id":"a","seq":1}', "],", '"last_seq":', '"9-é"}'].map((s) => new TextEncoder().encode(s));
    vi.stubGlobal("fetch", async () => {
      const body = new ReadableStream({
        async pull(c) {
          await new Promise((r) => setTimeout(r, 30));
          const next = parts.shift();
          if (next) c.enqueue(next);
          else c.close();
        },
      });
      return new Response(body);
    });
    await expect(getChanges(conn, { since: "5-x", longpoll: true, giveUpMs: 100 })).resolves.toMatchObject({ last_seq: "9-é" });
  });

  it("turns HTTP failures into readable errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })));
    await expect(getDbInfo(conn)).rejects.toThrow('Database "scouting" does not exist');
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    await expect(getDbInfo(conn)).rejects.toThrow("username or password");
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(getDbInfo(conn)).rejects.toThrow("CORS");
  });
});

describe("couchFetch", () => {
  it("explains a page that answers with something other than CouchDB", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response("<!doctype html><html></html>", { status: 200 })) as typeof fetch;
    try {
      await expect(getDbInfo({ url: "http://x", db: "scouting", username: "", password: "" })).rejects.toThrow(/isn't a CouchDB server/);
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe("putDoc", () => {
  afterEach(() => vi.unstubAllGlobals());
  const conn = { url: "https://couch.example", db: "scouting", username: "", password: "" };

  it("only counts CouchDB's own confirmation as saved", async () => {
    const answer = (body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body))));
    answer({ ok: true, id: "m-1", rev: "1-a" });
    await expect(putDoc(conn as never, { _id: "m-1" })).resolves.toEqual({ ok: true, id: "m-1", rev: "1-a" });
    // A captive portal or proxy answering 200 with some other JSON: not saved, so the outbox keeps it.
    for (const body of [{ ok: false }, {}, { ok: true, id: "other", rev: "1-a" }, { status: "ok" }]) {
      answer(body);
      await expect(putDoc(conn as never, { _id: "m-1" })).rejects.toThrow("didn't confirm");
    }
  });
});

describe("upsertDoc", () => {
  afterEach(() => vi.unstubAllGlobals());
  const conn = { url: "https://couch.example", db: "scouting", username: "", password: "" };

  it("works a list change out again from the newest version, keeping another coordinator's addition", async () => {
    // Someone else adds shift B between this browser's read and its write.
    const versions = [
      { _id: "event-x", _rev: "1-a", shifts: ["A"] },
      { _id: "event-x", _rev: "2-b", shifts: ["A", "B"] },
    ];
    let reads = 0;
    const puts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit = {}) => {
        if (init.method === "PUT") {
          const doc = JSON.parse(String(init.body));
          puts.push(doc);
          return doc._rev === "1-a" ? new Response(JSON.stringify({ error: "conflict" }), { status: 409 }) : Response.json({ ok: true, id: doc._id, rev: "3-c" });
        }
        return Response.json(versions[Math.min(reads++, 1)]);
      }),
    );
    await upsertDoc(conn as never, "event-x", (cur) => ({ shifts: [...((cur?.shifts as string[]) ?? []), "C"] }));
    expect(puts.at(-1)).toMatchObject({ _rev: "2-b", shifts: ["A", "B", "C"] });
  });
});
