import { useEffect, useState, type ReactNode } from "react";
import { docsUrl, href, type Route } from "../lib/router";
import { formatReportTime } from "../lib/stats";
import type { FeedStatus } from "../lib/useReports";
import { BrandLogo, Icon, type IconName } from "./icons";
import { ContrastToggle } from "./contrast";

const navItems: { name: Route["name"]; label: string; icon: IconName }[] = [
  { name: "overview", label: "Overview", icon: "overview" },
  { name: "scout", label: "Scout", icon: "edit" },
  { name: "teams", label: "Teams", icon: "teams" },
  { name: "matches", label: "Matches", icon: "matches" },
  { name: "pit", label: "Pit", icon: "pit" },
  { name: "events", label: "Events", icon: "list" },
  { name: "strategy", label: "Strategy", icon: "star" },
  { name: "ai", label: "AI", icon: "spark" },
];

/** Scout is hidden while Parallax scouts every match; the page itself still opens, from search, as a backup. */
const sidebarItems = (aiOnly: boolean) => (aiOnly ? navItems.filter((n) => n.name !== "scout") : navItems);

/** Phone tab bar order: The primary scouting action sits in the middle, under the thumb. */
const bottomItems = (aiOnly: boolean) => (aiOnly ? ["overview", "teams", "pit", "matches", "ai"] : ["overview", "teams", "scout", "matches", "pit"])
  .map((n) => navItems.find((i) => i.name === n)!);

export const statusLook: Record<FeedStatus, { text: string; color: string; pulse?: boolean }> = {
  live: { text: "Live", color: "var(--success)", pulse: true },
  connecting: { text: "Connecting…", color: "var(--warning)" },
  reconnecting: { text: "Reconnecting…", color: "var(--warning)" },
  error: { text: "Offline", color: "var(--red)" },
  unconfigured: { text: "Not connected", color: "var(--warning)" },
  demo: { text: "Demo data", color: "var(--warning)" },
};

function Brand() {
  return (
    <a className="brand" href="#/overview" aria-label="Resonance Scouting home">
      <BrandLogo />
      <span className="brand-name">
        Resonance <span className="brand-name-sub">Scouting</span>
      </span>
    </a>
  );
}

function NavLinks({ route, counts, aiOnly }: { route: Route; counts?: Partial<Record<Route["name"], number>>; aiOnly: boolean }) {
  return (
    <>
      {sidebarItems(aiOnly).map((n) => {
        const active = route.name === n.name;
        const count = counts?.[n.name];
        return (
          <a key={n.name} className={`nav-item ${active ? "active" : ""}`} href={href({ name: n.name } as Route)} aria-current={active ? "page" : undefined}>
            <Icon name={n.icon} size={19} />
            <span>{n.label}</span>
            {count !== undefined && <span className="nav-count">{count}</span>}
          </a>
        );
      })}
    </>
  );
}

export function Shell({
  route,
  status,
  pending = 0,
  lastSync,
  now,
  team,
  counts,
  aiOnly = false,
  account,
  settingsBadge,
  onSearch,
  children,
}: {
  route: Route;
  status: FeedStatus;
  /** Reports saved here and not uploaded yet. */
  pending?: number;
  lastSync: number | null;
  now: number;
  team?: string;
  counts?: Partial<Record<Route["name"], number>>;
  /** The team's matches are scouted by AI only, so the menus leave Scout out. */
  aiOnly?: boolean;
  /** Signed-in team on the public site. */
  account?: { label: string; onSignOut: () => void };
  /** Count shown next to Settings (pending join requests). */
  settingsBadge?: number;
  onSearch: () => void;
  children: ReactNode;
}) {
  const look = statusLook[status];
  // While scouting, or once the page scrolls, the brand shrinks out of the way.
  const scouting = route.name === "scout";
  const scrolled = useScrolled(24);
  const quietHeader = scouting || scrolled;
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <div className="app">
      <aside className={`sidebar ${scouting ? "quiet" : ""}`} aria-label="Main">
        <Brand />
        <button type="button" className="search-trigger" onClick={onSearch}>
          <Icon name="search" />
          <span>Search</span>
          <kbd>{isMac ? "⌘K" : "Ctrl K"}</kbd>
        </button>
        <nav className="nav" aria-label="Main">
          <div className="nav-heading">Scouting</div>
          <NavLinks route={route} counts={counts} aiOnly={aiOnly} />
        </nav>
        <div className="sidebar-foot">
          <a className="nav-item" href={docsUrl()} target="_blank" rel="noreferrer">
            <Icon name="book" size={18} />
            <span>Docs</span>
          </a>
          <ContrastToggle />
          <a className={`nav-item ${route.name === "settings" ? "active" : ""}`} href="#/settings">
            <Icon name="settings" size={18} />
            <span>Settings</span>
            {!!settingsBadge && (
              <span className="nav-count nav-count-alert" aria-label={`${settingsBadge} pending`}>
                {settingsBadge}
              </span>
            )}
          </a>
          {account && (
            <button type="button" className="nav-item" style={{ background: "none", border: "none", cursor: "pointer", textAlign: "left" }} onClick={account.onSignOut}>
              <Icon name="logout" />
              <span className="ellipsis">Sign out · {account.label}</span>
            </button>
          )}
          <a className="status-chip" href="#/settings" title="Database connection">
            <span className={`dot ${look.pulse ? "pulse" : ""}`} style={{ background: look.color }} />
            <div>
              <div className="t-label">
                {look.text}
                {team && status !== "demo" && <span className="c-muted"> · FRC {team}</span>}
              </div>
              <div className="t-body-sm c-muted ellipsis">
                {status === "demo" ? "Sample reports only" : lastSync ? `Updated ${formatReportTime(lastSync, now)}` : "No data yet"}
              </div>
            </div>
          </a>
        </div>
      </aside>

      <div className="app-main">
        <header className={`mobilebar ${quietHeader ? "compact" : ""}`}>
          <div className="mobilebar-row">
            <Brand />
            <a className="mobile-status" href="#/settings" aria-label={pending ? `${look.text}, ${pending} waiting to upload` : look.text} style={{ color: look.color }}>
              <span className="dot" style={{ background: "currentColor" }} />
              <span>{status === "demo" ? "Demo" : status === "live" ? "Live" : status === "error" ? "Offline" : status === "unconfigured" ? "No server" : "Connecting"}</span>
              {pending > 0 && <span className="mobile-pending">{pending} waiting</span>}
            </a>
            <button type="button" className="icon-btn" onClick={onSearch} aria-label="Search">
              <Icon name="search" />
            </button>
            <a className="icon-btn" href="#/settings" aria-label={settingsBadge ? `Settings, ${settingsBadge} pending` : "Settings"} style={{ position: "relative" }}>
              <Icon name="settings" size={18} />
              {!!settingsBadge && <span className="badge-dot" />}
            </a>
          </div>
        </header>
        {children}
        <nav className="bottom-nav" aria-label="Main">
          {bottomItems(aiOnly).map((n) => {
            const active = route.name === n.name;
            return (
              <a key={n.name} className={`${active ? "active" : ""} ${n.name === (aiOnly ? "pit" : "scout") ? "scout-tab" : ""}`} href={href({ name: n.name } as Route)} aria-current={active ? "page" : undefined}>
                <span className="tab-icon">
                  <Icon name={n.icon} size={20} />
                </span>
                <span>{n.label}</span>
              </a>
            );
          })}
        </nav>
      </div>
    </div>
  );
}

/** Minimal frame for the sign-in screens. */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="auth-shell">
      <Brand />
      {children}
      <a className="auth-help t-body-sm" href={docsUrl()} target="_blank" rel="noreferrer">
        Help and docs
      </a>
    </div>
  );
}

/** True once the window has scrolled past `threshold` pixels. */
function useScrolled(threshold: number): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    // Hysteresis: the header getting shorter moves the page, so don't flip back right away.
    const update = () => setScrolled((was) => (was ? window.scrollY > 4 : window.scrollY > threshold));
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, [threshold]);
  return scrolled;
}
