/**
 * Cloud GPUs: Parallax on RunPod for any team, paid by the team.
 *
 * A team admin stores the team's RunPod, Hugging Face and The Blue Alliance
 * keys here (each is checked with its service, then sealed with AES-GCM under
 * GPU_KEYS_SECRET; the dashboard never sees them again). Start/Stop on the GPU
 * page lands in `cloudrun:<team>`. The cloud runner (agent/cloud_runner.py,
 * authenticated with RUNNER_SERVICE_TOKEN) picks runs up, gets the
 * team's keys and a database token for that team only while it has a run, and
 * reports back. A cron sweep terminates a run's GPUs itself if the runner goes
 * quiet or a run overstays, so a dead runner can't leave a team paying.
 */
import {
  ACCESS_TTL_S,
  AGENT_ROLE,
  ensureAgentGuard,
  parseRunnerCommand,
  parseTeam,
  requireAdmin,
  requireCloudInsights,
  requireUser,
  type Ctx,
  type Handler,
  type RunnerCommandBody,
} from "./api";
import { aiKeyId, type AiKeyDoc } from "./aikey";
import { alertsId, notify, updateAlerts, type AlertsDoc } from "./alerts";
import { appDb, type Env } from "./env";
import { body, HttpError, json } from "./http";
import { configuredProviders } from "./oauth";
import { b64url, b64urlDecode, randomToken, secretBytes, sha256, signJwt } from "./jwt";
import { CLOUD_ACTIVE as ACTIVE, cloudRunBilling, Store, teamCouchRole, teamDb } from "./store";

export const GPU_KEYS = ["runpod", "hf", "tba", "jev"] as const;
export type KeyName = (typeof GPU_KEYS)[number];
/** Jev is optional: without it Parallax names robots with its own judge on the GPU. */
const REQUIRED: KeyName[] = ["runpod", "hf", "tba"];
const ENV_NAME: Record<KeyName, string> = { runpod: "RUNPOD_API", hf: "HF_TOKEN", tba: "TBA_API_KEY", jev: "JEV_TYPESAFE_API_TOKEN" };
const LABEL: Record<KeyName, string> = { runpod: "RunPod API key", hf: "Hugging Face token", tba: "The Blue Alliance key", jev: "Jev token" };

/** RunPod REST v2 (v1 at rest.runpod.io was retired on 2026-11-15 and no longer resolves). */
export const RUNPOD_REST = "https://api.runpod.io/v2";
/** The runner checks in every few seconds; this long without it, it's offline. */
const ONLINE_MS = 90_000;
/** The sweep acts when the runner has been silent this long during a run... */
const QUIET_MS = 30 * 60_000;
/** ...or a run is this far past its hours (the runner itself stops at +2 h). */
const OVERDUE_MS = 3 * 3_600_000;

export interface Sealed {
  iv: string;
  ct: string;
}
interface KeyInfo {
  last4: string;
  checkedAt: number;
  detail: string | null;
}
interface GpuKeysDoc {
  _id: string;
  _rev?: string;
  type: "gpukeys";
  team: number;
  sealed: Partial<Record<KeyName, Sealed>>;
  info: Partial<Record<KeyName, KeyInfo>>;
  updatedAt: number;
  updatedBy: string;
}
export interface RunStatus {
  state: string;
  step?: string | null;
  event?: string | null;
  swarm?: string | null;
  pods?: string[];
  startedAt?: number | null;
  hours?: number | null;
  message?: string | null;
  cost?: number | null;
  at: number;
}
interface CloudRunDoc {
  _id: string;
  _rev?: string;
  type: "cloudrun";
  team: number;
  command: Record<string, unknown> | null;
  status: RunStatus | null;
  failsafe?: { at: number; reason: string; terminated: string[] } | null;
  updatedAt: number;
}
interface ServiceDoc {
  _id: string;
  _rev?: string;
  type: "service";
  seenAt: number;
  limits: ServiceLimits;
  active: number;
  version: string | null;
  /** This runner can generate insights with teams' Claude and OpenAI keys. */
  apiInsights?: boolean;
}

type Cloud = "SECURE" | "COMMUNITY";
interface ServiceLimits {
  /** GPU types the runner names itself ("default" = Parallax's own list of 48 GB cards). */
  gpus: string[];
  /** Any RunPod GPU type with this much memory (GB, inclusive) may be picked too; null = only `gpus`. */
  memory: [number, number] | null;
  cloud: Cloud;
  maxPods: number;
  maxHours: number;
  maxRuns: number;
}

/** A card teams can pick on the GPU page, at RunPod's list price for one GPU. */
export interface GpuOption {
  id: string;
  name: string;
  memory: number;
  price: number;
  availability: "HIGH" | "MEDIUM" | "LOW" | "NONE" | null;
}

/** Parallax's own priority list when the GPU is left to it (deploy/runpod/swarm.py DEFAULT_SWARM_GPUS). */
const PARALLAX_DEFAULT_GPUS = ["NVIDIA L40S", "NVIDIA RTX A6000", "NVIDIA A40", "NVIDIA RTX 6000 Ada Generation"];
/** RunPod's prices and stock, per team, for this long. */
const CATALOG_TTL_MS = 5 * 60_000;

const keysId = (n: number) => `gpukeys:${n}`;
const runId = (n: number) => `cloudrun:${n}`;
const SERVICE_ID = "service:runner";
const enc = new TextEncoder();

export const cloudConfigured = (env: Env) => !!env.GPU_KEYS_SECRET && !!env.RUNNER_SERVICE_TOKEN;

export function requireConfigured(env: Env): void {
  if (!cloudConfigured(env)) throw new HttpError(503, "Cloud GPUs aren't set up on this server.", "not_configured");
}

// Sealing ---------------------------------------------------------------------

async function aesKey(env: Env): Promise<CryptoKey> {
  const raw = secretBytes(env.GPU_KEYS_SECRET ?? "");
  if (raw.length !== 32) throw new HttpError(500, "GPU_KEYS_SECRET must be 32 bytes, base64.", "misconfigured");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Seals a secret with AES-GCM under GPU_KEYS_SECRET; [label] is bound in, so it can't be moved elsewhere. */
export async function sealValue(env: Env, label: string, value: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(label) }, await aesKey(env), enc.encode(value));
  return { iv: b64url(iv), ct: b64url(new Uint8Array(ct)) };
}

export async function unsealValue(env: Env, label: string, s: Sealed): Promise<string> {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64urlDecode(s.iv), additionalData: enc.encode(label) }, await aesKey(env), b64urlDecode(s.ct));
  return new TextDecoder().decode(pt);
}

/** The team and key name are bound in, so a sealed key can't be moved to another team or slot. */
const seal = (env: Env, team: number, name: KeyName, value: string) => sealValue(env, `gpukeys:${team}:${name}`, value);
const unseal = (env: Env, team: number, name: KeyName, s: Sealed) => unsealValue(env, `gpukeys:${team}:${name}`, s);

/** The team's saved Blue Alliance key, or null if there isn't one. */
export async function teamTbaKey(env: Env, store: Store, n: number): Promise<string | null> {
  const doc = await store.couch.get<GpuKeysDoc>(store.db, keysId(n));
  return doc?.sealed.tba && env.GPU_KEYS_SECRET ? unseal(env, n, "tba", doc.sealed.tba) : null;
}

// Checking keys with their services -------------------------------------------

export async function reach(url: string, init: RequestInit, service: string, purpose = "check the key"): Promise<Response> {
  try {
    return await fetch(url, { ...init, headers: { "User-Agent": "resonance-scouting-auth", ...(init.headers ?? {}) } });
  } catch {
    throw new HttpError(502, `Couldn't reach ${service} to ${purpose}. Try again in a minute.`, "upstream");
  }
}

/** Throws a 400 naming the problem, or returns a short note for the dashboard. */
async function checkKey(name: KeyName, key: string): Promise<string | null> {
  if (name === "runpod") {
    const res = await reach(`${RUNPOD_REST}/pods`, { headers: { Authorization: `Bearer ${key}` } }, "RunPod");
    if (res.status === 401 || res.status === 403) throw new HttpError(400, "RunPod didn't accept that API key.", "bad_key");
    if (!res.ok) throw new HttpError(502, `RunPod answered ${res.status} when checking the key. Try again in a minute.`, "upstream");
    return null;
  }
  if (name === "hf") {
    const who = await reach("https://huggingface.co/api/whoami-v2", { headers: { Authorization: `Bearer ${key}` } }, "Hugging Face");
    if (who.status === 401 || who.status === 403) throw new HttpError(400, "Hugging Face didn't accept that token.", "bad_key");
    if (!who.ok) throw new HttpError(502, `Hugging Face answered ${who.status} when checking the token. Try again in a minute.`, "upstream");
    const account = String(((await who.json().catch(() => ({}))) as { name?: unknown }).name ?? "that account");
    // SAM 3 is gated: the token's account must have been let in.
    const gate = await reach(
      "https://huggingface.co/facebook/sam3/resolve/main/sam3.pt",
      { method: "HEAD", redirect: "manual", headers: { Authorization: `Bearer ${key}` } },
      "Hugging Face",
    );
    if (gate.status === 401 || gate.status === 403) {
      throw new HttpError(400, `${account} doesn't have access to facebook/sam3 yet. Request it at https://huggingface.co/facebook/sam3, then save again.`, "no_access");
    }
    return `Account ${account}`;
  }
  if (name === "tba") {
    const res = await reach("https://www.thebluealliance.com/api/v3/status", { headers: { "X-TBA-Auth-Key": key } }, "The Blue Alliance");
    if (res.status === 401 || res.status === 403) throw new HttpError(400, "The Blue Alliance didn't accept that key.", "bad_key");
    if (!res.ok) throw new HttpError(502, `The Blue Alliance answered ${res.status} when checking the key. Try again in a minute.`, "upstream");
    return null;
  }
  return null;
}

// Team keys (admins) ------------------------------------------------------------

function publicKeys(env: Env, doc: GpuKeysDoc | null) {
  const keys = Object.fromEntries(
    GPU_KEYS.map((k) => {
      const info = doc?.sealed[k] ? doc.info[k] : undefined;
      return [k, info ? { set: true, last4: info.last4, checkedAt: info.checkedAt, detail: info.detail } : { set: false }];
    }),
  );
  return {
    configured: cloudConfigured(env),
    ready: REQUIRED.every((k) => !!doc?.sealed[k]),
    keys,
    updatedAt: doc?.updatedAt ?? null,
    updatedBy: doc?.updatedBy ?? null,
  };
}

type Source = "own" | "cloud";
interface InsightsSettings {
  aiInsights?: boolean;
  /**
   * "api": a hosted model with the team's own key (aikey.ts), wherever Parallax runs.
   * "account": someone's ChatGPT or Claude account on their own computer (desktop/background.py). No login reaches this service.
   */
  aiInsightsSetup?: Source | "hybrid" | "api" | "account";
  gpuSource?: Source;
}

/** Enroll only after a recent heartbeat from the selected, insights-capable runner. */
async function checkRunner(ctx: Ctx, n: number, source: Source | "hybrid" | "account", id: unknown) {
  if (typeof id !== "string" || !/^gpu-[a-z0-9_-]{1,80}$/.test(id)) throw new HttpError(400, "Choose a runner.", "bad_request");
  const gpu = await ctx.store.couch.get<{
    type: string; updatedAt: number; intervalS?: number; runner?: { mode?: string; insightsOnly?: boolean }; insights?: { state?: string; installed?: boolean; via?: string };
  }>(teamDb(n), id);
  const age = Date.now() - (gpu?.updatedAt ?? 0);
  const mode = source === "cloud" ? "runpod" : "local";
  const status = gpu?.insights;
  const capable = status && status.installed !== false &&
    (["waiting", "running", "ok", "skipped"].includes(status.state ?? "") || (status.state === "off" && status.installed === true));
  const right = source === "account" ? !!status?.via : gpu?.runner?.mode === mode && !(source === "own" && gpu.runner.insightsOnly);
  if (gpu?.type !== "gpu" || !right || !capable || !Number.isFinite(age) || age < -60_000 ||
      age >= Math.max(45_000, Math.min(gpu.intervalS || 15, 120) * 3000)) {
    throw new HttpError(409, "Wait for the selected runner to come online with AI insights installed.", "runner_not_ready");
  }
}

/** Change source alone, complete setup (an account can also say where Parallax runs), or toggle a previously configured source. Never starts a run. */
export const setInsights: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const { enabled, setup, gpuSource, runner } = await body<{ enabled?: unknown; setup?: unknown; gpuSource?: unknown; runner?: unknown }>(ctx.req);
  const withAccount = setup === "account" && gpuSource !== undefined;
  const changeSource = gpuSource !== undefined && !withAccount;
  // An API key or account does the ranking only: where Parallax runs stays as it is unless the request says.
  const source = changeSource || withAccount ? gpuSource : setup === "hybrid" ? "cloud" : setup === "api" || setup === "account" ? undefined : setup;
  if ((source !== undefined && source !== "own" && source !== "cloud") ||
      (changeSource ? enabled !== undefined || setup !== undefined : typeof enabled !== "boolean") ||
      (setup !== undefined && enabled !== true)) throw new HttpError(400, "Invalid insights settings.", "bad_request");
  await ensureAgentGuard(ctx, n);
  const { couch, db } = ctx.store;
  if (setup === "api") {
    requireConfigured(ctx.env);
    if (!(await couch.get<AiKeyDoc>(db, aiKeyId(n)))) throw new HttpError(409, "Save the team's Claude or OpenAI API key first.", "keys_missing");
  } else if (setup === "cloud" && runner === undefined) {
    requireConfigured(ctx.env);
    const keys = await couch.get<GpuKeysDoc>(db, keysId(n));
    if (!publicKeys(ctx.env, keys).ready) throw new HttpError(409, "Save the team's cloud GPU keys first.", "keys_missing");
  } else if (setup === "own" || setup === "cloud" || setup === "hybrid" || setup === "account") {
    await checkRunner(ctx, n, setup, runner);
  }
  const team = teamDb(n);
  await couch.create(team, { _id: "team-settings", aiInsights: false });
  const hasAiKey = enabled === true && !setup && !!(await couch.get<AiKeyDoc>(db, aiKeyId(n)));
  const updated = await couch.update<InsightsSettings>(team, "team-settings", (doc) => {
    const configured = doc.aiInsightsSetup === "hybrid" ? "cloud" : doc.aiInsightsSetup;
    const api = doc.aiInsightsSetup === "api";
    const account = doc.aiInsightsSetup === "account";
    if (enabled === true && !setup && !account && (api ? !hasAiKey : !configured || configured !== doc.gpuSource)) {
      throw new HttpError(409, "Complete AI insights setup in Settings first.", "setup_required");
    }
    return {
      ...doc,
      ...(source ? { gpuSource: source, gpuSourceBy: user.name, gpuSourceAt: Date.now() } : {}),
      ...(setup === "own" || setup === "cloud" || setup === "hybrid" || setup === "api" || setup === "account" ? { aiInsightsSetup: setup } : {}),
      // Insights with an API key or account don't depend on the GPU source, so changing it leaves them alone.
      aiInsights: changeSource ? (api || account) && doc.aiInsights === true : enabled === true,
    };
  });
  if (!updated) throw new HttpError(409, "Settings changed. Try again.", "conflict");
  return json({ ok: true });
};

export const getGpuKeys: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  return json(publicKeys(ctx.env, await ctx.store.couch.get<GpuKeysDoc>(ctx.store.db, keysId(n))));
};

/** `{runpod?, hf?, tba?, jev?}`: a string sets (after checking it), null removes, absent keeps. */
export const putGpuKeys: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const b = await body<Partial<Record<KeyName, unknown>>>(ctx.req);
  // The Blue Alliance key alone also powers official results on the dashboard (tba.ts), so it can be
  // saved wherever keys can be sealed, even on a site (or for a team) without cloud GPUs.
  const tbaOnly = Object.keys(b).every((k) => k === "tba");
  if (tbaOnly ? !ctx.env.GPU_KEYS_SECRET : !cloudConfigured(ctx.env)) requireConfigured(ctx.env);
  const couch = ctx.store.couch;
  const current = await couch.get<GpuKeysDoc>(ctx.store.db, keysId(n));
  const next: GpuKeysDoc = current ?? { _id: keysId(n), type: "gpukeys", team: n, sealed: {}, info: {}, updatedAt: 0, updatedBy: "" };
  const removing = GPU_KEYS.filter((k) => b[k] === null || b[k] === "");
  // Nor replace the RunPod key: the failsafe finds and terminates a run's GPUs with it, so another
  // account's key would leave them billing out of reach.
  const swappingRunpod = typeof b.runpod === "string" && b.runpod.trim() !== "";
  if ((removing.some((k) => REQUIRED.includes(k)) || swappingRunpod) && (await ctx.store.cloudRunActive(n))) {
    // The runner needs them to finish, and the failsafe needs the RunPod key to give the GPUs back.
    throw new HttpError(409, "Stop the team's cloud GPUs (and wait until they're gone) before changing or removing their keys.", "busy");
  }
  for (const k of GPU_KEYS) {
    const v = b[k];
    if (v === undefined) continue;
    if (v === null || v === "") {
      delete next.sealed[k];
      delete next.info[k];
      continue;
    }
    const key = typeof v === "string" ? v.trim() : "";
    if (key.length < 8 || key.length > 400 || /\s/.test(key)) throw new HttpError(400, `That ${LABEL[k]} doesn't look right.`, "bad_key");
    const detail = await checkKey(k, key);
    next.sealed[k] = await seal(ctx.env, n, k, key);
    next.info[k] = { last4: key.slice(-4), checkedAt: Date.now(), detail };
  }
  next.updatedAt = Date.now();
  next.updatedBy = user.name;
  await couch.put(ctx.store.db, next);
  return json(publicKeys(ctx.env, next));
};

// Start / Stop (admins) ---------------------------------------------------------

async function serviceDoc(store: Store): Promise<ServiceDoc | null> {
  return store.couch.get<ServiceDoc>(store.db, SERVICE_ID);
}

const online = (s: ServiceDoc | null, now = Date.now()) => !!s && now - s.seenAt < ONLINE_MS;

async function upsertRun(store: Store, n: number, fn: (doc: CloudRunDoc) => CloudRunDoc): Promise<CloudRunDoc> {
  for (let attempt = 0; ; attempt++) {
    const current = await store.couch.get<CloudRunDoc>(store.db, runId(n));
    const next = fn(current ?? { _id: runId(n), type: "cloudrun", team: n, command: null, status: null, updatedAt: 0 });
    try {
      await store.couch.put(store.db, { ...next, _id: runId(n), ...(current ? { _rev: current._rev } : {}) });
      return next;
    } catch (e) {
      if (attempt >= 2 || !(e instanceof HttpError) || e.status !== 409) throw e;
    }
  }
}

export const cloudCommand: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  requireConfigured(ctx.env);
  const command = parseRunnerCommand(await body<RunnerCommandBody>(ctx.req), user);
  const service = await serviceDoc(ctx.store);
  const run = await ctx.store.couch.get<CloudRunDoc>(ctx.store.db, runId(n));

  if (command.action === "start") {
    const keys = await ctx.store.couch.get<GpuKeysDoc>(ctx.store.db, keysId(n));
    const missing = REQUIRED.filter((k) => !keys?.sealed[k]);
    if (missing.length) {
      throw new HttpError(409, `Add the team's ${missing.map((k) => LABEL[k]).join(", ")} in Settings → AI insights → RunPod first.`, "keys_missing");
    }
    if (!online(service)) throw new HttpError(503, "The cloud runner is offline right now, so nothing was started.", "runner_offline");
    const l = service!.limits;
    if (Number(command.count) > l.maxPods) throw new HttpError(400, `The cloud runner rents up to ${l.maxPods} GPUs per team.`, "bad_request");
    if (Number(command.hours) > l.maxHours) throw new HttpError(400, `The cloud runner runs up to ${l.maxHours} hours at a time.`, "bad_request");
    if (command.gpu !== null && !l.gpus.includes(String(command.gpu))) {
      const option = l.memory ? inMemory(await teamCatalog(ctx.env, n, keys!, l.cloud), l.memory).find((o) => o.id === command.gpu) : undefined;
      if (!option) throw new HttpError(400, "The cloud runner doesn't rent that GPU.", "bad_request");
      if (option.availability === "NONE") {
        throw new HttpError(409, `RunPod has no ${option.name} free right now. Pick another card, or try again later.`, "unavailable");
      }
    }
    if (run?.status && ACTIVE.includes(run.status.state)) throw new HttpError(409, `Already running ${run.status.event ?? "an event"}. Stop it first.`, "busy");
    if (command.runpodInsights) await requireCloudInsights(ctx, n);
    // A new run would lose track of GPUs the last one couldn't give back.
    if (cloudRunBilling(run?.status)) {
      throw new HttpError(409, "The last run's GPUs haven't been confirmed gone yet; Resonance keeps terminating them. Try again in a few minutes, or check runpod.io.", "busy");
    }
  } else if (!online(service) && run?.status && (ACTIVE.includes(run.status.state) || run.status.pods?.length)) {
    // The runner can't hear a Stop while it's down; give the GPUs back from here.
    const { complete } = await terminateRun(ctx.env, ctx.store, run, `Stopped by ${user.name} while the cloud runner was offline`);
    if (!complete) {
      await upsertRun(ctx.store, n, (doc) => ({ ...doc, command, updatedAt: Date.now() }));
      throw new HttpError(502, "RunPod didn't confirm the GPUs were terminated. Press Stop again in a minute, or stop them on runpod.io.", "upstream");
    }
  }
  const saved = await upsertRun(ctx.store, n, (doc) => ({ ...doc, command, updatedAt: Date.now() }));
  await notify(ctx.env, ctx.store, n, command.action === "start"
    ? {
        kind: "gpu",
        title: `Cloud GPUs starting for ${command.event}`,
        body: `${user.name} started ${command.count} GPU${command.count === 1 ? "" : "s"} for up to ${command.hours} hours. They bill to the team's RunPod account until stopped.`,
        path: "#/gpu",
      }
    : { kind: "gpu", title: "Cloud GPUs stopping", body: `${user.name} pressed Stop.`, path: "#/gpu" });
  return json({ ok: true, command: saved.command }, 202);
};

// The runner service ------------------------------------------------------------

export async function requireService(ctx: Ctx): Promise<void> {
  requireConfigured(ctx.env);
  const header = ctx.req.headers.get("Authorization") ?? "";
  const got = header.startsWith("Bearer ") ? header.slice(7) : "";
  // Compare hashes, so the comparison takes the same time whatever matches.
  if (!got || (await sha256(got)) !== (await sha256(ctx.env.RUNNER_SERVICE_TOKEN!))) {
    throw new HttpError(401, "That isn't the cloud runner's token.", "unauthorized");
  }
}

async function requireRun(ctx: Ctx, n: number): Promise<CloudRunDoc> {
  const run = await ctx.store.couch.get<CloudRunDoc>(ctx.store.db, runId(n));
  if (!run?.command) throw new HttpError(404, `Team ${n} has no cloud run.`, "not_found");
  return run;
}

const num = (v: unknown, min: number, max: number, fallback: number) => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : fallback;
};

/** `[min, max]` GB, both whole numbers from 1 to 1024, min <= max; anything else is null. */
function parseMemory(v: unknown): [number, number] | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const [lo, hi] = v.map(Number);
  const ok = (x: number) => Number.isInteger(x) && x >= 1 && x <= 1024;
  return ok(lo!) && ok(hi!) && lo! <= hi! ? [lo!, hi!] : null;
}

/** Every few seconds: the runner says it's alive (and its limits) and gets the teams' runs. */
export const serviceHeartbeat: Handler = async (ctx) => {
  await requireService(ctx);
  const b = await body<{ limits?: Record<string, unknown>; active?: unknown; version?: unknown; apiInsights?: unknown }>(ctx.req);
  const l = b.limits ?? {};
  const limits: ServiceLimits = {
    gpus: (Array.isArray(l.gpus) ? l.gpus : []).filter((g): g is string => typeof g === "string" && g.length <= 80).slice(0, 10),
    memory: parseMemory(l.memory),
    cloud: l.cloud === "COMMUNITY" ? "COMMUNITY" : "SECURE",
    maxPods: Math.floor(num(l.maxPods, 1, 8, 1)),
    maxHours: num(l.maxHours, 0.5, 24, 10),
    maxRuns: Math.floor(num(l.maxRuns, 1, 20, 1)),
  };
  const now = Date.now();
  const store = ctx.store;
  const current = await serviceDoc(store);
  const same = current && JSON.stringify(current.limits) === JSON.stringify(limits) && current.active === Number(b.active) && !!current.apiInsights === (b.apiInsights === true);
  // Writes at most every 30 s unless something changed.
  if (!current || !same || now - current.seenAt > 30_000) {
    const doc: ServiceDoc = {
      _id: SERVICE_ID,
      type: "service",
      seenAt: now,
      limits,
      active: Math.floor(num(b.active, 0, 100, 0)),
      version: typeof b.version === "string" ? b.version.slice(0, 20) : null,
      apiInsights: b.apiInsights === true,
    };
    await store.couch.put(store.db, current ? { ...doc, _rev: current._rev } : doc).catch((e) => {
      if (!(e instanceof HttpError && e.status === 409)) throw e;
    });
  }
  const [runs, aiKeys] = await Promise.all([
    store.couch.byPrefix<CloudRunDoc>(store.db, "cloudrun:"),
    b.apiInsights === true ? store.couch.byPrefix<AiKeyDoc>(store.db, "aikey:") : [],
  ]);
  return json({
    runs: runs.filter((r) => r.command).map((r) => ({ team: r.team, command: r.command, status: r.status, failsafe: r.failsafe ?? null })),
    // Teams with a Claude or OpenAI key saved. The key itself only comes from /service/teams/:team/ai-key.
    insights: aiKeys.map((k) => ({ team: k.team, updatedAt: k.updatedAt })),
  });
};

/** The team's keys, decrypted, while it has a run. */
export const serviceKeys: Handler = async (ctx) => {
  await requireService(ctx);
  const n = parseTeam(ctx.params.team);
  await requireRun(ctx, n);
  const doc = await ctx.store.couch.get<GpuKeysDoc>(ctx.store.db, keysId(n));
  const out: Record<string, string> = {};
  for (const k of GPU_KEYS) {
    const s = doc?.sealed[k];
    if (s) out[ENV_NAME[k]] = await unseal(ctx.env, n, k, s);
  }
  if (!REQUIRED.every((k) => out[ENV_NAME[k]])) throw new HttpError(409, "The team's GPU keys are incomplete.", "keys_missing");
  return json({ env: out });
};

/** A 15-minute database token for one team (agent role: AI results and GPU status only). */
export const serviceToken: Handler = async (ctx) => {
  await requireService(ctx);
  const n = parseTeam(ctx.params.team);
  // A run, or insights with the team's own Claude or OpenAI key.
  if (!(await ctx.store.couch.get<AiKeyDoc>(ctx.store.db, aiKeyId(n)))) await requireRun(ctx, n);
  if (!(await ctx.store.getTeam(n))) throw new HttpError(404, `Team ${n} isn't registered.`, "not_found");
  await ensureAgentGuard(ctx, n);
  const now = Math.floor(Date.now() / 1000);
  const exp = now + ACCESS_TTL_S;
  const accessToken = await signJwt(ctx.secret, { sub: "service:cloud-runner", "_couchdb.roles": [teamCouchRole(n), AGENT_ROLE], team: n, iat: now, exp });
  return json({ accessToken, expiresAt: exp * 1000, couchUrl: ctx.env.COUCHDB_URL, db: teamDb(n), team: n });
};

/** The runner reports a team's run: what the failsafe needs to clean up after it. */
/** What a run's change of state means to the team, if it's worth an alert. */
function runAlert(before: RunStatus | null | undefined, after: RunStatus) {
  if (before?.state === after.state) return null;
  const ev = after.event ?? before?.event ?? "the event";
  if (after.state === "running") return { title: `Cloud GPUs running for ${ev}`, body: "Parallax is scouting matches. AI results show up on the team board as they finish." };
  if (after.state === "error") return { title: `Cloud GPU run failed for ${ev}`, body: after.message ?? "The run stopped with an error. Check the GPU page." };
  if (before && ACTIVE.includes(before.state) && !ACTIVE.includes(after.state)) {
    const cost = after.cost != null ? ` It cost about $${after.cost.toFixed(2)}.` : "";
    return { title: `Cloud GPUs stopped for ${ev}`, body: `The GPUs were given back, so billing has stopped.${cost}` };
  }
  return null;
}

export const serviceRun: Handler = async (ctx) => {
  await requireService(ctx);
  const n = parseTeam(ctx.params.team);
  const previous = (await requireRun(ctx, n)).status;
  const b = await body<Record<string, unknown>>(ctx.req);
  const s = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : null);
  const status: RunStatus = {
    state: s(b.state, 20) ?? "idle",
    step: s(b.step, 20),
    event: s(b.event, 30),
    swarm: s(b.swarm, 60),
    pods: (Array.isArray(b.pods) ? b.pods : []).filter((p): p is string => typeof p === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(p)).slice(0, 16),
    startedAt: typeof b.startedAt === "number" ? b.startedAt : null,
    hours: typeof b.hours === "number" ? b.hours : null,
    message: s(b.message, 300),
    cost: typeof b.cost === "number" ? b.cost : null,
    at: Date.now(),
  };
  await upsertRun(ctx.store, n, (doc) => ({ ...doc, status, updatedAt: Date.now() }));
  const alert = runAlert(previous, status);
  if (alert) await notify(ctx.env, ctx.store, n, { kind: "gpu", ...alert, path: "#/gpu" });
  await warnNearLimit(ctx.env, ctx.store, n, status);
  return json({ ok: true });
};

/** Share of a run's hours after which the team hears it's nearly done (and still billing). */
const USAGE_WARN_AT = 0.8;

/** A usage warning, once per run, when a running run passes USAGE_WARN_AT of its time limit. */
async function warnNearLimit(env: Env, store: Store, n: number, st: RunStatus, now = Date.now()): Promise<void> {
  if (st.state !== "running" || !st.startedAt || !st.hours) return;
  if (now < st.startedAt + st.hours * USAGE_WARN_AT * 3_600_000) return;
  const alerts = await store.couch.get<AlertsDoc>(store.db, alertsId(n));
  if (!alerts || alerts.usageWarned === st.startedAt) return;
  await updateAlerts(store, n, (d) => ({ ...d, usageWarned: st.startedAt! }));
  const left = Math.max(0, Math.round((st.startedAt + st.hours * 3_600_000 - now) / 60_000));
  await notify(env, store, n, {
    kind: "usage",
    title: `Cloud GPUs have about ${left} minutes left${st.event ? ` on ${st.event}` : ""}`,
    body:
      `The run has used ${Math.round(USAGE_WARN_AT * 100)}% of its ${st.hours}-hour limit` +
      (st.cost != null ? ` (about $${st.cost.toFixed(2)} so far on the team's RunPod account)` : "") +
      ". It stops by itself at the limit; to keep going, start a new run from the GPU page after it ends.",
    path: "#/gpu",
  });
}

/** Sign-in options, and whether the dashboard should offer cloud GPUs. */
export const config: Handler = async (ctx) =>
  json({ providers: configuredProviders(ctx.env), email: true, cloud: await cloudInfo(ctx.env, ctx.store) });

/** Whether the dashboard should offer cloud GPUs, and the runner's limits. */
export async function cloudInfo(env: Env, store: Store) {
  if (!cloudConfigured(env)) return null;
  const s = await serviceDoc(store).catch(() => null);
  if (!s) return { online: false, gpus: [], memory: null, cloud: "SECURE" as Cloud, maxPods: 1, maxHours: 10, apiInsights: false };
  const { gpus, maxPods, maxHours } = s.limits;
  return { online: online(s), gpus, memory: s.limits.memory ?? null, cloud: s.limits.cloud ?? "SECURE", maxPods, maxHours, apiInsights: s.apiInsights === true };
}

// GPU choices and prices ------------------------------------------------------------

const catalogCache = new Map<string, { at: number; options: GpuOption[] }>();

/** RunPod's NVIDIA cards in `cloud`, cheapest first, at list price for one GPU. */
export async function runpodGpuOptions(key: string, cloud: Cloud): Promise<GpuOption[]> {
  const res = await reach(
    `${RUNPOD_REST}/catalog/gpus?include=AVAILABILITY&product=POD&cloud=${cloud}`,
    { headers: { Authorization: `Bearer ${key}` } },
    "RunPod",
    "get its GPU prices",
  );
  if (res.status === 401 || res.status === 403) {
    throw new HttpError(409, "RunPod no longer accepts the team's API key. Save it again in Settings → AI insights → RunPod.", "bad_key");
  }
  if (!res.ok) throw new HttpError(502, `RunPod answered ${res.status} for its GPU prices. Try again in a minute.`, "upstream");
  const gpus = ((await res.json().catch(() => null)) as { gpus?: unknown } | null)?.gpus;
  const side = cloud === "SECURE" ? "secure" : "community";
  const options: GpuOption[] = [];
  for (const g of Array.isArray(gpus) ? (gpus as Record<string, unknown>[]) : []) {
    const id = typeof g.id === "string" ? g.id : "";
    const mem = Number(g.memory);
    const price = Number((g.price as Record<string, unknown> | undefined)?.[side]);
    const nvidia = g.manufacturer === "NVIDIA" || id.startsWith("NVIDIA");
    if (!id || id.length > 80 || !nvidia || id.includes("MIG") || g[side] === false) continue;
    if (!(mem > 0) || !(price > 0)) continue;
    const a = g.availability;
    options.push({
      id,
      name: typeof g.name === "string" && g.name ? g.name.slice(0, 80) : id,
      memory: mem,
      price: Math.round(price * 1000) / 1000,
      availability: a === "HIGH" || a === "MEDIUM" || a === "LOW" || a === "NONE" ? a : null,
    });
  }
  return options.sort((a, b) => a.price - b.price || a.memory - b.memory || a.name.localeCompare(b.name));
}

const inMemory = (options: GpuOption[], [lo, hi]: [number, number]) => options.filter((o) => o.memory >= lo && o.memory <= hi);

/** RunPod's cards for the team (with the team's key), cached for a few minutes. */
async function teamCatalog(env: Env, n: number, keys: GpuKeysDoc, cloud: Cloud, now = Date.now()): Promise<GpuOption[]> {
  const sealed = keys.sealed.runpod;
  if (!sealed) return [];
  // A newly saved key gets a fresh list.
  const cacheKey = `${n}:${cloud}:${sealed.ct.slice(0, 16)}`;
  const hit = catalogCache.get(cacheKey);
  if (hit && now - hit.at < CATALOG_TTL_MS) return hit.options;
  const options = await runpodGpuOptions(await unseal(env, n, "runpod", sealed), cloud);
  catalogCache.set(cacheKey, { at: now, options });
  return options;
}

/** Forgets cached prices (tests). */
export const clearGpuCatalog = () => catalogCache.clear();

/** For the GPU page's picker (admins): the cards the team may rent, with RunPod's price for each. */
export const getGpuOptions: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  requireConfigured(ctx.env);
  const service = await serviceDoc(ctx.store);
  const keys = await ctx.store.couch.get<GpuKeysDoc>(ctx.store.db, keysId(n));
  if (!keys?.sealed.runpod) throw new HttpError(409, "Add the team's RunPod API key in Settings → AI insights → RunPod first.", "keys_missing");
  const l: ServiceLimits = service
    ? { ...service.limits, memory: service.limits.memory ?? null, cloud: service.limits.cloud ?? "SECURE" }
    : { gpus: [], memory: null, cloud: "SECURE", maxPods: 1, maxHours: 10, maxRuns: 1 };
  const all = await teamCatalog(ctx.env, n, keys, l.cloud);
  // What Parallax's own list costs (it rents whichever of them is free).
  const parallax = all.filter((o) => PARALLAX_DEFAULT_GPUS.includes(o.id)).map((o) => o.price);
  // The cards the runner names itself, then any in its memory range.
  const named = l.gpus.flatMap((g) => all.filter((o) => o.id === g));
  const ranged = l.memory ? inMemory(all, l.memory).filter((o) => !l.gpus.includes(o.id)) : [];
  return json({
    cloud: l.cloud,
    memory: l.memory,
    options: [...named, ...ranged],
    parallaxPrice: parallax.length ? { min: Math.min(...parallax), max: Math.max(...parallax) } : null,
  });
};

// The failsafe ------------------------------------------------------------------

/** v2 wraps the list as `{pods: [...]}`; a bare array (v1's shape) is accepted too. */
function podList(body: unknown): { id?: string; name?: string }[] {
  const pods = Array.isArray(body) ? body : (body as { pods?: unknown } | null)?.pods;
  return Array.isArray(pods) ? pods : [];
}

/**
 * Terminates a run's GPUs with the team's own RunPod key, and tells the runner to stop.
 * If RunPod couldn't list or delete them all, the run stays active with the pods still
 * to go, so the next sweep (or Stop) tries again instead of forgetting GPUs that bill.
 */
async function terminateRun(env: Env, store: Store, run: CloudRunDoc, reason: string): Promise<{ terminated: string[]; complete: boolean }> {
  const keys = await store.couch.get<GpuKeysDoc>(store.db, keysId(run.team));
  const sealed = keys?.sealed.runpod;
  if (!sealed) return { terminated: [], complete: false };
  const key = await unseal(env, run.team, "runpod", sealed);
  const auth = { Authorization: `Bearer ${key}`, "User-Agent": "resonance-scouting-auth" };
  const ids = new Set(run.status?.pods ?? []);
  // Pods created just before the runner went quiet may not have been reported: match the swarm's names too.
  const swarm = run.status?.swarm;
  let listed = true;
  if (swarm) {
    const res = await fetch(`${RUNPOD_REST}/pods`, { headers: auth }).catch(() => null);
    listed = !!res?.ok;
    for (const p of listed ? podList(await res!.json().catch(() => null)) : []) if (p.id && p.name?.startsWith(`${swarm}-`)) ids.add(p.id);
  }
  const terminated: string[] = [];
  for (const id of ids) {
    const res = await fetch(`${RUNPOD_REST}/pods/${encodeURIComponent(id)}`, { method: "DELETE", headers: auth }).catch(() => null);
    if (res && (res.ok || res.status === 404)) terminated.push(id);
  }
  const left = [...ids].filter((id) => !terminated.includes(id));
  const complete = listed && left.length === 0;
  const now = Date.now();
  await upsertRun(store, run.team, (doc) => ({
    ...doc,
    command: { id: randomToken(8), action: "stop", requestedBy: "the failsafe", requestedAt: now },
    status: !doc.status
      ? null
      : complete
        ? { ...doc.status, state: "error", pods: [], message: `${reason}, so its GPUs were terminated to stop the billing.`, at: now }
        : // Left active, and `at` untouched, so the sweep comes back for the rest.
          { ...doc.status, pods: left, message: `${reason}. RunPod didn't confirm all its GPUs were terminated; trying again.` },
    failsafe: { at: now, reason, terminated: [...new Set([...(doc.failsafe?.terminated ?? []), ...terminated])] },
    updatedAt: now,
  }));
  // Once when it starts trying and once when it's done, not every sweep in between.
  if (complete || !run.failsafe) await notify(env, store, run.team, {
    kind: "gpu",
    title: complete ? "The failsafe stopped the team's cloud GPUs" : "The failsafe is stopping the team's cloud GPUs",
    body: complete
      ? `${reason}, so its GPUs were terminated to stop the billing.`
      : `${reason}. RunPod hasn't confirmed every GPU is gone yet; it keeps trying every 10 minutes. Check runpod.io if this repeats.`,
    path: "#/gpu",
  });
  console.log(`cloud failsafe: team ${run.team}: ${reason}; terminated ${terminated.length} pod(s)${complete ? "" : `; ${left.length} left, RunPod list ${listed ? "ok" : "failed"}`}`);
  return { terminated, complete };
}

/** Cron: runs whose runner went quiet, or that went far past their hours, lose their GPUs. */
export async function sweepCloudRuns(env: Env, now = Date.now()): Promise<number> {
  if (!cloudConfigured(env)) return 0;
  const store = new Store(env);
  const service = await serviceDoc(store);
  const quiet = !service || now - service.seenAt > QUIET_MS;
  let swept = 0;
  for (const run of await store.couch.byPrefix<CloudRunDoc>(appDb(env), "cloudrun:")) {
    const st = run.status;
    if (!st || !cloudRunBilling(st)) continue;
    // Ended in an error with GPUs RunPod still lists (a forced stop that didn't take): terminate them
    // from here every sweep until they're gone, whatever the runner is doing.
    if (!ACTIVE.includes(st.state)) {
      await terminateRun(env, store, run, "The run ended with GPUs still rented");
      swept++;
      continue;
    }
    const overdue = !!st.startedAt && !!st.hours && now > st.startedAt + st.hours * 3_600_000 + OVERDUE_MS;
    const silent = quiet || now - st.at > QUIET_MS;
    if (!overdue && !silent) continue;
    await terminateRun(env, store, run, overdue ? "The run went 3 hours past its time limit" : "The cloud runner stopped reporting");
    swept++;
  }
  return swept;
}
