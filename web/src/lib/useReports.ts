import { useEffect, useRef, useState } from "react";
import { getChanges, toMatchReport, type ChangeRow, type Connection, type CouchError } from "./couch";
import { demoAi, demoAiMatches, demoGpus, demoPits, demoReports } from "./demo";
import { toAiMatch, toAiStats, toGpuStatus, toPitReport, toTeamSettings, toUsbSync } from "./teamdocs";
import type { AiMatchPaths, AiStats, GpuStatus, MatchReport, PitReport, TeamSettings, UsbSync } from "./types";

export type FeedStatus = "unconfigured" | "connecting" | "live" | "reconnecting" | "error" | "demo";

export interface ReportFeed {
  status: FeedStatus;
  reports: MatchReport[];
  pits: PitReport[];
  /** Parallax results, one per (event, team). */
  ai: AiStats[];
  /** Parallax's robot paths, one per analysed match. */
  aiMatches: AiMatchPaths[];
  /** GPU machines running the Resonance agent. */
  gpus: GpuStatus[];
  /** The team settings document, once someone has saved one. */
  settings: TeamSettings | null;
  /** A self-hosted server's USB sync, when it runs. */
  usb: UsbSync | null;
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
  pits: [],
  ai: [],
  aiMatches: [],
  gpus: [],
  settings: null,
  usb: null,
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
      const now = Date.now();
      setFeed({ ...blank("demo", true), reports: demoReports(now), pits: demoPits(now), ai: demoAi(now), aiMatches: demoAiMatches(now), gpus: demoGpus(now), lastSync: now });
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
      const docs = new TeamDocs();
      let since: string | number | undefined;
      let rejected = false;
      while (!signal.aborted) {
        try {
          const token = usesToken ? await tokenRef.current?.(rejected) : undefined;
          if (signal.aborted) return;
          const res = await getChanges({ ...conn, token }, { since, longpoll: since !== undefined, signal });
          rejected = false;
          docs.apply(res.results);
          since = res.last_seq;
          setFeed({ ...blank("live", true), ...docs.snapshot(), lastSync: Date.now() });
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

type Kind = "reports" | "pits" | "ai" | "aiMatches" | "gpus" | "settings" | "usb";

const parsers: [Kind, (doc: Record<string, unknown> | undefined) => unknown][] = [
  ["settings", toTeamSettings],
  ["usb", toUsbSync],
  ["pits", toPitReport],
  ["ai", toAiStats],
  ["aiMatches", toAiMatch],
  ["gpus", toGpuStatus],
  ["reports", toMatchReport],
];

/**
 * Every document the dashboard shows, by kind. Arrays are rebuilt only for
 * kinds that changed, so a GPU heartbeat every 15 s doesn't make the team
 * rankings recompute.
 */
export class TeamDocs {
  private readonly maps: Record<Kind, Map<string, unknown>> = {
    reports: new Map(),
    pits: new Map(),
    ai: new Map(),
    aiMatches: new Map(),
    gpus: new Map(),
    settings: new Map(),
    usb: new Map(),
  };
  private readonly where = new Map<string, Kind>();
  private cache: Partial<Record<Kind, unknown[]>> = {};

  apply(rows: ChangeRow[]): void {
    for (const row of rows) {
      const old = this.where.get(row.id);
      if (old) {
        this.maps[old].delete(row.id);
        delete this.cache[old];
        this.where.delete(row.id);
      }
      if (row.deleted) continue;
      for (const [kind, parse] of parsers) {
        const value = parse(row.doc);
        if (value) {
          this.maps[kind].set(row.id, value);
          this.where.set(row.id, kind);
          delete this.cache[kind];
          break;
        }
      }
    }
  }

  private list<T>(kind: Kind): T[] {
    return (this.cache[kind] ??= [...this.maps[kind].values()]) as T[];
  }

  snapshot(): Pick<ReportFeed, "reports" | "pits" | "ai" | "aiMatches" | "gpus" | "settings" | "usb"> {
    return {
      reports: this.list<MatchReport>("reports"),
      pits: this.list<PitReport>("pits"),
      ai: this.list<AiStats>("ai"),
      aiMatches: this.list<AiMatchPaths>("aiMatches"),
      gpus: this.list<GpuStatus>("gpus"),
      settings: this.list<TeamSettings>("settings")[0] ?? null,
      usb: this.list<UsbSync>("usb")[0] ?? null,
    };
  }
}
