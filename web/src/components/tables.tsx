import { navigate } from "../lib/router";
import { formatReportTime } from "../lib/stats";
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

/**
 * Report rows. `lead` picks the first column: the match (on a team page) or
 * the team (on a match page). Rows open the other entity.
 */
export function ReportsTable({
  reports,
  lead,
  fresh,
  now,
}: {
  reports: MatchReport[];
  lead: "match" | "team";
  fresh?: Set<string>;
  now?: number;
}) {
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            <th>{lead === "match" ? "Match" : "Team"}</th>
            <th className="num">
              <SeriesKey series="auto" />
              Auto
            </th>
            <th className="num">
              <SeriesKey series="teleop" />
              Teleop
            </th>
            <th>Status</th>
            <th className="hide-sm">Scout</th>
            <th className="hide-sm">Notes</th>
            {now !== undefined && <th className="hide-sm num">When</th>}
          </tr>
        </thead>
        <tbody>
          {reports.map((r) => (
            <tr
              key={r.id}
              className={`clickable ${fresh?.has(r.id) ? "fresh" : ""}`}
              onClick={() =>
                navigate(lead === "match" ? { name: "matches", match: r.matchNumber } : { name: "teams", team: r.robotNumber })
              }
            >
              <td>
                <a
                  className="t-label-lg"
                  href={lead === "match" ? `#/matches/${encodeURIComponent(r.matchNumber)}` : `#/teams/${encodeURIComponent(r.robotNumber)}`}
                  onClick={(e) => e.stopPropagation()}
                >
                  {lead === "match" ? `M${r.matchNumber}` : r.robotNumber}
                </a>
              </td>
              <td className="num">{r.autoPerformance}</td>
              <td className="num">{r.pointScoring}</td>
              <td>
                <IssuePill report={r} />
              </td>
              <td className="hide-sm c-silver">{r.scouterName}</td>
              <td className="hide-sm c-muted" style={{ maxWidth: 320 }}>
                <div className="ellipsis" title={r.text}>
                  {[r.text,...Object.entries(r.answers??{}).map(([k,v])=>k+" · "+v)].filter(Boolean).join(" / ")||"—"}
                </div>
              </td>
              {now !== undefined && <td className="hide-sm num c-muted">{formatReportTime(r.timestamp, now)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
