import { useState } from "react";
import type { GpuSource, GpuStatus } from "../lib/types";
import type { Session } from "../lib/session";
import type { ReportFeed } from "../lib/useReports";
import type { Cloud } from "../lib/useCloud";
import { serverUrl } from "../lib/couch";
import { gpuOnline, gpuSource } from "../lib/teamdocs";
import { useNow } from "../lib/useNow";
import { CloudGpuKeys, OwnGpuConnect, SetupDownloads, TbaKeyCard } from "./parallax";
import { Card, PrimaryButton, SecondaryButton, StatusPill, TextAction } from "./ui";

export type SaveInsights = (enabled: boolean, setup?: GpuSource, runner?: string) => Promise<void>;
interface Props {
  feed: ReportFeed;
  hosted?: { session: Session; team: number; cloud?: Cloud };
  local?: { url: string; db: string; teamNumber: string };
  onSave?: SaveInsights;
  onNext?: () => void;
  initial?: GpuSource;
  onOpenChange?: (open: boolean) => void;
}

function readyRunner(g: GpuStatus, now: number) {
  if (!g.insights || !g.runner || !gpuOnline(g, now) || g.updatedAt > now + 60_000) return false;
  // Before the installer, healthy runners only reported their current state.
  return g.insights.state !== "error" && (g.insights.installed ?? g.insights.state !== "off");
}

function safeAddress(url?: string) {
  try {
    const { origin, pathname } = new URL(serverUrl(url ?? ""));
    return origin + pathname;
  } catch {
    return "shown by your server";
  }
}

/** The same walkthrough lives inside onboarding and the Settings card. No key goes in a link. */
export function InsightsSetup({ feed, hosted, local, onSave, onNext, initial, onOpenChange }: Props) {
  const settings = feed.settings;
  const enabled = !!settings?.aiInsights;
  const configured = !!settings?.aiInsightsSetup && settings.aiInsightsSetup === gpuSource(settings);
  const [open, setOpen] = useState(!!onNext);
  const [source, setSource] = useState<GpuSource | undefined>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const now = useNow(5000);
  const [pairing, setPairing] = useState<{ name: string; since: number }>();
  const cloud = hosted?.cloud;
  const localRunner = feed.gpus.find(
    (g) => g.runner?.mode === "local" && readyRunner(g, now) && (!pairing || (g.name === pairing.name && g.updatedAt >= pairing.since)),
  );
  const privateRunner = feed.gpus.find((g) => g.runner?.mode === "runpod" && g.runner.id !== "cloud" && readyRunner(g, now));
  const hostedCloud = !!cloud?.info && !!hosted && !(privateRunner && !cloud.keys?.ready);
  const runner = source === "own" ? localRunner : source === "cloud" && !hostedCloud ? privateRunner : undefined;
  const ready = feed.status === "live" && (!!runner || (source === "cloud" && hostedCloud && cloud.keys?.ready));
  const locked = !onSave || busy;

  function show() {
    setOpen(true);
    onOpenChange?.(true);
  }
  function close() {
    onOpenChange?.(false);
    setPairing(undefined);
    setOpen(false);
    setSource(undefined);
    setError("");
  }
  async function save(value: boolean, setup?: GpuSource) {
    if (!onSave || busy) return;
    setBusy(true);
    setError("");
    try {
      await onSave(value, setup, setup ? runner?.id : undefined);
      close();
      onNext?.();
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
  if (!open)
    return (
      <Card
        title="AI insights"
        subtitle={!onSave ? (hosted ? "A team admin can change this." : "Connect to the database to change AI insights.") : undefined}
      >
        <div className="card-body stack">
          <label className={`mode-option ${locked ? "locked" : ""}`}>
            <input
              type="checkbox"
              role="switch"
              aria-label="AI insights"
              checked={enabled}
              disabled={locked}
              onChange={() => (!enabled && !configured ? show() : void save(!enabled))}
            />
            <span className="mode-text">
              <span className="t-label-lg">Generate rankings and pick suggestions</span>
              <span className="t-body-sm c-muted">
                {enabled
                  ? "Check the AI-written reasons against your reports. Turning this off keeps the last results."
                  : configured
                    ? "Setup complete. Turn this on to resume generating insights."
                    : "Finish setup before turning this on. Parallax can scout without it."}
              </span>
            </span>
          </label>
          {onSave && (
            <div>
              <SecondaryButton small disabled={busy} onClick={show}>
                {configured || enabled ? "Review setup" : "Set up AI insights"}
              </SecondaryButton>
            </div>
          )}
          {issue}
        </div>
      </Card>
    );
  return (
    <div className="stack" style={{ gap: 14 }}>
      <Card
        title="Set up AI insights"
        subtitle="A small model ranks teams and suggests alliance partners based on your robot. It runs between Parallax jobs. Check its reasons against your scouting."
      >
        <div className="card-body stack">
          <div className="t-label c-silver">1 · Where should Parallax and insights run?</div>
          {(["own", "cloud"] as const).map((option) => (
            <label className="mode-option" key={option}>
              <input
                type="radio"
                name="insights-source"
                checked={source === option}
                disabled={locked}
                onChange={() => {
                  setSource(option);
                  setError("");
                }}
              />
              <span className="mode-text">
                <span className="t-label-lg">{option === "own" ? "Our own computer" : "RunPod"}</span>
                <span className="t-body-sm c-muted">
                  {option === "own"
                    ? "Install the desktop app on a PC with an NVIDIA or AMD GPU. No rental fees."
                    : "Use an idle GPU in an existing rental. No extra pod, but download and setup time are billed."}
                </span>
              </span>
            </label>
          ))}
          {!onSave && <div role="status">Connect to the live team database to configure insights.</div>}
        </div>
      </Card>
      {source === "own" && onSave && (
        <>
          <Card title="2 · Prepare the GPU computer">
            <ul className="wizard-needs">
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
            </ul>
          </Card>
          {hosted ? (
            <OwnGpuConnect
              session={hosted.session}
              team={hosted.team}
              admin
              authUrl={hosted.session.client.base}
              onCreated={(name) => setPairing({ name, since: Date.now() })}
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
      {source === "cloud" && onSave && (
        <>
          <Card
            title="2 · Prepare RunPod"
            subtitle="The runner sends summarized scouting data and fixed-choice pit answers over SSH to a rented pod. It skips notes, photos and credentials."
          >
            <div className="card-body t-body-sm">
              {hostedCloud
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
          title="3 · Verify and enable"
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
            <span>
              Enabling sets your GPU source to {source === "own" ? "your own computer" : "RunPod"}. Start an event on the GPU page
              {source === "cloud" ? " and check “AI insights on this run” for each rental" : ""}. See AI rank under Teams and suggestions
              under Strategy.
            </span>
          </div>
        </Card>
      )}
      {issue}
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
          <SecondaryButton disabled={busy} onClick={close}>
            Cancel
          </SecondaryButton>
        )}
        <span className="spacer" />
        <PrimaryButton disabled={locked || !ready} onClick={() => void save(true, source)}>
          {busy ? "Saving…" : "Enable AI insights"}
        </PrimaryButton>
      </div>
    </div>
  );
}
