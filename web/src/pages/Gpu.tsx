import { useId, useMemo, useState, type CSSProperties, type FormEvent } from "react";
import { insightsHint } from "../components/insights";
import { TimeChart, type TimePoint } from "../components/charts";
import {
  Card,
  DangerButton,
  EmptyStateCard,
  Field,
  Meter,
  PageHeading,
  PrimaryButton,
  SectionHeading,
  SelectField,
  Skeleton,
  StatusPill,
  Tiles,
  type TileItem,
} from "../components/ui";
import { BILLING, billingPods, gpuGone, gpuOnline, gpuSource, matchName, noGpu, sessionCost, sessionDuration } from "../lib/teamdocs";
import type { CloudInfo } from "../lib/session";
import type { GpuOption, GpuPrices, GpuStatus, ParallaxStatus, RunnerCommand, RunnerLimits, RunnerState, RunnerStatus } from "../lib/types";
import { useNow } from "../lib/useNow";
import type { ReportFeed } from "../lib/useReports";
import { confirmAction } from "../components/confirm";

const WINDOW_MS = 30 * 60_000;

/** "38 s", "4 min", "2 h 14 min". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

const ago = (t: number, now: number) => (now - t < 5_000 ? "just now" : `${duration(now - t)} ago`);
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

const RUNNER_PILL: Record<RunnerState, { text: string; color: string }> = {
  idle: { text: "Idle", color: "var(--muted)" },
  starting: { text: "Renting GPUs", color: "var(--accent)" },
  running: { text: "Running", color: "var(--success)" },
  stopping: { text: "Stopping", color: "var(--warning)" },
  finishing: { text: "Finishing", color: "var(--warning)" },
  error: { text: "Needs a look", color: "var(--warning)" },
};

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
  };
}

/** GPU machines running Parallax, as reported by the Resonance agent every ~15 s. */
export function Gpu({
  feed,
  hosted,
  control,
  cloud,
  now: fixedNow,
}: {
  feed: ReportFeed;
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

  const heading = (
    <>
    <PageHeading
      title="AI"
      subtitle={"Parallax video analysis and AI rankings. Readings update every 15 seconds." +
        (feed.loaded && !feed.aiInsights.length && !feed.gpus.some((g) => g.insights && !gpuGone(g, now)) ? " " + insightsHint(feed) : "")}
      trailing={
        <div className="toolbar">
          {(machines.length > 0 || cloudDoc) && <StatusPill text={headPill.text} color={headPill.color} icon={<Dot color={headPill.color} pulse={headPill.pulse} />} />}
          <a className="text-action" href="#/settings/ai-insights">AI insights settings →</a>
        </div>
      }
    />
    {feed.loaded && apiKey && <ApiStatus feed={feed} now={now} />}
    </>
  );

  if (!feed.loaded) {
    return (
      <div className="page">
        {heading}
        <Skeleton height={96} />
        <Skeleton height={320} />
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
          <div className="stack" style={{ gap: 16 }} key={g.id}>
            <RunnerSection
              title={g.name}
              subtitle={["Runner · runs Parallax on this computer's GPU", g.host, g.agentVersion ? `agent ${g.agentVersion}` : null].filter(Boolean).join(" · ")}
              live={gpuOnline(g, now)}
              observedAt={g.updatedAt}
              fresh={gpuOnline(g, now)}
              liveText={gpuOnline(g, now) ? `Online · updated ${ago(g.updatedAt, now)}` : `Offline · last seen ${ago(g.updatedAt, now)}`}
              r={g.runner}
              parallax={g.parallax}
              insights={g.insights}
              insightsEnabled={insightsEnabled}
              now={now}
              control={control}
            />
            <Machine g={g} now={now} readingsOnly />
          </div>
        ) : g.runner ? (
          <RunnerSection
            key={g.id}
            title={g.name}
            subtitle={["Runner · rents GPUs on RunPod", g.host, g.agentVersion ? `agent ${g.agentVersion}` : null].filter(Boolean).join(" · ")}
            live={gpuOnline(g, now)}
            observedAt={g.updatedAt}
            fresh={gpuOnline(g, now)}
            liveText={gpuOnline(g, now) ? `Online · updated ${ago(g.updatedAt, now)}` : `Offline · last seen ${ago(g.updatedAt, now)}`}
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

/** Rankings from the team's own Claude or OpenAI key: no machine to show, so just how it's going. */
function ApiStatus({ feed, now }: { feed: ReportFeed; now: number }) {
  const event = feed.settings?.activeEvent;
  const result = event && feed.aiInsights.find((doc) => doc.event === event);
  const account = feed.settings?.aiInsightsSetup === "account";
  const computers = feed.gpus.filter((g) => g.insights?.via && !gpuGone(g, now)).sort((a, b) => b.updatedAt - a.updatedAt);
  const pc = account ? computers.find((g) => gpuOnline(g, now) && g.insights?.state !== "error") ?? computers[0] : undefined;
  const offline = pc && !gpuOnline(pc, now);
  const working = pc && !offline && pc.insights?.state !== "error";
  const backup = account && feed.settings?.aiInsights && !working
    ? feed.gpus.find((g) => g.insights?.covering && g.insights.state !== "error" && gpuOnline(g, now))
    : undefined;
  const ai = (pc ?? (account ? undefined : feed.gpus.find((g) => g.role === "insights" && !g.insights?.via) ?? feed.gpus.find((g) => g.insights?.provider && !g.insights.via && gpuOnline(g, now))))?.insights;
  const via = ai?.via === "chatgpt" ? "a ChatGPT account" : ai?.via === "claude" ? "a Claude account" : ai?.via === "key" ? "an API key" : "a ChatGPT or Claude account";
  return (
    <Card title={account ? `AI insights with ${via}` : "AI insights with your API key"} subtitle={`Rankings and picks don't use a GPU or start a rental.${pc ? ` Running on ${pc.name}.` : ""}`}>
      <div className="card-body stack t-body-sm">
        <div role="status" className={(offline || ai?.state === "error") && feed.settings?.aiInsights ? "c-warning" : undefined}>
          {!feed.settings?.aiInsights
            ? "Off. Turn them on in AI insights settings."
            : !event
              ? <>Select an active event under <a className="text-link" href="#/events">Events</a> to start ranking.</>
              : account && !pc
                ? "No computer connected. Open Resonance Desktop on the computer with the account."
              : offline
                ? `${pc.name} is offline. Rankings resume when it's on and connected.`
              : ai && ai.state !== "off"
                ? ai.message
                : "Waiting for the first check."}
        </div>
        {backup && <div role="status">Local AI on {backup.name} has taken over. The account resumes when it&apos;s available.</div>}
        {result && (
          <div className="toolbar">
            <span className="c-muted">{result.model} · {ago(result.generatedAt, now)}</span>
            <a className="text-link" href="#/teams">{result.rankings.length} ranked</a>
            <a className="text-link" href="#/strategy">{result.picks.length} picks</a>
          </div>
        )}
      </div>
    </Card>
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
    <Card title="RunPod video · Local AI insights" subtitle="Start rents GPUs for Parallax video only. Rankings do not require a rental.">
      <div className="card-body stack t-body-sm">
        <div role="status">{status()}</div>
        {event && <div className="toolbar">
          <a className="text-link" href="#/events">{event}</a>
          {result ? <>
            <span className="c-muted">{result.source === "baseline" ? "Baseline" : "Last result"} · {ago(result.generatedAt, now)}</span>
            <a className="text-link" href="#/teams">{result.rankings.length} ranked</a>
            <a className="text-link" href="#/strategy">{result.picks.length} picks</a>
          </> : <span className="c-muted">No results yet</span>}
        </div>}
      </div>
    </Card>
  );
}

function InsightsStatus({ status, now, live }: { status: GpuStatus["insights"]; now: number; live: boolean }) {
  if (!status) return null;
  const { state, message, model, device, at, nextAt } = status;
  if (!live) return <div className="t-body-sm c-muted">AI insights · No recent runner update</div>;
  const next = state !== "running" && state !== "off" && nextAt && nextAt > now ? `Next check in ${duration(nextAt - now)}` : null;
  return (
    <div className="t-body-sm" style={{ overflowWrap: "anywhere" }}>
      <strong>AI insights · {state}</strong>{message && ` — ${message}`}
      <span className="c-muted">{[model, device, at !== null && ago(at, now), next].filter(Boolean).map((s) => ` · ${s}`).join("")}</span>
    </div>
  );
}

function Machine({ g, now, readingsOnly = false, insightsOnly = false }: { g: GpuStatus; now: number; readingsOnly?: boolean; insightsOnly?: boolean }) {
  const live = gpuOnline(g, now);
  const cost = sessionCost(g, now);
  const elapsed = sessionDuration(g, now);
  const end = live ? now : g.updatedAt;
  const gapMs = Math.max(45_000, g.intervalS * 3_000);

  const series = useMemo(() => {
    const pick = (i: number, scale = 1): TimePoint[] =>
      g.history.map((h) => ({
        t: (h[0] ?? 0) * 1000,
        v: h[i] == null ? null : h[i]! * scale,
      }));
    return {
      util: pick(1),
      vram: pick(2, 1 / 1024),
      temp: pick(3),
      power: pick(4),
      cpu: pick(5),
    };
  }, [g.history]);

  const gpus = g.gpus;
  const utils = gpus.map((x) => x.util).filter((v): v is number => v !== null);
  const util = utils.length ? utils.reduce((a, b) => a + b, 0) / utils.length : null;
  const memUsed = gpus.reduce((a, x) => a + (x.memUsedMb ?? 0), 0);
  const memTotal = gpus.reduce((a, x) => a + (x.memTotalMb ?? 0), 0);
  const temps = gpus.map((x) => x.tempC).filter((v): v is number => v !== null);
  const powers = gpus.map((x) => x.powerW).filter((v): v is number => v !== null);
  const power = powers.length ? powers.reduce((a, b) => a + b, 0) : null;
  const limit = gpus.reduce((a, x) => a + (x.powerLimitW ?? 0), 0);
  const model = gpus.length ? `${gpus.length > 1 ? `${gpus.length} × ` : ""}${gpus[0]!.name.replace(/^(NVIDIA (GeForce )?|AMD )/, "")}` : null;

  const tiles: TileItem[] = [
    {
      label: "GPU load",
      value: fixed(util, 0, "%"),
      note: model ?? "No GPU reading",
      accent: live && (util ?? 0) > 0,
    },
    {
      label: "VRAM",
      value: memTotal ? `${gb(memUsed).toFixed(1)} GB` : "—",
      note: memTotal ? `of ${gb(memTotal).toFixed(0)} GB` : undefined,
    },
    {
      label: "Temperature",
      value: temps.length ? `${Math.max(...temps)}°C` : "—",
      note: gpus[0]?.fanPct != null ? `Fan ${gpus[0].fanPct}%` : undefined,
    },
    {
      label: "Power",
      value: fixed(power, 0, " W"),
      note: limit ? `of ${limit} W limit` : undefined,
    },
    {
      label: "CPU",
      value: fixed(g.cpu?.util, 0, "%"),
      note: g.cpu?.cores ? `${g.cpu.cores} cores` : undefined,
    },
    readingsOnly ? {
      label: "Memory",
      value: g.memory ? `${gb(g.memory.usedMb).toFixed(0)} GB` : "—",
      note: g.memory ? `of ${gb(g.memory.totalMb).toFixed(0)} GB` : undefined,
    } : {
      label: "This session",
      value: cost === null ? "—" : `$${cost.toFixed(2)}`,
      note: elapsed !== null ? `${g.costPerHour !== null ? `$${g.costPerHour.toFixed(2)}/h · ` : ""}${duration(elapsed)}` : undefined,
    },
  ];

  const rented = g.role === "rented";
  const where = [
    g.provider ? (PROVIDERS[g.provider] ?? g.provider) : null,
    rented ? (g.rentedBy ? `rented by ${g.rentedBy}` : "rented") : g.host,
    g.agentVersion ? `agent ${g.agentVersion}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const settingUp = rented && g.podStatus !== null && g.podStatus !== "ready";
  const endLabel = live ? undefined : clock(end);

  return (
    <section className="stack" style={{ gap: 16 }} aria-label={readingsOnly ? `${g.name} readings` : g.name}>
      {!readingsOnly && <SectionHeading
        title={g.name}
        subtitle={insightsOnly ? `Local AI insights · ${where}` : where || undefined}
        action={
          <span className="toolbar" style={{ gap: 6 }}>
            {!insightsOnly && live && g.parallax?.reachable && (
              g.parallax.job ? (
                <StatusPill text={`Analysing ${matchName(g.parallax.job.match)}`} color="var(--success)" icon={<Dot color="var(--success)" pulse />} />
              ) : (
                <StatusPill text="No match to analyse" color="var(--muted)" />
              )
            )}
            <StatusPill
              text={live ? `Online · updated ${ago(g.updatedAt, now)}` : `Offline · last seen ${ago(g.updatedAt, now)}`}
              color={live ? "var(--success)" : "var(--muted)"}
            />
          </span>
        }
      />}
      {!readingsOnly && <InsightsStatus status={g.insights} now={now} live={live} />}
      {g.gpuError && (
        <div className="banner" role="status">
          <div className="banner-main">
            <div className="t-title">{settingUp ? `Setting up (${g.podStatus?.replace("_", " ")})` : "Can't read the GPU"}</div>
            <div className="t-body-sm c-muted">{g.gpuError}</div>
          </div>
        </div>
      )}
      <Tiles items={tiles} />

      <div className={readingsOnly ? "stack" : "grid-2"}>
        {!readingsOnly && <ParallaxCard p={g.parallax} now={now} />}
        <Card title="Machine">
          <div className="card-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
            <div className="kv">
              <span className="kv-label">Memory{g.memory?.container ? " (container)" : ""}</span>
              {g.memory ? (
                <Meter value={g.memory.usedMb} max={g.memory.totalMb} label={`${gb(g.memory.usedMb).toFixed(0)} / ${gb(g.memory.totalMb).toFixed(0)} GB`} />
              ) : (
                "—"
              )}
            </div>
            <div className="kv">
              <span className="kv-label">Disk {g.disk?.path}</span>
              {g.disk ? <Meter value={g.disk.usedGb} max={g.disk.totalGb} label={`${g.disk.usedGb.toFixed(0)} / ${g.disk.totalGb.toFixed(0)} GB`} /> : "—"}
            </div>
            <div className="kv">
              <span className="kv-label">CPU load (1 min)</span>
              <span className="kv-value tabular">{fixed(g.cpu?.load1, 1)}</span>
            </div>
            {gpus.map((x) => (
              <div className="kv" key={x.index}>
                <span className="kv-label">
                  GPU {x.index} · {x.name.replace(/^NVIDIA (GeForce )?/, "")}
                </span>
                <span className="kv-value tabular">{x.clockMhz != null ? `${x.clockMhz} MHz` : "—"}</span>
              </div>
            ))}
            <div className="kv">
              <span className="kv-label">{rented ? "Rented for" : "Agent running for"}</span>
              <span className="kv-value tabular">{elapsed !== null ? duration(elapsed) : "—"}</span>
            </div>
          </div>
        </Card>
      </div>

      <div className="grid-2-even">
        <Card title="GPU load" subtitle="Average across GPUs, last 30 minutes">
          <div className="card-body">
            <TimeChart
              title="GPU load, percent"
              points={series.util}
              start={end - WINDOW_MS}
              end={end}
              max={100}
              format={(v) => `${Math.round(v)}%`}
              gapMs={gapMs}
              endLabel={endLabel}
            />
          </div>
        </Card>
        <Card title="VRAM in use" subtitle={memTotal ? `Out of ${gb(memTotal).toFixed(0)} GB` : undefined}>
          <div className="card-body">
            <TimeChart
              title="VRAM in use, gigabytes"
              points={series.vram}
              start={end - WINDOW_MS}
              end={end}
              max={memTotal ? gb(memTotal) : undefined}
              format={(v) => `${v.toFixed(v < 10 ? 1 : 0)} GB`}
              gapMs={gapMs}
              endLabel={endLabel}
            />
          </div>
        </Card>
        <Card title="Temperature" subtitle="Hottest GPU">
          <div className="card-body">
            <TimeChart
              title="GPU temperature, degrees Celsius"
              points={series.temp}
              start={end - WINDOW_MS}
              end={end}
              max={100}
              format={(v) => `${Math.round(v)}°C`}
              gapMs={gapMs}
              endLabel={endLabel}
            />
          </div>
        </Card>
        <Card title="Power draw" subtitle={limit ? `Limit ${limit} W` : undefined}>
          <div className="card-body">
            <TimeChart
              title="GPU power draw, watts"
              points={series.power}
              start={end - WINDOW_MS}
              end={end}
              max={limit || undefined}
              format={(v) => `${Math.round(v)} W`}
              gapMs={gapMs}
              endLabel={endLabel}
            />
          </div>
        </Card>
      </div>

      <Card flush>
        <details className="readings">
          <summary className="t-label-lg">Readings table</summary>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Time</th>
                  <th className="num">GPU</th>
                  <th className="num">VRAM</th>
                  <th className="num">Temp</th>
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
      </Card>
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
}: {
  title: string;
  subtitle: string;
  live: boolean;
  observedAt: number;
  fresh: boolean;
  liveText: string;
  r: RunnerStatus;
  parallax: ParallaxStatus | null;
  insights?: GpuStatus["insights"];
  insightsEnabled: boolean | "local";
  now: number;
  control?: RunnerControl;
}) {
  return (
    <section className="stack" style={{ gap: 16 }} aria-label={title}>
      <SectionHeading title={title} subtitle={subtitle} action={<StatusPill text={liveText} color={live ? "var(--success)" : "var(--muted)"} />} />
      {(insightsEnabled !== "local" || r.mode === "local") && <InsightsStatus status={insights} now={now} live={live && fresh} />}
      <div className="grid-2">
        <RunnerCard r={r} live={live} observedAt={observedAt} fresh={live && fresh} now={now} control={control}
          insightsEnabled={insightsEnabled} suggestedEvent={parallax?.event ?? null} />
        <ParallaxCard p={parallax} now={now} title={r.id === CLOUD ? "Results" : "Results on this machine"} collector={r.mode !== "local"} />
      </div>
    </section>
  );
}

function RunnerCard({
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
  const pill = RUNNER_PILL[r.state];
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

  return (
    <Card title="Event run" subtitle={r.event ?? (local ? "This computer's GPU for one event" : "RunPod GPUs for one event")} action={<StatusPill text={pill.text} color={pill.color} />}>
      <div className="card-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
        <NowLine r={r} fresh={fresh} observedAt={observedAt} now={now} burn={burn} />
        {local && r.startedAt !== null && r.state !== "idle" ? (
          <>
            <div className="kv">
              <span className="kv-label">{current ? "Running for" : "Ran for"}</span>
              <span className="kv-value tabular">{ran !== null ? duration(ran) : "—"}</span>
            </div>
            {active && until !== null && (
              <div className="kv">
                <span className="kv-label">Stops following the event at</span>
                <span className="kv-value tabular">{clock(until)}</span>
              </div>
            )}
          </>
        ) : local && r.endedAt !== null ? (
          <div className="kv">
            <span className="kv-label">Last run</span>
            <span className="kv-value">
              {r.event ?? "—"} {ran !== null && `· ${duration(ran)} `}
              <span className="c-muted t-body-sm">· ended {ago(r.endedAt, now)}</span>
            </span>
          </div>
        ) : r.startedAt !== null && r.state !== "idle" ? (
          <>
            <div className="kv">
              <span className="kv-label">GPUs</span>
              <span className="kv-value">
                {active || winding ? `${billing.length} of ${r.count ?? billing.length}` : (r.count ?? "—")} × {r.gpu ?? r.pods[0]?.gpu ? shortGpu(r.gpu ?? r.pods[0]?.gpu) : "48 GB card"}
              </span>
            </div>
            <div className="kv">
              <span className="kv-label">{current ? "Running for" : "Ran for"}</span>
              <span className="kv-value tabular">{ran !== null ? duration(ran) : "—"}</span>
            </div>
            {active && until !== null && (
              <div className="kv">
                <span className="kv-label">Gives the GPUs back by</span>
                <span className="kv-value tabular">{clock(until)}</span>
              </div>
            )}
            <div className="kv">
              <span className="kv-label">GPU cost</span>
              <span className="kv-value tabular">
                {liveCost(r.cost, burn)}
                {current && burn > 0 && <span className="c-muted t-body-sm"> · ${burn.toFixed(2)}/h now</span>}
              </span>
            </div>
          </>
        ) : r.endedAt !== null ? (
          <div className="kv">
            <span className="kv-label">Last run</span>
            <span className="kv-value">
              {r.event ?? "—"} {ran !== null && `· ${duration(ran)} `}
              {r.cost != null && `· ${money(r.cost)} `}
              <span className="c-muted t-body-sm">· ended {ago(r.endedAt, now)}</span>
            </span>
          </div>
        ) : null}
        {r.message && (
          <div className={`t-body-sm ${r.state === "error" || r.alert ? "c-warning" : "c-muted"}`} style={{ padding: "8px 0", overflowWrap: "anywhere" }} role="status">
            {r.message}
          </div>
        )}
      </div>

      {r.pods.length > 0 && (
        <div className="table-wrap" style={{ borderTop: "1px solid var(--line)" }}>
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

      <div className="card-body stack" style={{ gap: 10, borderTop: "1px solid var(--line)" }}>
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
          // The runner can't report back while it's down, so this card stays as it last saw the run.
          <div className="t-body-sm c-muted" role="status">
            Sent. With the cloud runner offline, Resonance asked RunPod to shut the GPUs down directly. RunPod's console shows them now; this card catches up when
            the runner is back.
          </div>
        ) : active ? (
          <div className="stack" style={{ gap: 8 }}>
            {stopOffline && (
              <div className="t-body-sm c-muted">The cloud runner is offline. Stop shuts the GPUs down from here, with your team's RunPod key.</div>
            )}
            <div>
              <DangerButton onClick={stop} disabled={busy || waiting}>
                {local ? "Stop" : "Stop and give the GPUs back"}
              </DangerButton>
            </div>
          </div>
        ) : winding ? (
          <div className="t-body-sm c-muted">{local ? "Finishing up." : "Collecting the last results and giving the GPUs back."}</div>
        ) : (
          <StartForm r={r} busy={busy || waiting} insightsEnabled={insightsEnabled} suggestedEvent={suggestedEvent} onStart={(c) => void send(c)} />
        )}
      </div>

      {r.log.length > 0 && (
        <details className="readings" style={{ borderTop: "1px solid var(--line)" }}>
          <summary className="t-label-lg">Parallax output</summary>
          <div className="card-body" style={{ paddingTop: 0 }}>
            <div className="code-box">
              <pre className="runner-log">{r.log.join("\n")}</pre>
            </div>
          </div>
        </details>
      )}
    </Card>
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
    <div className="now-line" style={{ "--now": color } as CSSProperties} role="status">
      <Dot color={color} pulse={kind === "running" || kind === "starting" || kind === "stopping"} />
      <div>
        <div className="t-title">{title}</div>
        <div className="t-body-sm c-muted">{detail}</div>
      </div>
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

function ParallaxCard({
  p,
  now,
  title = "Parallax",
  collector = false,
}: {
  p: ParallaxStatus | null;
  now: number;
  title?: string;
  /** A runner's own Parallax: it collects results from the rented GPUs rather than analysing. */
  collector?: boolean;
}) {
  if (!p && collector) {
    return (
      <Card title={title}>
        <div className="card-body t-body c-muted">Parallax's numbers show up here while a run is going, and reach the team board as matches finish.</div>
      </Card>
    );
  }
  if (!p) {
    return (
      <Card title={title}>
        <div className="card-body t-body c-muted">This agent isn't watching Parallax (it was started with --no-parallax), so only the GPU is reported.</div>
      </Card>
    );
  }
  if (!p.reachable) {
    return (
      <Card title={title} action={<StatusPill text="Unreachable" color="var(--warning)" />}>
        <div className="card-body">
          <div className="t-body">The agent can't reach Parallax at {p.url}.</div>
          {p.error && (
            <div className="t-body-sm c-muted mono" style={{ marginTop: 6, overflowWrap: "anywhere" }}>
              {p.error}
            </div>
          )}
          <div className="t-body-sm c-muted" style={{ marginTop: 8 }}>
            Check that Parallax is running, or that the agent's --parallax address is right.
          </div>
        </div>
      </Card>
    );
  }

  const job = p.job;
  const remaining = p.scheduled !== null ? Math.max(0, p.scheduled - p.analysed) : null;
  const eta = remaining !== null && p.avgMatchS ? remaining * p.avgMatchS * 1000 : null;
  const jobEta = job?.progress != null && p.avgMatchS ? Math.max(0, (1 - job.progress) * p.avgMatchS * 1000) : null;
  const imp = p.lastImport;

  return (
    <Card title={title} subtitle={p.eventName ? `${p.eventName}${p.event ? ` (${p.event})` : ""}` : (p.event ?? "No event loaded")}>
      <div className="card-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
        {!collector && (
          <div className="kv">
            <span className="kv-label">Working on</span>
            {job ? (
              <span className="kv-value">
                {matchName(job.match)} <span className="c-muted t-body-sm">· {job.message ?? job.status ?? "running"}</span>
              </span>
            ) : (
              <span className="kv-value c-muted">Idle</span>
            )}
          </div>
        )}
        {job?.progress != null && (
          <div className="kv">
            <span className="kv-label">{jobEta !== null ? `About ${duration(jobEta)} left` : "Progress"}</span>
            <Meter value={job.progress} max={1} label={`${Math.round(job.progress * 100)}%`} />
          </div>
        )}
        <div className="kv">
          <span className="kv-label">Matches analysed</span>
          {p.scheduled ? (
            <Meter value={p.analysed} max={p.scheduled} label={`${p.analysed} / ${p.scheduled}`} />
          ) : (
            <span className="kv-value tabular">{p.analysed}</span>
          )}
        </div>
        <div className="kv">
          <span className="kv-label">Time per match</span>
          <span className="kv-value tabular">{p.avgMatchS ? duration(p.avgMatchS * 1000) : "—"}</span>
        </div>
        {eta !== null && remaining! > 0 && (
          <div className="kv">
            <span className="kv-label">Rest of the schedule</span>
            <span className="kv-value tabular">About {duration(eta)}</span>
          </div>
        )}
        {p.failed > 0 && (
          <div className="kv">
            <span className="kv-label">Failed</span>
            <span className="kv-value tabular c-warning">{p.failed}</span>
          </div>
        )}
        <div className="kv">
          <span className="kv-label">Sent to the team</span>
          <span className="kv-value">
            {!imp ? (
              <span className="c-muted">Not yet</span>
            ) : imp.error ? (
              <span className="c-warning">Failed {ago(imp.at, now)}</span>
            ) : (
              `${ago(imp.at, now)}${imp.teams ? ` · ${imp.teams} teams` : ""}`
            )}
          </span>
        </div>
        {imp?.error && (
          <div className="t-body-sm c-muted" style={{ overflowWrap: "anywhere", paddingBottom: 8 }}>
            {imp.error}
          </div>
        )}
      </div>

      {p.recent.length > 0 && (
        <div className="table-wrap" style={{ borderTop: "1px solid var(--line)" }}>
          <table className="data">
            <thead>
              <tr>
                <th>Match</th>
                <th>Status</th>
                <th className="num">Took</th>
                <th className="num">Finished</th>
              </tr>
            </thead>
            <tbody>
              {p.recent.map((r, i) => (
                <tr key={`${r.match}-${i}`}>
                  <td className="t-label-lg">{matchName(r.match)}</td>
                  <td className={/error|fail/i.test(r.status ?? "") ? "c-warning" : "c-silver"}>{r.status ?? "—"}</td>
                  <td className="num">{r.seconds != null ? duration(r.seconds * 1000) : "—"}</td>
                  <td className="num c-muted">{r.at ? ago(r.at, now) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
