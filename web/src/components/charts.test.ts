import { describe, expect, it } from "vitest";
import { niceTicks, tickLabel } from "./charts";

const labels = (lo: number, hi: number, count: number) => {
  const ticks = niceTicks(lo, hi, count);
  return ticks.map(tickLabel(ticks));
};

describe("scatter axes", () => {
  it("labels every gridline with the value it's at", () => {
    // Early in an event the ratings can sit this close together.
    expect(labels(2.1, 3, 4)).toEqual(["2.00", "2.25", "2.50", "2.75", "3.00"]);
    expect(labels(1.8, 4.6, 6)).toEqual(["1.5", "2.0", "2.5", "3.0", "3.5", "4.0", "4.5", "5.0"]);
    expect(labels(12, 88, 7)).toEqual(["0", "20", "40", "60", "80", "100"]);
    for (const [lo, hi] of [[0.1, 0.9], [2.1, 3], [17, 61], [3, 3]] as const) {
      const ticks = niceTicks(lo, hi, 4);
      expect(ticks.map(tickLabel(ticks)).map(Number)).toEqual(ticks);
      expect(ticks[0]).toBeLessThanOrEqual(lo);
      expect(ticks.at(-1)).toBeGreaterThanOrEqual(hi);
    }
  });
});
