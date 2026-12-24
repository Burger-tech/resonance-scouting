import { problemsOf } from "../lib/scout";
import type { MatchReport } from "../lib/types";
import { Icon } from "./icons";
import { StatusPill } from "./ui";

export const SeriesKey = ({ series }: { series: "auto" | "teleop" }) => (
  <span className="swatch" style={{ background: `var(--series-${series})` }} aria-hidden="true" />
);

export function IssuePill({ report }: { report: MatchReport }) {
  const defense = report.defense || report.special === "Played Heavy Defense";
  const problems = problemsOf(report.special);
  if (!problems.length) return defense ? <StatusPill text="Heavy defense" /> : <span className="t-body-sm c-muted">Normal</span>;
  return (
    <>
      {problems.map((p) => (
        <StatusPill key={p} text={p} color="var(--warning)" icon={<Icon name="flag" size={12} />} />
      ))}
      {defense && <StatusPill text="Heavy defense" />}
    </>
  );
}
