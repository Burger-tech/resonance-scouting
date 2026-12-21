import { describe, expect, it } from "vitest";
import { scoutingAccuracy } from "./accuracy";
import type { TbaMatch } from "./tba";
import type { MatchReport } from "./types";

let id = 0;
const report = (match: number | string, robot: string, auto: number, teleop: number, scout = "Avery"): MatchReport => ({
  id: `r${++id}`,
  matchNumber: String(match),
  robotNumber: robot,
  scouterName: scout,
  scoutingTeam: "9068",
  autoPerformance: String(auto),
  pointScoring: String(teleop),
  special: "None / Normal Operation",
  text: "",
  timestamp: id,
  event: "2026cocc",
});

const match = (n: number, red: [string[], number | null, number | null], blue: [string[], number | null, number | null], level = "qm"): TbaMatch => ({
  key: `2026cocc_${level}${n}`,
  compLevel: level,
  matchNumber: n,
  setNumber: 1,
  label: level === "qm" ? String(n) : `${level}1m${n}`,
  red: { teams: red[0], score: red[1], fouls: red[2] },
  blue: { teams: blue[0], score: blue[1], fouls: blue[2] },
});

/** Every robot in the alliance rated the same; composite = (auto × 0.75 + teleop) ÷ 2. */
const rateAll = (n: number, teams: string[], auto: number, teleop: number, scout?: string) => teams.map((t) => report(n, t, auto, teleop, scout));

describe("scoutingAccuracy", () => {
  it("fits one points factor and takes fouls off the official score", () => {
    // Red: 3 × 3.5 = 10.5 composite; official 110 with 5 foul points → 105.
    // Blue: 3 × 2.5 = 7.5 composite; official 75, no fouls.
    const reports = [...rateAll(1, ["1", "2", "3"], 4, 4), ...rateAll(1, ["4", "5", "6"], 4, 2)];
    const r = scoutingAccuracy(reports, [match(1, [["1", "2", "3"], 110, 5], [["4", "5", "6"], 75, 0])]);
    expect(r.factor).toBeCloseTo(10);
    expect(r.compared).toBe(2);
    const [red, blue] = r.matches[0]!.alliances;
    expect(red).toMatchObject({ color: "red", scouted: 10.5, official: 105, foulsRemoved: true, scouts: ["Avery"] });
    expect(red.predicted).toBeCloseTo(105);
    expect(red.error).toBeCloseTo(0);
    expect(blue.official).toBe(75);
    expect(r.mae).toBeCloseTo(0);
  });

  it("keeps fouls in when the breakdown doesn't give them", () => {
    const reports = [...rateAll(1, ["1", "2", "3"], 4, 4), ...rateAll(1, ["4", "5", "6"], 4, 4)];
    const r = scoutingAccuracy(reports, [match(1, [["1", "2", "3"], 100, null], [["4", "5", "6"], 100, null])]);
    expect(r.matches[0]!.alliances[0]).toMatchObject({ official: 100, foulsRemoved: false });
  });

  it("combines two scouts on one robot the way the team board does", () => {
    const reports = [
      report(1, "1", 5, 5, "Avery"),
      report(1, "1", 3, 3, "Blake"), // averaged with Avery's: 4 and 4 → 3.5
      ...rateAll(1, ["2", "3"], 4, 4),
      ...rateAll(1, ["4", "5", "6"], 4, 4),
    ];
    const r = scoutingAccuracy(reports, [match(1, [["1", "2", "3"], 105, 0], [["4", "5", "6"], 105, 0])]);
    const red = r.matches[0]!.alliances[0];
    expect(red.scouted).toBeCloseTo(10.5);
    expect(red.scouts.sort()).toEqual(["Avery", "Blake"]);
  });

  it("skips alliances with an unscouted robot, unplayed matches and playoffs", () => {
    const reports = [...rateAll(1, ["1", "2"], 4, 4), ...rateAll(1, ["4", "5", "6"], 4, 4), ...rateAll(2, ["1", "2", "3"], 4, 4)];
    const r = scoutingAccuracy(reports, [
      match(1, [["1", "2", "3"], 100, 0], [["4", "5", "6"], 100, 0]),
      match(2, [["1", "2", "3"], null, null], [["4", "5", "6"], null, null]),
      match(1, [["1", "2", "3"], 100, 0], [["4", "5", "6"], 100, 0], "sf"),
    ]);
    expect(r.matches.map((m) => m.label)).toEqual(["1"]);
    expect(r.compared).toBe(1);
    expect(r.incomplete).toBe(1);
    const red = r.matches[0]!.alliances[0];
    expect(red).toMatchObject({ missing: ["3"], scouted: null, error: null, outlier: false });
  });

  it("gives nothing to fit before any alliance is fully scouted", () => {
    const r = scoutingAccuracy([], [match(1, [["1", "2", "3"], 100, 0], [["4", "5", "6"], 100, 0])]);
    expect(r).toMatchObject({ factor: null, compared: 0, incomplete: 2, mae: null, rmse: null, sd: null, scouts: [] });
  });

  it("flags the outlying alliance and the scout behind it", () => {
    const reports: MatchReport[] = [];
    const matches: TbaMatch[] = [];
    for (let n = 1; n <= 7; n++) {
      const red = [`${n}1`, `${n}2`, `${n}3`];
      const blue = [`${n}4`, `${n}5`, `${n}6`];
      // Sam scouts one red robot in matches 1–3; everyone else scouts the rest.
      reports.push(report(n, red[0]!, 4, 4, n <= 3 ? "Sam" : "Avery"), ...rateAll(n, red.slice(1), 4, 4), ...rateAll(n, blue, 4, 4, "Blake"));
      // Every alliance scouts as 10.5 and scores 105, except Sam's in match 2, which really scored 40.
      matches.push(match(n, [red, n === 2 ? 40 : 105, 0], [blue, 105, 0]));
    }
    const r = scoutingAccuracy(reports, matches);
    expect(r.compared).toBe(14);
    const flagged = r.matches.flatMap((m) => m.alliances.filter((a) => a.outlier).map((a) => `${m.label}${a.color}`));
    expect(flagged).toEqual(["2red"]);
    const sam = r.scouts.find((s) => s.name === "Sam")!;
    expect(sam).toMatchObject({ alliances: 3, outliers: 1, flagged: true });
    expect(sam.bias).toBeGreaterThan(0);
    expect(r.scouts[0]!.name).toBe("Sam");
    expect(r.scouts.find((s) => s.name === "Blake")!.flagged).toBe(false);
  });

  it("doesn't call anything an outlier with too few alliances", () => {
    const reports = [...rateAll(1, ["1", "2", "3"], 4, 4), ...rateAll(1, ["4", "5", "6"], 4, 4)];
    const r = scoutingAccuracy(reports, [match(1, [["1", "2", "3"], 10, 0], [["4", "5", "6"], 200, 0])]);
    expect(r.matches[0]!.alliances.some((a) => a.outlier)).toBe(false);
  });
});
