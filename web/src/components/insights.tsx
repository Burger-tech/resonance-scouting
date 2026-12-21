import type { AiInsights } from "../lib/teamdocs";
import type { ReportFeed } from "../lib/useReports";

export function insightsHint(feed: ReportFeed) {
  return feed.settings?.aiInsights === false
    ? "AI insights are off in Settings."
    : "AI insights appear after the agent’s first run on your own GPU. They aren’t available on cloud GPUs yet.";
}

export function InsightsCredit({ data }: { data: AiInsights }) {
  return (
    <div className="t-body-sm c-muted">
      {data.source === "llm" ? "AI-written — check it against the numbers." : "Computed baseline — no AI adjustments."}
      {" · "}{data.model} · Generated {new Date(data.generatedAt).toLocaleString()}
    </div>
  );
}
