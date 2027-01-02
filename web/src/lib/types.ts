import type {Extra} from "./events";
/**
 * A single match report, exactly as the tablet app writes it
 * (see android/app/src/main/java/.../MatchScoring.kt → MatchData.toJsonString).
 * Ratings are stored as strings ("1".."5") on the tablet, so they are kept as
 * strings here too and parsed when aggregated.
 */
export interface MatchReport extends Extra {
  id: string;
  matchNumber: string;
  scouterName: string;
  scoutingTeam: string;
  robotNumber: string;
  autoPerformance: string;
  pointScoring: string;
  /** Problems: NORMAL_STATUS, one of STATUS_OPTIONS, or several joined with " + ". */
  special: string;
  /** Played heavy defense. Older reports said so in `special` ("Played Heavy Defense"). */
  defense?: boolean;
  text: string;
  timestamp: number;
}

export interface RobotStats {
  robotNumber: string;
  matches: MatchReport[];
  avgAuto: number;
  avgTeleop: number;
  totalPerformance: number;
}

export interface MatchSummary {
  matchNumber: string;
  reports: MatchReport[];
  robots: string[];
  scouts: string[];
  flagged: number;
  latest: number;
}

export const NORMAL_STATUS = "None / Normal Operation";

/** How the team scouts matches (a team-wide setting, doc `team-settings`). */
export type MatchScoutingMode = "people" | "ai" | "both";

/** Where Parallax runs: GPUs rented on RunPod, or a computer of the team's own (a team-wide setting). */
export type GpuSource = "cloud" | "own";
/**
 * Hybrid keeps video on RunPod and runs the model on the local computer. "api" uses the
 * team's own Claude or OpenAI key, wherever Parallax runs. "account" uses the ChatGPT or Claude
 * account someone signed in to in Resonance Desktop, on that computer.
 */
export type InsightsMode = GpuSource | "hybrid" | "api" | "account";

export interface TeamSettings {
  activeEvent?: string;
  brand?: string;
  color?: string;
  matchScouting: MatchScoutingMode;
  /** Team-wide master switch, off until setup is complete. RunPod also needs a per-run opt-in. */
  aiInsights?: boolean;
  aiInsightsSetup?: InsightsMode;
  /** Where Parallax runs; "cloud" until someone picks. */
  gpuSource?: GpuSource;
  gpuSourceAt?: number | null;
  gpuSourceBy?: string;
  /** When the match scouting mode was last chosen (0: never). */
  updatedAt: number;
  updatedBy: string;
  /** When an admin finished (or dismissed) the new-team setup guide. */
  setupAt: number | null;
  setupBy: string;
}

/**
 * A pit report (doc `p-<team>-<timestamp>-<6 hex>`, `type: "pit"`), written by
 * the tablets (PitScouting.kt) and the dashboard's Pit page.
 */
export interface PitReport extends Extra {
  id: string;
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

export interface AiSummary {
  matches?: number | null;
  counted?: number | null;
  lowData?: boolean;
  coverage?: number | null;
  avgSpeed?: number | null;
  movingFrac?: number | null;
  topSpeed?: number | null;
  cyclesPerMin?: number | null;
  cyclesTeleop?: number | null;
  cyclesAuto?: number | null;
  cycleS?: number | null;
  oppSideFrac?: number | null;
  oppSideS?: number | null;
  matchesLong?: number | null;
  autoPaths?: number | null;
  autoRoutines?: number | null;
  /** Share of tracked time in the team's own alliance zone, the neutral zone, and the far one. */
  ownZoneFrac?: number | null;
  neutralZoneFrac?: number | null;
  oppZoneFrac?: number | null;
}

export interface AiMatchRow {
  key: string;
  /** "12" for a qualification, "sf4m1" for a playoff game. */
  match: string;
  level: string;
  alliance: string | null;
  station: number | null;
  coverage?: number | null;
  counted?: boolean;
  cyclesTeleop?: number | null;
  cyclesAuto?: number | null;
  avgSpeed?: number | null;
  movingFrac?: number | null;
  oppSideS?: number | null;
  autoCoverage?: number | null;
  routine?: number | null;
}

export interface AiRoutine {
  id: number | null;
  count: number | null;
  durationS: number | null;
  /** Alliance-perspective metres: own wall at x = 0. */
  path: [number, number][];
}

/** Where a team's robot spent its time over all its matches, on Parallax's grid. */
export interface AiHeatmap {
  cellM: number;
  /** Seconds tracked in all the cells together. */
  seconds: number;
  /** [ix, iy, seconds]: cell (ix, iy) spans x ix·cellM..(ix+1)·cellM, alliance perspective (own wall at x = 0). */
  cells: [number, number, number][];
}

/**
 * Parallax (vision scouting) results for one team at one event, written by
 * the Resonance agent (agent/resonance_agent.py) as `ai-<event>-<team>`.
 */
export interface AiStats {
  id: string;
  event: string;
  team: string;
  generatedAt: string | null;
  updatedAt: number;
  metrics: string[];
  summary: AiSummary;
  ranks: Record<string, { rank: number | null; of: number }>;
  routines: AiRoutine[];
  heatmap: AiHeatmap | null;
  /** Field size in metres, [length, width]. */
  field: [number, number] | null;
  matches: AiMatchRow[];
}

export interface GpuReading {
  index: number;
  name: string;
  util: number | null;
  memUsedMb: number | null;
  memTotalMb: number | null;
  tempC: number | null;
  powerW: number | null;
  powerLimitW: number | null;
  fanPct: number | null;
  clockMhz: number | null;
}

export interface ParallaxJob {
  id: string;
  status: string | null;
  match: string | null;
  progress: number | null;
  message: string | null;
  startedAt: number | null;
  jevUsd: number | null;
}

export interface ParallaxStatus {
  url: string;
  reachable: boolean;
  error: string | null;
  event: string | null;
  eventName: string | null;
  job: ParallaxJob | null;
  analysed: number;
  failed: number;
  scheduled: number | null;
  avgMatchS: number | null;
  lastDoneAt: number | null;
  /** Every team at the event (from Parallax's event data), for the pit checklist. */
  teams: string[];
  recent: { match: string | null; status: string | null; seconds: number | null; at: number | null }[];
  lastImport: { at: number; event?: string; teams?: number; written?: number; matches?: number; error: string | null } | null;
}

export type RunnerState = "idle" | "starting" | "running" | "stopping" | "finishing" | "error";

/** A GPU a runner rented, as the runner last saw it. */
export interface RunnerPod {
  id: string;
  status: string | null;
  gpu: string | null;
  costPerHour: number | null;
  /** Dollars since it was created (until it was terminated). */
  cost: number | null;
  match: string | null;
}

/** A Parallax runner (agent/parallax_runner.py): rents RunPod GPUs for an event on Start. */
export interface RunnerStatus {
  id: string;
  /** "local": the runner runs events on its own machine's GPU and rents nothing. */
  mode: "runpod" | "local";
  insightsOnly?: boolean;
  /** The document Start/Stop goes to (`runner-<id>`). */
  controlId: string;
  state: RunnerState;
  /** The Parallax step running or next: load, up, live, pull, terminate. */
  step: string | null;
  event: string | null;
  gpu: string | null;
  count: number | null;
  hours: number | null;
  startedAt: number | null;
  endedAt: number | null;
  runtimeMs?: number | null;
  /** Id of the last command it acted on. */
  handled: string | null;
  message: string | null;
  /** The message is a warning: a Start the runner turned down. */
  alert: boolean;
  log: string[];
  limits: RunnerLimits;
  pods: RunnerPod[];
  cost: number | null;
  /** It can check a match again when asked to (agent 1.6.0 on). */
  rechecks?: boolean;
  /** frc-vision-scout beside Parallax, on a runner with its own GPU that knows about it. */
  engine: VideoEngine | null;
}

/** The runner's frc-vision-scout report (agent/fvs_engine.py). */
export interface VideoEngine {
  /** "fvs": it goes first, and Parallax does the matches it isn't sure of. */
  choice: "fvs" | "parallax";
  state: "off" | "installing" | "failed" | "ready";
  message: string | null;
  event: string | null;
  /** It knows this event's game. */
  supported: boolean;
  /** A camera position nobody has checked yet. */
  camera: { fit: string; match: string } | null;
  cameraReady: boolean;
  /** Matches of this event each engine did, lately. */
  fvs: number;
  parallax: number;
  recent: { match: string; engine: "fvs" | "parallax"; seconds: number | null; reason: string | null }[];
}

/** The field drawn on a match picture (doc `ai-camera-<runner>`), for an admin to check. */
export interface CameraCheck {
  runner: string;
  fit: string;
  image: string;
}

/** A RunPod card a runner may rent, at RunPod's list price for one GPU. */
export interface GpuOption {
  id: string;
  name: string;
  /** GB of GPU memory. */
  memory: number;
  /** US dollars per GPU-hour. */
  price: number;
  availability: "HIGH" | "MEDIUM" | "LOW" | "NONE" | null;
}

/** What a runner rents: named GPU types ("default" = Parallax's 48 GB list), and priced cards to pick from. */
export interface RunnerLimits {
  gpus: string[];
  maxPods: number;
  maxHours: number;
  /** Any RunPod card with this much memory (GB) may be picked too. */
  memory?: [number, number] | null;
  cloud?: string;
  options?: GpuOption[];
  /** What "default" costs per GPU-hour: the cheapest and dearest of Parallax's list. */
  parallaxPrice?: { min: number; max: number } | null;
  /** Why RunPod's prices aren't there (no key, RunPod down). */
  optionsError?: string | null;
  /** The runner uses its own machine's GPU: no GPU choice, one at a time. */
  local?: boolean;
}

/** The cards a team may pick on the hosted site, priced with the team's own RunPod key. */
export interface GpuPrices {
  cloud: string;
  memory: [number, number] | null;
  options: GpuOption[];
  parallaxPrice: { min: number; max: number } | null;
}

export type RunnerCommand =
  | { action: "start"; event: string; gpu: string | null; count: number; hours: number; runpodInsights?: true }
  | { action: "stop" }
  | { action: "engine"; engine: VideoEngine["choice"] }
  | { action: "camera"; fit: string; approve: boolean };

/** One GPU machine's status (doc `gpu-<name>`), refreshed every ~15 s by the agent. */
export interface GpuStatus {
  id: string;
  name: string;
  host: string | null;
  provider: string | null;
  agentVersion: string | null;
  updatedAt: number;
  startedAt: number | null;
  /** Time confirmed by the agent at updatedAt, excluding missed heartbeat gaps. */
  uptimeMs?: number | null;
  intervalS: number;
  costPerHour: number | null;
  gpus: GpuReading[];
  gpuError: string | null;
  cpu: { cores: number | null; util: number | null; load1: number | null } | null;
  memory: { usedMb: number; totalMb: number; container: boolean } | null;
  disk: { path: string; usedGb: number; totalGb: number } | null;
  parallax: ParallaxStatus | null;
  insights?: {
    installed?: boolean;
    /** Set when a hosted model does the ranking, not a GPU. */
    provider?: "anthropic" | "openai" | null;
    /** Set by Resonance Desktop's background program: whose account does the ranking. */
    via?: "chatgpt" | "claude" | "key" | null;
    /** Local AI that is ranking because the team's ChatGPT or Claude account can't. */
    covering?: boolean;
    event?: string | null;
    nextAt?: number | null;
    state: "off" | "waiting" | "running" | "ok" | "skipped" | "error";
    at: number | null;
    message: string;
    model: string | null;
    device: string | null;
  };
  /** [t (epoch s), gpuUtil %, memUsedMb, tempC, powerW, cpuUtil %], oldest first. */
  history: (number | null)[][];
  /** "coordinator" for a runner (no GPU of its own), "rented" for a GPU a runner rented, "insights" for the hosted site's API key insights. */
  role: string | null;
  /** A coordinator's run: state, controls, rented GPUs. */
  runner: RunnerStatus | null;
  /** For a rented GPU: the runner that rented it, and RunPod's state for it. */
  rentedBy: string | null;
  podStatus: string | null;
}

/** A tablet the self-hosted server's USB sync has seen (selfhost/usb/resonance_usb.py). */
export interface UsbTablet {
  /** A short hash of the tablet's serial number. */
  key: string;
  model: string;
  /** connecting, ready, partial (some reports not copied yet), unauthorized, offline, no-permissions, no-app, no-reports or error. */
  state: string;
  connected: boolean;
  lastSeen: number;
  lastPull: number | null;
  /** Report files on the tablet, and how many of them came off it since it was plugged in. */
  reports: number;
  added: number;
  /** Reports still on the tablet that aren't in the database (unreadable, or refused). */
  missing: number;
  message: string;
  /** The app's own route to the database over the cable (adb reverse) is open. */
  tunnel: boolean;
}

/** The USB sync's status document, rewritten at least every [intervalS] seconds while it runs. */
export interface UsbSync {
  updatedAt: number;
  intervalS: number;
  adbError: string | null;
  /** Port where plugged-in devices' browsers reach the dashboard (http://localhost:<port>); null when it isn't tunneled. */
  dashboardPort: number | null;
  tablets: UsbTablet[];
}

/** One drawable stretch of a robot's path: Parallax never joins points across a gap. */
export interface AiPathPiece {
  auto: boolean;
  /** Absolute field metres, blue alliance wall at x = 0. */
  points: [number, number][];
  /** Each point's seconds from the start of the match; missing in paths from agents before schema 2. */
  times?: number[];
}

export interface AiMatchRobot {
  team: string;
  alliance: "red" | "blue" | null;
  station: number | null;
  /** Seconds Parallax located the robot. */
  seenS: number | null;
  pieces: AiPathPiece[];
}

/**
 * Every robot's whole-match path in one analysed match, written by the agent
 * as `ai-match-<event>-<match>`.
 */
export interface AiMatchPaths {
  id: string;
  event: string;
  /** TBA match key, like 2026code_qm12. */
  key: string;
  /** "12" for a qualification, "sf4m1" for a playoff game. */
  match: string;
  field: [number, number] | null;
  /** Seconds the auto period lasted, when Parallax said. */
  autoS?: number | null;
  updatedAt: number;
  robots: AiMatchRobot[];
}
