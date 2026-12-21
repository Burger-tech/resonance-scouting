import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type AgentKeyInfo, type CloudInfo, type GpuKeyName, type GpuKeys, type Session } from "../lib/session";
import { formatReportTime } from "../lib/stats";
import { MODES } from "../lib/teamdocs";
import { gpuSource } from "../lib/teamdocs";
import type { GpuSource, MatchScoutingMode, TeamSettings } from "../lib/types";
import { Card, CopyBox, DangerButton, Field, PrimaryButton, SecondaryButton, StatusPill, TextAction } from "./ui";

/** Where the dashboard serves the agent script (built in from agent/resonance_agent.py). */
export function agentScriptUrl(): string {
  if (typeof window === "undefined") return "https://scout.chatfieldrobotics.org/resonance-agent.py";
  // The build uses a relative base, so resolve against this page (minus the #/route).
  return new URL("resonance-agent.py", window.location.href.split("#")[0]).toString();
}

/** A file the dashboard serves beside itself (connect-gpu.sh, connect-gpu.ps1). */
export function servedUrl(file: string): string {
  if (typeof window === "undefined") return `https://scout.chatfieldrobotics.org/${file}`;
  return new URL(file, window.location.href.split("#")[0]).toString();
}

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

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

export function AiInsightsCard({ settings, onSave, readOnlyNote }: {
  settings: TeamSettings | null;
  onSave?: (enabled: boolean) => Promise<void>;
  readOnlyNote: string;
}) {
  const [saving, setSaving] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  async function change(enabled: boolean) {
    if (!onSave || saving !== null) return;
    setSaving(enabled);
    setError("");
    try {
      await onSave(enabled);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(null);
    }
  }
  return (
    <Card title="AI insights" subtitle={!onSave ? readOnlyNote : undefined}>
      <div className="card-body">
        <label className={`mode-option ${onSave ? "" : "locked"}`}>
          <input type="checkbox" role="switch" aria-label="AI insights" checked={saving ?? settings?.aiInsights ?? true}
            disabled={!onSave || saving !== null} onChange={(e) => void change(e.target.checked)} />
          <span className="mode-text">
            <span className="t-label-lg">{saving !== null ? "Saving…" : "Generate rankings and pick suggestions"}</span>
            <span className="t-body-sm c-muted">
              Between Parallax jobs, a small model uses spare VRAM on your own GPU to rank teams and suggest partners.
              On RunPod, you must also check “AI insights on this run” on the GPU page each time. Turning this off stops new insights on both.
              Check AI-written reasons against your scouting.
            </span>
          </span>
        </label>
        {error && <div role="alert" className="t-body-sm c-warning">{error}</div>}
      </div>
    </Card>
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

const GPU_KEY_FIELDS: { name: GpuKeyName; label: string; hint: string; optional?: boolean }[] = [
  { name: "runpod", label: "RunPod API key", hint: "runpod.io → Settings → API Keys. Give it read and write access. RunPod bills this account for the GPUs." },
  {
    name: "hf",
    label: "Hugging Face token",
    hint: "huggingface.co → Settings → Access Tokens (read). Request access to facebook/sam3 with the same account first; Parallax's tracker needs it.",
  },
  {
    name: "jev",
    label: "Jev token",
    hint: "Optional. Without it, Parallax reads robot numbers with its own model on the GPU, which takes a few more minutes to set up.",
    optional: true,
  },
];

/**
 * Cloud GPUs on the hosted site: an admin saves the team's own RunPod, Hugging
 * Face and The Blue Alliance keys. The server checks each one, stores it
 * encrypted and never shows it again; the shared runner uses them only while
 * the team has a run going.
 */
export function CloudGpuKeys({
  session,
  team,
  admin,
  info,
  keys,
  onSaved,
}: {
  session: Session;
  team: number;
  admin: boolean;
  info: CloudInfo;
  keys: GpuKeys | null;
  onSaved: (k: GpuKeys) => void;
}) {
  const [values, setValues] = useState<Record<GpuKeyName, string>>({ runpod: "", hf: "", tba: "", jev: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const entered = GPU_KEY_FIELDS.filter((f) => values[f.name].trim());

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !entered.length) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const patch = Object.fromEntries(entered.map((f) => [f.name, values[f.name].trim()]));
      onSaved(await api.saveGpuKeys(session, team, patch));
      setValues({ runpod: "", hf: "", tba: "", jev: "" });
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(name: GpuKeyName | "all") {
    const what = name === "all" ? "all of the team's cloud GPU keys" : `the ${GPU_KEY_FIELDS.find((f) => f.name === name)!.label}`;
    if (!window.confirm(`Remove ${what}? Cloud GPUs can't be started without the RunPod and Hugging Face keys. (The Blue Alliance key stays.)`)) return;
    setError(null);
    try {
      const names = name === "all" ? GPU_KEY_FIELDS.map((f) => f.name) : [name];
      onSaved(await api.saveGpuKeys(session, team, Object.fromEntries(names.map((n) => [n, null]))));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const status = keys?.ready
    ? { text: "Ready", color: "var(--success)" }
    : keys
      ? { text: "Needs keys", color: "var(--warning)" }
      : { text: info.online ? "Runner online" : "Runner offline", color: info.online ? "var(--success)" : "var(--muted)" };

  return (
    <Card
      title="Cloud GPUs"
      subtitle={
        <>
          Start Parallax for an event from the GPU page. The GPUs are rented on your team's own RunPod account, so RunPod bills you directly, and they're
          given back when the event's done, when someone presses Stop, or if anything goes quiet.
        </>
      }
      action={<StatusPill text={status.text} color={status.color} />}
    >
      {!admin ? (
        <div className="card-body t-body-sm c-muted">A team admin can set up cloud GPUs here.</div>
      ) : (
        <form className="card-body stack" style={{ gap: 14 }} onSubmit={save} aria-label="Cloud GPU keys">
          {!info.online && <div className="t-body-sm c-muted">The cloud runner is offline right now. You can still save keys.</div>}
          {GPU_KEY_FIELDS.map((f) => {
            const k = keys?.keys[f.name];
            return (
              <div key={f.name} className="stack" style={{ gap: 4 }}>
                <Field
                  label={`${f.label}${f.optional ? " (optional)" : ""}${k?.set ? ` · saved, ends in ${k.last4}` : ""}`}
                  type="password"
                  autoComplete="off"
                  value={values[f.name]}
                  onChange={(v) => setValues((cur) => ({ ...cur, [f.name]: v }))}
                  placeholder={k?.set ? "Paste a new one to replace it" : "Paste it here"}
                  hint={f.hint}
                />
                {k?.set && (
                  <div className="t-body-sm c-muted">
                    {k.detail ? `${k.detail} · ` : ""}checked {new Date(k.checkedAt).toLocaleDateString()}{" "}
                    <TextAction onClick={() => void remove(f.name)}>Remove</TextAction>
                  </div>
                )}
              </div>
            );
          })}
          {error && (
            <div className="t-body-sm c-warning" role="alert">
              {error}
            </div>
          )}
          {saved && !error && (
            <div className="t-body-sm c-muted" role="status">
              Saved. {keys?.ready ? "Start a run from the GPU page." : ""}
            </div>
          )}
          <div className="toolbar">
            <PrimaryButton type="submit" disabled={busy || !entered.length}>
              {busy ? "Checking…" : "Check and save"}
            </PrimaryButton>
            {keys?.ready && <TextAction href="#/gpu">GPU page →</TextAction>}
            {keys && Object.values(keys.keys).some((k) => k.set) && (
              <DangerButton small onClick={() => void remove("all")}>
                Remove all
              </DangerButton>
            )}
          </div>
          <div className="t-body-sm c-muted">
            Keys are checked with each service, stored encrypted, and never shown again. The Hugging Face and The Blue Alliance keys are copied onto your
            team's GPUs (which only your RunPod account can reach); the RunPod key never leaves Resonance's runner.
          </div>
          <div className={`t-body-sm ${keys?.keys.tba?.set ? "c-muted" : "c-warning"}`}>
            {keys?.keys.tba?.set
              ? "Runs also use the team's Blue Alliance key, from the card above."
              : "Runs also need the team's Blue Alliance key: add it in The Blue Alliance card above."}
          </div>
        </form>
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

const GPU_SOURCES: { id: GpuSource; label: string; detail: string }[] = [
  {
    id: "cloud",
    label: "Rent GPUs on RunPod",
    detail: "Start and stop GPUs for an event from the GPU page. RunPod bills your team by the hour while they run.",
  },
  {
    id: "own",
    label: "Our own computer",
    detail: "Parallax runs on a computer of yours with an NVIDIA or AMD GPU (16 GB or more). Nothing to rent; the computer has to stay on during the event.",
  },
];

/** Where Parallax runs: RunPod, or a computer of the team's own. Saved in the team database. */
export function GpuSourceCard({
  settings,
  canEdit,
  onSave,
  now,
}: {
  settings: TeamSettings | null;
  canEdit: boolean;
  onSave: (source: GpuSource) => Promise<void>;
  now: number;
}) {
  const current = gpuSource(settings);
  const [saving, setSaving] = useState<GpuSource | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function pick(source: GpuSource) {
    if (!canEdit || source === current || saving) return;
    setSaving(source);
    setError(null);
    try {
      await onSave(source);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(null);
    }
  }

  return (
    <Card title="GPUs" subtitle={canEdit ? "Where Parallax analyses match videos." : "A team admin can change this."}>
      <div className="card-body">
        <div className="mode-options" role="radiogroup" aria-label="Where Parallax runs">
          {GPU_SOURCES.map((m) => (
            <label key={m.id} className={`mode-option ${canEdit ? "" : "locked"}`}>
              <input type="radio" name="gpu-source" checked={(saving ?? current) === m.id} disabled={!canEdit || !!saving} onChange={() => void pick(m.id)} />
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
            : settings?.gpuSourceAt
              ? `Set ${formatReportTime(settings.gpuSourceAt, now)}${settings.gpuSourceBy ? ` by ${settings.gpuSourceBy}` : ""}.`
              : "Not set yet, so it's RunPod."}
        </div>
        {error && <div className="t-body-sm c-warning" style={{ marginTop: 6 }}>{error}</div>}
      </div>
    </Card>
  );
}

/** The commands that connect a computer, for a fresh key. Exported for tests. */
export function connectCommands(key: string, name: string, authUrl: string) {
  const defaultAuth = "https://auth.chatfieldrobotics.org";
  const auth = authUrl.replace(/\/+$/, "");
  const customAuth = auth !== defaultAuth;
  // The scripts fetch the runner from this same dashboard, so it matches this build.
  const site = servedUrl("").replace(/\/+$/, "");
  const linux = [
    `curl -fsSL ${servedUrl("connect-gpu.sh")} | \\`,
    `  RESONANCE_AGENT_KEY=${shellQuote(key)}${customAuth ? ` RESONANCE_AUTH_URL=${shellQuote(auth)}` : ""} RESONANCE_SITE=${shellQuote(site)} \\`,
    `  bash -s -- --name ${shellQuote(name)}`,
  ].join("\n");
  const windows = [
    `$env:RESONANCE_AGENT_KEY=${psQuote(key)}; $env:RESONANCE_AGENT_NAME=${psQuote(name)}${customAuth ? `; $env:RESONANCE_AUTH_URL=${psQuote(auth)}` : ""}`,
    `$env:RESONANCE_SITE=${psQuote(site)}; irm ${servedUrl("connect-gpu.ps1")} | iex`,
  ].join("\n");
  return { linux, windows };
}

/**
 * Connects a computer of the team's own: an admin makes a key for it and runs one command there.
 * The script installs Parallax if needed and runs the Parallax runner with --local-gpu, so the GPU
 * page gets a Start button for that computer.
 */
export function OwnGpuConnect({ session, team, admin, authUrl }: { session: Session; team: number; admin: boolean; authUrl: string }) {
  const [name, setName] = useState("Team PC");
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.createAgent(session, team, name.trim());
      setCreated({ name: res.agent.name, key: res.key });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const cmds = created ? connectCommands(created.key, created.name, authUrl) : null;
  return (
    <Card
      title="Connect your computer"
      subtitle={
        admin
          ? "Run one command on the computer with the GPU. It installs Parallax if it isn't there yet, asks for The Blue Alliance and Hugging Face keys, and keeps running in the background."
          : "A team admin can connect the team's GPU computer here."
      }
      action={<TextAction href="#/gpu">GPU page →</TextAction>}
    >
      {admin && (
        <div className="card-body stack" style={{ gap: 12 }}>
          {cmds && created ? (
            <div className="secret-box">
              <div className="t-body-sm c-muted">
                The commands below hold the key for "{created.name}", so copy them now; it won't be shown again. The key can only write AI results and GPU
                status, never reports or settings.
              </div>
              <CopyBox label="Linux (Ubuntu, Arch, Fedora…) or a WSL terminal" text={cmds.linux} />
              <CopyBox label="Windows (PowerShell; sets up WSL Ubuntu first)" text={cmds.windows} />
              <div className="t-body-sm c-muted">
                Setup takes 20 to 40 minutes the first time (about 20 GB of downloads). Once it's done, the computer shows up on the GPU page with a Start button.
                Revoke its key under Parallax below to disconnect it.
              </div>
              <div>
                <SecondaryButton small onClick={() => setCreated(null)}>
                  Done
                </SecondaryButton>
              </div>
            </div>
          ) : (
            <form className="inline-form" onSubmit={create}>
              <Field label="Computer name" value={name} onChange={setName} placeholder="Team PC" />
              <PrimaryButton type="submit" disabled={busy || !name.trim()}>
                {busy ? "Creating…" : "Get the connect command"}
              </PrimaryButton>
            </form>
          )}
          {error && <div className="t-body-sm c-warning">{error}</div>}
        </div>
      )}
    </Card>
  );
}

/**
 * The Blue Alliance key on its own, for teams that don't see the cloud GPU
 * keys (Parallax on their own computer, or a site without cloud GPUs). The
 * dashboard reads official scores, OPR and rankings with it.
 */
export function TbaKeyCard({
  session,
  team,
  admin,
  keys: shared,
  onSaved,
}: {
  session: Session;
  team: number;
  admin: boolean;
  /** The team's keys when another card already loaded them (the cloud GPU card), kept in step with it. */
  keys?: GpuKeys | null;
  onSaved?: (keys: GpuKeys) => void;
}) {
  const [own, setOwn] = useState<GpuKeys | null>(null);
  const keys = shared ?? own;
  const setKeys = (k: GpuKeys) => {
    setOwn(k);
    onSaved?.(k);
  };
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!admin || shared) return;
    let live = true;
    api.gpuKeys(session, team).then(
      (k) => live && setOwn(k),
      (e: unknown) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [session, team, admin, shared]);
  const saved = keys?.keys.tba;

  async function save(e: FormEvent, next: string | null) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setKeys(await api.saveGpuKeys(session, team, { tba: next }));
      setValue("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="The Blue Alliance"
      subtitle="Official scores, OPR and rankings beside your scouting, and the Scouting accuracy check on the Events page."
      action={saved?.set ? <StatusPill text="Key saved" color="var(--success)" /> : undefined}
    >
      {!admin ? (
        <div className="card-body t-body-sm c-muted">A team admin can add the team's Blue Alliance key here.</div>
      ) : (
        <form className="card-body stack" style={{ gap: 10 }} onSubmit={(e) => void save(e, value.trim())} aria-label="The Blue Alliance key">
          <Field
            label={`Read API key${saved?.set ? ` · saved, ends in ${saved.last4}` : ""}`}
            type="password"
            autoComplete="off"
            value={value}
            onChange={setValue}
            placeholder={saved?.set ? "Paste a new one to replace it" : "Paste it here"}
            hint="thebluealliance.com/account → Read API Keys. It's checked, stored encrypted, and never shown again; teammates' dashboards use it without seeing it."
          />
          {error && (
            <div className="t-body-sm c-warning" role="alert">
              {error}
            </div>
          )}
          <div className="toolbar">
            <PrimaryButton type="submit" disabled={busy || !value.trim()}>
              {busy ? "Checking…" : "Check and save"}
            </PrimaryButton>
            {saved?.set && (
              <TextAction onClick={() => void save({ preventDefault() {} } as FormEvent, null)}>Remove</TextAction>
            )}
          </div>
        </form>
      )}
    </Card>
  );
}
