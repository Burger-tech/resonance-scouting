import { describe, expect, it } from "vitest";
import { href, parseHash, type Route } from "./router";

describe("router", () => {
  it("round-trips routes", () => {
    const routes: Route[] = [
      { name: "overview" },
      { name: "teams" },
      { name: "teams", team: "9068" },
      { name: "matches" },
      { name: "matches", match: "12" },
      { name: "pit" },
      { name: "settings" },
    ];
    for (const r of routes) expect(parseHash(href(r))).toMatchObject(r);
    expect(parseHash("#/teams")).toEqual({ name: "teams", team: undefined });
  });

  it("reads the OAuth return", () => {
    expect(parseHash("#/auth/callback?code=abc-123")).toEqual({ name: "callback", code: "abc-123", error: undefined });
    expect(parseHash("#/auth/callback?error=Sign-in+was+cancelled.")).toEqual({
      name: "callback",
      code: undefined,
      error: "Sign-in was cancelled.",
    });
  });

  it("falls back to overview", () => {
    expect(parseHash("")).toEqual({ name: "overview" });
    expect(parseHash("#/nope")).toEqual({ name: "overview" });
  });
});
