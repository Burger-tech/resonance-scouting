import type { IconName } from "../components/icons";
import type { SettingsPage } from "./router";

export interface SettingsLink {
  page: SettingsPage;
  label: string;
  /** What's on the page, for Ctrl/⌘K search. */
  detail: string;
  icon: IconName;
}

export interface SettingsGroup {
  title: string;
  links: SettingsLink[];
}

export interface SettingsContext {
  hosted: boolean;
  /** Hosted: a team admin. */
  admin: boolean;
  /** Self-hosted: reading a real database rather than demo data. */
  connected: boolean;
}

const scouting: SettingsLink[] = [
  { page: "match-scouting", label: "Match scouting", detail: "People, AI or both", icon: "edit" },
  { page: "ai-insights", label: "AI insights", detail: "Parallax, RunPod, installer and keys", icon: "spark" },
  { page: "blue-alliance", label: "The Blue Alliance", detail: "API key for official scores, OPR and rankings", icon: "trophy" },
];
const offline: SettingsLink = { page: "offline", label: "Works offline", detail: "Scouting without a connection", icon: "wifi" };

/** The Settings sidebar: only the pages this person can use, in order. The first one is what #/settings opens. */
export function settingsGroups({ hosted, admin, connected }: SettingsContext): SettingsGroup[] {
  if (hosted) {
    return [
      {
        title: "Team",
        links: [
          { page: "team", label: "Team details", detail: "Name, role, database and setup guide", icon: "flagged" },
          { page: "members", label: "Members", detail: "Join requests, roles and invites", icon: "teams" },
          ...(admin ? [{ page: "alerts", label: "Alerts", detail: "Discord, Slack and email", icon: "bell" } as const] : []),
        ],
      },
      { title: "Scouting", links: scouting },
      { title: "Devices", links: [{ page: "tablets", label: "Tablets", detail: "Tablet login and server", icon: "tablet" }, offline] },
      { title: "You", links: [{ page: "profile", label: "Your profile", detail: "Name, password and sign out", icon: "person" }] },
    ];
  }
  return [
    { title: "Connection", links: [{ page: "database", label: "Database", detail: "CouchDB server and demo data", icon: "database" }] },
    // Without a database there's nowhere to save the scouting mode.
    { title: "Scouting", links: connected ? scouting : scouting.filter((l) => l.page !== "match-scouting") },
    ...(connected ? [{ title: "Devices", links: [{ page: "usb", label: "Tablets over USB", detail: "Copy reports by cable", icon: "tablet" } as const, offline] }] : []),
  ];
}

/**
 * The page to show: the one asked for (Alerts on the way back from Discord),
 * or the first when there isn't one or this person can't use it.
 */
export function settingsPage(groups: SettingsGroup[], route: { page?: SettingsPage; discord?: string }): SettingsPage {
  const asked = route.page ?? (route.discord ? "alerts" : undefined);
  const links = groups.flatMap((g) => g.links);
  return (links.find((l) => l.page === asked) ?? links[0]!).page;
}
