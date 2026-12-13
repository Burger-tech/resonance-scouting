import { useMemo, useState } from "react";
import { RecentReportRow, TeamBoardTable } from "../components/reports";
import {
  Card,
  Divider,
  PageHeading,
  PrimaryButton,
  SearchField,
  SecondaryButton,
  SectionHeading,
  StatStrip,
  StatusPill,
  TextAction,
} from "../components/ui";
import { href } from "../lib/router";
import type { DashboardSettings } from "../lib/settings";
import { distinctMatchCount, filterReports, formatReportTime, pluralize, processRobotStats } from "../lib/stats";
import type { ReportFeed } from "../lib/useReports";
import { useNow } from "../lib/useNow";
import { feedPill } from "./feedPill";

export function Overview({ feed, settings }: { feed: ReportFeed; settings: DashboardSettings }) {
  const [query, setQuery] = useState("");
  const now = useNow();
  const { reports, loaded } = feed;

  const filtered = useMemo(() => filterReports(reports, query), [reports, query]);
  const filteredStats = useMemo(() => processRobotStats(filtered), [filtered]);
  const allStats = useMemo(() => processRobotStats(reports), [reports]);
  const matchCount = useMemo(() => distinctMatchCount(reports), [reports]);
  const scouts = useMemo(() => new Set(reports.map((r) => r.scouterName)).size, [reports]);
  const recent = useMemo(() => [...filtered].sort((a, b) => b.timestamp - a.timestamp).slice(0, 6), [filtered]);
  const top = allStats[0];
  const pill = feedPill(feed.status);

  return (
    <div className="page">
      <SearchField
        value={query}
        onChange={setQuery}
        trailing={query.trim() ? pluralize(filtered.length, "matching report") : pluralize(reports.length, "synced report")}
      />

      <PageHeading
        title="Overview"
        subtitle={
          !loaded
            ? "Reading match reports from the stands database."
            : reports.length === 0
              ? "No reports in the database yet. They appear here as tablets sync."
              : query.trim()
                ? `${pluralize(filtered.length, "report")} matching "${query.trim()}".`
                : `${pluralize(matchCount, "match", "matches")} covered · ${pluralize(allStats.length, "team")} tracked · ${pluralize(scouts, "scout")} reporting.`
        }
        trailing={<StatusPill text={pill.text} color={pill.color} />}
      />

      <div className="split split-112-88">
        <Card>
          <SectionHeading
            title="Stands database"
            subtitle="Tablets sync their local reports here; this page follows the feed live."
            action={<StatusPill text={pill.text} color={pill.color} />}
          />
          <div style={{ marginTop: 12 }}>
            {feed.status === "demo" ? (
              <div className="kv">
                <span className="kv-label">Source</span>
                <span className="kv-value">Built-in sample data</span>
              </div>
            ) : (
              <>
                <div className="kv">
                  <span className="kv-label">Server</span>
                  <span className="kv-value">{settings.url || "Not set"}</span>
                </div>
                <div className="kv">
                  <span className="kv-label">Database</span>
                  <span className="kv-value">{settings.db || "Not set"}</span>
                </div>
              </>
            )}
            <div className="kv">
              <span className="kv-label">Last update</span>
              <span className="kv-value">{feed.lastSync ? formatReportTime(feed.lastSync, now) : "—"}</span>
            </div>
          </div>
          {feed.error && (
            <div className="t-body-sm c-warning" style={{ marginTop: 8 }}>
              {feed.error}
            </div>
          )}
          <div style={{ marginTop: 10 }}>
            <TextAction href="#/settings">Connection settings →</TextAction>
          </div>
        </Card>

        <Card>
          <SectionHeading title="Event" subtitle="Everything the scouting team has captured so far." />
          <div className="stack" style={{ marginTop: 14 }}>
            <PrimaryButton block href={href({ name: "teams" })}>
              Open team board
            </PrimaryButton>
            <SecondaryButton block href={href({ name: "matches" })}>
              Browse matches
            </SecondaryButton>
          </div>
          <div style={{ marginTop: 14 }}>
            <Divider />
          </div>
          <div style={{ marginTop: 4 }}>
            <StatStrip
              items={[
                { label: "Reports", value: String(reports.length), accent: "var(--accent)" },
                { label: "Teams", value: String(allStats.length) },
                { label: "Matches", value: String(matchCount) },
                { label: "Leader", value: top?.robotNumber ?? "—", accent: "var(--accent)" },
              ]}
            />
          </div>
        </Card>
      </div>

      <div className="split split-142-98">
        <Card flush>
          <div className="card-head">
            <div style={{ flex: 1, minWidth: 0 }}>
              <SectionHeading
                title="Team board"
                subtitle={
                  !loaded
                    ? "Reading reports."
                    : query.trim()
                      ? "Filtered rankings for this search."
                      : "Ranked by the composite score the tablets use."
                }
              />
            </div>
            <TextAction href={href({ name: "teams" })}>View all</TextAction>
          </div>
          <Divider />
          {filteredStats.length === 0 ? (
            <div className="empty-note">{loaded ? "No teams match this search." : "Loading reports."}</div>
          ) : (
            <TeamBoardTable stats={filteredStats.slice(0, 6)} compact />
          )}
        </Card>

        <Card flush>
          <div className="card-head">
            <div style={{ flex: 1, minWidth: 0 }}>
              <SectionHeading
                title="Recent captures"
                subtitle={!loaded ? "Reading reports." : query.trim() ? "Matching reports." : "Newest reports from every tablet."}
              />
            </div>
            <TextAction href={href({ name: "matches" })}>All</TextAction>
          </div>
          <Divider />
          {recent.length === 0 ? (
            <div className="empty-note">{loaded ? "No reports match this search." : "Loading reports."}</div>
          ) : (
            recent.map((r) => <RecentReportRow key={r.id} report={r} now={now} />)
          )}
        </Card>
      </div>
    </div>
  );
}
