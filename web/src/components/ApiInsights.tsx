import { useEffect, useState, type FormEvent } from "react";
import { api, type AiKey, type AiProvider, type Session } from "../lib/session";
import { servedUrl, shellQuote } from "./parallax";
import { Card, CopyBox, DangerButton, Field, PrimaryButton, StatusPill } from "./ui";
import { confirmAction } from "./confirm";

const PROVIDERS: { id: AiProvider; name: string; keys: string; url: string }[] = [
  { id: "anthropic", name: "Claude (Anthropic)", keys: "platform.claude.com → API keys", url: "https://platform.claude.com/settings/keys" },
  { id: "openai", name: "ChatGPT models (OpenAI)", keys: "platform.openai.com → API keys", url: "https://platform.openai.com/api-keys" },
];

const DATA_NOTE =
  "The service gets team numbers, scouting averages, Statbotics EPA, Parallax cycle counts and fixed-choice pit answers. Not notes, photos or scouts' names.";
const BILLING_NOTE = "This is billed per use to the API account. A ChatGPT or Claude subscription doesn't cover it.";

/** Hosted site: an admin saves the team's own key. The server checks it, seals it and never shows it again. */
export function AiKeyCard({ session, team, onSaved }: { session: Session; team: number; onSaved: (saved: boolean) => void }) {
  const [data, setData] = useState<AiKey | null>(null);
  const [provider, setProvider] = useState<AiProvider>("anthropic");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function show(next: AiKey) {
    setData(next);
    setKey("");
    if (next.saved) {
      setProvider(next.saved.provider);
      setModel(next.saved.model);
    }
    onSaved(!!next.saved);
  }
  useEffect(() => {
    let alive = true;
    api.aiKey(session, team).then(
      (k) => alive && show(k),
      (e: unknown) => alive && setError((e as Error).message),
    );
    return () => {
      alive = false;
    };
    // A new access token every 15 minutes shouldn't refetch over what's being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [team]);

  const saved = data?.saved;
  const models = data?.models[provider] ?? [];
  const chosen = models.find((m) => m.id === model) ?? models[0];
  const info = PROVIDERS.find((p) => p.id === provider)!;
  const keep = saved?.provider === provider;
  const changed = !!key.trim() || (keep && chosen?.id !== saved.model);

  async function run(action: () => Promise<AiKey>, done: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      show(await action());
      setNotice(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !changed || !chosen) return;
    void run(() => api.saveAiKey(session, team, { provider, model: chosen.id, ...(key.trim() && { key: key.trim() }) }), "Saved.");
  }
  async function remove() {
    if (!(await confirmAction("Remove the team's AI key? Insights that use it turn off. The last results stay.", { confirm: "Remove key", danger: true }))) return;
    void run(() => api.deleteAiKey(session, team), "Removed.");
  }

  return (
    <Card
      title="2 · Add your API key"
      subtitle={BILLING_NOTE}
      action={<StatusPill text={saved ? "Saved" : "Needs a key"} color={saved ? "var(--success)" : "var(--warning)"} />}
    >
      <form className="card-body stack" style={{ gap: 14 }} onSubmit={save} aria-label="AI key">
        <div className="field">
          <label>
            Service
            <select
              value={provider}
              disabled={busy}
              onChange={(e) => {
                setProvider(e.target.value as AiProvider);
                setModel("");
                setKey("");
                setNotice("");
              }}
            >
              {PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="field">
          <label>
            Model
            <select value={chosen?.id ?? ""} disabled={busy || !chosen} onChange={(e) => setModel(e.target.value)}>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · ${m.price[0]} in / ${m.price[1]} out
                </option>
              ))}
            </select>
          </label>
          <div className="field-hint">US dollars per million tokens. Rankings refresh at most every 15 minutes, and only when scouting data changed.</div>
        </div>
        <Field
          label={`API key${keep ? ` · saved, ends in ${saved.last4}` : ""}`}
          type="password"
          autoComplete="off"
          value={key}
          onChange={setKey}
          placeholder={keep ? "Paste a new one to replace it" : "Paste it here"}
        />
        <div className="t-body-sm c-muted">
          Make one at{" "}
          <a className="text-link" href={info.url} target="_blank" rel="noreferrer">
            {info.keys}
          </a>
          , and set a monthly spending limit there. It's stored encrypted and never shown again.
        </div>
        <div className="t-body-sm c-muted">{DATA_NOTE}</div>
        {error && (
          <div role="alert" className="t-body-sm c-warning">
            {error}
          </div>
        )}
        {notice && !error && (
          <div role="status" className="t-body-sm c-success">
            {notice}
          </div>
        )}
        <div className="toolbar">
          <PrimaryButton type="submit" disabled={busy || !changed || !chosen}>
            {busy ? "Checking…" : "Check and save"}
          </PrimaryButton>
          {saved && (
            <DangerButton small disabled={busy} onClick={remove}>
              Remove
            </DangerButton>
          )}
        </div>
      </form>
    </Card>
  );
}

/** Self-hosted: the database has no logins, so the key stays on the computer running the agent. */
export function LocalApiAgent({ couchUrl, db, team }: { couchUrl: string; db: string; team: string }) {
  const [provider, setProvider] = useState<AiProvider>("anthropic");
  const files = [
    ["resonance-agent.py", "resonance_agent.py"],
    ["insights.py", "insights.py"],
    ["insights-api.py", "insights_api.py"],
  ];
  const variable = provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
  const server = /^https?:\/\//.test(couchUrl) ? couchUrl : "http://<server-ip>:5984";
  const command = [
    ...files.map(([from, to]) => `curl -fsSL ${servedUrl(from!)} -o ${to}`),
    // One line: pasted on its own, `read` would take the next line as the key.
    `read -rsp "API key: " ${variable} && export ${variable} && python3 resonance_agent.py --couch ${shellQuote(server)} --db ${shellQuote(db)} --no-parallax --name "AI insights"${team ? ` --team ${shellQuote(team)}` : ""} --insights-provider ${provider}`,
  ].join("\n");
  return (
    <Card title="2 · Run the agent with your API key" subtitle={BILLING_NOTE}>
      <div className="card-body stack t-body-sm">
        <div className="field">
          <label>
            Service
            <select value={provider} onChange={(e) => setProvider(e.target.value as AiProvider)}>
              {PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <span>
          Run this in Bash on any computer with Python 3.10+ that can reach this server and the internet. No GPU is needed. It asks for the key, which stays on
          that computer and never goes in this database. Leave it running.
        </span>
        <CopyBox label="Start AI insights" text={command} />
        <span className="c-muted">{DATA_NOTE}</span>
      </div>
    </Card>
  );
}
