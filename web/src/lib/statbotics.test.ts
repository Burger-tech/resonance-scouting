import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearMemoryCache } from "./cache";
import { fetchEventEpa, isFrcEventKey, parseTeamEvent, parseTeamEvents, StatboticsError } from "./statbotics";

// The v3 shape, as Statbotics returns it for a team event.
const v3 = {
  team: 9068,
  year: 2026,
  event: "2026cocc",
  team_name: "Chatfield Robotics",
  epa: {
    total_points: { mean: 42.6, sd: 8.1 },
    unitless: 1612,
    breakdown: { total_points: 42.6, auto_points: 11.2, teleop_points: 24.9, endgame_points: 6.5, rp_1: 0.4 },
  },
  record: { qual: { wins: 6, losses: 2, ties: 0, rank: 4, num_teams: 40 } },
};

describe("Statbotics parsing", () => {
  it("reads EPA and its breakdown from a v3 team event", () => {
    expect(parseTeamEvent(v3)).toEqual({
      team: "9068",
      name: "Chatfield Robotics",
      total: 42.6,
      auto: 11.2,
      teleop: 24.9,
      endgame: 6.5,
      rank: 4,
    });
  });

  it("falls back to the flat v2 fields", () => {
    expect(parseTeamEvent({ team: "254", epa_end: 60, auto_epa_end: 20, teleop_epa_end: 30, endgame_epa_end: 10 })).toMatchObject({
      team: "254",
      total: 60,
      auto: 20,
      teleop: 30,
      endgame: 10,
      rank: null,
    });
  });

  it("turns missing or odd fields into null instead of failing", () => {
    expect(parseTeamEvent({ team: 1619, epa: { total_points: "lots", breakdown: null }, record: "?" })).toEqual({
      team: "1619",
      name: null,
      total: null,
      auto: null,
      teleop: null,
      endgame: null,
      rank: null,
    });
    expect(parseTeamEvent({ team: 0 })).toBeNull();
    expect(parseTeamEvent("nope")).toBeNull();
    expect(parseTeamEvent({ team: Number.NaN })).toBeNull();
  });

  it("keys a list by team and skips rows without one", () => {
    const map = parseTeamEvents([v3, { team: null }, { team: 254, epa: { total_points: 60 } }]);
    expect([...map.keys()]).toEqual(["9068", "254"]);
    expect(map.get("254")?.total).toBe(60);
    expect(() => parseTeamEvents({ detail: "Internal Server Error" })).toThrow(StatboticsError);
  });

  it("only asks about real FRC event keys", () => {
    expect(isFrcEventKey("2026cocc")).toBe(true);
    expect(isFrcEventKey("2026demo")).toBe(false);
    expect(isFrcEventKey("practice")).toBe(false);
    expect(isFrcEventKey(undefined)).toBe(false);
  });
});

describe("fetchEventEpa", () => {
  beforeEach(() => clearMemoryCache());
  const cache = { storage: null };

  it("fetches the event once and caches it", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify([v3]), { status: 200 }));
    const first = await fetchEventEpa("2026cocc", { fetch, cache });
    const again = await fetchEventEpa("2026cocc", { fetch, cache });
    expect(first.get("9068")?.total).toBe(42.6);
    expect(again.get("9068")?.auto).toBe(11.2);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toBe("https://api-statbotics.popcornpenguins.com/v3/team_events?event=2026cocc&limit=1000");
  });

  it("reports a 500 or a network failure as unavailable, and tries again next time", async () => {
    const down = vi.fn(async () => new Response("Internal Server Error", { status: 500 }));
    await expect(fetchEventEpa("2026cocc", { fetch: down, cache })).rejects.toThrow("Statbotics returned 500.");
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(fetchEventEpa("2026cocc", { fetch: offline, cache })).rejects.toThrow("Can't reach Statbotics.");
    const up = vi.fn(async () => new Response("[]", { status: 200 }));
    expect((await fetchEventEpa("2026cocc", { fetch: up, cache })).size).toBe(0);
  });
});
