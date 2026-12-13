import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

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
const M = { top: 14, right: 64, bottom: 30, left: 30 };
const MAX = 5;

/**
 * Auto and teleop ratings (1–5) per match as two lines on one 0–5 axis.
 * Crosshair + tooltip on hover and arrow keys; the match table on the same
 * page carries every value without hovering.
 */
export function RatingChart({ points, title }: { points: RatingPoint[]; title: string }) {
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

  const path = (get: (p: RatingPoint) => number | null) => {
    let d = "";
    let pen = false;
    points.forEach((p, i) => {
      const v = get(p);
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const getters = { auto: (p: RatingPoint) => p.auto, teleop: (p: RatingPoint) => p.teleop };

  // End labels only when the two line ends sit well apart; the legend covers the rest.
  const lastOf = (get: (p: RatingPoint) => number | null) => {
    for (let i = n - 1; i >= 0; i--) {
      const v = get(points[i]!);
      if (v !== null) return { i, v };
    }
    return null;
  };
  const ends = SERIES.map((s) => ({ s, end: lastOf(getters[s.id]) }));
  const endA = ends[0]!.end;
  const endT = ends[1]!.end;
  const showEndLabels = !!endA && !!endT && endA.i === endT.i && Math.abs(y(endA.v) - y(endT.v)) >= 14;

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
  const ttLeft = hover !== null ? (x(hover) + 180 > width ? x(hover) - 172 : x(hover) + 12) : 0;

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
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        {[0, 1, 2, 3, 4, 5].map((t) => (
          <g key={t}>
            <line x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} stroke="var(--line-soft)" strokeWidth={1} />
            <text x={M.left - 10} y={y(t)} dy="0.35em" textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {points.map((p, i) =>
          i % step === 0 || i === n - 1 ? (
            <text key={p.key} x={x(i)} y={H - 8} textAnchor="middle">
              {p.label}
            </text>
          ) : null,
        )}
        {hover !== null && (
          <line x1={x(hover)} x2={x(hover)} y1={M.top} y2={M.top + plotH} stroke="var(--muted)" strokeWidth={1} />
        )}
        {SERIES.map((s) => (
          <path
            key={s.id}
            d={path(getters[s.id])}
            fill="none"
            stroke={s.color}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
        {SERIES.map((s) =>
          points.map((p, i) => {
            const v = getters[s.id](p);
            if (v === null) return null;
            const active = hover === i;
            return (
              <circle
                key={`${s.id}-${p.key}`}
                cx={x(i)}
                cy={y(v)}
                r={active ? 5.5 : 4}
                fill={s.color}
                stroke="var(--card)"
                strokeWidth={2}
              />
            );
          }),
        )}
        {showEndLabels &&
          ends.map(({ s, end }) =>
            end ? (
              <text key={s.id} className="end-label" x={x(end.i) + 10} y={y(end.v)} dy="0.35em">
                {s.name}
              </text>
            ) : null,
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
                <span className="tt-value">{v ?? "—"}</span>
                <span className="tt-name">{s.name}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
