import { NORMAL_STATUS, type MatchReport } from "./types";

const TEAMS = ["9068", "1619", "2240", "3289", "4499", "5493", "6391", "7485", "8334", "1157", "2083", "3200"];
const SCOUTS = ["Avery", "Jordan", "Sam", "Riley", "Quinn", "Morgan"];
const SPECIAL = [
  NORMAL_STATUS,
  NORMAL_STATUS,
  NORMAL_STATUS,
  NORMAL_STATUS,
  NORMAL_STATUS,
  "Played Heavy Defense",
  "Lost Connection / Died",
  "Broke Down (Mechanical)",
  "Tipped Over",
];
const NOTES = [
  "",
  "",
  "Fast cycles from the source.",
  "Struggled to line up in auto.",
  "Great driver, quick climb.",
  "Intake jammed twice.",
  "Strong defense on red side.",
  "",
];

/** Deterministic PRNG so demo data is stable between reloads. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** Sample reports in the exact shape the tablets write, for trying the UI without a server. */
export function demoReports(now = Date.now()): MatchReport[] {
  const rand = rng(9068);
  const pick = <T,>(arr: T[]) => arr[Math.floor(rand() * arr.length)] as T;
  const skill = new Map(TEAMS.map((t) => [t, 1.5 + rand() * 3]));
  const reports: MatchReport[] = [];
  const matches = 14;
  for (let m = 1; m <= matches; m++) {
    const lineup = [...TEAMS].sort(() => rand() - 0.5).slice(0, 6);
    lineup.forEach((robot, i) => {
      if (rand() < 0.12) return; // not every robot gets scouted
      const base = skill.get(robot) ?? 3;
      const clamp = (v: number) => String(Math.max(1, Math.min(5, Math.round(v))));
      const ts = now - (matches - m) * 9 * 60_000 - i * 20_000;
      reports.push({
        id: `demo-${m}-${robot}`,
        matchNumber: String(m),
        scouterName: SCOUTS[i] ?? pick(SCOUTS),
        scoutingTeam: "9068",
        robotNumber: robot,
        autoPerformance: clamp(base - 0.5 + rand() * 1.6 - 0.8),
        pointScoring: clamp(base + rand() * 1.6 - 0.8),
        special: pick(SPECIAL),
        text: pick(NOTES),
        timestamp: ts,
      });
    });
  }
  return reports;
}
