/**
 * Email through Resend (https://resend.com/docs/api-reference/emails/send-email).
 * Off unless RESEND_API_KEY is set; senders must be on the domain verified in
 * Resend (INVITE_FROM, scout.chatfieldrobotics.org by default).
 */
import type { Env } from "./env";

export const RESEND_URL = "https://api.resend.com/emails";
const DEFAULT_FROM = "invite@scout.chatfieldrobotics.org";

export const emailConfigured = (env: Env) => !!env.RESEND_API_KEY;

/** The sending address, with a display name (`Name <address>`). */
export function fromAddress(env: Env, name: string): string {
  const address = (env.INVITE_FROM || DEFAULT_FROM).trim();
  return `${name.replace(/[<>"\r\n]/g, "")} <${address}>`;
}

export interface Email {
  from: string;
  /** One address, or several (alert emails go to all the chosen teammates at once). */
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  tags?: { name: string; value: string }[];
  /** Resend ignores a repeat with the same key for 24 hours. */
  idempotencyKey?: string;
}

export type SendResult = { ok: true; id: string } | { ok: false; reason: "quota" | "rejected" | "not_verified" | "unavailable"; message: string };

export async function sendEmail(env: Env, email: Email): Promise<SendResult> {
  let res: Response;
  try {
    res = await fetch(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "User-Agent": "resonance-scouting-auth",
        ...(email.idempotencyKey ? { "Idempotency-Key": email.idempotencyKey } : {}),
      },
      body: JSON.stringify({ from: email.from, to: Array.isArray(email.to) ? email.to : [email.to], subject: email.subject, html: email.html, text: email.text, tags: email.tags }),
    });
  } catch {
    return { ok: false, reason: "unavailable", message: "Couldn't reach the email service." };
  }
  const data = (await res.json().catch(() => ({}))) as { id?: unknown; message?: unknown; name?: unknown };
  if (res.ok && typeof data.id === "string") return { ok: true, id: data.id };
  const detail = typeof data.message === "string" ? data.message : "";
  if (res.status === 429) return { ok: false, reason: "quota", message: "The site has sent all the email it can for today." };
  if (res.status === 403 && /domain/i.test(detail)) return { ok: false, reason: "not_verified", message: "Email isn't fully set up on this site yet." };
  if (res.status === 400 || res.status === 422) return { ok: false, reason: "rejected", message: "The email service didn't accept that address." };
  return { ok: false, reason: "unavailable", message: `The email service answered ${res.status}.` };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const oneLine = (s: string, max: number) => s.replace(/[\r\n\t]+/g, " ").trim().slice(0, max);

/** A light, plain email that reads well in any mail app: a heading, a line of context, one button, and the fine print. */
function layout(o: { subject: string; heading: string; lead: string; button: string; link: string; fine: string; ignorable?: boolean }): string {
  const e = escapeHtml;
  const font = "font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;";
  const site = new URL(o.link).host;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(o.subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f5;padding:32px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e1e3e6;border-radius:10px;">
<tr><td style="padding:28px 28px 8px;${font}color:#17191c;">
<div style="font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#b5121b;">Resonance Scouting</div>
<h1 style="margin:10px 0 0;font-size:22px;line-height:28px;font-weight:700;">${e(o.heading)}</h1>
<p style="margin:12px 0 0;font-size:15px;line-height:22px;color:#3a3f45;">${e(o.lead)}</p>
</td></tr>
<tr><td style="padding:20px 28px;">
<a href="${e(o.link)}" style="display:inline-block;background:#b5121b;color:#ffffff;${font}font-size:15px;font-weight:700;text-decoration:none;padding:12px 22px;border-radius:8px;">${e(o.button)}</a>
</td></tr>
<tr><td style="padding:0 28px 26px;${font}font-size:13px;line-height:19px;color:#5f656c;">
${e(o.fine)}<br><br>
If the button doesn't work, open this address:<br><a href="${e(o.link)}" style="color:#b5121b;word-break:break-all;">${e(o.link)}</a>${o.ignorable === false ? "" : "<br><br>\nIf you weren't expecting this, you can ignore it."}
</td></tr>
</table>
<div style="${font}font-size:12px;color:#8b9096;padding-top:14px;">Resonance Scouting · ${e(site)}</div>
</td></tr>
</table>
</body></html>`;
}

/** The invite: who's asking, to which team, and the one-time link. */
export function inviteEmail(o: { inviter: string; team: number; teamName: string; link: string; days: number }): { subject: string; html: string; text: string } {
  const inviter = oneLine(o.inviter, 60) || "A team admin";
  const teamName = oneLine(o.teamName, 60);
  const team = `FRC ${o.team}`;
  const subject = `${inviter} invited you to join ${team} on Resonance Scouting`;
  const site = new URL(o.link).host;
  const fine = `Sign in or create an account when it asks, and you're on the team. The link works once and expires in ${o.days} days.`;
  const text = [
    `${inviter} invited you to join ${team}${teamName ? ` (${teamName})` : ""} on Resonance Scouting, the team's scouting app.`,
    "",
    `Join ${team}: ${o.link}`,
    "",
    fine,
    "",
    "If you weren't expecting this, you can ignore it.",
    "",
    `Resonance Scouting · ${site}`,
  ].join("\n");
  const html = layout({
    subject,
    heading: `Join ${team}${teamName ? ` · ${teamName}` : ""}`,
    lead: `${inviter} invited you to the team's scouting app, where scouts report matches and everyone sees the numbers.`,
    button: `Join ${team}`,
    link: o.link,
    fine,
  });
  return { subject, html, text };
}

/** A password reset link. */
export function resetEmail(o: { name: string; link: string; minutes: number }): { subject: string; html: string; text: string } {
  const name = oneLine(o.name, 60);
  const subject = "Reset your Resonance Scouting password";
  const site = new URL(o.link).host;
  const lead = `${name ? `Hi ${name}, someone` : "Someone"} asked to reset the password for this account. Choose a new one with the button below.`;
  const fine = `The link works once and expires in ${o.minutes} minutes. Resetting signs out every device that's signed in to this account.`;
  const text = [
    lead,
    "",
    `Reset your password: ${o.link}`,
    "",
    fine,
    "",
    "If you didn't ask for this, you can ignore it; your password stays the same.",
    "",
    `Resonance Scouting · ${site}`,
  ].join("\n");
  return { subject, html: layout({ subject, heading: "Reset your password", lead, button: "Choose a new password", link: o.link, fine }), text };
}

/** A team alert, like the ones posted to Discord or Slack. */
export function alertEmail(o: { team: number; title: string; body: string; link: string; note?: string }): { subject: string; html: string; text: string } {
  const title = oneLine(o.title, 150);
  const subject = `FRC ${o.team}: ${title}`;
  const site = new URL(o.link).host;
  const fine = [
    o.note,
    `You get these because a team admin chose you for alert emails (Settings → Alerts), where they can change what's sent.`,
  ]
    .filter(Boolean)
    .join(" ");
  const text = [title, "", o.body, "", `Open the dashboard: ${o.link}`, "", fine, "", `Resonance Scouting · ${site}`].join("\n");
  // The body is several lines (a digest); keep them apart in HTML too.
  const html = layout({ subject, heading: title, lead: o.body.slice(0, 3000), button: "Open the dashboard", link: o.link, fine, ignorable: false }).replace(
    /(<p style="margin:12px 0 0;[^"]*">)([\s\S]*?)(<\/p>)/,
    (_m, open: string, inner: string, close: string) => `${open}${inner.replace(/\n/g, "<br>")}${close}`,
  );
  return { subject, html, text };
}
