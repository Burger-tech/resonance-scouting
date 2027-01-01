import { useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { insightsHint } from "../components/insights";
import { TimeChart, type TimePoint } from "../components/charts";
import {
  DangerButton,
  EmptyStateCard,
  Field,
  PageHeading,
  PrimaryButton,
  SectionHeading,
  SelectField,
  Skeleton,
  StatusPill,
} from "../components/ui";
import { CameraQuestion, EngineSummary } from "../components/videoEngine";
import { Videos } from "../components/videos";
import { ago, duration } from "../lib/duration";
import { aiEvent, scopeFeed } from "../lib/events";
import { eventGames } from "../lib/games";
import { isFrcEventKey } from "../lib/statbotics";
import { useTbaAccess, useTbaResults } from "../lib/useOfficial";
import { videoBoard, type VideoBoard } from "../lib/videos";
import { BILLING, billingPods, gpuGone, gpuOnline, gpuSource, matchName, noGpu, sessionCost, sessionDuration } from "../lib/teamdocs";
import type { CloudInfo } from "../lib/session";
import type { GpuOption, GpuPrices, GpuStatus, RunnerCommand, RunnerLimits, RunnerStatus } from "../lib/types";
import { useNow } from "../lib/useNow";
import type { ReportFeed } from "../lib/useReports";
import { confirmAction } from "../components/confirm";

const WINDOW_MS = 30 * 60_000;

const gb = (mb: number) => mb / 1024;
const fixed = (v: number | null | undefined, digits = 0, unit = "") => (v === null || v === undefined ? "—" : `${v.toFixed(digits)}${unit}`);
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

const PROVIDERS: Record<string, string> = {
  vast: "Vast.ai",
  runpod: "RunPod",
  local: "Local",
};

/** Start and Stop for Parallax runners. `blocked` says why this person can't use them (null: they can). */
export interface RunnerControl {
  blocked: string | null;
  /** Sends a command and returns its id (the runner reports the last id it handled). */
  send: (runner: string, command: RunnerCommand) => Promise<string>;
}

const EVENT_KEY = /^20\d\d[a-z0-9]{2,16}$/;
const shortGpu = (name: string | null | undefined) => (name ? name.replace(/^NVIDIA (GeForce )?/, "") : "GPU");
/** A runner's GPU choice; "default" leaves it to Parallax (48 GB cards, whichever RunPod has). */
const gpuChoice = (name: string) => (name === "default" ? "48 GB card (Parallax picks)" : shortGpu(name));
const perHour = (v: number) => `$${v.toFixed(2)}/h`;
const STOCK: Record<string, string> = { LOW: " · few free", NONE: " · none free now" };

/** The GPU picker's entries: the runner's named choices, then priced cards; each with what one GPU-hour costs. */
export function gpuChoices(limits: RunnerLimits): { value: string; label: string; disabled?: boolean; price: number | null }[] {
  const options = limits.options ?? [];
  const named = limits.gpus.map((g) => {
    if (g === "default") {
      const p = limits.parallaxPrice;
      const price = p ? (p.min === p.max ? perHour(p.min) : `$${p.min.toFixed(2)}–${p.max.toFixed(2)}/h`) : null;
      return { value: g, label: `Any free 48 GB card (Parallax picks)${price ? ` · ${price}` : ""}`, price: p?.max ?? null };
    }
    const o = options.find((x) => x.id === g);
    return o ? cardChoice(o) : { value: g, label: shortGpu(g), price: null };
  });
  return [...named, ...options.filter((o) => !limits.gpus.includes(o.id)).map(cardChoice)];
}

function cardChoice(o: GpuOption) {
  return {
    value: o.id,
    label: `${shortGpu(o.name)} · ${o.memory} GB · ${perHour(o.price)}${STOCK[o.availability ?? ""] ?? ""}`,
    disabled: o.availability === "NONE",
    price: o.price,
  };
}
const money = (v: number | null | undefined) => (v == null ? "—" : `$${v.toFixed(2)}`);

/** The hosted site's shared runner: one card per team, under the id "cloud". */
const CLOUD = "cloud";

/** Before a team's first cloud run there's no status document yet: an idle runner with the service's limits. */
function cloudPlaceholder(info: CloudInfo, prices?: GpuPrices | null, pricesError?: string | null): RunnerStatus {
  return {
    id: CLOUD,
    mode: "runpod",
    controlId: `runner-${CLOUD}`,
    state: "idle",
    step: null,
    event: null,
    gpu: null,
    count: null,
    hours: null,
    startedAt: null,
    endedAt: null,
    handled: null,
    message: null,
    alert: false,
    log: [],
    limits: {
      gpus: info.gpus.length ? info.gpus : ["default"],
      maxPods: info.maxPods,
      maxHours: info.maxHours,
      memory: info.memory ?? null,
      cloud: info.cloud,
      options: prices?.options ?? [],
      parallaxPrice: prices?.parallaxPrice ?? null,
      optionsError: pricesError ?? null,
    },
    pods: [],
    cost: null,
    engine: null,
  };
}

/** GPU machines running Parallax, as reported by the Resonance agent every ~15 s. */
export function Gpu({
  feed,
  hosted,
  control,
  cloud,
  viewing = feed.settings?.activeEvent ?? "",
  now: fixedNow,
}: {
  feed: ReportFeed;
  /** The event the other pages show: the active one, unless they're looking at another. */
  viewing?: string;
  hosted: boolean;
  control?: RunnerControl;
  /** Cloud GPUs (hosted site): the shared runner's status, and Start/Stop for this team. */
  cloud?: { info: CloudInfo; control: RunnerControl; prices?: GpuPrices | null; pricesError?: string | null };
  /** For tests: a fixed clock. */
  now?: number;
}) {
  const ticking = useNow(5_000);
  const now = fixedNow ?? ticking;
  // A team that runs Parallax on its own computer doesn't see the RunPod card (unless a cloud run is still going).
  const own = gpuSource(feed.settings) === "own";
  const hybrid = !own && feed.settings?.aiInsightsSetup === "hybrid";
  const apiKey = noGpu(feed.settings?.aiInsightsSetup);
  // "local": something other than a rented GPU does the ranking, so Start doesn't offer it.
  const insightsEnabled = hybrid || apiKey ? "local" : feed.settings?.aiInsights === true && feed.settings.aiInsightsSetup !== "own";
  // Runners first: that's where an event is started and stopped. The cloud one has its own card.
  const cloudDoc = cloud ? (feed.gpus.find((g) => g.runner?.id === CLOUD) ?? null) : null;
  const showCloud = !!cloud && (!own || (!!cloudDoc?.runner && runNow(cloudDoc.runner, gpuOnline(cloudDoc, now)).kind !== "idle"));
  const machines = useMemo(
    () =>
      feed.gpus
        .filter((g) => g !== cloudDoc && g.role !== "insights" && !gpuGone(g, now))
        .sort(
          (a, b) =>
            Number(!!b.runner) - Number(!!a.runner) || Number(gpuOnline(b, now)) - Number(gpuOnline(a, now)) || b.updatedAt - a.updatedAt,
        ),
    [feed.gpus, cloudDoc, now],
  );
  const online = machines.filter((g) => gpuOnline(g, now) && (!g.runner || g.runner.mode === "local")).length;
  const ranking = machines.some((g) => g.runner?.mode === "local" && gpuOnline(g, now) && g.insights?.state === "running");
  // Is anything working right now: a run with fresh status, or a machine of the team's own analysing a match.
  // (A run's rented GPUs have their own docs; they're counted through the run.)
  const runs = [cloudDoc, ...machines.filter((g) => g.runner)].filter((g): g is GpuStatus => !!g?.runner);
  const liveRuns = runs.filter((g) => runNow(g.runner!, gpuOnline(g, now)).kind !== "idle");
  const busyMachines = machines.filter((g) => !g.runner && g.role !== "rented" && gpuOnline(g, now) && g.parallax?.job);
  const runningGpus = liveRuns.reduce((a, g) => a + billingPods(g.runner!).length, 0) + busyMachines.length;
  const unsure = liveRuns.some((g) => ["unknown", "leftover"].includes(runNow(g.runner!, gpuOnline(g, now)).kind));
  const headPill = unsure
    ? { text: "Check the runs below", color: "var(--warning)", pulse: false }
    : liveRuns.length || busyMachines.length
      ? { text: runningGpus ? `Running · ${runningGpus} GPU${runningGpus === 1 ? "" : "s"}` : "Running", color: "var(--success)", pulse: true }
      : ranking ? { text: "Local AI running", color: "var(--success)", pulse: true }
      : { text: online ? `Nothing running · ${online} online` : "Nothing running", color: "var(--muted)", pulse: false };

  const board = useVideos(feed, now);
  const showBoard = !!board && (machines.length > 0 || !!cloudDoc || board.done > 0);
  // The board says whether videos are being analysed, so the heading only adds what it can't.
  const showPill = (machines.length > 0 || !!cloudDoc) && (!showBoard || unsure || (ranking && !liveRuns.length));
  const heading = (
    <>
    <PageHeading
      title="AI"
      subtitle={"Parallax watches match videos and counts what each robot does. AI insights rank the teams." +
        (feed.loaded && !feed.aiInsights.length && !feed.gpus.some((g) => g.insights && !gpuGone(g, now)) ? " " + insightsHint(feed) : "")}
      trailing={
        <div className="toolbar">
          {showPill && <StatusPill text={headPill.text} color={headPill.color} icon={<Dot color={headPill.color} pulse={headPill.pulse} />} />}
          <a className="text-action" href="#/settings/ai-insights">AI insights settings</a>
        </div>
      }
    />
    {feed.loaded && showBoard && (
      <Videos board={board} title={board.title} idle={idleNow(board, runs, machines, now)} now={now} linked={feed.status === "demo" || aiEvent(feed, board.event) === aiEvent(feed, viewing)} />
    )}
    {feed.loaded && apiKey && <ApiStatus feed={feed} now={now} />}
    </>
  );

  if (!feed.loaded) {
    return (
      <div className="page">
        {heading}
        <Skeleton height={300} />
        <Skeleton height={140} />
      </div>
    );
  }

  const cloudSection = showCloud && cloud && (
    <RunnerSection
      title="Cloud GPUs"
      subtitle={cloud.info.online ? "Rented on your team's RunPod account" : "Rented on your team's RunPod account · the cloud runner is offline"}
      live={cloud.info.online}
      observedAt={cloudDoc?.updatedAt ?? now}
      fresh={!!cloudDoc && gpuOnline(cloudDoc, now)}
      liveText={cloud.info.online ? "Runner online" : "Runner offline"}
      r={{ ...(cloudDoc?.runner ?? cloudPlaceholder(cloud.info)), limits: cloudPlaceholder(cloud.info, cloud.prices, cloud.pricesError).limits }}
      parallax={cloudDoc?.parallax ?? null}
      insights={cloudDoc?.insights}
      insightsEnabled={insightsEnabled}
      now={now}
      control={cloud.control}
    />
  );

  const ownRunner = machines.some((g) => g.runner?.mode === "local" && !g.runner.insightsOnly);
  const connectOwn = own && !ownRunner && (
    <EmptyStateCard
      title="Connect your computer"
      body={
        <>
          Your team runs Parallax on a computer of its own. Open Settings → AI insights to download Resonance Desktop for that computer. It shows up here with a Start button once it's connected. If it's already set up, turn it on: computers off for more than a day are hidden until they're back.
        </>
      }
    >
      <PrimaryButton href="#/settings/ai-insights">Open setup</PrimaryButton>
    </EmptyStateCard>
  );

  if (machines.length === 0 && connectOwn) {
    return (
      <div className="page">
        {heading}
        {cloudSection}
        {connectOwn}
      </div>
    );
  }

  if (machines.length === 0 && cloudSection && !hybrid) {
    return (
      <div className="page">
        {heading}
        {cloudSection}
        <div className="t-body-sm c-muted">
          Or run Parallax on a GPU of your own: choose “Our own computer” in <a className="text-link" href="#/settings/ai-insights">AI insights settings</a>.
        </div>
      </div>
    );
  }

  if (machines.length === 0 && !cloudSection && !hybrid) {
    return (
      <div className="page">
        {heading}
        <EmptyStateCard
          title="No GPU machine connected"
          body={
            <>
              Rent a GPU and start Parallax on it, then run the Resonance agent beside it. The agent reports the GPU here and sends Parallax's match results to
              your team's database. Or run the Parallax runner on an always-on computer, and start and stop RunPod GPUs for an event from this page.{" "}
              {hosted ? "Open Settings → AI insights to connect a computer or set up RunPod." : "Open Settings → AI insights to connect a computer."}
            </>
          }
        >
          <PrimaryButton href="#/settings/ai-insights">Set up Parallax</PrimaryButton>
        </EmptyStateCard>
      </div>
    );
  }

  return (
    <div className="page">
      {heading}
      {hybrid && <HybridStatus feed={feed} machines={machines} now={now} />}
      {cloudSection}
      {connectOwn}
      {machines.map((g) =>
        g.runner?.mode === "local" && (g.runner.insightsOnly || (hybrid && ["idle", "error"].includes(g.runner.state))) ? (
          <Machine key={g.id} g={g} now={now} insightsOnly />
        ) : g.runner?.mode === "local" ? (
            <RunnerSection
              key={g.id}
              title={g.name}
              subtitle={["Runner · runs Parallax on this computer's GPU", g.host, g.agentVersion ? `agent ${g.agentVersion}` : null].filter(Boolean).join(" · ")}
              live={gpuOnline(g, now)}
              observedAt={g.updatedAt}
              fresh={gpuOnline(g, now)}
              liveText={lastHeard(g, now)}
              r={g.runner}
              parallax={g.parallax}
              insights={g.insights}
              insightsEnabled={insightsEnabled}
              now={now}
              control={control}
            >
              {gpuOnline(g, now) && <EngineSummary g={g} />}
              <CameraQuestion g={g} pictures={feed.cameras} control={control} />
              <Readings g={g} now={now} />
            </RunnerSection>
        ) : g.runner ? (
          <RunnerSection
            key={g.id}
            title={g.name}
            subtitle={["Runner · rents GPUs on RunPod", g.host, g.agentVersion ? `agent ${g.agentVersion}` : null].filter(Boolean).join(" · ")}
            live={gpuOnline(g, now)}
            observedAt={g.updatedAt}
            fresh={gpuOnline(g, now)}
            liveText={lastHeard(g, now)}
            r={g.runner}
            parallax={g.parallax}
            insights={g.insights}
            insightsEnabled={insightsEnabled}
            now={now}
            control={control}
          />
        ) : (
          <Machine key={g.id} g={g} now={now} />
        ),
      )}
    </div>
  );
}

/** The videos of the event being analysed: the one a GPU is on now, else the active event. */
function useVideos(raw: ReportFeed, now: number): (VideoBoard & { event: string; title?: string }) | null {
  const busy = raw.gpus.filter((g) => gpuOnline(g, now) && g.parallax?.event).sort((a, b) => Number(!!b.parallax!.job) - Number(!!a.parallax!.job));
  // A run knows its rented GPUs' matches before they report for themselves.
  const run = raw.gpus.find((g) => gpuOnline(g, now) && g.runner?.endedAt === null && g.runner.event && g.runner.pods.some((p) => p.match));
  const event = busy.find((g) => g.parallax!.job)?.parallax!.event ?? run?.runner!.event ?? (raw.settings?.activeEvent || busy[0]?.parallax!.event || "");
  const access = useTbaAccess();
  const results = useTbaResults(access, raw.status !== "demo" && isFrcEventKey(event) ? event : null);
  const official = results.status === "ok" ? results.data : null;
  return useMemo(() => {
    const feed = scopeFeed(raw, event);
    const board = videoBoard({ ...feed, gpus: feed.gpus.filter((g) => !gpuGone(g, now)) }, eventGames(feed, official), now);
    return board && { ...board, event, title: feed.plan?.title || feed.gpus.find((g) => g.parallax?.eventName)?.parallax!.eventName || event || undefined };
  }, [raw, event, official, now]);
}

/** What to say when no video is being analysed: whether that's fine, or something needs turning on. */
function idleNow(board: VideoBoard, runs: GpuStatus[], machines: GpuStatus[], now: number): { title: string; detail?: string } {
  // Nothing's rented on a computer of their own, so there's nothing to be billed for after a run.
  const live = runs.map((g) => runNow(g.runner!, gpuOnline(g, now)).kind).filter((kind, i) => kind !== "leftover" || runs[i]!.runner!.mode !== "local");
  // A rented GPU does what its run says, even while it's still reporting for itself.
  const watching = machines.filter((g) => !g.runner && g.role !== "rented" && gpuOnline(g, now) && g.parallax);
  if (live.includes("starting")) return { title: "Starting up", detail: "The first video starts once a GPU is ready." };
  const waiting = { title: "Waiting for the next video", detail: "Parallax starts on each match once its video is posted." };
  if (live.includes("running")) return waiting;
  if (live.includes("stopping")) return { title: "Stopping", detail: "Collecting the last results." };
  if (live.includes("leftover")) return { title: "GPUs may still be billing", detail: "The run ended, but RunPod hasn't confirmed it took them back. Check RunPod's console." };
  if (watching.some((g) => g.parallax!.reachable)) return waiting;
  if (live.includes("unknown")) return { title: "No word from the run", detail: "Its last status is below." };
  if (watching.length) return { title: "Can't reach Parallax", detail: "The computer is on, but Parallax isn't answering." };
  if (board.of !== null && board.done >= board.of) return { title: "Every match is analysed" };
  const local = machines.find((g) => g.runner?.mode === "local" || !g.runner);
  if (local && !gpuOnline(local, now)) return { title: "Nothing running", detail: `${local.name} went offline ${ago(local.updatedAt, now)}.` };
  return { title: "Nothing running", detail: runs.length ? "Start an event run below to analyse its videos." : undefined };
}

/** One line on the AI's team rankings: who does them, how it's going, and where they are. */
function Rankings({ title, note, children, links }: { title: string; note: string; children: ReactNode; links?: ReactNode }) {
  return (
    <section className="card rankings" aria-label={title}>
      <div>
        <h2 className="t-title">{title}</h2>
        <div className="t-body-sm c-muted">{note}</div>
      </div>
      <div className="rankings-status t-body">{children}</div>
      {links && <div className="rankings-links t-body-sm">{links}</div>}
    </section>
  );
}

/** Rankings from the team's own Claude or OpenAI key: no machine to show, so just how it's going. */
function ApiStatus({ feed, now }: { feed: ReportFeed; now: number }) {
  const event = feed.settings?.activeEvent;
  const result = event && feed.aiInsights.find((doc) => doc.event === event);
  const account = feed.settings?.aiInsightsSetup === "account";
  const computers = feed.gpus.filter((g) => g.insights?.via && !gpuGone(g, now)).sort((a, b) => b.updatedAt - a.updatedAt);
  const pc = account ? computers.find((g) => gpuOnline(g, now) && g.insights?.state !== "error") ?? computers[0] : undefined;
  const offline = pc && !gpuOnline(pc, now);
  const working = pc && !offline && pc.insights?.state !== "error";
  // The ranking program reports apart from the match runner, so the computer itself can still be on.
  const computerOn = offline && feed.gpus.some((g) => g.name === pc.name && g.id !== pc.id && gpuOnline(g, now));
  const backup = account && feed.settings?.aiInsights && !working
    ? feed.gpus.find((g) => g.insights?.covering && g.insights.state !== "error" && gpuOnline(g, now))
    : undefined;
  const ai = (pc ?? (account ? undefined : feed.gpus.find((g) => g.role === "insights" && !g.insights?.via) ?? feed.gpus.find((g) => g.insights?.provider && !g.insights.via && gpuOnline(g, now))))?.insights;
  const via = ai?.via === "chatgpt" ? "a ChatGPT account" : ai?.via === "claude" ? "a Claude account" : ai?.via === "key" ? "an API key" : "a ChatGPT or Claude account";
  return (
    <Rankings
      title={account ? `AI insights with ${via}` : "AI insights with your API key"}
      note={`Rankings and picks don't use a GPU or start a rental.${pc ? ` ${offline ? "Last ran" : "Running"} on ${pc.name}.` : ""}`}
      links={result && (
        <>
          <a className="text-link" href="#/teams">{result.rankings.length} ranked</a>
          <a className="text-link" href="#/strategy">{result.picks.length} picks</a>
          <span className="c-muted">{result.model}, {ago(result.generatedAt, now)}</span>
        </>
      )}
    >
        <div role="status" className={(offline || ai?.state === "error") && feed.settings?.aiInsights ? "c-warning" : undefined}>
          {!feed.settings?.aiInsights
            ? "Off. Turn them on in AI insights settings."
            : !event
              ? <>Select an active event under <a className="text-link" href="#/events">Events</a> to start ranking.</>
              : account && !pc
                ? "No computer connected. Open Resonance Desktop on the computer with the account."
              : offline
                ? <StoppedRanking pc={pc} on={!!computerOn} now={now} />
              : ai && ai.state !== "off"
                ? ai.message
                : "Waiting for the first check."}
        </div>
        {backup && <div role="status">Local AI on {backup.name} has taken over. The account resumes when it&apos;s available.</div>}
    </Rankings>
  );
}

/** The program that ranks with the account went quiet. Only its own last words say why. */
function StoppedRanking({ pc, on, now }: { pc: GpuStatus; on: boolean; now: number }) {
  const error = pc.insights?.state === "error" ? pc.insights.message.trim() : "";
  return (
    <>
      AI ranking {error ? "stopped after an error" : "isn't running"} on {pc.name}.{error && ` ${/[.!?]$/.test(error) ? error : `${error}.`}`}{" "}
      {on ? "The computer itself is on. Open" : `Last heard from it ${ago(pc.updatedAt, now)}. Turn the computer on if it's off, then open`} Resonance Desktop there and press{" "}
      <strong>Start</strong>, or connect the account again if it&apos;s gone.
    </>
  );
}

function HybridStatus({ feed, machines, now }: { feed: ReportFeed; machines: GpuStatus[]; now: number }) {
  const event = feed.settings?.activeEvent;
  const result = event && feed.aiInsights.find((doc) => doc.event === event);
  const pcs = machines.filter((g) => g.runner?.mode === "local");
  const online = pcs.filter((g) => gpuOnline(g, now));
  const pc = online.find((g) => g.insights?.state === "running") ?? online.find((g) => g.insights?.installed !== false && g.insights) ?? online[0];
  const ai = pc?.insights;
  const settings = <a className="text-link" href="#/settings/ai-insights">AI insights settings</a>;

  function status() {
    if (!feed.settings?.aiInsights) return <>Local insights are off. Enable them in {settings}.</>;
    if (!event) return <>Select an active event under <a className="text-link" href="#/events">Events</a> to start ranking.</>;
    if (!pcs.length) return <>No local computer connected. Connect one in {settings}.</>;
    if (!pc) return <>Local AI offline. Open Resonance on {pcs[0]!.name} and check its connection.</>;
    if (!ai || ai.installed === false) return <>Open the latest installer on {pc.name} to set up AI insights.</>;
    if (ai.event && ai.event !== event) return <>{pc.name} last reported {ai.event}. Waiting for it to pick up {event}.</>;
    if (ai.state === "error") return <>AI needs attention on {pc.name}. Check the runner details below.</>;
    if (ai.state === "running") return <>{pc.name} · {ai.message || "Generating rankings"}</>;
    if (ai.state === "ok" || (ai.state === "skipped" && result && ["Inputs unchanged.", "Recently generated."].includes(ai.message))) {
      return <>{pc.name} is up to date. The GPU stays idle until the next check.</>;
    }
    if (ai.state === "off") return <>{pc.name} has not picked up the local AI setting yet. Check for desktop updates.</>;
    return <>{pc.name} · {ai.message || "Waiting for the next check."}</>;
  }

  return (
    <Rankings
      title="Local AI insights"
      note="Your own computer ranks teams. Start rents GPUs for Parallax video only."
      links={event && (result ? (
        <>
          <a className="text-link" href="#/teams">{result.rankings.length} ranked</a>
          <a className="text-link" href="#/strategy">{result.picks.length} picks</a>
          <span className="c-muted">{result.source === "baseline" ? "Baseline" : "Last result"} {ago(result.generatedAt, now)}</span>
        </>
      ) : <span className="c-muted">No results yet</span>)}
    >
      <div role="status">{status()}</div>
    </Rankings>
  );
}

const INSIGHTS_STATE = { off: "off", waiting: "waiting", running: "ranking teams now", ok: "up to date", skipped: "nothing new to rank", error: "needs attention" };

function InsightsStatus({ status, now, live }: { status: GpuStatus["insights"]; now: number; live: boolean }) {
  if (!status) return null;
  const { state, message, model, device, at, nextAt } = status;
  if (!live) return <p className="machine-line c-muted">AI insights: no recent update.</p>;
  const next = state !== "running" && state !== "off" && nextAt && nextAt > now ? `Next check in ${duration(nextAt - now)}.` : null;
  const by = [model && (device ? `${model} on ${device}` : model), at !== null && ago(at, now)].filter(Boolean).join(", ");
  return (
    <p className="machine-line">
      <strong className={state === "error" ? "c-warning" : undefined}>AI insights: {INSIGHTS_STATE[state]}.</strong>{" "}
      {message && `${message.replace(/[.\s]+$/, "")}. `}
      <span className="c-muted">{[by && `${by}.`, next].filter(Boolean).join(" ")}</span>
    </p>
  );
}

/** Why a machine's Parallax isn't giving results, when it isn't. */
function ParallaxProblem({ p }: { p: GpuStatus["parallax"] }) {
  if (!p || p.reachable) return null;
  return (
    <div className="machine-line" role="status">
      <div className="c-warning">The agent can&apos;t reach Parallax at {p.url}.</div>
      <div className="c-muted">
        Check that Parallax is running, or that the agent&apos;s --parallax address is right.{p.error && ` It said: ${p.error}`}
      </div>
    </div>
  );
}

interface Gauge {
  label: string;
  value: string;
  note?: string;
  /** 0 to 1, for the ones with a limit. */
  share?: number | null;
}

/** What the machine says about itself right now. Anything it doesn't report is left out. */
function gauges(g: GpuStatus, now: number): Gauge[] {
  const live = gpuOnline(g, now);
  const out: Gauge[] = [];
  const gpus = g.gpus;
  const known = (pick: (x: GpuStatus["gpus"][number]) => number | null) => gpus.map(pick).filter((v): v is number => v !== null);
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  if (live) {
    const utils = known((x) => x.util);
    const memTotal = sum(known((x) => x.memTotalMb));
    const memUsed = sum(known((x) => x.memUsedMb));
    const temps = known((x) => x.tempC);
    const powers = known((x) => x.powerW);
    const limit = sum(known((x) => x.powerLimitW));
    const model = gpus.length ? `${gpus.length > 1 ? `${gpus.length} × ` : ""}${gpus[0]!.name.replace(/^(NVIDIA (GeForce )?|AMD )/, "")}` : undefined;
    if (gpus.length) out.push({ label: "GPU load", value: utils.length ? `${Math.round(sum(utils) / utils.length)}%` : "—", note: model, share: utils.length ? sum(utils) / utils.length / 100 : null });
    if (memTotal) out.push({ label: "GPU memory", value: `${gb(memUsed).toFixed(1)} GB`, note: `of ${gb(memTotal).toFixed(0)} GB`, share: memUsed / memTotal });
    if (temps.length) out.push({ label: "Temperature", value: `${Math.max(...temps)}°C`, note: gpus[0]!.fanPct != null ? `Fan ${gpus[0]!.fanPct}%` : undefined, share: Math.max(...temps) / 100 });
    if (powers.length) out.push({ label: "Power", value: `${Math.round(sum(powers))} W`, note: limit ? `of ${limit} W` : undefined, share: limit ? sum(powers) / limit : null });
    if (g.cpu?.util != null) out.push({ label: "CPU", value: `${Math.round(g.cpu.util)}%`, note: g.cpu.cores ? `${g.cpu.cores} cores` : undefined, share: g.cpu.util / 100 });
    if (g.memory) out.push({ label: "Memory", value: `${gb(g.memory.usedMb).toFixed(0)} GB`, note: `of ${gb(g.memory.totalMb).toFixed(0)} GB`, share: g.memory.usedMb / g.memory.totalMb });
    if (g.disk) out.push({ label: "Disk", value: `${g.disk.usedGb.toFixed(0)} GB`, note: `of ${g.disk.totalGb.toFixed(0)} GB`, share: g.disk.usedGb / g.disk.totalGb });
  }
  return out;
}

/** "$2.46 so far, 3 h 12 min at $0.77/h", or just how long it's been on. */
function session(g: GpuStatus, now: number): string | null {
  const cost = sessionCost(g, now);
  const elapsed = sessionDuration(g, now);
  if (elapsed === null) return null;
  if (cost !== null) return `${money(cost)} so far, ${duration(elapsed)} at ${perHour(g.costPerHour!)}`;
  return `${g.role === "rented" ? "Rented" : gpuOnline(g, now) ? "Running" : "Ran"} for ${duration(elapsed)}`;
}

/** The hardware: a row of gauges, with the last half hour folded away underneath. */
function Readings({ g, now }: { g: GpuStatus; now: number }) {
  const live = gpuOnline(g, now);
  const end = live ? now : g.updatedAt;
  const gapMs = Math.max(45_000, g.intervalS * 3_000);
  const items = gauges(g, now);
  const memTotal = g.gpus.reduce((a, x) => a + (x.memTotalMb ?? 0), 0);
  const limit = g.gpus.reduce((a, x) => a + (x.powerLimitW ?? 0), 0);

  const charts = useMemo(() => {
    const pick = (i: number, scale = 1): TimePoint[] => g.history.map((h) => ({ t: (h[0] ?? 0) * 1000, v: h[i] == null ? null : h[i]! * scale }));
    return [
      { title: "GPU load", unit: "percent", points: pick(1), max: 100, format: (v: number) => `${Math.round(v)}%` },
      { title: "GPU memory in use", unit: "gigabytes", points: pick(2, 1 / 1024), max: memTotal ? gb(memTotal) : undefined, format: (v: number) => `${v.toFixed(v < 10 ? 1 : 0)} GB` },
      { title: "GPU temperature", unit: "degrees Celsius", points: pick(3), max: 100, format: (v: number) => `${Math.round(v)}°C` },
      { title: "Power draw", unit: "watts", points: pick(4), max: limit || undefined, format: (v: number) => `${Math.round(v)} W` },
    ];
  }, [g.history, memTotal, limit]);
  // A chart of nothing says nothing.
  const shown = charts.filter((c) => c.points.some((p) => p.v !== null && p.t >= end - WINDOW_MS && p.t <= end));

  return (
    <>
      {items.length > 0 && (
        <dl className="gauges">
          {items.map((it) => (
            <div key={it.label}>
              <dt>{it.label}</dt>
              <dd>
                <b>{it.value}</b>
                {it.note && <span>{it.note}</span>}
              </dd>
              {it.share != null && (
                <div className="meter-track" aria-hidden="true">
                  <div className="meter-fill" style={{ width: `${Math.max(0, Math.min(1, it.share)) * 100}%` }} />
                </div>
              )}
            </div>
          ))}
        </dl>
      )}
      {shown.length > 0 && (
        <details className="readings">
          <summary className="t-label-lg">{live ? "Last 30 minutes" : `The 30 minutes before ${clock(end)}`}</summary>
          <div className="reading-charts">
            {shown.map((c) => (
              <figure key={c.title}>
                <figcaption className="t-label-lg">{c.title}</figcaption>
                <TimeChart
                  title={`${c.title}, ${c.unit}`}
                  points={c.points}
                  start={end - WINDOW_MS}
                  end={end}
                  max={c.max}
                  format={c.format}
                  gapMs={gapMs}
                  endLabel={live ? undefined : clock(end)}
                />
              </figure>
            ))}
          </div>
          <details className="readings">
            <summary className="t-label-lg">Readings table</summary>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th className="num">GPU load</th>
                    <th className="num">GPU memory</th>
                    <th className="num">Temperature</th>
                    <th className="num">Power</th>
                    <th className="num">CPU</th>
                  </tr>
                </thead>
                <tbody>
                  {[...g.history]
                    .reverse()
                    .slice(0, 40)
                    .map((h) => (
                      <tr key={h[0]}>
                        <td className="tabular">{new Date((h[0] ?? 0) * 1000).toLocaleTimeString()}</td>
                        <td className="num">{fixed(h[1], 0, "%")}</td>
                        <td className="num">{h[2] == null ? "—" : `${gb(h[2]).toFixed(1)} GB`}</td>
                        <td className="num">{fixed(h[3], 0, "°C")}</td>
                        <td className="num">{fixed(h[4], 0, " W")}</td>
                        <td className="num">{fixed(h[5], 0, "%")}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </details>
        </details>
      )}
    </>
  );
}

const lastHeard = (g: GpuStatus, now: number) => (gpuOnline(g, now) ? `Online · updated ${ago(g.updatedAt, now)}` : `Offline · last seen ${ago(g.updatedAt, now)}`);

function Machine({ g, now, insightsOnly = false }: { g: GpuStatus; now: number; insightsOnly?: boolean }) {
  const live = gpuOnline(g, now);
  const rented = g.role === "rented";
  const where = [
    insightsOnly && "Local AI insights",
    g.provider ? (PROVIDERS[g.provider] ?? g.provider) : null,
    rented ? (g.rentedBy ? `rented by ${g.rentedBy}` : "rented") : g.host,
    g.agentVersion ? `agent ${g.agentVersion}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const used = session(g, now);
  const settingUp = rented && g.podStatus !== null && g.podStatus !== "ready";
  return (
    <section className="card flush machine" aria-label={g.name}>
      <div className="card-head">
        <SectionHeading
          title={g.name}
          subtitle={where || undefined}
          action={
            <>
              {used && <span className="t-body-sm c-silver tabular">{used}</span>}
              <StatusPill text={lastHeard(g, now)} color={live ? "var(--success)" : "var(--muted)"} />
            </>
          }
        />
      </div>
      <InsightsStatus status={g.insights} now={now} live={live} />
      {g.gpuError && (
        <div className="machine-line" role="status">
          <div className={settingUp ? undefined : "c-warning"}>{settingUp ? `Setting up (${g.podStatus?.replace("_", " ")})` : "Can't read the GPU"}</div>
          <div className="c-muted">{g.gpuError}</div>
        </div>
      )}
      {live && <ParallaxProblem p={g.parallax} />}
      {live && !g.parallax && !insightsOnly && !rented && (
        <p className="machine-line c-muted">This agent isn&apos;t watching Parallax (it was started with --no-parallax), so only the GPU is reported.</p>
      )}
      <Readings g={g} now={now} />
    </section>
  );
}

function RunnerSection({
  title,
  subtitle,
  live,
  observedAt,
  fresh,
  liveText,
  r,
  parallax,
  insights,
  insightsEnabled,
  now,
  control,
  children,
}: {
  title: string;
  subtitle: string;
  live: boolean;
  observedAt: number;
  fresh: boolean;
  liveText: string;
  r: RunnerStatus;
  parallax: GpuStatus["parallax"];
  insights?: GpuStatus["insights"];
  insightsEnabled: boolean | "local";
  now: number;
  control?: RunnerControl;
  children?: ReactNode;
}) {
  return (
    <section className="card flush machine" aria-label={title}>
      <div className="card-head">
        <SectionHeading title={title} subtitle={subtitle} action={<StatusPill text={liveText} color={live ? "var(--success)" : "var(--muted)"} />} />
      </div>
      <Run r={r} live={live} observedAt={observedAt} fresh={live && fresh} now={now} control={control} insightsEnabled={insightsEnabled} suggestedEvent={parallax?.event ?? null} />
      {(insightsEnabled !== "local" || r.mode === "local") && <InsightsStatus status={insights} now={now} live={live && fresh} />}
      {live && fresh && <ParallaxProblem p={parallax} />}
      {children}
      {r.log.length > 0 && (
        <details className="readings">
          <summary className="t-label-lg">Parallax output</summary>
          <div className="card-body">
            <div className="code-box">
              <pre className="runner-log">{r.log.join("\n")}</pre>
            </div>
          </div>
        </details>
      )}
    </section>
  );
}

/** One event run: how it's going on the left, and what to do about it on the right. */
function Run({
  r,
  live,
  observedAt,
  fresh,
  now,
  control,
  insightsEnabled,
  suggestedEvent,
}: {
  r: RunnerStatus;
  live: boolean;
  observedAt: number;
  fresh: boolean;
  now: number;
  control?: RunnerControl;
  insightsEnabled: boolean | "local";
  suggestedEvent: string | null;
}) {
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const active = r.state === "starting" || r.state === "running";
  const winding = r.state === "stopping" || r.state === "finishing";
  const waiting = sent !== null && r.handled !== sent;
  const billing = billingPods(r);
  const burn = billing.reduce((a, p) => a + (p.costPerHour ?? 0), 0);
  const until = r.startedAt && r.hours ? r.startedAt + r.hours * 3_600_000 : null;
  // The cloud service can be online while this team's run document is stale.
  // Only extrapolate a current rental. Keep the safety deadline on wall time.
  const current = fresh && (active || winding) && r.endedAt === null;
  const tail = current && billing.length ? Math.max(0, now - observedAt) : 0;
  const ran = r.runtimeMs != null ? r.runtimeMs + tail
    : r.startedAt !== null ? (r.endedAt ?? observedAt) - r.startedAt + tail : null;
  const liveCost = (cost: number | null, rate: number) => money(cost === null ? null : cost + rate * tail / 3_600_000);
  // The sign-in service can give a cloud run's GPUs back itself, so Stop still works while the cloud runner is down.
  const stopOffline = !live && r.id === CLOUD && active;
  const why = !control
    ? "Start and Stop need a connected team database."
    : (control.blocked ?? (live || stopOffline ? null : "The runner is offline. Start and Stop work again once it's back."));

  const send = async (command: RunnerCommand) => {
    if (!control) return;
    setBusy(true);
    setError(null);
    try {
      setSent(await control.send(r.id, command));
    } catch (e) {
      setError((e as Error).message || "That didn't go through. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const local = r.mode === "local";
  const stop = async () => {
    const what = local ? `Stop ${r.event ?? "the run"}?` : `Stop ${r.event ?? "the run"} and give the GPUs back?`;
    if (!(await confirmAction(`${what} A match that's still being analysed is lost.`, { confirm: "Stop", danger: true }))) return;
    void send({ action: "stop" });
  };

  const facts: [string, ReactNode][] = [];
  if (r.startedAt !== null && r.state !== "idle") {
    if (r.event) facts.push(["Event", r.event]);
    if (!local)
      facts.push(["GPUs", `${active || winding ? `${billing.length} of ${r.count ?? billing.length}` : (r.count ?? "—")} × ${r.gpu ?? r.pods[0]?.gpu ? shortGpu(r.gpu ?? r.pods[0]?.gpu) : "48 GB card"}`]);
    facts.push([current ? "Running for" : "Ran for", ran !== null ? duration(ran) : "—"]);
    if (active && until !== null) facts.push([local ? "Stops following the event at" : "Gives the GPUs back by", clock(until)]);
    if (!local)
      facts.push([
        "GPU cost",
        <>
          {liveCost(r.cost, burn)}
          {current && burn > 0 && <span className="c-muted t-body-sm">, ${burn.toFixed(2)}/h now</span>}
        </>,
      ]);
  } else if (r.endedAt !== null) {
    facts.push([
      "Last run",
      <>
        {[r.event ?? "—", ran !== null && duration(ran), !local && r.cost != null && money(r.cost)].filter(Boolean).join(", ")}
        <span className="c-muted t-body-sm">, ended {ago(r.endedAt, now)}</span>
      </>,
    ]);
  }
  const canStart = !why && !active && !winding;

  return (
    <div className={`run${canStart || r.pods.length ? " split" : ""}`}>
      <div className="run-now">
        <NowLine r={r} fresh={fresh} observedAt={observedAt} now={now} burn={burn} />
        {r.message && (
          <div className={`t-body-sm ${r.state === "error" || r.alert ? "c-warning" : "c-muted"}`} style={{ overflowWrap: "anywhere" }} role="status">
            {r.message}
          </div>
        )}
        {facts.length > 0 && (
          <dl className="run-facts">
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="tabular">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {waiting && live && (
          <div className="t-body-sm c-muted" role="status">
            Sent. The runner picks it up within a few seconds.
          </div>
        )}
        {error && (
          <div className="t-body-sm c-warning" role="alert">
            {error}
          </div>
        )}
        {why ? (
          <div className="t-body-sm c-muted">{why}</div>
        ) : active && stopOffline && waiting ? (
          // The runner can't report back while it's down, so this stays as it last saw the run.
          <div className="t-body-sm c-muted" role="status">
            Sent. With the cloud runner offline, Resonance asked RunPod to shut the GPUs down directly. RunPod&apos;s console shows them now; this catches up when
            the runner is back.
          </div>
        ) : active ? (
          <>
            {stopOffline && (
              <div className="t-body-sm c-muted">The cloud runner is offline. Stop shuts the GPUs down from here, with your team&apos;s RunPod key.</div>
            )}
            <div>
              <DangerButton onClick={stop} disabled={busy || waiting}>
                {local ? "Stop" : "Stop and give the GPUs back"}
              </DangerButton>
            </div>
          </>
        ) : null}
      </div>

      {(canStart || r.pods.length > 0) && (
        <div className="run-side">
          {r.pods.length > 0 && (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>GPU</th>
                    <th>Status</th>
                    <th>Match</th>
                    <th className="num">Rate</th>
                    <th className="num">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {r.pods.map((p) => (
                    <tr key={p.id}>
                      <td>
                        {shortGpu(p.gpu)} <span className="c-muted mono">{p.id.slice(0, 8)}</span>
                      </td>
                      <td className={p.status === "ready" ? "c-silver" : "c-muted"}>{(p.status ?? "—").replace("_", " ")}</td>
                      <td>{p.match ? matchName(p.match) : <span className="c-muted">—</span>}</td>
                      <td className="num">{p.costPerHour != null ? `$${p.costPerHour.toFixed(2)}/h` : "—"}</td>
                      <td className="num">{liveCost(p.cost, BILLING.has(p.status ?? "") ? (p.costPerHour ?? 0) : 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {canStart && <StartForm r={r} busy={busy || waiting} insightsEnabled={insightsEnabled} suggestedEvent={suggestedEvent} onStart={(c) => void send(c)} />}
        </div>
      )}
    </div>
  );
}

function Dot({ color, pulse = false }: { color: string; pulse?: boolean }) {
  return <span className={`dot${pulse ? " pulse" : ""}`} style={{ background: color }} aria-hidden />;
}

type NowKind = "running" | "starting" | "stopping" | "unknown" | "leftover" | "idle";

/** What a run is doing right now. `fresh`: its status is recent enough to trust. */
export function runNow(r: RunnerStatus, fresh: boolean): { kind: NowKind; billing: number } {
  const billing = billingPods(r).length;
  const active = r.state === "starting" || r.state === "running" || r.state === "stopping" || r.state === "finishing";
  if (active && r.endedAt === null) {
    if (!fresh) return { kind: "unknown", billing };
    return { kind: r.state === "running" ? "running" : r.state === "starting" ? "starting" : "stopping", billing };
  }
  // Ended, but Parallax still lists GPUs as up: the runner couldn't confirm RunPod let them go.
  return { kind: billing ? "leftover" : "idle", billing };
}

function NowLine({ r, fresh, observedAt, now, burn }: { r: RunnerStatus; fresh: boolean; observedAt: number; now: number; burn: number }) {
  const { kind, billing } = runNow(r, fresh);
  const gpus = (n: number) => `${n} GPU${n === 1 ? "" : "s"}`;
  const rate = burn > 0 ? ` · ${perHour(burn)}` : "";
  const matches = r.pods.map((p) => p.match).filter((m): m is string => !!m).map(matchName);
  const [color, title, detail] = r.mode === "local" ? (
    {
      running: ["var(--success)", "Running now", r.step === "calibrate"
        ? "Calibrating the event's cameras · matches start once the main camera is done"
        : "On this computer's GPU · following the event for match videos"],
      starting: ["var(--accent)", "Starting", "Loading the event into Parallax"],
      stopping: ["var(--warning)", "Stopping", "Finishing up"],
      unknown: ["var(--warning)", "Status unknown", `No update for ${duration(now - observedAt)}. The computer may be off or asleep.`],
      leftover: ["var(--muted)", "Not running", "Nothing rented."],
      idle: ["var(--muted)", "Not running", "Start follows an event and analyses its matches on this computer."],
    } as const
  )[kind] : (
    {
      running: ["var(--success)", "Running now", `${gpus(billing)} rented${matches.length ? ` · analysing ${matches.join(", ")}` : " · waiting for match videos"}${rate}`],
      starting: ["var(--accent)", "Starting", `Renting GPUs: ${billing} of ${r.count ?? billing} up${rate}`],
      stopping: ["var(--warning)", "Stopping", `Collecting the last results and giving ${billing ? gpus(billing) : "the GPUs"} back${rate}`],
      unknown: ["var(--warning)", "Status unknown", `No update for ${duration(now - observedAt)}. The run may still be going, and RunPod may still be billing.`],
      leftover: ["var(--warning)", "Not running, but GPUs may still be billing", `${gpus(billing)} not confirmed given back. Check RunPod's console.`],
      idle: ["var(--muted)", "Not running", "No GPUs rented, nothing billing."],
    } as const
  )[kind];
  return (
    <div role="status">
      <div className="run-state">
        <Dot color={color} pulse={kind === "running" || kind === "starting" || kind === "stopping"} />
        {title}
      </div>
      <div className="t-body c-silver">{detail}</div>
    </div>
  );
}

function StartForm({
  r,
  busy,
  insightsEnabled,
  suggestedEvent,
  onStart,
}: {
  r: RunnerStatus;
  busy: boolean;
  insightsEnabled: boolean | "local";
  suggestedEvent: string | null;
  onStart: (c: RunnerCommand) => void;
}) {
  const { maxPods, maxHours } = r.limits;
  const choices = gpuChoices(r.limits);
  const [event, setEvent] = useState(r.event ?? suggestedEvent ?? "");
  const [picked, setGpu] = useState<string | null>(null);
  // Last run's card if it's still offered, else the runner's first choice; prices can arrive after the form.
  const usable = (g: string | null | undefined) => !!g && choices.some((c) => c.value === g && !c.disabled);
  const gpu = usable(picked) ? picked! : usable(r.gpu) ? r.gpu! : (choices.find((c) => !c.disabled)?.value ?? r.limits.gpus[0] ?? "");
  const choice = choices.find((c) => c.value === gpu);
  const [count, setCount] = useState(String(Math.min(r.count ?? 1, maxPods)));
  const [hours, setHours] = useState(String(Math.min(r.hours ?? maxHours, maxHours)));
  const [problem, setProblem] = useState<string | null>(null);
  const [runpodInsights, setRunpodInsights] = useState(false);
  const insightsHintId = useId();
  // Don't restore an earlier opt-in if the team switch is turned off and back on.
  if (insightsEnabled !== true && runpodInsights) setRunpodInsights(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const key = event.trim().toLowerCase();
    const h = Number(hours);
    const n = Number(count);
    if (!EVENT_KEY.test(key)) return setProblem("Use the event's key from The Blue Alliance, like 2026cocc.");
    if (!(h > 0 && h <= maxHours)) return setProblem(`Pick up to ${maxHours} hours.`);
    setProblem(null);
    if (r.mode === "local") {
      if (!(await confirmAction(`Run ${key} on this computer for up to ${h} hours? Its GPU is busy until then, or until you press Stop.`, { confirm: "Start" }))) return;
      return onStart({ action: "start", event: key, gpu: null, count: 1, hours: h });
    }
    const what = `${n} × ${gpuChoice(gpu)}`;
    const cost = choice?.price ? ` At ${perHour(choice.price)} a GPU, that's about $${(choice.price * n * h).toFixed(2)} for ${h} hours.` : "";
    const optIn = insightsEnabled === true && runpodInsights;
    const notice = optIn ? " AI insights will send scouting summaries to the pod. Model setup time may be billed." : "";
    if (!(await confirmAction(`Rent ${what} on RunPod for ${key}? They bill until ${h} hours have passed and the last matches are done, or until you press Stop.${cost}${notice}`, { confirm: "Rent GPUs" }))) {
      return;
    }
    setRunpodInsights(false);
    onStart({ action: "start", event: key, gpu: gpu || null, count: n, hours: h, ...(optIn && { runpodInsights: true }) });
  };

  return (
    <form className="stack" style={{ gap: 12 }} onSubmit={submit} aria-label="Start an event run">
      <h3 className="t-title">Start an event run</h3>
      <div className="field-row">
        <Field label="Event key" value={event} onChange={setEvent} placeholder="2026cocc" hint="From The Blue Alliance" />
        {r.mode !== "local" && choices.length > 1 && (
          <SelectField
            label="GPU"
            value={gpu}
            onChange={setGpu}
            options={choices}
            hint={estimate(choice?.price ?? null, Number(count), Number(hours)) ?? "RunPod's price per GPU-hour"}
          />
        )}
      </div>
      <div className="field-row">
        {r.mode !== "local" && <SelectField
          label="How many"
          value={count}
          onChange={setCount}
          options={Array.from({ length: maxPods }, (_, i) => ({ value: String(i + 1), label: i ? `${i + 1} GPUs` : "1 GPU" }))}
          hint="One L40S takes about 8 minutes a match"
        />}
        <Field label="Follow the event for (hours)" type="number" value={hours} onChange={setHours} hint={`Up to ${maxHours}`} />
      </div>
      {r.limits.optionsError && (
        <div className="t-body-sm c-muted">Only Parallax's own choice for now: {r.limits.optionsError}</div>
      )}
      {r.mode !== "local" && insightsEnabled !== "local" && (
        <label className={`mode-option${busy || !insightsEnabled ? " locked" : ""}`}>
          <input type="checkbox" aria-label="AI insights on this run" aria-describedby={insightsHintId} autoComplete="off"
            checked={runpodInsights} disabled={busy || !insightsEnabled} onChange={(e) => setRunpodInsights(e.target.checked)} />
          <span className="mode-text">
            <span className="t-label-lg">AI insights on this run</span>
            <span id={insightsHintId} className="t-body-sm c-muted">
              {insightsEnabled ? (
                <>
                  Rank teams and suggest picks on an idle RunPod GPU. Parallax takes priority. No extra GPU is rented.
                  The runner sends scouting summaries for your robot and other teams (ratings, issues, cycles, EPA and selected pit fields)
                  over SSH, not raw notes, photos or credentials. The pod downloads and caches Qwen (about 1–6 GB).
                  Setup time may be billed. Requires an updated server runner.
                </>
              ) : "AI insights are off in Settings. Turn them on there to enable this option."}
            </span>
          </span>
        </label>
      )}
      {problem && (
        <div className="t-body-sm c-warning" role="alert">
          {problem}
        </div>
      )}
      <div className="toolbar">
        <PrimaryButton type="submit" disabled={busy}>
          Start
        </PrimaryButton>
        <span className="t-body-sm c-muted">
          {r.mode === "local"
            ? "Parallax follows the event for new match videos and analyses them on this computer."
            : `${choices.length === 1 ? `${choices[0]!.label} on RunPod. ` : ""}Parallax follows the event for new match videos, then gives the GPUs back.`}
        </span>
      </div>
    </form>
  );
}

/** Estimate for the requested hours at list price, not a billing cap. */
function estimate(price: number | null, n: number, h: number): string | null {
  if (!price || !(n > 0) || !(h > 0)) return null;
  return `About $${(price * n * h).toFixed(2)} for ${n} × ${h} h at RunPod's list price, before setup`;
}
