import { describe, expect, it } from "vitest";
import { presence } from "./noshow";
import { toRecheck } from "./rechecks";
import { parseMatches } from "./tba";
import type { ReportFeed } from "./useReports";

const red = ["10682", "10333", "7479"];
const blue = ["7725", "7737", "3807"];

/** Q31 at 2026code: 7737 wasn't there; 10682 and 10333 played and were mostly lost. */
const feed = (coverage: Record<string, number | null> = {}, reports: object[] = [], absent?: object) => {
  const seen: Record<string, number | null> = { "10682": 0.062, "10333": 0.132, "7479": 0.988, "7725": 0.776, "7737": 0.003, "3807": 0.533, ...coverage };
  return {
    reports,
    rechecks: absent ? [toRecheck({ type: "recheck", event: "2026code", matches: {}, absent })!] : [],
    ai: Object.entries(seen).map(([team, c]) => ({ team, matches: [{ match: "31", coverage: c, counted: c != null && c > 0.1875 }] })),
  } as unknown as Pick<ReportFeed, "ai" | "reports" | "rechecks">;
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

const at = (f: ReturnType<typeof feed>, team: string, games: ReturnType<typeof tba> = tba(), match = "31") => presence(f, "2026code", games)(match, team);

describe("robots that weren't there", () => {
  it("only says AI never saw it, apart from the ones it lost", () => {
    expect(at(feed(), "7737")).toEqual({ unseen: true });
    expect(at(feed(), "7737", [])).toEqual({ unseen: true });
    for (const team of ["10682", "10333", "7479"]) expect(at(feed(), team)).toEqual({});
  });
  it("takes an admin's word, for that robot in that match at that event", () => {
    const said = feed({}, [], { "31/7737": { at: 1, by: "Ana" }, "31/10682": { at: 1 } });
    expect(at(said, "7737")).toEqual({ absent: "said" });
    expect(at(said, "10682")).toEqual({ absent: "said" });
    expect(at(said, "10333")).toEqual({});
    expect(presence(said, "2026cocc", tba())("31", "7737")).toEqual({ unseen: true });
  });
  it("is settled when The Blue Alliance has it disqualified too", () => {
    expect(at(feed(), "7737", tba(["7737"]))).toEqual({ absent: "tba", dq: true });
    // Disqualified after playing.
    expect(at(feed(), "3807", tba(["3807"]))).toEqual({ dq: true });
  });
  it("believes a climb, or a person who watched it", () => {
    expect(at(feed(), "7737", tba([], { endGameTowerRobot2: "Level1" }))).toEqual({});
    expect(at(feed({}, [{ matchNumber: "31", robotNumber: "7737" }]), "7737")).toEqual({});
  });
  it("doesn't guess when the video was bad for everyone, or there's no number", () => {
    const lost = { "7479": 0, "7725": 0, "3807": 0, "10682": 0, "10333": 0 };
    expect(at(feed(lost), "7737", tba(["7737"]))).toEqual({ dq: true });
    expect(at(feed({ "7737": null }), "7737")).toEqual({});
    expect(at(feed(), "7737", tba(), "32")).toEqual({});
  });
});
