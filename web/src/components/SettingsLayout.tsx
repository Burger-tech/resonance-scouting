import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { docsUrl, href, type SettingsPage } from "../lib/router";
import type { SettingsGroup } from "../lib/settingsPages";
import { Icon } from "./icons";
import { ContrastToggle } from "./contrast";

const FOLDED_KEY = "resonance.settings-folded";

function loadFolded() {
  try {
    return localStorage.getItem(FOLDED_KEY) === "1";
  } catch {
    return false;
  }
}

function saveFolded(folded: boolean) {
  try {
    localStorage.setItem(FOLDED_KEY, folded ? "1" : "0");
  } catch {
    // Private windows: it opens unfolded next time.
  }
}

function Links({ groups, page, requests, onPick }: { groups: SettingsGroup[]; page: SettingsPage; requests: number; onPick?: () => void }) {
  return groups.map((g) => (
    <div className="settings-group" key={g.title}>
      <div className="nav-heading">{g.title}</div>
      {g.links.map((l) => {
        const badge = l.page === "members" ? requests : 0;
        return (
          <a
            key={l.page}
            className={`nav-item ${l.page === page ? "active" : ""}`}
            href={href({ name: "settings", page: l.page })}
            aria-current={l.page === page ? "page" : undefined}
            aria-label={badge ? `${l.label}, ${badge} pending` : l.label}
            title={l.label}
            onClick={onPick}
          >
            <Icon name={l.icon} size={18} />
            <span className="settings-label">{l.label}</span>
            {badge > 0 && <span className="nav-count nav-count-alert">{badge}</span>}
          </a>
        );
      })}
    </div>
  ));
}

/**
 * Settings: a sidebar of pages next to the one that's open. On a wide screen it
 * folds down to icons; on a phone or tablet it slides out over the page.
 */
export function SettingsLayout({
  groups,
  page,
  requests = 0,
  account,
  children,
}: {
  groups: SettingsGroup[];
  page: SettingsPage;
  /** Pending join requests, shown next to Members. */
  requests?: number;
  /** Signed in on the public site. */
  account?: { label: string; onSignOut: () => void };
  children: ReactNode;
}) {
  const [folded, setFolded] = useState(loadFolded);
  const [open, setOpen] = useState(false);
  const drawer = useRef<HTMLDialogElement>(null);
  const label = groups.flatMap((g) => g.links).find((l) => l.page === page)?.label ?? "";

  useLayoutEffect(() => {
    const dialog = drawer.current;
    if (!open || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [open]);

  const toggle = () => {
    saveFolded(!folded);
    setFolded(!folded);
  };

  return (
    <div className="settings-layout">
      <aside className={`settings-side ${folded ? "folded" : ""}`}>
        <div className="settings-side-inner">
          <div className="settings-side-head">
            <span className="t-title settings-label">Settings</span>
            <button type="button" className="icon-btn" onClick={toggle} aria-expanded={!folded} aria-label="Settings sidebar" title={folded ? "Unfold sidebar" : "Fold sidebar"}>
              <Icon name={folded ? "chevronRight" : "chevronLeft"} size={18} />
            </button>
          </div>
          <nav aria-label="Settings">
            <Links groups={groups} page={page} requests={requests} />
          </nav>
        </div>
      </aside>

      <div className="settings-content">
        <button type="button" className="settings-open" onClick={() => setOpen(true)} aria-haspopup="dialog">
          <Icon name="panel" size={20} />
          <span className="c-muted">Settings</span>
          <Icon name="chevronRight" size={14} />
          <span className="t-label-lg ellipsis">{label}</span>
          {requests > 0 && page !== "members" && <span className="nav-count nav-count-alert" aria-label={`${requests} pending`}>{requests}</span>}
        </button>
        {/* AI insights has a heading of its own; the rest are titled by their cards. */}
        {page !== "ai-insights" && <h1 className="sr-only">{label}</h1>}
        {children}
      </div>

      {open && (
        <dialog
          ref={drawer}
          className="settings-drawer"
          aria-label="Settings"
          onClose={() => setOpen(false)}
          onClick={(e) => {
            // Only the backdrop: everything inside is in a child element.
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div className="settings-drawer-inner">
            <div className="settings-side-head">
              <span className="t-title">Settings</span>
              <button type="button" className="icon-btn" onClick={() => setOpen(false)} aria-label="Close">
                <Icon name="close" size={18} />
              </button>
            </div>
            <nav aria-label="Settings">
              <Links groups={groups} page={page} requests={requests} onPick={() => setOpen(false)} />
            </nav>
            <div className="settings-drawer-foot">
              <a className="nav-item" href={docsUrl()} target="_blank" rel="noreferrer">
                <Icon name="book" size={18} />
                <span>Docs</span>
              </a>
              <ContrastToggle />
              {account && (
                <button type="button" className="nav-item" onClick={account.onSignOut}>
                  <Icon name="logout" size={18} />
                  <span className="ellipsis">Sign out · {account.label}</span>
                </button>
              )}
            </div>
          </div>
        </dialog>
      )}
    </div>
  );
}
