/**
 * Team alerts in Discord, Slack and email.
 *
 * Discord: a team admin adds the hosted Resonance bot to their server from
 * Settings (discord.ts) and picks a channel in Discord's own dialog. Discord
 * hands back a webhook for that channel, which alerts are posted to; the bot
 * itself answers /scout commands. Slack: an admin pastes an incoming-webhook
 * URL. Webhook addresses are secrets (anyone with one can post), so they're
 * sealed like the GPU keys and never shown again.
 *
 * Email: an admin picks which teammates get alerts by email (off unless
 * chosen). One email per alert goes to all of them, at most EMAILS_PER_DAY a
 * day per team, since the site's email (Resend) has a small daily allowance.
 *
 * What's sent, per kind and per place (Settings → Alerts): join requests;
 * cloud GPU runs starting, stopping, failing or stopped by the failsafe; usage
 * warnings (a run near its time limit, email alerts paused for the day);
 * pick-list teams whose new reports show a problem, and teams scouting rates
 * far above Statbotics (scouting.ts watches the reports for those two).
 * Sending is best effort; it never fails the request that caused it.
 */
import { parseTeam, requireAdmin, requireUser, type Handler } from "./api";
import { sealValue, unsealValue } from "./cloud";
import { alertEmail, emailConfigured, fromAddress, sendEmail } from "./email";
import { origins, type Env } from "./env";
import { body, HttpError, json } from "./http";
import type { Store } from "./store";

export type AlertKind = "joins" | "gpu" | "usage" | "picks" | "underrated";
export const ALERT_KINDS: AlertKind[] = ["joins", "gpu", "usage", "picks", "underrated"];
export type Channel = "discord" | "slack" | "email";
export const CHANNELS: Channel[] = ["discord", "slack", "email"];

/** Alert emails a team can get in a day (UTC); the site's whole Resend allowance is small. */
export const EMAILS_PER_DAY = 5;

type Sealed = { iv: string; ct: string };

export interface DiscordLink {
  guildId: string;
  guildName: string;
  channelId: string;
  webhookId: string;
  /** The channel's webhook URL (it includes the webhook's token). */
  webhook: Sealed;
  linkedBy: string;
  linkedAt: number;
  /** Discord said the webhook is gone (someone deleted it, or the bot was removed). */
  broken?: boolean;
}

export interface SlackLink {
  webhook: Sealed;
  last4: string;
  linkedBy: string;
  linkedAt: number;
  broken?: boolean;
}

export interface AlertsDoc {
  _id: string;
  _rev?: string;
  type: "alerts";
  team: number;
  discord?: DiscordLink;
  slack?: SlackLink;
  /** Before per-place settings: which alerts went out at all (false turns a kind off everywhere). */
  kinds?: Partial<Record<AlertKind, boolean>>;
  /** Where each kind goes. Unset: Discord and Slack on, email off (it's opted into). */
  routes?: Partial<Record<AlertKind, Partial<Record<Channel, boolean>>>>;
  /** Teammates (user ids) who get alert emails. */
  email?: { recipients: string[] };
  /** Alert emails sent today (UTC day), against EMAILS_PER_DAY. */
  emailDay?: { day: string; count: number };
  /** Where the report watcher (scouting.ts) got to. */
  watch?: { event: string; seq: string; underrated: string[]; at: number };
  /** The cloud run (by its start time) already warned about nearing its time limit. */
  usageWarned?: number;
}

/** Whether [kind] goes to [channel]: as set, else on for Discord and Slack and off for email. */
export function routed(doc: Pick<AlertsDoc, "kinds" | "routes">, kind: AlertKind, channel: Channel): boolean {
  if (doc.kinds?.[kind] === false) return false;
  return doc.routes?.[kind]?.[channel] ?? channel !== "email";
}

const utcDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

/** Which team a Discord server belongs to, for the bot's commands. */
export interface GuildDoc {
  _id: string;
  _rev?: string;
  type: "discordguild";
  guildId: string;
  team: number;
}

export const alertsId = (n: number) => `alerts:${n}`;
export const guildId = (id: string) => `discordguild:${id}`;
export const discordLabel = (n: number) => `alerts:${n}:discord`;
const slackLabel = (n: number) => `alerts:${n}:slack`;

export const discordConfigured = (env: Env) =>
  !!env.DISCORD_APPLICATION_ID && !!env.DISCORD_CLIENT_SECRET && !!env.DISCORD_PUBLIC_KEY && !!env.GPU_KEYS_SECRET;
const slackConfigured = (env: Env) => !!env.GPU_KEYS_SECRET;

export const DISCORD_API = "https://discord.com/api/v10";
/** Slack incoming webhooks: https://api.slack.com/messaging/webhooks */
const SLACK_WEBHOOK = /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/;
const BRAND = 0xb5121b;

/** The first dashboard origin: where alert links point. */
export const dashboardUrl = (env: Env) => origins(env)[0] ?? "";

export async function getAlerts(store: Store, n: number): Promise<AlertsDoc> {
  return (
    (await store.couch.get<AlertsDoc>(store.db, alertsId(n))) ?? {
      _id: alertsId(n),
      type: "alerts",
      team: n,
    }
  );
}

export async function updateAlerts(store: Store, n: number, fn: (doc: AlertsDoc) => AlertsDoc): Promise<AlertsDoc> {
  for (let attempt = 0; ; attempt++) {
    const current = await getAlerts(store, n);
    const next = fn(structuredClone(current));
    try {
      await store.couch.put(store.db, next);
      return next;
    } catch (e) {
      if (attempt >= 2 || !(e instanceof HttpError) || e.status !== 409) throw e;
    }
  }
}

// Sending -------------------------------------------------------------------------

export interface Alert {
  kind: AlertKind;
  title: string;
  body: string;
  /** A dashboard path such as `#/gpu`. */
  path?: string;
}

const slackEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function post(url: string, payload: unknown): Promise<"ok" | "gone" | "failed"> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "resonance-scouting-auth" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) return "ok";
    // Discord: 401/404 when the webhook was deleted. Slack: 403/404/410 when the app or channel is gone.
    return [401, 403, 404, 410].includes(res.status) ? "gone" : "failed";
  } catch {
    return "failed";
  }
}

export function discordPayload(env: Env, a: { title: string; body: string; path?: string }) {
  const url = a.path ? `${dashboardUrl(env)}/${a.path}` : undefined;
  return {
    username: "Resonance Scouting",
    // Text from people (names, notes) must never ping @everyone.
    allowed_mentions: { parse: [] },
    embeds: [{ title: a.title.slice(0, 250), description: a.body.slice(0, 3500), color: BRAND, ...(url ? { url } : {}) }],
  };
}

function slackPayload(env: Env, a: Alert) {
  const url = a.path ? `${dashboardUrl(env)}/${a.path}` : undefined;
  return { text: `*${slackEscape(a.title)}*\n${slackEscape(a.body)}${url ? `\n<${url}|Open the dashboard>` : ""}` };
}

export type Sent = { discord?: string; slack?: string; email?: string };

/** The addresses of the chosen teammates who are still on the team and have one. */
async function recipientEmails(store: Store, n: number, uids: string[]): Promise<string[]> {
  const users = await Promise.all(uids.map((u) => store.getUser(u)));
  return [...new Set(users.filter((u) => u?.team === n && u.email).map((u) => u!.email!))];
}

/**
 * Takes one of today's alert emails for the team, or says there are none
 * left. Returns how many are used, counting this one.
 */
async function reserveEmail(store: Store, n: number, now = Date.now()): Promise<number | null> {
  let used: number | null = null;
  await updateAlerts(store, n, (d) => {
    const day = utcDay(now);
    const count = d.emailDay?.day === day ? d.emailDay.count : 0;
    used = count < EMAILS_PER_DAY ? count + 1 : null;
    if (used !== null) d.emailDay = { day, count: used };
    return d;
  });
  return used;
}

async function sendAlertEmail(env: Env, store: Store, n: number, doc: AlertsDoc, alert: Alert): Promise<string> {
  if (!emailConfigured(env)) return "off";
  const to = await recipientEmails(store, n, doc.email?.recipients ?? []);
  if (!to.length) return "no_recipients";
  const used = await reserveEmail(store, n);
  if (used === null) return "limit";
  const last = used === EMAILS_PER_DAY;
  const mail = alertEmail({
    team: n,
    title: alert.title,
    body: alert.body,
    link: `${dashboardUrl(env)}/${alert.path ?? "#/overview"}`,
    note: last ? `That's the team's last alert email today (${EMAILS_PER_DAY} a day). More go to Discord or Slack until tomorrow.` : undefined,
  });
  const res = await sendEmail(env, {
    from: fromAddress(env, `FRC ${n} alerts`),
    to,
    ...mail,
    tags: [{ name: "kind", value: `alert_${alert.kind}` }],
  });
  if (!res.ok) {
    console.error(`alert email for team ${n} failed: ${res.reason} ${res.message}`);
    return "failed";
  }
  return last ? "ok_last" : "ok";
}

/**
 * Sends an alert everywhere the team routes its kind (with `force`, everywhere
 * linked, for the test); marks a webhook broken if it's gone. Never throws.
 */
export async function notify(env: Env, store: Store, n: number, alert: Alert, force = false): Promise<Sent> {
  const sent: Sent = {};
  try {
    if (!env.GPU_KEYS_SECRET) return sent;
    const doc = await store.couch.get<AlertsDoc>(store.db, alertsId(n));
    if (!doc) return sent;
    const wants = (c: Channel) => force || routed(doc, alert.kind, c);
    const gone: ("discord" | "slack")[] = [];
    await Promise.allSettled([
      (async () => {
        if (!doc.discord || !wants("discord")) return;
        sent.discord = "failed"; // until it's posted
        const url = await unsealValue(env, discordLabel(n), doc.discord.webhook);
        sent.discord = await post(url, discordPayload(env, alert));
        if (sent.discord === "gone") gone.push("discord");
      })(),
      (async () => {
        if (!doc.slack || !wants("slack")) return;
        sent.slack = "failed";
        const url = await unsealValue(env, slackLabel(n), doc.slack.webhook);
        sent.slack = await post(url, slackPayload(env, alert));
        if (sent.slack === "gone") gone.push("slack");
      })(),
      (async () => {
        if (!doc.email?.recipients.length || !wants("email")) return;
        sent.email = "failed";
        sent.email = await sendAlertEmail(env, store, n, doc, alert);
      })(),
    ]);
    const fixed = (["discord", "slack"] as const).filter((k) => sent[k] === "ok" && doc[k]?.broken);
    if (gone.length || fixed.length) {
      await updateAlerts(store, n, (d) => {
        for (const k of gone) if (d[k]) d[k]!.broken = true;
        for (const k of fixed) if (d[k]) delete d[k]!.broken;
        return d;
      });
    }
    // The day's emails just ran out: say so where the team still hears (once a day, since it's the last one).
    if (sent.email === "ok_last" && alert.kind !== "usage") {
      await notify(env, store, n, {
        kind: "usage",
        title: "Alert emails paused until tomorrow",
        body: `FRC ${n} has had today's ${EMAILS_PER_DAY} alert emails. Alerts keep coming here; email starts again tomorrow (UTC).`,
        path: "#/settings",
      });
    }
    if (sent.email === "ok_last") sent.email = "ok";
  } catch (e) {
    console.error(`alert for team ${n} failed`, e);
  }
  return sent;
}

// Settings (admins) -------------------------------------------------------------------

export function publicAlerts(env: Env, doc: AlertsDoc) {
  return {
    discord: {
      available: discordConfigured(env),
      linked: doc.discord
        ? { guildName: doc.discord.guildName, channelId: doc.discord.channelId, linkedBy: doc.discord.linkedBy, linkedAt: doc.discord.linkedAt, broken: !!doc.discord.broken }
        : null,
    },
    slack: {
      available: slackConfigured(env),
      linked: doc.slack ? { last4: doc.slack.last4, linkedBy: doc.slack.linkedBy, linkedAt: doc.slack.linkedAt, broken: !!doc.slack.broken } : null,
    },
    email: {
      available: emailConfigured(env),
      recipients: doc.email?.recipients ?? [],
      sentToday: doc.emailDay?.day === utcDay() ? doc.emailDay.count : 0,
      perDay: EMAILS_PER_DAY,
    },
    routes: Object.fromEntries(ALERT_KINDS.map((k) => [k, Object.fromEntries(CHANNELS.map((c) => [c, routed(doc, k, c)]))])) as Record<
      AlertKind,
      Record<Channel, boolean>
    >,
  };
}

export const getAlertSettings: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  return json(publicAlerts(ctx.env, await getAlerts(ctx.store, n)));
};

/** `{routes?: {<kind>: {discord?, slack?, email?}}, emailRecipients?: [user ids]}` */
export const patchAlertSettings: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const b = await body<{ routes?: Record<string, unknown>; emailRecipients?: unknown }>(ctx.req);
  let recipients: string[] | undefined;
  if (b.emailRecipients !== undefined) {
    if (!Array.isArray(b.emailRecipients) || !b.emailRecipients.every((u) => typeof u === "string")) {
      throw new HttpError(400, "Email recipients are a list of teammates.", "bad_request");
    }
    const members = new Set((await ctx.store.members(n)).map((m) => m.uid));
    recipients = [...new Set(b.emailRecipients as string[])];
    if (!recipients.every((u) => members.has(u))) throw new HttpError(400, "Alert emails can only go to people on the team.", "bad_request");
    if (recipients.length > 20) throw new HttpError(400, "Pick up to 20 people for alert emails.", "bad_request");
  }
  const doc = await updateAlerts(ctx.store, n, (d) => {
    for (const k of ALERT_KINDS) {
      const r = b.routes?.[k];
      if (!r || typeof r !== "object") continue;
      for (const c of CHANNELS) {
        const v = (r as Record<string, unknown>)[c];
        if (typeof v !== "boolean") continue;
        d.routes = { ...d.routes, [k]: { ...d.routes?.[k], [c]: v } };
        // Settings from before per-place routes turned a kind off everywhere; choosing a place replaces that.
        if (d.kinds?.[k] === false) delete d.kinds[k];
      }
    }
    if (recipients) d.email = { recipients };
    return d;
  });
  return json(publicAlerts(ctx.env, doc));
};

/** `{webhookUrl}`: checked by posting a hello, then sealed. */
export const putSlack: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  if (!slackConfigured(ctx.env)) throw new HttpError(503, "Alerts aren't set up on this server.", "not_configured");
  const b = await body<{ webhookUrl?: unknown }>(ctx.req);
  const url = typeof b.webhookUrl === "string" ? b.webhookUrl.trim() : "";
  if (!SLACK_WEBHOOK.test(url)) {
    throw new HttpError(400, "Paste a Slack incoming webhook address. It starts with https://hooks.slack.com/services/.", "bad_webhook");
  }
  const hello = await post(url, slackPayload(ctx.env, { kind: "joins", title: `Resonance Scouting is connected`, body: `FRC ${n}'s alerts will show up here. ${user.name} set this up.` }));
  if (hello !== "ok") throw new HttpError(400, "Slack didn't accept a message at that address. Check it and try again.", "bad_webhook");
  const webhook = await sealValue(ctx.env, slackLabel(n), url);
  const doc = await updateAlerts(ctx.store, n, (d) => ({ ...d, slack: { webhook, last4: url.slice(-4), linkedBy: user.name, linkedAt: Date.now() } }));
  return json(publicAlerts(ctx.env, doc));
};

export const deleteSlack: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const doc = await updateAlerts(ctx.store, n, (d) => {
    delete d.slack;
    return d;
  });
  return json(publicAlerts(ctx.env, doc));
};

/** Sends a test alert everywhere the team linked, whatever kinds are on. */
export const testAlerts: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const doc = await getAlerts(ctx.store, n);
  if (!doc.discord && !doc.slack && !doc.email?.recipients.length) {
    throw new HttpError(409, "Link Discord or Slack, or choose who gets emails, first.", "nothing_linked");
  }
  const sent = await notify(
    ctx.env,
    ctx.store,
    n,
    { kind: "joins", title: "Test alert", body: `${user.name} sent a test from Settings. FRC ${n}'s alerts show up here.`, path: "#/settings" },
    true,
  );
  return json({ sent, ...publicAlerts(ctx.env, await getAlerts(ctx.store, n)) });
};

/**
 * Removes everything a deleted team linked. The team's own records must go
 * (it throws otherwise, and the team isn't deleted), so a team registering the
 * number later can't inherit its webhooks or Discord server; telling Discord
 * and Slack is best effort.
 */
export async function forgetAlerts(env: Env, store: Store, n: number): Promise<void> {
  const doc = await store.couch.get<AlertsDoc>(store.db, alertsId(n));
  if (doc?.discord) await unlinkDiscordServer(env, store, n, doc.discord);
  // Any server mapping still pointing here (left by an install that didn't finish).
  for (const g of await store.couch.find<GuildDoc>(store.db, { type: "discordguild", team: n })) await store.couch.remove(store.db, g._id);
  await store.couch.remove(store.db, alertsId(n));
}

/** Deletes the channel webhook, frees the server for another team, and has the bot leave it. */
export async function unlinkDiscordServer(env: Env, store: Store, n: number, link: DiscordLink): Promise<void> {
  try {
    const url = await unsealValue(env, discordLabel(n), link.webhook);
    await fetch(url, { method: "DELETE", signal: AbortSignal.timeout(4000) }).catch(() => {});
  } catch {
    // A webhook we can't unseal can't be used either.
  }
  // Ours: must succeed (remove() throws if CouchDB refuses).
  const guild = await store.couch.get<GuildDoc>(store.db, guildId(link.guildId));
  if (guild?.team === n) await store.couch.remove(store.db, guild._id);
  if (env.DISCORD_BOT_TOKEN) {
    await fetch(`${DISCORD_API}/users/@me/guilds/${encodeURIComponent(link.guildId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
      signal: AbortSignal.timeout(4000),
    }).catch(() => {});
  }
}

