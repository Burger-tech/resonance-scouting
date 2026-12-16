import type { AppConfig } from "./config";
import type { Connection } from "./couch";

export type DataSource = "couch" | "demo";

/** Local-mode connection settings, plus the demo toggle used in both modes. */
export interface DashboardSettings extends Connection {
  source: DataSource;
  teamNumber: string;
}

const KEY = "resonance.connection";
const PASSWORD_KEY = "resonance.password";

export const defaultSettings = (config?: Partial<AppConfig>): DashboardSettings => ({
  source: "couch",
  url: config?.couchUrl ?? import.meta.env.VITE_COUCHDB_URL ?? "",
  db: config?.db ?? import.meta.env.VITE_COUCHDB_DB ?? "scouting",
  username: "",
  password: "",
  teamNumber: config?.teamNumber ?? "",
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
export function loadSettings(config?: AppConfig): DashboardSettings {
  const base = defaultSettings(config);
  const stored = safe(() => JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<DashboardSettings> | null, null);
  const password = safe(() => sessionStorage.getItem(PASSWORD_KEY) ?? "", "");
  // A fresh local install can be explored before setup. Never override a saved
  // choice, a configured server, or the hosted sign-in flow.
  if (!stored && config?.mode === "local" && !base.url.trim()) base.source = "demo";
  return { ...base, ...(stored ?? {}), password };
}

export function saveSettings(s: DashboardSettings): void {
  const { password, ...rest } = s;
  safe(() => localStorage.setItem(KEY, JSON.stringify(rest)), undefined);
  safe(() => sessionStorage.setItem(PASSWORD_KEY, password), undefined);
}
