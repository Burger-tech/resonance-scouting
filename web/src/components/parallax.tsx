import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type AgentKeyInfo, type Session } from "../lib/session";
import { formatReportTime } from "../lib/stats";
import { MODES } from "../lib/teamdocs";
import type { MatchScoutingMode, TeamSettings } from "../lib/types";
import { Card, DangerButton, Field, PrimaryButton, SecondaryButton, TextAction } from "./ui";

/** Where the dashboard serves the agent script (built in from agent/resonance_agent.py). */
export function agentScriptUrl(): string {
  if (typeof window === "undefined") return "https://scout.chatfieldrobotics.org/resonance-agent.py";
  // The build uses a relative base, so resolve against this page (minus the #/route).
  return new URL("resonance-agent.py", window.location.href.split("#")[0]).toString();
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Who scouts matches: people, Parallax, or both. Saved in the team database for every tablet and dashboard. */
export function ModeCard({
  settings,
  canEdit,
  readOnlyNote,
  onSave,
  now,
}: {
  settings: TeamSettings | null;
  canEdit: boolean;
  /** Shown instead of the choices' hint when the viewer can't change it. */
  readOnlyNote?: string;
  onSave: (mode: MatchScoutingMode) => Promise<void>;
  now: number;
}) {
  const current = settings?.matchScouting ?? "both";
  const [saving, setSaving] = useState<MatchScoutingMode | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function pick(mode: MatchScoutingMode) {
    if (!canEdit || mode === current || saving) return;
    setSaving(mode);
    setError(null);
    try {
      await onSave(mode);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(null);
    }
  }

  return (
    <Card
      title="Match scouting"
      subtitle={canEdit ? "Who scouts matches at events. Tablets switch over the next time they sync." : (readOnlyNote ?? "A team admin can change this.")}
    >
      <div className="card-body">
        <div className="mode-options" role="radiogroup" aria-label="Who scouts matches">
          {MODES.map((m) => (
            <label key={m.id} className={`mode-option ${canEdit ? "" : "locked"}`}>
              <input type="radio" name="match-scouting" checked={(saving ?? current) === m.id} disabled={!canEdit || !!saving} onChange={() => void pick(m.id)} />
              <span className="mode-text">
                <span className="t-label-lg">{m.label}</span>
                <span className="t-body-sm c-muted">{m.detail}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="t-body-sm c-muted" style={{ marginTop: 10 }}>
          {saving
            ? "Saving…"
            : settings?.updatedAt
              ? `Set ${formatReportTime(settings.updatedAt, now)}${settings.updatedBy ? ` by ${settings.updatedBy}` : ""}.`
              : "Not set yet, so it's People and AI."}
        </div>
        {error && <div className="t-body-sm c-warning" style={{ marginTop: 6 }}>{error}</div>}
      </div>
    </Card>
  );
}

function CopyBox({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code-box copy-box">
      <pre aria-label={label}>{text}</pre>
      <SecondaryButton small onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true))}>
        {copied ? "Copied" : "Copy"}
      </SecondaryButton>
    </div>
  );
}

function AgentCommands({ env, args }: { env: string[]; args: string[] }) {
  const script = agentScriptUrl();
  const run = [...env, "python3 resonance_agent.py", ...args].join(" ");
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="t-body-sm c-muted">On the GPU machine, next to Parallax (Python 3.10+, nothing to install):</div>
      <CopyBox label="Download and start the agent" text={`curl -fsSL ${script} -o resonance_agent.py\n${run} --name "Vast 5090" --cost-per-hour 0.77`} />
      <div className="t-body-sm c-muted">
        Or from a laptop through <code>rp tunnel</code>, reading the pod's GPU over SSH:
      </div>
      <CopyBox
        label="Start the agent from a laptop"
        text={`${run} --name "Vast 5090" --parallax http://localhost:8014 \\\n  --gpu-cmd "rp ssh -- nvidia-smi --query-gpu=\\$QUERY --format=csv,noheader,nounits"`}
      />
    </div>
  );
}

/** Parallax connection for a hosted team: agent keys an admin can create and revoke. */
export function AgentKeys({ session, team, admin, authUrl, now }: { session: Session; team: number; admin: boolean; authUrl: string; now: number }) {
  const [keys, setKeys] = useState<AgentKeyInfo[] | null>(null);
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [name, setName] = useState("GPU");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setKeys((await api.agents(session, team)).agents);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [session, team]);
  useEffect(() => {
    if (admin) void load();
  }, [admin, load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.createAgent(session, team, name.trim());
      setCreated({ name: res.agent.name, key: res.key });
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(k: AgentKeyInfo) {
    if (!window.confirm(`Revoke "${k.name}"? An agent using it stops reporting within 15 minutes.`)) return;
    setError(null);
    try {
      await api.deleteAgent(session, team, k.id);
      if (created && keys?.length === 1) setCreated(null);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const defaultAuth = "https://auth.chatfieldrobotics.org";
  const authArg = authUrl.replace(/\/+$/, "") === defaultAuth ? [] : [`--auth-url ${authUrl}`];

  return (
    <Card
      title="Parallax"
      subtitle={
        admin
          ? "The Resonance agent runs beside Parallax on your GPU machine. It reports the GPU on the GPU page and copies Parallax's match results into your team's database."
          : "A team admin can connect a Parallax GPU machine here."
      }
      action={<TextAction href="#/gpu">GPU page →</TextAction>}
    >
      {admin && (
        <div className="card-body stack" style={{ gap: 12 }}>
          {created ? (
            <div className="secret-box">
              <div className="t-body-sm c-muted">
                Key for "{created.name}". Copy it now; it won't be shown again. It can only write AI results and GPU status, never reports or settings.
              </div>
              <CopyBox label="Agent key" text={created.key} />
              <AgentCommands env={[`RESONANCE_AGENT_KEY=${shellQuote(created.key)}`]} args={authArg} />
              <div className="t-body-sm c-muted">
                Rented machines can be read by their host, so revoke the key when the event is over.
              </div>
              <div>
                <SecondaryButton small onClick={() => setCreated(null)}>
                  Done
                </SecondaryButton>
              </div>
            </div>
          ) : (
            <form className="inline-form" onSubmit={create}>
              <Field label="Machine name" value={name} onChange={setName} placeholder="GPU" />
              <PrimaryButton type="submit" disabled={busy || !name.trim() || (keys?.length ?? 0) >= 10}>
                {busy ? "Creating…" : "Create agent key"}
              </PrimaryButton>
            </form>
          )}
          {keys && keys.length > 0 && (
            <div>
              {keys.map((k) => (
                <div className="kv" key={k.id}>
                  <span className="kv-label">
                    <span className="c-silver">{k.name}</span>
                    <span className="ai-hint">
                      Made {formatReportTime(Date.parse(k.createdAt), now)}
                      {k.lastUsedAt ? ` · last used ${formatReportTime(Date.parse(k.lastUsedAt), now)}` : " · never used"}
                    </span>
                  </span>
                  <DangerButton small onClick={() => void revoke(k)}>
                    Revoke
                  </DangerButton>
                </div>
              ))}
            </div>
          )}
          {keys && keys.length === 0 && !created && <div className="t-body-sm c-muted">No agent keys yet.</div>}
          {error && <div className="t-body-sm c-warning">{error}</div>}
        </div>
      )}
    </Card>
  );
}

/** Parallax connection for a self-hosted server: the agent writes straight to CouchDB on the LAN. */
export function SelfHostAgent({ couchUrl, db }: { couchUrl: string; db: string }) {
  // The dashboard reaches CouchDB through a read-mostly proxy; the agent needs CouchDB's own port.
  const direct = /^https?:\/\//.test(couchUrl) ? couchUrl.replace(/\/+$/, "") : "http://<server-ip>:5984";
  return (
    <Card
      title="Parallax"
      subtitle="The Resonance agent runs beside Parallax on your GPU machine. It reports the GPU on the GPU page and copies Parallax's match results into this database."
      action={<TextAction href="#/gpu">GPU page →</TextAction>}
    >
      <div className="card-body">
        <AgentCommands env={[]} args={[`--couch ${direct}`, `--db ${db || "scouting"}`]} />
        <div className="t-body-sm c-muted" style={{ marginTop: 10 }}>
          If CouchDB needs a login, add <code>--user admin</code> and set <code>RESONANCE_COUCH_PASSWORD</code>. The GPU machine has to reach the server, so a
          cloud GPU needs the laptop route above.
        </div>
      </div>
    </Card>
  );
}
