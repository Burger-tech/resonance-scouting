import { planSchema, type Plan } from "./events";
import type { AiInsights } from "./teamdocs";
import { NORMAL_STATUS, type AiHeatmap, type AiMatchPaths, type AiStats, type GpuStatus, type MatchReport, type PitReport } from "./types";

const TEAMS = ["9068", "1619", "2240", "3289", "4499", "5493", "6391", "7485", "8334", "1157", "2083", "3200"];
const SCOUTS = ["Avery", "Jordan", "Sam", "Riley", "Quinn", "Morgan"];
const SPECIAL = [
  NORMAL_STATUS,
  NORMAL_STATUS,
  NORMAL_STATUS,
  NORMAL_STATUS,
  NORMAL_STATUS,
  "Tipped Over + Lost Connection / Died",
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
        ...(m % 4 === i % 4 && { defense: true }),
        text: pick(NOTES),
        timestamp: ts,
      });
    });
  }
  return reports;
}

const DEMO_EVENT = "2026demo";

/** A day of matches around the demo reports, with the same alliances as the demo robot paths. */
export function demoPlan(now = Date.now()): Plan {
  const rand = rng(48);
  const reports = demoReports(now);
  const roster = [...TEAMS, "4146", "5726", "6814", "7660"];
  const schedule = Array.from({ length: 48 }, (_, i) => {
    const match = String(i + 1);
    const seen = reports.filter((r) => r.matchNumber === match).map((r) => r.robotNumber);
    const rest = [...roster].sort(() => rand() - 0.5).filter((t) => !seen.includes(t));
    const side = (odd: number) => seen.filter((_, k) => k % 2 === odd);
    const [red, blue] = [side(1), side(0)].map((s) => [...s, ...rest.splice(0, 3 - s.length)]);
    return { match, teams: [...red!, ...blue!], time: Math.floor((now + (i - 13.4) * 9 * 60_000) / 1000) };
  });
  return planSchema.parse({ type: "event", event: DEMO_EVENT, title: "Demo Regional", roster: roster.sort((a, b) => Number(a) - Number(b)), schedule });
}

/** Pit visits for most demo teams, so the Pit page has a checklist to show. */
export function demoPits(now = Date.now()): PitReport[] {
  const rand = rng(2102);
  const drives = ["Swerve", "Swerve", "Swerve", "Tank", "Mecanum"];
  const ends = ["High climb", "Mid climb", "Low climb", "Park", "None"];
  return TEAMS.slice(0, 8).map((team, i) => ({
    id: `demo-pit-${team}`,
    team,
    scouterName: SCOUTS[(i + 2) % SCOUTS.length]!,
    scoutingTeam: "9068",
    timestamp: now - (8 - i) * 41 * 60_000,
    drivetrain: drives[Math.floor(rand() * drives.length)]!,
    weightLb: Math.round(95 + rand() * 30),
    autoStarts: ["Left", "Center", "Right"].filter(() => rand() > 0.4),
    autoRoutines: ["1", "2", "3+"][Math.floor(rand() * 3)]!,
    scoring: ["Shoots from anywhere in the zone", "Close-range shots only", "Feeds partners from midfield", ""][i % 4]!,
    endgame: ends[Math.floor(rand() * ends.length)]!,
    notes: ["", "Swapping an intake belt; should be fine by quals.", "Very experienced drive team.", ""][i % 4]!,
  }));
}

/** Parallax-style results for the demo teams. */
export function demoAi(now = Date.now()): AiStats[] {
  const rand = rng(1241);
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const rows = TEAMS.map((team) => {
    const skill = 0.6 + rand() * 1.8;
    const matches = Array.from({ length: 6 }, (_, k) => {
      const m = 1 + k * 2 + Math.floor(rand() * 2);
      const coverage = r2(0.45 + rand() * 0.5);
      return {
        key: `${DEMO_EVENT}_qm${m}`,
        match: String(m),
        level: "qm",
        alliance: rand() > 0.5 ? "red" : "blue",
        station: 1 + Math.floor(rand() * 3),
        coverage,
        counted: coverage > 0.5,
        cyclesTeleop: Math.round(skill * 2 + rand() * 2),
        cyclesAuto: Math.round(rand() * 2),
        avgSpeed: r2(0.8 + skill * 0.3 + rand() * 0.2),
        movingFrac: r2(0.5 + rand() * 0.35),
        oppSideS: Math.round(rand() * (team === "6391" ? 40 : 8)),
        autoCoverage: r2(0.6 + rand() * 0.4),
        routine: Math.floor(rand() * 2),
      };
    });
    const avg = (get: (m: (typeof matches)[number]) => number) => r2(matches.reduce((a, m) => a + get(m), 0) / matches.length);
    const start: [number, number] = [3.5 + rand() * 0.3, 1 + rand() * 6];
    const path: [number, number][] = Array.from({ length: 24 }, (_, i) => {
      const t = i / 23;
      return [r2(start[0] + Math.sin(t * Math.PI) * (2 + skill)), r2(start[1] + (4 - start[1]) * t * 0.6)];
    });
    return {
      id: `ai-${DEMO_EVENT}-${team}`,
      event: DEMO_EVENT,
      team,
      generatedAt: new Date(now - 4 * 60_000).toISOString(),
      updatedAt: now - 4 * 60_000,
      metrics: ["auto_paths", "cycles", "defense", "movement"],
      summary: {
        matches: matches.length,
        counted: matches.filter((m) => m.counted).length,
        lowData: false,
        coverage: avg((m) => m.coverage),
        avgSpeed: avg((m) => m.avgSpeed),
        movingFrac: avg((m) => m.movingFrac),
        topSpeed: r2(2 + skill * 0.4),
        cyclesTeleop: avg((m) => m.cyclesTeleop),
        cyclesAuto: avg((m) => m.cyclesAuto),
        cyclesPerMin: r2(avg((m) => m.cyclesTeleop) / 2.3),
        cycleS: Math.round(28 - skill * 6),
        oppSideS: avg((m) => m.oppSideS),
        oppSideFrac: r2(avg((m) => m.oppSideS) / 140),
        matchesLong: matches.filter((m) => m.oppSideS >= 15).length,
        autoPaths: 5,
        autoRoutines: 2,
        ownZoneFrac: team === "6391" ? 0.38 : 0.62,
        neutralZoneFrac: team === "6391" ? 0.27 : 0.33,
        oppZoneFrac: team === "6391" ? 0.35 : 0.05,
      },
      ranks: {} as AiStats["ranks"],
      routines: [{ id: 0, count: 4, durationS: 18.5, path }],
      heatmap: demoHeatmap(rand, skill, team === "6391"),
      field: [16.541, 8.069] as [number, number],
      matches,
    };
  });
  for (const [metric, key] of [["cycles", "cyclesPerMin"], ["movement", "avgSpeed"], ["defense", "oppSideFrac"]] as const) {
    [...rows]
      .sort((a, b) => (b.summary[key] ?? 0) - (a.summary[key] ?? 0))
      .forEach((r, i) => (r.ranks[metric] = { rank: i + 1, of: rows.length }));
  }
  return rows;
}

/** A short sample, with gaps on the board for teams the agent hasn't ranked. */
export function demoAiInsights(now = Date.now(), event = DEMO_EVENT): AiInsights {
  return {
    _id: `ai-insights-${event}`,
    type: "ai-insights",
    version: 1,
    event,
    ownTeam: "9068",
    generatedAt: now - 3 * 60_000,
    model: "Qwen3-4B",
    device: "cuda",
    seconds: 18,
    inputsHash: "demo",
    source: "llm",
    rankings: [
      { team: "4499", rank: 1, baselineRank: 2, reason: "Can shoot from across the zone and leave the close shots to a partner." },
      { team: "9068", rank: 2, baselineRank: 1, reason: "Flexible shooting range gives the drive team several ways around traffic." },
      { team: "2240", rank: 3, baselineRank: 3, reason: "Experienced drivers can keep partners supplied from midfield." },
      { team: "6391", rank: 4, baselineRank: 4, reason: "Spends more time on the far side than most. Check the replay for defense." },
    ],
    picks: [
      { team: "2240", rank: 1, role: "first", reason: "Can feed from midfield while 9068 stays in scoring range." },
      { team: "4499", rank: 2, role: "either", reason: "Another shooter if we split the zone. Check auto lanes first." },
      { team: "6391", rank: 3, role: "second", reason: "Could cover defense while 9068 scores." },
    ],
    summary: "Look for a partner who can feed our shooter without crossing its path.",
    notes: ["Check starting positions with the drivers."],
  };
}

/** One busy rented RTX 5090 with half an hour of history. */
export function demoGpus(now = Date.now()): GpuStatus[] {
  const rand = rng(5090);
  const t0 = Math.floor(now / 1000);
  const history = Array.from({ length: 120 }, (_, i) => {
    const t = t0 - (119 - i) * 15;
    const busy = (i % 22) < 19; // a match every ~5.5 minutes, short idle gaps between
    const util = busy ? Math.round(18 + rand() * 30) : Math.round(rand() * 4);
    return [t, util, busy ? Math.round(11_500 + rand() * 1_800) : 2_100, busy ? Math.round(58 + rand() * 9) : 41, busy ? Math.round(240 + rand() * 120) : 38, busy ? Math.round(55 + rand() * 30) : 6];
  });
  const end = history[history.length - 1]!;
  const last = { util: end[1] ?? null, mem: end[2] ?? null, temp: end[3] ?? null, power: end[4] ?? null, cpu: end[5] ?? null };
  return [
    {
      id: "gpu-vast-5090",
      name: "Vast RTX 5090",
      host: "c8a1f2e4b9d0",
      provider: "vast",
      agentVersion: "1.0.0",
      updatedAt: now - 6_000,
      startedAt: now - 3 * 3_600_000 - 12 * 60_000,
      intervalS: 15,
      costPerHour: 0.77,
      gpus: [
        {
          index: 0,
          name: "NVIDIA GeForce RTX 5090",
          util: last.util,
          memUsedMb: last.mem,
          memTotalMb: 32_607,
          tempC: last.temp,
          powerW: last.power,
          powerLimitW: 575,
          fanPct: 34,
          clockMhz: 2_610,
        },
      ],
      gpuError: null,
      cpu: { cores: 16, util: last.cpu, load1: 9.4 },
      memory: { usedMb: 41_200, totalMb: 128_000, container: true },
      disk: { path: "/workspace", usedGb: 48.2, totalGb: 120 },
      parallax: {
        url: "http://127.0.0.1:8004",
        reachable: true,
        error: null,
        event: DEMO_EVENT,
        eventName: "Demo Regional",
        job: { id: "j15", status: "processing", match: `${DEMO_EVENT}_qm15`, progress: 0.43, message: "Tracking robots", startedAt: now - 140_000, jevUsd: 0.03 },
        analysed: 14,
        failed: 1,
        scheduled: 72,
        avgMatchS: 312,
        lastDoneAt: now - 160_000,
        recent: [14, 13, 12, 11, 10, 9].map((m, i) => ({
          match: `${DEMO_EVENT}_qm${m}`,
          status: m === 11 ? "error" : "complete",
          seconds: m === 11 ? 41 : Math.round(290 + rand() * 50),
          at: now - 160_000 - i * 330_000,
        })),
        teams: [...TEAMS, "4146", "5726", "6814", "7660"].sort((a, b) => Number(a) - Number(b)),
        lastImport: { at: now - 150_000, event: DEMO_EVENT, teams: TEAMS.length, written: 6, matches: 14, error: null },
      },
      history,
      role: null,
      runner: null,
      rentedBy: null,
      podStatus: null,
    },
  ];
}

/** Time spent around a home spot, with trips to the neutral zone (or the far side, for a defender). */
function demoHeatmap(rand: () => number, skill: number, defender: boolean): AiHeatmap {
  const cellM = 0.5;
  const home: [number, number] = [2 + rand() * 1.5, 1.5 + rand() * 5];
  const away: [number, number] = defender ? [13.5, 2 + rand() * 4] : [6 + skill, 1.5 + rand() * 5];
  const cells: [number, number, number][] = [];
  for (let ix = 0; ix < 33; ix++) {
    for (let iy = 0; iy < 16; iy++) {
      const x = (ix + 0.5) * cellM;
      const y = (iy + 0.5) * cellM;
      const near = (c: [number, number], r: number) => Math.exp(-((x - c[0]) ** 2 + (y - c[1]) ** 2) / (2 * r * r));
      const s = 40 * near(home, 1.1) + 18 * near(away, 1.4) + 4 * near([(home[0] + away[0]) / 2, (home[1] + away[1]) / 2], 2);
      if (s > 0.6) cells.push([ix, iy, Math.round(s * 10) / 10]);
    }
  }
  return { cellM, seconds: Math.round(cells.reduce((a, c) => a + c[2], 0)), cells };
}

/** Robot paths for the demo matches: each robot loops between its zone and the middle. */
export function demoAiMatches(now = Date.now()): AiMatchPaths[] {
  const lineups = new Map<string, string[]>();
  for (const r of demoReports(now)) lineups.set(r.matchNumber, [...(lineups.get(r.matchNumber) ?? []), r.robotNumber]);
  return [...lineups.entries()].slice(0, 10).map(([match, teams], m) => {
    const rand = rng(700 + m);
    return {
      id: `ai-match-${DEMO_EVENT}-qm${match}`,
      event: DEMO_EVENT,
      key: `${DEMO_EVENT}_qm${match}`,
      match,
      field: [16.541, 8.069],
      autoS: 20,
      updatedAt: now - 5 * 60_000,
      robots: teams.map((team, i) => {
        const red = i % 2 === 1;
        const wall = (x: number) => (red ? 16.541 - x : x);
        const lane = 1.2 + ((i >> 1) % 3) * 2.8 + rand() * 0.6;
        const reach = 4 + rand() * 4;
        const loop = (k: number, n: number) =>
          Array.from({ length: n }, (_, j) => {
            const t = (k + j / (n - 1)) * Math.PI;
            return [Math.round(wall(2 + (reach * (1 - Math.cos(t))) / 2) * 100) / 100, Math.round((lane + Math.sin(t * 1.7) * 0.9) * 100) / 100] as [number, number];
          });
        return {
          team,
          alliance: red ? "red" : "blue",
          station: 1 + (i >> 1),
          seenS: Math.round(110 + rand() * 40),
          // Auto 0–11 s; then a teleop loop every 40 s, each driven at a point a second.
          pieces: [
            { auto: true, points: loop(0, 12), times: Array.from({ length: 12 }, (_, j) => j) },
            ...[1, 3, 5].map((k, n) => ({ auto: false, points: loop(k, 16), times: Array.from({ length: 16 }, (_, j) => 25 + n * 40 + j) })),
          ],
        };
      }),
    };
  });
}
