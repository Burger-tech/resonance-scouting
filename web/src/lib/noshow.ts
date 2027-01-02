/**
 * Whether a missing robot was ever in its match.
 *
 * Nothing says so for certain. The Blue Alliance has no "didn't show up" mark: a
 * robot that stayed in the pit looks the same there as one that drove and never
 * climbed. AI following a robot for no time at all is a hint, and only a hint:
 * at 2026code it never saw 1410 in Q16, which wasn't there, nor 1799 in Q32,
 * which sat where only a corner camera could see it. So that robot stays on the
 * list as one AI never saw, for a person to settle.
 *
 * It's settled without one when The Blue Alliance also has the robot
 * disqualified in that match, as some no-shows are. A disqualification by itself
 * says nothing, because robots that played get them too. A climb or auto credit
 * says it did play.
 */
import { didntPlay } from "./rechecks";
import type { TbaMatch } from "./tba";
import type { ReportFeed } from "./useReports";

/** Two seconds of the 160 in a match, as Parallax's share of it tracked. */
const SEEN = 2 / 160;
/** With fewer of the other five followed properly, the video is the likelier problem. */
const OTHERS = 3;

export interface Presence {
  /** It didn't play: "said" by an admin, or from the "tba" disqualification of a robot AI never saw. */
  absent?: "said" | "tba";
  /** AI never saw it while it followed the others: it wasn't there, or was out of the camera's view. */
  unseen?: boolean;
  /** The Blue Alliance has it disqualified in this match. */
  dq?: boolean;
}

/** Looks a robot in a match up. Without The Blue Alliance's matches it goes by the video and what people said. */
export function presence(feed: Pick<ReportFeed, "ai" | "reports" | "rechecks">, event: string, official: TbaMatch[] = []) {
  const followed = new Map<string, number>();
  const unseen = new Set<string>();
  for (const a of feed.ai)
    for (const m of a.matches) {
      if (m.counted) followed.set(m.match, (followed.get(m.match) ?? 0) + 1);
      else if (m.coverage != null && m.coverage < SEEN) unseen.add(`${m.match}/${a.team}`);
    }
  const reported = new Set(feed.reports.map((r) => `${r.matchNumber}/${r.robotNumber}`));
  const games = new Map(official.map((m) => [m.label, m]));
  const said = didntPlay(feed, event);
  return (match: string, team: string): Presence => {
    const key = `${match}/${team}`;
    if (said.has(key)) return { absent: "said" };
    const game = games.get(match);
    const side = [game?.red, game?.blue].find((s) => s?.teams.includes(team));
    const dq = side?.dq?.includes(team) ? { dq: true } : {};
    if (!unseen.has(key) || (followed.get(match) ?? 0) < OTHERS || reported.has(key) || side?.credited?.includes(team)) return dq;
    return dq.dq ? { absent: "tba", dq: true } : { unseen: true };
  };
}
