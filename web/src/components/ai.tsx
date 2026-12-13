import { matchName } from "../lib/teamdocs";
import { formatReportTime } from "../lib/stats";
import type { AiStats, AiSummary, PitReport } from "../lib/types";

const pct = (v: number) => `${Math.round(v * 100)}%`;

export interface AiMetric {
  key: keyof AiSummary;
  label: string;
  /** Short column header for the board. */
  short: string;
  /** Parallax metric whose rank belongs next to this value. */
  rank?: string;
  better: "high" | "low";
  format: (v: number) => string;
  hint: string;
}

/** The Parallax numbers worth showing, in reading order. */
export const AI_METRICS: AiMetric[] = [
  { key: "cyclesTeleop", label: "Teleop cycles", short: "Teleop cyc.", rank: "cycles", better: "high", format: (v) => v.toFixed(1), hint: "Scoring trips per match in teleop" },
  { key: "cyclesAuto", label: "Auto cycles", short: "Auto cyc.", better: "high", format: (v) => v.toFixed(1), hint: "Scoring trips per match in auto" },
  { key: "cycleS", label: "Cycle time", short: "Cycle", better: "low", format: (v) => `${v.toFixed(1)} s`, hint: "Median seconds per scoring trip" },
  { key: "avgSpeed", label: "Average speed", short: "Speed", rank: "movement", better: "high", format: (v) => `${v.toFixed(2)} m/s`, hint: "While on the field" },
  { key: "movingFrac", label: "Time moving", short: "Moving", better: "high", format: pct, hint: "Share of the match spent driving" },
  { key: "oppSideS", label: "Time on the far side", short: "Far side", rank: "defense", better: "high", format: (v) => `${Math.round(v)} s`, hint: "Seconds per match in the opponents' half, mostly defense" },
  { key: "autoRoutines", label: "Auto routines", short: "Autos", better: "high", format: (v) => v.toFixed(0), hint: "Different auto paths seen" },
  { key: "coverage", label: "Tracked", short: "Tracked", better: "high", format: pct, hint: "Share of match time Parallax could follow the robot" },
];

export const aiValue = (ai: AiStats, key: keyof AiSummary): number | null => {
  const v = ai.summary[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};

/** Parallax's per-team numbers with their event ranks. */
export function AiFacts({ ai }: { ai: AiStats }) {
  const matches = aiValue(ai, "matches");
  const counted = aiValue(ai, "counted");
  return (
    <div className="card-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
      {ai.summary.lowData && (
        <div className="scout-note" role="note" style={{ margin: "8px 0" }}>
          Only a few matches were tracked well enough to count, so treat these numbers with care.
        </div>
      )}
      {AI_METRICS.map((m) => {
        const v = aiValue(ai, m.key);
        if (v === null) return null;
        const r = m.rank ? ai.ranks[m.rank] : undefined;
        return (
          <div className="kv" key={m.key}>
            <span className="kv-label">
              <span className="c-silver">{m.label}</span>
              <span className="ai-hint">{m.hint}</span>
            </span>
            {r?.rank != null && (
              <span className="t-body-sm c-muted tabular" title={`Rank ${r.rank} of ${r.of} at this event`}>
                #{r.rank} of {r.of}
              </span>
            )}
            <span className="kv-value tabular">{m.format(v)}</span>
          </div>
        );
      })}
      {matches !== null && (
        <div className="kv">
          <span className="kv-label c-silver">Matches analysed</span>
          <span className="kv-value tabular">
            {counted !== null && counted !== matches ? `${counted} counted of ${matches}` : matches}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Each auto routine Parallax found, drawn on the field (small multiples, one
 * path each: start ring, end dot). Paths are in metres from the team's own
 * alliance wall, which is drawn on the left.
 */
export function AutoRoutines({ ai }: { ai: AiStats }) {
  const routines = ai.routines.filter((r) => r.path.length >= 2);
  if (routines.length === 0) return <div className="empty-note">No auto paths tracked yet.</div>;
  const [L, W] = ai.field ?? fieldFrom(routines.flatMap((r) => r.path));
  const total = routines.reduce((a, r) => a + (r.count ?? 0), 0);
  return (
    <div className="routines">
      {routines.map((r, i) => {
        const pts = r.path.map(([x, y]) => [x, W - y] as const);
        const d = pts.map(([x, y], k) => `${k ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join("");
        const [sx, sy] = pts[0]!;
        const [ex, ey] = pts[pts.length - 1]!;
        const name = `Routine ${String.fromCharCode(65 + i)}`;
        return (
          <figure className="routine" key={`${r.id}-${i}`}>
            <svg viewBox={`-0.3 -0.3 ${L + 0.6} ${W + 0.6}`} role="img" aria-label={`${name}: path from the start ring to the end dot`}>
              <rect x={0} y={0} width={L} height={W} rx={0.3} fill="none" stroke="var(--line)" vectorEffect="non-scaling-stroke" />
              <line x1={L / 2} x2={L / 2} y1={0} y2={W} stroke="var(--line)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
              <path d={d} fill="none" stroke="var(--series-auto)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              <circle cx={sx} cy={sy} r={0.28} fill="var(--card)" stroke="var(--series-auto)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
              <circle cx={ex} cy={ey} r={0.28} fill="var(--series-auto)" stroke="var(--card)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            </svg>
            <figcaption className="t-body-sm">
              <span className="c-silver bold">{name}</span>
              <span className="c-muted">
                {r.count != null ? ` · ${r.count}${total ? ` of ${total}` : ""} runs` : ""}
                {r.durationS != null ? ` · ${r.durationS.toFixed(1)} s` : ""}
              </span>
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

/** Without a field size from Parallax, frame the paths with a margin. */
function fieldFrom(points: [number, number][]): [number, number] {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.max(1, ...xs) + 0.5, Math.max(1, ...ys) + 0.5];
}

/** Parallax's numbers for each analysed match. */
export function AiMatchTable({ ai }: { ai: AiStats }) {
  const rows = ai.matches;
  if (rows.length === 0) return <div className="empty-note">No matches analysed yet.</div>;
  const has = (k: keyof (typeof rows)[number]) => rows.some((r) => typeof r[k] === "number");
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            <th>Match</th>
            <th className="hide-sm">Alliance</th>
            {has("cyclesTeleop") && <th className="num">Teleop cyc.</th>}
            {has("cyclesAuto") && <th className="num">Auto cyc.</th>}
            {has("avgSpeed") && <th className="num hide-sm">Speed</th>}
            {has("oppSideS") && <th className="num hide-sm">Far side</th>}
            {has("coverage") && <th className="num">Tracked</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={r.counted === false ? "dim" : undefined} title={r.counted === false ? "Too little tracking to count toward averages" : undefined}>
              <td className="t-label-lg">{matchName(r.key)}</td>
              <td className="hide-sm c-silver">{r.alliance ? `${r.alliance[0]!.toUpperCase()}${r.alliance.slice(1)}${r.station ? ` ${r.station}` : ""}` : "—"}</td>
              {has("cyclesTeleop") && <td className="num">{fmt(r.cyclesTeleop, 0)}</td>}
              {has("cyclesAuto") && <td className="num">{fmt(r.cyclesAuto, 0)}</td>}
              {has("avgSpeed") && <td className="num hide-sm">{r.avgSpeed == null ? "—" : `${r.avgSpeed.toFixed(2)} m/s`}</td>}
              {has("oppSideS") && <td className="num hide-sm">{r.oppSideS == null ? "—" : `${Math.round(r.oppSideS)} s`}</td>}
              {has("coverage") && <td className="num c-silver">{r.coverage == null ? "—" : pct(r.coverage)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const fmt = (v: number | null | undefined, digits: number) => (v == null ? "—" : v.toFixed(digits));

/** What a pit visit found, as key/value rows. */
export function PitFacts({ pit, now }: { pit: PitReport; now: number }) {
  const rows: [string, string][] = [
    ["Drivetrain", pit.drivetrain || "—"],
    ["Weight", pit.weightLb !== null ? `${pit.weightLb} lb` : "—"],
    ["Auto starts", pit.autoStarts.length ? pit.autoStarts.join(", ") : "—"],
    ["Auto routines", pit.autoRoutines || "—"],
    ["Endgame", pit.endgame || "—"],
  ];
  return (
    <div className="card-body" style={{ paddingTop: 6, paddingBottom: 10 }}>
      {rows.map(([k, v]) => (
        <div className="kv" key={k}>
          <span className="kv-label">{k}</span>
          <span className="kv-value">{v}</span>
        </div>
      ))}
      {pit.scoring && (
        <div className="kv" style={{ alignItems: "flex-start" }}>
          <span className="kv-label">Scoring</span>
          <span className="kv-value" style={{ fontWeight: 400, maxWidth: "70%" }}>
            {pit.scoring}
          </span>
        </div>
      )}
      {pit.notes && <div className="note-text" style={{ paddingTop: 10, borderTop: "1px solid var(--line-soft)" }}>{pit.notes}</div>}
      <div className="note-meta" style={{ marginTop: 8 }}>
        {pit.scouterName || "Unknown scout"} · {formatReportTime(pit.timestamp, now)}
      </div>
    </div>
  );
}

