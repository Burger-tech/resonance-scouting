import { afterEach, describe, expect, it, vi } from "vitest";
import { api, AuthClient, AuthError, loadSavedMe, saveMe, Session, type Me, type TokenResponse } from "./session";

const me = (team: Me["team"] = null): Me => ({ user: { id: "u_1", name: "Ada", email: null, logins: ["github"] }, team, request: null });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("AuthClient", () => {
  it("sends JSON and bearer tokens, and surfaces the server's message", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json({ error: "team_exists", message: "Team 9068 is already on Resonance." }, 409));
    vi.stubGlobal("fetch", fetchMock);
    const client = new AuthClient("https://auth.example/");
    const err = await client.call("POST", "/teams", { body: { number: 9068 }, token: "t" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuthError);
    expect(err).toMatchObject({ status: 409, code: "team_exists", message: "Team 9068 is already on Resonance." });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://auth.example/teams");
    expect(init?.headers).toMatchObject({ Authorization: "Bearer t", "Content-Type": "application/json" });
    expect(init?.body).toBe('{"number":9068}');
  });

  it("reports an unreachable server as offline", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(new AuthClient("https://auth.example").providers()).rejects.toMatchObject({ code: "offline", status: 0 });
  });

  it("builds OAuth start links that come back to the dashboard", () => {
    const url = new URL(new AuthClient("https://auth.example").oauthUrl("google", "https://scout.example/"));
    expect(url.pathname).toBe("/oauth/google/start");
    expect(url.searchParams.get("return")).toBe("https://scout.example/");
  });
});

describe("Session", () => {
  function setup(responses: (() => Response)[]) {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => responses.shift()!());
    vi.stubGlobal("fetch", fetchMock);
    const seen: Me[] = [];
    const expired = vi.fn();
    const session = new Session(new AuthClient("https://auth.example"), "refresh-1", { onMe: (m) => seen.push(m), onExpired: expired });
    return { fetchMock, seen, expired, session };
  }
  const tokens = (token: string, ms = 15 * 60_000, team: Me["team"] = null): TokenResponse => ({
    accessToken: token,
    expiresAt: Date.now() + ms,
    me: me(team),
  });

  it("caches access tokens and shares one refresh between callers", async () => {
    const { fetchMock, seen, session } = setup([() => json(tokens("a1"))]);
    const [a, b] = await Promise.all([session.token(), session.token()]);
    expect([a, b]).toEqual(["a1", "a1"]);
    expect(await session.token()).toBe("a1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({ refreshToken: "refresh-1" });
    expect(seen).toHaveLength(1);
  });

  it("refreshes tokens that are about to expire, or when forced", async () => {
    const { fetchMock, session } = setup([() => json(tokens("a1", 30_000)), () => json(tokens("a2")), () => json(tokens("a3"))]);
    expect(await session.token()).toBe("a1");
    expect(await session.token()).toBe("a2");
    expect(await session.token(true)).toBe("a3");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("signs out when the refresh token is rejected", async () => {
    const { expired, session } = setup([() => json({ error: "session_expired", message: "Your session ended." }, 401)]);
    await expect(session.token()).rejects.toMatchObject({ status: 401 });
    expect(expired).toHaveBeenCalledOnce();
  });

  it("retries API calls once with a new token after a 401", async () => {
    const team = { number: 9068, name: "Resonance", role: "admin" as const, db: "team-9068" };
    const { fetchMock, seen, session } = setup([
      () => json(tokens("old")),
      () => json({ error: "unauthorized" }, 401),
      () => json(tokens("new")),
      () => json(tokens("after-create", 15 * 60_000, team), 201),
    ]);
    await session.token();
    const result = await api.createTeam(session, 9068, "Resonance");
    expect(result.team).toEqual(team);
    const auths = fetchMock.mock.calls.map(([, init]) => (init?.headers as Record<string, string>).Authorization);
    expect(auths).toEqual([undefined, "Bearer old", undefined, "Bearer new"]);
    expect(seen.at(-1)?.team).toEqual(team);
    expect(await session.token()).toBe("after-create");
  });
});

describe("saved profile (offline start)", () => {
  const saved = me({ number: 9068, name: "Resonance", role: "member", db: "team-9068" });

  it("keeps the profile for opening offline, and forgets it on sign-out", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    expect(loadSavedMe()).toBeNull();
    saveMe(saved);
    expect(loadSavedMe()).toEqual(saved);
    store.set("resonance.me", "{not json");
    expect(loadSavedMe()).toBeNull();
    store.set("resonance.me", JSON.stringify({ hello: 1 }));
    expect(loadSavedMe()).toBeNull();
    saveMe(saved);
    saveMe(null);
    expect(loadSavedMe()).toBeNull();
  });
});
