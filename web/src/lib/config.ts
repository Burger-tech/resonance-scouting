/**
 * Runtime configuration. One build serves both deployments:
 *
 *  - hosted: the public site. People sign in through the auth service
 *    (Google, GitHub or email), join their team, and read the team's private
 *    database with short-lived tokens CouchDB verifies itself.
 *  - local:  a team's own install (selfhost/). No accounts; the dashboard reads
 *    one shared database, usually through the same-origin /couchdb proxy.
 *
 * Values come from build-time env vars, overridden by an optional
 * `config.json` served next to index.html (written by CI for the public site
 * and by selfhost/install.sh for local installs).
 */
export type Mode = "hosted" | "local";

export interface AppConfig {
  mode: Mode;
  /** CouchDB server root. May be relative (e.g. "/couchdb") to use a same-origin proxy. */
  couchUrl: string;
  /** Hosted mode only: the auth service (auth/ in this repo). */
  authUrl: string;
  /** Local mode only: the shared database. */
  db: string;
  /** Local mode only: the team this install belongs to. */
  teamNumber: string;
}

export function envConfig(): AppConfig {
  const env = import.meta.env;
  return {
    mode: env.VITE_MODE === "hosted" ? "hosted" : "local",
    couchUrl: env.VITE_COUCHDB_URL ?? "",
    authUrl: env.VITE_AUTH_URL ?? "",
    db: env.VITE_COUCHDB_DB ?? "scouting",
    teamNumber: env.VITE_TEAM_NUMBER ?? "",
  };
}

export function mergeConfig(base: AppConfig, override: unknown): AppConfig {
  if (!override || typeof override !== "object") return base;
  const o = override as Record<string, unknown>;
  const s = (k: keyof AppConfig) => (typeof o[k] === "string" ? (o[k] as string) : base[k]);
  return {
    mode: o.mode === "hosted" || o.mode === "local" ? o.mode : base.mode,
    couchUrl: s("couchUrl"),
    authUrl: s("authUrl"),
    db: s("db"),
    teamNumber: s("teamNumber"),
  };
}

export async function loadConfig(): Promise<AppConfig> {
  const base = envConfig();
  try {
    // Venue Wi-Fi can connect and then never answer: fall back to the built-in settings rather than wait.
    const res = await fetch("./config.json", { cache: "no-store", signal: AbortSignal.timeout?.(4_000) });
    if (!res.ok) return base;
    return mergeConfig(base, await res.json());
  } catch {
    return base;
  }
}
