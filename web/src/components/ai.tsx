import { useMemo, useState } from "react";
import { Chevrons, FIELD_2026, FieldFrame, ReplayBar, RobotMarker, TimeTicks, Trail, drivenBy, poseAt, svgLine, timeline, useReplay, type Pt, type Timed } from "./field";
import { matchName } from "../lib/teamdocs";
import { formatReportTime, matchRank } from "../lib/stats";
import type { AiMatchPaths, AiMatchRobot, AiStats, AiSummary, PitReport } from "../lib/types";
import { RobotPhoto } from "./photo";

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
export function AiFacts({ ai, skip = [] }: { ai: AiStats; skip?: readonly (keyof AiSummary)[] }) {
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
        const v = skip.includes(m.key) ? null : aiValue(ai, m.key);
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
  const field = ai.field ?? (routines.every((r) => r.path.every(([x, y]) => x <= FIELD_2026[0] && y <= FIELD_2026[1])) ? FIELD_2026 : fieldFrom(routines.flatMap((r) => r.path)));
  const W = field[1];
  const total = routines.reduce((a, r) => a + (r.count ?? 0), 0);
  return (
    <div className="routines">
      {routines.map((r, i) => {
        const pts = r.path;
        const [sx, sy] = pts[0]!;
        const [ex, ey] = pts[pts.length - 1]!;
        const name = `Routine ${String.fromCharCode(65 + i)}`;
        return (
          <figure className="routine" key={`${r.id}-${i}`}>
            <FieldFrame field={field} view="own" labels={false} label={`${name}: path from the start ring to the end dot`}>
              <Trail pts={pts} W={W} color="var(--series-auto)" width={2.5} />
              <Chevrons pts={pts} W={W} color="var(--series-auto)" every={2.2} size={0.28} />
              <circle cx={sx} cy={W - sy} r={0.3} fill="var(--card)" stroke="var(--series-auto)" strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
              <circle cx={ex} cy={W - ey} r={0.26} fill="var(--series-auto)" stroke="var(--black)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            </FieldFrame>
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

/** What a pit visit found, as key/value rows. `photo` is off where the page already shows it. */
export function PitFacts({ pit, now, photo = true }: { pit: PitReport; now: number; photo?: boolean }) {
  const rows: [string, string][] = [
    ...Object.entries(pit.answers??{}),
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
      {photo&&pit.photo&&<RobotPhoto src={pit.photo} alt={"Robot "+pit.team}/>}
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
      <FieldFrame field={field} view="own" labels={!compact} label={`Where ${ai.team} drives: ${zones ?? "time on the field"}, own alliance wall on the left`}>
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
type Mode = "paths" | "replay";

const robotName = (r: AiMatchRobot) => `${r.team}${r.alliance ? ` (${r.alliance}${r.station ? ` ${r.station}` : ""})` : ""}`;
const lastTime = (pieces: Timed[]) => Math.max(0, ...pieces.map((p) => p.times[p.times.length - 1]!));

/** Paths or a replay, for views that have both. */
function ModeSwitch({ mode, setMode, canReplay }: { mode: Mode; setMode: (m: Mode) => void; canReplay: boolean }) {
  return (
    <div className="seg" role="group" aria-label="View">
      <button type="button" aria-pressed={mode === "paths"} onClick={() => setMode("paths")}>
        Paths
      </button>
      <button
        type="button"
        aria-pressed={mode === "replay"}
        disabled={!canReplay}
        onClick={() => setMode("replay")}
        title={canReplay ? "Watch the robots drive, in match time" : "No path long enough to replay"}
      >
        ▶ Replay
      </button>
    </div>
  );
}

/**
 * Every robot's path in one analysed match, on the real field (blue wall on
 * the left), or a replay of the match with each robot driving in match time.
 * Gaps are left open: Parallax lost the robot there. Pick a team to pick it out.
 */
export function MatchPaths({ paths, highlight }: { paths: AiMatchPaths; highlight?: string }) {
  const [focus, setFocus] = useState<string | null>(highlight ?? null);
  const [phase, setPhase] = useState<Phase>("all");
  const [mode, setMode] = useState<Mode>("paths");
  const field = paths.field ?? FIELD_2026;
  const W = field[1];
  const robots = paths.robots;
  const timedRobots = useMemo(() => robots.map((r) => ({ r, ...timeline(r.pieces, paths.autoS ?? undefined) })).filter((x) => x.pieces.length > 0), [robots, paths.autoS]);
  const estimated = timedRobots.some((x) => x.estimated);
  const end = useMemo(() => Math.ceil(Math.max(0, ...timedRobots.map((x) => lastTime(x.pieces)))), [timedRobots]);
  const replay = useReplay(end);
  const canReplay = end > 0;
  const replaying = mode === "replay" && canReplay;
  const drawn = robots.filter((r) => r.pieces.some((p) => phase === "all" || p.auto === (phase === "auto")));
  if (robots.every((r) => r.pieces.length === 0)) return <div className="empty-note">Parallax didn't locate any robot well enough to draw.</div>;
  const color = (r: AiMatchRobot) => (r.alliance ? ALLIANCE_COLOR[r.alliance] : "var(--silver)");
  const dash = (r: AiMatchRobot) => STATION_DASH[(r.station ?? 1) - 1] ?? "";
  const pickOut = (team: string) => setFocus((f) => (f === team ? null : team));
  const groupOpacity = (team: string) => (focus !== null && focus !== team ? 0.18 : 1);
  return (
    <div className="match-paths">
      <div className="match-paths-bar">
        <ModeSwitch mode={replaying ? "replay" : "paths"} setMode={setMode} canReplay={canReplay} />
        {!replaying && (
          <div className="seg" role="group" aria-label="Part of the match">
            {(["all", "auto", "teleop"] as const).map((p) => (
              <button key={p} type="button" aria-pressed={phase === p} onClick={() => setPhase(p)}>
                {p === "all" ? "Whole match" : p === "auto" ? "Auto" : "Teleop"}
              </button>
            ))}
          </div>
        )}
        <div className="path-legend" role="group" aria-label="Pick out a robot">
          {robots.map((r) => (
            <button
              key={r.team}
              type="button"
              className="path-key"
              aria-pressed={focus === r.team}
              onClick={() => pickOut(r.team)}
              title={r.pieces.length ? `${robotName(r)}: located ${Math.round(r.seenS ?? 0)} s` : `${robotName(r)}: not located`}
            >
              <svg width="22" height="8" aria-hidden="true">
                <line x1="1" x2="21" y1="4" y2="4" stroke={color(r)} strokeWidth="2.5" strokeDasharray={dash(r)} />
              </svg>
              <span className={r.pieces.length ? "" : "c-muted"}>{r.team}</span>
            </button>
          ))}
        </div>
      </div>
      <FieldFrame field={field} label={`Robot paths in match ${paths.match}: ${robots.map(robotName).join(", ")}`}>
        {replaying ? (
          <>
            {timedRobots.map(({ r, pieces }) => (
              <g key={r.team} opacity={groupOpacity(r.team)}>
                {pieces.map((p, k) => (
                  <Trail key={`all-${k}`} pts={p.points} W={W} color={color(r)} width={1.5} dash={dash(r)} opacity={0.22} casing={false} />
                ))}
                {drivenBy(pieces, replay.t).map((pts, k) => (
                  <Trail key={`run-${k}`} pts={pts} W={W} color={color(r)} width={focus === r.team ? 2.5 : 2} dash={dash(r)} opacity={0.9} />
                ))}
              </g>
            ))}
            {timedRobots.map(({ r, pieces }) => {
              const pose = poseAt(pieces, replay.t);
              return (
                pose && (
                  <g key={`bot-${r.team}`} opacity={groupOpacity(r.team)} onClick={() => pickOut(r.team)} style={{ cursor: "pointer" }}>
                    <title>{robotName(r)}</title>
                    <RobotMarker pose={pose} W={W} color={color(r)} name={r.team} />
                  </g>
                )
              );
            })}
          </>
        ) : (
          drawn.map((r) => {
            const pieces = r.pieces.filter((p) => phase === "all" || p.auto === (phase === "auto"));
            const first = pieces[0]?.points[0];
            const lastPiece = pieces[pieces.length - 1];
            const last = lastPiece?.points[lastPiece.points.length - 1];
            const lit = focus === r.team;
            return (
              <g key={r.team} opacity={focus !== null && !lit ? 0.15 : 1} onClick={() => pickOut(r.team)} style={{ cursor: "pointer" }}>
                <title>{robotName(r)}</title>
                {pieces.map((p, k) => (
                  <g key={k}>
                    {/* A wide invisible stroke, so the path is easy to hover and click. */}
                    <path d={svgLine(p.points, W)} fill="none" stroke="transparent" strokeWidth={12} vectorEffect="non-scaling-stroke" />
                    <Trail pts={p.points} W={W} color={color(r)} width={lit ? 3 : 2} dash={dash(r)} casing={lit || focus === null} />
                    {lit && <Chevrons pts={p.points} W={W} color={color(r)} every={2.4} />}
                  </g>
                ))}
                {first && <circle cx={first[0]} cy={W - first[1]} r={0.24} fill="var(--card)" stroke={color(r)} strokeWidth={2.5} vectorEffect="non-scaling-stroke" />}
                {last && (focus === null || lit) && (
                  <>
                    <rect x={last[0] - 0.17} y={W - last[1] - 0.17} width={0.34} height={0.34} rx={0.06} fill={color(r)} stroke="var(--black)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                    <text x={last[0]} y={W - last[1] - 0.38} className="path-label" textAnchor="middle">
                      {r.team}
                    </text>
                  </>
                )}
              </g>
            );
          })
        )}
      </FieldFrame>
      {replaying && <ReplayBar replay={replay} autoS={paths.autoS ?? null} />}
      <p className="t-body-sm c-muted match-paths-note">
        {replaying
          ? `Each square is a robot, its arrow the way it's driving; a faded, dashed square is where Parallax last saw a robot it lost. Pick a team to pick it out.${estimated ? " Timing is estimated: this match was imported before Parallax paths carried times, and gets exact timing when the agent next imports it." : ""}`
          : "Blue alliance wall on the left. The ring is where each robot was first seen, the square where it was last seen; gaps are where Parallax lost it. Line style shows the driver station: solid 1, dashed 2, dotted 3."}
      </p>
    </div>
  );
}

/** A team's match paths turned to its own alliance's view (own wall at x = 0), as the metrics use. */
export function teamPieces(paths: AiMatchPaths[], team: string): { match: string; key: string; auto: boolean; points: Pt[]; times?: number[] }[] {
  return paths.flatMap((m) => {
    const r = m.robots.find((x) => x.team === team);
    if (!r) return [];
    const [L, W] = m.field ?? FIELD_2026;
    // 2026's field is rotationally symmetric: red's (x, y) is blue's (L − x, W − y).
    const turn = r.alliance === "red" ? ([x, y]: Pt) => [L - x, W - y] as Pt : (p: Pt) => p;
    return r.pieces.map((p) => ({ match: m.match, key: m.key, auto: p.auto, points: p.points.map(turn), ...(p.times ? { times: p.times } : {}) }));
  });
}

/**
 * The autos a match's six robots usually run, together on the real field
 * (blue wall on the left): each one's latest, or every auto of the robot you
 * pick. `lineup` is red 1 to 3, then blue 1 to 3.
 */
export function AllianceAutos({ lineup, paths }: { lineup: string[]; paths: AiMatchPaths[] }) {
  const [pick, setPick] = useState<string | null>(null);
  const field = paths.find((m) => m.field)?.field ?? FIELD_2026;
  const [L, W] = field;
  const robots = useMemo(() => {
    const ordered = [...paths].sort((a, b) => matchRank(a.match) - matchRank(b.match));
    return lineup.map((team, seat) => {
      const red = seat < 3;
      const runs = new Map<string, Pt[][]>();
      for (const p of teamPieces(ordered, team)) {
        if (!p.auto || p.points.length < 2) continue;
        // teamPieces turns every path to the team's own wall; red's is on the right.
        runs.set(p.match, [...(runs.get(p.match) ?? []), red ? p.points.map(([x, y]): Pt => [L - x, W - y]) : p.points]);
      }
      return { team, color: ALLIANCE_COLOR[red ? "red" : "blue"], dash: STATION_DASH[seat % 3]!, runs: [...runs.values()] };
    });
  }, [lineup, paths, L, W]);
  const picked = robots.find((r) => r.team === pick);
  // Names sit between each start and its wall, spread out where robots start side by side.
  const labels = new Map<string, number>();
  for (const seats of [robots.slice(0, 3), robots.slice(3)]) {
    let above = 0.4;
    for (const { team, y } of seats.flatMap((r) => (r.runs.length ? [{ team: r.team, y: W - r.runs[r.runs.length - 1]![0]![0]![1] }] : [])).sort((a, b) => a.y - b.y)) {
      above = Math.max(y, above + 0.6);
      labels.set(team, above);
    }
  }
  return (
    <div className="match-paths">
      <div className="match-paths-bar">
        <div className="path-legend" role="group" aria-label="Show every auto of one robot">
          {robots.map((r) => (
            <button key={r.team} type="button" className="path-key" aria-pressed={pick === r.team} disabled={!r.runs.length} onClick={() => setPick((p) => (p === r.team ? null : r.team))}>
              <svg width="22" height="8" aria-hidden="true">
                <line x1="1" x2="21" y1="4" y2="4" stroke={r.color} strokeWidth="2.5" strokeDasharray={r.dash} />
              </svg>
              {r.team}
            </button>
          ))}
        </div>
      </div>
      <FieldFrame field={field} label={picked ? `Every auto ${picked.team} has run at this event` : `The latest auto of ${robots.filter((r) => r.runs.length).map((r) => r.team).join(", ")}`}>
        {(picked ? [picked] : robots).map((r) =>
          (picked ? r.runs : r.runs.slice(-1)).map((parts, k) => {
            const [x0, y0] = parts[0]![0]!;
            const end = parts[parts.length - 1]!;
            const [x1, y1] = end[end.length - 1]!;
            return (
              <g key={`${r.team}-${k}`}>
                {parts.map((pts, i) => (
                  <g key={i}>
                    <Trail pts={pts} W={W} color={r.color} width={2.5} dash={r.dash} opacity={picked && r.runs.length > 3 ? 0.7 : 1} />
                    {!picked && <Chevrons pts={pts} W={W} color={r.color} every={2.4} />}
                  </g>
                ))}
                <circle cx={x0} cy={W - y0} r={0.24} fill="var(--card)" stroke={r.color} strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
                <circle cx={x1} cy={W - y1} r={0.15} fill={r.color} stroke="var(--black)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                {!picked && (
                  <text x={x0 + (x0 > L / 2 ? 0.4 : -0.4)} y={labels.get(r.team)! + 0.18} className="path-label" textAnchor={x0 > L / 2 ? "start" : "end"}>
                    {r.team}
                  </text>
                )}
              </g>
            );
          }),
        )}
      </FieldFrame>
      <p className="t-body-sm c-muted match-paths-note">
        {picked
          ? `${picked.runs.length === 1 ? "The one auto" : `All ${picked.runs.length} autos`} Parallax has tracked for ${picked.team}. Pick it again to see everyone.`
          : "The latest auto Parallax has of each robot, from the ring to the dot. Pick a robot to see all of its autos."}
      </p>
    </div>
  );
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
      <FieldFrame field={field} view="own" label={`${ai.team}'s paths in ${matches} matches, own alliance wall on the left`}>
        {pieces.map((p, k) => (
          <g key={k}>
            <title>{`Match ${matchName(p.key)}`}</title>
            <Trail pts={p.points} W={W} color="var(--heat)" opacity={opacity} casing={false} />
          </g>
        ))}
      </FieldFrame>
      <figcaption className="t-body-sm c-muted">
        {matches === 1 ? "1 match" : `${matches} matches`} overlaid. Brighter lines are routes it drives again and again.
      </figcaption>
    </figure>
  );
}

interface AutoRun {
  match: string;
  name: string;
  parts: Pt[][];
  raw: { auto: boolean; points: Pt[]; times?: number[] }[];
  timed: Timed[];
  estimated: boolean;
  start: Pt;
  end: Pt;
}

/**
 * Every auto this team ran in its analysed matches, overlaid from its own
 * alliance wall (left): a ring where each auto started, a dot where it ended.
 * Pick a match to see that auto alone, with arrows and 5-second marks, or
 * replay them all at once in match time.
 */
export function AutoMap({ team, paths, field, compact = false }: { team: string; paths: AiMatchPaths[]; field?: [number, number] | null; compact?: boolean }) {
  const [pick, setPick] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("paths");
  const runs = useMemo<AutoRun[]>(() => {
    const byMatch = new Map<string, AutoRun>();
    for (const p of teamPieces(paths, team)) {
      if (!p.auto) continue;
      const run = byMatch.get(p.match) ?? { match: p.match, name: matchName(p.key), parts: [], raw: [], timed: [], estimated: false, start: p.points[0]!, end: p.points[0]! };
      run.parts.push(p.points);
      run.raw.push(p);
      run.end = p.points[p.points.length - 1]!;
      byMatch.set(p.match, run);
    }
    // Autos run from the start of the match, so estimated times line up well.
    return [...byMatch.values()].map((r) => ({ ...r, ...(({ pieces, estimated }) => ({ timed: pieces, estimated }))(timeline(r.raw)) }));
  }, [paths, team]);
  const end = useMemo(() => Math.ceil(Math.max(0, ...runs.map((r) => lastTime(r.timed)))), [runs]);
  const replay = useReplay(end);
  if (runs.length === 0) return <div className="empty-note">No autos tracked yet.</div>;
  const frame = field ?? paths[0]?.field ?? FIELD_2026;
  const W = frame[1];
  const canReplay = !compact && end > 0;
  const replaying = mode === "replay" && canReplay;
  const lit = hover ?? pick ?? (runs.length === 1 ? runs[0]!.match : null);
  const opacity = Math.max(0.35, Math.min(0.9, 2 / runs.length));
  const pickRun = (m: string) => setPick((p) => (p === m ? null : m));
  const C = "var(--series-auto)";
  return (
    <figure className={`heatmap auto-map ${compact ? "compact" : ""}`}>
      {!compact && (
        <div className="match-paths-bar">
          <ModeSwitch mode={replaying ? "replay" : "paths"} setMode={setMode} canReplay={canReplay} />
        </div>
      )}
      <FieldFrame field={frame} view="own" labels={!compact} label={`${team}'s autos in ${runs.length} matches, own alliance wall on the left: rings are starts, dots are ends`}>
        {runs.map((r) => {
          const on = lit === r.match;
          const dim = lit !== null && !on;
          return (
            <g
              key={r.match}
              opacity={dim ? 0.15 : 1}
              onClick={() => pickRun(r.match)}
              onMouseEnter={compact ? undefined : () => setHover(r.match)}
              onMouseLeave={compact ? undefined : () => setHover(null)}
              style={{ cursor: "pointer" }}
            >
              <title>{`Auto in ${r.name}`}</title>
              {r.parts.map((pts, k) => (
                <g key={k}>
                  <path d={svgLine(pts, W)} fill="none" stroke="transparent" strokeWidth={12} vectorEffect="non-scaling-stroke" />
                  {replaying ? (
                    <Trail pts={pts} W={W} color={C} width={1.5} opacity={0.25} casing={false} />
                  ) : (
                    <Trail pts={pts} W={W} color={C} width={on ? 3 : 2} opacity={on ? 1 : opacity} casing={on} />
                  )}
                  {on && !replaying && <Chevrons pts={pts} W={W} color={C} every={compact ? 2.4 : 1.6} size={compact ? 0.28 : 0.22} />}
                </g>
              ))}
              {on && !replaying && r.timed.map((p, k) => <TimeTicks key={k} pts={p.points} times={p.times} W={W} label={!compact} />)}
              {replaying && drivenBy(r.timed, replay.t).map((pts, k) => <Trail key={`run-${k}`} pts={pts} W={W} color={C} width={on ? 3 : 2} />)}
              <circle cx={r.start[0]} cy={W - r.start[1]} r={0.26} fill="var(--card)" stroke={C} strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
              {!replaying && <circle cx={r.end[0]} cy={W - r.end[1]} r={on ? 0.22 : 0.17} fill={C} stroke="var(--black)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
            </g>
          );
        })}
        {replaying &&
          runs.map((r) => {
            const pose = poseAt(r.timed, replay.t);
            return (
              pose && (
                <g key={`bot-${r.match}`} opacity={lit !== null && lit !== r.match ? 0.2 : 1} onClick={() => pickRun(r.match)} style={{ cursor: "pointer" }}>
                  <RobotMarker pose={pose} W={W} color={C} name={r.name} />
                </g>
              )
            );
          })}
      </FieldFrame>
      {replaying && <ReplayBar replay={replay} />}
      {replaying && runs.some((r) => r.estimated) && (
        <p className="t-body-sm c-muted match-paths-note">Some autos have estimated timing: they were imported before Parallax paths carried times, and get exact timing when the agent next imports them.</p>
      )}
      {!compact && runs.length > 1 && (
        <div className="path-legend run-picker" role="group" aria-label="Pick out one auto">
          {runs.map((r) => {
            const secs = lastTime(r.timed);
            return (
              <button
                key={r.match}
                type="button"
                className="path-key"
                aria-pressed={pick === r.match}
                onClick={() => pickRun(r.match)}
                onMouseEnter={() => setHover(r.match)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(r.match)}
                onBlur={() => setHover(null)}
              >
                {r.name}
                {secs > 0 && <span className="c-muted"> {secs.toFixed(1)} s</span>}
              </button>
            );
          })}
        </div>
      )}
      {!compact && (
        <figcaption className="t-body-sm c-muted">
          {runs.length === 1 ? "1 auto" : `${runs.length} autos`} overlaid. Rings are where it started, dots where auto ended
          {runs.length > 1 ? "; pick a match to see that auto alone, with arrows and a mark every 5 s." : ", arrows the way it drove, dots every 5 s."}
        </figcaption>
      )}
    </figure>
  );
}
