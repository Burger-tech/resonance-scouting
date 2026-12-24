import { describe, expect, it } from "vitest";
import type { Game } from "./games";
import { toGpuStatus } from "./teamdocs";
import type { AiStats } from "./types";
import { matchOf, videoBoard } from "./videos";

const NOW = 1_790_000_000_000;
const EV = "2026code";
const game = (match: string, played: boolean): Game => ({ match, teams: ["1", "2", "3", "4", "5", "6"], red: null, blue: null, played });
const games = [game("1", true), game("2", true), game("3", true), game("4", true), game("5", false)];
const ai = (...matches: string[]) => [{ team: "1", event: EV, matches: matches.map((match) => ({ match })) } as unknown as AiStats];
const gpu = (parallax: object | null, over: object = {}) =>
  toGpuStatus({ _id: "gpu-a", type: "gpu", name: "Shop PC", updatedAt: NOW - 5_000, intervalS: 15, gpus: [], ...(parallax && { parallax: { url: "x", reachable: true, event: EV, ...parallax } }), ...over })!;
const states = (b: ReturnType<typeof videoBoard>) => Object.fromEntries(b!.cells.map((c) => [c.match, c.state]));

describe("match videos", () => {
  it("reads match keys the way the schedule writes them", () => {
    expect([`${EV}_qm12`, `${EV}_sf2m1`, "7"].map(matchOf)).toEqual(["12", "sf2m1", "7"]);
  });

  it("gives each match one state, and the time to catch up", () => {
    const board = videoBoard(
      {
        ai: ai("1"),
        aiMatches: [],
        gpus: [gpu({ avgMatchS: 300, job: { id: "j", match: `${EV}_qm3`, progress: 0.5 }, recent: [{ match: `${EV}_qm2`, status: "error", seconds: 40, at: NOW - 60_000 }] })],
      },
      games,
      NOW,
    )!;
    expect(states(board)).toEqual({ 1: "done", 2: "failed", 3: "working", 4: "waiting", 5: "upcoming" });
    expect(board).toMatchObject({ done: 1, of: 5, each: 300_000, behind: 450_000 });
    expect(board.jobs).toMatchObject([{ match: "3", progress: 0.5, left: 150_000, machine: "Shop PC" }]);
  });

  it("goes by a match's newest try, and by results over either", () => {
    const recent = [
      { match: `${EV}_qm1`, status: "error", seconds: 1, at: NOW - 90_000 },
      { match: `${EV}_qm2`, status: "error", seconds: 1, at: NOW - 80_000 },
      { match: `${EV}_qm2`, status: "complete", seconds: 300, at: NOW - 10_000 },
    ];
    const board = videoBoard({ ai: ai("1"), aiMatches: [], gpus: [gpu({ recent })] }, games, NOW)!;
    expect(states(board)).toMatchObject({ 1: "done", 2: "done", 3: "waiting" });
    expect(board.latest.map((r) => r.result)).toEqual(["done", "failed", "failed"]);
  });

  it("only counts a video as analysed once it's finished", () => {
    const recent = ["queued", "processing", "cancelled", null, "finished"].map((status, i) => ({ match: `${EV}_qm${i + 1}`, status, seconds: null, at: NOW - i * 1000 }));
    const board = videoBoard({ ai: [], aiMatches: [], gpus: [gpu({ recent })] }, games, NOW)!;
    expect(states(board)).toEqual({ 1: "waiting", 2: "waiting", 3: "waiting", 4: "waiting", 5: "done" });
    expect(board).toMatchObject({ done: 1, of: 5 });
  });

  it("leaves out what a run on another event is working on", () => {
    const run = (event: string) =>
      gpu(null, { runner: { id: "home", state: "running", event, endedAt: null, limits: {}, pods: [{ id: "a", status: "ready", match: `${event}_qm4` }, { id: "b", status: "ready", match: `${event}_qm88` }] } });
    const board = videoBoard({ event: EV, ai: ai("1"), aiMatches: [], gpus: [run("2026other")] }, games, NOW)!;
    expect(board.jobs).toEqual([]);
    expect(states(board)).toEqual({ 1: "done", 2: "waiting", 3: "waiting", 4: "waiting", 5: "upcoming" });
    expect(videoBoard({ event: EV, ai: ai("1"), aiMatches: [], gpus: [run(EV)] }, games, NOW)!.jobs.map((j) => j.match)).toEqual(["4", "88"]);
  });

  it("counts a match once when a run and its rented GPU both report it", () => {
    const runner = { id: "home", state: "running", endedAt: null, limits: {}, pods: [{ id: "a", status: "ready", match: `${EV}_qm3` }, { id: "b", status: "ready", match: `${EV}_qm4` }] };
    const run = gpu({}, { _id: "gpu-home", name: "Home server", role: "coordinator", runner });
    const pod = gpu({ avgMatchS: 300, job: { id: "j", match: `${EV}_qm3`, progress: 0.25 } }, { _id: "gpu-pod", name: "RTX 5090", role: "rented" });
    const board = videoBoard({ ai: ai("1", "2"), aiMatches: [], gpus: [run, pod] }, games, NOW)!;
    expect(board.jobs.map((j) => [j.match, j.machine, j.progress])).toEqual([["3", "RTX 5090", 0.25], ["4", "Home server", null]]);
  });

  it("forgets what an offline machine was doing", () => {
    const board = videoBoard({ ai: ai("1"), aiMatches: [], gpus: [gpu({ job: { id: "j", match: `${EV}_qm3`, progress: 0.5 } }, { updatedAt: NOW - 600_000 })] }, games, NOW)!;
    expect(board.jobs).toEqual([]);
    expect(states(board)[3]).toBe("waiting");
  });

  it("works without a schedule, and says nothing without results or a machine", () => {
    const board = videoBoard({ ai: ai("2", "sf1m1", "1"), aiMatches: [], gpus: [gpu({ analysed: 9, scheduled: 72 })] }, [], NOW)!;
    expect(board.cells.map((c) => c.match)).toEqual(["1", "2", "sf1m1"]);
    expect(board).toMatchObject({ done: 9, of: 72, behind: null });
    expect(videoBoard({ ai: [], aiMatches: [], gpus: [] }, games, NOW)).toBeNull();
  });
});
