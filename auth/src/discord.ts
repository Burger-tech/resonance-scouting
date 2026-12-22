/**
 * The hosted Resonance Discord bot.
 *
 * A team admin presses "Add to Discord" in Settings. Discord asks them which
 * server and which channel; it then sends them back here with a code that
 * gives us that channel's webhook (alerts go there, see alerts.ts) and tells
 * us the server, so the bot's /scout commands know which team they're for.
 * Nothing to host: the bot is one Discord application, run by this Worker
 * through Discord's HTTP interactions.
 *
 * Setup (once, by whoever runs the site): see auth/README.md → Discord bot.
 */
import { parseTeam, requireAdmin, requireUser, type Ctx, type Handler } from "./api";
import {
  DISCORD_API,
  dashboardUrl,
  discordConfigured,
  discordLabel,
  discordPayload,
  getAlerts,
  guildId,
  publicAlerts,
  unlinkDiscordServer,
  updateAlerts,
  type GuildDoc,
} from "./alerts";
import { sealValue, unsealValue } from "./cloud";
import { origins, type Env } from "./env";
import { body, HttpError, json } from "./http";
import { b64url, b64urlDecode, hmac, hmacVerify } from "./jwt";
import { flagged } from "./scouting";
import { teamDb } from "./store";

const STATE_TTL_MS = 15 * 60 * 1000;

interface InstallState {
  /** team */
  t: number;
  /** who */
  u: string;
  /** dashboard page to return to */
  r: string;
  /** expiry */
  e: number;
}

async function signInstall(ctx: Ctx, s: InstallState): Promise<string> {
  const payload = b64url(JSON.stringify(s));
  return `${payload}.${await hmac(ctx.secret, `discord-install.${payload}`)}`;
}

async function readInstall(ctx: Ctx, raw: string | null): Promise<InstallState | null> {
  const [payload, sig] = (raw ?? "").split(".");
  if (!payload || !sig || !(await hmacVerify(ctx.secret, `discord-install.${payload}`, sig))) return null;
  try {
    const s = JSON.parse(new TextDecoder().decode(b64urlDecode(payload))) as InstallState;
    return s.e >= Date.now() ? s : null;
  } catch {
    return null;
  }
}

const callbackUrl = (ctx: Ctx) => `${ctx.url.origin}/discord/callback`;

function requireDiscord(env: Env): void {
  if (!discordConfigured(env)) throw new HttpError(503, "The Discord bot isn't set up on this server.", "not_configured");
}

/** `{returnTo}` → `{url}`: Discord's page for adding the bot to a server and picking the alerts channel. */
export const discordInstall: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  requireDiscord(ctx.env);
  const b = await body<{ returnTo?: unknown }>(ctx.req);
  let back: URL;
  try {
    back = new URL(typeof b.returnTo === "string" ? b.returnTo : "");
  } catch {
    throw new HttpError(400, "Missing return address.", "bad_request");
  }
  if (!origins(ctx.env).includes(back.origin)) throw new HttpError(400, "That return address isn't allowed.", "bad_request");
  const state = await signInstall(ctx, { t: n, u: user.uid, r: `${back.origin}${back.pathname}`, e: Date.now() + STATE_TTL_MS });
  const url = new URL("https://discord.com/oauth2/authorize");
  url.search = new URLSearchParams({
    client_id: ctx.env.DISCORD_APPLICATION_ID!,
    // The bot (for /scout), its commands, and a webhook in the channel the admin picks (for alerts).
    scope: "bot applications.commands webhook.incoming",
    // Answers come back through interactions and alerts through the webhook: the bot needs no permissions.
    permissions: "0",
    response_type: "code",
    redirect_uri: callbackUrl(ctx),
    state,
    prompt: "consent",
  }).toString();
  return json({ url: url.toString() });
};

const back = (to: string, result: string) => Response.redirect(`${to}#/settings?discord=${encodeURIComponent(result)}`, 302);

/** Where Discord sends the admin back: trade the code for the webhook, and remember the server. */
export const discordCallback: Handler = async (ctx) => {
  const state = await readInstall(ctx, ctx.url.searchParams.get("state"));
  if (!state || !origins(ctx.env).includes(new URL(state.r).origin)) {
    throw new HttpError(400, "That Discord link is out of date. Start again from Settings.", "bad_state");
  }
  const code = ctx.url.searchParams.get("code");
  if (!code) return back(state.r, ctx.url.searchParams.get("error") === "access_denied" ? "cancelled" : "failed");
  requireDiscord(ctx.env);
  const user = await ctx.store.getUser(state.u);
  if (!user || user.team !== state.t || user.teamRole !== "admin") return back(state.r, "not_admin");

  const res = await fetch(`${DISCORD_API}/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${btoa(`${ctx.env.DISCORD_APPLICATION_ID}:${ctx.env.DISCORD_CLIENT_SECRET}`)}`,
    },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: callbackUrl(ctx) }).toString(),
  }).catch(() => null);
  const data = (res?.ok ? await res.json().catch(() => null) : null) as {
    guild?: { id?: string; name?: string };
    webhook?: { id?: string; url?: string; channel_id?: string; guild_id?: string };
  } | null;
  const hook = data?.webhook;
  const gid = data?.guild?.id ?? hook?.guild_id;
  if (!hook?.url || !hook.id || !hook.channel_id || !gid) return back(state.r, "failed");

  const n = state.t;
  // One team per server, so /scout always knows whose numbers to show.
  const taken = await ctx.store.couch.get<GuildDoc>(ctx.store.db, guildId(gid));
  if (taken && taken.team !== n) {
    await fetch(hook.url, { method: "DELETE" }).catch(() => {});
    return back(state.r, "server_taken");
  }
  const previous = (await getAlerts(ctx.store, n)).discord;
  if (previous && (previous.guildId !== gid || previous.webhookId !== hook.id)) {
    // Moving to another channel or server: tidy up the old one (the bot stays if it's the same server).
    if (previous.guildId === gid) {
      const old = await unsealValue(ctx.env, discordLabel(n), previous.webhook).catch(() => null);
      if (old) await fetch(old, { method: "DELETE" }).catch(() => {});
    } else {
      await unlinkDiscordServer(ctx.env, ctx.store, n, previous);
    }
  }
  if (!taken) await ctx.store.couch.put(ctx.store.db, { _id: guildId(gid), type: "discordguild", guildId: gid, team: n } satisfies GuildDoc);
  const webhook = await sealValue(ctx.env, discordLabel(n), hook.url);
  await updateAlerts(ctx.store, n, (d) => ({
    ...d,
    discord: {
      guildId: gid,
      guildName: String(data?.guild?.name ?? "your server").slice(0, 100),
      channelId: hook.channel_id!,
      webhookId: hook.id!,
      webhook,
      linkedBy: user.name,
      linkedAt: Date.now(),
    },
  }));
  await fetch(hook.url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(
      discordPayload(ctx.env, {
        title: "Resonance Scouting is connected",
        body: `FRC ${n}'s alerts will show up in this channel. ${user.name} set this up.\nTry \`/scout next\` or \`/scout team\` anywhere in the server.`,
        path: "#/overview",
      }),
    ),
  }).catch(() => {});
  return back(state.r, "linked");
};

export const discordUnlink: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const doc = await getAlerts(ctx.store, n);
  if (doc.discord) await unlinkDiscordServer(ctx.env, ctx.store, n, doc.discord);
  const next = await updateAlerts(ctx.store, n, (d) => {
    delete d.discord;
    return d;
  });
  return json(publicAlerts(ctx.env, next));
};

// Interactions (/scout) ------------------------------------------------------------------

const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));

/** Discord signs every interaction; anything unsigned is refused (Discord checks that we do). */
export async function verifyDiscord(publicKeyHex: string, signatureHex: string, timestamp: string, raw: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", hexBytes(publicKeyHex), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, hexBytes(signatureHex), new TextEncoder().encode(timestamp + raw));
  } catch {
    return false;
  }
}

interface Option {
  name: string;
  type: number;
  value?: unknown;
  options?: Option[];
}

interface Interaction {
  type: number;
  guild_id?: string;
  data?: { name?: string; options?: Option[] };
}

const reply = (content: string, embeds?: unknown[], ephemeral = false) =>
  json({ type: 4, data: { content, ...(embeds ? { embeds } : {}), allowed_mentions: { parse: [] }, ...(ephemeral ? { flags: 64 } : {}) } });

interface Lineup {
  match: string;
  teams: string[];
  time?: number;
}

interface EventDoc {
  event: string;
  title?: string;
  schedule?: Lineup[];
}

interface Report {
  type?: string;
  matchNumber?: string;
  robotNumber?: string;
  event?: string;
  scouterName?: string;
  text?: string;
  autoPerformance?: string;
  pointScoring?: string;
  special?: string;
  timestamp?: number;
}

const SEATS = ["R1", "R2", "R3", "B1", "B2", "B3"];
const matchLabel = (m: string) => (/^\d+$/.test(m) ? `Q${m}` : m.toUpperCase());

async function activeEvent(ctx: Ctx, n: number): Promise<EventDoc | null> {
  const db = teamDb(n);
  const settings = await ctx.store.couch.get<{ activeEvent?: string }>(db, "team-settings");
  if (!settings?.activeEvent) return null;
  return ctx.store.couch.get<EventDoc>(db, `event-${settings.activeEvent}`);
}

const avg = (xs: (string | undefined)[]) => {
  const nums = xs.map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0);
  return nums.length ? (nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(1) : "–";
};

async function nextMatch(ctx: Ctx, n: number, who: number, now = Date.now()): Promise<Response> {
  const plan = await activeEvent(ctx, n);
  if (!plan?.schedule?.length) return reply("There's no active event with a schedule yet. Set one on the dashboard's Events page.", undefined, true);
  const mine = plan.schedule.filter((m) => m.teams.includes(String(who)));
  if (!mine.length) return reply(`Team ${who} isn't in ${plan.event}'s schedule.`, undefined, true);
  // With times, the next one that hasn't started; without, the first one nobody has scouted yet.
  let next = mine.find((m) => m.time && m.time * (m.time < 1e12 ? 1000 : 1) > now - 3 * 60_000);
  if (!next && !mine.some((m) => m.time)) {
    const reported = new Set(
      (await ctx.store.couch.find<Report>(teamDb(n), { type: "match", event: plan.event })).map((r) => String(r.matchNumber)),
    );
    next = mine.find((m) => !reported.has(m.match));
  }
  if (!next) return reply(`Team ${who} has no more matches in ${plan.event}'s schedule.`);
  const seat = SEATS[next.teams.indexOf(String(who))]!;
  const red = seat.startsWith("R");
  const side = (from: number) => next!.teams.slice(from, from + 3).join(", ");
  const time = next.time ? ` · <t:${Math.round(next.time < 1e12 ? next.time : next.time / 1000)}:t>` : "";
  return reply("", [
    {
      title: `${who}'s next match: ${matchLabel(next.match)}${time}`,
      description: `**${red ? "Red" : "Blue"} ${seat.slice(1)}**\nWith: ${(red ? side(0) : side(3)).replace(String(who), `**${who}**`)}\nAgainst: ${red ? side(3) : side(0)}`,
      color: red ? 0xd32f2f : 0x1976d2,
      url: `${dashboardUrl(ctx.env)}/#/strategy`,
    },
  ]);
}

async function teamSummary(ctx: Ctx, n: number, who: number): Promise<Response> {
  const plan = await activeEvent(ctx, n);
  // Like the dashboard: one event at a time, never several competitions mixed.
  if (!plan) return reply("There's no active event. Set one on the dashboard's Events page.", undefined, true);
  const selector: Record<string, unknown> = { type: "match", robotNumber: String(who), event: plan.event };
  const reports = (await ctx.store.couch.find<Report>(teamDb(n), selector)).sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
  const where = ` at ${plan.event}`;
  if (!reports.length) return reply(`No match reports for ${who}${where} yet.`);
  const issues = reports.filter(flagged).length;
  const notes = reports
    .filter((r) => r.text?.trim())
    .slice(0, 3)
    .map((r) => `• ${matchLabel(String(r.matchNumber ?? "?"))}: ${r.text!.trim().replace(/\s+/g, " ").slice(0, 180)}`);
  return reply("", [
    {
      title: `Team ${who}${where}`,
      description: [
        `**${reports.length}** report${reports.length === 1 ? "" : "s"} · auto **${avg(reports.map((r) => r.autoPerformance))}** · teleop **${avg(reports.map((r) => r.pointScoring))}** (avg ratings)`,
        issues ? `${issues} with a breakdown or other issue` : "No breakdowns reported",
        ...(notes.length ? ["", ...notes] : []),
      ].join("\n"),
      color: 0xb5121b,
      url: `${dashboardUrl(ctx.env)}/#/teams/${who}`,
    },
  ]);
}

async function status(ctx: Ctx, n: number): Promise<Response> {
  const plan = await activeEvent(ctx, n);
  const lines = [plan ? `Active event: **${plan.title || plan.event}** (${plan.schedule?.length ?? 0} matches scheduled)` : "No active event."];
  if (plan) {
    const count = (await ctx.store.couch.find<Report>(teamDb(n), { type: "match", event: plan.event })).length;
    lines.push(`Match reports: **${count}**`);
  }
  const run = await ctx.store.couch.get<{ status?: { state?: string; event?: string | null; message?: string | null } | null }>(ctx.store.db, `cloudrun:${n}`);
  const st = run?.status;
  if (st && st.state && st.state !== "idle") lines.push(`Cloud GPUs: **${st.state}**${st.event ? ` for ${st.event}` : ""}${st.message ? ` · ${st.message}` : ""}`);
  return reply("", [{ title: `FRC ${n}`, description: lines.join("\n"), color: 0xb5121b, url: `${dashboardUrl(ctx.env)}/#/overview` }]);
}

export const discordInteractions: Handler = async (ctx) => {
  const key = ctx.env.DISCORD_PUBLIC_KEY;
  const raw = await ctx.req.text();
  const ok =
    !!key &&
    (await verifyDiscord(key, ctx.req.headers.get("X-Signature-Ed25519") ?? "", ctx.req.headers.get("X-Signature-Timestamp") ?? "", raw));
  if (!ok) return new Response("invalid request signature", { status: 401 });
  const i = JSON.parse(raw) as Interaction;
  if (i.type === 1) return json({ type: 1 }); // PING
  if (i.type !== 2 || i.data?.name !== "scout") return reply("I don't know that command.", undefined, true);

  const link = i.guild_id ? await ctx.store.couch.get<GuildDoc>(ctx.store.db, guildId(i.guild_id)) : null;
  // The team's own settings must still name this server: a mapping left behind (an install that
  // half-failed, or raced another) never answers with the team's data.
  const current = link ? (await getAlerts(ctx.store, link.team)).discord : undefined;
  if (!link || current?.guildId !== i.guild_id) {
    return reply("This server isn't linked to a team. A team admin links it from Settings → Alerts on the Resonance dashboard.", undefined, true);
  }
  const n = link.team;
  const sub = i.data.options?.[0];
  const opt = (name: string) => sub?.options?.find((o) => o.name === name)?.value;
  const teamArg = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 100000 ? v : null);
  try {
    switch (sub?.name) {
      case "next":
        return await nextMatch(ctx, n, teamArg(opt("team")) ?? n);
      case "team": {
        const who = teamArg(opt("number"));
        return who ? await teamSummary(ctx, n, who) : reply("Give a team number, like `/scout team 254`.", undefined, true);
      }
      case "status":
        return await status(ctx, n);
      default:
        return reply("Try `/scout next`, `/scout team` or `/scout status`.", undefined, true);
    }
  } catch (e) {
    console.error(`discord /scout for team ${n}`, e);
    return reply("Couldn't reach the team's data just now. Try again in a minute.", undefined, true);
  }
};

/** The commands the bot offers; scripts/discord-commands.mjs registers this list with Discord. */
export { default as COMMANDS } from "./discord-commands.json";

