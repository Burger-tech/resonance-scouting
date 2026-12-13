import { useEffect, useMemo, useRef, useState } from "react";
import { docsUrl, href, navigate, type Route } from "../lib/router";
import { formatScore, pluralize, type TeamRow } from "../lib/stats";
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
  { key: "p-overview", group: "Pages", title: "Overview", detail: "Event summary", route: { name: "overview" } },
  { key: "p-teams", group: "Pages", title: "Teams", detail: "Rankings", route: { name: "teams" } },
  { key: "p-matches", group: "Pages", title: "Matches", detail: "Reports by match", route: { name: "matches" } },
  { key: "p-settings", group: "Pages", title: "Settings", detail: "Connection & account", route: { name: "settings" } },
  { key: "p-docs", group: "Pages", title: "Docs", detail: "Help and how-to guides", route: { name: "overview" }, url: docsUrl() },
];

/** Ctrl/⌘K search over teams, matches and pages. */
export function CommandPalette({
  open,
  onClose,
  teams,
  matches,
}: {
  open: boolean;
  onClose: () => void;
  teams: TeamRow[];
  matches: MatchSummary[];
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^(frc|team|m|match)\s*/, "");
    const teamItems: Item[] = teams
      .filter((t) => !q || t.robotNumber.includes(q))
      .slice(0, q ? 8 : 5)
      .map((t) => ({
        key: `t-${t.robotNumber}`,
        group: "Teams",
        title: `Team ${t.robotNumber}`,
        detail: `#${t.rank} · composite ${formatScore(t.totalPerformance)} · ${pluralize(t.matches.length, "report")}`,
        route: { name: "teams", team: t.robotNumber },
      }));
    const matchItems: Item[] = matches
      .filter((m) => !q || m.matchNumber.startsWith(q) || m.robots.some((r) => r.includes(q)))
      .slice(0, q ? 6 : 3)
      .map((m) => ({
        key: `m-${m.matchNumber}`,
        group: "Matches",
        title: `Match ${m.matchNumber}`,
        detail: m.robots.join(" · "),
        route: { name: "matches", match: m.matchNumber },
      }));
    const pageItems = pages.filter((p) => !q || `${p.title} ${p.detail}`.toLowerCase().includes(q));
    return [...teamItems, ...matchItems, ...pageItems];
  }, [query, teams, matches]);

  useEffect(() => setIndex(0), [query]);

  if (!open) return null;

  const go = (item: Item | undefined) => {
    if (!item) return;
    if (item.url) window.open(item.url, "_blank", "noopener");
    else navigate(item.route);
    onClose();
  };

  let lastGroup = "";
  return (
    <div className="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search">
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            value={query}
            placeholder="Team number, match number, or page"
            aria-label="Search"
            aria-controls="palette-list"
            aria-activedescendant={items[index] ? `pi-${items[index]!.key}` : undefined}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                go(items[index]);
              } else if (e.key === "Escape") {
                onClose();
              }
            }}
          />
          <kbd>Esc</kbd>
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
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>Enter</kbd> open
          </span>
        </div>
      </div>
    </div>
  );
}
