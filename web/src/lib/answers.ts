import type { Question } from "./events";
import type { MatchReport } from "./types";

export interface AnswerSummary {
  label: string;
  /** The headline: a share of matches, the usual choice or the latest text. */
  value: string;
  /** What it rests on, in a few words. */
  detail: string;
}

/**
 * One line for each yes-or-no, choice and text question on the match form, for a
 * team's reports. Number, counter and rating questions are averaged by
 * answerAverages (lib/stats.ts). The tablet does the same (data/Answers.kt).
 */
/** Each match's answer once: the most common one among its scouts, the latest report breaking a tie. */
function perMatch(given: { r: MatchReport; a: string }[]) {
  const byMatch = new Map<string, { r: MatchReport; a: string }[]>();
  for (const x of given) {
    const key = (x.r.event ?? "") + "|" + x.r.matchNumber;
    byMatch.set(key, [...(byMatch.get(key) ?? []), x]);
  }
  return [...byMatch.values()].map((xs) => {
    const counts = new Map<string, number>();
    for (const { a } of xs) counts.set(a, (counts.get(a) ?? 0) + 1);
    const top = Math.max(...counts.values());
    return [...xs].sort((x, y) => y.r.timestamp - x.r.timestamp).find((x) => counts.get(x.a) === top)!;
  });
}

/** Untouched counters and checkboxes, saved as 0 and No so those matches still count. */
export function fillUntouched(answers: Record<string, string> | undefined, fields: readonly Question[] | undefined): Record<string, string> | undefined {
  const filled = { ...answers };
  for (const q of fields ?? []) {
    if (q.form !== "match" || filled[q.label]?.trim()) continue;
    if (q.kind === "counter") filled[q.label] = "0";
    else if (q.kind === "check") filled[q.label] = "No";
  }
  return Object.keys(filled).length ? filled : answers;
}

export function summarizeAnswers(reports: readonly MatchReport[], fields: readonly Question[]): AnswerSummary[] {
  return fields
    .filter((q) => q.form === "match" && (q.kind === "check" || q.kind === "choice" || q.kind === "text"))
    .flatMap((q) => {
      const given = perMatch(reports.map((r) => ({ r, a: r.answers?.[q.label]?.trim() ?? "" })).filter((x) => x.a !== ""));
      if (!given.length) return [];
      const of = `${given.length} ${given.length === 1 ? "match" : "matches"}`;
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
