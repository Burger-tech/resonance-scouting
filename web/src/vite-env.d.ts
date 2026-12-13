/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_MODE?: "hosted" | "local";
  readonly VITE_COUCHDB_URL?: string;
  readonly VITE_COUCHDB_DB?: string;
  readonly VITE_AUTH_URL?: string;
  readonly VITE_TEAM_NUMBER?: string;
}
