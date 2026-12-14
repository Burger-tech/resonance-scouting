/**
 * Offline use: once someone is signed in (or a self-hosted dashboard is
 * connected), a service worker (plugins/sw-template.js) keeps the dashboard's
 * files so it opens with no connection. Reports scouted meanwhile wait in the
 * browser (useOutbox) and upload when the database is reachable again.
 */
import { useEffect, useState } from "react";

export type OfflineSupport =
  /** The dashboard is saved on this device and opens offline. */
  | "ready"
  /** Being saved now (first visit after signing in). */
  | "saving"
  /** Browsers only allow it over https or on localhost (not http://192.168.x.x). */
  | "insecure"
  /** This browser can't, or it's a development build. */
  | "unsupported";

export function offlineSupport(): OfflineSupport {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !import.meta.env.PROD) return "unsupported";
  if (typeof window !== "undefined" && !window.isSecureContext) return "insecure";
  return "saving";
}

/** Saves the dashboard for offline use while `enabled`, and says whether it's ready. */
export function useOffline(enabled: boolean): OfflineSupport {
  const [state, setState] = useState<OfflineSupport>(offlineSupport);
  useEffect(() => {
    if (!enabled || state !== "saving") return;
    let live = true;
    navigator.serviceWorker
      .register("./sw.js", { updateViaCache: "none" })
      .then(() => navigator.serviceWorker.ready)
      .then(
        () => live && setState("ready"),
        () => live && setState("unsupported"),
      );
    return () => {
      live = false;
    };
  }, [enabled, state]);
  return state;
}
