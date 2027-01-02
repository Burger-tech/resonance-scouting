import { z } from "zod";
import { eventKey, teamNumber, metadata, type Extra, type Plan } from "./events";
import { canonicalNumber, toMatchReport } from "./couch";
import type {
  AiHeatmap,
  AiMatchPaths,
  AiMatchRow,
  AiStats,
  CameraCheck,
  GpuReading,
  GpuStatus,
  MatchScoutingMode,
  ParallaxStatus,
  MatchReport,
  PitReport,
  RunnerState,
  RunnerStatus,
  GpuSource,
  TeamSettings,
  UsbSync,
  UsbTablet,
  VideoEngine,
} from "./types";

/**
 * Everything in a team database besides match reports: pit reports, Parallax
 * AI results, GPU status and the team settings document. Parsers return null
 * for anything that isn't theirs and never trust a field's type.
 */

export const SETTINGS_ID = "team-settings";

export const DRIVETRAINS = ["Swerve", "Tank", "Mecanum", "Other"] as const;
export const AUTO_STARTS = ["Left", "Center", "Right"] as const;
export const AUTO_ROUTINES = ["None", "1", "2", "3+"] as const;
export const ENDGAMES = ["None", "Park", "Low climb", "Mid climb", "High climb"] as const;

export const MODES: { id: MatchScoutingMode; label: string; detail: string }[] = [
  { id: "both", label: "People and AI", detail: "Scouts cover matches and pits; Parallax adds its numbers alongside." },
  { id: "ai", label: "AI does matches", detail: "Show only Parallax match results and pit reports. Manual matches stay saved but hidden." },
  { id: "people", label: "People only", detail: "No AI. Scouts cover every match." },
];

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown, fallback = ""): string => (v === undefined || v === null ? fallback : String(v));
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

const docId = (doc: Record<string, unknown>) => String(doc._id ?? "");

/** A removed report's `type`. Everything that reads reports looks for "match" or "pit", so it skips these. */
const REMOVED = { "removed-match": "match", "removed-pit": "pit" } as const;

/** A report an admin took out of the event. It stays in the database, so it can be restored and a tablet can't upload it again. */
export type RemovedReport = (MatchReport | PitReport) & { removed: { by: string; at: number } };

export function toRemovedReport(doc: Record<string, unknown> | undefined): RemovedReport | null {
  const type = REMOVED[doc?.type as keyof typeof REMOVED];
  if (!doc || !type) return null;
  const report = type === "match" ? toMatchReport({ ...doc, type }) : toPitReport({ ...doc, type });
  const by = (doc.removed ?? {}) as Record<string, unknown>;
  return report && { ...report, removed: { by: text(by.by, "Unknown"), at: num(by.at) ?? 0 } };
}

/** What to write over a report to remove it. `_rev`: only the version on screen, not one someone just corrected. */
export const removal = (report: MatchReport | PitReport, by: string) => ({
  type: "robotNumber" in report ? "removed-match" : "removed-pit",
  removed: { by, at: Date.now() },
  _rev: report.rev,
});

/** What to write over a removed report to put it back; `undefined` drops the field. */
export const restoration = (report: RemovedReport) => ({
  type: "robotNumber" in report ? "match" : "pit",
  removed: undefined,
  _rev: report.rev,
});

export function toPitReport(doc: Record<string, unknown> | undefined): PitReport | null {
  if (!doc || doc.type !== "pit") return null;
  const team = canonicalNumber(text(doc.team).trim());
  if (!team) return null;
  return {
    ...metadata(doc),
    id: docId(doc),
    team,
    scouterName: text(doc.scouterName, "Unknown").trim() || "Unknown",
    scoutingTeam: text(doc.scoutingTeam).trim(),
    timestamp: num(doc.timestamp) ?? 0,
    drivetrain: text(doc.drivetrain),
    weightLb: num(doc.weightLb),
    autoStarts: strs(doc.autoStarts),
    autoRoutines: text(doc.autoRoutines),
    scoring: text(doc.scoring),
    endgame: text(doc.endgame),
    notes: text(doc.notes),
  };
}

const rank = z.number().int().positive();
const rankedTeam = z.object({ team: teamNumber, rank, reason: z.string().trim() });
const uniqueRanks = (rows: { team: string; rank: number }[]) =>
  new Set(rows.map((r) => r.team)).size === rows.length && new Set(rows.map((r) => r.rank)).size === rows.length;
const timestamp = z.number().int().nonnegative().max(8.64e15);
const insightsSchema = z.object({
  _id: z.string(),
  type: z.literal("ai-insights"),
  version: z.literal(1),
  event: eventKey,
  ownTeam: teamNumber.nullable(),
  generatedAt: timestamp,
  model: z.string(),
  device: z.enum(["cuda", "cpu", "api"]),
  seconds: z.number().nonnegative(),
  inputsHash: z.string(),
  source: z.enum(["llm", "baseline"]),
  rankings: z.array(rankedTeam.extend({ baselineRank: rank })).refine(uniqueRanks),
  picks: z.array(rankedTeam.extend({ role: z.enum(["first", "second", "either"]) })).refine(uniqueRanks),
  summary: z.string(),
  notes: z.array(z.string()),
});
export type AiInsights = z.infer<typeof insightsSchema>;

export function toAiInsights(doc: Record<string, unknown> | undefined): AiInsights | null {
  if (doc?.type !== "ai-insights") return null;
  const data = insightsSchema.safeParse(doc).data;
  // The agent's slug collapses runs of punctuation to one hyphen.
  if (!data || data._id !== "ai-insights-" + data.event.replace(/[-_]+/g, "-").replace(/-$/, "")) return null;
  return data;
}

const insightsStatus = z.object({
  installed: z.boolean().optional(),
  provider: z.enum(["anthropic", "openai"]).nullish().catch(undefined),
  via: z.enum(["chatgpt", "claude", "key"]).nullish().catch(undefined),
  covering: z.boolean().optional().catch(undefined),
  event: eventKey.nullish().catch(undefined),
  nextAt: timestamp.nullish().catch(undefined),
  state: z.enum(["off", "waiting", "running", "ok", "skipped", "error"]),
  at: timestamp.nullable(),
  message: z.string(),
  model: z.string().nullable(),
  device: z.string().nullable(),
});

function aiRow(v: unknown): AiMatchRow | null {
  const r = obj(v);
  if (!r) return null;
  return {
    key: text(r.key),
    match: text(r.match, "?"),
    level: text(r.level, "qm"),
    alliance: typeof r.alliance === "string" ? r.alliance : null,
    station: num(r.station),
    coverage: num(r.coverage),
    counted: r.counted === true,
    cyclesTeleop: num(r.cyclesTeleop),
    cyclesAuto: num(r.cyclesAuto),
    avgSpeed: num(r.avgSpeed),
    movingFrac: num(r.movingFrac),
    oppSideS: num(r.oppSideS),
    autoCoverage: num(r.autoCoverage),
    routine: num(r.routine),
  };
}

export function toAiStats(doc: Record<string, unknown> | undefined): AiStats | null {
  if (!doc || doc.type !== "ai") return null;
  const team = canonicalNumber(text(doc.team).trim());
  const event = text(doc.event).trim();
  if (!team || !event) return null;
  const summary = obj(doc.summary) ?? {};
  const ranks: AiStats["ranks"] = {};
  for (const [k, v] of Object.entries(obj(doc.ranks) ?? {})) {
    const r = obj(v);
    if (r) ranks[k] = { rank: num(r.rank), of: num(r.of) ?? 0 };
  }
  const field = Array.isArray(doc.field) && doc.field.length === 2 && doc.field.every((n) => typeof n === "number") ? (doc.field as [number, number]) : null;
  return {
    id: docId(doc),
    event,
    team,
    generatedAt: typeof doc.generatedAt === "string" ? doc.generatedAt : null,
    updatedAt: num(doc.updatedAt) ?? 0,
    metrics: strs(doc.metrics),
    summary: Object.fromEntries(Object.entries(summary).filter(([, v]) => typeof v === "number" || typeof v === "boolean" || v === null)),
    ranks,
    routines: (Array.isArray(doc.routines) ? doc.routines : []).flatMap((v) => {
      const r = obj(v);
      if (!r) return [];
      const path = (Array.isArray(r.path) ? r.path : []).filter(
        (p): p is [number, number] => Array.isArray(p) && p.length >= 2 && typeof p[0] === "number" && typeof p[1] === "number",
      );
      return [{ id: num(r.id), count: num(r.count), durationS: num(r.durationS), path }];
    }),
    heatmap: aiHeatmap(doc.heatmap),
    field,
    matches: (Array.isArray(doc.matches) ? doc.matches : []).map(aiRow).filter((r): r is AiMatchRow => !!r),
  };
}

const isTriple = (c: unknown): c is [number, number, number] =>
  Array.isArray(c) && c.length >= 3 && c.slice(0, 3).every((n) => typeof n === "number" && Number.isFinite(n));
const isPoint = (p: unknown): p is [number, number] =>
  Array.isArray(p) && p.length >= 2 && typeof p[0] === "number" && typeof p[1] === "number";
const fieldSize = (v: unknown): [number, number] | null =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && n > 0) ? (v as [number, number]) : null;

function aiHeatmap(v: unknown): AiHeatmap | null {
  const h = obj(v);
  const cellM = num(h?.cellM);
  if (!h || !cellM || cellM <= 0) return null;
  const cells = (Array.isArray(h.cells) ? h.cells : []).filter(isTriple).map((c) => [c[0], c[1], c[2]] as [number, number, number]);
  return cells.length ? { cellM, seconds: num(h.seconds) ?? cells.reduce((a, c) => a + c[2], 0), cells } : null;
}

/** Robot paths for one analysed match (`ai-match-*`), or null. */
export function toAiMatch(doc: Record<string, unknown> | undefined): AiMatchPaths | null {
  if (!doc || doc.type !== "ai-match") return null;
  const event = text(doc.event).trim();
  const key = text(doc.key).trim();
  if (!event || !key) return null;
  return {
    id: docId(doc),
    event,
    key,
    match: text(doc.match, key),
    field: fieldSize(doc.field),
    autoS: num(doc.autoS),
    updatedAt: num(doc.updatedAt) ?? 0,
    robots: (Array.isArray(doc.robots) ? doc.robots : []).flatMap((v) => {
      const r = obj(v);
      const team = canonicalNumber(text(r?.team).trim());
      if (!r || !team) return [];
      const alliance = r.alliance === "red" || r.alliance === "blue" ? r.alliance : null;
      const pieces = (Array.isArray(r.pieces) ? r.pieces : []).flatMap((pv) => {
        const piece = obj(pv);
        const points = (Array.isArray(piece?.points) ? piece.points : []).filter(isPoint).map((p) => [p[0], p[1]] as [number, number]);
        if (!piece || points.length < 2) return [];
        // Times only when every point has one, rising, so a replay can trust them.
        const times = Array.isArray(piece.times) ? piece.times : null;
        const timed = !!times && times.length === points.length && times.every((t, i) => typeof t === "number" && Number.isFinite(t) && (i === 0 || t >= (times[i - 1] as number)));
        return [timed ? { auto: piece.auto === true, points, times: times as number[] } : { auto: piece.auto === true, points }];
      });
      return [{ team, alliance, station: num(r.station), seenS: num(r.seenS), pieces }];
    }),
  };
}

function gpuReading(v: unknown, i: number): GpuReading | null {
  const g = obj(v);
  if (!g) return null;
  return {
    index: num(g.index) ?? i,
    name: text(g.name, "GPU"),
    util: num(g.util),
    memUsedMb: num(g.memUsedMb),
    memTotalMb: num(g.memTotalMb),
    tempC: num(g.tempC),
    powerW: num(g.powerW),
    powerLimitW: num(g.powerLimitW),
    fanPct: num(g.fanPct),
    clockMhz: num(g.clockMhz),
  };
}

function parallaxBlock(v: unknown): ParallaxStatus | null {
  const p = obj(v);
  if (!p) return null;
  const job = obj(p.job);
  const imp = obj(p.lastImport);
  return {
    url: text(p.url),
    reachable: p.reachable !== false,
    error: typeof p.error === "string" ? p.error : null,
    event: typeof p.event === "string" ? p.event : null,
    eventName: typeof p.eventName === "string" ? p.eventName : null,
    job: job
      ? {
          id: text(job.id),
          status: typeof job.status === "string" ? job.status : null,
          match: typeof job.match === "string" ? job.match : null,
          progress: num(job.progress),
          message: typeof job.message === "string" ? job.message : null,
          startedAt: num(job.startedAt),
          jevUsd: num(job.jevUsd),
        }
      : null,
    analysed: num(p.analysed) ?? 0,
    failed: num(p.failed) ?? 0,
    scheduled: num(p.scheduled),
    avgMatchS: num(p.avgMatchS),
    lastDoneAt: num(p.lastDoneAt),
    teams: (Array.isArray(p.teams) ? p.teams : []).map(String).filter((t) => /^\d{1,5}$/.test(t)),
    recent: (Array.isArray(p.recent) ? p.recent : []).flatMap((v) => {
      const r = obj(v);
      return r
        ? [{ match: typeof r.match === "string" ? r.match : null, status: typeof r.status === "string" ? r.status : null, seconds: num(r.seconds), at: num(r.at) }]
        : [];
    }),
    lastImport: imp
      ? {
          at: num(imp.at) ?? 0,
          event: typeof imp.event === "string" ? imp.event : undefined,
          teams: num(imp.teams) ?? undefined,
          written: num(imp.written) ?? undefined,
          matches: num(imp.matches) ?? undefined,
          error: typeof imp.error === "string" ? imp.error : null,
        }
      : null,
  };
}

const RUNNER_STATES: RunnerState[] = ["idle", "starting", "running", "stopping", "finishing", "error"];
const strOrNull = (v: unknown) => (typeof v === "string" && v ? v : null);

function engineBlock(v: unknown): VideoEngine | null {
  const e = obj(v);
  if (!e) return null;
  const camera = obj(e.camera);
  return {
    choice: e.choice === "fvs" ? "fvs" : "parallax",
    state: e.state === "installing" || e.state === "failed" || e.state === "ready" ? e.state : "off",
    message: strOrNull(e.message),
    event: strOrNull(e.event),
    supported: e.supported !== false,
    camera: camera && typeof camera.fit === "string" && typeof camera.match === "string" ? { fit: camera.fit, match: camera.match } : null,
    cameraReady: e.cameraReady === true,
    fvs: num(e.fvs) ?? 0,
    parallax: num(e.parallax) ?? 0,
    recent: (Array.isArray(e.recent) ? e.recent : []).flatMap((v) => {
      const r = obj(v);
      return r && typeof r.match === "string"
        ? [{ match: r.match, engine: r.engine === "fvs" ? ("fvs" as const) : ("parallax" as const), seconds: num(r.seconds), reason: strOrNull(r.reason) }]
        : [];
    }),
  };
}

/** The picture of a camera check ("ai-camera-<runner>"). Only an inline JPEG, so nothing is fetched from elsewhere. */
export function toCameraCheck(doc: Record<string, unknown> | undefined): CameraCheck | null {
  if (doc?.type !== "ai-camera" || typeof doc.runner !== "string" || typeof doc.fit !== "string") return null;
  if (typeof doc.image !== "string" || !doc.image.startsWith("data:image/jpeg;base64,")) return null;
  return { runner: doc.runner, fit: doc.fit, image: doc.image };
}

function runnerBlock(v: unknown): RunnerStatus | null {
  const r = obj(v);
  if (!r || typeof r.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(r.id)) return null;
  const limits = obj(r.limits);
  const state = RUNNER_STATES.includes(r.state as RunnerState) ? (r.state as RunnerState) : "idle";
  return {
    id: r.id,
    mode: r.mode === "local" ? "local" : "runpod",
    insightsOnly: r.mode === "local" && r.insightsOnly === true,
    controlId: text(r.controlId, `runner-${r.id}`),
    state,
    step: strOrNull(r.step),
    event: strOrNull(r.event),
    gpu: strOrNull(r.gpu),
    count: num(r.count),
    hours: num(r.hours),
    startedAt: num(r.startedAt),
    endedAt: num(r.endedAt),
    runtimeMs: num(r.runtimeMs),
    handled: strOrNull(r.handled),
    message: strOrNull(r.message),
    alert: r.alert === true,
    log: (Array.isArray(r.log) ? r.log : []).filter((l): l is string => typeof l === "string").slice(-40),
    limits: {
      gpus: (Array.isArray(limits?.gpus) ? limits.gpus : []).filter((g): g is string => typeof g === "string" && !!g),
      maxPods: Math.max(1, Math.floor(num(limits?.maxPods) ?? 1)),
      maxHours: Math.max(0.5, num(limits?.maxHours) ?? 10),
      ...(limits?.local === true ? { local: true } : {}),
    },
    pods: (Array.isArray(r.pods) ? r.pods : []).flatMap((v) => {
      const p = obj(v);
      if (!p || typeof p.id !== "string") return [];
      return [{ id: p.id, status: strOrNull(p.status), gpu: strOrNull(p.gpu), costPerHour: num(p.costPerHour), cost: num(p.cost), match: strOrNull(p.match) }];
    }),
    cost: num(r.cost),
    rechecks: r.rechecks === true,
    engine: r.mode === "local" ? engineBlock(r.engine) : null,
  };
}

export function toGpuStatus(doc: Record<string, unknown> | undefined): GpuStatus | null {
  if (!doc || doc.type !== "gpu") return null;
  const updatedAt = num(doc.updatedAt);
  if (updatedAt === null) return null;
  const cpu = obj(doc.cpu);
  const mem = obj(doc.memory);
  const disk = obj(doc.disk);
  return {
    id: docId(doc),
    name: text(doc.name, "GPU machine"),
    host: typeof doc.host === "string" ? doc.host : null,
    provider: typeof doc.provider === "string" ? doc.provider : null,
    agentVersion: typeof doc.agentVersion === "string" ? doc.agentVersion : null,
    updatedAt,
    startedAt: num(doc.startedAt),
    uptimeMs: num(doc.uptimeMs),
    intervalS: num(doc.intervalS) ?? 15,
    costPerHour: num(doc.costPerHour),
    gpus: (Array.isArray(doc.gpus) ? doc.gpus : []).map(gpuReading).filter((g): g is GpuReading => !!g),
    gpuError: typeof doc.gpuError === "string" ? doc.gpuError : null,
    cpu: cpu ? { cores: num(cpu.cores), util: num(cpu.util), load1: num(cpu.load1) } : null,
    memory: mem && num(mem.usedMb) !== null && num(mem.totalMb) ? { usedMb: num(mem.usedMb)!, totalMb: num(mem.totalMb)!, container: mem.container === true } : null,
    disk: disk && num(disk.usedGb) !== null && num(disk.totalGb) ? { path: text(disk.path), usedGb: num(disk.usedGb)!, totalGb: num(disk.totalGb)! } : null,
    parallax: parallaxBlock(doc.parallax),
    insights: insightsStatus.safeParse(doc.insights).data,
    history: (Array.isArray(doc.history) ? doc.history : [])
      .filter((h): h is unknown[] => Array.isArray(h) && typeof h[0] === "number")
      .map((h) => h.map((x) => (typeof x === "number" && Number.isFinite(x) ? x : null))),
    role: strOrNull(doc.role),
    runner: runnerBlock(doc.runner),
    rentedBy: strOrNull(doc.rentedBy),
    podStatus: strOrNull(doc.podStatus),
  };
}

export const USB_SYNC_ID = "usb-sync";

function usbTablet(v: unknown): UsbTablet | null {
  const t = obj(v);
  if (!t || typeof t.key !== "string" || !t.key) return null;
  return {
    key: t.key,
    model: text(t.model, "Android tablet") || "Android tablet",
    state: text(t.state, "connecting"),
    connected: t.connected === true,
    lastSeen: num(t.lastSeen) ?? 0,
    lastPull: num(t.lastPull),
    reports: num(t.reports) ?? 0,
    added: num(t.added) ?? 0,
    missing: num(t.missing) ?? 0,
    message: text(t.message),
    tunnel: t.tunnel === true,
  };
}

/** The self-hosted server's USB sync status ("usb-sync"). */
export function toUsbSync(doc: Record<string, unknown> | undefined): UsbSync | null {
  if (!doc || doc.type !== "usb" || docId(doc) !== USB_SYNC_ID) return null;
  const updatedAt = num(doc.updatedAt);
  if (updatedAt === null) return null;
  return {
    updatedAt,
    intervalS: num(doc.intervalS) ?? 60,
    adbError: strOrNull(doc.adbError),
    dashboardPort: num(doc.dashboardPort),
    tablets: (Array.isArray(doc.tablets) ? doc.tablets : []).map(usbTablet).filter((t): t is UsbTablet => !!t),
  };
}

/** Running: it rewrites its status at least once a minute, so allow a few missed beats. */
export const usbRunning = (usb: UsbSync | null, now: number): boolean =>
  !!usb && now - usb.updatedAt < Math.max(3 * usb.intervalS * 1000, 150_000);

export type Tone = "success" | "warning" | "muted" | "error";

/** One plugged-in (or recently plugged-in) tablet, in a few words. */
export function usbTabletState(t: UsbTablet): { text: string; tone: Tone } {
  if (!t.connected) return { text: "Unplugged", tone: "muted" };
  switch (t.state) {
    case "ready":
      return { text: "Synced", tone: "success" };
    case "partial":
      return { text: t.missing ? `${t.missing} not copied` : "Not all copied", tone: "warning" };
    case "no-reports":
      return { text: "No reports yet", tone: "muted" };
    case "unauthorized":
      return { text: "Tap Allow on the tablet", tone: "warning" };
    case "offline":
      return { text: "Not responding", tone: "warning" };
    case "no-permissions":
      return { text: "No USB access", tone: "error" };
    case "no-app":
      return { text: "App not installed", tone: "muted" };
    case "error":
      return { text: "Problem", tone: "error" };
    default:
      return { text: "Connecting", tone: "warning" };
  }
}

const isMode = (v: unknown): v is MatchScoutingMode => v === "people" || v === "ai" || v === "both";

/** Insights from an API key or account: independent of where Parallax runs. */
export const noGpu = (setup: unknown): setup is "api" | "account" => setup === "api" || setup === "account";

/** Parallax on the team's own GPU, rankings from an account: stored as the two separate settings. */
export const ownVideoWithAccount = (s: Pick<TeamSettings, "aiInsightsSetup" | "gpuSource"> | null) => s?.aiInsightsSetup === "account" && s.gpuSource === "own";

export function toTeamSettings(doc: Record<string, unknown> | undefined): TeamSettings | null {
  if (!doc || docId(doc) !== SETTINGS_ID) return null;
  return {
    ...(eventKey.safeParse(doc.activeEvent).success ? {activeEvent:String(doc.activeEvent)} : {}),
    ...(typeof doc.brand==="string"?{brand:doc.brand.slice(0,32)}:{}),
    ...(typeof doc.color==="string"&&/^#[0-9a-f]{6}$/i.test(doc.color)?{color:doc.color}:{}),
    matchScouting: isMode(doc.matchScouting) ? doc.matchScouting : "both",
    aiInsights: doc.aiInsights === true && (!doc.aiInsightsSetup || noGpu(doc.aiInsightsSetup) || (doc.aiInsightsSetup === "hybrid" ? "cloud" : doc.aiInsightsSetup) === doc.gpuSource),
    aiInsightsSetup: doc.aiInsightsSetup === "own" || doc.aiInsightsSetup === "cloud" || doc.aiInsightsSetup === "hybrid" || noGpu(doc.aiInsightsSetup) ? doc.aiInsightsSetup : undefined,
    gpuSource: doc.gpuSource === "own" ? "own" : "cloud",
    gpuSourceAt: num(doc.gpuSourceAt),
    gpuSourceBy: text(doc.gpuSourceBy),
    updatedAt: num(doc.updatedAt) ?? 0,
    updatedBy: text(doc.updatedBy),
    setupAt: num(doc.setupAt),
    setupBy: text(doc.setupBy),
  };
}

/** The mode in force: "both" until someone picks one. */
export const scoutingMode = (s: TeamSettings | null): MatchScoutingMode => s?.matchScouting ?? "both";

/** Where Parallax runs: rented cloud GPUs until someone picks the team's own computer. */
export const gpuSource = (s: TeamSettings | null): GpuSource => s?.gpuSource ?? "cloud";

// GPU status ------------------------------------------------------------------

/** Online while updates keep arriving: three missed intervals (min 45 s) means it's gone quiet. */
export function gpuOnline(g: GpuStatus, now: number): boolean {
  return now - g.updatedAt < Math.max(45_000, g.intervalS * 3_000);
}

export const BILLING = new Set(["created", "ssh_wait", "pushing", "secrets", "bootstrapping", "ready", "setup_failed", "lost"]);

/** Pods RunPod is (or may be) charging for. */
export const billingPods = (r: RunnerStatus) => r.pods.filter((p) => BILLING.has(p.status ?? ""));

const GONE_MS = 24 * 3_600_000;

/**
 * Silent for a day: disconnected, its key revoked, or switched off between
 * events. Its last status stays in the database, so pages leave it out until
 * it reports again. A rental that may still be billing never counts as gone.
 */
export function gpuGone(g: GpuStatus, now: number): boolean {
  if (now - g.updatedAt < GONE_MS || g.role === "rented") return false;
  const r = g.runner;
  if (r?.mode !== "runpod") return true;
  const active = r.state !== "idle" && r.state !== "error" && r.endedAt === null;
  return !active && billingPods(r).length === 0;
}

/** Agent uptime, or the rental duration for a pod (SSH outages don't stop billing). */
export function sessionDuration(g: GpuStatus, now: number): number | null {
  if (g.startedAt === null) return null;
  const elapsed = Math.max(0, g.updatedAt - g.startedAt);
  let confirmed = g.uptimeMs ?? elapsed;
  if (g.uptimeMs == null && g.role !== "rented") {
    // Older agents only retain a rolling window. Subtract gaps between samples
    // we can see, never the unknown time before the oldest retained sample.
    let previous: number | undefined;
    for (const [seconds] of g.history) {
      if (seconds == null) continue;
      const t = seconds * 1000;
      if (t < g.startedAt || t > g.updatedAt || (previous !== undefined && t <= previous)) continue;
      if (previous !== undefined && t - previous >= Math.max(45_000, g.intervalS * 3_000)) confirmed -= t - previous;
      previous = t;
    }
  }
  const tail = gpuOnline(g, now) ? Math.max(0, now - g.updatedAt) : 0;
  return Math.max(0, Math.min(elapsed, confirmed)) + tail;
}

export function sessionCost(g: GpuStatus, now: number): number | null {
  const ms = sessionDuration(g, now);
  return g.costPerHour === null || ms === null ? null : (ms / 3_600_000) * g.costPerHour;
}

/** Readable match label from a TBA match key or our own label: "2026cur_qm12" → "Q12", "sf4m1" → "SF4-1". */
export function matchName(key: string | null | undefined): string {
  if (!key) return "—";
  const tail = key.includes("_") ? key.slice(key.lastIndexOf("_") + 1) : key;
  const qm = /^qm(\d+)$/.exec(tail);
  if (qm) return `Q${qm[1]}`;
  if (/^\d+$/.test(tail)) return `Q${tail}`;
  const po = /^(ef|qf|sf|f)(\d+)m(\d+)$/.exec(tail);
  if (po) return po[1] === "f" ? `F-${po[3]}` : `${po[1]!.toUpperCase()}${po[2]}-${po[3]}`;
  return tail;
}

// Pit reports -------------------------------------------------------------------

export interface PitForm {
  answers?:Record<string,string>;
  photo?:string;
  team: string;
  drivetrain: string;
  weightLb: string;
  autoStarts: string[];
  autoRoutines: string;
  scoring: string;
  endgame: string;
  notes: string;
  scouterName: string;
}

export interface PitDoc extends Extra {
  _id: string;
  type: "pit";
  source: "web" | "android";
  team: string;
  scouterName: string;
  scoutingTeam: string;
  timestamp: number;
  drivetrain: string;
  weightLb: number | null;
  autoStarts: string[];
  autoRoutines: string;
  scoring: string;
  endgame: string;
  notes: string;
}

export const blankPitForm = (team = "", scouterName = ""): PitForm => ({
  team,
  drivetrain: "",
  weightLb: "",
  autoStarts: [],
  autoRoutines: "",
  scoring: "",
  endgame: "",
  notes: "",
  scouterName,
});

export type PitErrors = Partial<Record<keyof PitForm, string>>;

export function validatePit(form: PitForm): PitErrors {
  const errors: PitErrors = {};
  const team = form.team.trim();
  if (!team) errors.team = "Enter the team number.";
  else if (!/^\d{1,5}$/.test(team) || Number(team) < 1) errors.team = "Team numbers are digits only.";
  if (!form.drivetrain) errors.drivetrain = "Pick the drivetrain.";
  const w = form.weightLb.trim();
  if (w && !(Number(w) > 0 && Number(w) < 1000)) errors.weightLb = "Weight in pounds, e.g. 115.";
  if (!form.scouterName.trim()) errors.scouterName = "Add your name so the team knows who visited.";
  return errors;
}

const hex = (bytes: number) => {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};

/** `p-<team>-<timestamp>-<6 hex>`, the same scheme as the tablets. */
export const pitId = (team: string, timestamp: number, suffix = hex(3)) => `p-${team.trim().replace(/[^0-9]/g, "") || "x"}-${timestamp}-${suffix}`;

export function buildPitDoc(form: PitForm, scoutingTeam: string, timestamp: number, suffix?: string): PitDoc {
  const team = canonicalNumber(form.team.trim());
  const w = form.weightLb.trim();
  return {
    _id: pitId(team, timestamp, suffix),
    type: "pit",
    source: "web",
    team,
    scouterName: form.scouterName.trim(),
    scoutingTeam: scoutingTeam.trim(),
    timestamp,
    drivetrain: form.drivetrain,
    weightLb: w ? Math.round(Number(w) * 10) / 10 : null,
    autoStarts: AUTO_STARTS.filter((s) => form.autoStarts.includes(s)),
    autoRoutines: form.autoRoutines,
    scoring: form.scoring.trim(),
    endgame: form.endgame,
    notes: form.notes.trim(),
  };
}

/** Newest pit report per team. */
export function latestPits(pits: PitReport[]): Map<string, PitReport> {
  const out = new Map<string, PitReport>();
  for (const p of pits) {
    const cur = out.get(p.team);
    if (!cur || p.timestamp > cur.timestamp) out.set(p.team, p);
  }
  return out;
}

/** AI results for the event with the newest data, keyed by team. */
export function currentAi(ai: AiStats[]): { event: string | null; byTeam: Map<string, AiStats> } {
  if (ai.length === 0) return { event: null, byTeam: new Map() };
  const latest = new Map<string, number>();
  for (const a of ai) latest.set(a.event, Math.max(latest.get(a.event) ?? 0, a.updatedAt));
  const event = [...latest.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  return { event, byTeam: new Map(ai.filter((a) => a.event === event).map((a) => [a.team, a])) };
}

/**
 * The event's team list from Parallax (each GPU machine reports it), from the
 * machine heard from most recently. Empty until Parallax has loaded an event.
 */
export function eventRoster(gpus: GpuStatus[]): { event: string | null; teams: string[] } {
  const withTeams = gpus.filter((g) => g.parallax?.teams.length).sort((a, b) => b.updatedAt - a.updatedAt);
  const newest = withTeams[0];
  if (!newest) return { event: null, teams: [] };
  const event = newest.parallax!.event;
  const teams = new Set(withTeams.filter((g) => g.parallax!.event === event).flatMap((g) => g.parallax!.teams));
  return { event, teams: [...teams].sort(byTeamNumber) };
}

export const byTeamNumber = (a: string, b: string) => Number(a) - Number(b) || a.localeCompare(b);

/**
 * Teams to visit in the pits: the event roster when Parallax has one,
 * otherwise every team seen so far in match reports, AI results or pit reports.
 */
export function pitChecklist(o: { plan?:Plan; gpus: GpuStatus[]; ai: AiStats[]; reports: { robotNumber: string }[]; pits: { team: string }[] }): {
  teams: string[];
  event: string | null;
  fromRoster: boolean;
} {
  if(o.plan?.roster.length)return {teams:o.plan.roster,event:o.plan.event,fromRoster:true};
  const roster = eventRoster(o.gpus);
  if (roster.teams.length) return { teams: roster.teams, event: roster.event, fromRoster: true };
  const seen = new Set<string>();
  for (const r of o.reports) if (/^\d{1,5}$/.test(r.robotNumber)) seen.add(r.robotNumber);
  for (const t of currentAi(o.ai).byTeam.keys()) seen.add(t);
  for (const p of o.pits) seen.add(p.team);
  return { teams: [...seen].sort(byTeamNumber), event: null, fromRoster: false };
}

/** A pit report as form values, for updating an earlier visit. */
export const pitFormFrom = (p: PitReport, scouterName: string): PitForm => ({
  team: p.team,
  answers:p.answers,photo:p.photo,
  drivetrain: p.drivetrain,
  weightLb: p.weightLb === null ? "" : String(p.weightLb),
  autoStarts: [...p.autoStarts],
  autoRoutines: p.autoRoutines,
  scoring: p.scoring,
  endgame: p.endgame,
  notes: p.notes,
  scouterName,
});

/** One-line summary of a pit report: "Swerve · 118 lb · High climb". */
export function pitSummary(p: Pick<PitReport, "drivetrain" | "weightLb" | "endgame" | "autoRoutines">): string {
  return [
    p.drivetrain,
    p.weightLb !== null ? `${p.weightLb} lb` : null,
    p.autoRoutines && p.autoRoutines !== "None" ? `${p.autoRoutines} auto${p.autoRoutines === "1" ? "" : "s"}` : null,
    p.endgame && p.endgame !== "None" ? p.endgame : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
