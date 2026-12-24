/** Where Parallax is with the event's match videos, across every GPU working on them. */
import { analysedMatches, type Game } from "./games";
import { matchRank } from "./stats";
import { gpuOnline } from "./teamdocs";
import type { ReportFeed } from "./useReports";

/** `waiting`: played, with no results yet. `upcoming`: not played. */
export type VideoState = "done" | "working" | "failed" | "waiting" | "upcoming";

export interface VideoJob {
  match: string;
  /** 0 to 1, when the GPU says. */
  progress: number | null;
  message: string | null;
  machine: string;
  /** Time left at the usual pace, in ms. */
  left: number | null;
}

export interface VideoBoard {
  cells: { match: string; state: VideoState }[];
  jobs: VideoJob[];
  counts: Record<VideoState, number>;
  /** How many matches have results. A machine may have done some whose results haven't arrived. */
  done: number;
  /** How many there are, when that's known. */
  of: number | null;
  /** The usual time for one match, in ms. */
  each: number | null;
  /** Time to get through the videos of every match played so far, in ms. */
  behind: number | null;
  /** The newest videos, latest first. */
  latest: { match: string; result: "done" | "failed" | null; status: string; ms: number | null; at: number | null; machine: string }[];
  sent: { at: number; teams?: number; error: string | null } | null;
}

/** "2026code_qm12" is "12" in a schedule, and "2026code_sf2m1" is "sf2m1". */
export const matchOf = (key: string) => key.slice(key.lastIndexOf("_") + 1).replace(/^qm(?=\d+$)/, "");

/** How a video ended, in the words Parallax uses. Null while it's queued or being worked on, or if it was called off. */
const resultOf = (status: string | null): "done" | "failed" | null =>
  /^(complete|completed|done|finished)$/i.test(status ?? "") ? "done" : /error|fail/i.test(status ?? "") ? "failed" : null;

/**
 * `feed` and `games` are one event's. A run isn't: it can be on another event,
 * so its matches only count when it's on `feed.event`. Null when there's nothing
 * to say about the event's videos.
 */
export function videoBoard(feed: Pick<ReportFeed, "event" | "ai" | "aiMatches" | "gpus">, games: Game[], now: number): VideoBoard | null {
  const machines = feed.gpus.filter((g) => g.parallax || g.runner).sort((a, b) => b.updatedAt - a.updatedAt);
  const online = machines.filter((g) => gpuOnline(g, now));
  const analysed = analysedMatches(feed);
  if (!analysed.size && !machines.length) return null;

  const paces = online.flatMap((g) => g.parallax?.avgMatchS ?? []);
  const each = paces.length ? (paces.reduce((a, b) => a + b, 0) / paces.length) * 1000 : null;

  const jobs: VideoJob[] = [];
  for (const g of online) {
    const job = g.parallax?.job;
    if (!job?.match) continue;
    const match = matchOf(job.match);
    if (jobs.some((j) => j.match === match)) continue;
    const pace = g.parallax!.avgMatchS;
    jobs.push({
      match,
      progress: job.progress,
      message: job.message ?? null,
      machine: g.name,
      left: job.progress !== null && pace ? Math.max(0, 1 - job.progress) * pace * 1000 : null,
    });
  }
  // A run lists what each rented GPU is on, even before that GPU reports for itself.
  for (const g of online)
    for (const p of g.runner?.endedAt === null && (!g.runner.event || !feed.event || g.runner.event === feed.event) ? g.runner.pods : []) {
      if (!p.match || jobs.some((j) => j.match === matchOf(p.match!))) continue;
      jobs.push({ match: matchOf(p.match), progress: null, message: null, machine: g.name, left: null });
    }

  const latest = machines
    .flatMap((g) =>
      (g.parallax?.recent ?? []).flatMap((r) =>
        r.match
          ? [{ match: matchOf(r.match), result: resultOf(r.status), status: r.status ?? "", ms: r.seconds === null ? null : r.seconds * 1000, at: r.at, machine: g.name }]
          : [],
      ),
    )
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const last = new Map([...latest].reverse().map((r) => [r.match, r]));

  const played = new Map(games.map((g) => [g.match, g.played]));
  const matches = [...new Set([...played.keys(), ...analysed, ...last.keys(), ...jobs.map((j) => j.match)])];
  if (matches.length > played.size) matches.sort((a, b) => matchRank(a) - matchRank(b));
  const working = new Set(jobs.map((j) => j.match));
  const cells = matches.map((match) => {
    const recent = last.get(match);
    const state: VideoState = working.has(match)
      ? "working"
      : analysed.has(match) || recent?.result === "done"
        ? "done"
        : recent?.result === "failed"
          ? "failed"
          : // A video in the queue means the match has been played.
            recent || played.get(match)
            ? "waiting"
            : "upcoming";
    return { match, state };
  });
  const counts: Record<VideoState, number> = { done: 0, working: 0, failed: 0, waiting: 0, upcoming: 0 };
  for (const c of cells) counts[c.state]++;

  const scheduled = Math.max(0, ...machines.map((g) => g.parallax?.scheduled ?? 0));
  const of = games.length ? matches.length : scheduled || null;
  const done = Math.min(of ?? Infinity, Math.max(counts.done, ...machines.map((g) => g.parallax?.analysed ?? 0)));
  const left = jobs.map((j) => j.left ?? each ?? 0);
  const behind = each && jobs.length && games.length ? (counts.waiting * each + left.reduce((a, b) => a + b, 0)) / jobs.length : null;

  const imports = machines.flatMap((g) => g.parallax?.lastImport ?? []).sort((a, b) => b.at - a.at);
  return { cells, jobs, counts, done, of, each, behind, latest: latest.slice(0, 8), sent: imports[0] ?? null };
}
