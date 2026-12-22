import { useState } from "react";
import type { GpuSource, GpuStatus, InsightsMode } from "../lib/types";
import type { Session } from "../lib/session";
import type { ReportFeed } from "../lib/useReports";
import type { Cloud } from "../lib/useCloud";
import { serverUrl } from "../lib/couch";
import { gpuOnline, gpuSource, noGpu, ownVideoWithAccount } from "../lib/teamdocs";
import { useNow } from "../lib/useNow";
import { AiKeyCard, LocalApiAgent } from "./ApiInsights";
import { CloudGpuKeys, OwnGpuConnect, SelfHostAgent, SetupDownloads, TbaKeyCard } from "./parallax";
import { Card, PrimaryButton, SecondaryButton, StatusPill, TextAction } from "./ui";

export type SaveInsights = (enabled: boolean, setup?: InsightsMode, runner?: string, video?: GpuSource) => Promise<void>;
/** "split" is Parallax on the team's own GPU with an account for rankings. It's saved as setup "account", source "own". */
type Choice = InsightsMode | "split";
const OPTIONS: Record<Choice, { label: string; detail: string }> = {
  account: {
    label: "ChatGPT or Claude on a computer · No GPU",
    detail: "Sign in to ChatGPT or Claude in our desktop app, on any computer you can leave on. Rankings use that person's plan and its limits.",
  },
  api: {
    label: "Claude or OpenAI API key · No GPU",
    detail: "Use your team's own API account for rankings and picks. Nothing to install on the hosted site, and Parallax can still run wherever you like.",
  },
  split: {
    label: "Parallax on our own GPU + ChatGPT or Claude account",
    detail: "Your PC analyses match videos with no rental. A ChatGPT or Claude account ranks teams, and local AI takes over if it hits its limit.",
  },
  hybrid: {
    label: "RunPod video + local AI insights · Recommended",
    detail: "Run Parallax on RunPod. Your PC ranks teams and suggests picks independently, even when no GPU is rented.",
  },
  own: { label: "Our own computer", detail: "One PC with an NVIDIA or AMD GPU runs Parallax and a local ranking model. No rental fees and no AI account." },
  cloud: { label: "RunPod", detail: "Use an idle GPU in an existing rental. No extra pod, but download and setup time are billed." },
};
const IN_USE: Record<Choice, string> = {
  account: "a ChatGPT or Claude account for insights",
  api: "your API key for insights",
  split: "your own computer for video and a ChatGPT or Claude account for insights",
  hybrid: "RunPod video and local insights",
  own: "your own computer",
  cloud: "RunPod",
};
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
  const ranker = settings?.aiInsightsSetup;
  const current: Choice = ownVideoWithAccount(settings) ? "split" : noGpu(ranker) ? ranker : video === "cloud" && ranker === "hybrid" ? "hybrid" : video;
  const configured = current === "split" || ranker === current;
  const [choice, setChoice] = useState<Choice>();
  // A fresh team has no saved preference. Don't assume a rental or show
  // cloud key fields until someone chooses RunPod or already uses it.
  const hasSource = enabled || configured || settings?.gpuSourceAt || current === "own" || hosted?.cloud?.keys?.keys.runpod.set;
  const source = choice ?? initial ?? (!onNext && hasSource ? current : undefined);
  const hybrid = source === "hybrid";
  const byKey = source === "api";
  const byAccount = source === "account";
  const split = source === "split";
  const gpuless = byKey || byAccount;
  const changingSource = !!source && source !== current;
  const canToggle = !onNext && (enabled || configured) && !changingSource;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const now = useNow(5000);
  const [keySaved, setKeySaved] = useState(false);
  const [pairing, setPairing] = useState<{ name: string; since: number }>();
  const cloud = hosted?.cloud;
  const localRunner = feed.gpus.find(
    (g) => g.runner?.mode === "local" && (hybrid || !g.runner.insightsOnly) && readyRunner(g, now) && (!pairing || (g.name === pairing.name && g.updatedAt >= pairing.since)),
  );
  const privateRunner = feed.gpus.find((g) => g.runner?.mode === "runpod" && g.runner.id !== "cloud" && readyRunner(g, now));
  const hostedCloud = !!cloud?.info && !!hosted;
  // Hosted, the shared runner does it. Self-hosted, an agent started with the key reports in.
  const canUseKey = hosted ? !!cloud?.info?.apiInsights || current === "api" : true;
  const keyAgent = local && feed.gpus.find((g) => g.insights?.provider && !g.insights.via && g.insights.state !== "error" && gpuOnline(g, now));
  const accountPc = feed.gpus.find(
    (g) => g.insights?.via && g.insights.state !== "error" && gpuOnline(g, now) && g.updatedAt <= now + 60_000 && (split || !pairing || (g.name === pairing.name && g.updatedAt >= pairing.since)),
  );
  // Its two halves can be two computers with two keys, so the newest key's name doesn't narrow these down.
  const videoPc = feed.gpus.find((g) => g.runner?.mode === "local" && !g.runner.insightsOnly && gpuOnline(g, now) && g.updatedAt <= now + 60_000);
  const runner = byKey ? keyAgent || undefined : byAccount || split ? accountPc : hybrid || source === "own" ? localRunner : source === "cloud" && !cloud?.keys?.ready ? privateRunner : undefined;
  const ready = feed.status === "live" && (!split || !!videoPc) && (!!runner || (byKey && !!hosted && keySaved) || (source === "cloud" && hostedCloud && cloud.keys?.ready));
  const locked = !onSave || busy;

  async function save(action: "toggle" | "enable" | "source") {
    if (locked || !onSave) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "source") {
        if ((source !== "own" && source !== "cloud") || !onSaveSource) return;
        await onSaveSource(source);
      } else if (action === "toggle") {
        await onSave(!enabled);
      } else {
        if (!source || !ready) return;
        // Picking the account alone while Parallax is set to this team's own GPU moves video back to RunPod.
        if (split) await onSave(true, "account", runner?.id, "own");
        else if (byAccount && video === "own") await onSave(true, "account", runner?.id, "cloud");
        else await onSave(true, source, byKey ? undefined : runner?.id);
      }
      if (onNext) onNext();
      else if (action === "source") setNotice(noGpu(ranker) ? `GPU source saved. AI insights still use your ${ranker === "api" ? "API key" : "account"}.` : "GPU source saved. AI insights are off.");
      else if (action === "enable") setNotice(split ? "AI insights enabled with your account. Start video analysis for an event on the AI page." : gpuless ? "AI insights enabled for the active event under Events. No GPU is needed." : hybrid || source === "own"
        ? "AI insights enabled. Your idle computer will check the active event under Events. No video run is needed."
        : "AI insights enabled. Start an event separately on the AI page.");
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
  const accountNote = (
    <div className="card-body stack t-body-sm c-muted">
      <span>
        Only that computer has the login. Resonance's servers and your teammates never get it. Rankings count toward the plan's limits, so use your own
        account and check that your provider's terms and your school allow it.
      </span>
      <span>
        The AI service gets team numbers, scouting averages, Statbotics EPA, Parallax cycle counts and fixed-choice pit answers. Not notes, photos or
        scouts' names.
      </span>
    </div>
  );
  return (
    <div className="stack" style={{ gap: 14 }}>
      <Card
        title={onNext ? "Set up AI insights" : "AI insights source"}
        subtitle="An AI model ranks teams and suggests partners between matches. Check its reasons against your scouting."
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
                  {current === "cloud" && " Each rental still needs your approval on the AI page."}
                </span>
              </span>
            </label>
          )}
          {canToggle && issue}
          <div className="t-label c-silver">1 · What should run your insights?</div>
          {(["account", ...(canUseKey ? ["api"] as const : []), "split", "hybrid", "own", "cloud"] as const).map((option) => (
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
                <span className="t-label-lg">{OPTIONS[option].label}</span>
                <span className="t-body-sm c-muted">{OPTIONS[option].detail}</span>
              </span>
            </label>
          ))}
          {changingSource && !hybrid && !gpuless && !split && !onNext && (
            <span className="t-body-sm c-muted">
              Currently using {IN_USE[current]}. Use for Parallax only saves the new source and{" "}
              {ranker === "account" ? "keeps insights on that account" : ranker === "api" ? "keeps insights on your API key" : "leaves insights off"}.
            </span>
          )}
          {byAccount && video === "own" && (
            <span className="t-body-sm c-muted">
              Parallax is set to run on your own computer. To keep it there, choose <b>{OPTIONS.split.label}</b>. Enabling this one switches match video to RunPod.
            </span>
          )}
          {!onSave && <div role="status">Connect to the live team database to configure insights.</div>}
        </div>
      </Card>
      {byKey && onSave && (hosted
        ? <AiKeyCard session={hosted.session} team={hosted.team} onSaved={setKeySaved} />
        : local && <LocalApiAgent couchUrl={safeAddress(local.url)} db={local.db} team={local.teamNumber} />)}
      {byAccount && onSave && (
        <>
          <Card title="2 · Sign in with Resonance Desktop">
            <ul className="wizard-needs">
              <li>Download and install Resonance Desktop below, on a Windows or Linux computer that will stay on and online at the event. It doesn't need a graphics card.</li>
              <li>
                Press <b>Use an AI account</b>. ChatGPT opens a sign-in page in your browser. For Claude, the app installs Anthropic's Claude Code
                if needed and walks you through signing in to it.
              </li>
              <li>Paste your connection details when it asks. It then works in the background, so you can close the app.</li>
            </ul>
            {accountNote}
          </Card>
          {hosted ? (
            <OwnGpuConnect
              session={hosted.session}
              team={hosted.team}
              now={now}
              account
              onCreated={(name) => setPairing(name ? { name, since: Date.now() } : undefined)}
            />
          ) : (
            <Card title="Connect your computer">
              <div className="card-body stack">
                <SetupDownloads gpu={false} />
                <p>
                  Choose <b>Our own server</b>. Enter the full CouchDB address <b>{safeAddress(local?.url)}</b>, database <b>{local?.db}</b>, your team number{" "}
                  {local?.teamNumber} and any login required. Use the server’s LAN address if you’re on a different computer.
                </p>
              </div>
            </Card>
          )}
        </>
      )}
      {(source === "own" || hybrid || split) && onSave && (
        <>
          <Card title="2 · Prepare the GPU computer">
            {hybrid ? (
              <div className="card-body stack t-body-sm">
                <span>Install Resonance Desktop on your NVIDIA or AMD computer, press <b>Use the graphics card</b> and choose <b>Local AI</b>. This downloads a local model, not the video tools. No RunPod, TBA or Hugging Face keys go on this PC.</span>
                <span>Already connected? Run the latest installer and open the app to upgrade your runner. Keep your existing connection key.</span>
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
              {split ? (
                <>
                  <li>
                    Install Resonance Desktop there and press <b>Use the graphics card</b>, then choose <b>Match video and an AI account</b>. It signs you in
                    first, then sets up Parallax. Allow 20–40 minutes and keep the computer awake.
                  </li>
                  <li>
                    Parallax already installed? Open the latest Resonance Desktop on that computer and press <b>Add an account</b>. The account can also be on another
                    computer: choose <b>ChatGPT or Claude account</b> there, with its own connection key.
                  </li>
                </>
              ) : (
                <li>
                  Already see your computer below? You can skip installation. Otherwise install Resonance Desktop on the GPU computer. Allow 20–40
                  minutes and keep it awake.
                </li>
              )}
            </ul>}
            {split && accountNote}
          </Card>
          {hosted ? (
            <OwnGpuConnect
              session={hosted.session}
              team={hosted.team}
              now={now}
              insightsOnly={hybrid}
              split={split}
              onCreated={(name) => setPairing(name ? { name, since: Date.now() } : undefined)}
            />
          ) : (
            <Card title="Connect your computer">
              <div className="card-body stack">
                <SetupDownloads />
                <p>
                  Choose <b>Our own server</b>. Enter the full CouchDB address <b>{safeAddress(local?.url)}</b>, database <b>{local?.db}</b>, your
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
                ? hostedCloud ? "Save your RunPod keys here when ready for video analysis. Only Start on the AI page begins a rental." : "Connect your team's standalone RunPod runner to process videos."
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
            {byKey && hosted
              ? !keySaved ? "Waiting for an API key." : cloud?.info?.online === false ? "Key saved. The shared runner is offline right now; insights start when it's back." : "Your API key is saved."
              : split && !(runner && videoPc)
              ? `${videoPc ? `${videoPc.name} is ready for match video` : "Waiting for a computer with Parallax"}. ${runner ? `${runner.name} has the AI account` : "Waiting for an AI account"}. This updates automatically.`
              : runner
              ? `${split && videoPc ? `${videoPc.name} is ready for match video. ` : ""}${runner.name} is online${runner.insights?.via === "chatgpt" ? ", signed in to ChatGPT" : runner.insights?.via === "claude" ? ", using Claude Code" : " with insights installed"}.`
              : source === "cloud" && hostedCloud
                ? ready
                  ? "All required keys are saved."
                  : "Waiting for the required keys."
                : `Waiting for ${pairing ? pairing.name : "a runner with insights installed"} to connect. This updates automatically. Check the computer’s connection if it doesn’t appear.`}
            {(hybrid || gpuless || split) && <span>{settings?.activeEvent ? `AI insights event: ${settings.activeEvent}.` : "Select an active event under Events so ranking can start."}</span>}
            {!canToggle && (
              <span>
                {split
                  ? "Rankings follow the active event. Start video analysis on the AI page."
                  : gpuless
                  ? "Insights follow the active event, with or without Parallax running."
                  : source === "own" || hybrid
                  ? "Your computer checks the active event while idle. Select it under Events. You don't need to start video analysis."
                  : "Start an event on the AI page and check “AI insights on this run” for each rental."}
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
        {onNext && (
          <TextAction
            onClick={() => {
              if (!busy) onNext();
            }}
          >
            {enabled ? "Keep current setup" : "Skip for now"}
          </TextAction>
        )}
        <span className="spacer" />
        {changingSource && !hybrid && !gpuless && !split && onSaveSource && (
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
      {!onNext && !hybrid && !gpuless && !split && local && onSave && (
        <details>
          <summary className="text-action">Advanced: standalone Parallax agent</summary>
          <SelfHostAgent couchUrl={safeAddress(local.url)} db={local.db} />
        </details>
      )}
    </div>
  );
}
