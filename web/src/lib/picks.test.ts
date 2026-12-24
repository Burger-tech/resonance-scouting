import { describe, expect, it } from "vitest";
import { readPick } from "./events";
import { groupOf, groupPatch, moveInOrder } from "./picks";

describe("pick list order", () => {
  const group = ["1", "2", "3", "4", "5"];

  it("saves only down to the team that moved, so the rest keep following the ranking", () => {
    expect(moveInOrder([], group, "4", "2")).toEqual(["1", "4"]);
    expect(moveInOrder([], group, "1", "3", true)).toEqual(["2", "3", "1"]);
    expect(moveInOrder([], group, "5", "1")).toEqual(["5"]);
  });

  it("keeps teams placed by hand where they were", () => {
    expect(moveInOrder(["1", "2", "3"], group, "3", "1")).toEqual(["3", "1", "2"]);
    expect(moveInOrder(["1", "2", "3"], group, "5", "2")).toEqual(["1", "5", "2", "3"]);
  });

  it("works from the newest saved order, not the one on screen", () => {
    // Someone else moved 5 to the top a moment ago.
    expect(moveInOrder(["5"], group, "3", "1")).toEqual(["5", "3"]);
  });

  it("leaves other groups' teams in their places", () => {
    expect(moveInOrder(["80", "1", "90", "2"], ["1", "2", "3"], "2", "1")).toEqual(["80", "2", "90", "1"]);
  });

  it("takes in a team from another group, even an empty one", () => {
    expect(moveInOrder(["9", "1"], ["1", "2"], "9", "1", true)).toEqual(["1", "9"]);
    expect(moveInOrder(["1"], [], "9")).toEqual(["1", "9"]);
  });
});

it("reads groups from entries old and new", () => {
  expect(groupOf(undefined)).toBe("undecided");
  expect(groupOf(readPick({ type: "pick", event: "e", team: "1", preference: "Second" }))).toBe("second");
  for (const g of ["first", "second", "undecided", "avoid"] as const)
    expect(groupOf(readPick({ type: "pick", event: "e", team: "1", preference: "First", ...groupPatch(g) }))).toBe(g);
});
