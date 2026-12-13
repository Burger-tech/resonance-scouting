import { useEffect, useRef, useState } from "react";
import type { MatchReport } from "./types";

/**
 * Tracks reports that arrived after the first load, so the UI can highlight
 * them and announce "N new reports". Resets when the data source changes.
 */
export function useFresh(reports: MatchReport[], sourceKey: string, ready: boolean) {
  const seen = useRef<Set<string> | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [unseen, setUnseen] = useState(0);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  useEffect(() => {
    seen.current = null;
    setFresh(new Set());
    setUnseen(0);
  }, [sourceKey]);

  useEffect(() => {
    if (!ready) return;
    if (seen.current === null) {
      seen.current = new Set(reports.map((r) => r.id));
      return;
    }
    const added = reports.filter((r) => !seen.current!.has(r.id)).map((r) => r.id);
    if (added.length === 0) return;
    added.forEach((id) => seen.current!.add(id));
    setFresh((prev) => new Set([...prev, ...added]));
    setUnseen((u) => u + added.length);
    timers.current.push(
      setTimeout(() => {
        setFresh((prev) => {
          const next = new Set(prev);
          added.forEach((id) => next.delete(id));
          return next;
        });
      }, 8_000),
    );
  }, [reports, ready]);

  return { fresh, unseen, clearUnseen: () => setUnseen(0) };
}
