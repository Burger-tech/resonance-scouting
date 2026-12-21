/**
 * Statbotics (https://www.statbotics.io): EPA, an estimate of the points each
 * robot adds to its alliance. Public and keyless, with CORS open to any site,
 * so the browser calls it directly in both hosted and self-hosted mode.
 *
 * The API lives at api-statbotics.popcornpenguins.com (the address statbotics.io
 * gives; the old api.statbotics.io answers 500). Its OpenAPI schema only says
 * each team event is an object, so parsing is defensive: the v3 shape is
 *   { team, event, team_name, epa: { total_points, breakdown: {
 *     total_points, auto_points, teleop_points, endgame_points, ... } },
 *     record: { qual: { rank, wins, losses, ties, num_teams } } }
 * and the older flat v2 fields (epa_end, auto_epa_end, …) are read as a fallback.
 * Anything unexpected becomes null rather than an error.
 */
import { z } from "zod";
import { cached, type CacheOptions } from "./cache";
import { eventKey } from "./events";

export const STATBOTICS_API = "https://api-statbotics.popcornpenguins.com/v3";
export const STATBOTICS_TTL_MS = 10 * 60_000;

export interface Epa {
  team: string;
  name: string | null;
  /** Expected points added, total and by period (null when Statbotics doesn't give it). */
  total: number | null;
  auto: number | null;
  teleop: number | null;
  endgame: number | null;
  /** Qualification rank at this event, by Statbotics' record. */
  rank: number | null;
  /** "event": EPA at this event. "season": the team's season EPA, when the event has none (or there's no event). */
  scope?: "event" | "season";
}

const finite = z.number().finite();
/** A number, or a `{ mean }` object (Statbotics v3 puts some EPAs in both forms). */
const points = (v: unknown): number | null => {
  const n = finite.safeParse(v);
  if (n.success) return n.data;
  if (v && typeof v === "object") {
    const mean = finite.safeParse((v as Record<string, unknown>).mean);
    if (mean.success) return mean.data;
  }
  return null;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const first = (...values: (number | null)[]) => values.find((v) => v !== null) ?? null;

/** One team event, or null when it doesn't name a team. */
export function parseTeamEvent(raw: unknown): Epa | null {
  const o = obj(raw);
  const team = z.union([z.number().int().positive(), z.string().regex(/^(frc)?\d{1,5}$/)]).safeParse(o.team);
  if (!team.success) return null;
  const epa = obj(o.epa);
  const breakdown = obj(epa.breakdown);
  const qual = obj(obj(o.record).qual);
  // team_events call it team_name; team_years, name.
  const name = z.string().safeParse(o.team_name ?? o.name);
  const rank = z.number().int().positive().safeParse(qual.rank);
  return {
    team: String(team.data).replace(/^frc/, ""),
    name: name.success ? name.data : null,
    total: first(points(epa.total_points), points(breakdown.total_points), points(o.epa_end), points(o.epa)),
    auto: first(points(breakdown.auto_points), points(o.auto_epa_end)),
    teleop: first(points(breakdown.teleop_points), points(o.teleop_epa_end)),
    endgame: first(points(breakdown.endgame_points), points(o.endgame_epa_end)),
    rank: rank.success ? rank.data : null,
  };
}

/** `/v3/team_events?event=…`: every team's EPA at the event, keyed by team number. */
export function parseTeamEvents(raw: unknown): Map<string, Epa> {
  const out = new Map<string, Epa>();
  if (!Array.isArray(raw)) throw new StatboticsError("Statbotics sent something other than a list of teams.");
  for (const row of raw) {
    const epa = parseTeamEvent(row);
    if (epa) out.set(epa.team, epa);
  }
  return out;
}

export class StatboticsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StatboticsError";
  }
}

/** Events Statbotics could know: real FRC keys (a year and a code), not practice or demo ones. */
export const isFrcEventKey = (event: string | undefined | null): event is string =>
  !!event && eventKey.safeParse(event).success && /^\d{4}[a-z]/.test(event) && !event.endsWith("demo");

/** Every team's EPA at an event, cached for 10 minutes in memory and localStorage. */
export async function fetchEventEpa(
  event: string,
  opts: { fetch?: typeof fetch; cache?: Partial<CacheOptions> } = {},
): Promise<Map<string, Epa>> {
  if (!isFrcEventKey(event)) throw new StatboticsError("Not an FRC event key.");
  const get = opts.fetch ?? fetch;
  const rows = await cached<Epa[]>(
    `statbotics.${event}`,
    async () => {
      let res: Response;
      try {
        res = await get(`${STATBOTICS_API}/team_events?${new URLSearchParams({ event, limit: "1000" })}`, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout?.(15_000),
        });
      } catch {
        throw new StatboticsError("Can't reach Statbotics.");
      }
      if (!res.ok) throw new StatboticsError(`Statbotics returned ${res.status}.`);
      return [...parseTeamEvents(await res.json().catch(() => null)).values()];
    },
    { ttlMs: STATBOTICS_TTL_MS, ...opts.cache },
  );
  return new Map(rows.map((r) => [r.team, r]));
}

export const formatEpa = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toFixed(1));

/**
 * Every team's season EPA (`/v3/team_years?year=…`, a few pages of 1000),
 * for when there's no event, or Statbotics has nothing for it yet. Same
 * fields as an event's, with no rank. Cached like event EPA.
 */
export async function fetchSeasonEpa(
  year: number,
  opts: { fetch?: typeof fetch; cache?: Partial<CacheOptions> } = {},
): Promise<Map<string, Epa>> {
  const get = opts.fetch ?? fetch;
  const rows = await cached<Epa[]>(
    `statbotics.year.${year}`,
    async () => {
      const all: Epa[] = [];
      for (let offset = 0; offset < 10_000; offset += 1000) {
        let res: Response;
        try {
          res = await get(`${STATBOTICS_API}/team_years?${new URLSearchParams({ year: String(year), limit: "1000", offset: String(offset) })}`, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout?.(20_000),
          });
        } catch {
          throw new StatboticsError("Can't reach Statbotics.");
        }
        if (!res.ok) throw new StatboticsError(`Statbotics returned ${res.status}.`);
        const page = parseTeamEvents(await res.json().catch(() => null));
        all.push(...[...page.values()].map((e) => ({ ...e, rank: null, scope: "season" as const })));
        if (page.size < 1000) break;
      }
      return all;
    },
    { ttlMs: STATBOTICS_TTL_MS, ...opts.cache },
  );
  return new Map(rows.map((r) => [r.team, r]));
}

/**
 * EPA for the event when Statbotics has it; otherwise each team's season EPA
 * (the event's year, or `year` without an event), marked "season".
 */
export async function fetchEpa(event: string | null, year: number, opts: { fetch?: typeof fetch; cache?: Partial<CacheOptions> } = {}): Promise<Map<string, Epa>> {
  if (event && isFrcEventKey(event)) {
    const atEvent = await fetchEventEpa(event, opts).catch((e: unknown) => {
      if (e instanceof StatboticsError && /returned 404/.test(e.message)) return new Map<string, Epa>();
      throw e;
    });
    if ([...atEvent.values()].some((e) => e.total !== null)) return new Map([...atEvent].map(([t, e]) => [t, { ...e, scope: "event" as const }]));
    year = Number(event.slice(0, 4));
  }
  return fetchSeasonEpa(year, opts);
}
