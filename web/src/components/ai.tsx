import { useId, useState, type ReactNode } from "react";
import { matchName } from "../lib/teamdocs";
import { formatReportTime } from "../lib/stats";
import type { AiMatchPaths, AiMatchRobot, AiStats, AiSummary, PitReport } from "../lib/types";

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


/** 2026's field when Parallax didn't say, in metres [length, width]. */
const FIELD_2026: [number, number] = [16.541, 8.069];

/** The field outline with the centre line; children draw in metres, y up. */
function FieldFrame({ field, label, children }: { field: [number, number]; label: string; children: ReactNode }) {
  const [L, W] = field;
  // useId has characters that some browsers reject in url(#…).
  const clip = `field${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  return (
    <svg viewBox={`-0.3 -0.3 ${L + 0.6} ${W + 0.6}`} role="img" aria-label={label}>
      {/* Tracking now and then puts a point just off the field: keep the drawing on it. */}
      <clipPath id={clip}>
        <rect x={-0.2} y={-0.2} width={L + 0.4} height={W + 0.4} />
      </clipPath>
      <rect x={0} y={0} width={L} height={W} rx={0.3} fill="none" stroke="var(--line)" vectorEffect="non-scaling-stroke" />
      <line x1={L / 2} x2={L / 2} y1={0} y2={W} stroke="var(--line)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
      <g clipPath={`url(#${clip})`}>{children}</g>
    </svg>
  );
}

const zoneText = (ai: AiStats): string | null => {
  const own = aiValue(ai, "ownZoneFrac");
  const mid = aiValue(ai, "neutralZoneFrac");
  const far = aiValue(ai, "oppZoneFrac");
  if (own === null || mid === null || far === null) return null;
  return `Own zone ${pct(own)} · middle ${pct(mid)} · far zone ${pct(far)}`;
};

/**
 * Where the robot spends its time over all its matches: Parallax's grid, darker
 * where it spent longer. Drawn from the team's own alliance wall (left), so red
 * and blue matches overlay.
 */
export function DriveHeatmap({ ai, compact = false }: { ai: AiStats; compact?: boolean }) {
  const h = ai.heatmap;
  if (!h) return <div className="empty-note">No positions tracked yet.</div>;
  const field = ai.field ?? FIELD_2026;
  const W = field[1];
  const max = Math.max(...h.cells.map((c) => c[2]));
  const zones = zoneText(ai);
  return (
    <figure className={`heatmap ${compact ? "compact" : ""}`}>
      <FieldFrame field={field} label={`Where ${ai.team} drives: ${zones ?? "time on the field"}, own alliance wall on the left`}>
        {h.cells.map(([ix, iy, s]) => (
          <rect
            key={`${ix}-${iy}`}
            x={ix * h.cellM}
            y={W - (iy + 1) * h.cellM}
            width={h.cellM}
            height={h.cellM}
            fill="var(--heat)"
            // Square root, so a spot visited now and then still shows next to where it parks.
            opacity={0.1 + 0.9 * Math.sqrt(s / max)}
          >
            <title>{`${Math.round(s)} s here over ${ai.summary.matches ?? "its"} matches`}</title>
          </rect>
        ))}
      </FieldFrame>
      {!compact && (
        <figcaption className="t-body-sm c-muted">
          {zones ? `${zones}. ` : ""}Darker means more time there. {Math.round(h.seconds / 60)} min tracked.
        </figcaption>
      )}
    </figure>
  );
}

const ALLIANCE_COLOR = { red: "var(--alliance-red)", blue: "var(--alliance-blue)" } as const;
/** Station 1, 2, 3: solid, dashed, dotted, so robots of one alliance stay apart without colour. */
const STATION_DASH = ["", "6 3", "1.5 3"];
type Phase = "all" | "auto" | "teleop";

const robotName = (r: AiMatchRobot) => `${r.team}${r.alliance ? ` (${r.alliance}${r.station ? ` ${r.station}` : ""})` : ""}`;

/**
 * Every robot's path in one analysed match, on the real field (blue wall on
 * the left). Gaps are left open: Parallax lost the robot there. Pick a team to
 * pick it out.
 */
export function MatchPaths({ paths, highlight }: { paths: AiMatchPaths; highlight?: string }) {
  const [focus, setFocus] = useState<string | null>(highlight ?? null);
  const [phase, setPhase] = useState<Phase>("all");
  const field = paths.field ?? FIELD_2026;
  const W = field[1];
  const robots = paths.robots;
  const drawn = robots.filter((r) => r.pieces.some((p) => phase === "all" || p.auto === (phase === "auto")));
  if (drawn.length === 0 && phase === "all") return <div className="empty-note">Parallax didn't locate any robot well enough to draw.</div>;
  const line = (pts: [number, number][]) => pts.map(([x, y], k) => `${k ? "L" : "M"}${x.toFixed(2)},${(W - y).toFixed(2)}`).join("");
  return (
    <div className="match-paths">
      <div className="match-paths-bar">
        <div className="seg" role="group" aria-label="Part of the match">
          {(["all", "auto", "teleop"] as const).map((p) => (
            <button key={p} type="button" aria-pressed={phase === p} onClick={() => setPhase(p)}>
              {p === "all" ? "Whole match" : p === "auto" ? "Auto" : "Teleop"}
            </button>
          ))}
        </div>
        <div className="path-legend" role="group" aria-label="Pick out a robot">
          {robots.map((r) => (
            <button
              key={r.team}
              type="button"
              className="path-key"
              aria-pressed={focus === r.team}
              onClick={() => setFocus((f) => (f === r.team ? null : r.team))}
              title={r.pieces.length ? `${robotName(r)}: located ${Math.round(r.seenS ?? 0)} s` : `${robotName(r)}: not located`}
            >
              <svg width="22" height="8" aria-hidden="true">
                <line x1="1" x2="21" y1="4" y2="4" stroke={r.alliance ? ALLIANCE_COLOR[r.alliance] : "var(--silver)"} strokeWidth="2" strokeDasharray={STATION_DASH[(r.station ?? 1) - 1] ?? ""} />
              </svg>
              <span className={r.pieces.length ? "" : "c-muted"}>{r.team}</span>
            </button>
          ))}
        </div>
      </div>
      <FieldFrame field={field} label={`Robot paths in match ${paths.match}: ${robots.map(robotName).join(", ")}`}>
        {drawn.map((r) => {
          const dim = focus !== null && focus !== r.team;
          const color = r.alliance ? ALLIANCE_COLOR[r.alliance] : "var(--silver)";
          const pieces = r.pieces.filter((p) => phase === "all" || p.auto === (phase === "auto"));
          const first = pieces[0]?.points[0];
          const lastPiece = pieces[pieces.length - 1];
          const last = lastPiece?.points[lastPiece.points.length - 1];
          return (
            <g key={r.team} opacity={dim ? 0.15 : focus === null ? 0.8 : 1} onClick={() => setFocus((f) => (f === r.team ? null : r.team))} style={{ cursor: "pointer" }}>
              <title>{robotName(r)}</title>
              {pieces.map((p, k) => (
                <g key={k}>
                  {/* A wide invisible stroke, so the path is easy to hover and click. */}
                  <path d={line(p.points)} fill="none" stroke="transparent" strokeWidth={12} vectorEffect="non-scaling-stroke" />
                  <path
                    d={line(p.points)}
                    fill="none"
                    stroke={color}
                    strokeWidth={focus === r.team ? 2.5 : 2}
                    strokeDasharray={STATION_DASH[(r.station ?? 1) - 1] ?? ""}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              ))}
              {first && <circle cx={first[0]} cy={W - first[1]} r={0.22} fill="var(--card)" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />}
              {last && (focus === null || focus === r.team) && (
                <text x={last[0]} y={W - last[1] - 0.35} className="path-label" textAnchor="middle">
                  {r.team}
                </text>
              )}
            </g>
          );
        })}
      </FieldFrame>
      <p className="t-body-sm c-muted match-paths-note">
        Blue alliance wall on the left. The ring is where each robot was first seen; gaps are where Parallax lost it. Line style shows the driver station: solid 1, dashed 2, dotted 3.
      </p>
    </div>
  );
}

/** A team's match paths turned to its own alliance's view (own wall at x = 0), as the metrics use. */
export function teamPieces(paths: AiMatchPaths[], team: string): { match: string; auto: boolean; points: [number, number][] }[] {
  return paths.flatMap((m) => {
    const r = m.robots.find((x) => x.team === team);
    if (!r) return [];
    const [L, W] = m.field ?? FIELD_2026;
    // 2026's field is rotationally symmetric: red's (x, y) is blue's (L − x, W − y).
    const turn = r.alliance === "red" ? ([x, y]: [number, number]) => [L - x, W - y] as [number, number] : (p: [number, number]) => p;
    return r.pieces.map((p) => ({ match: m.match, auto: p.auto, points: p.points.map(turn) }));
  });
}

/**
 * Every path this team drove in its analysed matches, drawn faintly on one
 * field from its own alliance wall (left): the routes it repeats stand out.
 */
export function TypicalPaths({ ai, paths }: { ai: AiStats; paths: AiMatchPaths[] }) {
  const pieces = teamPieces(paths, ai.team);
  if (pieces.length === 0) return <div className="empty-note">No match paths yet.</div>;
  const field = ai.field ?? paths[0]?.field ?? FIELD_2026;
  const W = field[1];
  const matches = new Set(pieces.map((p) => p.match)).size;
  // Fainter the more matches overlap, so repeated routes build up instead of saturating.
  const opacity = Math.max(0.18, Math.min(0.8, 1.6 / matches));
  return (
    <figure className="heatmap">
      <FieldFrame field={field} label={`${ai.team}'s paths in ${matches} matches, own alliance wall on the left`}>
        {pieces.map((p, k) => (
          <path
            key={k}
            d={p.points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${(W - y).toFixed(2)}`).join("")}
            fill="none"
            stroke="var(--heat)"
            strokeOpacity={opacity}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          >
            <title>{`Match ${p.match}`}</title>
          </path>
        ))}
      </FieldFrame>
      <figcaption className="t-body-sm c-muted">
        {matches === 1 ? "1 match" : `${matches} matches`} overlaid. Brighter lines are routes it drives again and again.
      </figcaption>
    </figure>
  );
}

/**
 * Every auto this team ran in its analysed matches, overlaid from its own
 * alliance wall (left): a ring where each auto started, a dot where it ended.
 * Starting spots and the routes it repeats stand out.
 */
export function AutoMap({ team, paths, field, compact = false }: { team: string; paths: AiMatchPaths[]; field?: [number, number] | null; compact?: boolean }) {
  const pieces = teamPieces(paths, team).filter((p) => p.auto);
  if (pieces.length === 0) return <div className="empty-note">No autos tracked yet.</div>;
  const frame = field ?? paths[0]?.field ?? FIELD_2026;
  const W = frame[1];
  const byMatch = new Map<string, [number, number][][]>();
  for (const p of pieces) byMatch.set(p.match, [...(byMatch.get(p.match) ?? []), p.points]);
  const runs = [...byMatch.entries()].map(([match, parts]) => {
    const last = parts[parts.length - 1]!;
    return { match, parts, start: parts[0]![0]!, end: last[last.length - 1]! };
  });
  const opacity = Math.max(0.3, Math.min(0.9, 2 / runs.length));
  const flip = ([x, y]: [number, number]) => `${x.toFixed(2)},${(W - y).toFixed(2)}`;
  return (
    <figure className={`heatmap ${compact ? "compact" : ""}`}>
      <FieldFrame field={frame} label={`${team}'s autos in ${runs.length} matches, own alliance wall on the left: rings are starts, dots are ends`}>
        {runs.map((r) => (
          <g key={r.match}>
            <title>{`Auto in match ${r.match}`}</title>
            {r.parts.map((pts, k) => (
              <path
                key={k}
                d={pts.map((pt, i) => `${i ? "L" : "M"}${flip(pt)}`).join("")}
                fill="none"
                stroke="var(--series-auto)"
                strokeOpacity={opacity}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </g>
        ))}
        {runs.map((r) => (
          <g key={`ends-${r.match}`}>
            <circle cx={r.start[0]} cy={W - r.start[1]} r={0.24} fill="var(--card)" stroke="var(--series-auto)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <circle cx={r.end[0]} cy={W - r.end[1]} r={0.16} fill="var(--series-auto)" opacity={opacity} />
          </g>
        ))}
      </FieldFrame>
      {!compact && (
        <figcaption className="t-body-sm c-muted">
          {runs.length === 1 ? "1 auto" : `${runs.length} autos`} overlaid. Rings are where it started, dots where auto ended.
        </figcaption>
      )}
    </figure>
  );
}
