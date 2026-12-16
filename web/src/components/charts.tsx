import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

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
 * One measure over a recent time window (the GPU page's small multiples).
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
