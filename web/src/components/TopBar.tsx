import { href, type Route } from "../lib/router";
import type { FeedStatus } from "../lib/useReports";
import { Icon, ResonanceMark, type IconName } from "./icons";

const tabs: { name: Route["name"]; label: string; icon: IconName }[] = [
  { name: "overview", label: "Overview", icon: "home" },
  { name: "matches", label: "Matches", icon: "list" },
  { name: "teams", label: "Teams", icon: "star" },
  { name: "pit", label: "Pit", icon: "info" },
];

const statusLook: Record<FeedStatus, { text: string; color: string; pulse?: boolean }> = {
  live: { text: "Live", color: "var(--success)", pulse: true },
  connecting: { text: "Connecting", color: "var(--warning)" },
  reconnecting: { text: "Reconnecting", color: "var(--warning)" },
  error: { text: "Offline", color: "var(--red)" },
  unconfigured: { text: "Not connected", color: "var(--warning)" },
  demo: { text: "Demo data", color: "var(--accent)" },
};

export function TopBar({
  route,
  status,
  team,
  showNav = true,
}: {
  route: Route;
  status: FeedStatus;
  /** Team number shown under the wordmark; omitted for a generic label. */
  team?: string;
  /** False on the sign-in screens of the public site. */
  showNav?: boolean;
}) {
  const look = statusLook[status];
  return (
    <header className="topbar">
      <div className="topbar-row">
        <a className="brand-badge" href="#/overview" aria-label="Resonance Scouting home">
          <ResonanceMark />
        </a>
        <div>
          <div className="brand-name">RESONANCE</div>
          <div className="brand-sub">{team ? `FRC ${team} · DASHBOARD` : "SCOUTING DASHBOARD"}</div>
        </div>
        <div className="topbar-spacer" />
        {showNav && (
          <>
        <a className="feed-status" href="#/settings" title={`Database: ${look.text}`}>
          <span className={`dot ${look.pulse ? "pulse" : ""}`} style={{ background: look.color }} />
          <span className="feed-status-text t-label">{look.text}</span>
        </a>
        <a className={`settings-link ${route.name === "settings" ? "active" : ""}`} href="#/settings">
          <Icon name="settings" />
          <span className="settings-link-text t-label">Settings</span>
        </a>
          </>
        )}
      </div>
      {showNav && (
      <nav className="tabs" aria-label="Primary">
        {tabs.map((t) => {
          const selected = route.name === t.name;
          return (
            <a
              key={t.name}
              className={`tab ${selected ? "selected" : ""}`}
              href={href({ name: t.name } as Route)}
              aria-current={selected ? "page" : undefined}
            >
              <span className="tab-label">
                <Icon name={t.icon} />
                <span className="t-label-lg">{t.label}</span>
              </span>
              <span className="tab-indicator" />
            </a>
          );
        })}
      </nav>
      )}
    </header>
  );
}
