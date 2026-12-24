import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { docsUrl, href, navigate, type Route } from "../lib/router";
import { formatScore, pluralize, type TeamRow } from "../lib/stats";
import type { SettingsGroup } from "../lib/settingsPages";
import type { MatchSummary } from "../lib/types";
import { Icon } from "./icons";

interface Item {
  key: string;
  group: string;
  title: string;
  detail: string;
  route: Route;
  /** Opens in a new tab instead of a dashboard page. */
  url?: string;
}

const pages: Item[] = [
  { key:"p-events",group:"Pages",title:"Events",detail:"Schedule, shifts and coverage",route:{name:"events"} },
  { key:"p-strategy",group:"Pages",title:"Strategy",detail:"Pick list for alliance selection",route:{name:"strategy"} },
  { key:"p-selection",group:"Pages",title:"Alliance selection",detail:"Mark teams taken and see who's left",route:{name:"strategy",tab:"selection"} },
  { key: "p-match-plan", group: "Pages", title: "Match plan", detail: "Strategy · your next match, robot by robot", route: { name: "strategy", tab: "match" } },
  { key: "p-compare", group: "Pages", title: "Compare teams", detail: "Strategy · side by side", route: { name: "strategy", tab: "compare" } },
  { key: "p-overview", group: "Pages", title: "Overview", detail: "Event summary", route: { name: "overview" } },
  { key: "p-teams", group: "Pages", title: "Teams", detail: "Rankings", route: { name: "teams" } },
  { key: "p-matches", group: "Pages", title: "Matches", detail: "Reports by match", route: { name: "matches" } },
  { key: "p-scout", group: "Pages", title: "Scout", detail: "Report a match", route: { name: "scout" } },
  { key: "p-pit", group: "Pages", title: "Pit", detail: "Visit checklist", route: { name: "pit" } },
  { key: "p-ai", group: "Pages", title: "AI", detail: "Parallax video analysis, AI rankings and GPUs", route: { name: "ai" } },
  { key: "p-settings", group: "Pages", title: "Settings", detail: "Connection & account", route: { name: "settings" } },
  { key: "p-docs", group: "Pages", title: "Docs", detail: "Help and how-to guides", route: { name: "overview" }, url: docsUrl() },
];

/** Ctrl/⌘K search over teams, matches and pages. */
export function CommandPalette({
  open,
  onClose,
  teams,
  matches,
  settings = [],
}: {
  open: boolean;
  onClose: () => void;
  teams: TeamRow[];
  matches: MatchSummary[];
  /** The Settings pages this person can open. */
  settings?: SettingsGroup[];
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    setQuery("");
    setIndex(0);
    dialog.showModal();
    return () => dialog.close();
  }, [open]);

  const items = useMemo(() => {
    if (!open) return [];
    const raw = query.trim().toLowerCase();
    const prefix = /^(team|frc|match|m)\s*#?\s*(\d+)$/.exec(raw);
    const q = prefix?.[2] ?? raw;
    const matchOnly = prefix?.[1] === "match" || prefix?.[1] === "m";
    const teamOnly = prefix?.[1] === "team" || prefix?.[1] === "frc";
    const teamItems: Item[] = matchOnly ? [] : teams
      .filter((t) => !q || t.robotNumber.includes(q))
      .sort((a, b) => Number(b.robotNumber === q) - Number(a.robotNumber === q))
      .slice(0, q ? 8 : 5)
      .map((t) => ({
        key: `t-${t.robotNumber}`,
        group: "Teams",
        title: `Team ${t.robotNumber}`,
        detail: `#${t.rank} · composite ${formatScore(t.totalPerformance)} · ${pluralize(t.matches.length, "report")}`,
        route: { name: "teams", team: t.robotNumber },
      }));
    const matchItems: Item[] = teamOnly ? [] : matches
      .filter((m) => !q || m.matchNumber.startsWith(q) || (!matchOnly && m.robots.some((r) => r.includes(q))))
      .sort((a, b) => Number(b.matchNumber === q) - Number(a.matchNumber === q))
      .slice(0, q ? 6 : 3)
      .map((m) => ({
        key: `m-${m.matchNumber}`,
        group: "Matches",
        title: `Match ${m.matchNumber}`,
        detail: m.robots.join(" · "),
        route: { name: "matches", match: m.matchNumber },
      }));
    const pageItems = pages.filter((p) => !q || `${p.title} ${p.detail}`.toLowerCase().includes(q));
    // Only when searching: listed up front they'd bury everything else.
    const settingsItems: Item[] = !raw
      ? []
      : settings
          .flatMap((g) => g.links)
          .filter((l) => `settings ${l.label} ${l.detail}`.toLowerCase().includes(q))
          .map((l) => ({ key: `s-${l.page}`, group: "Settings", title: l.label, detail: l.detail, route: { name: "settings", page: l.page } }));
    return [...teamItems, ...matchItems, ...pageItems, ...settingsItems];
  }, [open, query, teams, matches, settings]);

  useEffect(() => {
    if (!open) return;
    dialogRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [open, index, query]);

  if (!open) return null;

  // Close before React removes the dialog so the browser restores focus.
  const close = () => {
    dialogRef.current?.close();
    onClose();
  };

  const go = (item: Item | undefined) => {
    if (!item) return;
    if (item.url) window.open(item.url, "_blank", "noopener");
    else navigate(item.route);
    close();
  };

  let lastGroup = "";
  return (
    <dialog ref={dialogRef} className="palette-backdrop" aria-label="Search" onCancel={close} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette">
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            value={query}
            placeholder="Team number, match number, or page"
            aria-label="Search"
            aria-controls="palette-list"
            aria-activedescendant={items[index] ? `pi-${items[index]!.key}` : undefined}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.max(0, Math.min(items.length - 1, i + 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                go(items[index]);
              }
            }}
          />
          <button type="button" className="icon-btn" aria-label="Close search" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        <ul className="palette-list" id="palette-list" role="listbox">
          {items.length === 0 && <li className="empty-note">Nothing matches “{query}”.</li>}
          {items.map((item, i) => {
            const header = item.group !== lastGroup ? item.group : null;
            lastGroup = item.group;
            return (
              <li key={item.key} role="presentation">
                {header && <div className="palette-group t-overline">{header}</div>}
                <a
                  id={`pi-${item.key}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === index}
                  className="palette-item"
                  href={item.url ?? href(item.route)}
                  onMouseMove={() => setIndex(i)}
                  onClick={(e) => {
                    e.preventDefault();
                    go(item);
                  }}
                >
                  <span className="pi-main">
                    <span className="t-label-lg" style={{ display: "block" }}>
                      {item.title}
                    </span>
                    <span className="t-body-sm c-muted ellipsis" style={{ display: "block" }}>
                      {item.detail}
                    </span>
                  </span>
                  <Icon name="chevronRight" />
                </a>
              </li>
            );
          })}
        </ul>
        <div className="palette-foot">
          <span><kbd>Esc</kbd> close</span>
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>Enter</kbd> open
          </span>
        </div>
      </div>
    </dialog>
  );
}
