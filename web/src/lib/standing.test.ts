import { describe, expect, it } from "vitest";
import { ordinal, standing } from "./standing";

const values = new Map([
  ["1", 2],
  ["2", 4],
  ["3", 4],
  ["4", 3],
]);

describe("standing", () => {
  it("places a team among the others, best on the right", () => {
    const s = standing(values, "4")!;
    expect(s).toMatchObject({ value: 3, rank: 3, of: 4 });
    expect(s.marks.map((m) => [m.team, m.at])).toEqual([["1", 0], ["4", 0.5], ["2", 1], ["3", 1]]);
  });

  it("shares a place between ties, and turns round when less is better", () => {
    expect(standing(values, "3")!.rank).toBe(1);
    expect(standing(values, "2")!.rank).toBe(1);
    const quick = standing(values, "1", "low")!;
    expect(quick.rank).toBe(1);
    expect(quick.marks.at(-1)).toEqual({ team: "1", value: 2, at: 1 });
  });

  it("has nothing to say without a number, and puts equal teams in the middle", () => {
    expect(standing(values, "9068")).toBeNull();
    expect(standing(new Map([["1", 3], ["2", 3]]), "1")).toMatchObject({ rank: 1, of: 2, marks: [{ at: 0.5 }, { at: 0.5 }] });
  });

  it("writes places in words people use", () => {
    expect([1, 2, 3, 4, 10, 11, 12, 13, 21, 22, 33, 101, 111].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "10th", "11th", "12th", "13th", "21st", "22nd", "33rd", "101st", "111th"]);
  });
});
