import { beforeEach, describe, expect, it, vi } from "vitest";
import { cached, clearMemoryCache, peek, put } from "./cache";

function fakeStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe("cache", () => {
  beforeEach(() => clearMemoryCache());

  it("serves a value until the TTL runs out, then loads again", async () => {
    let now = 1_000;
    const storage = fakeStorage();
    const opts = { ttlMs: 600_000, now: () => now, storage };
    const load = vi.fn(async () => ({ n: load.mock.calls.length }));
    expect(await cached("k", load, opts)).toEqual({ n: 1 });
    now += 599_999;
    expect(await cached("k", load, opts)).toEqual({ n: 1 });
    expect(load).toHaveBeenCalledTimes(1);
    now += 1;
    expect(await cached("k", load, opts)).toEqual({ n: 2 });
  });

  it("keeps a timestamped copy in storage that survives a reload", async () => {
    const storage = fakeStorage();
    put("teams", [1, 2], { ttlMs: 60_000, now: () => 5_000, storage });
    expect(JSON.parse(storage.data.get("resonance.cache.teams")!)).toEqual({ at: 5_000, value: [1, 2] });
    clearMemoryCache();
    expect(peek("teams", { ttlMs: 60_000, now: () => 64_999, storage })).toEqual([1, 2]);
    clearMemoryCache();
    expect(peek("teams", { ttlMs: 60_000, now: () => 65_000, storage })).toBeUndefined();
    expect(storage.data.has("resonance.cache.teams")).toBe(false);
  });

  it("ignores broken storage entries", () => {
    const storage = fakeStorage();
    storage.setItem("resonance.cache.x", "{not json");
    expect(peek("x", { ttlMs: 1_000, storage })).toBeUndefined();
    storage.setItem("resonance.cache.y", JSON.stringify({ value: 3 }));
    expect(peek("y", { ttlMs: 1_000, storage })).toBeUndefined();
  });

  it("shares one request between callers and doesn't cache failures", async () => {
    const opts = { ttlMs: 60_000, storage: null };
    let calls = 0;
    const failing = () => {
      calls++;
      return Promise.reject(new Error("down"));
    };
    await expect(Promise.all([cached("f", failing, opts), cached("f", failing, opts)])).rejects.toThrow("down");
    expect(calls).toBe(1);
    expect(await cached("f", async () => "up", opts)).toBe("up");
  });

  it("works when storage throws", async () => {
    const storage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {},
    };
    expect(await cached("s", async () => 7, { ttlMs: 1_000, storage })).toBe(7);
    expect(peek("s", { ttlMs: 1_000, storage })).toBe(7);
  });
});
