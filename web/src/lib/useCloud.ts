import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, AuthClient, type CloudInfo, type GpuKeys, type Session } from "./session";
import type { GpuPrices } from "./types";

/** RunPod's prices move slowly; the Worker caches them for 5 minutes too. */
const PRICES_MS = 5 * 60_000;

export interface Cloud {
  /** Null until known, or when this server doesn't offer cloud GPUs. */
  info: CloudInfo | null;
  /** The team's key status (admins only; null for everyone else or until loaded). */
  keys: GpuKeys | null;
  reloadKeys: () => void;
  setKeys: (k: GpuKeys) => void;
  /** The cards the team may pick, with RunPod's prices (admins with a saved RunPod key). */
  prices: GpuPrices | null;
  /** Why there are no prices, when RunPod or the key said no. */
  pricesError: string | null;
}

/** Cloud GPUs on the hosted site: the shared runner's status (every minute) and, for admins, the team's keys. */
export function useCloud(enabled: boolean, authUrl: string, session: Session | null, team: number | null, admin: boolean): Cloud {
  const client = useMemo(() => new AuthClient(authUrl), [authUrl]);
  const [info, setInfo] = useState<CloudInfo | null>(null);
  const [keys, setKeys] = useState<GpuKeys | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () =>
      client.cloud().then(
        (c) => alive && setInfo(c),
        () => {},
      );
    void load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [enabled, client]);

  const reloadKeys = useCallback(() => {
    if (!enabled || !session || team === null || !admin) {
      setKeys(null);
      return;
    }
    api.gpuKeys(session, team).then(setKeys, () => setKeys(null));
  }, [enabled, session, team, admin]);
  useEffect(reloadKeys, [reloadKeys]);

  const [prices, setPrices] = useState<GpuPrices | null>(null);
  const [pricesError, setPricesError] = useState<string | null>(null);
  const canPrice = enabled && !!session && team !== null && admin && !!keys?.keys.runpod.set;
  // A new access token every 15 minutes shouldn't refetch; the team and key should.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  useEffect(() => {
    if (!canPrice || team === null) {
      setPrices(null);
      setPricesError(null);
      return;
    }
    let alive = true;
    const load = () => {
      const s = sessionRef.current;
      if (!s) return;
      api.gpuOptions(s, team).then(
        (p) => {
          if (!alive) return;
          setPrices(p);
          setPricesError(null);
        },
        (e: unknown) => alive && setPricesError(e instanceof Error ? e.message : String(e)),
      );
    };
    load();
    const t = setInterval(load, PRICES_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [canPrice, team, keys?.updatedAt]);

  return { info, keys, reloadKeys, setKeys, prices, pricesError };
}
