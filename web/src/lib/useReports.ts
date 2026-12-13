import { useEffect, useState } from "react";
import { applyChanges, getChanges, type CouchError } from "./couch";
import { demoReports } from "./demo";
import type { DashboardSettings } from "./settings";
import type { MatchReport } from "./types";

export type FeedStatus = "unconfigured" | "connecting" | "live" | "reconnecting" | "error" | "demo";

export interface ReportFeed {
  status: FeedStatus;
  reports: MatchReport[];
  loaded: boolean;
  error: string | null;
  lastSync: number | null;
}

const RETRY_MS = 5_000;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });

/**
 * Loads every match report from CouchDB, then follows the changes feed with
 * long-polling so new tablet syncs appear without a refresh. On failure it
 * keeps the last good data on screen and retries.
 */
export function useReports(settings: DashboardSettings): ReportFeed {
  const [feed, setFeed] = useState<ReportFeed>({
    status: "connecting",
    reports: [],
    loaded: false,
    error: null,
    lastSync: null,
  });

  const { source, url, db, username, password } = settings;

  useEffect(() => {
    if (source === "demo") {
      setFeed({ status: "demo", reports: demoReports(), loaded: true, error: null, lastSync: Date.now() });
      return;
    }
    if (!url.trim() || !db.trim()) {
      setFeed({ status: "unconfigured", reports: [], loaded: true, error: null, lastSync: null });
      return;
    }

    const conn = { url, db, username, password };
    const controller = new AbortController();
    const { signal } = controller;
    setFeed({ status: "connecting", reports: [], loaded: false, error: null, lastSync: null });

    (async () => {
      let docs = new Map<string, MatchReport>();
      let since: string | number | undefined;
      while (!signal.aborted) {
        try {
          const res = await getChanges(conn, { since, longpoll: since !== undefined, signal });
          docs = applyChanges(docs, res.results);
          since = res.last_seq;
          const reports = [...docs.values()];
          setFeed({ status: "live", reports, loaded: true, error: null, lastSync: Date.now() });
        } catch (err) {
          if (signal.aborted) return;
          const message = (err as CouchError).message || "Unknown error";
          setFeed((prev) => ({
            ...prev,
            loaded: true,
            status: prev.lastSync ? "reconnecting" : "error",
            error: message,
          }));
          await sleep(RETRY_MS, signal);
        }
      }
    })();

    return () => controller.abort();
  }, [source, url, db, username, password]);

  return feed;
}
