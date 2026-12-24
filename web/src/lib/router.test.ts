import { describe, expect, it } from "vitest";
import { href, parseHash, type Route } from "./router";

describe("router", () => {
  it("survives a badly escaped link instead of crashing the page", () => {
    expect(parseHash("#/teams/%E0%A4%A")).toEqual({ name: "teams", team: "%E0%A4%A" });
    expect(parseHash("#/matches/%")).toEqual({ name: "matches", match: "%" });
  });

  it("round-trips routes", () => {
    const routes: Route[] = [
      { name: "overview" },
      { name: "teams" },
      { name: "teams", team: "9068" },
      { name: "matches" },
      { name: "matches", match: "12" },
      { name: "scout" },
      { name: "scout", match: "12", team: "9068" },
      { name: "pit" },
      { name: "events" },
      { name: "events", tab: "reports" },
      { name: "strategy" },
      { name: "strategy", tab: "match" },
      { name: "strategy", tab: "selection" },
      { name: "pit", team: "254" },
      { name: "pit", team: "new" },
      { name: "ai" },
      { name: "settings" },
      { name: "settings", page: "ai-insights" },
      { name: "settings", page: "members" },
      { name: "setup" },
      { name: "setup", step: "tablets" },
      { name: "invite", token: "rsi_0123456789abcdef_secret-part" },
      { name: "forgot" },
      { name: "reset", token: "AbC-123_xyz" },
      { name: "settings", discord: "linked" },
    ];
    for (const r of routes) expect(parseHash(href(r))).toMatchObject(r);
    expect(parseHash("#/teams")).toEqual({ name: "teams", team: undefined });
    expect(parseHash("#/settings")).toEqual({ name: "settings", discord: undefined });
    expect(href({ name: "settings" })).toBe("#/settings");
    expect(parseHash("#/settings/ai-insights")).toEqual({ name: "settings", page: "ai-insights" });
    expect(parseHash("#/gpu")).toEqual({ name: "ai" });
    expect(parseHash("#/settings/nope")).toEqual({ name: "settings", discord: undefined });
  });

  it("reads the OAuth return", () => {
    expect(parseHash("#/auth/callback?code=abc-123")).toEqual({ name: "callback", code: "abc-123", error: undefined });
    expect(parseHash("#/auth/callback?error=Sign-in+was+cancelled.")).toEqual({
      name: "callback",
      code: undefined,
      error: "Sign-in was cancelled.",
    });
  });

  it("reads scout prefills", () => {
    expect(parseHash("#/scout?team=254")).toEqual({ name: "scout", match: undefined, team: "254" });
    expect(href({ name: "scout", match: "Q 3" })).toBe("#/scout?match=Q+3");
  });

  it("drops leading zeros from team and match numbers", () => {
    expect(parseHash("#/teams/09068")).toEqual({ name: "teams", team: "9068" });
    expect(parseHash("#/matches/012")).toEqual({ name: "matches", match: "12" });
    expect(parseHash("#/pit/0254")).toEqual({ name: "pit", team: "254" });
    expect(parseHash("#/pit/new")).toEqual({ name: "pit", team: "new" });
    expect(parseHash("#/scout?match=07&team=0")).toEqual({ name: "scout", match: "7", team: "0" });
  });

  it("falls back to overview", () => {
    expect(parseHash("")).toEqual({ name: "overview" });
    expect(parseHash("#/nope")).toEqual({ name: "overview" });
  });
});
