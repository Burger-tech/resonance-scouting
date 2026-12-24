import { useEffect, useState } from "react";

const strategyTabs = ["selection", "match", "compare"] as const;
/** Strategy opens on the pick list; these are its other tabs. */
export type StrategyTab = (typeof strategyTabs)[number];

const eventsTabs = ["shifts", "reports", "accuracy", "add"] as const;
/** Events opens on the event's coverage; these are its other tabs, and the form that adds an event. */
export type EventsTab = (typeof eventsTabs)[number];

/** The pages of Settings, as in #/settings/members. Which ones someone sees is in settingsPages.ts. */
const settingsPages = ["team", "members", "alerts", "match-scouting", "ai-insights", "blue-alliance", "tablets", "usb", "offline", "profile", "database"] as const;
export type SettingsPage = (typeof settingsPages)[number];

/**
 * Tiny hash router: #/overview, #/teams, #/teams/9068, #/matches, #/matches/12,
 * #/scout (optionally ?match=12&team=9068 to prefill), #/pit, #/pit/9068 (a pit report),
 * #/events (an event's coverage), #/events/shifts, #/events/reports, #/events/accuracy, #/events/add,
 * #/strategy (the pick list), #/strategy/selection, #/strategy/match, #/strategy/compare, #/ai (was #/gpu), #/settings, #/settings/members (a page
 * of Settings; ?discord=linked after adding the Discord bot opens Alerts), #/setup, #/setup/tablets (the new-team
 * setup guide), #/invite/<token> (an email invite), #/login, #/signup, #/forgot (ask for a password
 * reset email), #/reset/<token> (the link in it), #/auth/callback?code=… (where the
 * auth service sends people back after Google/GitHub sign-in). Hash routing
 * keeps the build servable from any static host with no rewrite rules.
 */
export type Route =
  | { name: "overview" }
  | { name: "events"; tab?: EventsTab }
  | { name: "strategy"; tab?: StrategyTab }
  | { name: "teams"; team?: string }
  | { name: "matches"; match?: string }
  | { name: "scout"; match?: string; team?: string }
  | { name: "pit"; team?: string }
  | { name: "ai" }
  | { name: "settings"; page?: SettingsPage; discord?: string }
  | { name: "setup"; step?: string }
  | { name: "invite"; token?: string }
  | { name: "login" }
  | { name: "signup" }
  | { name: "forgot" }
  | { name: "reset"; token?: string }
  | { name: "callback"; code?: string; error?: string };

/** Decodes a path part; a badly escaped one (a mangled link) is kept as typed rather than crashing the page. */
const decodePart = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** "09068" and "9068" name the same team, as they do in reports. */
const num = (s: string | null | undefined) => (s ? (/^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, "") : s) : undefined);

export function parseHash(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?");
  const [section, param] = path.split("/").map(decodePart);
  switch (section) {
    case "auth": {
      const q = new URLSearchParams(query);
      return { name: "callback", code: q.get("code") ?? undefined, error: q.get("error") ?? undefined };
    }
    case "teams":
      return { name: "teams", team: num(param) };
    case "matches":
      return { name: "matches", match: num(param) };
    case "scout": {
      const q = new URLSearchParams(query);
      return { name: "scout", match: num(q.get("match")), team: num(q.get("team")) };
    }
    case "pit":
      return { name: "pit", team: num(param) };
    case "setup":
      return { name: "setup", step: param || undefined };
    case "invite":
      return { name: "invite", token: param || undefined };
    case "reset":
      return { name: "reset", token: param || undefined };
    case "settings":
      if (settingsPages.includes(param as SettingsPage)) return { name: "settings", page: param as SettingsPage };
      return { name: "settings", discord: new URLSearchParams(query).get("discord") ?? undefined };
    // The page's old name: alerts, emails and the desktop app still link to it.
    case "gpu":
      return { name: "ai" };
    case "strategy":
      return { name: "strategy", tab: strategyTabs.find((t) => t === param) };
    case "events":
      return { name: "events", tab: eventsTabs.find((t) => t === param) };
    case "ai":
    case "login":
    case "signup":
    case "forgot":
      return { name: section };
    default:
      return { name: "overview" };
  }
}

export function href(route: Route): string {
  switch (route.name) {
    case "teams":
      return route.team ? `#/teams/${encodeURIComponent(route.team)}` : "#/teams";
    case "matches":
      return route.match ? `#/matches/${encodeURIComponent(route.match)}` : "#/matches";
    case "scout": {
      const q = new URLSearchParams();
      if (route.match) q.set("match", route.match);
      if (route.team) q.set("team", route.team);
      const s = q.toString();
      return s ? `#/scout?${s}` : "#/scout";
    }
    case "pit":
      return route.team ? `#/pit/${encodeURIComponent(route.team)}` : "#/pit";
    case "setup":
      return route.step ? `#/setup/${encodeURIComponent(route.step)}` : "#/setup";
    case "events":
      return route.tab ? `#/events/${route.tab}` : "#/events";
    case "strategy":
      return route.tab ? `#/strategy/${route.tab}` : "#/strategy";
    case "invite":
      return route.token ? `#/invite/${encodeURIComponent(route.token)}` : "#/invite";
    case "reset":
      return route.token ? `#/reset/${encodeURIComponent(route.token)}` : "#/reset";
    case "settings":
      if (route.page) return `#/settings/${route.page}`;
      return route.discord ? `#/settings?discord=${encodeURIComponent(route.discord)}` : "#/settings";
    case "callback":
      return "#/auth/callback";
    default:
      return `#/${route.name}`;
  }
}

/** Goes to a route. `replace` swaps the current history entry (e.g. to drop a used sign-in code). */
export const navigate = (route: Route, opts: { replace?: boolean } = {}) => {
  if (opts.replace) {
    window.history.replaceState(null, "", href(route));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    window.location.hash = href(route);
  }
};

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => {
      setRoute(parseHash(window.location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

/** The dashboard's own address without the #/route (ends in "/"), for links people open elsewhere. */
/** The docs library (docs/ in the repo, built to <site>/docs/), or one page of it. Relative, so a self-hosted copy links to its own. */
export const docsUrl = (page?: string) => (page ? `docs/${page}/` : "docs/");

export function dashboardUrl(): string {
  if (typeof window === "undefined") return "https://scout.chatfieldrobotics.org/";
  return new URL("./", window.location.href.split("#")[0]).toString();
}
