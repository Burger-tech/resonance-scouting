import { useEffect, useState, type FormEvent } from "react";
import { navigate } from "../lib/router";
import { api, returnAddress, type AlertChannel, type AlertKind, type AlertSettings, type Member, type Session } from "../lib/session";
import { Card, DangerButton, Field, PrimaryButton, SecondaryButton, StatusPill, TextAction } from "./ui";
import { confirmAction } from "./confirm";

/** What came back from Discord's "Add to server" dialog (`#/settings?discord=…`). */
const DISCORD_RESULT: Record<string, { ok: boolean; text: string }> = {
  linked: { ok: true, text: "The Resonance bot is in your server. A hello is in the channel you picked." },
  cancelled: { ok: false, text: "Adding the bot was cancelled in Discord." },
  server_taken: { ok: false, text: "That Discord server is already linked to another team. Each server can belong to one team." },
  not_admin: { ok: false, text: "Only a team admin can link Discord." },
  failed: { ok: false, text: "Discord didn't finish adding the bot. Try again." },
};

const KINDS: { key: AlertKind; label: string; hint: string }[] = [
  { key: "joins", label: "Join requests", hint: "Someone asks to join the team." },
  { key: "gpu", label: "Cloud GPUs", hint: "Runs start, are running, stop or fail, and when the failsafe steps in." },
  { key: "usage", label: "Usage warnings", hint: "A cloud run nears its time limit (it bills until then); alert emails are used up for the day." },
  { key: "picks", label: "Pick-list teams with problems", hint: "A favorite or first/second pick gets a report with a breakdown or other issue." },
  {
    key: "underrated",
    label: "Teams that may be underrated",
    hint: "Your scouts rate a team in their top quarter while Statbotics puts it in the bottom half (first-event teams noted).",
  },
];

const PLACES: { key: AlertChannel; label: string }[] = [
  { key: "discord", label: "Discord" },
  { key: "slack", label: "Slack" },
  { key: "email", label: "Email" },
];

/** A place can take alerts: Discord or Slack linked, or someone picked for emails. */
const placeReady = (d: AlertSettings, p: AlertChannel) =>
  p === "discord" ? !!d.discord.linked : p === "slack" ? !!d.slack.linked : d.email.available && d.email.recipients.length > 0;

/** Settings → Alerts: the hosted Discord bot, a Slack webhook, and which alerts go out. Admins only. */
export function AlertsCard({ session, team, discordResult }: { session: Session; team: number; discordResult?: string }) {
  const [data, setData] = useState<AlertSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(discordResult ? (DISCORD_RESULT[discordResult] ?? DISCORD_RESULT.failed!) : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [slackUrl, setSlackUrl] = useState("");
  const [members, setMembers] = useState<Member[] | null>(null);

  useEffect(() => {
    let live = true;
    api.alerts(session, team).then(
      (d) => live && setData(d),
      (e: unknown) => live && setError((e as Error).message),
    );
    api.members(session, team).then(
      (r) => live && setMembers(r.members),
      () => live && setMembers([]),
    );
    // Shown once: drop ?discord=… so a reload doesn't repeat it.
    if (discordResult) navigate({ name: "settings", page: "alerts" }, { replace: true });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, team]);

  async function run(what: string, fn: () => Promise<AlertSettings | void>, done?: string) {
    setBusy(what);
    setError(null);
    setNote(null);
    try {
      const next = await fn();
      if (next) setData(next);
      if (done) setNote({ ok: true, text: done });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function addDiscord() {
    setBusy("discord");
    setError(null);
    try {
      window.location.assign(await api.discordInstallUrl(session, team, returnAddress()));
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  }

  function saveSlack(e: FormEvent) {
    e.preventDefault();
    void run("slack", async () => {
      const next = await api.setSlack(session, team, slackUrl.trim());
      setSlackUrl("");
      return next;
    }, "Slack is linked. A hello is in the channel.");
  }

  const linked = !!data && PLACES.some((p) => placeReady(data, p.key));
  const broken = !!data && (!!data.discord.linked?.broken || !!data.slack.linked?.broken);

  return (
    <Card
      title="Alerts"
      subtitle="Choose what your team hears about (join requests, cloud GPUs, usage, pick-list problems, underrated teams) and where: Discord, Slack or email. In Discord, /scout also answers with your scouting data."
      action={data && <StatusPill text={broken ? "Needs attention" : linked ? "On" : "Off"} color={broken ? "var(--warning)" : linked ? "var(--success)" : "var(--muted)"} />}
    >
      <div className="card-body stack" style={{ gap: 16 }}>
        {note && (
          <div className={`t-body-sm ${note.ok ? "c-success" : "c-warning"}`} role="status">
            {note.text}
          </div>
        )}
        {error && (
          <div className="t-body-sm c-warning" role="alert">
            {error}
          </div>
        )}
        {!data ? (
          !error && <div className="t-body-sm c-muted">Loading…</div>
        ) : (
          <>
            <section className="stack" style={{ gap: 6 }} aria-label="Discord">
              <div className="t-label c-silver">Discord</div>
              {!data.discord.available ? (
                <div className="t-body-sm c-muted">The Discord bot isn't set up on this site.</div>
              ) : data.discord.linked ? (
                <>
                  <div className="t-body-sm">
                    In <b>{data.discord.linked.guildName}</b>, added by {data.discord.linked.linkedBy} on{" "}
                    {new Date(data.discord.linked.linkedAt).toLocaleDateString()}.
                  </div>
                  {data.discord.linked.broken && (
                    <div className="t-body-sm c-warning">
                      Discord says the alerts channel's webhook is gone (deleted, or the bot was removed). Add the bot again to pick a channel.
                    </div>
                  )}
                  <div className="toolbar">
                    <SecondaryButton small onClick={() => void addDiscord()} disabled={!!busy}>
                      {busy === "discord" ? "Opening Discord…" : "Change channel"}
                    </SecondaryButton>
                    <DangerButton
                      small
                      onClick={async () => {
                        if (await confirmAction("Remove the Resonance bot from your Discord server? Alerts there stop, and /scout stops working.", { confirm: "Remove bot", danger: true })) {
                          void run("discord-off", () => api.removeDiscord(session, team), "The bot left your Discord server.");
                        }
                      }}
                    >
                      Remove
                    </DangerButton>
                  </div>
                </>
              ) : (
                <>
                  <div className="t-body-sm c-muted">
                    Add the Resonance bot to your server; Discord asks which server and which channel alerts go to. You need Manage Server there.
                    Anyone in the server can then use <code>/scout next</code>, <code>/scout team 254</code> and <code>/scout status</code>, so pick a
                    server for your team, not a public one.
                  </div>
                  <div className="toolbar">
                    <PrimaryButton onClick={() => void addDiscord()} disabled={!!busy}>
                      {busy === "discord" ? "Opening Discord…" : "Add to Discord"}
                    </PrimaryButton>
                  </div>
                </>
              )}
            </section>

            <section className="stack" style={{ gap: 6 }} aria-label="Slack">
              <div className="t-label c-silver">Slack</div>
              {!data.slack.available ? (
                <div className="t-body-sm c-muted">Slack alerts aren't set up on this site.</div>
              ) : data.slack.linked ? (
                <>
                  <div className="t-body-sm">
                    Webhook ending in {data.slack.linked.last4}, added by {data.slack.linked.linkedBy} on {new Date(data.slack.linked.linkedAt).toLocaleDateString()}.
                  </div>
                  {data.slack.linked.broken && <div className="t-body-sm c-warning">Slack stopped accepting messages at that webhook. Paste a new one.</div>}
                  <div className="toolbar">
                    <DangerButton small onClick={() => void run("slack-off", () => api.removeSlack(session, team), "Slack alerts are off.")}>
                      Remove
                    </DangerButton>
                  </div>
                </>
              ) : (
                <form className="stack" style={{ gap: 8 }} onSubmit={saveSlack} aria-label="Slack webhook">
                  <Field
                    label="Incoming webhook address"
                    type="password"
                    autoComplete="off"
                    value={slackUrl}
                    onChange={setSlackUrl}
                    placeholder="https://hooks.slack.com/services/…"
                    hint="In Slack: create an app → Incoming Webhooks → Add New Webhook to Workspace, pick the channel, then copy its address."
                  />
                  <div className="toolbar">
                    <PrimaryButton type="submit" disabled={!!busy || !slackUrl.trim()}>
                      {busy === "slack" ? "Checking…" : "Check and save"}
                    </PrimaryButton>
                  </div>
                </form>
              )}
            </section>

            <section className="stack" style={{ gap: 6 }} aria-label="Email">
              <div className="t-label c-silver">Email</div>
              {!data.email.available ? (
                <div className="t-body-sm c-muted">This site can't send email.</div>
              ) : (
                <>
                  <div className="t-body-sm c-muted">
                    Pick who gets alert emails, then choose which alerts go by email below. One email per alert goes to everyone picked, at most{" "}
                    {data.email.perDay} a day for the team ({data.email.sentToday} sent today); after that, alerts still go to Discord and Slack.
                  </div>
                  {!members ? (
                    <div className="t-body-sm c-muted">Loading the team…</div>
                  ) : (
                    <div className="stack" style={{ gap: 4 }}>
                      {members.map((m) => (
                        <label key={m.id} className="t-body-sm" style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                          <input
                            type="checkbox"
                            checked={data.email.recipients.includes(m.id)}
                            disabled={!!busy || !m.email}
                            onChange={(e) =>
                              void run("recipients", () =>
                                api.setAlerts(session, team, {
                                  emailRecipients: e.target.checked
                                    ? [...data.email.recipients, m.id]
                                    : data.email.recipients.filter((id) => id !== m.id),
                                }),
                              )
                            }
                          />
                          <span>
                            {m.name} <span className="c-muted">· {m.email ?? "no email on this account"}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </>
              )}
            </section>

            <section className="stack" style={{ gap: 6 }} aria-label="Which alerts">
              <div className="t-label c-silver">What to send, and where</div>
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Alert</th>
                      {PLACES.map((p) => (
                        <th key={p.key} style={{ textAlign: "center" }}>
                          {p.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {KINDS.map((k) => (
                      <tr key={k.key}>
                        <td>
                          <div className="t-body-sm">{k.label}</div>
                          <div className="t-body-sm c-muted">{k.hint}</div>
                        </td>
                        {PLACES.map((p) => {
                          const on = data.routes[k.key][p.key];
                          const ready = placeReady(data, p.key);
                          return (
                            <td key={p.key} style={{ textAlign: "center" }}>
                              <input
                                type="checkbox"
                                aria-label={`${k.label} by ${p.label}`}
                                title={ready ? undefined : `Set up ${p.label} above first`}
                                checked={on}
                                disabled={!!busy}
                                onChange={(e) => void run("routes", () => api.setAlerts(session, team, { routes: { [k.key]: { [p.key]: e.target.checked } } }))}
                              />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {linked && (
                <div>
                  <TextAction
                    onClick={() =>
                      void run("test", async () => {
                        const r = await api.testAlerts(session, team);
                        // Every linked place must confirm it; a place missing from the answer wasn't reached at all.
                        const linkedTo = PLACES.map((p) => p.key).filter((k) => placeReady(r, k));
                        const failed = linkedTo.filter((k) => !["ok"].includes(r.sent[k] ?? "")).map((k) => PLACES.find((p) => p.key === k)!.label);
                        setData(r);
                        if (failed.length) throw new Error(`${failed.join(" and ")} didn't take the test message${r.sent.email === "limit" ? " (today's emails are used up)" : ""}.`);
                        return r;
                      }, "Test sent.")
                    }
                  >
                    Send a test{data.email.recipients.length ? " (uses one of today's emails)" : ""}
                  </TextAction>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </Card>
  );
}
