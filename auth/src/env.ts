export interface Env {
  /** CouchDB server root, e.g. https://db.burgernet.work */
  COUCHDB_URL: string;
  COUCHDB_ADMIN_USER: string;
  COUCHDB_ADMIN_PASSWORD: string;
  /**
   * Base64 HMAC key shared with CouchDB ([jwt_keys] hmac:_default). Signs the
   * access tokens CouchDB accepts, and (with a label) OAuth state.
   */
  JWT_SECRET: string;
  /** Comma-separated dashboard origins allowed to call the API and receive redirects. */
  DASHBOARD_ORIGINS: string;
  /** Database holding logins, teams, join requests and sessions. */
  APP_DB?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
}

export const appDb = (env: Env) => env.APP_DB || "resonance_auth";
export const origins = (env: Env) =>
  env.DASHBOARD_ORIGINS.split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
