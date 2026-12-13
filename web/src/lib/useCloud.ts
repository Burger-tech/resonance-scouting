import { useCallback, useEffect, useMemo, useState } from "react";
import { api, AuthClient, type CloudInfo, type GpuKeys, type Session } from "./session";

export interface Cloud {
  /** Null until known, or when this server doesn't offer cloud GPUs. */
  info: CloudInfo | null;
  /** The team's key status (admins only; null for everyone else or until loaded). */
  keys: GpuKeys | null;
  reloadKeys: () => void;
  setKeys: (k: GpuKeys) => void;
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

  return { info, keys, reloadKeys, setKeys };
}
