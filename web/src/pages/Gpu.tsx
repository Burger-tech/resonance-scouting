import { useMemo } from "react";
import { TimeChart, type TimePoint } from "../components/charts";
import { Card, EmptyStateCard, Meter, PageHeading, PrimaryButton, SectionHeading, Skeleton, StatusPill, Tiles, type TileItem } from "../components/ui";
import { gpuOnline, matchName, sessionCost } from "../lib/teamdocs";
import type { GpuStatus, ParallaxStatus } from "../lib/types";
import { useNow } from "../lib/useNow";
import type { ReportFeed } from "../lib/useReports";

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

/** GPU machines running Parallax, as reported by the Resonance agent every ~15 s. */
export function Gpu({ feed, hosted, now: fixedNow }: { feed: ReportFeed; hosted: boolean; /** For tests: a fixed clock. */ now?: number }) {
  const ticking = useNow(5_000);
  const now = fixedNow ?? ticking;
  const machines = useMemo(
    () => [...feed.gpus].sort((a, b) => Number(gpuOnline(b, now)) - Number(gpuOnline(a, now)) || b.updatedAt - a.updatedAt),
    [feed.gpus, now],
  );
  const online = machines.filter((g) => gpuOnline(g, now)).length;

  const heading = (
    <PageHeading
      title="GPU"
      subtitle="The machines running Parallax for AI match scouting. Readings update every 15 seconds."
      trailing={
        machines.length > 0 ? <StatusPill text={online ? `${online} online` : "Offline"} color={online ? "var(--success)" : "var(--muted)"} /> : undefined
      }
    />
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

  if (machines.length === 0) {
    return (
      <div className="page">
        {heading}
        <EmptyStateCard
          title="No GPU machine connected"
          body={
            <>
              Rent a GPU and start Parallax on it, then run the Resonance agent beside it. The agent reports the GPU here and sends Parallax's match results to
              your team's database. {hosted ? "Make an agent key" : "The command to run is"} in Settings, under Parallax.
            </>
          }
        >
          <PrimaryButton href="#/settings">Set up Parallax</PrimaryButton>
        </EmptyStateCard>
      </div>
    );
  }

  return (
    <div className="page">
      {heading}
      {machines.map((g) => (
        <Machine key={g.id} g={g} now={now} />
      ))}
    </div>
  );
}

function Machine({ g, now }: { g: GpuStatus; now: number }) {
  const live = gpuOnline(g, now);
  const cost = sessionCost(g, now);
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
  const model = gpus.length ? `${gpus.length > 1 ? `${gpus.length} × ` : ""}${gpus[0]!.name.replace(/^NVIDIA (GeForce )?/, "")}` : null;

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
    {
      label: "This session",
      value: cost === null ? "—" : `$${cost.toFixed(2)}`,
      note: g.startedAt ? `${g.costPerHour !== null ? `$${g.costPerHour.toFixed(2)}/h · ` : ""}${duration(end - g.startedAt)}` : undefined,
    },
  ];

  const where = [g.provider ? (PROVIDERS[g.provider] ?? g.provider) : null, g.host, g.agentVersion ? `agent ${g.agentVersion}` : null]
    .filter(Boolean)
    .join(" · ");
  const endLabel = live ? undefined : clock(end);

  return (
    <section className="stack" style={{ gap: 16 }} aria-label={g.name}>
      <SectionHeading
        title={g.name}
        subtitle={where || undefined}
        action={
          <StatusPill
            text={live ? `Online · updated ${ago(g.updatedAt, now)}` : `Offline · last seen ${ago(g.updatedAt, now)}`}
            color={live ? "var(--success)" : "var(--muted)"}
          />
        }
      />
      {g.gpuError && (
        <div className="banner" role="status">
          <div className="banner-main">
            <div className="t-title">Can't read the GPU</div>
            <div className="t-body-sm c-muted">{g.gpuError}</div>
          </div>
        </div>
      )}
      <Tiles items={tiles} />

      <div className="grid-2">
        <ParallaxCard p={g.parallax} now={now} />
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
              <span className="kv-label">Agent running for</span>
              <span className="kv-value tabular">{g.startedAt ? duration(end - g.startedAt) : "—"}</span>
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

function ParallaxCard({ p, now }: { p: ParallaxStatus | null; now: number }) {
  if (!p) {
    return (
      <Card title="Parallax">
        <div className="card-body t-body c-muted">This agent isn't watching Parallax (it was started with --no-parallax), so only the GPU is reported.</div>
      </Card>
    );
  }
  if (!p.reachable) {
    return (
      <Card title="Parallax" action={<StatusPill text="Unreachable" color="var(--warning)" />}>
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
    <Card title="Parallax" subtitle={p.eventName ? `${p.eventName}${p.event ? ` (${p.event})` : ""}` : (p.event ?? "No event loaded")}>
      <div className="card-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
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
