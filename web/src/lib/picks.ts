/**
 * The pick list's groups and order. A team's group is on its own `pick-`
 * document; the order is one list on the event, which every group is cut from.
 */
import { useMemo, useRef, useState } from "react";
import type { Patch, PickEntry, Write } from "./events";
import type { Marks } from "./marks";
import type { ReportFeed } from "./useReports";

export type Group = "first" | "second" | "undecided" | "avoid";
export const GROUPS: { group: Group; title: string; empty: string }[] = [
  { group: "first", title: "First picks", empty: "Drag teams here, or press 1st on a team." },
  { group: "second", title: "Second picks", empty: "Drag teams here, or press 2nd on a team." },
  { group: "undecided", title: "Undecided", empty: "Every team is in a group." },
  { group: "avoid", title: "Don't pick", empty: "Drag teams here, or press No on a team." },
];

export const groupOf = (p: PickEntry | undefined): Group =>
  p?.avoid ? "avoid" : p?.preference === "First" ? "first" : p?.preference === "Second" ? "second" : "undecided";

/** `avoid` is its own field, not a preference, so dashboards from before it existed still read the entry. */
export const groupPatch = (g: Group): Partial<PickEntry> => ({
  preference: g === "first" ? "First" : g === "second" ? "Second" : "Any",
  avoid: g === "avoid",
  // Favorites get alerts, which a team you won't pick doesn't need.
  ...(g === "avoid" && { favorite: false }),
});

/**
 * The saved order after putting `team` just before (or after) `anchor` in its
 * group, or at the end without one. `group` is the group as it's on screen.
 * Only teams down to the lowest hand-placed one are saved: everyone below them
 * keeps following the ranking. Other groups' teams stay where they were.
 */
export function moveInOrder(saved: string[], group: string[], team: string, anchor?: string, after = false): string[] {
  const at = (t: string) => (saved.includes(t) ? saved.indexOf(t) : saved.length);
  // Sorted by the newest saved order, so another coordinator's move just before isn't undone.
  const next = group.filter((t) => t !== team).sort((a, b) => at(a) - at(b));
  const spot = anchor && next.includes(anchor) ? next.indexOf(anchor) + (after ? 1 : 0) : next.length;
  next.splice(spot, 0, team);
  const placed = next.slice(0, 1 + Math.max(spot, next.map((t) => saved.includes(t)).lastIndexOf(true)));
  const slots = new Set(placed);
  return [...saved.flatMap((t) => (slots.has(t) ? [placed.shift()!] : [t])), ...placed];
}

/** How long a saved change stays on screen by itself, while the database sends it back. */
const HOLD_MS = 4000;
type Held = { id: number; team?: string; pick?: Partial<PickEntry>; order?: string[] };

/**
 * Pick list changes show at once instead of after a round trip to the
 * database, and go back if saving fails. Changes to one document are sent in
 * turn, so a quick undo can't be overtaken by what it undoes. "Taken" marks go
 * through `marks` instead, which also works offline.
 */
export function usePickEdits(feed: ReportFeed, write: Write | undefined, marks?: Marks) {
  const [held, setHeld] = useState<Held[]>([]);
  const [error, setError] = useState("");
  const count = useRef(0);
  const sending = useRef(new Map<string, Promise<void>>());

  const view = useMemo<ReportFeed>(() => {
    const marked: Omit<Held, "id">[] = (marks?.shown ?? []).filter((m) => m.event === (feed.event ?? "")).map((m) => ({ team: m.team, pick: { selected: m.selected } }));
    if (!held.length && !marked.length) return feed;
    const picks = new Map(feed.picks?.map((p) => [p.team, p]));
    let order = feed.plan?.order;
    for (const h of [...marked, ...held]) {
      if (h.team) picks.set(h.team, { ...(picks.get(h.team) ?? { type: "pick", team: h.team, event: feed.event ?? "" }), ...h.pick });
      if (h.order) order = h.order;
    }
    return { ...feed, picks: [...picks.values()], plan: feed.plan && { ...feed.plan, order: order ?? [] } };
  }, [feed, held, marks?.shown]);

  async function send(docId: string, patch: Patch, change: Omit<Held, "id">) {
    if (!write) return;
    const id = ++count.current;
    const drop = () => setHeld((h) => h.filter((x) => x.id !== id));
    setError("");
    setHeld((h) => [...h, { id, ...change }]);
    const sent = (sending.current.get(docId) ?? Promise.resolve()).catch(() => {}).then(() => write(docId, patch));
    sending.current.set(docId, sent);
    try {
      await sent;
      setTimeout(drop, HOLD_MS);
    } catch (e) {
      drop();
      setError((e as Error).message || "That didn't save. Try again.");
    }
  }

  /** Changes the order, worked out again from the newest saved event when it's sent. */
  const reorderEvent = (change: (event: Record<string, unknown> | null) => { order: string[] }) =>
    send("event-" + feed.event, change, { order: change(view.plan ?? null).order });

  const patch = (team: string, pick: Partial<PickEntry>) =>
    void send("pick-" + (feed.event || "unassigned") + "-" + team, { type: "pick", team, event: feed.event ?? "", ...pick }, { team, pick });

  return {
    view,
    error,
    /** Changes one team's entry. */
    patch,
    /** Marks a team taken, or puts it back. */
    mark: (team: string, taken: boolean) =>
      marks ? marks.mark(feed.event ?? "", team, taken, !!view.picks?.find((p) => p.team === team)?.selected) : patch(team, { selected: taken }),
    reorder: (change: (saved: string[]) => string[]) =>
      void reorderEvent((cur) => ({ order: change(Array.isArray(cur?.order) ? cur.order.filter((t): t is string => typeof t === "string") : []) })),
    /** The same for a change that has to check the event itself first. */
    reorderEvent,
  };
}
export type PickEdits = ReturnType<typeof usePickEdits>;
