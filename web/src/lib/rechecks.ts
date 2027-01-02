import { z } from "zod";
import type { Patch } from "./events";
import { gpuOnline } from "./teamdocs";
import type { ReportFeed } from "./useReports";

const matchKey = z.string().regex(/^[a-z0-9]{1,12}$/);
/** What the team said (`recheck-<event>`): matches for AI to check again, and robots ("16/1410") that weren't in theirs. */
const asked = z.object({
  type: z.literal("recheck"),
  event: z.string(),
  matches: z.record(matchKey, z.object({ at: z.number(), by: z.string().catch("") })),
  absent: z.record(z.string().regex(/^[a-z0-9]{1,12}\/\d{1,5}[A-Z]?$/), z.object({ at: z.number(), by: z.string().catch("") })).optional(),
});
/** How those went (`ai-recheck-<event>`, written by the machines): `asked` is the request's `at`. */
const told = z.object({
  type: z.literal("ai-recheck"),
  event: z.string(),
  matches: z.record(matchKey, z.object({ asked: z.number(), state: z.enum(["running", "done", "failed"]), at: z.number() })),
});
export type RecheckDoc = z.infer<typeof asked> | z.infer<typeof told>;
export const toRecheck = (doc: Record<string, unknown> | undefined): RecheckDoc | null =>
  (doc?.type === "recheck" ? asked.safeParse(doc).data : doc?.type === "ai-recheck" ? told.safeParse(doc).data : null) ?? null;

export interface Recheck {
  state: "waiting" | "running" | "done" | "failed";
  /** When it was asked for, or when that state was reported. */
  at: number;
}

/** A machine that stopped without saying so gives its match up after this (RECHECK_CLAIM_S in parallax_runner.py). */
const CLAIM_MS = 90 * 60_000;

/** Where each match someone asked AI to check again is. */
export function rechecks(feed: Pick<ReportFeed, "rechecks">, event: string, now: number): Map<string, Recheck> {
  const docs = feed.rechecks?.filter((d) => d.event === event) ?? [];
  const reports = docs.find((d) => d.type === "ai-recheck")?.matches as z.infer<typeof told>["matches"] | undefined;
  const requests = docs.find((d) => d.type === "recheck")?.matches as z.infer<typeof asked>["matches"] | undefined;
  return new Map(
    Object.entries(requests ?? {}).map(([match, { at }]): [string, Recheck] => {
      const last = reports?.[match];
      if (last?.asked !== at || (last.state === "running" && now - last.at > CLAIM_MS)) return [match, { state: "waiting", at }];
      return [match, { state: last.state, at: last.at }];
    }),
  );
}

/** The robots ("16/1410") someone said weren't in their match. */
export const didntPlay = (feed: Pick<ReportFeed, "rechecks">, event: string): Set<string> =>
  new Set(feed.rechecks?.flatMap((d) => (d.type === "recheck" && d.event === event ? Object.keys(d.absent ?? {}) : [])));

/** Says a robot wasn't in its match, or takes that back. */
export const sayAbsent = (event: string, match: string, team: string, was: boolean, by: string, now: number): Patch => (current) => {
  const { [`${match}/${team}`]: _, ...absent } = (current?.absent ?? {}) as Record<string, unknown>;
  return { type: "recheck", event, matches: current?.matches ?? {}, absent: was ? { ...absent, [`${match}/${team}`]: { at: now, by } } : absent };
};

/** Asks for `matches`, keeping everyone else's requests. */
export const askAgain = (event: string, matches: string[], by: string, now: number): Patch => (current) => ({
  type: "recheck",
  event,
  matches: { ...(current?.matches as object | undefined), ...Object.fromEntries(matches.map((m) => [m, { at: now, by }])) },
});

export const cancelRecheck = (event: string, match: string): Patch => (current) => {
  const { [match]: _, ...matches } = (current?.matches ?? {}) as Record<string, unknown>;
  return { type: "recheck", event, matches };
};

/** Whether a machine is analysing the event now: "old" ones don't know about checking matches again. */
export function videoRun(feed: Pick<ReportFeed, "gpus">, event: string, now: number): "on" | "old" | "off" {
  const on = feed.gpus.filter((g) => g.runner?.event === event && ["starting", "running"].includes(g.runner.state) && gpuOnline(g, now));
  return on.some((g) => g.runner!.rechecks) ? "on" : on.length ? "old" : "off";
}
