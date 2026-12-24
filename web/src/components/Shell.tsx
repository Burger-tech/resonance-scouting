import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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

/** Phone tab bar: what people open during matches. The rest is under More, so every page is in one of the two. */
const bottomItems = (aiOnly: boolean) => (aiOnly ? ["overview", "teams", "pit", "strategy", "ai"] : ["overview", "teams", "scout", "pit", "strategy"])
  .map((n) => navItems.find((i) => i.name === n)!);
const moreItems = (aiOnly: boolean) => sidebarItems(aiOnly).filter((n) => !bottomItems(aiOnly).includes(n));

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

function NavLinks({ items, route, counts }: { items: typeof navItems; route: Route; counts?: Partial<Record<Route["name"], number>> }) {
  return (
    <>
      {items.map((n) => {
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

/** The pages and tools that don't fit in the phone tab bar, in a sheet above it. */
function MoreSheet({ route, counts, aiOnly, onPresent, onClose }: { route: Route; counts?: Partial<Record<Route["name"], number>>; aiOnly: boolean; onPresent: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  // Close before React removes the dialog so the browser restores focus.
  const close = () => {
    ref.current?.close();
    onClose();
  };
  return (
    <dialog ref={ref} className="more-sheet" aria-label="More" onCancel={close} onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="more-body">
        <nav aria-label="More pages" onClick={close}>
          <NavLinks items={moreItems(aiOnly)} route={route} counts={counts} />
          <a className={`nav-item ${route.name === "settings" ? "active" : ""}`} href="#/settings" aria-current={route.name === "settings" ? "page" : undefined}>
            <Icon name="settings" size={19} />
            <span>Settings</span>
          </a>
          <a className="nav-item" href={docsUrl()} target="_blank" rel="noreferrer">
            <Icon name="book" size={19} />
            <span>Docs</span>
          </a>
        </nav>
        <ContrastToggle />
        <button
          type="button"
          className="nav-item"
          onClick={() => {
            close();
            onPresent();
          }}
        >
          <Icon name="panel" size={19} />
          <span>Present</span>
        </button>
        <button type="button" className="btn btn-secondary btn-block" onClick={close}>
          Close
        </button>
      </div>
    </dialog>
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
  onPresent,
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
  onPresent: () => void;
  children: ReactNode;
}) {
  const [more, setMore] = useState(false);
  const inMore = moreItems(aiOnly).some((n) => n.name === route.name);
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
          <NavLinks items={sidebarItems(aiOnly)} route={route} counts={counts} />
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
          <button type="button" className={inMore ? "active" : ""} aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(true)}>
            <span className="tab-icon">
              <Icon name="more" size={20} />
            </span>
            <span>More</span>
          </button>
        </nav>
        {more && <MoreSheet route={route} counts={counts} aiOnly={aiOnly} onPresent={onPresent} onClose={() => setMore(false)} />}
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
