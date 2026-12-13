import { useEffect, useRef, useState } from "react";
import { applyChanges, getChanges, type Connection, type CouchError } from "./couch";
import { demoReports } from "./demo";
import type { MatchReport } from "./types";

export type FeedStatus = "unconfigured" | "connecting" | "live" | "reconnecting" | "error" | "demo";

export interface ReportFeed {
  status: FeedStatus;
  reports: MatchReport[];
  loaded: boolean;
  error: string | null;
  /** HTTP status of the last error, when there was one. */
  errorStatus: number | null;
  lastSync: number | null;
}

/**
 * Where reports come from: a CouchDB database, the built-in demo set, or
 * nothing yet. A couch source may supply `getToken` instead of a password;
 * it's called before every request (`force` after the server rejects a token).
 */
export type FeedSource =
  | ({ kind: "couch"; getToken?: (force: boolean) => Promise<string> } & Connection)
  | { kind: "demo" }
  | { kind: "none" };

const RETRY_MS = 5_000;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });

const blank = (status: FeedStatus, loaded: boolean): ReportFeed => ({
  status,
  reports: [],
  loaded,
  error: null,
  errorStatus: null,
  lastSync: null,
});

/**
 * Loads every match report from CouchDB, then follows the changes feed with
 * long-polling so new tablet syncs appear without a refresh. On failure it
 * keeps the last good data on screen and retries.
 */
export function useReports(source: FeedSource): ReportFeed {
  const [feed, setFeed] = useState<ReportFeed>(blank("connecting", false));

  const kind = source.kind;
  const url = source.kind === "couch" ? source.url : "";
  const db = source.kind === "couch" ? source.db : "";
  const username = source.kind === "couch" ? source.username : "";
  const password = source.kind === "couch" ? source.password : "";
  const getToken = source.kind === "couch" ? source.getToken : undefined;
  const tokenRef = useRef(getToken);
  tokenRef.current = getToken;
  const usesToken = !!getToken;

  useEffect(() => {
    if (kind === "demo") {
      setFeed({ ...blank("demo", true), reports: demoReports(), lastSync: Date.now() });
      return;
    }
    if (kind === "none" || !url.trim() || !db.trim()) {
      setFeed(blank("unconfigured", true));
      return;
    }

    const conn = { url, db, username, password };
    const controller = new AbortController();
    const { signal } = controller;
    setFeed(blank("connecting", false));

    (async () => {
      let docs = new Map<string, MatchReport>();
      let since: string | number | undefined;
      let rejected = false;
      while (!signal.aborted) {
        try {
          const token = usesToken ? await tokenRef.current?.(rejected) : undefined;
          if (signal.aborted) return;
          const res = await getChanges({ ...conn, token }, { since, longpoll: since !== undefined, signal });
          rejected = false;
          docs = applyChanges(docs, res.results);
          since = res.last_seq;
          setFeed({ ...blank("live", true), reports: [...docs.values()], lastSync: Date.now() });
        } catch (err) {
          if (signal.aborted) return;
          const e = err as CouchError;
          rejected = e.status === 401 || e.status === 403;
          setFeed((prev) => ({
            ...prev,
            loaded: true,
            status: prev.lastSync ? "reconnecting" : "error",
            error: e.message || "Unknown error",
            errorStatus: e.status ?? null,
          }));
          await sleep(RETRY_MS, signal);
        }
      }
    })();

    return () => controller.abort();
  }, [kind, url, db, username, password, usesToken]);

  return feed;
}
