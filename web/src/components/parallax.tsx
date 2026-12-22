import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type AgentKeyInfo, type CloudInfo, type GpuKeyName, type GpuKeys, type RevokedKeyInfo, type Session } from "../lib/session";
import { formatReportTime } from "../lib/stats";
import { MODES } from "../lib/teamdocs";
import type { MatchScoutingMode, TeamSettings } from "../lib/types";
import { Card, CopyBox, DangerButton, Field, PrimaryButton, SecondaryButton, StatusPill, TextAction } from "./ui";
import { confirmAction } from "./confirm";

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

export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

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
    if (!(await confirmAction(`Remove ${what}? Cloud GPUs can't be started without the RunPod and Hugging Face keys. (The Blue Alliance key stays.)`, { confirm: "Remove", danger: true }))) return;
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
          Start Parallax for an event from the AI page. The GPUs are rented on your team's own RunPod account, so RunPod bills you directly, and they're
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
              Saved. {keys?.ready ? "Start a run from the AI page." : ""}
            </div>
          )}
          <div className="toolbar">
            <PrimaryButton type="submit" disabled={busy || !entered.length}>
              {busy ? "Checking…" : "Check and save"}
            </PrimaryButton>
            {keys?.ready && <TextAction href="#/ai">AI page →</TextAction>}
            {keys && GPU_KEY_FIELDS.some((f) => keys.keys[f.name].set) && (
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
      subtitle="The Resonance agent runs beside Parallax on your GPU machine. It reports the GPU on the AI page and copies Parallax's match results into this database."
      action={<TextAction href="#/ai">AI page →</TextAction>}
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

const downloads = "https://scout.chatfieldrobotics.org/downloads/Resonance-Setup-";
export function SetupDownloads({ gpu = true }: { gpu?: boolean }) {
  return (
    <div className="stack t-body-sm">
      <div className="toolbar">
        <SecondaryButton small href={downloads + "Windows-x64.exe"}>
          Windows · .exe
        </SecondaryButton>
        <SecondaryButton small href={downloads + "Debian-amd64.deb"}>
          Debian / Ubuntu · .deb
        </SecondaryButton>
        <SecondaryButton small href={downloads + "Arch-x86_64.pkg.tar.zst"}>
          Arch · .pkg.tar.zst
        </SecondaryButton>
      </div>
      <span>
        {gpu &&
          "On Windows it asks where to put its Linux environment, and may need a restart to turn on WSL. "}
        Run the installer, or open the package in your software manager. Then open Resonance Desktop.
      </span>
      <span className="c-muted">
        No package manager? Download the{" "}
        <a className="text-link" href={downloads + "Linux-x86_64"} download>
          portable Linux app
        </a>
        , allow execution in Properties → Permissions and double-click it.
      </span>
    </div>
  );
}

/** One key per computer, whether the admin uses the installer or the command line. */
export function OwnGpuConnect({
  session,
  team,
  now,
  onCreated,
  insightsOnly = false,
  account = false,
  split = false,
}: {
  session: Session;
  team: number;
  now: number;
  onCreated: (name: string | null) => void;
  insightsOnly?: boolean;
  /** For an account on any computer, rather than a GPU. */
  account?: boolean;
  /** Match video on this GPU and an account for rankings: one key does both. */
  split?: boolean;
}) {
  const [keys, setKeys] = useState<AgentKeyInfo[] | null>(null);
  const [revoked, setRevoked] = useState<RevokedKeyInfo[]>([]);
  const [created, setCreated] = useState<{ id: string; name: string; key: string } | null>(null);
  const [name, setName] = useState("Team PC");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await api.agents(session, team);
      setKeys(list.agents);
      setRevoked(list.revoked ?? []);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [session, team]);
  useEffect(() => {
    void load();
  }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.createAgent(session, team, name.trim());
      setCreated({ id: res.agent.id, name: res.agent.name, key: res.key });
      onCreated(res.agent.name);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(k: AgentKeyInfo) {
    // The service notes use at most every 10 minutes, and a running computer asks again within 15.
    const inUse = !!k.lastUsedAt && now - Date.parse(k.lastUsedAt) < 30 * 60_000;
    const warning = inUse ? "A computer is using this key right now. It" : "Any computer using it";
    if (!(await confirmAction(`Revoke "${k.name}"? ${warning} will be disconnected within 15 minutes and need a new key.`, { confirm: "Revoke", danger: true }))) return;
    setError(null);
    try {
      await api.deleteAgent(session, team, k.id);
      if (created?.id === k.id) {
        setCreated(null);
        onCreated(null);
      }
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const authUrl = session.client.base;
  const defaultAuth = "https://auth.chatfieldrobotics.org";
  const authArg = authUrl.replace(/\/+$/, "") === defaultAuth ? [] : [`--auth-url ${shellQuote(authUrl)}`];

  const cmds = created ? connectCommands(created.key, created.name, authUrl) : null;
  return (
    <Card
      title="Connect your computer"
      subtitle={account ? "The app asks for a connection key. Create one here and paste it there." : "Open Resonance Desktop on the GPU computer and paste the key you create below when it asks."}
      action={<TextAction href="#/ai">AI page →</TextAction>}
    >
      <div className="card-body stack" style={{ gap: 12 }}>
        <SetupDownloads gpu={!account} />
        {cmds && created ? (
          <div className="secret-box">
            <div className="t-body-sm c-muted">
              Copy this private key for "{created.name}" now; it won't be shown again. The key can only write AI results and GPU status,
              never reports or settings.
            </div>
            <CopyBox label={`Agent key for ${created.name}`} text={created.key} />
            {!insightsOnly && !account && !split && <>
              <details>
                <summary>Advanced: terminal commands</summary>
                <CopyBox label="Linux (Ubuntu, Arch, Fedora…) or a WSL terminal" text={cmds.linux} />
                <CopyBox label="Windows (PowerShell; sets up WSL Ubuntu first)" text={cmds.windows} />
              </details>
              <details>
                <summary>Advanced: standalone Parallax agent</summary>
                <AgentCommands env={[`RESONANCE_AGENT_KEY=${shellQuote(created.key)}`]} args={authArg} />
              </details>
            </>}
            <div className="t-body-sm c-muted">
              Choose <b>{split ? "Match video and an AI account" : account ? "ChatGPT or Claude account" : insightsOnly ? "Local AI" : "Local AI and match video"}</b> in the app.{" "}
              Your computer will appear on the AI page. To disconnect, revoke the key in the list below.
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
            <PrimaryButton type="submit" disabled={busy || !name.trim() || (keys?.length ?? 0) >= 10}>
              {busy ? "Creating…" : "Create connection key"}
            </PrimaryButton>
          </form>
        )}
        {keys && keys.length > 0 && (
          <div>
            <div className="t-label c-silver">Agent keys · {keys.length} of 10</div>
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
        {revoked.length > 0 && (
          <details>
            <summary>Recently revoked · {revoked.length}</summary>
            {revoked.map((k) => (
              <div className="ai-hint" key={k.id}>
                {k.name}: revoked by {k.revokedBy} {formatReportTime(Date.parse(k.revokedAt), now)}
              </div>
            ))}
          </details>
        )}
        {keys && keys.length === 0 && !created && <div className="t-body-sm c-muted">No agent keys yet.</div>}
        {keys && keys.length >= 10 && <span className="t-body-sm c-warning">Revoke an unused key before creating another.</span>}
        {error && <div className="t-body-sm c-warning">{error}</div>}
      </div>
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
