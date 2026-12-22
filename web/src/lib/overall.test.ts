import { describe, expect, it } from "vitest";
import { eventMeasures, overallRanks, percentiles } from "./overall";

describe("overall ranking", () => {
  it("turns values into event percentiles, ties shared", () => {
    const p = percentiles(new Map([["a", 10], ["b", 20], ["c", 20], ["d", 40]]));
    expect(p.get("a")).toBe(0);
    expect(p.get("d")).toBe(1);
    expect(p.get("b")).toBe(p.get("c"));
    expect(p.get("b")).toBeCloseTo(0.5);
    expect(percentiles(new Map([["solo", 3]])).get("solo")).toBe(1);
  });

  it("lets EPA and OPR move teams past ones scouting alone ranks higher", () => {
    const teams = [
      { team: "1", scouting: 4.0 },
      { team: "2", scouting: 3.9 },
      { team: "3", scouting: 1.0 },
    ];
    // Scouting alone: 1, 2, 3. Statbotics and TBA both rate 2 far above 1.
    const epa = new Map([["1", 10], ["2", 60], ["3", 5], ["99", 30]]);
    const opr = new Map([["1", 8], ["2", 50], ["3", 4]]);
    const o = overallRanks(teams, epa, opr);
    expect(o.get("2")!.rank).toBe(1);
    expect(o.get("1")!.rank).toBe(2);
    expect(o.get("3")!.rank).toBe(3);
    // EPA percentiles include teams at the event that aren't on this list (99).
    expect(o.get("1")!.parts.epa).toBeCloseTo(1 / 3);
  });

  it("falls back to scouting order when there are no outside numbers, and drops missing measures", () => {
    const teams = [
      { team: "1", scouting: 2 },
      { team: "2", scouting: 3 },
      { team: "3", scouting: null },
    ];
    const plain = overallRanks(teams, null, null);
    expect([...plain.entries()].map(([t, o]) => [t, o.rank])).toEqual([["2", 1], ["1", 2], ["3", 3]]);
    expect(plain.get("3")!.score).toBeNull();
    // An unscouted team with EPA still gets a score from EPA alone.
    const withEpa = overallRanks(teams, new Map([["3", 50], ["1", 10]]), null);
    expect(withEpa.get("3")!.score).toBe(100);
    // Weights: scouting off means outside numbers decide.
    const outsideOnly = overallRanks(teams, new Map([["1", 90], ["2", 10]]), null, { scouting: 0, epa: 1, opr: 1 });
    expect(outsideOnly.get("1")!.rank).toBe(1);
  });

  it("ranks season EPA among the teams here, not all of FRC", () => {
    const season = new Map([["1", { total: 10, scope: "season" as const }], ["2", { total: 20, scope: "season" as const }], ["99", { total: 90, scope: "season" as const }]]);
    expect(percentiles(eventMeasures(season, null, ["1", "2"]).epa!).get("2")).toBe(1);
    // Everyone Statbotics lists for the event counts, scouted or not.
    const event = new Map([...season].map(([t, e]) => [t, { ...e, scope: "event" as const }]));
    expect(eventMeasures(event, null, ["1"]).epa!.size).toBe(3);
  });
});
