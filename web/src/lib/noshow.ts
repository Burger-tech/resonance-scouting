/**
 * Whether a missing robot was ever in its match.
 *
 * The Blue Alliance has no "didn't show up" mark: a robot that stayed in the
 * pit looks the same there as one that drove and never climbed. What gives it
 * away is the video. AI follows a robot that played for at least a few seconds
 * even when it does badly, and one that didn't for none. Of 816 robots at
 * 2026cur, five were under two seconds and the next had four. Two of the five
 * are disqualified on TBA, and the other three aren't in their match videos;
 * nor is 7737 in 2026code's Q31, with 0.4 seconds.
 *
 * TBA then settles it: a robot it disqualified, as some no-shows are, didn't
 * play; one it gave a climb or auto credit did. A disqualification by itself
 * says nothing, because robots that played get them too.
 */
import type { TbaMatch } from "./tba";
import type { ReportFeed } from "./useReports";

/** Two seconds of the 160 in a match, as Parallax's share of it tracked. */
const SEEN = 2 / 160;
/** With fewer of the other five followed properly, the video is the likelier problem. */
const OTHERS = 3;

export interface Presence {
  /** "yes" when TBA backs up what the video shows, "probably" from the video alone. */
  absent?: "yes" | "probably";
  /** TBA has it disqualified in this match. */
  dq: boolean;
}

/** Looks a robot in a match up. Without TBA's matches it goes by the video alone. */
export function presence(feed: Pick<ReportFeed, "ai" | "reports">, official: TbaMatch[] = []) {
  const followed = new Map<string, number>();
  const unseen = new Set<string>();
  for (const a of feed.ai)
    for (const m of a.matches) {
      if (m.counted) followed.set(m.match, (followed.get(m.match) ?? 0) + 1);
      else if (m.coverage != null && m.coverage < SEEN) unseen.add(`${m.match}/${a.team}`);
    }
  const reported = new Set(feed.reports.map((r) => `${r.matchNumber}/${r.robotNumber}`));
  const games = new Map(official.map((m) => [m.label, m]));
  return (match: string, team: string): Presence => {
    const game = games.get(match);
    const side = [game?.red, game?.blue].find((s) => s?.teams.includes(team));
    const dq = !!side?.dq?.includes(team);
    const key = `${match}/${team}`;
    if (!unseen.has(key) || (followed.get(match) ?? 0) < OTHERS || reported.has(key) || side?.credited?.includes(team)) return { dq };
    return { absent: dq ? "yes" : "probably", dq };
  };
}
