import { afterEach, describe, expect, it, vi } from "vitest";
import { changePassword, isValidTeamNumber, logIn, signUp, teamUsername, userDbName } from "./auth";

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("names", () => {
  it("maps team numbers to account and couch_peruser database names", () => {
    expect(teamUsername("9068")).toBe("frc9068");
    expect(teamUsername("0254")).toBe("frc254");
    expect(userDbName("frc9068")).toBe("userdb-66726339303638");
  });

  it("validates team numbers", () => {
    expect(isValidTeamNumber("9068")).toBe(true);
    expect(isValidTeamNumber("0")).toBe(false);
    expect(isValidTeamNumber("123456")).toBe(false);
    expect(isValidTeamNumber("abc")).toBe(false);
  });
});

describe("signUp", () => {
  it("creates a role-less _users document", async () => {
    const fetchMock = vi.fn(async () => json({ ok: true, id: "org.couchdb.user:frc9068", rev: "1-a" }, 201));
    vi.stubGlobal("fetch", fetchMock);
    const s = await signUp("https://db.example/", { teamNumber: "9068", teamName: " Resonance ", password: "hunter22" });
    expect(s).toEqual({ username: "frc9068", password: "hunter22", teamNumber: "9068", teamName: "Resonance" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://db.example/_users/org.couchdb.user%3Afrc9068");
    expect(init.method).toBe("PUT");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ _id: "org.couchdb.user:frc9068", name: "frc9068", type: "user", roles: [], password: "hunter22" });
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("explains a taken team number", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "conflict" }, 409)));
    await expect(signUp("https://db.example", { teamNumber: "254", teamName: "", password: "12345678" })).rejects.toThrow(
      "Team 254 already has an account",
    );
  });
});

describe("logIn", () => {
  it("checks the session and reads the team name", async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      url.endsWith("/_session")
        ? json({ ok: true, userCtx: { name: "frc9068", roles: [] } })
        : json({ _id: "org.couchdb.user:frc9068", name: "frc9068", teamNumber: "9068", teamName: "Resonance" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const s = await logIn("https://db.example", "9068", "pässword");
    expect(s.teamName).toBe("Resonance");
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    const auth = (init.headers as Record<string, string>).Authorization!;
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(auth.slice(6)), (c) => c.charCodeAt(0)));
    expect(decoded).toBe("frc9068:pässword");
  });

  it("rejects bad passwords with a friendly message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "unauthorized" }, 401)));
    await expect(logIn("https://db.example", "9068", "nope")).rejects.toThrow("Wrong team number or password.");
  });
});

describe("changePassword", () => {
  it("re-saves the user doc with the new password", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "PUT" ? json({ ok: true }, 201) : json({ _id: "org.couchdb.user:frc9068", _rev: "3-x", name: "frc9068", roles: [], type: "user" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = { username: "frc9068", password: "old-pass", teamNumber: "9068", teamName: "" };
    const next = await changePassword("https://db.example", session, "new-pass1");
    expect(next.password).toBe("new-pass1");
    const put = fetchMock.mock.calls[1]![1] as RequestInit;
    expect(JSON.parse(put.body as string)).toMatchObject({ _rev: "3-x", password: "new-pass1" });
  });
});
