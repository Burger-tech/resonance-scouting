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
  /**
   * Cloud GPUs (cloud.ts). Base64, 32 bytes: the AES-GCM key teams' GPU keys
   * (RunPod, Hugging Face, The Blue Alliance) are stored under. Not shared
   * with CouchDB, so the database alone can't read them.
   */
  GPU_KEYS_SECRET?: string;
  /** Bearer token of the cloud runner service (agent/cloud_runner.py). */
  RUNNER_SERVICE_TOKEN?: string;
  /** Resend API key (sending access) for invite emails. Without it, invites are links an admin copies. */
  RESEND_API_KEY?: string;
  /** The invite and password reset emails' sending address, on the domain verified in Resend. */
  INVITE_FROM?: string;
  /**
   * The hosted Discord bot (discord.ts): the application's id and public key
   * (General Information), and its OAuth2 client secret. Alerts and /scout
   * need all three, plus GPU_KEYS_SECRET to seal the channel webhooks.
   */
  DISCORD_APPLICATION_ID?: string;
  DISCORD_PUBLIC_KEY?: string;
  DISCORD_CLIENT_SECRET?: string;
  /** The bot's token: only to leave a server when a team unlinks it (and to register commands). */
  DISCORD_BOT_TOKEN?: string;
}

export const appDb = (env: Env) => env.APP_DB || "resonance_auth";
export const origins = (env: Env) =>
  env.DASHBOARD_ORIGINS.split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
