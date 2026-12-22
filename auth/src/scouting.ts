/**
 * Alerts about the scouting itself, for teams that turned them on:
 *
 * - picks: a team on the pick list (a favorite, or marked first or second
 *   pick, and not yet drafted) gets a new report showing a problem, like a
 *   breakdown. Someone should look before alliance selection.
 * - underrated: a team the scouts rate in their top quarter that Statbotics
 *   puts in the event's bottom half. Each team is mentioned once per event,
 *   and a team at its first event is called out (Statbotics knows little yet).
 *
 * Tablets write reports straight to the team's database, so the cron reads
 * each watching team's changes feed since last time, at its active event. Only
 * a few teams are read per run (a Worker run has a subrequest budget), oldest
 * first, so every team is read every few runs.
 */
import { CHANNELS, getAlerts, notify, routed, updateAlerts, type AlertsDoc } from "./alerts";
import type { Env } from "./env";
import { Store, teamDb } from "./store";

/** Statbotics' API (statbotics.io points here); keyless. */
export const STATBOTICS_API = "https://api-statbotics.popcornpenguins.com/v3";
const NORMAL = ["", "none", "none / normal operation", "played heavy defense"];
/** Scouted matches a team needs before it can be called underrated. */
const MIN_MATCHES = 3;
const MAX_LINES = 12;

interface Report {
  _id: string;
  _deleted?: boolean;
  type?: string;
  event?: string;
  matchNumber?: string;
  robotNumber?: string;
  scouterName?: string;
  special?: string;
  text?: string;
  autoPerformance?: string;
  pointScoring?: string;
}

interface Pick {
  type?: string;
  team?: string;
  event?: string;
  favorite?: boolean;
  preference?: string;
  selected?: boolean;
}

/** Same as the dashboard's isFlagged (web/src/lib/stats.ts). */
export const flagged = (r: Pick<Report, "special">) => !NORMAL.includes((r.special ?? "").trim().toLowerCase());

const num = (v: unknown) => {
  const n = Number.parseFloat(String(v ?? ""));
  return Number.isNaN(n) ? null : n;
};
const avg = (xs: (number | null)[]) => {
  const ys = xs.filter((x): x is number => x !== null);
  return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : null;
};
const matchLabel = (m: string) => (/^\d+$/.test(m) ? `Q${m}` : m.toUpperCase());

/**
 * Each team's composite at the event, as the dashboard works it out
 * (web/src/lib/stats.ts): observers of the same match averaged first, then
 * (auto × 0.75 + teleop) / 2 over its matches.
 */
export function composites(reports: Report[]): Map<string, { composite: number; matches: number }> {
  const games = new Map<string, Report[]>();
  for (const r of reports) {
    if (!r.robotNumber || !r.matchNumber) continue;
    const key = `${r.robotNumber}|${r.matchNumber}`;
    games.set(key, [...(games.get(key) ?? []), r]);
  }
  const byTeam = new Map<string, { auto: number | null; teleop: number | null }[]>();
  for (const rows of games.values()) {
    const team = rows[0]!.robotNumber!;
    const game = { auto: avg(rows.map((r) => num(r.autoPerformance))), teleop: avg(rows.map((r) => num(r.pointScoring))) };
    byTeam.set(team, [...(byTeam.get(team) ?? []), game]);
  }
  const out = new Map<string, { composite: number; matches: number }>();
  for (const [team, list] of byTeam) {
    const a = avg(list.map((g) => g.auto)) ?? 0;
    const t = avg(list.map((g) => g.teleop)) ?? 0;
    out.set(team, { composite: (a * 0.75 + t) / 2, matches: list.length });
  }
  return out;
}

interface Epa {
  rank: number;
  of: number;
  firstEvent: boolean;
}

/** Statbotics' EPA rank of every team at the event, or null if it can't be had. */
async function epaRanks(event: string): Promise<Map<string, Epa> | null> {
  try {
    const res = await fetch(`${STATBOTICS_API}/team_events?${new URLSearchParams({ event, limit: "1000" })}`, {
      headers: { Accept: "application/json", "User-Agent": "resonance-scouting-auth" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const rows = (await res.json()) as { team?: unknown; first_event?: unknown; epa?: { total_points?: unknown } }[];
    if (!Array.isArray(rows)) return null;
    const teams = rows
      .map((r) => ({ team: String(r.team ?? ""), epa: num(r.epa?.total_points), first: r.first_event === true }))
      .filter((r) => /^\d+$/.test(r.team) && r.epa !== null)
      .sort((a, b) => b.epa! - a.epa!);
    return new Map(teams.map((t, i) => [t.team, { rank: i + 1, of: teams.length, firstEvent: t.first }]));
  } catch {
    return null;
  }
}

/** Teams in the scouts' top quarter (with enough matches) that Statbotics ranks in the bottom half, best first. */
export function underrated(
  scouted: Map<string, { composite: number; matches: number }>,
  epa: Map<string, Epa>,
): { team: string; scoutRank: number; of: number; composite: number; epa: Epa }[] {
  const ranked = [...scouted.entries()].filter(([, s]) => s.matches >= MIN_MATCHES).sort((a, b) => b[1].composite - a[1].composite);
  const top = Math.max(1, Math.ceil(ranked.length / 4));
  return ranked
    .slice(0, top)
    .map(([team, s], i) => ({ team, scoutRank: i + 1, of: ranked.length, composite: s.composite, epa: epa.get(team)! }))
    .filter((t) => t.epa && t.epa.rank > t.epa.of / 2);
}

/** Wants the watcher: one of its kinds goes somewhere the team actually linked. */
export const watching = (doc: AlertsDoc): boolean => routedAnywhere(doc, "picks") || routedAnywhere(doc, "underrated");

/** Reads one team's new reports and sends what's worth sending. */
export async function watchTeam(env: Env, store: Store, n: number, now = Date.now()): Promise<void> {
  const db = teamDb(n);
  const doc = await getAlerts(store, n);
  const settings = await store.couch.get<{ activeEvent?: string }>(db, "team-settings");
  const event = settings?.activeEvent ?? "";
  const w = doc.watch;
  if (!event) {
    await updateAlerts(store, n, (d) => ({ ...d, watch: { event: "", seq: "", underrated: [], at: now } }));
    return;
  }
  if (!w || w.event !== event || !w.seq) {
    // A new event (or a first look): start from now, rather than alerting about everything already there.
    const res = await store.couch.request("GET", `/${encodeURIComponent(db)}/_changes?since=now&limit=0`);
    const seq = res.ok ? String(((await res.json()) as { last_seq?: unknown }).last_seq ?? "") : "";
    await updateAlerts(store, n, (d) => ({ ...d, watch: { event, seq, underrated: w?.event === event ? w.underrated : [], at: now } }));
    return;
  }
  const res = await store.couch.request("GET", `/${encodeURIComponent(db)}/_changes?${new URLSearchParams({ since: w.seq, include_docs: "true", limit: "1000" })}`);
  if (!res.ok) return;
  const feed = (await res.json()) as { results?: { doc?: Report }[]; last_seq?: unknown };
  const fresh = (feed.results ?? [])
    .map((r) => r.doc)
    .filter((d): d is Report => !!d && !d._deleted && d.type === "match" && d.event === event && !!d.robotNumber);
  let mentioned = w.underrated;

  if (fresh.length && routedAnywhere(doc, "picks")) {
    const picks = await store.couch.find<Pick>(db, { type: "pick", event });
    const wanted = new Map(
      picks
        .filter((p) => p.team && !p.selected && (p.favorite || p.preference === "First" || p.preference === "Second"))
        .map((p) => [p.team!, p.preference === "First" || p.preference === "Second" ? `${p.preference.toLowerCase()} pick` : "favorite"]),
    );
    const trouble = fresh.filter((r) => wanted.has(r.robotNumber!) && flagged(r));
    if (trouble.length) {
      const lines = trouble.slice(0, MAX_LINES).map((r) => {
        const note = (r.text ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
        return `• ${r.robotNumber} (${wanted.get(r.robotNumber!)}), ${matchLabel(String(r.matchNumber ?? "?"))}: ${r.special}${note ? `. "${note}"` : ""}${r.scouterName ? ` (${r.scouterName})` : ""}`;
      });
      const teams = [...new Set(trouble.map((r) => r.robotNumber!))];
      await notify(env, store, n, {
        kind: "picks",
        title: teams.length === 1 ? `Pick-list team ${teams[0]} had a problem` : `${teams.length} pick-list teams had problems`,
        body: [...lines, ...(trouble.length > MAX_LINES ? [`…and ${trouble.length - MAX_LINES} more.`] : []), "", `At ${event}. Check them on the Strategy page before alliance selection.`].join("\n"),
        path: "#/strategy",
      });
    }
  }

  if (fresh.length && routedAnywhere(doc, "underrated")) {
    const epa = await epaRanks(event);
    if (epa) {
      const reports = await store.couch.find<Report>(db, { type: "match", event });
      const found = underrated(composites(reports), epa).filter((t) => !mentioned.includes(t.team));
      if (found.length) {
        mentioned = [...mentioned, ...found.map((t) => t.team)];
        const lines = found.slice(0, MAX_LINES).map(
          (t) =>
            `• ${t.team}: your scouts rank it #${t.scoutRank} of ${t.of} (composite ${t.composite.toFixed(2)}); Statbotics EPA puts it #${t.epa.rank} of ${t.epa.of}` +
            (t.epa.firstEvent ? ". First event, so Statbotics has little to go on." : "."),
        );
        await notify(env, store, n, {
          kind: "underrated",
          title: found.length === 1 ? `Team ${found[0]!.team} may be underrated` : `${found.length} teams may be underrated`,
          body: [...lines, "", `At ${event}. Worth a look on the Teams page.`].join("\n"),
          path: found.length === 1 ? `#/teams/${found[0]!.team}` : "#/teams",
        });
      }
    }
  }

  const seq = String(feed.last_seq ?? w.seq);
  await updateAlerts(store, n, (d) => ({ ...d, watch: { event, seq, underrated: mentioned, at: now } }));
}

const routedAnywhere = (doc: AlertsDoc, kind: "picks" | "underrated") => {
  const linked = { discord: !!doc.discord, slack: !!doc.slack, email: !!doc.email?.recipients.length };
  return CHANNELS.some((c) => linked[c] && routed(doc, kind, c));
};

/** The cron: a few watching teams per run, the longest unread first. */
export async function sweepScoutingAlerts(env: Env, batch = 2, now = Date.now()): Promise<number> {
  if (!env.GPU_KEYS_SECRET) return 0;
  const store = new Store(env);
  const docs = (await store.couch.byPrefix<AlertsDoc>(store.db, "alerts:")).filter((d) => d.type === "alerts" && watching(d));
  const due = docs.sort((a, b) => (a.watch?.at ?? 0) - (b.watch?.at ?? 0)).slice(0, batch);
  for (const d of due) {
    try {
      await watchTeam(env, store, d.team, now);
    } catch (e) {
      console.error(`scouting alerts for team ${d.team}`, e);
      // Don't let one broken team hold the front of the queue.
      await updateAlerts(store, d.team, (x) => ({ ...x, watch: { ...(x.watch ?? { event: "", seq: "", underrated: [] }), at: now } })).catch(() => {});
    }
  }
  return due.length;
}

