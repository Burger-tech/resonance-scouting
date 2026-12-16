import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

/** 2026's field when Parallax didn't say, in metres [length, width]. */
export const FIELD_2026: [number, number] = [16.541, 8.069];

export type Pt = [number, number];

/*
 * The 2026 field's fixed elements, in metres from the blue alliance wall (x)
 * and the field's lower long edge (y), from the game manual. The red half is
 * the same drawing turned 180° about the centre: the field is rotationally
 * symmetric.
 */
const ZONE = 4.03; // alliance zone depth: wall to the starting line (the hub's near face)
const HUB_X = 4.626; // hub centre
const HUB = 1.194; // hub side, 47 in
const BUMP_D = 1.128; // bump depth along x, 44.4 in
const TRENCH_W = 1.668; // trench width along y, 65.65 in
const DEPOT = { y: 5.96, w: 1.067, d: 0.686 };
const TOWER = { y: 3.9, w: 1.25, d: 1.143 };
const FUEL = "#e8bf6a";

/** Field elements are drawn only when the frame is 2026's field (Parallax may send another size). */
const is2026 = ([L, W]: [number, number]) => Math.abs(L - FIELD_2026[0]) < 0.6 && Math.abs(W - FIELD_2026[1]) < 0.6;

/** One alliance's half, in svg metres (y down), blue's orientation. */
function Half({ W, color, dim }: { W: number; color: string; dim: boolean }) {
  // rect from field coords (x, y bottom) to svg (y down)
  const box = (x: number, y: number, w: number, h: number) => ({ x, y: W - y - h, width: w, height: h });
  const hubTop = W / 2 + HUB / 2;
  const hubBottom = W / 2 - HUB / 2;
  const ns = { vectorEffect: "non-scaling-stroke" as const };
  const k = dim ? 0.7 : 1;
  return (
    <g>
      <rect {...box(0, 0, ZONE, W)} fill={color} opacity={0.09 * k} />
      <line x1={ZONE} x2={ZONE} y1={0} y2={W} stroke={color} strokeOpacity={0.45 * k} strokeWidth={1} {...ns} />
      {/* Trenches along both guardrails: the robot drives under the arm. */}
      {[0, W - TRENCH_W].map((y) => (
        <g key={y}>
          <rect {...box(ZONE, y, HUB, TRENCH_W)} fill="var(--black)" fillOpacity={0.55} stroke={color} strokeOpacity={0.55 * k} strokeWidth={1} {...ns} />
          <line x1={HUB_X} x2={HUB_X} y1={W - y} y2={W - y - TRENCH_W} stroke={color} strokeOpacity={0.35 * k} strokeDasharray="3 3" strokeWidth={1} {...ns} />
        </g>
      ))}
      {/* Bumps between the hub and each trench. */}
      {[
        [TRENCH_W, hubBottom - TRENCH_W],
        [hubTop, W - TRENCH_W - hubTop],
      ].map(([y, h]) => (
        <rect key={y} {...box(HUB_X - BUMP_D / 2, y!, BUMP_D, h!)} rx={0.12} fill={color} fillOpacity={0.2 * k} stroke={color} strokeOpacity={0.5 * k} strokeWidth={1} {...ns} />
      ))}
      {/* The hub, with its hexagonal funnel. */}
      <rect {...box(HUB_X - HUB / 2, hubBottom, HUB, HUB)} fill="var(--card)" stroke={color} strokeOpacity={0.9 * k} strokeWidth={1.5} {...ns} />
      <polygon
        points={Array.from({ length: 6 }, (_, i) => {
          const a = (Math.PI / 3) * i;
          return `${(HUB_X + 0.42 * Math.cos(a)).toFixed(3)},${(W / 2 + 0.42 * Math.sin(a)).toFixed(3)}`;
        }).join(" ")}
        fill="none"
        stroke={color}
        strokeOpacity={0.7 * k}
        strokeWidth={1}
        {...ns}
      />
      {/* Depot of fuel against the wall, and the tower. */}
      <rect {...box(0, DEPOT.y - DEPOT.w / 2, DEPOT.d, DEPOT.w)} fill={FUEL} fillOpacity={0.18} stroke={FUEL} strokeOpacity={0.55} strokeWidth={1} {...ns} />
      {Array.from({ length: 8 }, (_, i) => (
        <circle key={i} cx={0.17 + (i % 2) * 0.34} cy={W - (DEPOT.y - DEPOT.w / 2 + 0.15 + Math.floor(i / 2) * 0.255)} r={0.08} fill={FUEL} opacity={0.5} />
      ))}
      <rect {...box(0, TOWER.y - TOWER.w / 2, TOWER.d, TOWER.w)} fill="none" stroke="var(--silver)" strokeOpacity={0.55} strokeWidth={1} {...ns} />
      <line x1={0} x2={TOWER.d} y1={W - TOWER.y} y2={W - TOWER.y} stroke="var(--silver)" strokeOpacity={0.4} strokeWidth={1} {...ns} />
    </g>
  );
}

/**
 * The field: alliance zones, hubs, bumps, trenches, depots and towers, with
 * the centre line. Children draw in svg metres (x from the left wall, y down;
 * flip field y with `W - y`). In the "own" view the left half is the team's
 * own alliance (paths already turned to it), so both halves are neutral.
 */
export function FieldFrame({
  field,
  label,
  view = "field",
  labels = true,
  children,
}: {
  field: [number, number];
  label: string;
  view?: "field" | "own";
  /** Wall names at the top corners; off for small multiples. */
  labels?: boolean;
  children: ReactNode;
}) {
  const [L, W] = field;
  // useId has characters that some browsers reject in url(#…).
  const clip = `field${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const left = view === "own" ? "var(--silver)" : "var(--alliance-blue)";
  const right = view === "own" ? "var(--muted)" : "var(--alliance-red)";
  const [leftName, rightName] = view === "own" ? ["Own wall", "Opponent wall"] : ["Blue wall", "Red wall"];
  return (
    <svg viewBox={`-0.25 -0.25 ${L + 0.5} ${W + 0.5}`} role="img" aria-label={label} className="field-svg">
      {/* Tracking now and then puts a point just off the field: keep the drawing on it. */}
      <clipPath id={clip}>
        <rect x={-0.2} y={-0.2} width={L + 0.4} height={W + 0.4} />
      </clipPath>
      <rect x={0} y={0} width={L} height={W} fill="var(--field)" />
      {is2026(field) && (
        <>
          <Half W={W} color={left} dim={false} />
          <g transform={`rotate(180 ${L / 2} ${W / 2})`}>
            <Half W={W} color={right} dim={view === "own"} />
          </g>
        </>
      )}
      <line x1={L / 2} x2={L / 2} y1={0} y2={W} stroke="var(--silver)" strokeOpacity={0.35} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      {/* Alliance walls drawn heavier than the guardrails. */}
      <rect x={0} y={0} width={L} height={W} fill="none" stroke="var(--silver)" strokeOpacity={0.5} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      <line x1={0} x2={0} y1={0} y2={W} stroke={left} strokeWidth={4} vectorEffect="non-scaling-stroke" />
      <line x1={L} x2={L} y1={0} y2={W} stroke={right} strokeWidth={4} vectorEffect="non-scaling-stroke" />
      {labels && (
        <g className="field-wall-label">
          <text x={0.2} y={0.4}>◀ {leftName}</text>
          <text x={L - 0.2} y={0.4} textAnchor="end">
            {rightName} ▶
          </text>
        </g>
      )}
      <g clipPath={`url(#${clip})`}>{children}</g>
    </svg>
  );
}

// Path drawing -----------------------------------------------------------------

export const svgLine = (pts: Pt[], W: number) => pts.map(([x, y], k) => `${k ? "L" : "M"}${x.toFixed(2)},${(W - y).toFixed(2)}`).join("");

/**
 * A path with a dark casing under it, so it stays readable over the field and
 * over other paths.
 */
export function Trail({
  pts,
  W,
  color,
  width = 2,
  dash,
  opacity = 1,
  casing = true,
}: {
  pts: Pt[];
  W: number;
  color: string;
  width?: number;
  dash?: string;
  opacity?: number;
  casing?: boolean;
}) {
  if (pts.length < 2) return null;
  const d = svgLine(pts, W);
  return (
    <g opacity={opacity}>
      {casing && <path d={d} fill="none" stroke="var(--black)" strokeOpacity={0.85} strokeWidth={width + 3} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
      <path d={d} fill="none" stroke={color} strokeWidth={width} strokeDasharray={dash} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </g>
  );
}

/** Chevrons along a path, one every `every` metres, pointing the way the robot drove. */
export function Chevrons({ pts, W, color, every = 1.8, size = 0.22 }: { pts: Pt[]; W: number; color: string; every?: number; size?: number }) {
  const marks: { x: number; y: number; deg: number }[] = [];
  let next = every / 2;
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!;
    const [x1, y1] = pts[i]!;
    const len = Math.hypot(x1 - x0, y1 - y0);
    while (len > 0 && run + len >= next) {
      const f = (next - run) / len;
      marks.push({ x: x0 + (x1 - x0) * f, y: W - (y0 + (y1 - y0) * f), deg: (Math.atan2(-(y1 - y0), x1 - x0) * 180) / Math.PI });
      next += every;
    }
    run += len;
  }
  const s = size;
  const shape = `M${s},0 L${-s * 0.8},${s * 0.75} L${-s * 0.35},0 L${-s * 0.8},${-s * 0.75}Z`;
  return (
    <g aria-hidden="true">
      {marks.map((m, i) => (
        <path key={i} d={shape} transform={`translate(${m.x.toFixed(3)} ${m.y.toFixed(3)}) rotate(${m.deg.toFixed(1)})`} fill={color} stroke="var(--black)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      ))}
    </g>
  );
}

/** Where the robot was at each whole `step` seconds of the match, as labelled dots. */
export function TimeTicks({ pts, times, W, step = 5, label = true }: { pts: Pt[]; times: number[]; W: number; step?: number; label?: boolean }) {
  const ticks: { x: number; y: number; s: number }[] = [];
  for (let s = Math.ceil(times[0]! / step) * step; s <= times[times.length - 1]!; s += step) {
    if (s <= 0) continue;
    const p = along(pts, times, s);
    if (p) ticks.push({ x: p[0], y: W - p[1], s });
  }
  return (
    <g aria-hidden="true">
      {ticks.map((t) => (
        <g key={t.s}>
          <circle cx={t.x} cy={t.y} r={0.1} fill="var(--text)" stroke="var(--black)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          {label && (
            <text x={t.x + 0.16} y={t.y - 0.14} className="path-tick">
              {t.s}s
            </text>
          )}
        </g>
      ))}
    </g>
  );
}

// Replay -------------------------------------------------------------------------

/** A timed piece of path: points with each one's seconds from the start of the match. */
export interface Timed {
  points: Pt[];
  times: number[];
}

export const timed = <T extends { points: Pt[]; times?: number[] }>(p: T): p is T & Timed => !!p.times && p.times.length === p.points.length;

/**
 * Each piece with its match times. Paths imported before agents saved times
 * get estimated ones: a second per point (the agent keeps about one a second),
 * autos from the start of the match, teleop from the end of auto, and a gap
 * between pieces of the time to cover it at 1.5 m/s (at least a second).
 */
export function timeline(pieces: { auto: boolean; points: Pt[]; times?: number[] }[], autoS = 20): { pieces: Timed[]; estimated: boolean } {
  const usable = pieces.filter((p) => p.points.length >= 2);
  if (usable.every(timed)) return { pieces: usable as Timed[], estimated: false };
  let clock = 0;
  let prev: Pt | null = null;
  let teleop = false;
  const out = usable.map((p) => {
    let start = prev ? clock + Math.max(1, Math.hypot(p.points[0]![0] - prev[0], p.points[0]![1] - prev[1]) / 1.5) : 0;
    if (!p.auto && !teleop) {
      start = Math.max(start, autoS);
      teleop = true;
    }
    const times = p.points.map((_, i) => start + i);
    clock = times[times.length - 1]!;
    prev = p.points[p.points.length - 1]!;
    return { points: p.points, times };
  });
  return { pieces: out, estimated: true };
}

/** The point at time t along one piece, or null outside it. */
function along(pts: Pt[], times: number[], t: number): Pt | null {
  if (t < times[0]! || t > times[times.length - 1]!) return null;
  for (let i = 1; i < times.length; i++) {
    if (t <= times[i]!) {
      const span = times[i]! - times[i - 1]!;
      const f = span > 0 ? (t - times[i - 1]!) / span : 1;
      const [x0, y0] = pts[i - 1]!;
      const [x1, y1] = pts[i]!;
      return [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f];
    }
  }
  return pts[pts.length - 1]!;
}

export interface Pose {
  at: Pt;
  /** Direction of travel in svg degrees, or null when standing still. */
  heading: number | null;
  /** False when Parallax had lost the robot: `at` is where it was last seen. */
  seen: boolean;
}

/** Where a robot was at time t, from its timed pieces; null before it was first seen. */
export function poseAt(pieces: Timed[], t: number): Pose | null {
  let lastSeen: Pt | null = null;
  for (const p of pieces) {
    const at = along(p.points, p.times, t);
    if (at) {
      // Heading over the next (or last) half second of the path.
      const ahead = along(p.points, p.times, Math.min(t + 0.5, p.times[p.times.length - 1]!));
      const behind = along(p.points, p.times, Math.max(t - 0.5, p.times[0]!));
      const a = behind ?? at;
      const b = ahead ?? at;
      const moved = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return { at, heading: moved > 0.05 ? (Math.atan2(-(b[1] - a[1]), b[0] - a[0]) * 180) / Math.PI : null, seen: true };
    }
    if (p.times[p.times.length - 1]! < t) lastSeen = p.points[p.points.length - 1]!;
  }
  return lastSeen ? { at: lastSeen, heading: null, seen: false } : null;
}

/** The part of each piece driven by time t (the last one cut at t). */
export function drivenBy(pieces: Timed[], t: number): Pt[][] {
  return pieces.flatMap((p) => {
    if (p.times[0]! > t) return [];
    const head = p.points.filter((_, i) => p.times[i]! <= t);
    const at = along(p.points, p.times, t);
    return [at ? [...head, at] : head];
  });
}

/** A robot on the field: a bumper-sized square in its colour, with the way it's driving. */
export function RobotMarker({ pose, W, color, name, size = 0.84 }: { pose: Pose; W: number; color: string; name?: string; size?: number }) {
  const [x, y] = pose.at;
  const h = size / 2;
  return (
    <g transform={`translate(${x.toFixed(3)} ${(W - y).toFixed(3)})`} opacity={pose.seen ? 1 : 0.4}>
      <rect x={-h} y={-h} width={size} height={size} rx={0.12} fill={color} stroke="var(--black)" strokeWidth={2} strokeDasharray={pose.seen ? undefined : "3 2"} vectorEffect="non-scaling-stroke" />
      {pose.heading !== null && (
        <path d={`M${h * 0.62},0 L${-h * 0.4},${h * 0.5} L${-h * 0.4},${-h * 0.5}Z`} transform={`rotate(${pose.heading.toFixed(1)})`} fill="var(--black)" opacity={0.75} />
      )}
      {name && (
        <text y={-h - 0.18} className="path-label" textAnchor="middle">
          {name}
        </text>
      )}
    </g>
  );
}

const SPEEDS = [1, 2, 4] as const;

export interface Replay {
  t: number;
  end: number;
  playing: boolean;
  speed: number;
  toggle: () => void;
  seek: (t: number) => void;
  setSpeed: (s: number) => void;
}

/** A clock that runs from 0 to `end` seconds in real time (times the speed) while playing. */
export function useReplay(end: number): Replay {
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const tRef = useRef(0);
  tRef.current = t;
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const next = Math.min(end, tRef.current + ((now - last) / 1000) * speed);
      last = now;
      tRef.current = next;
      setT(next);
      if (next >= end) setPlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, end]);
  const toggle = useCallback(() => {
    if (!playing && tRef.current >= end) {
      tRef.current = 0;
      setT(0);
    }
    setPlaying((p) => !p);
  }, [playing, end]);
  const seek = useCallback((v: number) => {
    tRef.current = v;
    setT(v);
  }, []);
  return { t, end, playing, speed, toggle, seek, setSpeed };
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Play/pause, a scrubber, the match clock and the speed. */
export function ReplayBar({ replay, autoS }: { replay: Replay; autoS?: number | null }) {
  const { t, end, playing, speed, toggle, seek, setSpeed } = replay;
  const phase = autoS != null ? (t < autoS ? "Auto" : "Teleop") : null;
  return (
    <div className="replay-bar">
      <button type="button" className="replay-play" onClick={toggle} aria-label={playing ? "Pause" : t >= end ? "Play again" : "Play"}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          {playing ? <path d="M6 5h4v14H6zM14 5h4v14h-4z" fill="currentColor" /> : <path d="M7 4.5v15l12.5-7.5z" fill="currentColor" />}
        </svg>
      </button>
      <input
        type="range"
        className="replay-scrub"
        min={0}
        max={end}
        step={0.1}
        value={t}
        onChange={(e) => seek(Number(e.target.value))}
        aria-label="Match time"
        aria-valuetext={`${clock(t)} of ${clock(end)}`}
        style={{ ["--pos" as string]: `${end > 0 ? (t / end) * 100 : 0}%` }}
      />
      <span className="replay-time tabular">
        {clock(t)} <span className="c-muted">/ {clock(end)}</span>
      </span>
      {phase && <span className={`replay-phase ${phase === "Auto" ? "auto" : ""}`}>{phase}</span>}
      <div className="seg" role="group" aria-label="Replay speed">
        {SPEEDS.map((s) => (
          <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)}>
            {s}×
          </button>
        ))}
      </div>
    </div>
  );
}
