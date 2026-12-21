import { useState } from "react";
import type { GpuSource, GpuStatus, InsightsMode } from "../lib/types";
import type { Session } from "../lib/session";
import type { ReportFeed } from "../lib/useReports";
import type { Cloud } from "../lib/useCloud";
import { serverUrl } from "../lib/couch";
import { gpuOnline, gpuSource } from "../lib/teamdocs";
import { useNow } from "../lib/useNow";
import { CloudGpuKeys, OwnGpuConnect, SelfHostAgent, SetupDownloads, TbaKeyCard } from "./parallax";
import { Card, PrimaryButton, SecondaryButton, StatusPill, TextAction } from "./ui";

export type SaveInsights = (enabled: boolean, setup?: InsightsMode, runner?: string) => Promise<void>;
export interface InsightsProps {
  feed: ReportFeed;
  hosted?: { session: Session; team: number; cloud?: Cloud };
  local?: { url: string; db: string; teamNumber: string };
  onSave?: SaveInsights;
  onNext?: () => void;
  initial?: GpuSource;
  onSaveSource?: (source: GpuSource) => Promise<void>;
}

function readyRunner(g: GpuStatus, now: number) {
  if (!g.insights || !g.runner || !gpuOnline(g, now) || g.updatedAt > now + 60_000) return false;
  // Before the installer, healthy runners only reported their current state.
  return g.insights.state !== "error" && (g.insights.installed ?? g.insights.state !== "off");
}

function safeAddress(url?: string) {
  try {
    const address = new URL(serverUrl(url ?? ""));
    // The bundled dashboard's /couchdb proxy doesn't allow the agent's _find requests.
    if (url?.startsWith("/") && address.pathname === "/couchdb") return `http://${address.hostname}:5984`;
    return address.origin + address.pathname;
  } catch {
    return "shown by your server";
  }
}

/** Onboarding and the dedicated Settings page share this walkthrough. No key goes in a link. */
export function InsightsSetup({ feed, hosted, local, onSave, onNext, initial, onSaveSource }: InsightsProps) {
  const settings = feed.settings;
  const enabled = !!settings?.aiInsights;
  const video = gpuSource(settings);
  const current = video === "cloud" && settings?.aiInsightsSetup === "hybrid" ? "hybrid" : video;
  const configured = settings?.aiInsightsSetup === current;
  const [choice, setChoice] = useState<InsightsMode>();
  // A fresh team has no saved preference. Don't assume a rental or show
  // cloud key fields until someone chooses RunPod or already uses it.
  const hasSource = enabled || configured || settings?.gpuSourceAt || current === "own" || hosted?.cloud?.keys?.keys.runpod.set;
  const source = choice ?? initial ?? (!onNext && hasSource ? current : undefined);
  const hybrid = source === "hybrid";
  const changingSource = !!source && source !== current;
  const canToggle = !onNext && (enabled || configured) && !changingSource;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const now = useNow(5000);
  const [pairing, setPairing] = useState<{ name: string; since: number }>();
  const cloud = hosted?.cloud;
  const localRunner = feed.gpus.find(
    (g) => g.runner?.mode === "local" && (hybrid || !g.runner.insightsOnly) && readyRunner(g, now) && (!pairing || (g.name === pairing.name && g.updatedAt >= pairing.since)),
  );
  const privateRunner = feed.gpus.find((g) => g.runner?.mode === "runpod" && g.runner.id !== "cloud" && readyRunner(g, now));
  const hostedCloud = !!cloud?.info && !!hosted;
  const runner = hybrid || source === "own" ? localRunner : source === "cloud" && !cloud?.keys?.ready ? privateRunner : undefined;
  const ready = feed.status === "live" && (!!runner || (source === "cloud" && hostedCloud && cloud.keys?.ready));
  const locked = !onSave || busy;

  async function save(action: "toggle" | "enable" | "source") {
    if (locked || !onSave) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "source") {
        if (!source || source === "hybrid" || !onSaveSource) return;
        await onSaveSource(source);
      } else if (action === "toggle") {
        await onSave(!enabled);
      } else {
        if (!source || !ready) return;
        await onSave(true, source, runner?.id);
      }
      if (onNext) onNext();
      else if (action === "source") setNotice("GPU source saved. AI insights are off.");
      else if (action === "enable") setNotice(hybrid || source === "own"
        ? "AI insights enabled. Your idle computer will check the active event under Events. No video run is needed."
        : "AI insights enabled. Start an event separately on the GPU page.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const issue = error && (
    <div role="alert" className="t-body-sm c-warning">
      {error}
    </div>
  );
  return (
    <div className="stack" style={{ gap: 14 }}>
      <Card
        title={onNext ? "Set up AI insights" : "GPU source"}
        subtitle="A small model ranks teams and suggests partners between matches. Check its reasons against your scouting."
        action={!onNext && <StatusPill text={enabled ? "On" : "Off"} color={enabled ? "var(--success)" : "var(--muted)"} />}
      >
        <div className="card-body stack">
          {canToggle && (
            <label className="mode-option">
              <input
                type="checkbox"
                role="switch"
                aria-label="AI insights"
                checked={enabled}
                disabled={locked}
                onChange={() => void save("toggle")}
              />
              <span className="mode-text">
                <span className="t-label-lg">Generate rankings and pick suggestions</span>
                <span className="t-body-sm c-muted">
                  {enabled
                    ? "Turning this off keeps the last results and doesn't stop Parallax."
                    : "Setup complete. Turn this on to resume generating insights."}
                  {current === "cloud" && " Each rental still needs your approval on the GPU page."}
                </span>
              </span>
            </label>
          )}
          {canToggle && issue}
          <div className="t-label c-silver">1 · Where should Parallax and insights run?</div>
          {(["hybrid", "own", "cloud"] as const).map((option) => (
            <label className="mode-option" key={option}>
              <input
                type="radio"
                name="insights-source"
                value={option}
                checked={source === option}
                disabled={locked}
                onChange={() => {
                  setChoice(option);
                  setNotice("");
                  setPairing(undefined);
                  setError("");
                }}
              />
              <span className="mode-text">
                <span className="t-label-lg">{option === "hybrid" ? "RunPod video + local AI insights · Recommended" : option === "own" ? "Our own computer" : "RunPod"}</span>
                <span className="t-body-sm c-muted">
                  {option === "hybrid"
                    ? "Run Parallax on RunPod. Your PC ranks teams and suggests picks independently, even when no GPU is rented."
                    : option === "own"
                    ? "Install the desktop app on a PC with an NVIDIA or AMD GPU. No rental fees."
                    : "Use an idle GPU in an existing rental. No extra pod, but download and setup time are billed."}
                </span>
              </span>
            </label>
          ))}
          {changingSource && !hybrid && !onNext && (
            <span className="t-body-sm c-muted">
              Currently using {current === "hybrid" ? "RunPod video and local insights" : current === "own" ? "your own computer" : "RunPod"}. Use for Parallax only saves the new source and leaves
              insights off.
            </span>
          )}
          {!onSave && <div role="status">Connect to the live team database to configure insights.</div>}
        </div>
      </Card>
      {(source === "own" || hybrid) && onSave && (
        <>
          <Card title="2 · Prepare the GPU computer">
            {hybrid ? (
              <div className="card-body stack t-body-sm">
                <span>Open Resonance Setup on your NVIDIA or AMD computer and choose <b>AI insights only</b>. This downloads a local model, not the video tools. No RunPod, TBA or Hugging Face keys go on this PC.</span>
                <span>Already connected? Open the latest installer to upgrade your runner. Keep your existing connection key.</span>
              </div>
            ) : <ul className="wizard-needs">
              <li>
                Use a 64-bit PC with 16 GB or more of VRAM, 32 GB RAM, about 60 GB free and current NVIDIA or AMD drivers. Linux AMD cards
                need ROCm.
              </li>
              <li>
                Have a{" "}
                <a href="https://www.thebluealliance.com/account" target="_blank" rel="noreferrer">
                  Blue Alliance read key
                </a>{" "}
                and a{" "}
                <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noreferrer">
                  Hugging Face read token
                </a>{" "}
                with{" "}
                <a href="https://huggingface.co/facebook/sam3" target="_blank" rel="noreferrer">
                  SAM 3 access
                </a>{" "}
                ready. Jev is optional.
              </li>
              <li>
                Already see your computer below? You can skip installation. Otherwise open Resonance Setup on the GPU computer. Allow 20–40
                minutes and keep it awake.
              </li>
            </ul>}
          </Card>
          {hosted ? (
            <OwnGpuConnect
              session={hosted.session}
              team={hosted.team}
              now={now}
              insightsOnly={hybrid}
              onCreated={(name) => setPairing(name ? { name, since: Date.now() } : undefined)}
            />
          ) : (
            <Card title="Connect your computer">
              <div className="card-body stack">
                <SetupDownloads />
                <p>
                  Choose Self-hosted. Enter the full CouchDB address <b>{safeAddress(local?.url)}</b>, database <b>{local?.db}</b>, your
                  team number {local?.teamNumber} and any login required. Use the server’s LAN address if you’re on a different computer.
                </p>
              </div>
            </Card>
          )}
        </>
      )}
      {(source === "cloud" || hybrid) && onSave && (
        <>
          <Card
            title={hybrid ? "RunPod · Parallax video only" : "2 · Prepare RunPod"}
            subtitle={hybrid ? "These keys are for videos only. Local insights work without starting a rental." : "The runner sends summarized scouting data and fixed-choice pit answers over SSH to a rented pod. It skips notes, photos and credentials."}
          >
            <div className="card-body t-body-sm">
              {hybrid
                ? hostedCloud ? "Save your RunPod keys here when ready for video analysis. Only Start on the GPU page begins a rental." : "Connect your team's standalone RunPod runner to process videos."
                : hostedCloud
                ? "Use a funded RunPod account, request access to facebook/sam3 on Hugging Face, then save all three required keys below. No local installation is needed. Saving keys does not start a rental."
                : "Connect your standalone RunPod runner with the insights helpers. Wait for it to report in."}
            </div>
          </Card>
          {hostedCloud && (
            <>
              <TbaKeyCard session={hosted.session} team={hosted.team} admin keys={cloud.keys} onSaved={cloud.setKeys} />
              <CloudGpuKeys
                session={hosted.session}
                team={hosted.team}
                admin
                info={cloud.info!}
                keys={cloud.keys}
                onSaved={cloud.setKeys}
              />
            </>
          )}
        </>
      )}
      {source && onSave && (
        <Card
          title={canToggle ? "Connection status" : "3 · Verify and enable"}
          action={<StatusPill text={ready ? "Ready" : "Waiting"} color={ready ? "var(--success)" : "var(--warning)"} />}
        >
          <div className="card-body stack t-body-sm" role="status">
            {runner
              ? `${runner.name} is online with insights installed.`
              : source === "cloud" && hostedCloud
                ? ready
                  ? "All required keys are saved."
                  : "Waiting for the required keys."
                : `Waiting for ${pairing ? pairing.name : "a runner with insights installed"} to connect. This updates automatically. Check the computer’s connection if it doesn’t appear.`}
            {hybrid && <span>{settings?.activeEvent ? `Local AI event: ${settings.activeEvent}.` : "Select an active event under Events so your PC can start ranking teams."}</span>}
            {!canToggle && (
              <span>
                {source === "own" || hybrid
                  ? "Your computer checks the active event while idle. Select it under Events. You don't need to start video analysis."
                  : "Start an event on the GPU page and check “AI insights on this run” for each rental."}
                {" "}See AI rank under Teams and suggestions under Strategy.
              </span>
            )}
          </div>
        </Card>
      )}
      {!canToggle && issue}
      {notice && (
        <div className="t-body-sm c-success" role="status">
          {notice}
        </div>
      )}
      <div className="wizard-nav">
        {onNext ? (
          <TextAction
            onClick={() => {
              if (!busy) onNext();
            }}
          >
            {enabled ? "Keep current setup" : "Skip for now"}
          </TextAction>
        ) : (
          <SecondaryButton href="#/settings" disabled={busy}>
            Back to Settings
          </SecondaryButton>
        )}
        <span className="spacer" />
        {changingSource && !hybrid && onSaveSource && (
          <SecondaryButton disabled={locked} onClick={() => void save("source")}>
            Use for Parallax only
          </SecondaryButton>
        )}
        {!canToggle && (
          <PrimaryButton disabled={locked || !ready} onClick={() => void save("enable")}>
            {busy ? "Saving…" : "Enable AI insights"}
          </PrimaryButton>
        )}
      </div>
      {!onNext && !hybrid && local && onSave && (
        <details>
          <summary className="text-action">Advanced: standalone Parallax agent</summary>
          <SelfHostAgent couchUrl={safeAddress(local.url)} db={local.db} />
        </details>
      )}
    </div>
  );
}
