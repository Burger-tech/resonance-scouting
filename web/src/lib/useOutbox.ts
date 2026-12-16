import { useCallback, useEffect, useRef, useState } from "react";
import { flushOutbox, loadOutbox, saveOutbox, type KeyValueStore, type OutboxDoc, type OutboxEntry } from "./scout";

/** Where reports scouted on the dashboard are written. */
export interface WriteTarget {
  /** Identifies the database (server + db name); pending reports only ever go back to it. */
  key: string;
  put: (doc: OutboxDoc) => Promise<void>;
  /** Writes `patch` over the current version of a shared document (e.g. team settings). Not queued. */
  upsert: (id: string, patch: Record<string, unknown>) => Promise<void>;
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

const memory = (): KeyValueStore => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
};
const browserStore = (): KeyValueStore => (typeof localStorage !== "undefined" ? localStorage : memory());

export function useOutbox(target: WriteTarget | null, store: KeyValueStore = browserStore()): Outbox {
  const storeRef = useRef(store);
  const [entries, setEntries] = useState<OutboxEntry[]>(() => loadOutbox(storeRef.current));
  const entriesRef = useRef(entries);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const inFlight = useRef<Promise<void> | null>(null);

  const commit = (next: OutboxEntry[]) => {
    saveOutbox(storeRef.current, next);
    entriesRef.current = next;
    setEntries(next);
  };

  const flush = useCallback((): Promise<void> => {
    if (inFlight.current) return inFlight.current;
    const t = targetRef.current;
    if (!t || !entriesRef.current.some((e) => e.target === t.key)) return Promise.resolve();
    setSending(true);
    const run = (async () => {
      try {
        const { sent, error: err } = await flushOutbox(entriesRef.current, t.key, t.put);
        // Entries may have been added while uploading; drop only what was sent.
        const sentIds = new Set(sent.map((d) => d._id));
        commit(entriesRef.current.filter((e) => !(e.target === t.key && sentIds.has(e.doc._id))));
        setError(err ? (err as Error).message || "Upload failed." : null);
      } catch (err) {
        setError(err instanceof Error?err.message:"Upload failed.");
      } finally {
        inFlight.current = null;
        setSending(false);
      }
    })();
    inFlight.current = run;
    return run;
  }, []);

  const submit = useCallback(
    async (doc: OutboxDoc) => {
      const t = targetRef.current;
      if (!t) throw new Error("Not connected to a database.");
      if(!entriesRef.current.some(e=>e.target===t.key&&e.doc._id===doc._id))commit([...entriesRef.current, { target: t.key, doc }]);
      await inFlight.current;
      await flush();
      return entriesRef.current.some((e) => e.doc._id === doc._id) ? "queued" : "saved";
    },
    [flush],
  );

  const key = target?.key ?? null;
  const pendingCount = key ? entries.filter((e) => e.target === key).length : 0;

  // Retry on a timer while anything is waiting, when the browser comes back online, and on reconnect.
  useEffect(() => {
    if (!key || pendingCount === 0) return;
    void flush();
    const timer = setInterval(() => void flush(), RETRY_MS);
    const onOnline = () => void flush();
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", onOnline);
    };
  }, [key, pendingCount > 0, flush]);

  return {
    pending: key ? entries.filter((e) => e.target === key).map((e) => e.doc) : [],
    sending,
    error: pendingCount > 0 ? error : null,
    submit,
    retry: () => void flush(),
  };
}
