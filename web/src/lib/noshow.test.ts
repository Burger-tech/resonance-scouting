import { describe, expect, it } from "vitest";
import { presence } from "./noshow";
import { parseMatches } from "./tba";
import type { ReportFeed } from "./useReports";

const red = ["10682", "10333", "7479"];
const blue = ["7725", "7737", "3807"];

/** Q31 at 2026code: 7737 never left the pit; 10682 and 10333 played and were mostly lost. */
const feed = (coverage: Record<string, number | null> = {}, reports: object[] = []) => {
  const seen: Record<string, number | null> = { "10682": 0.062, "10333": 0.132, "7479": 0.988, "7725": 0.776, "7737": 0.003, "3807": 0.533, ...coverage };
  return {
    reports,
    ai: Object.entries(seen).map(([team, c]) => ({ team, matches: [{ match: "31", coverage: c, counted: c != null && c > 0.1875 }] })),
  } as unknown as Pick<ReportFeed, "ai" | "reports">;
};
const tba = (dq: string[] = [], breakdown: object = {}) =>
  parseMatches([
    {
      key: "2026code_qm31",
      comp_level: "qm",
      match_number: 31,
      alliances: {
        red: { team_keys: red.map((t) => "frc" + t), score: 28, dq_team_keys: [] },
        blue: { team_keys: blue.map((t) => "frc" + t), score: 65, dq_team_keys: dq.map((t) => "frc" + t) },
      },
      score_breakdown: { red: {}, blue: { autoTowerRobot2: "None", endGameTowerRobot2: "None", ...breakdown } },
    },
  ]);

describe("robots that weren't there", () => {
  it("tells one that never appeared from one AI lost", () => {
    const at = presence(feed(), tba());
    expect(at("31", "7737")).toEqual({ absent: "probably", dq: false });
    for (const team of ["10682", "10333", "7479"]) expect(at("31", team).absent).toBeUndefined();
    expect(presence(feed())("31", "7737").absent).toBe("probably");
  });
  it("is sure once The Blue Alliance has it disqualified", () => {
    expect(presence(feed(), tba(["7737"]))("31", "7737")).toEqual({ absent: "yes", dq: true });
    // Disqualified after playing.
    expect(presence(feed(), tba(["3807"]))("31", "3807")).toEqual({ dq: true });
  });
  it("believes a climb, or a person who watched it", () => {
    expect(presence(feed(), tba([], { endGameTowerRobot2: "Level1" }))("31", "7737").absent).toBeUndefined();
    expect(presence(feed({}, [{ matchNumber: "31", robotNumber: "7737" }]), tba())("31", "7737").absent).toBeUndefined();
  });
  it("doesn't guess when the video was bad for everyone, or there's no number", () => {
    const lost = { "7479": 0, "7725": 0, "3807": 0, "10682": 0, "10333": 0 };
    expect(presence(feed(lost), tba(["7737"]))("31", "7737")).toEqual({ dq: true });
    expect(presence(feed({ "7737": null }))("31", "7737").absent).toBeUndefined();
    expect(presence(feed())("32", "7737").absent).toBeUndefined();
  });
});
