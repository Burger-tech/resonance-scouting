import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { TeamPoint } from "../lib/overview";

export interface RatingPoint {
  key: string;
  /** Short x label, e.g. "M12". */
  label: string;
  auto: number | null;
  teleop: number | null;
  /** Extra tooltip line, e.g. the scout's name. */
  meta?: string;
}

const SERIES = [
  { id: "auto", name: "Auto", color: "var(--series-auto)" },
  { id: "teleop", name: "Teleop", color: "var(--series-teleop)" },
] as const;

const H = 230;
const M = { top: 12, right: 20, bottom: 32, left: 24 };
const MAX = 5;

/**
 * Auto and teleop ratings (1–5) per match as two lines on one 0–5 axis.
 * Crosshair + tooltip on hover and arrow keys; the match table on the same
 * page carries every value without hovering.
 */
export function RatingChart({ points, title }: { points: RatingPoint[]; title: string }) {
  const gradient = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = points.length;
  const plotW = Math.max(40, width - M.left - M.right);
  const plotH = H - M.top - M.bottom;
  const x = (i: number) => (n <= 1 ? M.left + plotW / 2 : M.left + (i * plotW) / (n - 1));
  const y = (v: number) => M.top + plotH - (Math.max(0, Math.min(MAX, v)) / MAX) * plotH;

  const path = (get: (p: RatingPoint) => number | null, area = false) => {
    let d = "";
    let pen = false;
    const baseline = (i: number) => `${x(i).toFixed(1)},${y(0)}`;
    points.forEach((p, i) => {
      const v = get(p);
      if (v === null) {
        if (area && pen) d += `L${baseline(i - 1)}Z`;
        pen = false;
        return;
      }
      if (area && !pen) {
        d += `M${baseline(i)}`;
        pen = true;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    if (area && pen) d += `L${baseline(n - 1)}Z`;
    return d;
  };
  const getters = { auto: (p: RatingPoint) => p.auto, teleop: (p: RatingPoint) => p.teleop };

  const step = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotW / 46))));

  const nearest = (clientX: number, rect: DOMRect) => {
    const px = clientX - rect.left;
    if (n <= 1) return 0;
    const i = Math.round(((px - M.left) / plotW) * (n - 1));
    return Math.max(0, Math.min(n - 1, i));
  };

  const onMove = (e: PointerEvent<SVGSVGElement>) => setHover(nearest(e.clientX, e.currentTarget.getBoundingClientRect()));
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      setHover((h) => {
        const cur = h ?? (e.key === "ArrowRight" ? -1 : n);
        return Math.max(0, Math.min(n - 1, cur + (e.key === "ArrowRight" ? 1 : -1)));
      });
    } else if (e.key === "Escape") setHover(null);
  };

  const hp = hover !== null ? points[hover] : undefined;
  const ttLeft = hover === null ? 0 : Math.max(0, x(hover) + 180 > width ? x(hover) - 172 : x(hover) + 12);

  return (
    <div className="chart-card" ref={wrapRef}>
      <div className="legend" style={{ marginBottom: 10 }}>
        {SERIES.map((s) => (
          <span className="legend-item" key={s.id}>
            <span className="legend-key" style={{ background: s.color }} />
            {s.name}
          </span>
        ))}
      </div>
      <svg
        className="chart-svg"
        width={width}
        height={H}
        role="img"
        aria-label={`${title}. Use left and right arrow keys to read each match.`}
        tabIndex={0}
        onPointerDown={onMove}
        onPointerMove={onMove}
        onPointerLeave={(e) => {
          if (e.pointerType !== "touch") setHover(null);
        }}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        {[0, 1, 2, 3, 4, 5].map((t) => (
          <g key={t}>
            <line x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} strokeDasharray={t ? "4 4" : undefined} />
            <text x={M.left - 10} y={y(t)} dy="0.35em" textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {points.map((p, i) =>
          (i % step === 0 && n - 1 - i >= step) || i === n - 1 ? (
            <text key={p.key} x={x(i)} y={H - 8} textAnchor="middle">
              {p.label}
            </text>
          ) : null,
        )}
        {SERIES.map((s) => (
          <g key={s.id}>
            <defs>
              <linearGradient id={`${gradient}-${s.id}`} x1="0" y1="0" x2="0" y2="1">
                <stop stopColor={s.color} stopOpacity=".22" />
                <stop offset="1" stopColor={s.color} stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={path(getters[s.id], true)} fill={`url(#${gradient}-${s.id})`} />
          </g>
        ))}
        {hover !== null && (
          <line x1={x(hover)} x2={x(hover)} y1={M.top} y2={M.top + plotH} stroke="var(--muted)" strokeWidth={1} />
        )}
        {SERIES.map((s) => (
          <path
            key={s.id}
            d={path(getters[s.id])}
            fill="none"
            stroke={s.color}
            strokeWidth={2.5}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
        {SERIES.map((s) =>
          points.map((p, i) => {
            const v = getters[s.id](p);
            if (v === null) return null;
            const active = hover === i;
            if (!active && n > plotW / 10 && points[i - 1]?.[s.id] != null && points[i + 1]?.[s.id] != null) return null;
            return (
              <circle
                key={`${s.id}-${p.key}`}
                cx={x(i)}
                cy={y(v)}
                r={active ? 5.5 : 3.8}
                fill={s.color}
                stroke="var(--card)"
                strokeWidth={1.5}
              />
            );
          }),
        )}
      </svg>
      {hp && (
        <div className="chart-tooltip" style={{ left: ttLeft, top: 34 }} aria-live="polite">
          <div className="t-label">{hp.label}</div>
          {hp.meta && <div className="t-body-sm c-muted">{hp.meta}</div>}
          {SERIES.map((s) => {
            const v = getters[s.id](hp);
            return (
              <div className="tt-row" key={s.id}>
                <span className="legend-key" style={{ background: s.color }} />
                <span className="tt-value">{v === null ? "—" : Number(v.toFixed(2))}</span>
                <span className="tt-name">{s.name}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export interface TimePoint {
  /** Epoch ms. */
  t: number;
  v: number | null;
}

const TH = 150;
const TM = { top: 10, right: 14, bottom: 24, left: 42 };

/** A clean axis maximum: 1, 2 or 5 × a power of ten at or above `v`. */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 2.5, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

/**
 * One measure over a recent time window (the AI page's small multiples).
 * A 2px line with a 10% wash, the latest reading marked, and a crosshair +
 * tooltip on hover or ← → keys. Gaps in the readings break the line.
 */
export function TimeChart({
  title,
  points,
  start,
  end,
  format,
  max,
  color = "var(--series-auto)",
  gapMs = 60_000,
  endLabel = "now",
}: {
  title: string;
  points: TimePoint[];
  start: number;
  end: number;
  format: (v: number) => string;
  /** Fixed axis maximum (e.g. 100 for percentages); otherwise fitted to the data. */
  max?: number;
  color?: string;
  gapMs?: number;
  /** Label for the right edge: "now" while live, a clock time once the source has gone quiet. */
  endLabel?: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const data = points.filter((p) => p.t >= start && p.t <= end);
  const values = data.map((p) => p.v).filter((v): v is number => v !== null);
  const yMax = max ?? niceMax(Math.max(...values, 0) * 1.1);
  const plotW = Math.max(40, width - TM.left - TM.right);
  const plotH = TH - TM.top - TM.bottom;
  const x = (t: number) => TM.left + ((t - start) / Math.max(1, end - start)) * plotW;
  const y = (v: number) => TM.top + plotH - (Math.max(0, Math.min(yMax, v)) / yMax) * plotH;

  // Line and wash, broken wherever a reading is missing or the agent went quiet.
  let line = "";
  let area = "";
  let run: TimePoint[] = [];
  const flush = () => {
    if (run.length === 0) return;
    line += run.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v!).toFixed(1)}`).join("");
    const base = y(0).toFixed(1);
    area +=
      `M${x(run[0]!.t).toFixed(1)},${base}` +
      run.map((p) => `L${x(p.t).toFixed(1)},${y(p.v!).toFixed(1)}`).join("") +
      `L${x(run[run.length - 1]!.t).toFixed(1)},${base}Z`;
    run = [];
  };
  data.forEach((p, i) => {
    const prev = data[i - 1];
    if (p.v === null || (prev && p.t - prev.t > gapMs)) flush();
    if (p.v !== null) run.push(p);
  });
  flush();

  const lastIdx = (() => {
    for (let i = data.length - 1; i >= 0; i--) if (data[i]!.v !== null) return i;
    return -1;
  })();

  const nearest = (clientX: number, rect: DOMRect) => {
    if (data.length === 0) return null;
    const t = start + ((clientX - rect.left - TM.left) / plotW) * (end - start);
    let best = 0;
    data.forEach((p, i) => {
      if (Math.abs(p.t - t) < Math.abs(data[best]!.t - t)) best = i;
    });
    return best;
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      setHover((h) => {
        const cur = h ?? (e.key === "ArrowRight" ? -1 : data.length);
        return data.length ? Math.max(0, Math.min(data.length - 1, cur + (e.key === "ArrowRight" ? 1 : -1))) : null;
      });
    } else if (e.key === "Escape") setHover(null);
  };

  const minutes = Math.round((end - start) / 60_000);
  const ticks = [0, 1 / 3, 2 / 3, 1].map((f) => ({
    t: start + f * (end - start),
    label: f === 1 ? endLabel : `−${Math.round(minutes * (1 - f))} min`,
  }));
  const hp = hover !== null ? data[hover] : undefined;
  const ttLeft = hp ? (x(hp.t) + 120 > width ? x(hp.t) - 122 : x(hp.t) + 10) : 0;
  const clock = (t: number) =>
    new Date(t).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    });

  return (
    <div className="chart-card" ref={wrapRef}>
      <svg
        className="chart-svg"
        width={width}
        height={TH}
        role="img"
        aria-label={`${title}. Use left and right arrow keys to read each reading.`}
        tabIndex={0}
        onPointerMove={(e) => setHover(nearest(e.clientX, e.currentTarget.getBoundingClientRect()))}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={TM.left} x2={TM.left + plotW} y1={y(yMax * f)} y2={y(yMax * f)} stroke="var(--line)" strokeWidth={1} />
            <text x={TM.left - 8} y={y(yMax * f) + 4} textAnchor="end">
              {format(yMax * f)}
            </text>
          </g>
        ))}
        {ticks.map((tk, i) => (
          <text key={tk.label} x={x(tk.t)} y={TH - 6} textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>
            {tk.label}
          </text>
        ))}
        <path d={area} fill={color} opacity={0.1} />
        <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {lastIdx >= 0 && <circle cx={x(data[lastIdx]!.t)} cy={y(data[lastIdx]!.v!)} r={4} fill={color} stroke="var(--card)" strokeWidth={2} />}
        {hp && (
          <g pointerEvents="none">
            <line x1={x(hp.t)} x2={x(hp.t)} y1={TM.top} y2={TM.top + plotH} stroke="var(--muted)" strokeWidth={1} />
            {hp.v !== null && <circle cx={x(hp.t)} cy={y(hp.v)} r={4} fill={color} stroke="var(--card)" strokeWidth={2} />}
          </g>
        )}
      </svg>
      {hp && (
        <div className="chart-tooltip" style={{ left: ttLeft, top: 8, minWidth: 110 }} aria-live="polite">
          <div className="tt-value">{hp.v === null ? "—" : format(hp.v)}</div>
          <div className="tt-name" style={{ marginTop: 2 }}>
            {clock(hp.t)}
          </div>
        </div>
      )}
    </div>
  );
}

/** The scatter's least height; it grows into whatever room its card has. */
const SH = 330;
const SM = { top: 30, right: 20, bottom: 44, left: 38 };

/** Round axis steps covering [lo, hi], about `count` of them. */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  const step = niceMax((hi - lo || 1) / count);
  const out: number[] = [];
  for (let i = Math.floor(lo / step); i <= Math.ceil(hi / step); i++) out.push(Number((i * step).toFixed(6)));
  return out;
}

/** Every tick with as many decimals as the finest one needs, so a gridline is never labelled with a rounded value. */
export function tickLabel(ticks: number[]): (v: number) => string {
  const places = Math.max(0, ...ticks.map((t) => (String(t).split(".")[1] ?? "").length));
  return (v) => v.toFixed(places);
}

type Box = [x0: number, y0: number, x1: number, y1: number];
const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/**
 * Every team as a dot, one measure against another, with a trend line when
 * there is one. The nearest dot answers the pointer; ← → step through the
 * teams and Enter opens one. The team board lists the same numbers.
 */
export function TeamScatter({
  title,
  points,
  own,
  labelled,
  line,
  lineLabel,
  x: xAxis,
  y: yAxis,
  onOpen,
}: {
  title: string;
  points: TeamPoint[];
  own?: string;
  /** Teams named on the chart, most important first; ones with no room are left to the tooltip. */
  labelled: string[];
  line?: ((x: number) => number) | null;
  lineLabel?: string;
  x: { label: string; format: (v: number) => string };
  y: { label: string; format: (v: number) => string };
  onOpen: (team: string) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 640, height: SH });
  const [hover, setHover] = useState<number | null>(null);
  // A tap shows the numbers first, and a second tap opens the team.
  const armed = useRef(false);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = (w: number, h: number) => setSize({ width: w, height: Math.max(SH, Math.floor(h)) });
    measure(el.clientWidth, el.clientHeight);
    const ro = new ResizeObserver(([entry]) => entry && measure(entry.contentRect.width, entry.contentRect.height));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const data = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const xs = data.map((p) => p.x);
  const ys = data.map((p) => p.y);
  const xTicks = niceTicks(Math.min(...xs), Math.max(...xs), width < 480 ? 4 : 7);
  const yTicks = niceTicks(Math.min(...ys), Math.max(...ys), height > 420 ? 6 : 4);
  const [x0, x1] = [xTicks[0]!, xTicks.at(-1)!];
  const [y0, y1] = [yTicks[0]!, yTicks.at(-1)!];
  const plotW = Math.max(40, width - SM.left - SM.right);
  const plotH = height - SM.top - SM.bottom;
  const x = (v: number) => SM.left + ((v - x0) / (x1 - x0 || 1)) * plotW;
  const y = (v: number) => SM.top + plotH - ((v - y0) / (y1 - y0 || 1)) * plotH;

  // Name a dot on whichever side is clear of other dots and names.
  const taken: Box[] = data.map((p) => [x(p.x) - 5, y(p.y) - 5, x(p.x) + 5, y(p.y) + 5]);
  const names = [...new Set(own ? [own, ...labelled] : labelled)].flatMap((team) => {
    const p = data.find((d) => d.team === team);
    if (!p) return [];
    const w = team.length * 7.5;
    const [cx, cy] = [x(p.x), y(p.y)];
    const spots = [
      { at: cx + 9, y: cy + 4, anchor: "start" as const, box: [cx + 7, cy - 7, cx + 11 + w, cy + 7] as Box },
      { at: cx - 9, y: cy + 4, anchor: "end" as const, box: [cx - 11 - w, cy - 7, cx - 7, cy + 7] as Box },
      { at: cx, y: cy - 10, anchor: "middle" as const, box: [cx - w / 2, cy - 21, cx + w / 2, cy - 7] as Box },
      { at: cx, y: cy + 19, anchor: "middle" as const, box: [cx - w / 2, cy + 7, cx + w / 2, cy + 21] as Box },
    ];
    const inside = (b: Box) => b[0] >= SM.left && b[2] <= width && b[1] >= 0 && b[3] <= SM.top + plotH;
    const clashes = (b: Box) => taken.filter((t) => overlaps(t, b)).length;
    const open = spots.filter((s) => inside(s.box)).sort((a, b) => clashes(a.box) - clashes(b.box))[0];
    // Your own team is always named, even in a crowd.
    const spot = open && (team === own || !clashes(open.box)) ? open : undefined;
    if (!spot) return [];
    taken.push(spot.box);
    return [{ team, ...spot }];
  });

  // Your own team and the named ones go on top, so another dot never hides them.
  const named = (p: TeamPoint) => names.some((n) => n.team === p.team);
  const layer = (i: number) => (i === hover ? 3 : data[i]!.team === own ? 2 : named(data[i]!) ? 1 : 0);
  const drawn = data.map((_, i) => i).sort((a, b) => layer(a) - layer(b));

  const nearest = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    // The presentation view zooms the page, so the box can be larger than the drawing.
    const scale = rect.width / width || 1;
    const [px, py] = [(e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale];
    let best: number | null = null;
    let gap = 60 ** 2;
    data.forEach((p, i) => {
      const d = (x(p.x) - px) ** 2 + (y(p.y) - py) ** 2;
      if (d < gap) [best, gap] = [i, d];
    });
    return best;
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      const step = e.key === "ArrowRight" ? 1 : -1;
      setHover((h) => Math.max(0, Math.min(data.length - 1, (h ?? (step > 0 ? -1 : data.length)) + step)));
    } else if (e.key === "Enter" && hover !== null) onOpen(data[hover]!.team);
    else if (e.key === "Escape") setHover(null);
  };

  const hp = hover !== null ? data[hover] : undefined;
  // Dots can sit on top of each other, and only one of them answers the pointer.
  const under = hp ? data.filter((p) => p !== hp && Math.hypot(x(p.x) - x(hp.x), y(p.y) - y(hp.y)) < 4).map((p) => p.team) : [];
  // The line, cut off where it leaves the plot.
  const slope = line ? (line(x1) - line(x0)) / (x1 - x0 || 1) : 0;
  const from = line && slope > 0 ? Math.max(x0, x0 + (y0 - line(x0)) / slope) : 0;
  const to = line && slope > 0 ? Math.min(x1, x0 + (y1 - line(x0)) / slope) : 0;

  return (
    <div className="chart-card scatter-box" ref={wrapRef}>
      <svg
        className={`chart-svg scatter ${hp ? "pointing" : ""}`}
        width={width}
        height={height}
        role="img"
        aria-label={`${title}. Use left and right arrow keys to read each team, and Enter to open it.`}
        tabIndex={0}
        onPointerDown={(e) => {
          const i = nearest(e);
          armed.current = e.pointerType !== "touch" || (i !== null && i === hover);
          setHover(i);
        }}
        onPointerMove={(e) => e.pointerType !== "touch" && setHover(nearest(e))}
        onPointerLeave={(e) => e.pointerType !== "touch" && setHover(null)}
        onClick={() => armed.current && hp && onOpen(hp.team)}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={SM.left} x2={SM.left + plotW} y1={y(t)} y2={y(t)} stroke="var(--line-soft)" strokeWidth={1} />
            <text x={SM.left - 10} y={y(t)} dy="0.35em" textAnchor="end">
              {tickLabel(yTicks)(t)}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <text key={t} x={x(t)} y={SM.top + plotH + 18} textAnchor="middle">
            {tickLabel(xTicks)(t)}
          </text>
        ))}
        <text x={SM.left + plotW} y={height - 6} textAnchor="end" className="axis-name">
          {xAxis.label}
        </text>
        <text x={0} y={12} className="axis-name">
          {yAxis.label}
        </text>
        {line && to > from && (
          <>
            <line x1={x(from)} y1={y(line(from))} x2={x(to)} y2={y(line(to))} stroke="var(--muted)" strokeWidth={1.5} strokeDasharray="6 4" />
            {/* Named in the corner: along the line it would run into dots. */}
            <line x1={width - 24} y1={8} x2={width} y2={8} stroke="var(--muted)" strokeWidth={1.5} strokeDasharray="6 3" />
            <text x={width - 32} y={12} textAnchor="end" className="axis-name">
              {lineLabel}
            </text>
          </>
        )}
        {drawn.map((i) => {
          const p = data[i]!;
          return (
            <circle
              key={p.team}
              cx={x(p.x)}
              cy={y(p.y)}
              r={hover === i ? 7 : p.team === own ? 6 : 4.5}
              fill={p.team === own ? "var(--accent)" : named(p) || hover === i ? "var(--text)" : "var(--dot)"}
              stroke="var(--card)"
              strokeWidth={2}
            />
          );
        })}
        {names.map((n) => (
          <text key={n.team} x={n.at} y={n.y} textAnchor={n.anchor} className="dot-name">
            {n.team}
          </text>
        ))}
      </svg>
      {hp && (
        <div
          className="chart-tooltip"
          style={{ left: Math.max(0, x(hp.x) + 200 > width ? x(hp.x) - 186 : x(hp.x) + 14), top: Math.max(0, Math.min(height - 130, y(hp.y) - 40)) }}
          aria-live="polite"
        >
          <div className="t-label-lg">{hp.team}</div>
          {hp.name && <div className="t-body-sm c-muted">{hp.name}</div>}
          {[
            [yAxis.label, yAxis.format(hp.y)],
            [xAxis.label, xAxis.format(hp.x)],
          ].map(([name, value]) => (
            <div className="tt-row" key={name}>
              <span className="tt-value">{value}</span>
              <span className="tt-name">{name}</span>
            </div>
          ))}
          {under.length > 0 && <div className="t-body-sm c-muted">Same spot: {under.join(", ")}</div>}
        </div>
      )}
    </div>
  );
}
