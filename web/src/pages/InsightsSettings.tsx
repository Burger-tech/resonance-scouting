import { InsightsSetup, type InsightsProps } from "../components/InsightsSetup";
import { VideoEngineCard } from "../components/videoEngine";
import { Card, PageHeading, SecondaryButton, StatusPill } from "../components/ui";
import { gpuSource, ownVideoWithAccount } from "../lib/teamdocs";
import type { TeamSettings } from "../lib/types";
import { useNow } from "../lib/useNow";
import type { RunnerControl } from "./Gpu";

function sourceLabel(settings: TeamSettings | null) {
  if (settings?.aiInsightsSetup === "api") return "Claude or OpenAI API key";
  if (ownVideoWithAccount(settings)) return "Your own GPU for video · ChatGPT or Claude account";
  if (settings?.aiInsightsSetup === "account") return "ChatGPT or Claude on a computer";
  if (settings?.aiInsightsSetup === "hybrid" && gpuSource(settings) === "cloud") return "RunPod video · Local AI insights";
  return gpuSource(settings) === "own" ? "Your own computer" : "RunPod";
}

type SettingsProps = Omit<InsightsProps, "onNext" | "initial" | "hosted"> & {
  hosted?: NonNullable<InsightsProps["hosted"]> & { admin: boolean };
  control?: RunnerControl;
};

export function InsightsSettings({ feed, hosted, local, onSave, onSaveSource, control }: SettingsProps) {
  const now = useNow(5000);
  const settings = feed.settings;
  const member = hosted?.admin === false;
  return (
    <div className="page narrow">
      <PageHeading
        title="AI insights"
        subtitle="Set up Parallax and choose how your team generates rankings and alliance picks."
        trailing={
          <SecondaryButton small href="#/ai">
            AI page →
          </SecondaryButton>
        }
      />
      {!hosted && !local ? (
        <Card>
          Sign in or connect a database in{" "}
          <a className="text-link" href="#/settings">
            Settings
          </a>{" "}
          to manage AI insights.
        </Card>
      ) : member || !onSave ? (
        <Card title={sourceLabel(settings)} action={<StatusPill text={settings?.aiInsights ? "On" : "Off"} />}>
          <div className="card-body t-body-sm">
            {member ? "A team admin can change this." : "Connect to the live team database to manage AI insights."}
          </div>
        </Card>
      ) : (
        <div className="stack" style={{ gap: 14 }}>
          <VideoEngineCard feed={feed} control={control} now={now} />
          <InsightsSetup feed={feed} hosted={hosted} local={local} onSave={onSave} onSaveSource={onSaveSource} />
        </div>
      )}
    </div>
  );
}
