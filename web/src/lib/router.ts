import { useEffect, useState } from "react";

/**
 * Tiny hash router: #/overview, #/teams, #/teams/9068, #/matches, #/matches/12,
 * #/pit, #/settings, #/login, #/signup. Hash routing keeps the build servable
 * from any static host with no rewrite rules.
 */
export type Route =
  | { name: "overview" }
  | { name: "teams"; team?: string }
  | { name: "matches"; match?: string }
  | { name: "pit" }
  | { name: "settings" }
  | { name: "login" }
  | { name: "signup" };

export function parseHash(hash: string): Route {
  const [section, param] = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  switch (section) {
    case "teams":
      return { name: "teams", team: param || undefined };
    case "matches":
      return { name: "matches", match: param || undefined };
    case "pit":
    case "settings":
    case "login":
    case "signup":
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
    default:
      return `#/${route.name}`;
  }
}

export const navigate = (route: Route) => {
  window.location.hash = href(route);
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
