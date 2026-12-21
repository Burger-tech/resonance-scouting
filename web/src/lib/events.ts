import { z } from "zod";
import type { ReportFeed } from "./useReports";
const byTeamNumber = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export const seats = ["R1", "R2", "R3", "B1", "B2", "B3"];
export const eventKey = z.string().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/);
export const teamNumber = z.string().regex(/^[1-9]\d{0,4}$/);
const lineup = z.object({
  match: z.string().regex(/^[a-z0-9]{1,12}$/),
  teams: z
    .array(teamNumber)
    .length(6)
    .refine((a) => new Set(a).size === 6),
  time: z.number().optional(),
});
export type Lineup = z.infer<typeof lineup>;
export const shiftSchema = z
  .object({ from: z.number().int().positive(), to: z.number().int().positive(), names: z.array(z.string().trim()).length(6) })
  .refine((s) => s.from <= s.to && new Set(s.names.filter(Boolean).map((n) => n.toLowerCase())).size === s.names.filter(Boolean).length);
export const fieldSchema = z.object({
  label: z.string().trim().min(1).max(50),
  kind: z.enum(["text", "number", "check"]),
  form: z.enum(["match", "pit"]),
});
export type Question = z.infer<typeof fieldSchema>;
export const planSchema = z.object({
  type: z.literal("event"),
  event: eventKey,
  title: z.string().default(""),
  roster: z.array(teamNumber).default([]),
  schedule: z.array(lineup).default([]),
  shifts: z.array(shiftSchema).default([]),
  fields: z.array(fieldSchema).default([]),
  order: z.array(teamNumber).default([]),
  archived: z.boolean().default(false),
});
export type Plan = z.infer<typeof planSchema>;
const pickSchema = z.object({
  type: z.literal("pick"),
  event: z.string(),
  team: teamNumber,
  favorite: z.boolean().optional(),
  selected: z.boolean().optional(),
  preference: z.enum(["First", "Second", "Any"]).optional(),
  note: z.string().optional(),
});
export type PickEntry = z.infer<typeof pickSchema>;
const deviceSchema = z.object({
  type: z.literal("tablet"),
  _id: z.string(),
  scout: z.string(),
  event: z.string(),
  at: z.number(),
  battery: z.number(),
  pending: z.number(),
  ready: z.boolean(),
  seat: z.string(),
});
export type Tablet = z.infer<typeof deviceSchema>;
export const readPlan = (d: unknown) => planSchema.safeParse(d).data;
export const readPick = (d: unknown) => pickSchema.safeParse(d).data;
export const readTablet = (d: unknown) => deviceSchema.safeParse(d).data;
const extra = z.object({
  event: eventKey.optional(),
  answers: z.record(z.string(), z.string()).optional(),
  history: z.array(z.object({ by: z.string(), at: z.number(), before: z.string() })).optional(),
  photo: z
    .string()
    .max(220000)
    .regex(/^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/)
    .optional(),
});
export type Extra = z.infer<typeof extra> & { rev?: string };
export function metadata(d: Record<string, unknown>): Extra {
  const fields: Extra = {};
  for (const key of ["event", "answers", "history", "photo"] as const) {
    if (d[key] !== undefined) Object.assign(fields, extra.safeParse({ [key]: d[key] }).data);
  }
  if (typeof d._rev === "string") fields.rev = d._rev;
  return fields;
}

export function assigned(plan: Plan | undefined, match: string, name: string) {
  return stationFor(plan, match, name, plan?.schedule.find((s) => s.match === match));
}

function stationFor(plan: Plan | undefined, match: string, name: string, row?: Lineup) {
  const shift = plan?.shifts.find((s) => +match >= s.from && +match <= s.to);
  const index = shift?.names.findIndex((n) => n && n.toLowerCase() === name.trim().toLowerCase()) ?? -1;
  return {
    team: row?.teams[index],
    seat: seats[index],
    onBreak:
      !!shift && index === -1 && !!name.trim() && !!plan?.shifts.some((s) => s.names.some((n) => n.toLowerCase() === name.trim().toLowerCase())),
  };
}

/** Pick an uncovered robot, not just a match with no reports at all. */
export function suggestedMatch(
  plan: Plan | undefined,
  reports: readonly { matchNumber: string; robotNumber: string }[],
  name: string,
  team?: string,
): string {
  if (!plan) return "";
  const covered = new Set(reports.map((r) => `${r.matchNumber}:${r.robotNumber}`));
  let fallback = "";
  for (const row of plan.schedule) {
    const missing = (robot: string) => !covered.has(`${row.match}:${robot}`);
    if (team) {
      if (row.teams.includes(team) && missing(team)) return row.match;
      continue;
    }
    const station = stationFor(plan, row.match, name, row);
    if (station.team) {
      if (missing(station.team)) return row.match;
    } else if (!station.onBreak && !fallback && row.teams.some(missing)) {
      fallback = row.match;
    }
  }
  return fallback;
}

// Filter only the read model. Sync, backups and mode changes need the original reports.
export function visibleReports(raw: ReportFeed) {
  return raw.settings?.matchScouting === "ai" ? [] : raw.reports;
}

export function scopeFeed(raw: ReportFeed, event: string): ReportFeed {
  const reports = visibleReports(raw);
  if (raw.status === "demo") return { ...raw, reports };
  const active = raw.settings?.activeEvent;
  // Keep the existing newest-AI-event behavior until a coordinator selects an event.
  const latest = event || (!active ? (
    [...raw.ai, ...raw.aiMatches].sort((a, b) => b.updatedAt - a.updatedAt)[0]?.event ??
    [...raw.aiInsights].sort((a, b) => b.generatedAt - a.generatedAt)[0]?.event
  ) : undefined);
  const keepAi = (a: { event: string }) => (latest ? a.event === latest : !active);
  return {
    ...raw,
    event,
    plan: raw.plans?.find((p) => p.event === event),
    picks: raw.picks?.filter((p) => p.event === event),
    reports: reports.filter((r) => (r.event ?? "") === event),
    pits: raw.pits.filter((r) => (r.event ?? "") === event),
    ai: raw.ai.filter(keepAi),
    aiMatches: raw.aiMatches.filter(keepAi),
    aiInsights: raw.aiInsights.filter(keepAi),
    gpus: raw.gpus.map((g) => (g.parallax?.event && !keepAi({ event: g.parallax.event }) ? { ...g, parallax: null } : g)),
  };
}

export function roster(feed: ReportFeed) {
  return [
    ...new Set([
      ...(feed.plan?.roster ?? []),
      ...(feed.plan?.schedule.flatMap((m) => m.teams) ?? []),
      ...feed.reports.map((r) => r.robotNumber),
      ...feed.pits.map((p) => p.team),
      ...feed.ai.map((a) => a.team),
    ]),
  ]
    .filter((t) => teamNumber.safeParse(t).success)
    .sort(byTeamNumber);
}

export function scheduleFromTba(matches: unknown, keys: unknown) {
  const side = z.object({ team_keys: z.array(z.string()) });
  const games = z
    .array(
      z.object({
        key: z.string(),
        comp_level: z.string(),
        match_number: z.number(),
        alliances: z.object({ red: side, blue: side }),
        time: z.number().nullish(),
      }),
    )
    .parse(matches);
  const number = (s: string) => s.replace(/^frc/, "");
  const schedule = games
    .map((m) =>
      lineup.parse({
        match: m.comp_level === "qm" ? String(m.match_number) : m.key.split("_").pop(),
        teams: [...m.alliances.red.team_keys, ...m.alliances.blue.team_keys].map(number),
        time: m.time ?? undefined,
      }),
    )
    .sort((a, b) => (a.time ?? 0) - (b.time ?? 0) || byTeamNumber(a.match, b.match));
  const roster = [...new Set([...z.array(z.string()).parse(keys).map(number), ...schedule.flatMap((m) => m.teams)])].sort(byTeamNumber);
  return { schedule, roster: z.array(teamNumber).min(1).parse(roster) };
}
export async function importEvent(event: string, key: string) {
  const get = async (path: string) => {
    const res = await fetch("https://www.thebluealliance.com/api/v3/event/" + eventKey.parse(event) + "/" + path, {
      headers: { "X-TBA-Auth-Key": key.trim() },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw Error("TBA returned " + res.status + ". Check the event and API key.");
    return res.json();
  };
  const [games, teams] = await Promise.all([get("matches/simple"), get("teams/keys")]);
  return scheduleFromTba(games, teams);
}

export function csv(rows: unknown[][]) {
  return (
    "\uFEFF" +
    rows
      .map((row) =>
        row
          .map((value) => {
            const s = String(value ?? "");
            return '"' + (/^(?:\s*[=+@-]|[\t\r\n])/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\r\n")
  );
}

/**
 * What to write over a shared document: fields, or a function of the newest
 * version (null if it doesn't exist yet). Use the function for anything built
 * from what's there, like adding to a list: it's applied again if someone
 * else saved in between, so their change isn't overwritten.
 */
export type Patch = Record<string, unknown> | ((current: Record<string, unknown> | null) => Record<string, unknown>);
export type Write = (id: string, patch: Patch) => Promise<void>;
export function download(name: string, rows: unknown[][]) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv(rows)], { type: "text/csv;charset=utf-8" }));
  a.download = name + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
