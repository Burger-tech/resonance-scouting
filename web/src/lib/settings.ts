import type { Connection } from "./couch";

export type DataSource = "couch" | "demo";

export interface DashboardSettings extends Connection {
  source: DataSource;
}

const KEY = "resonance.connection";
const PASSWORD_KEY = "resonance.password";

export const defaultSettings = (): DashboardSettings => ({
  source: "couch",
  url: import.meta.env.VITE_COUCHDB_URL ?? "",
  db: import.meta.env.VITE_COUCHDB_DB ?? "scouting",
  username: "",
  password: "",
});

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/**
 * URL, database and username persist in localStorage. The password lives in
 * sessionStorage only, so it is forgotten when the browser session ends.
 */
export function loadSettings(): DashboardSettings {
  const base = defaultSettings();
  const stored = safe(() => JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<DashboardSettings> | null, null);
  const password = safe(() => sessionStorage.getItem(PASSWORD_KEY) ?? "", "");
  return { ...base, ...(stored ?? {}), password };
}

export function saveSettings(s: DashboardSettings): void {
  const { password, ...rest } = s;
  safe(() => localStorage.setItem(KEY, JSON.stringify(rest)), undefined);
  safe(() => sessionStorage.setItem(PASSWORD_KEY, password), undefined);
}
