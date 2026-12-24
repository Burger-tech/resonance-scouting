/** "38 s", "4 min", "2 h 14 min". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

export const ago = (t: number, now: number) => (now - t < 5_000 ? "just now" : `${duration(now - t)} ago`);
