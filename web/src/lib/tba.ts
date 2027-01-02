/**
 * The Blue Alliance's official results: match scores, rankings and OPR.
 *
 *  - Hosted: the team's TBA key is saved (encrypted) on the auth service, so
 *    the browser asks it: GET {authUrl}/teams/{team}/tba?path=<path>, as any
 *    team member. The answer is TBA's JSON as is; errors are
 *    `{ error, message }` (409 tba_key_missing, 400 bad_request, 502 upstream).
 *  - Self-hosted: no auth service, so the browser calls TBA directly with a
 *    read key typed into this browser once (kept in localStorage).
 *
 * Responses are parsed defensively and cached for a few minutes.
 */
import { z } from "zod";
import { cached, type CacheOptions } from "./cache";
import { AuthError, type Session } from "./session";

export const TBA_API = "https://www.thebluealliance.com/api/v3";
/** Scores change every few minutes during an event. */
export const TBA_TTL_MS = 3 * 60_000;

export type TbaAccess =
  | { kind: "auth"; session: Session; team: number }
  | { kind: "direct"; key: string }
  /** Self-hosted without a key yet, or hosted while signed out. */
  | { kind: "none"; reason: "no-key" | "signed-out" };

export type TbaErrorCode = "tba_key_missing" | "bad_request" | "upstream" | "offline" | "unauthorized" | "http" | "no_access";

export class TbaError extends Error {
  constructor(
    message: string,
    readonly code: TbaErrorCode,
    readonly status = 0,
  ) {
    super(message);
    this.name = "TbaError";
  }
}

/** The paths the auth service passes through (the same list is enforced here for direct calls). */
const ALLOWED = /^(event\/[a-z0-9][a-z0-9_-]{1,39}\/(matches|matches\/simple|teams\/simple|oprs|rankings|coprs)|events\/20\d\d\/simple)$/;
export const isAllowedTbaPath = (path: string) => ALLOWED.test(path);

/** One GET from TBA through whichever route this dashboard has. */
export async function tbaGet(access: TbaAccess, path: string, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  if (!isAllowedTbaPath(path)) throw new TbaError("That Blue Alliance request isn't allowed.", "bad_request", 400);
  if (access.kind === "none") {
    throw new TbaError(
      access.reason === "no-key" ? "Enter a TBA read key to load official results." : "Sign in to load official results.",
      "no_access",
    );
  }
  if (access.kind === "auth") {
    try {
      return await access.session.api<unknown>("GET", `/teams/${access.team}/tba?${new URLSearchParams({ path })}`);
    } catch (err) {
      if (!(err instanceof AuthError)) throw err;
      const code = (["tba_key_missing", "bad_request", "upstream", "offline"] as const).find((c) => c === err.code) ?? "http";
      // The auth service's messages already say what to do (an admin adds the key in Settings).
      const message =
        err.message ||
        (code === "tba_key_missing"
          ? "Your team hasn't saved a Blue Alliance key yet. An admin can add one in Settings."
          : "The Blue Alliance didn't answer. Try again in a minute.");
      throw new TbaError(message, code, err.status);
    }
  }
  let res: Response;
  try {
    res = await fetchImpl(`${TBA_API}/${path}`, {
      headers: { "X-TBA-Auth-Key": access.key.trim(), Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout?.(20_000),
    });
  } catch {
    throw new TbaError("Can't reach The Blue Alliance.", "offline");
  }
  if (res.status === 401) throw new TbaError("The Blue Alliance didn't accept that read key.", "unauthorized", 401);
  if (!res.ok) throw new TbaError(`The Blue Alliance returned ${res.status}.`, res.status >= 500 ? "upstream" : "http", res.status);
  return res.json().catch(() => {
    throw new TbaError("The Blue Alliance sent something unreadable.", "upstream", res.status);
  });
}

// Parsing ----------------------------------------------------------------------

const teamNumber = (key: string) => key.replace(/^frc/, "");
const num = z.number().finite();
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export interface TbaAlliance {
  teams: string[];
  /** Official score including penalties; null before the match is played. */
  score: number | null;
  /** Points this alliance got from the other alliance's fouls, when the breakdown says. */
  fouls: number | null;
  /** Teams disqualified from the match, left out when there are none. */
  dq?: string[];
  /** Teams the breakdown gives a climb or auto credit of their own, so they played. Left out when there are none. */
  credited?: string[];
}

/** "endGameTowerRobot2": what the second team in the alliance did by itself. */
const OWN_CREDIT = /^(?:auto|endGame)\w*Robot([123])$/;

export interface TbaMatch {
  key: string;
  compLevel: string;
  matchNumber: number;
  setNumber: number;
  /** "12" for qualification 12, otherwise the match key's suffix ("sf1m1", "f1m2"), like imported schedules. */
  label: string;
  red: TbaAlliance;
  blue: TbaAlliance;
  /** Epoch seconds: when it was played, else TBA's prediction, else the schedule. */
  time?: number;
}

const alliance = (raw: unknown, breakdown: unknown): TbaAlliance => {
  const a = obj(raw);
  const b = obj(breakdown);
  const teams = z.array(z.string()).safeParse(a.team_keys);
  const score = num.safeParse(a.score);
  const fouls = num.safeParse(b.foulPoints ?? b.foul_points);
  const numbers = teams.success ? teams.data.map(teamNumber) : [];
  const out = z.array(z.string()).safeParse(a.dq_team_keys);
  const credits = Object.entries(b).flatMap(([k, v]) => {
    const team = numbers[Number(OWN_CREDIT.exec(k)?.[1]) - 1];
    return team && typeof v === "string" && !["", "None", "No", "Unknown"].includes(v) ? [team] : [];
  });
  return {
    teams: numbers,
    score: score.success && score.data >= 0 ? score.data : null,
    fouls: fouls.success ? fouls.data : null,
    ...(out.success && out.data.length > 0 && { dq: out.data.map(teamNumber) }),
    ...(credits.length > 0 && { credited: [...new Set(credits)] }),
  };
};

/** `event/<key>/matches` (or `/matches/simple`, which has no breakdown). Malformed rows are skipped. */
export function parseMatches(raw: unknown): TbaMatch[] {
  if (!Array.isArray(raw)) throw new TbaError("The Blue Alliance sent something other than a match list.", "upstream");
  const out: TbaMatch[] = [];
  for (const row of raw) {
    const m = obj(row);
    const key = z.string().safeParse(m.key);
    const level = z.string().safeParse(m.comp_level);
    const number = z.number().int().safeParse(m.match_number);
    if (!key.success || !level.success || !number.success) continue;
    const set = z.number().int().safeParse(m.set_number);
    const alliances = obj(m.alliances);
    const breakdown = obj(m.score_breakdown);
    const time = [m.actual_time, m.predicted_time, m.time].map((t) => num.safeParse(t).data).find((t) => t);
    out.push({
      key: key.data,
      compLevel: level.data,
      matchNumber: number.data,
      setNumber: set.success ? set.data : 1,
      label: level.data === "qm" ? String(number.data) : (key.data.split("_").pop() ?? key.data),
      red: alliance(alliances.red, breakdown.red),
      blue: alliance(alliances.blue, breakdown.blue),
      ...(time && { time }),
    });
  }
  return out;
}

export interface TbaOpr {
  opr: number | null;
  dpr: number | null;
  ccwm: number | null;
}

/** `event/<key>/oprs`: `{ oprs: { frc254: 41.2 }, dprs, ccwms }`, keyed by team number. */
export function parseOprs(raw: unknown): Map<string, TbaOpr> {
  const o = obj(raw);
  const table = (v: unknown) => {
    const t = new Map<string, number>();
    for (const [k, x] of Object.entries(obj(v))) if (num.safeParse(x).success) t.set(teamNumber(k), x as number);
    return t;
  };
  const oprs = table(o.oprs);
  const dprs = table(o.dprs);
  const ccwms = table(o.ccwms);
  const out = new Map<string, TbaOpr>();
  for (const team of new Set([...oprs.keys(), ...dprs.keys(), ...ccwms.keys()])) {
    out.set(team, { opr: oprs.get(team) ?? null, dpr: dprs.get(team) ?? null, ccwm: ccwms.get(team) ?? null });
  }
  return out;
}

export interface TbaRank {
  rank: number;
  wins: number | null;
  losses: number | null;
  ties: number | null;
  /** How many teams are ranked. */
  of: number;
}

/** `event/<key>/rankings`: `{ rankings: [{ team_key, rank, record: { wins, losses, ties } }] }`, or null before rankings exist. */
export function parseRankings(raw: unknown): Map<string, TbaRank> {
  const rows = z.array(z.unknown()).safeParse(obj(raw).rankings);
  const out = new Map<string, TbaRank>();
  if (!rows.success) return out;
  const parsed = rows.data.flatMap((row) => {
    const r = obj(row);
    const key = z.string().safeParse(r.team_key);
    const rank = z.number().int().positive().safeParse(r.rank);
    if (!key.success || !rank.success) return [];
    const rec = obj(r.record);
    const n = (v: unknown) => (num.safeParse(v).success ? (v as number) : null);
    return [{ team: teamNumber(key.data), rank: rank.data, wins: n(rec.wins), losses: n(rec.losses), ties: n(rec.ties) }];
  });
  for (const { team, ...r } of parsed) out.set(team, { ...r, of: parsed.length });
  return out;
}

// Cached loads -------------------------------------------------------------------

const routeKey = (access: TbaAccess) =>
  access.kind === "auth" ? `team${access.team}` : access.kind === "direct" ? `key${access.key.trim().slice(-4)}` : "none";

const load = <T,>(access: TbaAccess, path: string, parse: (raw: unknown) => T, cache?: Partial<CacheOptions>, fetchImpl?: typeof fetch) =>
  cached<T>(`tba.${routeKey(access)}.${path}`, async () => parse(await tbaGet(access, path, fetchImpl)), {
    ttlMs: TBA_TTL_MS,
    ...cache,
  });

type Opts = { cache?: Partial<CacheOptions>; fetch?: typeof fetch };

export const fetchMatches = (access: TbaAccess, event: string, o: Opts = {}) =>
  load(access, `event/${event}/matches`, parseMatches, o.cache, o.fetch);

/** Lineups, times and final scores only: a tenth the size of the full match list, for pages that stay open. */
export const fetchResults = (access: TbaAccess, event: string, o: Opts = {}) =>
  load(access, `event/${event}/matches/simple`, parseMatches, o.cache, o.fetch);

/** OPR and rankings as plain arrays (they go through localStorage), joined by team. */
export async function fetchStandings(access: TbaAccess, event: string, o: Opts = {}): Promise<Map<string, { opr: TbaOpr | null; rank: TbaRank | null }>> {
  const [oprs, ranks] = await Promise.all([
    load(access, `event/${event}/oprs`, (raw) => [...parseOprs(raw)], o.cache, o.fetch).catch((e: unknown) => (isFatal(e) ? Promise.reject(e) : [])),
    load(access, `event/${event}/rankings`, (raw) => [...parseRankings(raw)], o.cache, o.fetch).catch((e: unknown) =>
      isFatal(e) ? Promise.reject(e) : [],
    ),
  ]);
  const opr = new Map(oprs);
  const rank = new Map(ranks);
  const out = new Map<string, { opr: TbaOpr | null; rank: TbaRank | null }>();
  for (const team of new Set([...opr.keys(), ...rank.keys()])) out.set(team, { opr: opr.get(team) ?? null, rank: rank.get(team) ?? null });
  return out;
}

/** Errors worth telling the user about; a 404 for rankings that don't exist yet isn't one. */
const isFatal = (e: unknown) => !(e instanceof TbaError && e.code === "http" && e.status === 404);

// The self-hosted read key -----------------------------------------------------------

const KEY = "resonance.tbaKey";
const listeners = new Set<() => void>();
let memoryKey = "";

export function loadTbaKey(): string {
  try {
    return localStorage.getItem(KEY) ?? memoryKey;
  } catch {
    return memoryKey;
  }
}

export function saveTbaKey(key: string): void {
  memoryKey = key.trim();
  try {
    if (key.trim()) localStorage.setItem(KEY, key.trim());
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: the key lasts until reload */
  }
  for (const l of listeners) l();
}

export function onTbaKeyChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
