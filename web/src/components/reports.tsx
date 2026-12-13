import { href } from "../lib/router";
import { formatAverage, formatReportTime, formatScore, isFlagged, pluralize } from "../lib/stats";
import type { MatchReport, RobotStats } from "../lib/types";
import { Card, StatusPill } from "./ui";

/** Team rankings table — LeaderboardTable / TeamBoardPanel in the app. */
export function TeamBoardTable({ stats, compact = false }: { stats: RobotStats[]; compact?: boolean }) {
  const cols = compact ? "cols-board-compact" : "cols-board";
  return (
    <div>
      <div className={`table-head ${cols}`}>
        <span>#</span>
        <span>Team</span>
        <span>Reports</span>
        <span>Auto</span>
        <span>Teleop</span>
        <span>Composite</span>
        {!compact && <span />}
      </div>
      {stats.map((s, i) => (
        <a key={s.robotNumber} className={`table-row ${cols}`} href={href({ name: "teams", team: s.robotNumber })}>
          <span className={`rank tabular ${compact ? "t-label-lg" : "t-title"} ${i === 0 ? "first" : ""}`}>
            {String(i + 1).padStart(2, "0")}
          </span>
          <span style={{ minWidth: 0 }}>
            <span className={`${compact ? "t-title" : "t-title-lg"} bold`}>{s.robotNumber}</span>
            <span className="row-sub t-body-sm c-muted">
              {pluralize(s.matches.length, "report")} · auto {formatAverage(s.avgAuto)} · teleop{" "}
              {formatAverage(s.avgTeleop)}
            </span>
          </span>
          <span className="hide-compact c-muted tabular">{s.matches.length}</span>
          <span className="hide-compact c-accent tabular">{formatAverage(s.avgAuto)}</span>
          <span className="hide-compact c-silver tabular">{formatAverage(s.avgTeleop)}</span>
          <span className="t-title bold tabular">{formatScore(s.totalPerformance)}</span>
          {!compact && <span className="chev">›</span>}
          {compact && <span className="chev row-sub">›</span>}
        </a>
      ))}
    </div>
  );
}

/** One line in the "Recent captures" feed. */
export function RecentReportRow({ report, now }: { report: MatchReport; now: number }) {
  const flagged = isFlagged(report);
  return (
    <a className="recent-row" href={href({ name: "matches", match: report.matchNumber })}>
      <div className="recent-main">
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <span className="t-title bold">{report.robotNumber}</span>
          <span className="t-label-sm c-muted">M{report.matchNumber}</span>
        </div>
        <div className="t-body-sm c-muted ellipsis" style={{ marginTop: 1 }}>
          Auto {report.autoPerformance} · Teleop {report.pointScoring} · {report.scouterName} ·{" "}
          {formatReportTime(report.timestamp, now)}
        </div>
      </div>
      <StatusPill
        text={flagged ? "Flagged" : "Normal"}
        color={flagged ? "var(--warning)" : "var(--success)"}
      />
    </a>
  );
}

/** Grouped Auto / Teleop bars per match, 0–5 scale — PerformanceChart in Stats.kt. */
export function PerformanceChart({ matches }: { matches: MatchReport[] }) {
  const h = (v: string) => `${(Math.min(5, Math.max(0, Number.parseFloat(v) || 0)) / 5) * 116}px`;
  return (
    <Card>
      <div className="legend">
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: "var(--accent)" }} />
          Auto
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: "var(--silver)" }} />
          Teleop
        </span>
      </div>
      <div className="chart" role="img" aria-label="Auto and teleop rating per match">
        {matches.map((m) => (
          <div className="chart-col" key={m.id}>
            <div className="chart-bars">
              <div
                className="chart-bar"
                style={{ height: h(m.autoPerformance), background: "var(--accent)" }}
                title={`M${m.matchNumber} auto ${m.autoPerformance}`}
              />
              <div
                className="chart-bar"
                style={{ height: h(m.pointScoring), background: "var(--silver)" }}
                title={`M${m.matchNumber} teleop ${m.pointScoring}`}
              />
            </div>
            <div className="chart-x">M{m.matchNumber}</div>
          </div>
        ))}
      </div>
    </Card>
  );
}

/**
 * Report table. On a team page the first column is the match; on a match page
 * it is the robot, and the scout column is shown.
 */
export function ReportTable({ reports, by }: { reports: MatchReport[]; by: "match" | "robot" }) {
  const cols = by === "robot" ? "cols-history-team" : "cols-history";
  return (
    <Card flush>
      <div className={`table-head ${cols}`}>
        <span>{by === "robot" ? "Team" : "Match"}</span>
        <span>Auto</span>
        <span>Teleop</span>
        <span>Status</span>
        {by === "robot" && <span>Scout</span>}
        <span>Notes</span>
      </div>
      {reports.map((r) => {
        const flagged = isFlagged(r);
        return (
          <a
            key={r.id}
            className={`table-row ${cols}`}
            style={{ paddingTop: 10, paddingBottom: 10 }}
            href={
              by === "robot" ? href({ name: "teams", team: r.robotNumber }) : href({ name: "matches", match: r.matchNumber })
            }
          >
            <span className={`c-silver ${by === "robot" ? "t-title bold" : ""}`} style={{ fontWeight: 600 }}>
              {by === "robot" ? r.robotNumber : `M${r.matchNumber}`}
            </span>
            <span className="hide-compact c-accent tabular">{r.autoPerformance}</span>
            <span className="hide-compact c-silver tabular">{r.pointScoring}</span>
            <span className={`hide-compact t-body-sm ellipsis ${flagged ? "c-warning" : "c-muted"}`}>{r.special}</span>
            {by === "robot" && <span className="hide-compact t-body-sm c-muted ellipsis">{r.scouterName}</span>}
            <span className="hide-compact t-body-sm c-muted ellipsis" title={r.text}>
              {r.text || "—"}
            </span>
            <span className="row-sub t-body-sm c-muted" style={{ minWidth: 0 }}>
              <span className="c-accent">Auto {r.autoPerformance}</span> · <span className="c-silver">Teleop {r.pointScoring}</span>
              {flagged && <span className="c-warning"> · {r.special}</span>}
              {r.text && <span> · {r.text}</span>}
            </span>
          </a>
        );
      })}
    </Card>
  );
}
