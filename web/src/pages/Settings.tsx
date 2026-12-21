import { useState, useSyncExternalStore } from "react";
import { loadTbaKey, onTbaKeyChange, saveTbaKey } from "../lib/tba";
import { AiInsightsCard, ModeCard, SelfHostAgent } from "../components/parallax";
import { OfflineCard } from "../components/offline";
import { UsbSyncCard } from "../components/usb";
import type { OfflineSupport } from "../lib/offline";
import { Card, Field, PageHeading, PrimaryButton, SecondaryButton, SectionHeading, StatusPill } from "../components/ui";
import { getDbInfo } from "../lib/couch";
import { docsUrl } from "../lib/router";
import type { DashboardSettings } from "../lib/settings";
import type { MatchScoutingMode } from "../lib/types";
import type { ReportFeed } from "../lib/useReports";
import { feedPill } from "./feedPill";

type TestState = { kind: "idle" } | { kind: "testing" } | { kind: "ok"; text: string } | { kind: "fail"; text: string };

export function Settings({
  settings,
  feed,
  onSave,
  onSaveMode,
  onSaveAiInsights,
  now = Date.now(),
  offline,
}: {
  settings: DashboardSettings;
  feed: ReportFeed;
  onSave: (s: DashboardSettings) => void;
  /** Saves who scouts matches into the team settings document; missing when nothing can be written. */
  onSaveMode?: (mode: MatchScoutingMode) => Promise<void>;
  onSaveAiInsights?: (enabled: boolean) => Promise<void>;
  now?: number;
  /** Whether this browser keeps the dashboard for offline scouting. */
  offline?: OfflineSupport;
}) {
  const [draft, setDraft] = useState(settings);
  const [test, setTest] = useState<TestState>({ kind: "idle" });
  const [saved, setSaved] = useState(false);
  const set = (patch: Partial<DashboardSettings>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setSaved(false);
    setTest({ kind: "idle" });
  };
  const ready = draft.url.trim() !== "" && draft.db.trim() !== "";
  const pill = feedPill(feed.status);
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  async function runTest() {
    setTest({ kind: "testing" });
    try {
      const info = await getDbInfo(draft);
      setTest({ kind: "ok", text: `Connected to "${info.db_name}" · ${info.doc_count} documents.` });
    } catch (err) {
      setTest({ kind: "fail", text: (err as Error).message });
    }
  }

  function save() {
    onSave({ ...draft, source: "couch", url: draft.url.trim(), db: draft.db.trim(), teamNumber: draft.teamNumber.trim() });
    setSaved(true);
  }

  return (
    <div className="page narrow">
      <PageHeading
        title="Settings"
        subtitle="Where the dashboard reads tablet reports from."
        trailing={
          <a className="text-action" href={docsUrl()} target="_blank" rel="noreferrer">
            Docs
          </a>
        }
      />

      <Card>
        <SectionHeading
          title="Stands database"
          subtitle="The CouchDB server the tablets sync into."
          action={<StatusPill text={pill.text} color={pill.color} />}
        />
        <form
          style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) save();
          }}
        >
          <div className="field-row">
            <Field
              label="CouchDB URL"
              value={draft.url}
              onChange={(url) => set({ url })}
              placeholder="http://stands-mini-server:5984"
            />
            <div style={{ flex: "0 1 140px" }}>
              <Field
                label="Team number"
                value={draft.teamNumber}
                onChange={(teamNumber) => set({ teamNumber: teamNumber.replace(/\D/g, "") })}
                placeholder="9068"
              />
            </div>
          </div>
          <div className="field-row">
            <Field label="Database" value={draft.db} onChange={(db) => set({ db })} placeholder="scouting" />
            <Field
              label="Username"
              value={draft.username}
              onChange={(username) => set({ username })}
              placeholder="Optional"
              autoComplete="username"
            />
            <Field
              label="Password"
              type="password"
              value={draft.password}
              onChange={(password) => set({ password })}
              placeholder="Optional"
              autoComplete="current-password"
            />
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <div
              className={`t-body-sm ${
                test.kind === "ok" || saved ? "c-success" : test.kind === "fail" ? "c-warning" : "c-muted"
              }`}
              style={{ flex: "1 1 240px" }}
            >
              {test.kind === "testing"
                ? "Testing connection…"
                : test.kind === "ok" || test.kind === "fail"
                  ? test.text
                  : saved
                    ? "Saved. The dashboard is reconnecting."
                    : "The password is kept for this browser session only."}
            </div>
            <SecondaryButton onClick={runTest} disabled={!ready || test.kind === "testing"}>
              Test
            </SecondaryButton>
            <PrimaryButton type="submit" disabled={!ready}>
              Save &amp; connect
            </PrimaryButton>
          </div>
        </form>
        {feed.error && feed.status !== "demo" && (
          <div className="t-body-sm c-warning" style={{ marginTop: 10 }}>
            Live feed: {feed.error}
          </div>
        )}
      </Card>

      {settings.source !== "demo" && settings.url.trim() !== "" && (
        <>
          <UsbSyncCard usb={feed.usb} now={now} />
          {offline && <OfflineCard state={offline} hosted={false} />}
          <ModeCard
            settings={feed.settings}
            canEdit={!!onSaveMode && feed.status === "live"}
            readOnlyNote="Connect to the database to change who scouts matches."
            onSave={onSaveMode ?? (async () => {})}
            now={now}
          />
          <AiInsightsCard
            settings={feed.settings}
            onSave={feed.status === "live" ? onSaveAiInsights : undefined}
            readOnlyNote="Connect to the database to change AI insights."
          />
          <SelfHostAgent couchUrl={settings.url} db={settings.db} />
        </>
      )}

      <LocalTbaKey />

      <Card>
        <SectionHeading
          title="Demo data"
          subtitle="Try the dashboard with sample reports when no server is around."
          action={
            settings.source === "demo" ? (
              <SecondaryButton onClick={() => onSave({ ...settings, source: "couch" })}>{settings.url.trim() ? "Use database" : "Exit demo"}</SecondaryButton>
            ) : (
              <SecondaryButton onClick={() => onSave({ ...settings, source: "demo" })}>Load demo</SecondaryButton>
            )
          }
        />
      </Card>

      <Card>
        <SectionHeading
          title="Server setup"
          subtitle="CouchDB must allow this page's origin (CORS) before the browser can read reports or save new ones."
        />
        <div className="code-box" style={{ marginTop: 12 }}>
          <pre>{`# local.ini on the stands server
[chttpd]
enable_cors = true

[cors]
origins = ${origin || "http://localhost:5173"}
credentials = true
methods = GET, HEAD, OPTIONS, PUT
headers = accept, authorization, content-type`}</pre>
        </div>
        <div className="t-body-sm c-muted" style={{ marginTop: 10 }}>
          Serve this dashboard over plain http on the stands network. Browsers block an https page from calling an http
          CouchDB server.
        </div>
      </Card>
    </div>
  );
}

/**
 * The Blue Alliance key on a self-hosted dashboard. There's no server to keep
 * it, so it stays in this browser; each laptop that wants official scores,
 * OPR and rankings enters it once.
 */
function LocalTbaKey() {
  const saved = useSyncExternalStore(onTbaKeyChange, loadTbaKey, () => "");
  const [value, setValue] = useState("");
  return (
    <Card>
      <SectionHeading
        title="The Blue Alliance"
        subtitle="Official scores, OPR and rankings beside your scouting, the Overall ranking, and Scouting accuracy on the Events page."
        action={saved ? <StatusPill text={`Key saved · …${saved.slice(-4)}`} color="var(--success)" /> : undefined}
      />
      <form
        className="stack"
        style={{ gap: 10 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) saveTbaKey(value);
          setValue("");
        }}
      >
        <Field
          label="Read API key"
          type="password"
          autoComplete="off"
          value={value}
          onChange={setValue}
          placeholder={saved ? "Paste a new one to replace it" : "Paste it here"}
          hint="thebluealliance.com/account → Read API Keys. Kept in this browser only."
        />
        <div className="toolbar">
          <PrimaryButton type="submit" disabled={!value.trim()}>
            Save
          </PrimaryButton>
          {saved && <SecondaryButton onClick={() => saveTbaKey("")}>Remove</SecondaryButton>}
        </div>
      </form>
    </Card>
  );
}
