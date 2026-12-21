import type { Patch } from "./events";
import { useCallback, useEffect, useRef, useState } from "react";
import { OUTBOX_KEY, flushOutbox, loadOutbox, saveOutbox, type KeyValueStore, type OutboxDoc, type OutboxEntry } from "./scout";

/** Where reports scouted on the dashboard are written. */
export interface WriteTarget {
  /** Identifies the database (server + db name); pending reports only ever go back to it. */
  key: string;
  put: (doc: OutboxDoc) => Promise<void>;
  /** Writes `patch` over the current version of a shared document (e.g. team settings). Not queued. */
  upsert: (id: string, patch: Patch) => Promise<void>;
}

export interface Outbox {
  /** Reports for the current target still waiting for the database. */
  pending: OutboxDoc[];
  sending: boolean;
  /** Why the last upload failed, while anything is still pending. */
  error: string | null;
  /** Queues the report and tries to upload it right away. */
  submit: (doc: OutboxDoc) => Promise<"saved" | "queued">;
  retry: () => void;
}

const RETRY_MS = 20_000;

// Resolve storage lazily so private browsing restrictions surface as a save error.
const browserStore: KeyValueStore = {
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
};

export function useOutbox(target: WriteTarget | null, store: KeyValueStore = browserStore): Outbox {
  const [entries, setEntries] = useState(() => loadOutbox(store));
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const targetRef = useRef(target);
  targetRef.current = target;
  const uploading = useRef<string | undefined>(undefined);
  const requested = useRef(false);

  // Never hold a cross-tab lock during network I/O. Merge changes into the
  // latest persisted queue, including reports added while a PUT was in flight.
  const update = useCallback(
    async (change: (current: OutboxEntry[]) => OutboxEntry[]) => {
      const commit = () => {
        const current = loadOutbox(store, true);
        const next = change(current);
        if (next !== current) saveOutbox(store, next);
        setEntries(next);
      };
      if (navigator.locks) await navigator.locks.request(OUTBOX_KEY, commit);
      else commit();
    },
    [store],
  );

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key === OUTBOX_KEY || event.key === null) setEntries(loadOutbox(store));
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [store]);

  const flush = useCallback(async () => {
    requested.current = true;
    if (uploading.current !== undefined) return;
    setSending(true);
    try {
      while (requested.current) {
        requested.current = false;
        const t = targetRef.current;
        if (!t) break;
        uploading.current = t.key;
        try {
          const { sent, error } = await flushOutbox(loadOutbox(store, true), t.key, t.put);
          if (sent.length) {
            const ids = new Set(sent.map((d) => d._id));
            await update((current) => current.filter((e) => e.target !== t.key || !ids.has(e.doc._id)));
          }
          setFailure(error ? { key: t.key, message: (error as Error).message || "Upload failed." } : undefined);
        } catch (error) {
          setFailure({ key: t.key, message: error instanceof Error ? error.message : "Upload failed." });
        }
      }
    } finally {
      uploading.current = undefined;
      setSending(false);
    }
  }, [store, update]);

  const submit = useCallback(
    async (doc: OutboxDoc) => {
      const t = targetRef.current;
      if (!t) throw new Error("Not connected to a database.");
      await update((current) =>
        current.some((e) => e.target === t.key && e.doc._id === doc._id) ? current : [...current, { target: t.key, doc }],
      );
      // The scout can move on as soon as the device has a durable copy.
      void flush();
      return "queued" as const;
    },
    [flush, update],
  );

  const key = target?.key;
  const pending = entries.filter((e) => e.target === key).map((e) => e.doc);
  const waiting = pending.length > 0;
  useEffect(() => {
    if (!waiting) return;
    if (uploading.current !== key) void flush();
    const retry = () => void flush();
    const timer = setInterval(retry, RETRY_MS);
    window.addEventListener("online", retry);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", retry);
    };
  }, [key, waiting, flush]);

  return { pending, sending, error: waiting && failure && failure.key === key ? failure.message : null, submit, retry: flush };
}
