import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearMemoryCache } from "./cache";
import { AuthClient, AuthError, Session } from "./session";
import { fetchMatches, fetchStandings, isAllowedTbaPath, parseMatches, parseOprs, parseRankings, tbaGet, TbaError } from "./tba";

/** A trimmed TBA `event/<key>/matches` entry. */
const tbaMatch = (n: number, red: [string[], number, number | null], blue: [string[], number, number | null], level = "qm") => ({
  key: `2026cocc_${level === "qm" ? `qm${n}` : `${level}1m${n}`}`,
  comp_level: level,
  set_number: 1,
  match_number: n,
  alliances: {
    red: { team_keys: red[0].map((t) => "frc" + t), score: red[1], surrogate_team_keys: [], dq_team_keys: [] },
    blue: { team_keys: blue[0].map((t) => "frc" + t), score: blue[1], surrogate_team_keys: [], dq_team_keys: [] },
  },
  score_breakdown:
    red[2] === null && blue[2] === null
      ? null
      : { red: { totalPoints: red[1], foulPoints: red[2], autoPoints: 10 }, blue: { totalPoints: blue[1], foulPoints: blue[2], autoPoints: 12 } },
  winning_alliance: red[1] > blue[1] ? "red" : "blue",
});

describe("TBA parsing", () => {
  it("reads scores, teams and foul points from a match", () => {
    const [m] = parseMatches([tbaMatch(12, [["9068", "254", "1619"], 88, 5], [["111", "222", "333"], 70, 0])]);
    expect(m).toEqual({
      key: "2026cocc_qm12",
      compLevel: "qm",
      matchNumber: 12,
      setNumber: 1,
      label: "12",
      red: { teams: ["9068", "254", "1619"], score: 88, fouls: 5 },
      blue: { teams: ["111", "222", "333"], score: 70, fouls: 0 },
    });
  });

  it("reads who was disqualified, and who earned something alone", () => {
    const raw = tbaMatch(12, [["9068", "254", "1619"], 88, 5], [["111", "222", "333"], 70, 0]);
    raw.alliances.red.dq_team_keys = ["frc254"] as never[];
    Object.assign(raw.score_breakdown!.blue, { autoTowerRobot1: "None", endGameTowerRobot1: "Level2", autoTowerRobot3: "Level1", endGameTowerRobot3: "Level1", autoLineRobot2: "No" });
    const [m] = parseMatches([raw]);
    expect(m!.red).toEqual({ teams: ["9068", "254", "1619"], score: 88, fouls: 5, dq: ["254"] });
    expect(m!.blue).toEqual({ teams: ["111", "222", "333"], score: 70, fouls: 0, credited: ["111", "333"] });
  });
  it("treats -1 as unplayed, handles missing breakdowns and labels playoff matches like the schedule import", () => {
    const [unplayed, simple, playoff] = parseMatches([
      tbaMatch(13, [["1", "2", "3"], -1, null], [["4", "5", "6"], -1, null]),
      { ...tbaMatch(14, [["1", "2", "3"], 50, null], [["4", "5", "6"], 40, null]), score_breakdown: undefined },
      tbaMatch(2, [["1", "2", "3"], 90, 0], [["4", "5", "6"], 80, 10], "sf"),
    ]);
    expect(unplayed!.red.score).toBeNull();
    expect(simple!.red).toEqual({ teams: ["1", "2", "3"], score: 50, fouls: null });
    expect(playoff!.label).toBe("sf1m2");
  });

  it("takes the time a match was played, then the prediction, then the schedule", () => {
    const m = tbaMatch(1, [["1", "2", "3"], -1, null], [["4", "5", "6"], -1, null]);
    const time = (times: object) => parseMatches([{ ...m, ...times }])[0]!.time;
    expect(time({ time: 100, predicted_time: 160, actual_time: 175 })).toBe(175);
    expect(time({ time: 100, predicted_time: 160, actual_time: null })).toBe(160);
    expect(time({ time: 100, predicted_time: null })).toBe(100);
    expect(time({})).toBeUndefined();
  });

  it("reads the older foul_points name and skips malformed rows", () => {
    const old = { ...tbaMatch(1, [["1", "2", "3"], 30, null], [["4", "5", "6"], 20, null]), score_breakdown: { red: { foul_points: 6 }, blue: {} } };
    const out = parseMatches([old, { key: 5 }, null, "x"]);
    expect(out).toHaveLength(1);
    expect(out[0]!.red.fouls).toBe(6);
    expect(out[0]!.blue.fouls).toBeNull();
    expect(() => parseMatches({ Error: "nope" })).toThrow(TbaError);
  });

  it("reads OPR, DPR and CCWM by team", () => {
    const oprs = parseOprs({ oprs: { frc9068: 31.5, frc254: 55 }, dprs: { frc9068: 12 }, ccwms: { frc9068: 19.5, frc1: "x" } });
    expect(oprs.get("9068")).toEqual({ opr: 31.5, dpr: 12, ccwm: 19.5 });
    expect(oprs.get("254")).toEqual({ opr: 55, dpr: null, ccwm: null });
    expect(oprs.has("1")).toBe(false);
    expect(parseOprs(null).size).toBe(0);
  });

  it("reads rankings and copes with none yet", () => {
    const ranks = parseRankings({
      rankings: [
        { team_key: "frc254", rank: 1, record: { wins: 8, losses: 0, ties: 0 } },
        { team_key: "frc9068", rank: 2, record: null },
        { team_key: "frc1", rank: "?" },
      ],
    });
    expect(ranks.get("254")).toEqual({ rank: 1, wins: 8, losses: 0, ties: 0, of: 2 });
    expect(ranks.get("9068")).toEqual({ rank: 2, wins: null, losses: null, ties: null, of: 2 });
    expect(parseRankings(null).size).toBe(0);
  });

  it("allows only the paths the auth service passes through", () => {
    expect(isAllowedTbaPath("event/2026cocc/matches")).toBe(true);
    expect(isAllowedTbaPath("event/2026cocc/matches/simple")).toBe(true);
    expect(isAllowedTbaPath("event/2026cocc/rankings")).toBe(true);
    expect(isAllowedTbaPath("event/2026cocc/coprs")).toBe(true);
    expect(isAllowedTbaPath("team/frc254")).toBe(false);
    expect(isAllowedTbaPath("event/2026cocc/../../status")).toBe(false);
  });
});

describe("tbaGet", () => {
  beforeEach(() => clearMemoryCache());

  it("calls TBA directly with the browser's read key when self-hosted", async () => {
    const fetch = vi.fn(async () => new Response("[]", { status: 200 }));
    await tbaGet({ kind: "direct", key: " abc " }, "event/2026cocc/matches", fetch);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://www.thebluealliance.com/api/v3/event/2026cocc/matches");
    expect((init.headers as Record<string, string>)["X-TBA-Auth-Key"]).toBe("abc");
  });

  it("explains a rejected key", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 401 }));
    await expect(tbaGet({ kind: "direct", key: "bad" }, "event/2026cocc/oprs", fetch)).rejects.toMatchObject({ code: "unauthorized" });
  });

  it("goes through the auth service when hosted and maps its errors", async () => {
    const session = new Session(new AuthClient("https://auth.example"), "rt", { onMe: () => {}, onExpired: () => {} });
    const api = vi.spyOn(session, "api");
    api.mockResolvedValueOnce([]);
    await tbaGet({ kind: "auth", session, team: 9068 }, "event/2026cocc/matches");
    expect(api).toHaveBeenCalledWith("GET", "/teams/9068/tba?path=event%2F2026cocc%2Fmatches");

    api.mockRejectedValueOnce(new AuthError("Your team hasn't saved a Blue Alliance key yet. An admin can add one in Settings.", 409, "tba_key_missing"));
    await expect(tbaGet({ kind: "auth", session, team: 9068 }, "event/2026cocc/matches")).rejects.toMatchObject({
      code: "tba_key_missing",
      status: 409,
      message: expect.stringContaining("An admin can add one in Settings"),
    });
    api.mockRejectedValueOnce(new AuthError("", 409, "tba_key_missing"));
    await expect(tbaGet({ kind: "auth", session, team: 9068 }, "event/2026cocc/matches")).rejects.toThrow("An admin can add one in Settings");
    api.mockRejectedValueOnce(new AuthError("Bad gateway", 502, "upstream"));
    await expect(tbaGet({ kind: "auth", session, team: 9068 }, "event/2026cocc/matches")).rejects.toMatchObject({ code: "upstream" });
  });

  it("refuses to send anything without access", async () => {
    await expect(tbaGet({ kind: "none", reason: "no-key" }, "event/2026cocc/matches")).rejects.toMatchObject({ code: "no_access" });
  });

  it("caches matches and joins OPR with rankings", async () => {
    const bodies: Record<string, unknown> = {
      "event/2026cocc/matches": [tbaMatch(1, [["1", "2", "3"], 30, 0], [["4", "5", "6"], 20, 0])],
      "event/2026cocc/oprs": { oprs: { frc1: 10, frc4: 7 } },
      "event/2026cocc/rankings": { rankings: [{ team_key: "frc1", rank: 1 }] },
    };
    const fetch = vi.fn(async (url: string | URL | Request) => {
      const path = String(url).replace("https://www.thebluealliance.com/api/v3/", "");
      return new Response(JSON.stringify(bodies[path]), { status: 200 });
    });
    const access = { kind: "direct" as const, key: "k" };
    const o = { fetch: fetch as unknown as typeof globalThis.fetch, cache: { storage: null } };
    expect(await fetchMatches(access, "2026cocc", o)).toHaveLength(1);
    expect(await fetchMatches(access, "2026cocc", o)).toHaveLength(1);
    const standings = await fetchStandings(access, "2026cocc", o);
    expect(standings.get("1")).toEqual({ opr: { opr: 10, dpr: null, ccwm: null }, rank: { rank: 1, wins: null, losses: null, ties: null, of: 1 } });
    expect(standings.get("4")?.rank).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("shows OPR before rankings exist (TBA 404s them early on)", async () => {
    const fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith("rankings") ? new Response("{}", { status: 404 }) : new Response(JSON.stringify({ oprs: { frc1: 3 } }), { status: 200 }),
    );
    const standings = await fetchStandings({ kind: "direct", key: "k" }, "2026cocc", {
      fetch: fetch as unknown as typeof globalThis.fetch,
      cache: { storage: null },
    });
    expect(standings.get("1")?.opr?.opr).toBe(3);
  });
});
