import { z } from "zod";
import { PHOTO_LIMIT } from "./photo";
import { tbaGet, type TbaAccess } from "./tba";
import type { AiMatchPaths } from "./types";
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
export const QUESTION_KINDS = ["counter", "choice", "rating", "number", "text", "check"] as const;
export const fieldSchema = z
  .object({
    label: z.string().trim().min(1).max(50),
    kind: z.enum(QUESTION_KINDS),
    form: z.enum(["match", "pit"]),
    /** The choices for a "choice" question. */
    options: z.array(z.string().trim().min(1).max(30)).max(8).optional(),
  })
  .refine((q) => q.kind !== "choice" || (q.options?.length ?? 0) >= 2, { message: "Give a choice question at least two options, separated by commas." });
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
  /** "Don't pick" this team. */
  avoid: z.boolean().optional(),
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
    .max(PHOTO_LIMIT)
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

/** Everyone on the event's shifts, once each, in shift order: the names scouts pick from. */
export function shiftNames(plan: Plan | undefined): string[] {
  const seen = new Set<string>();
  return (plan?.shifts ?? [])
    .flatMap((s) => s.names.map((n) => n.trim()))
    .filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
}

const PLAYOFF = /^(ef|qf|sf|f)\d+m\d+$/;

/** Qualifications by number; playoffs ("sf2m1") keep the seats of the last shift; anything else has none. */
export function shiftFor(plan: Plan | undefined, match: string) {
  if (/^\d+$/.test(match)) return plan?.shifts.find((s) => +match >= s.from && +match <= s.to);
  if (!PLAYOFF.test(match)) return undefined;
  return plan?.shifts.reduce<Plan["shifts"][number] | undefined>((last, s) => (!last || s.to > last.to ? s : last), undefined);
}

function stationFor(plan: Plan | undefined, match: string, name: string, row?: Lineup) {
  const shift = shiftFor(plan, match);
  const index = shift?.names.findIndex((n) => n && n.toLowerCase() === name.trim().toLowerCase()) ?? -1;
  return {
    team: row?.teams[index],
    seat: seats[index],
    onBreak:
      !!shift && index === -1 && !!name.trim() && !!plan?.shifts.some((s) => s.names.some((n) => n.toLowerCase() === name.trim().toLowerCase())),
  };
}

/** Events hardly ever run this far ahead of the schedule, so a match due later than this hasn't been played. */
export const EARLY_MS = 60 * 60_000;

/**
 * Whether a report shows that its match was played. A mistyped match number
 * (66 for 6) mostly names a robot that isn't in that match, or one that was
 * still hours away when the report was saved.
 */
export function showsPlayed(report: { robotNumber: string; timestamp?: number }, row: { teams: string[]; time?: number }): boolean {
  if (!row.teams.includes(report.robotNumber)) return false;
  return !row.time || !report.timestamp || report.timestamp >= row.time * 1000 - EARLY_MS;
}

/**
 * The match to scout next. With a shift or a team it's the first one whose
 * robot has no report. Otherwise it's the first with a robot uncovered (the one
 * in this device's seat, if it has one) from the latest match anyone has
 * reported, so joining in the afternoon doesn't start at match 1.
 */
export function suggestedMatch(
  plan: Plan | undefined,
  reports: readonly { matchNumber: string; robotNumber: string; timestamp?: number }[],
  name: string,
  team?: string,
  seat?: string,
): string {
  if (!plan) return "";
  const covered = new Set(reports.map((r) => `${r.matchNumber}:${r.robotNumber}`));
  const latest = plan.schedule.map((row) => reports.some((r) => r.matchNumber === row.match && showsPlayed(r, row))).lastIndexOf(true);
  let earlier = "";
  let current = "";
  for (const [i, row] of plan.schedule.entries()) {
    const missing = (robot: string) => !covered.has(`${row.match}:${robot}`);
    if (team) {
      if (row.teams.includes(team) && missing(team)) return row.match;
      continue;
    }
    const station = stationFor(plan, row.match, name, row);
    if (station.team) {
      if (missing(station.team)) return row.match;
      continue;
    }
    const mine = seat ? row.teams[seats.indexOf(seat)] : undefined;
    if (station.onBreak || !(mine ? missing(mine) : row.teams.some(missing))) continue;
    if (i >= latest) current ||= row.match;
    else earlier ||= row.match;
  }
  return current || earlier;
}

// Filter only the read model. Sync, backups and mode changes need the original reports.
export function visibleReports(raw: ReportFeed) {
  return raw.settings?.matchScouting === "ai" ? [] : raw.reports;
}

/**
 * Who played in a match, red 1 to 3 then blue 1 to 3: from the schedule, or
 * else from Parallax's paths. Undefined when neither knows all six.
 */
export function lineupFor(feed: Pick<ReportFeed, "plan">, match: string, paths?: AiMatchPaths | null): string[] | undefined {
  const scheduled = feed.plan?.schedule.find((m) => m.match === match)?.teams;
  if (scheduled || !paths) return scheduled;
  const [red, blue] = (["red", "blue"] as const).map((side) => paths.robots.filter((r) => r.alliance === side).map((r) => r.team));
  return red!.length === 3 && blue!.length === 3 ? [...red!, ...blue!] : undefined;
}

/** The event whose AI results show while looking at `event`: the newest one until a coordinator selects an event. */
export function aiEvent(raw: ReportFeed, event: string): string | undefined {
  if (event || raw.settings?.activeEvent) return event || undefined;
  return (
    [...raw.ai, ...raw.aiMatches].sort((a, b) => b.updatedAt - a.updatedAt)[0]?.event ??
    [...raw.aiInsights].sort((a, b) => b.generatedAt - a.generatedAt)[0]?.event
  );
}

export function scopeFeed(raw: ReportFeed, event: string): ReportFeed {
  const reports = visibleReports(raw);
  if (raw.status === "demo") return { ...raw, reports };
  const active = raw.settings?.activeEvent;
  const latest = aiEvent(raw, event);
  const keepAi = (a: { event: string }) => (latest ? a.event === latest : !active);
  return {
    ...raw,
    event,
    plan: raw.plans?.find((p) => p.event === event),
    picks: raw.picks?.filter((p) => p.event === event),
    reports: reports.filter((r) => (r.event ?? "") === event),
    pits: raw.pits.filter((r) => (r.event ?? "") === event),
    removed: raw.removed?.filter((r) => (r.event ?? "") === event && (raw.settings?.matchScouting !== "ai" || "team" in r)),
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

/**
 * Everyone who has scouted or been assigned, for suggesting names. Assignments
 * match names whatever their case, so each name is listed once, spelled as on
 * a tablet if there is one.
 */
export function scoutNames(raw: ReportFeed): string[] {
  const names = new Map<string, string>();
  for (const name of [
    ...(raw.tablets ?? []).map((t) => t.scout),
    ...(raw.plans ?? []).flatMap((p) => p.shifts.flatMap((s) => s.names)),
    ...raw.reports.map((r) => r.scouterName),
    ...raw.pits.map((p) => p.scouterName),
  ]) {
    const trimmed = name.trim();
    const key = trimmed.toLowerCase();
    if (key && key !== "unknown" && !names.has(key)) names.set(key, trimmed);
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

/**
 * The schedule and team list from TBA's matches and teams. A match the
 * dashboard can't use is left out instead of failing the import: playoff
 * matches with no alliances yet, or an off-season "9999B" robot. `skipped`
 * counts the ones that did have teams.
 */
export function scheduleFromTba(matches: unknown, teams: unknown) {
  const side = z.object({ team_keys: z.array(z.string()) });
  const game = z.object({
    key: z.string(),
    comp_level: z.string(),
    match_number: z.number(),
    alliances: z.object({ red: side, blue: side }),
    time: z.number().nullish(),
  });
  const number = (s: string) => s.replace(/^frc/, "");
  const schedule: Lineup[] = [];
  let skipped = 0;
  for (const row of z.array(z.unknown()).parse(matches)) {
    const m = game.safeParse(row).data;
    const robots = m ? [...m.alliances.red.team_keys, ...m.alliances.blue.team_keys].map(number) : [];
    const parsed = lineup.safeParse({
      match: m?.comp_level === "qm" ? String(m.match_number) : m?.key.split("_").pop(),
      teams: robots,
      time: m?.time ?? undefined,
    });
    if (parsed.success) schedule.push(parsed.data);
    else if (!m || robots.length) skipped++;
  }
  schedule.sort((a, b) => (a.time ?? 0) - (b.time ?? 0) || byTeamNumber(a.match, b.match));
  const listed = z.array(z.object({ key: z.string() })).parse(teams).map((t) => number(t.key));
  const roster = [...new Set([...listed, ...schedule.flatMap((m) => m.teams)])].filter((t) => teamNumber.safeParse(t).success).sort(byTeamNumber);
  return { schedule, roster, skipped };
}

/**
 * An event's teams and matches from TBA, as fields for its plan. Before the
 * schedule is published only the roster is included, so a schedule entered by
 * hand isn't replaced by an empty one.
 */
export async function importEvent(event: string, access: TbaAccess) {
  const path = "event/" + eventKey.parse(event) + "/";
  const [games, teams] = await Promise.all([tbaGet(access, path + "matches/simple"), tbaGet(access, path + "teams/simple")]);
  const { schedule, roster, skipped } = scheduleFromTba(games, teams);
  if (!roster.length) throw Error("The Blue Alliance has no teams for " + event + " yet.");
  const patch: Pick<Plan, "roster"> & Partial<Pick<Plan, "schedule">> = schedule.length ? { roster, schedule } : { roster };
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const summary =
    count(roster.length, "team", "teams") +
    (schedule.length ? " and " + count(schedule.length, "match", "matches") + " imported." : skipped ? " imported." : " imported. The match schedule isn't published yet.") +
    (skipped ? ` ${count(skipped, "match", "matches")} left out: the lineup isn't six plain team numbers.` : "");
  return { patch, summary };
}

/** A season's events, for picking one by name. */
export async function seasonEvents(year: number, access: TbaAccess) {
  const events = z.array(z.object({ key: z.string(), name: z.string() })).parse(await tbaGet(access, `events/${year}/simple`));
  return events.sort((a, b) => a.name.localeCompare(b.name));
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
