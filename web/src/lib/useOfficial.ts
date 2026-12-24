/**
 * Hooks for data from outside the team's database: Statbotics EPA and The
 * Blue Alliance's official results. Both degrade quietly: a page shows
 * "unavailable" and keeps working when either site is down.
 */
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { loadConfig, type AppConfig } from "./config";
import type { Session } from "./session";
import { fetchEpa, isFrcEventKey, type Epa } from "./statbotics";
import { fetchMatches, fetchResults, fetchStandings, loadTbaKey, onTbaKeyChange, TbaError, type TbaAccess, type TbaMatch, type TbaOpr, type TbaRank } from "./tba";
import type { ReportFeed } from "./useReports";

export type Remote<T> =
  | { status: "off" }
  | { status: "loading" }
  | { status: "ok"; data: T }
  | { status: "error"; message: string; code?: string };

/** Pages refetch in the background this often; the caches decide whether it hits the network. */
const REFRESH_MS = 3 * 60_000;

function useRemote<T>(key: string | null, load: () => Promise<T>): Remote<T> {
  const [state, setState] = useState<{ key: string | null; value: Remote<T> }>({ key: null, value: { status: "off" } });
  useEffect(() => {
    if (!key) return;
    let alive = true;
    const run = () =>
      load().then(
        (data) => alive && setState({ key, value: { status: "ok", data } }),
        (err: unknown) =>
          alive &&
          setState((s) =>
            // Keep showing the last good numbers if a refresh fails.
            s.key === key && s.value.status === "ok"
              ? s
              : { key, value: { status: "error", message: err instanceof Error ? err.message : String(err), code: err instanceof TbaError ? err.code : undefined } },
          ),
      );
    void run();
    const t = setInterval(run, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // `load` changes every render; the key says what it loads.
  }, [key]);
  if (!key) return { status: "off" };
  return state.key === key ? state.value : { status: "loading" };
}

/** The event Statbotics and TBA can know about: a real FRC key, not demo or practice data. */
export const officialEvent = (feed: ReportFeed): string | null =>
  feed.status !== "demo" && isFrcEventKey(feed.event) ? feed.event! : null;

/**
 * The season EPA falls back to when there's no event: the year of the newest
 * report (this season's teams), else this year.
 */
export function epaYear(feed: ReportFeed): number {
  const newest = Math.max(0, ...feed.reports.map((r) => r.timestamp || 0));
  return new Date(newest || Date.now()).getFullYear();
}

/**
 * Every team's Statbotics EPA at the event, or their season EPA when there's
 * no event or Statbotics has nothing for it yet (entries say which).
 */
export function useEventEpa(event: string | null, year: number, enabled = true): Remote<Map<string, Epa>> {
  return useRemote(enabled ? `epa:${event ?? ""}:${year}` : null, () => fetchEpa(event, year));
}

// TBA access -----------------------------------------------------------------------

let configPromise: Promise<AppConfig> | null = null;

/**
 * The signed-in session and team on the hosted site (App provides it), so TBA
 * calls go through the auth service as this user. Null when signed out.
 */
export const HostedTbaSession = createContext<{ session: Session; team: number } | null>(null);

const keyStore = {
  subscribe: onTbaKeyChange,
  get: loadTbaKey,
  server: () => "",
};

/** How this dashboard reaches TBA: the auth service when hosted, or the read key saved in this browser. */
export function useTbaAccess(): TbaAccess | null {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const key = useSyncExternalStore(keyStore.subscribe, keyStore.get, keyStore.server);
  const hosted = useContext(HostedTbaSession);
  useEffect(() => {
    let alive = true;
    (configPromise ??= loadConfig()).then((c) => alive && setConfig(c));
    return () => {
      alive = false;
    };
  }, []);
  if (!config) return null;
  if (config.mode === "hosted") {
    return hosted ? { kind: "auth", session: hosted.session, team: hosted.team } : { kind: "none", reason: "signed-out" };
  }
  return key ? { kind: "direct", key } : { kind: "none", reason: "no-key" };
}

const accessKey = (a: TbaAccess | null) =>
  !a ? null : a.kind === "auth" ? `auth:${a.team}` : a.kind === "direct" ? `key:${a.key}` : null;

export function useTbaMatches(access: TbaAccess | null, event: string | null): Remote<TbaMatch[]> {
  const k = accessKey(access);
  return useRemote(k && event ? `matches:${k}:${event}` : null, () => fetchMatches(access!, event!));
}

/** Who's playing when, and the final scores, without each match's breakdown. */
export function useTbaResults(access: TbaAccess | null, event: string | null): Remote<TbaMatch[]> {
  const k = accessKey(access);
  return useRemote(k && event ? `results:${k}:${event}` : null, () => fetchResults(access!, event!));
}

export type Standings = Map<string, { opr: TbaOpr | null; rank: TbaRank | null }>;

export function useTbaStandings(access: TbaAccess | null, event: string | null): Remote<Standings> {
  const k = accessKey(access);
  return useRemote(k && event ? `standings:${k}:${event}` : null, () => fetchStandings(access!, event!));
}

/** EPA plus TBA's OPR and rank for the event in view, for team tables and pages. */
export function useOutsideNumbers(feed: ReportFeed) {
  const event = officialEvent(feed);
  const access = useTbaAccess();
  // Demo data's made-up teams have no EPA; everything else gets event or season numbers.
  const epa = useEventEpa(event, epaYear(feed), feed.status !== "demo");
  const standings = useTbaStandings(access, event);
  return { event, access, epa, standings };
}
export type OutsideNumbers = ReturnType<typeof useOutsideNumbers>;

/** Statbotics' name for a team, once it has loaded. */
export const teamName = (outside: OutsideNumbers, team: string) => (outside.epa.status === "ok" ? (outside.epa.data.get(team)?.name ?? undefined) : undefined);

/**
 * Where the EPA and OPR columns come from, or why they're empty, in a line.
 * Empty columns with no reason given look like a bug.
 */
export function outsideStatus(outside: OutsideNumbers): string[] {
  const out: string[] = [];
  const e = outside.epa;
  if (e.status === "ok") {
    const first = e.data.values().next().value;
    if (first?.scope === "season")
      out.push(
        outside.event
          ? `EPA: season numbers (Statbotics has nothing for ${outside.event} yet).`
          : "EPA: season numbers. Choose your active event on the Events page for event EPA.",
      );
  } else if (e.status === "error") out.push(`EPA: Statbotics unavailable (${e.message})`);
  const st = outside.standings;
  if (!outside.event) out.push("OPR: needs an active event; choose one on the Events page.");
  else if (outside.access?.kind === "none")
    out.push(outside.access.reason === "no-key" ? "OPR: add a Blue Alliance key in Settings." : "OPR: sign in to load it.");
  else if (st.status === "error") out.push(`OPR: ${st.message}`);
  else if (st.status === "ok" && ![...st.data.values()].some((x) => x.opr?.opr != null))
    out.push(`OPR: The Blue Alliance has none for ${outside.event} yet; it appears after the first qualification matches.`);
  return out;
}

