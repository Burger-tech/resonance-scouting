import { noGpu, type AiInsights } from "../lib/teamdocs";
import type { ReportFeed } from "../lib/useReports";

export function insightsHint(feed: ReportFeed) {
  return !feed.settings?.aiInsights
    ? "AI insights are off in Settings."
    : noGpu(feed.settings.aiInsightsSetup)
      ? "AI insights appear after the first check of the active event. Choose it under Events."
      : "AI insights appear after the first analysis on your own GPU or RunPod. For RunPod, enable insights on the GPU page before pressing Start.";
}

export function InsightsCredit({ data }: { data: AiInsights }) {
  return (
    <div className="t-body-sm c-muted">
      {data.source === "llm" ? "AI-written — check it against the numbers." : "Computed baseline — no AI adjustments."}
      {" · "}{data.model} · Generated {new Date(data.generatedAt).toLocaleString()}
    </div>
  );
}
