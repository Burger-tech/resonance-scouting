import { get, set, del } from "idb-keyval";
import { readPlan, readPick, readTablet, type Plan, type PickEntry, type Tablet } from "./events";
import { useEffect, useRef, useState } from "react";
import { toRecheck, type RecheckDoc } from "./rechecks";
import { getChanges, toMatchReport, type ChangeRow, type Connection, type CouchError } from "./couch";
import { demoAi, demoAiInsights, demoAiMatches, demoGpus, demoPits, demoPlan, demoReports } from "./demo";
import { type AiInsights, toAiInsights, toAiMatch, toAiStats, toCameraCheck, toGpuStatus, toPitReport, toRemovedReport, toTeamSettings, toUsbSync, type RemovedReport } from "./teamdocs";
import type { AiMatchPaths, AiStats, CameraCheck, GpuStatus, MatchReport, PitReport, TeamSettings, UsbSync } from "./types";

/** What's saved automatically for working offline: no reports, ratings or notes, since the device may be shared. */
interface SavedPlan extends Pick<ReportFeed, "settings" | "plans"> {
  /** Teams marked as taken at the active event. */
  taken?: string[];
}

/** An offline copy's picks, with the teams known to be taken since. */
export function withTaken(picks: PickEntry[] | undefined, event: string | undefined, taken: string[] | undefined) {
  if (!taken || !event) return picks;
  const here = (picks ?? []).filter((p) => p.event === event);
  return [
    ...(picks ?? []).map((p) => (p.event === event ? { ...p, selected: taken.includes(p.team) } : p)),
    ...taken.filter((team) => !here.some((p) => p.team === team)).map((team): PickEntry => ({ type: "pick", team, event, selected: true })),
  ];
}

export type FeedStatus = "unconfigured" | "connecting" | "live" | "reconnecting" | "error" | "demo";

export interface ReportFeed {
  event?: string;
  plan?: Plan;
  plans?: Plan[];
  picks?: PickEntry[];
  tablets?: Tablet[];
  scope?: string;
  snapshotAt?: number;
  status: FeedStatus;
  reports: MatchReport[];
  pits: PitReport[];
  /** Reports an admin removed, kept so they can be restored. Nothing else counts them. */
  removed?: RemovedReport[];
  /** Parallax results, one per (event, team). */
  ai: AiStats[];
  /** Parallax's robot paths, one per analysed match. */
  aiMatches: AiMatchPaths[];
  /** Agent rankings and suggested partners, one per event before scoping. */
  aiInsights: AiInsights[];
  /** GPU machines running the Resonance agent. */
  gpus: GpuStatus[];
  /** Camera positions waiting for an admin's check, with their picture. */
  cameras?: CameraCheck[];
  /** Matches someone asked AI to check again, and how that went. */
  rechecks?: RecheckDoc[];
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
export type FeedSource = ({ kind: "couch"; getToken?: (force: boolean) => Promise<string> } & Connection) | { kind: "demo" } | { kind: "none" };

const RETRY_MS = 5_000;
/** The feed answers at least every 25 s; with nothing for this long, the connection has died. */
const QUIET_MS = 60_000;

/** Waits, cut short when the feed is closed or the device comes back online. */
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      window.removeEventListener("online", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener("abort", done);
    window.addEventListener("online", done);
  });

const blank = (status: FeedStatus, loaded: boolean): ReportFeed => ({
  status,
  reports: [],
  pits: [],
  ai: [],
  aiMatches: [],
  aiInsights: [],
  gpus: [],
  settings: null,
  usb: null,
  loaded,
  error: null,
  errorStatus: null,
  lastSync: null,
});

export async function downloadSnapshot(feed: ReportFeed) {
  if (!feed.scope || feed.status !== "live") throw Error("Connect before downloading.");
  await set("snapshot:" + feed.scope, { ...feed, tablets: [], usb: null, gpus: [], cameras: [], snapshotAt: Date.now() });
}
export async function removeSnapshot(scope: string) {
  await del("snapshot:" + scope);
}

/**
 * Loads every match report from CouchDB, then follows the changes feed with
 * long-polling so new tablet syncs appear without a refresh. On failure it
 * keeps the last good data on screen and retries.
 */
export function useReports(source: FeedSource, identity = ""): ReportFeed {
  const [feed, setFeed] = useState<ReportFeed>(blank("connecting", false));

  const kind = source.kind;
  const url = source.kind === "couch" ? source.url : "";
  const db = source.kind === "couch" ? source.db : "";
  const username = source.kind === "couch" ? source.username : "";
  const password = source.kind === "couch" ? source.password : "";
  const getToken = source.kind === "couch" ? source.getToken : undefined;
  const scope = JSON.stringify([kind, url, db, username, identity]);
  const tokenRef = useRef(getToken);
  tokenRef.current = getToken;
  const usesToken = !!getToken;

  useEffect(() => {
    if (kind === "demo") {
      const now = Date.now();
      setFeed({
        scope,
        ...blank("demo", true),
        plan: demoPlan(now),
        reports: demoReports(now),
        pits: demoPits(now),
        ai: demoAi(now),
        aiMatches: demoAiMatches(now),
        aiInsights: [demoAiInsights(now)],
        gpus: demoGpus(now),
        lastSync: now,
      });
      return;
    }
    if (kind === "none" || !url.trim() || !db.trim()) {
      setFeed({ ...blank("unconfigured", true), scope });
      return;
    }

    const conn = { url, db, username, password };
    const controller = new AbortController();
    const { signal } = controller;
    setFeed({ ...blank("connecting", false), scope });
    // Save just the active plan automatically. A full snapshot requires explicit opt-in.
    void Promise.all([get<ReportFeed>("snapshot:" + scope), get<Partial<SavedPlan>>("plan:" + scope)])
      .then(([snapshot, plan]) => {
        if (signal.aborted || (!snapshot && !plan)) return;
        setFeed((prev) =>
          prev.status === "live" || prev.lastSync || prev.errorStatus
            ? prev
            : {
                ...prev,
                settings: plan ? (plan.settings ?? null) : (snapshot?.settings ?? null),
                plans: [...(plan?.plans ?? []), ...(snapshot?.plans ?? []).filter((p) => !plan?.plans?.some((a) => a.event === p.event))],
                reports: snapshot?.reports ?? [],
                pits: snapshot?.pits ?? [],
                picks: withTaken(snapshot?.picks, plan?.settings?.activeEvent, plan?.taken),
                ai: snapshot?.ai ?? [],
                aiMatches: snapshot?.aiMatches ?? [],
                aiInsights: snapshot?.aiInsights ?? [],
                snapshotAt: snapshot?.snapshotAt,
                loaded: true,
              },
        );
      })
      .catch(() => {});
    let lastPlan = "";

    (async () => {
      const docs = new TeamDocs();
      let since: string | number | undefined;
      let rejected = false;
      while (!signal.aborted) {
        // Back online, a request from before may never be answered: drop it and ask again.
        const attempt = new AbortController();
        const drop = () => attempt.abort();
        signal.addEventListener("abort", drop);
        window.addEventListener("online", drop);
        try {
          const token = usesToken ? await tokenRef.current?.(rejected) : undefined;
          if (signal.aborted) return;
          const res = await getChanges({ ...conn, token }, { since, longpoll: since !== undefined, giveUpMs: QUIET_MS, signal: attempt.signal });
          if (signal.aborted) return;
          rejected = false;
          docs.apply(res.results);
          since = res.last_seq;
          const data = docs.snapshot();
          const active = data.settings?.activeEvent;
          const minimal: SavedPlan = {
            settings: data.settings,
            plans: data.plans?.filter((p) => p.event === active),
            taken: data.picks?.filter((p) => p.event === active && p.selected).map((p) => p.team),
          };
          const key = JSON.stringify(minimal);
          if (key !== lastPlan) {
            lastPlan = key;
            void set("plan:" + scope, minimal).catch(() => {
              lastPlan = "";
            });
          }
          setFeed({ ...blank("live", true), ...data, scope, lastSync: Date.now() });
        } catch (err) {
          if (signal.aborted) return;
          if (attempt.signal.aborted) continue;
          const e = err as CouchError;
          rejected = e.status === 401 || e.status === 403;
          setFeed((prev) => ({
            ...prev,
            ...(rejected ? { ...blank("error", true), plans: [], picks: [], tablets: [], snapshotAt: undefined } : {}),
            loaded: true,
            status: prev.lastSync ? "reconnecting" : "error",
            error: e.message || "Unknown error",
            // The sign-in service reports "offline" as status 0, which isn't an answer either.
            errorStatus: e.status || null,
          }));
          await sleep(RETRY_MS, signal);
        } finally {
          signal.removeEventListener("abort", drop);
          window.removeEventListener("online", drop);
        }
      }
    })();

    return () => controller.abort();
  }, [kind, url, db, username, password, usesToken, scope]);

  return feed.scope === scope ? feed : { ...blank("connecting", false), scope };
}

type Kind = "reports" | "removed" | "pits" | "ai" | "aiMatches" | "aiInsights" | "gpus" | "cameras" | "rechecks" | "settings" | "usb" | "plans" | "picks" | "tablets";

const parsers: [Kind, (doc: Record<string, unknown> | undefined) => unknown][] = [
  ["settings", toTeamSettings],
  ["plans", (d) => d?.type === "event" && readPlan(d)],
  ["picks", (d) => d?.type === "pick" && readPick(d)],
  ["tablets", (d) => d?.type === "tablet" && readTablet(d)],
  ["usb", toUsbSync],
  ["pits", toPitReport],
  ["ai", toAiStats],
  ["aiMatches", toAiMatch],
  ["aiInsights", toAiInsights],
  ["gpus", toGpuStatus],
  ["cameras", toCameraCheck],
  ["rechecks", toRecheck],
  ["removed", toRemovedReport],
  ["reports", toMatchReport],
];

/**
 * Every document the dashboard shows, by kind. Arrays are rebuilt only for
 * kinds that changed, so a GPU heartbeat every 15 s doesn't make the team
 * rankings recompute.
 */
export class TeamDocs {
  private readonly maps: Record<Kind, Map<string, unknown>> = {
    plans: new Map(),
    picks: new Map(),
    tablets: new Map(),
    reports: new Map(),
    removed: new Map(),
    pits: new Map(),
    ai: new Map(),
    aiMatches: new Map(),
    aiInsights: new Map(),
    gpus: new Map(),
    cameras: new Map(),
    rechecks: new Map(),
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

  snapshot(): Pick<ReportFeed, "reports" | "removed" | "pits" | "ai" | "aiMatches" | "aiInsights" | "gpus" | "cameras" | "rechecks" | "settings" | "usb" | "plans" | "picks" | "tablets"> {
    return {
      plans: this.list<Plan>("plans"),
      picks: this.list<PickEntry>("picks"),
      tablets: this.list<Tablet>("tablets"),
      reports: this.list<MatchReport>("reports"),
      removed: this.list<RemovedReport>("removed"),
      pits: this.list<PitReport>("pits"),
      ai: this.list<AiStats>("ai"),
      aiMatches: this.list<AiMatchPaths>("aiMatches"),
      aiInsights: this.list<AiInsights>("aiInsights"),
      gpus: this.list<GpuStatus>("gpus"),
      cameras: this.list<CameraCheck>("cameras"),
      rechecks: this.list<RecheckDoc>("rechecks"),
      settings: this.list<TeamSettings>("settings")[0] ?? null,
      usb: this.list<UsbSync>("usb")[0] ?? null,
    };
  }
}
