import { Icon } from "../components/icons";
import { InsightsSetup, type InsightsProps } from "../components/InsightsSetup";
import { Card, PageHeading, SecondaryButton, SectionHeading, StatusPill } from "../components/ui";
import { href } from "../lib/router";
import { gpuSource } from "../lib/teamdocs";
import type { TeamSettings } from "../lib/types";

function sourceLabel(settings: TeamSettings | null) {
  if (settings?.aiInsightsSetup === "api") return "Claude or OpenAI API key";
  if (settings?.aiInsightsSetup === "account") return "ChatGPT or Claude on a computer";
  if (settings?.aiInsightsSetup === "hybrid" && gpuSource(settings) === "cloud") return "RunPod video · Local AI insights";
  return gpuSource(settings) === "own" ? "Your own computer" : "RunPod";
}

/** Keep the main Settings page short. All mutations live on the detail page. */
export function InsightsLink({ settings, admin }: { settings: TeamSettings | null; admin: boolean }) {
  const enabled = settings?.aiInsights;
  const hasSetup = enabled || settings?.aiInsightsSetup || settings?.gpuSourceAt || settings?.gpuSource === "own";
  return (
    <Card>
      <SectionHeading
        title="AI insights"
        subtitle={
          hasSetup
            ? `${sourceLabel(settings)} · Rankings and pick suggestions ${enabled ? "on" : "off"}`
            : "Connect a ChatGPT or Claude account, an API key or a GPU, and set up rankings and pick suggestions."
        }
        action={
          <SecondaryButton small href={href({ name: "settings", page: "ai-insights" })}>
            {!admin ? "View AI insights" : hasSetup ? "Manage AI insights" : "Set up AI insights"}
          </SecondaryButton>
        }
      />
    </Card>
  );
}

type SettingsProps = Omit<InsightsProps, "onNext" | "initial" | "hosted"> & {
  hosted?: NonNullable<InsightsProps["hosted"]> & { admin: boolean };
};

export function InsightsSettings({ feed, hosted, local, onSave, onSaveSource }: SettingsProps) {
  const settings = feed.settings;
  const member = hosted?.admin === false;
  return (
    <div className="page narrow">
      <PageHeading
        title="AI insights"
        crumbs={
          <>
            <a href={href({ name: "settings" })}>Settings</a>
            <Icon name="chevronRight" size={14} />
            <span>AI insights</span>
          </>
        }
        subtitle="Set up Parallax and choose how your team generates rankings and alliance picks."
        trailing={
          <SecondaryButton small href="#/gpu">
            GPU page →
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
        <InsightsSetup feed={feed} hosted={hosted} local={local} onSave={onSave} onSaveSource={onSaveSource} />
      )}
    </div>
  );
}
