import { describe, expect, it } from "vitest";
import { demoAi, demoGpus, demoPits } from "./demo";
import {
  blankPitForm,
  buildPitDoc,
  currentAi,
  eventRoster,
  gpuGone,
  gpuOnline,
  latestPits,
  matchName,
  pitChecklist,
  pitFormFrom,
  pitSummary,
  removal,
  restoration,
  scoutingMode,
  sessionCost,
  sessionDuration,
  toAiMatch,
  toAiStats,
  toGpuStatus,
  toPitReport,
  toTeamSettings,
  toUsbSync,
  usbRunning,
  usbTabletState,
  validatePit,
} from "./teamdocs";
import type { GpuStatus } from "./types";
import { TeamDocs } from "./useReports";

const NOW = 1_750_000_000_000;

/** What resonance_agent.py writes for one team (trimmed). */
const aiDoc = {
  _id: "ai-2026test-254",
  _rev: "3-x",
  type: "ai",
  source: "parallax",
  schema: 1,
  event: "2026test",
  team: "254",
  generatedAt: "2026-03-07T18:00:00Z",
  metrics: ["cycles", "movement"],
  summary: { cyclesTeleop: 7.5, cyclesPerMin: 3.1, avgSpeed: 1.42, lowData: false, matches: 6, counted: 5, coverage: "lots" },
  ranks: { cycles: { rank: 2, of: 40 }, movement: { rank: null, of: 40 }, junk: "x" },
  routines: [{ id: 0, count: 4, durationS: 14.2, path: [[0.5, 1], [3, 2.5], ["x", 1]] }],
  field: [16.54, 8.07],
  heatmap: { cellM: 0.5, nx: 34, ny: 17, seconds: 30, cells: [[1, 5, 10], [2, 5, 20], [3, "x", 1]] },
  matches: [{ key: "2026test_qm3", match: "3", level: "qm", alliance: "red", station: 2, cyclesTeleop: 8, counted: true }, "nope"],
  updatedAt: NOW - 1000,
};

const gpuDoc = (over: Record<string, unknown> = {}) => ({
  _id: "gpu-vast-5090",
  type: "gpu",
  name: "Vast 5090",
  updatedAt: NOW - 5_000,
  startedAt: NOW - 2 * 3_600_000,
  intervalS: 15,
  costPerHour: 0.75,
  gpus: [{ index: 0, name: "NVIDIA GeForce RTX 5090", util: 41, memUsedMb: 12_000, memTotalMb: 32_607, tempC: 61, powerW: 300, powerLimitW: 575, fanPct: 30, clockMhz: 2600 }],
  memory: { usedMb: 40_000, totalMb: 128_000, container: true },
  parallax: { url: "http://127.0.0.1:8004", reachable: true, event: "2026test", analysed: 3, failed: 0, scheduled: 60, teams: [254, "1241", "frc9", "2102"], recent: [] },
  history: [[1_750_000_000, 40, 12_000, 60, 290, 55], ["bad"], [1_750_000_015, null, 12_100, 61, NaN, 57]],
  ...over,
});

describe("team document parsers", () => {
  it("reads AI results and drops what doesn't fit", () => {
    const ai = toAiStats(aiDoc)!;
    expect(ai).toMatchObject({ id: "ai-2026test-254", event: "2026test", team: "254", field: [16.54, 8.07] });
    expect(ai.summary).toMatchObject({ cyclesTeleop: 7.5, avgSpeed: 1.42, lowData: false, matches: 6 });
    expect(ai.summary.coverage ?? null).toBeNull();
    expect(ai.ranks.cycles).toEqual({ rank: 2, of: 40 });
    expect(ai.ranks.movement).toEqual({ rank: null, of: 40 });
    expect(ai.ranks.junk).toBeUndefined();
    expect(ai.routines[0]!.path).toEqual([
      [0.5, 1],
      [3, 2.5],
    ]);
    expect(ai.matches).toHaveLength(1);
    expect(ai.heatmap).toEqual({ cellM: 0.5, seconds: 30, cells: [[1, 5, 10], [2, 5, 20]] });
    expect(toAiStats({ ...aiDoc, heatmap: { cellM: 0, cells: [[1, 1, 1]] } })!.heatmap).toBeNull();
    expect(toAiStats({ ...aiDoc, type: "match" })).toBeNull();
  });

  it("reads a match's robot paths", () => {
    const doc = {
      _id: "ai-match-2026test-qm3",
      type: "ai-match",
      event: "2026test",
      key: "2026test_qm3",
      match: "3",
      field: [16.541, 8.069],
      updatedAt: NOW,
      robots: [
        { team: "254", alliance: "red", station: 2, seenS: 120, pieces: [{ auto: true, points: [[1, 2], [2, 3], ["x", 1]] }, { auto: false, points: [[4, 4]] }] },
        { team: "", alliance: "blue", pieces: [] },
        { team: 9068, alliance: "green", pieces: "nope" },
      ],
    };
    const m = toAiMatch(doc)!;
    expect(m).toMatchObject({ id: "ai-match-2026test-qm3", event: "2026test", key: "2026test_qm3", match: "3", field: [16.541, 8.069] });
    expect(m.robots).toEqual([
      { team: "254", alliance: "red", station: 2, seenS: 120, pieces: [{ auto: true, points: [[1, 2], [2, 3]] }] },
      { team: "9068", alliance: null, station: null, seenS: null, pieces: [] },
    ]);
    expect(toAiMatch({ ...doc, type: "ai" })).toBeNull();
    expect(toAiStats(doc)).toBeNull();
  });

  it("keeps each point's match time only when every point has one, in order", () => {
    const doc = (times: unknown) => ({
      type: "ai-match",
      event: "2026test",
      key: "2026test_qm3",
      autoS: 20,
      robots: [{ team: "254", pieces: [{ auto: true, points: [[1, 2], [2, 3], [3, 3]], times }] }],
    });
    const piece = (times: unknown) => toAiMatch(doc(times))!.robots[0]!.pieces[0]!;
    expect(piece([0, 1, 2.5]).times).toEqual([0, 1, 2.5]);
    expect(toAiMatch(doc(null))!.autoS).toBe(20);
    expect(piece([0, 1]).times).toBeUndefined();
    expect(piece([0, 2, 1]).times).toBeUndefined();
    expect(piece([0, "1", 2]).times).toBeUndefined();
  });

  it("reads GPU status with its history and the event's teams", () => {
    const g = toGpuStatus(gpuDoc())!;
    expect(g.gpus[0]).toMatchObject({ util: 41, memTotalMb: 32_607 });
    expect(g.history).toEqual([
      [1_750_000_000, 40, 12_000, 60, 290, 55],
      [1_750_000_015, null, 12_100, 61, null, 57],
    ]);
    expect(g.parallax?.teams).toEqual(["254", "1241", "2102"]);
    expect(toGpuStatus({ ...gpuDoc(), updatedAt: "soon" })).toBeNull();
  });

  it("reads a runner's controls and the GPUs it rented", () => {
    const coordinator = toGpuStatus(
      gpuDoc({
        _id: "gpu-home-server",
        role: "coordinator",
        gpus: [],
        runner: {
          id: "home-server",
          controlId: "runner-home-server",
          state: "running",
          step: "live",
          event: "2026cocc",
          gpu: "NVIDIA GeForce RTX 5090",
          count: 2,
          hours: 8,
          startedAt: NOW - 3_600_000,
          handled: "c1",
          log: ["up", 7, "live"],
          limits: { gpus: ["NVIDIA GeForce RTX 5090", 3], maxPods: 2.7, maxHours: "ten" },
          pods: [{ id: "pod-a", status: "ready", costPerHour: 0.89, cost: 0.89, match: "2026cocc_qm7" }, { status: "ready" }],
          cost: 0.89,
        },
      }),
    )!;
    expect(coordinator.role).toBe("coordinator");
    expect(coordinator.runner).toMatchObject({ id: "home-server", state: "running", event: "2026cocc", count: 2, handled: "c1", log: ["up", "live"] });
    expect(coordinator.runner?.limits).toEqual({ gpus: ["NVIDIA GeForce RTX 5090"], maxPods: 2, maxHours: 10 });
    expect(coordinator.runner?.pods).toEqual([{ id: "pod-a", status: "ready", gpu: null, costPerHour: 0.89, cost: 0.89, match: "2026cocc_qm7" }]);
    expect(toGpuStatus(gpuDoc({ runner: { id: "home-server", state: "exploded" } }))!.runner?.state).toBe("idle");
    expect(coordinator.runner?.mode).toBe("runpod");
    const local = toGpuStatus(gpuDoc({ runner: { id: "team-pc", mode: "local", state: "idle", limits: { gpus: [], maxPods: 1, maxHours: 12, local: true } } }))!;
    expect(local.runner).toMatchObject({ mode: "local", limits: { gpus: [], maxPods: 1, maxHours: 12, local: true } });
    expect(toGpuStatus(gpuDoc({ runner: { id: "../_users" } }))!.runner).toBeNull();
    expect(toGpuStatus(gpuDoc({ runner: "home-server" }))!.runner).toBeNull();

    const pod = toGpuStatus(gpuDoc({ _id: "gpu-home-server-pod-a", role: "rented", rentedBy: "home-server", podStatus: "bootstrapping" }))!;
    expect(pod).toMatchObject({ role: "rented", rentedBy: "home-server", podStatus: "bootstrapping", runner: null });
  });

  it("reads pit reports and team settings", () => {
    const pit = toPitReport({ _id: "p-254-1-aa", type: "pit", team: 254, scouterName: "Ada", timestamp: NOW, drivetrain: "Swerve", weightLb: "heavy", autoStarts: ["Left", 3] })!;
    expect(pit).toMatchObject({ team: "254", drivetrain: "Swerve", weightLb: null, autoStarts: ["Left"] });
    expect(toPitReport({ type: "pit", team: "", timestamp: NOW })).toBeNull();
    expect(toPitReport({ type: "pit", team: "0254", timestamp: NOW })?.team).toBe("254");
    expect(toTeamSettings({ _id: "team-settings", matchScouting: "ai", updatedAt: NOW })).toMatchObject({ matchScouting: "ai" });
    expect(toTeamSettings({ _id: "team-settings", matchScouting: "robots" })!.matchScouting).toBe("both");
    expect(toTeamSettings({ _id: "team-settings", gpuSource: "own", gpuSourceAt: NOW, gpuSourceBy: "Ada" })).toMatchObject({ gpuSource: "own", gpuSourceAt: NOW, gpuSourceBy: "Ada" });
    expect(toTeamSettings({ _id: "team-settings", gpuSource: "mainframe" })!.gpuSource).toBe("cloud");
    // The setup guide's mark, on its own or beside the mode.
    expect(toTeamSettings({ _id: "team-settings", setupAt: NOW, setupBy: "Ada" })).toMatchObject({ matchScouting: "both", updatedAt: 0, setupAt: NOW, setupBy: "Ada" });
    expect(toTeamSettings({ _id: "team-settings", matchScouting: "ai" })!.setupAt).toBeNull();
    expect(scoutingMode(null)).toBe("both");
  });
});

describe("GPU helpers", () => {
  const g = toGpuStatus(gpuDoc())!;
  it("calls a machine offline after three missed updates", () => {
    expect(gpuOnline(g, NOW)).toBe(true);
    expect(gpuOnline(g, NOW + 44_000)).toBe(false);
    expect(gpuOnline({ ...g, intervalS: 60 }, NOW + 100_000)).toBe(true);
  });

  it("drops a machine after a day of silence, unless it may be renting GPUs", () => {
    const day = g.updatedAt + 24 * 3_600_000;
    expect(gpuGone(g, day - 1)).toBe(false);
    expect(gpuGone(g, day)).toBe(true);
    const runner = (r: Record<string, unknown>) => toGpuStatus(gpuDoc({ runner: { id: "pc", state: "idle", ...r } }))!;
    expect(gpuGone(runner({ mode: "local", state: "running" }), day)).toBe(true); // nothing rented
    expect(gpuGone(runner({}), day)).toBe(true);
    expect(gpuGone(runner({ state: "running" }), day)).toBe(false);
    expect(gpuGone(runner({ endedAt: NOW, pods: [{ id: "p1", status: "ready" }] }), day)).toBe(false);
    expect(gpuGone({ ...g, role: "rented" }, day)).toBe(false);
  });

  it("uses confirmed uptime for both duration and cost, including when updates resume", () => {
    const resumed = toGpuStatus(gpuDoc({ uptimeMs: 3_595_000 }))!;
    expect(sessionDuration(resumed, NOW)).toBe(3_600_000);
    expect(sessionCost(resumed, NOW)).toBe(0.75);
    expect(sessionDuration(resumed, NOW + 86_400_000)).toBe(3_595_000);
    expect(sessionCost(resumed, NOW + 86_400_000)).toBeCloseTo(0.749, 3);
    expect(sessionDuration({ ...resumed, uptimeMs: 0 }, resumed.updatedAt)).toBe(0);
  });

  it("subtracts visible heartbeat gaps from legacy sessions, not rented pod SSH gaps", () => {
    const old = toGpuStatus(gpuDoc({ history: [[NOW / 1000 - 120], [NOW / 1000 - 20], [NOW / 1000 - 5]] }))!;
    expect(sessionDuration(old, NOW)).toBe(7_100_000);
    expect(sessionDuration({ ...old, role: "rented" }, NOW)).toBe(7_200_000);
  });

  it("adds up the session's cost, stopping when the machine went quiet", () => {
    expect(sessionCost(g, NOW)).toBeCloseTo(1.5, 2);
    const quiet = sessionCost(g, NOW + 5 * 3_600_000)!;
    expect(quiet).toBeCloseTo(((2 * 3_600_000 - 5_000) / 3_600_000) * 0.75, 4);
    expect(sessionCost({ ...g, costPerHour: null }, NOW)).toBeNull();
  });

  it("names matches", () => {
    expect(matchName("2026test_qm12")).toBe("Q12");
    expect(matchName("12")).toBe("Q12");
    expect(matchName("2026test_sf4m1")).toBe("SF4-1");
    expect(matchName("2026test_f1m2")).toBe("F-2");
    expect(matchName(null)).toBe("—");
  });
});

describe("pit reports", () => {
  it("validates the form", () => {
    expect(validatePit(blankPitForm())).toMatchObject({ team: expect.any(String), drivetrain: expect.any(String), scouterName: expect.any(String) });
    expect(validatePit({ ...blankPitForm("254", "Ada"), drivetrain: "Tank", weightLb: "2000" })).toEqual({ weightLb: expect.any(String) });
    expect(validatePit({ ...blankPitForm("254", "Ada"), drivetrain: "Tank", weightLb: "118.5" })).toEqual({});
  });

  it("builds the document the tablets also write", () => {
    const form = { ...blankPitForm(" 254 ", " Ada "), drivetrain: "Swerve", weightLb: "118.25", autoStarts: ["Right", "Left"], endgame: "High climb", notes: " ok " };
    const doc = buildPitDoc(form, "9068", NOW, "abcdef");
    expect(doc).toEqual({
      _id: `p-254-${NOW}-abcdef`,
      type: "pit",
      source: "web",
      team: "254",
      scouterName: "Ada",
      scoutingTeam: "9068",
      timestamp: NOW,
      drivetrain: "Swerve",
      weightLb: 118.3,
      autoStarts: ["Left", "Right"],
      autoRoutines: "",
      scoring: "",
      endgame: "High climb",
      notes: "ok",
    });
    const back = toPitReport(JSON.parse(JSON.stringify(doc)) as Record<string, unknown>)!;
    expect(pitFormFrom(back, "Bo")).toMatchObject({ team: "254", weightLb: "118.3", autoStarts: ["Left", "Right"], scouterName: "Bo" });
    expect(pitSummary(back)).toBe("Swerve · 118.3 lb · High climb");
  });

  it("keeps the newest visit per team", () => {
    const pits = demoPits(NOW);
    const older = { ...pits[0]!, id: "old", timestamp: 1, drivetrain: "Tank" };
    expect(latestPits([older, ...pits]).get(pits[0]!.team)!.id).toBe(pits[0]!.id);
  });
});

describe("pit checklist", () => {
  it("uses the event roster from the newest GPU machine at that event", () => {
    const old = toGpuStatus(gpuDoc({ _id: "gpu-old", updatedAt: NOW - 86_400_000, parallax: { event: "2025old", teams: ["1", "2"] } }))!;
    const a = toGpuStatus(gpuDoc())!;
    const b = toGpuStatus(gpuDoc({ _id: "gpu-b", updatedAt: NOW - 9_000, parallax: { event: "2026test", teams: ["4414"] } }))!;
    expect(eventRoster([old, a, b])).toEqual({ event: "2026test", teams: ["254", "1241", "2102", "4414"] });
    expect(eventRoster([])).toEqual({ event: null, teams: [] });
  });

  it("falls back to every team seen so far", () => {
    const list = pitChecklist({ gpus: [], ai: [toAiStats(aiDoc)!], reports: [{ robotNumber: "9068" }, { robotNumber: "abc" }], pits: [{ team: "118" }] });
    expect(list).toEqual({ teams: ["118", "254", "9068"], event: null, fromRoster: false });
    const roster = pitChecklist({ gpus: demoGpus(NOW), ai: [], reports: [{ robotNumber: "1" }], pits: [] });
    expect(roster.fromRoster).toBe(true);
    expect(roster.teams).toHaveLength(16);
  });

  it("picks the AI event with the newest data", () => {
    const older = { ...toAiStats(aiDoc)!, event: "2025old", updatedAt: NOW - 1e9 };
    const { event, byTeam } = currentAi([older, ...demoAi(NOW)]);
    expect(event).toBe("2026demo");
    expect(byTeam.size).toBe(12);
  });
});

/** What selfhost/usb/resonance_usb.py writes. */
const usbDoc = (over: Record<string, unknown> = {}) => ({
  _id: "usb-sync",
  _rev: "12-x",
  type: "usb",
  updatedAt: NOW - 20_000,
  startedAt: NOW - 3_600_000,
  intervalS: 60,
  adbError: null,
  tablets: [
    { key: "1a2b3c4d", model: "SM X210", state: "ready", connected: true, firstSeen: NOW - 60_000, lastSeen: NOW - 2_000, lastPull: NOW - 5_000, reports: 14, added: 3, message: "", tunnel: true },
    { key: "5e6f7a8b", model: "", state: "unauthorized", connected: true, lastSeen: NOW - 2_000, lastPull: null, reports: 0, added: 0, message: "Unlock the tablet and tap Allow." },
    { key: "9c0d1e2f", model: "Lenovo Tab M10", state: "ready", connected: false, lastSeen: NOW - 7_200_000, lastPull: NOW - 7_200_000, reports: 9, added: 0 },
    { model: "no key" },
  ],
  ...over,
});

describe("USB sync status", () => {
  it("reads the status document", () => {
    const usb = toUsbSync(usbDoc())!;
    expect(usb.updatedAt).toBe(NOW - 20_000);
    expect(usb.adbError).toBeNull();
    expect(usb.tablets.map((t) => [t.model, t.state, t.connected])).toEqual([
      ["SM X210", "ready", true],
      ["Android tablet", "unauthorized", true],
      ["Lenovo Tab M10", "ready", false],
    ]);
    expect(usb.tablets[0]).toMatchObject({ reports: 14, added: 3, tunnel: true, lastPull: NOW - 5_000 });
    expect(toUsbSync(usbDoc({ dashboardPort: 8080 }))!.dashboardPort).toBe(8080);
    expect(toUsbSync(usbDoc())!.dashboardPort).toBeNull();
    expect(toUsbSync(usbDoc({ adbError: "adb isn't installed" }))!.adbError).toBe("adb isn't installed");
    expect(toUsbSync(usbDoc({ type: "gpu" }))).toBeNull();
    expect(toUsbSync(usbDoc({ _id: "usb-other" }))).toBeNull();
    expect(toUsbSync(usbDoc({ updatedAt: "now" }))).toBeNull();
    expect(toUsbSync(usbDoc({ tablets: "none" }))!.tablets).toEqual([]);
  });

  it("knows when it's running and says how each tablet is doing", () => {
    const usb = toUsbSync(usbDoc())!;
    expect(usbRunning(usb, NOW)).toBe(true);
    expect(usbRunning(usb, NOW + 10 * 60_000)).toBe(false);
    expect(usbRunning(null, NOW)).toBe(false);
    expect(usb.tablets.map(usbTabletState)).toEqual([
      { text: "Synced", tone: "success" },
      { text: "Tap Allow on the tablet", tone: "warning" },
      { text: "Unplugged", tone: "muted" },
    ]);
    // Some reports still only on the tablet: never "Synced".
    expect(usbTabletState({ ...usb.tablets[0]!, state: "partial", missing: 2 })).toEqual({ text: "2 not copied", tone: "warning" });
  });
});

describe("TeamDocs", () => {
  it("sorts documents by kind and rebuilds only what changed", () => {
    const docs = new TeamDocs();
    docs.apply([
      { id: "m1", seq: 1, doc: { _id: "m1", matchNumber: "1", robotNumber: "254", scouterName: "Ada", autoPerformance: "3", pointScoring: "4", timestamp: NOW } },
      { id: "ai-2026test-254", seq: 2, doc: aiDoc },
      { id: "gpu-vast-5090", seq: 3, doc: gpuDoc() },
      { id: "team-settings", seq: 4, doc: { _id: "team-settings", matchScouting: "ai", updatedAt: NOW } },
      { id: "p-254-1-aa", seq: 5, doc: { _id: "p-254-1-aa", type: "pit", team: "254", timestamp: NOW, drivetrain: "Tank" } },
      { id: "_design/agent-guard", seq: 6, doc: { _id: "_design/agent-guard", validate_doc_update: "function(){}" } },
      { id: "usb-sync", seq: 10, doc: usbDoc() },
    ]);
    const first = docs.snapshot();
    expect(first.usb?.tablets).toHaveLength(3);
    expect(first.reports.map((r) => r.id)).toEqual(["m1"]);
    expect(first.ai).toHaveLength(1);
    expect(first.gpus).toHaveLength(1);
    expect(first.pits).toHaveLength(1);
    expect(first.settings?.matchScouting).toBe("ai");

    // A heartbeat replaces the GPU doc; reports keep the same array so rankings don't recompute.
    docs.apply([{ id: "gpu-vast-5090", seq: 7, doc: gpuDoc({ updatedAt: NOW }) }]);
    const second = docs.snapshot();
    expect(second.reports).toBe(first.reports);
    expect(second.usb).toBe(first.usb);
    expect(second.gpus).not.toBe(first.gpus);
    expect((second.gpus[0] as GpuStatus).updatedAt).toBe(NOW);

    // Removed reports leave every count but stay listed, and come back as they were.
    const match = { ...first.reports[0]!, _id: "m1", _rev: "2-b" };
    const pit = { ...first.pits[0]!, _id: "p-254-1-aa", _rev: "2-c" };
    docs.apply([
      { id: "m1", seq: 8, doc: { ...match, ...removal(first.reports[0]!, "Kim") } },
      { id: "p-254-1-aa", seq: 8, doc: { ...pit, ...removal(first.pits[0]!, "Kim") } },
    ]);
    const gone = docs.snapshot();
    expect([gone.reports, gone.pits]).toEqual([[], []]);
    expect(gone.removed?.map((r) => [r.id, r.removed.by])).toEqual([["m1", "Kim"], ["p-254-1-aa", "Kim"]]);
    docs.apply(gone.removed!.map((r) => ({ id: r.id, seq: 8, doc: { ...(r.id === "m1" ? match : pit), ...restoration(r) } })));
    expect(docs.snapshot().removed).toEqual([]);
    expect(docs.snapshot().reports[0]).toMatchObject({ id: "m1", robotNumber: first.reports[0]!.robotNumber });
    expect(docs.snapshot().pits).toHaveLength(1);

    docs.apply([
      { id: "p-254-1-aa", seq: 8, deleted: true },
      { id: "team-settings", seq: 9, deleted: true },
    ]);
    expect(docs.snapshot().pits).toEqual([]);
    expect(docs.snapshot().settings).toBeNull();
  });
});
