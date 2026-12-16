import { describe, expect, it } from "vitest";
import { drivenBy, poseAt, timeline, type Timed } from "./field";

const pieces: Timed[] = [
  { points: [[0, 0], [2, 0], [2, 2]], times: [0, 2, 4] },
  { points: [[5, 5], [6, 5]], times: [10, 11] },
];

describe("replay positions", () => {
  it("interpolates along a piece and heads the way it drives", () => {
    const p = poseAt(pieces, 1)!;
    expect(p.at).toEqual([1, 0]);
    expect(p.seen).toBe(true);
    expect(p.heading).toBeCloseTo(0);
    // Driving up the field (y up) points up the screen (svg y down).
    expect(poseAt(pieces, 3)!.heading).toBeCloseTo(-90);
  });

  it("holds a lost robot where it was last seen, and shows nothing before it was found", () => {
    expect(poseAt(pieces, 7)).toEqual({ at: [2, 2], heading: null, seen: false });
    expect(poseAt([{ points: [[1, 1], [2, 2]], times: [5, 6] }], 2)).toBeNull();
  });

  it("cuts the driven path at the replay time", () => {
    expect(drivenBy(pieces, 3)).toEqual([[[0, 0], [2, 0], [2, 1]]]);
    expect(drivenBy(pieces, 20)).toEqual([pieces[0]!.points, pieces[1]!.points]);
  });

  it("estimates times for paths imported without them", () => {
    const { pieces: out, estimated } = timeline([
      { auto: true, points: [[0, 0], [1, 0], [2, 0]] },
      { auto: true, points: [[5, 4], [5, 5]] },
      { auto: false, points: [[5, 5], [6, 5]] },
    ]);
    expect(estimated).toBe(true);
    expect(out[0]!.times).toEqual([0, 1, 2]);
    expect(out[1]!.times[0]).toBeCloseTo(2 + 5 / 1.5); // a 5 m gap at 1.5 m/s
    expect(out[2]!.times).toEqual([20, 21]); // teleop from the end of auto
    expect(timeline(pieces.map((p) => ({ auto: false, ...p }))).estimated).toBe(false);
  });
});
