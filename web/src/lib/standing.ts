/** Where one team stands among the others at the event, for its page's comparison strips. */

export interface Mark {
  team: string;
  value: number;
  /** Place along the strip: 0 is the worst value here, 1 the best. */
  at: number;
}

export interface Standing {
  value: number;
  /** 1 = best; ties share the better place. */
  rank: number;
  of: number;
  /** Every team with a number, worst first. */
  marks: Mark[];
}

/** The team's place for one measure, or null when it has no number for it. */
export function standing(values: ReadonlyMap<string, number>, team: string, better: "high" | "low" = "high"): Standing | null {
  const value = values.get(team);
  if (value === undefined) return null;
  const all = [...values.values()];
  const min = Math.min(...all);
  const span = Math.max(...all) - min;
  const up = (v: number) => (span === 0 ? 0.5 : better === "high" ? (v - min) / span : 1 - (v - min) / span);
  const at = up(value);
  const marks = [...values].map(([t, v]) => ({ team: t, value: v, at: up(v) })).sort((a, b) => a.at - b.at || Number(a.team) - Number(b.team));
  return { value, rank: 1 + marks.filter((m) => m.at > at).length, of: marks.length, marks };
}

/** 1st, 2nd, 3rd, 4th, 11th, 21st. */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${teen ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
}
