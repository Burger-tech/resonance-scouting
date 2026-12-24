/**
 * "Taken" marks from alliance selection. Venue Wi-Fi drops just when they're
 * made, so each one is kept in this browser first and sent when the database
 * can be reached, like scouting reports (useOutbox). A mark is one field on a
 * team's `pick-` document, so sending it late leaves the rest of it alone.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import type { KeyValueStore } from "./scout";
import type { WriteTarget } from "./useOutbox";

const markSchema = z.object({
  id: z.string(),
  /** The database it belongs to (WriteTarget.key). */
  target: z.string(),
  event: z.string(),
  team: z.string(),
  selected: z.boolean(),
  /** What the team was before the marks waiting here. */
  was: z.boolean(),
  /** A write went out for this or the mark before it, so the database may already have it. */
  tried: z.boolean(),
});
export type Mark = z.infer<typeof markSchema>;

export const MARKS_KEY = "resonance.marks";
const RETRY_MS = 10_000;
/** A request can hang on bad Wi-Fi; after this it's tried again. */
const STALLED_MS = 15_000;
/** How long a sent mark stays on screen by itself, while the database sends it back. */
const HOLD_MS = 4000;

export function loadMarks(store: KeyValueStore): Mark[] {
  try {
    const parsed = JSON.parse(store.getItem(MARKS_KEY) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.flatMap((m) => markSchema.safeParse(m).data ?? []) : [];
  } catch {
    return [];
  }
}

const sameTeam = (a: Omit<Mark, "id" | "tried" | "was" | "selected">, b: Mark) => a.target === b.target && a.event === b.event && a.team === b.team;

/**
 * Adds a mark, replacing the team's waiting one. A mark that's undone before
 * any of it was sent leaves nothing to send: sending "not taken" anyway could
 * wipe out a mark a teammate made in the meantime.
 */
export function addMark(marks: Mark[], mark: Omit<Mark, "tried">): Mark[] {
  const old = marks.find((m) => sameTeam(mark, m));
  const rest = marks.filter((m) => m !== old);
  const next = { ...mark, was: old?.was ?? mark.was, tried: old?.tried ?? false };
  return !next.tried && next.selected === next.was ? rest : [...rest, next];
}

/**
 * Records that a write for `mark` is going out. If it was undone at that very
 * moment the queue no longer has the team, so the undo is put back to follow it.
 */
export function markTried(marks: Mark[], mark: Mark): Mark[] {
  return marks.some((m) => sameTeam(mark, m))
    ? marks.map((m) => (sameTeam(mark, m) ? { ...m, tried: true } : m))
    : [...marks, { ...mark, id: mark.id + "-undo", selected: mark.was, tried: true }];
}

const browserStore: KeyValueStore = {
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
};
const locked = <T,>(name: string, run: () => T | Promise<T>): Promise<T> =>
  navigator.locks ? (navigator.locks.request(name, run) as Promise<T>) : Promise.resolve().then(run);

export interface Marks {
  /** Marks to show over the database's, oldest first: waiting ones, and ones just sent. */
  shown: Pick<Mark, "event" | "team" | "selected">[];
  waiting: number;
  /** Why the last try to send failed. */
  error: string | null;
  /** This browser's storage is full or blocked, so waiting marks are lost if the page closes. */
  unsaved: boolean;
  /** Keeps the mark on this device and sends it when it can. `was` is what's on screen now. */
  mark: (event: string, team: string, selected: boolean, was: boolean) => void;
}

/** `live`: the database is answering, so waiting marks are worth sending now. */
export function useMarks(target: WriteTarget | null, live: boolean, store: KeyValueStore = browserStore): Marks {
  const [marks, setMarks] = useState(() => loadMarks(store));
  const [sent, setSent] = useState<Mark[]>([]);
  const [error, setError] = useState<string | null>(null);
  // The marks themselves while storage is full or blocked: they can still be sent from this page.
  const memory = useRef<Mark[]>(undefined);
  const [unsaved, setUnsaved] = useState(false);
  const targetRef = useRef(target);
  targetRef.current = target;
  const running = useRef(false);
  const again = useRef(false);

  const update = useCallback(
    (change: (marks: Mark[]) => Mark[]) =>
      locked(MARKS_KEY, () => {
        const next = change(memory.current ?? loadMarks(store));
        try {
          store.setItem(MARKS_KEY, JSON.stringify(next));
          memory.current = undefined;
        } catch {
          memory.current = next;
        }
        setUnsaved(!!memory.current);
        setMarks(next);
      }),
    [store],
  );

  useEffect(() => {
    if (!live || !sent.length) return undefined;
    // Only while connected: until the feed is back, nothing else shows these were taken.
    const timer = setTimeout(() => setSent([]), HOLD_MS);
    return () => clearTimeout(timer);
  }, [live, sent]);

  useEffect(() => {
    const refresh = (e: StorageEvent) => (e.key === MARKS_KEY || e.key === null) && !memory.current && setMarks(loadMarks(store));
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [store]);

  const flush = useCallback(async () => {
    again.current = true;
    if (running.current) return;
    running.current = true;
    try {
      // One tab sends at a time, or an older mark could land after the one that replaced it.
      await locked(MARKS_KEY + ".send", async () => {
        while (again.current) {
          again.current = false;
          for (;;) {
            const t = targetRef.current;
            if (!t) break;
            // Any mark just made is in the queue before it's read.
            await update((all) => all);
            const now = () => memory.current ?? loadMarks(store);
            const m = now().find((x) => x.target === t.key);
            if (!m) break;
            const sent = await sendMark(t, m, () => {
              // Undone or replaced while the document was being read: nothing has gone out, so leave it.
              if (!now().some((x) => x.id === m.id)) return false;
              void update((all) => markTried(all, m));
              return true;
            });
            if (!sent) continue;
            setSent((s) => [...s.filter((x) => !sameTeam(m, x)), m]);
            await update((all) => all.filter((x) => x.id !== m.id));
            setError(null);
          }
        }
      });
    } catch (e) {
      setError((e as Error).message || "Can't reach the database right now.");
    } finally {
      running.current = false;
    }
  }, [store, update]);

  const key = target?.key;
  const mine = useMemo(() => marks.filter((m) => m.target === key), [marks, key]);
  const waiting = mine.length > 0;
  useEffect(() => {
    if (!waiting) return undefined;
    const retry = () => void flush();
    retry();
    const timer = setInterval(retry, RETRY_MS);
    window.addEventListener("online", retry);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", retry);
    };
  }, [key, waiting, live, flush]);

  return {
    shown: useMemo(() => [...sent.filter((m) => m.target === key), ...mine], [sent, mine, key]),
    waiting: mine.length,
    error: waiting ? error : null,
    unsaved: unsaved && waiting,
    mark: (event, team, selected, was) => {
      const t = targetRef.current;
      if (!t) return;
      const id = Math.random().toString(36).slice(2);
      void update((all) => addMark(all, { id, target: t.key, event, team, selected, was })).then(flush);
    },
  };
}

/**
 * Sends one mark, giving up on a request that hangs. `start` is asked right
 * before each write, and can call it off: then this answers false.
 */
async function sendMark(t: WriteTarget, m: Mark, start: () => boolean): Promise<boolean> {
  let stalled = false;
  let off = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      stalled = true;
      reject(new Error("Can't reach the database right now."));
    }, STALLED_MS);
  });
  try {
    await Promise.race([
      t.upsert(`pick-${m.event || "unassigned"}-${m.team}`, () => {
        // The hung request got going again after a newer mark may have been sent: it mustn't overwrite that.
        if (stalled) throw new Error("Replaced by a later try.");
        off = !start();
        if (off) throw new Error("Undone.");
        return { type: "pick", team: m.team, event: m.event, selected: m.selected };
      }),
      timeout,
    ]);
    return true;
  } catch (e) {
    if (off) return false;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
