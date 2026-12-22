import type { Question } from "./events";
import type { MatchReport } from "./types";

export interface AnswerSummary {
  label: string;
  /** The headline: an average, a share of matches, the usual choice or the latest text. */
  value: string;
  /** What it rests on, in a few words. */
  detail: string;
}

const NUMERIC = new Set<Question["kind"]>(["number", "counter", "rating"]);

/**
 * One line per event question for a team's match reports, so custom answers
 * reach the team page and Compare instead of only the CSV. Questions removed
 * from the form still show while reports have answers for them.
 */
export function summarizeAnswers(reports: readonly MatchReport[], fields: readonly Question[]): AnswerSummary[] {
  const asked = fields.filter((q) => q.form === "match");
  const labels = new Set(asked.map((q) => q.label));
  const removed = [...new Set(reports.flatMap((r) => Object.keys(r.answers ?? {})))].filter((l) => !labels.has(l)).sort();
  const questions = [...asked, ...removed.map((label) => ({ label, kind: "text" as const, form: "match" as const }))];
  return questions.flatMap((q) => {
    const given = reports
      .map((r) => ({ r, a: r.answers?.[q.label]?.trim() ?? "" }))
      .filter((x) => x.a !== "");
    if (!given.length) return [];
    const of = `${given.length} ${given.length === 1 ? "match" : "matches"}`;
    if (NUMERIC.has(q.kind)) {
      const nums = given.map((x) => Number(x.a)).filter(Number.isFinite);
      if (!nums.length) return [];
      const avg = nums.reduce((s, n) => s + n, 0) / nums.length;
      return [{ label: q.label, value: avg.toFixed(1), detail: `average of ${nums.length} ${nums.length === 1 ? "match" : "matches"}, best ${Math.max(...nums)}` }];
    }
    if (q.kind === "check") {
      const yes = given.filter((x) => x.a === "Yes").length;
      return [{ label: q.label, value: `${Math.round((yes / given.length) * 100)}%`, detail: `yes in ${yes} of ${of}` }];
    }
    if (q.kind === "choice") {
      const counts = new Map<string, number>();
      for (const { a } of given) counts.set(a, (counts.get(a) ?? 0) + 1);
      const sorted = [...counts].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
      return [{ label: q.label, value: sorted[0]![0], detail: sorted.map(([c, n]) => `${c} ${n}`).join(", ") }];
    }
    const latest = [...given].sort((x, y) => y.r.timestamp - x.r.timestamp)[0]!;
    return [{ label: q.label, value: latest.a, detail: `latest of ${of}, M${latest.r.matchNumber}` }];
  });
}
