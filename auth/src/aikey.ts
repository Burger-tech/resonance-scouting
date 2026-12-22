/**
 * AI insights with a team's own Claude or OpenAI API key, instead of a GPU.
 *
 * A team admin saves one key and picks a model. The key is checked with its
 * service, sealed under GPU_KEYS_SECRET like the GPU keys (cloud.ts) and never
 * shown again. The cloud runner gets it only while the team has insights with
 * an API key turned on.
 *
 * API keys only: Anthropic doesn't let other apps use a Claude subscription's
 * sign-in, and OpenAI limits ChatGPT plan sign-in to open-source and locally
 * hosted apps unless it approves a hosted one.
 */
import { parseTeam, requireAdmin, requireUser, type Ctx, type Handler } from "./api";
import { reach, requireConfigured, requireService, sealValue, unsealValue, type Sealed } from "./cloud";
import { body, HttpError, json } from "./http";
import { teamDb } from "./store";

type Provider = "anthropic" | "openai";
/** What teams may pick, the default first. Prices are US dollars per million tokens in / out. */
const MODELS: Record<Provider, { id: string; name: string; price: [number, number] }[]> = {
  anthropic: [
    { id: "claude-opus-5-5", name: "Claude Opus 5.5", price: [4, 20] },
    { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", price: [2, 10] },
    { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", price: [0.1, 0.5] },
  ],
  openai: [
    { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", price: [2, 10] },
    { id: "gpt-6.3-astra", name: "GPT-6.3 Astra", price: [8, 40] },
    { id: "gpt-6-luna", name: "GPT-6 Luna", price: [0.1, 0.5] },
  ],
};
const NAME: Record<Provider, string> = { anthropic: "Claude", openai: "OpenAI" };

export interface AiKeyDoc {
  _id: string;
  _rev?: string;
  type: "aikey";
  team: number;
  provider: Provider;
  model: string;
  sealed: Sealed;
  last4: string;
  updatedAt: number;
  updatedBy: string;
}

export const aiKeyId = (n: number) => `aikey:${n}`;
const label = (n: number, provider: Provider) => `aikey:${n}:${provider}`;
const load = (ctx: Ctx, n: number) => ctx.store.couch.get<AiKeyDoc>(ctx.store.db, aiKeyId(n));

const publicKey = (doc: AiKeyDoc | null) => ({
  models: MODELS,
  saved: doc ? { provider: doc.provider, model: doc.model, last4: doc.last4, updatedAt: doc.updatedAt, updatedBy: doc.updatedBy } : null,
});

async function admin(ctx: Ctx) {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  return { user, n };
}

export const getAiKey: Handler = async (ctx) => {
  const { n } = await admin(ctx);
  return json(publicKey(await load(ctx, n)));
};

/** Catches the wrong kind of credential before it's sent anywhere, least of all to the other service. */
function checkShape(provider: Provider, key: string): void {
  if (key.startsWith("sk-ant-oat") || key.startsWith("sk-ant-ort")) {
    throw new HttpError(400, "That's a Claude subscription token, which Anthropic only allows in its own apps. Use an API key from platform.claude.com.", "bad_key");
  }
  if (key.startsWith("sk-ant-admin") || key.startsWith("sk-admin-")) {
    throw new HttpError(400, "That's an admin key, which can manage the whole account. Make a regular API key instead.", "bad_key");
  }
  if (!key.startsWith("sk-") || key.length < 20 || key.length > 400 || !/^[\x21-\x7e]+$/.test(key)) {
    throw new HttpError(400, `That doesn't look like a${provider === "openai" ? "n OpenAI" : " Claude"} API key.`, "bad_key");
  }
  if (key.startsWith("sk-ant-") !== (provider === "anthropic")) {
    throw new HttpError(400, `That key is for ${provider === "openai" ? "Claude" : "another service"}. Pick the service it belongs to.`, "bad_key");
  }
}

/** Looks the model up with the key: free, and it proves the account can use that model. */
async function checkWithService(provider: Provider, model: string, key: string): Promise<void> {
  const res = provider === "anthropic"
    ? await reach(`https://api.anthropic.com/v1/models/${model}`, { headers: { "x-api-key": key, "anthropic-version": "2026-10-21" } }, "Claude")
    : await reach(`https://api.openai.com/v1/models/${model}`, { headers: { Authorization: `Bearer ${key}` } }, "OpenAI");
  if (res.ok) return;
  const name = NAME[provider];
  if (res.status === 401) throw new HttpError(400, `${name} didn't accept that API key.`, "bad_key");
  if (res.status === 403) {
    throw new HttpError(400, `${name} says that key isn't allowed to read models. If it's a restricted key, let it read models and create responses.`, "no_access");
  }
  if (res.status === 404) throw new HttpError(400, `That ${name} account can't use this model. Pick another one.`, "no_access");
  throw new HttpError(502, `${name} answered ${res.status} when checking the key. Try again in a minute.`, "upstream");
}

/** `{provider, model, key?}`: without a key, changes the model and keeps the saved key. */
export const putAiKey: Handler = async (ctx) => {
  const { user, n } = await admin(ctx);
  requireConfigured(ctx.env);
  const b = await body<{ provider?: unknown; model?: unknown; key?: unknown }>(ctx.req);
  if (b.provider !== "anthropic" && b.provider !== "openai") throw new HttpError(400, "Pick Claude or OpenAI.", "bad_request");
  const provider = b.provider;
  const model = MODELS[provider].find((m) => m.id === b.model)?.id;
  if (!model) throw new HttpError(400, "Pick one of the listed models.", "bad_request");
  if (b.key !== undefined && typeof b.key !== "string") throw new HttpError(400, "The key must be text.", "bad_request");
  const current = await load(ctx, n);
  let key = b.key?.trim() ?? "";
  if (key) checkShape(provider, key);
  else if (current?.provider === provider) key = await unsealValue(ctx.env, label(n, provider), current.sealed);
  else throw new HttpError(400, `Paste the team's ${NAME[provider]} API key.`, "keys_missing");
  await checkWithService(provider, model, key);
  const doc: AiKeyDoc = {
    ...(current ? { _rev: current._rev } : {}),
    _id: aiKeyId(n),
    type: "aikey",
    team: n,
    provider,
    model,
    sealed: await sealValue(ctx.env, label(n, provider), key),
    last4: key.slice(-4),
    updatedAt: Date.now(),
    updatedBy: user.name,
  };
  await ctx.store.couch.put(ctx.store.db, doc);
  return json(publicKey(doc));
};

/** Forgets the key, and turns insights off if they were using it. */
export const deleteAiKey: Handler = async (ctx) => {
  const { n } = await admin(ctx);
  const { couch, db } = ctx.store;
  await couch.remove(db, aiKeyId(n));
  await couch.update<InsightsSwitch>(teamDb(n), "team-settings", (doc) =>
    doc.aiInsightsSetup === "api" && doc.aiInsights ? { ...doc, aiInsights: false } : null,
  );
  await couch.remove(teamDb(n), "gpu-ai-insights");
  return json(publicKey(null));
};

interface InsightsSwitch {
  aiInsights?: boolean;
  aiInsightsSetup?: string;
}

/** For the cloud runner: the key, only while the team has insights with an API key turned on. */
export const serviceAiKey: Handler = async (ctx) => {
  await requireService(ctx);
  const n = parseTeam(ctx.params.team);
  const doc = await load(ctx, n);
  if (!doc) throw new HttpError(404, `Team ${n} has no AI key.`, "not_found");
  const settings = await ctx.store.couch.get<InsightsSwitch>(teamDb(n), "team-settings");
  if (settings?.aiInsights !== true || settings.aiInsightsSetup !== "api") throw new HttpError(409, "AI insights are off for this team.", "off");
  return json({ provider: doc.provider, model: doc.model, key: await unsealValue(ctx.env, label(n, doc.provider), doc.sealed) });
};
