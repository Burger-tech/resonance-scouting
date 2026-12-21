/**
 * A small two-level cache for data from other sites (Statbotics, The Blue
 * Alliance): a Map in memory, backed by localStorage with the time it was
 * fetched, so a reload or a second tab doesn't fetch again within the TTL.
 *
 * Only cache compact, already-parsed values: localStorage holds about 5 MB.
 */

interface Entry<T> {
  at: number;
  value: T;
}

export interface CacheOptions {
  ttlMs: number;
  now?: () => number;
  /** localStorage by default; null keeps it in memory only. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

const PREFIX = "resonance.cache.";
const memory = new Map<string, Entry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

const defaultStorage = () => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

/** The cached value for `key` if it's younger than the TTL. */
export function peek<T>(key: string, opts: CacheOptions): T | undefined {
  const now = (opts.now ?? Date.now)();
  const hit = memory.get(key) as Entry<T> | undefined;
  if (hit && now - hit.at < opts.ttlMs) return hit.value;
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(PREFIX + key);
    if (!raw) return undefined;
    const stored = JSON.parse(raw) as Partial<Entry<T>>;
    if (typeof stored.at !== "number" || !("value" in stored) || now - stored.at >= opts.ttlMs || stored.at > now + 60_000) {
      storage.removeItem(PREFIX + key);
      return undefined;
    }
    memory.set(key, stored as Entry<T>);
    return stored.value as T;
  } catch {
    return undefined;
  }
}

export function put<T>(key: string, value: T, opts: CacheOptions): void {
  const entry = { at: (opts.now ?? Date.now)(), value };
  memory.set(key, entry);
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  try {
    storage?.setItem(PREFIX + key, JSON.stringify(entry));
  } catch {
    /* full or blocked: memory only */
  }
}

/**
 * The cached value, or `load()`'s result (then cached). Callers asking for the
 * same key at once share one request. Failures aren't cached.
 */
export async function cached<T>(key: string, load: () => Promise<T>, opts: CacheOptions): Promise<T> {
  const hit = peek<T>(key, opts);
  if (hit !== undefined) return hit;
  const pending = inflight.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const p = load()
    .then((value) => {
      put(key, value, opts);
      return value;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Forgets everything in memory (tests; localStorage entries expire by themselves). */
export function clearMemoryCache(): void {
  memory.clear();
  inflight.clear();
}
