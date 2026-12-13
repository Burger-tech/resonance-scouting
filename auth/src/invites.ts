/**
 * Email invites: a team admin invites someone by email address. The email (or
 * a link the admin copies) carries a one-time token; whoever opens it and signs
 * in joins the team as a member right away, without a join request, since an
 * admin asked them. Tokens are stored hashed, work once, and expire after
 * INVITE_DAYS. Email goes through Resend (email.ts); without it, invites still
 * work as links.
 */
import { parseTeam, requireAdmin, requireUser, tokenResponse, type Ctx, type Handler } from "./api";
import { emailConfigured, fromAddress, inviteEmail, sendEmail } from "./email";
import { origins } from "./env";
import { body, HttpError, json } from "./http";
import { randomToken, sha256 } from "./jwt";
import { normalizeEmail, randomHex, type User } from "./store";

export const INVITE_DAYS = 7;
const INVITE_MS = INVITE_DAYS * 24 * 3_600_000;
/** Emails a team can send a day (the site's Resend plan allows 100 in all). */
export const TEAM_DAILY_EMAILS = 20;
const MAX_PENDING = 50;
/** Between two emails of the same invite. */
const RESEND_GAP_MS = 60_000;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
const TOKEN_RE = /^rsi_([0-9a-f]{16})_([A-Za-z0-9_-]{16,64})$/;

interface InviteDoc {
  _id: string;
  _rev?: string;
  type: "invite";
  id: string;
  team: number;
  email: string;
  secretHash: string;
  invitedBy: string;
  invitedByName: string;
  createdAt: number;
  expiresAt: number;
  lastSentAt: number | null;
  sends: number;
  /** Set when someone redeems it, just before it's deleted. */
  usedBy?: string | null;
}

interface QuotaDoc {
  _id: string;
  _rev?: string;
  type: "invitequota";
  team: number;
  day: string;
  count: number;
}

const inviteId = (id: string) => `invite:${id}`;
const quotaId = (n: number) => `invitequota:${n}`;
const today = () => new Date().toISOString().slice(0, 10);

function publicInvite(d: InviteDoc) {
  return { id: d.id, email: d.email, invitedBy: d.invitedByName, createdAt: d.createdAt, expiresAt: d.expiresAt, lastSentAt: d.lastSentAt, sends: d.sends };
}

/** The dashboard the admin is using (from the request), so links open the same site. */
function dashboardOrigin(ctx: Ctx): string {
  const allowed = origins(ctx.env);
  const origin = (ctx.req.headers.get("Origin") ?? "").replace(/\/+$/, "");
  return allowed.includes(origin) ? origin : allowed[0]!;
}

const linkFor = (ctx: Ctx, d: InviteDoc, secret: string) => `${dashboardOrigin(ctx)}/#/invite/rsi_${d.id}_${secret}`;

async function teamInvites(ctx: Ctx, n: number): Promise<InviteDoc[]> {
  const all = await ctx.store.couch.find<InviteDoc>(ctx.store.db, { type: "invite", team: n });
  const now = Date.now();
  // Expired and redeemed ones go the next time anyone looks.
  for (const d of all.filter((d) => d.expiresAt <= now || d.usedBy)) await ctx.store.couch.remove(ctx.store.db, d._id).catch(() => {});
  return all.filter((d) => d.expiresAt > now && !d.usedBy).sort((a, b) => b.createdAt - a.createdAt);
}

/** Counts one email against the team's daily allowance; false when it's used up. */
async function takeQuota(ctx: Ctx, n: number): Promise<boolean> {
  const day = today();
  const couch = ctx.store.couch;
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await couch.get<QuotaDoc>(ctx.store.db, quotaId(n));
    const count = cur?.day === day ? cur.count : 0;
    if (count >= TEAM_DAILY_EMAILS) return false;
    try {
      await couch.put(ctx.store.db, { _id: quotaId(n), ...(cur ? { _rev: cur._rev } : {}), type: "invitequota", team: n, day, count: count + 1 });
      return true;
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 409)) throw e;
    }
  }
  return false;
}

/** Emails the invite (when email is set up and the team has allowance left). Null when sent, else why not. */
async function deliver(ctx: Ctx, d: InviteDoc, link: string, teamName: string): Promise<string | null> {
  if (!emailConfigured(ctx.env)) return null;
  if (!(await takeQuota(ctx, d.team))) return `Your team has sent ${TEAM_DAILY_EMAILS} invite emails today, the most for one day.`;
  const message = inviteEmail({ inviter: d.invitedByName, team: d.team, teamName, link, days: INVITE_DAYS });
  const sent = await sendEmail(ctx.env, {
    from: fromAddress(ctx.env, `FRC ${d.team} via Resonance Scouting`),
    to: d.email,
    ...message,
    tags: [
      { name: "kind", value: "invite" },
      { name: "team", value: String(d.team) },
    ],
    idempotencyKey: `invite-${d.id}-${d.sends}`,
  });
  return sent.ok ? null : sent.message;
}

async function issue(ctx: Ctx, d: InviteDoc, teamName: string) {
  // A fresh token each time it's sent: the old link stops working.
  const secret = randomToken(24);
  const link = linkFor(ctx, d, secret);
  const next: InviteDoc = { ...d, secretHash: await sha256(secret), sends: d.sends + 1 };
  const emailError = await deliver(ctx, next, link, teamName);
  const emailed = emailConfigured(ctx.env) && emailError === null;
  if (emailed) next.lastSentAt = Date.now();
  await ctx.store.couch.put(ctx.store.db, next);
  return { invite: publicInvite(next), link, emailed, emailError: emailed ? null : emailError };
}

async function adminTeam(ctx: Ctx) {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireAdmin(user, n);
  const team = await ctx.store.getTeam(n);
  if (!team) throw new HttpError(404, `Team ${n} isn't registered.`, "not_found");
  return { user, n, teamName: team.name };
}

export const list: Handler = async (ctx) => {
  const { n } = await adminTeam(ctx);
  return json({ email: emailConfigured(ctx.env), days: INVITE_DAYS, invites: (await teamInvites(ctx, n)).map(publicInvite) });
};

/** `{email}`: invites them (or sends their pending invite again). The link comes back too, for copying. */
export const create: Handler = async (ctx) => {
  const { user, n, teamName } = await adminTeam(ctx);
  const b = await body<{ email?: unknown }>(ctx.req);
  const email = typeof b.email === "string" ? normalizeEmail(b.email) : "";
  if (email.length > 254 || !EMAIL_RE.test(email)) throw new HttpError(400, "That doesn't look like an email address.", "bad_request");
  if ((await ctx.store.members(n)).some((m) => m.email === email)) throw new HttpError(409, `${email} is already on FRC ${n}.`, "already_member");
  const pending = await teamInvites(ctx, n);
  const existing = pending.find((d) => d.email === email);
  if (existing) return json(await resendIfAllowed(ctx, existing, teamName), 200);
  if (pending.length >= MAX_PENDING) throw new HttpError(409, `FRC ${n} has ${MAX_PENDING} invites waiting. Revoke some first.`, "too_many");
  const now = Date.now();
  const id = randomHex(8);
  const doc: InviteDoc = {
    _id: inviteId(id),
    type: "invite",
    id,
    team: n,
    email,
    secretHash: "",
    invitedBy: user.uid,
    invitedByName: user.name,
    createdAt: now,
    expiresAt: now + INVITE_MS,
    lastSentAt: null,
    sends: 0,
  };
  return json(await issue(ctx, doc, teamName), 201);
};

async function resendIfAllowed(ctx: Ctx, d: InviteDoc, teamName: string) {
  if (d.lastSentAt && Date.now() - d.lastSentAt < RESEND_GAP_MS) {
    throw new HttpError(429, "That invite was just sent. Give it a minute before sending it again.", "too_soon");
  }
  // Sending again also gives it a full week.
  return issue(ctx, { ...d, expiresAt: Date.now() + INVITE_MS }, teamName);
}

export const resend: Handler = async (ctx) => {
  const { n, teamName } = await adminTeam(ctx);
  const d = (await teamInvites(ctx, n)).find((i) => i.id === ctx.params.id);
  if (!d) throw new HttpError(404, "That invite is gone. It may have been used or revoked.", "not_found");
  return json(await resendIfAllowed(ctx, d, teamName));
};

export const revoke: Handler = async (ctx) => {
  const { n } = await adminTeam(ctx);
  const d = await ctx.store.couch.get<InviteDoc>(ctx.store.db, inviteId(String(ctx.params.id)));
  if (d && d.team === n) await ctx.store.couch.remove(ctx.store.db, d._id);
  return json({ ok: true });
};

const GONE = "This invite link doesn't work any more. It may have been used, revoked or replaced, or it expired. Ask a team admin for a new one.";

/** The invite a link points at, if the link is still good. */
async function fromToken(ctx: Ctx): Promise<InviteDoc> {
  const m = TOKEN_RE.exec(String(ctx.params.token ?? ""));
  const d = m ? await ctx.store.couch.get<InviteDoc>(ctx.store.db, inviteId(m[1]!)) : null;
  if (!d || d.type !== "invite" || d.usedBy || d.expiresAt <= Date.now() || (await sha256(m![2]!)) !== d.secretHash) {
    throw new HttpError(404, GONE, "invite_gone");
  }
  return d;
}

/** Public: what the link is for, so the dashboard can say who's inviting whom before sign-in. */
export const preview: Handler = async (ctx) => {
  const d = await fromToken(ctx);
  const team = await ctx.store.getTeam(d.team);
  if (!team) throw new HttpError(404, GONE, "invite_gone");
  return json({ team: d.team, teamName: team.name, invitedBy: d.invitedByName, email: d.email, expiresAt: d.expiresAt });
};

/** The signed-in person joins the team. Returns a new session (tokens + profile) with the team in it. */
export const accept: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const d = await fromToken(ctx);
  if (user.team === d.team) {
    await ctx.store.couch.remove(ctx.store.db, d._id).catch(() => {});
    return json(await tokenResponse(ctx, user));
  }
  if (user.team) {
    throw new HttpError(409, `You're on FRC ${user.team}. Leave it in Settings first, then open this link again to join FRC ${d.team}.`, "on_another_team");
  }
  if (!(await ctx.store.getTeam(d.team))) throw new HttpError(404, GONE, "invite_gone");
  // Claim it first (the revision check makes it single-use even if two people open it at once).
  const claimed = await ctx.store.couch.update<InviteDoc>(ctx.store.db, d._id, (cur) =>
    cur.usedBy || cur.secretHash !== d.secretHash ? null : { ...cur, usedBy: user.uid },
  );
  if (!claimed) throw new HttpError(404, GONE, "invite_gone");
  const next = await ctx.store.updateUser(user.uid, (u: User) =>
    u.team ? null : { ...u, team: d.team, teamRole: "member", joinedAt: new Date().toISOString(), request: null },
  );
  await ctx.store.couch.remove(ctx.store.db, d._id).catch(() => {});
  if (!next) throw new HttpError(409, "You joined a team in the meantime.", "on_another_team");
  return json(await tokenResponse(ctx, next));
};
