import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";
import { secretBytes, sha256, signJwt, verifyJwt } from "../src/jwt";
import { pkceChallenge, Store } from "../src/store";
import { clearGpuCatalog, sweepCloudRuns } from "../src/cloud";
import { FakeCouch } from "./fake-couch";

const SECRET = btoa("0123456789abcdef0123456789abcdef");
const DASH = "https://scout.example.org";
const AUTH = "https://auth.example.org";

let couch: FakeCouch;
let env: Env;
let providerCalls: string[];
/** RunPod pods the fake API knows, and the ones deleted. */
let runpodPods: { id: string; name: string }[];
let runpodDeleted: string[];
/** The team's RunPod key was revoked on RunPod after it was saved. */
let runpodRevoked: boolean;
/** RunPod is down: its pod list and deletes fail. */
let runpodDown: boolean;
/** What the fake Resend was asked to send. */
let emails: { headers: Headers; body: { from: string; to: string[]; subject: string; html: string; text: string } }[];

/** RunPod's GPU catalog (v2), trimmed to what the Worker reads. */
const gpu = (id: string, name: string, memory: number, secure: number, availability = "HIGH", extra: Record<string, unknown> = {}) => ({
  id, name, manufacturer: id.startsWith("AMD") ? "AMD" : "NVIDIA", memory, secure: true, community: true,
  price: { secure, community: secure * 0.7 }, availability, ...extra,
});
const RUNPOD_CATALOG = [
  gpu("NVIDIA GeForce RTX 4090", "RTX 4090", 24, 0.69),
  gpu("NVIDIA GeForce RTX 5090", "RTX 5090", 32, 0.89),
  gpu("NVIDIA RTX PRO 4500 Blackwell", "RTX PRO 4500", 32, 0.64, "LOW"),
  gpu("NVIDIA RTX A6000", "RTX A6000", 48, 0.69),
  gpu("NVIDIA A40", "A40", 48, 0.59, "NONE"),
  gpu("NVIDIA L40S", "L40S", 48, 1.09, "MEDIUM"),
  gpu("NVIDIA RTX 6000 Ada Generation", "RTX 6000 Ada", 48, 0.99, "HIGH", { secure: false }),
  gpu("NVIDIA A100 80GB PCIe", "A100 PCIe", 80, 2.09),
  gpu("AMD Instinct MI300X OAM", "MI300X", 192, 2.49),
];

beforeEach(() => {
  clearGpuCatalog();
  runpodRevoked = false;
  runpodDown = false;
  couch = new FakeCouch();
  couch.createDb("resonance_auth");
  env = {
    COUCHDB_URL: couch.url,
    COUCHDB_ADMIN_USER: couch.admin.user,
    COUCHDB_ADMIN_PASSWORD: couch.admin.password,
    JWT_SECRET: SECRET,
    DASHBOARD_ORIGINS: `${DASH}, http://localhost:5173`,
    APP_DB: "resonance_auth",
    GOOGLE_CLIENT_ID: "google-id",
    GOOGLE_CLIENT_SECRET: "google-secret",
    GITHUB_CLIENT_ID: "github-id",
    GITHUB_CLIENT_SECRET: "github-secret",
  };
  providerCalls = [];
  runpodPods = [];
  runpodDeleted = [];
  emails = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (couch.handles(url)) return couch.fetch(url, init);
    providerCalls.push(url);
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    const header = (name: string) => new Headers(init?.headers).get(name) ?? "";
    if (url === "https://api.resend.com/emails") {
      if (header("Authorization") !== "Bearer re_test_key") return new Response(JSON.stringify({ message: "API key is invalid" }), { status: 401 });
      const sent = JSON.parse(String(init?.body));
      if (sent.to[0].startsWith("full@")) return new Response(JSON.stringify({ name: "daily_quota_exceeded", message: "quota" }), { status: 429 });
      emails.push({ headers: new Headers(init?.headers), body: sent });
      return ok({ id: `email-${emails.length}` });
    }
    if (url.startsWith("https://api.runpod.io/v2/catalog/gpus?")) {
      if (runpodRevoked || header("Authorization") !== "Bearer rpa_GOODKEY123") return new Response("{}", { status: 401 });
      return ok({ gpus: RUNPOD_CATALOG });
    }
    if (url.startsWith("https://api.runpod.io/v2/pods")) {
      if (runpodDown) return new Response("upstream error", { status: 503 });
      if (header("Authorization") !== "Bearer rpa_GOODKEY123") return new Response("{}", { status: 401 });
      if (init?.method === "DELETE") {
        runpodDeleted.push(decodeURIComponent(url.split("/").pop()!));
        return ok({});
      }
      return ok({ pods: runpodPods });
    }
    if (url === "https://huggingface.co/api/whoami-v2") {
      return header("Authorization").startsWith("Bearer hf_") ? ok({ name: "ada-hf" }) : new Response("{}", { status: 401 });
    }
    if (url === "https://huggingface.co/facebook/sam3/resolve/main/sam3.pt") {
      return new Response(null, { status: header("Authorization") === "Bearer hf_withsam3" ? 302 : 403 });
    }
    if (url === "https://www.thebluealliance.com/api/v3/status") {
      return header("X-TBA-Auth-Key") === "tba_goodkey" ? ok({ current_season: 2026 }) : new Response("{}", { status: 401 });
    }
    if (url.startsWith("https://api.anthropic.com/v1/models/")) {
      return header("x-api-key").startsWith("sk-ant-api03-good") ? ok({}) : new Response("{}", { status: 401 });
    }
    if (url.startsWith("https://api.openai.com/v1/models/")) {
      if (url.endsWith("/gpt-6.3-astra")) return new Response("{}", { status: 404 });
      return header("Authorization").startsWith("Bearer sk-proj-good") ? ok({}) : new Response("{}", { status: 401 });
    }
    if (url === "https://oauth2.googleapis.com/token") {
      const form = new URLSearchParams(String(init?.body));
      return form.get("code") === "good-code" ? ok({ access_token: "g-token" }) : new Response("{}", { status: 400 });
    }
    if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
      return ok({ sub: "google-123", email: "Ada@Example.com", email_verified: true, name: "Ada Lovelace" });
    }
    if (url === "https://github.com/login/oauth/access_token") return ok({ access_token: "gh-token" });
    if (url === "https://api.github.com/user") return ok({ id: 42, login: "octo", name: null });
    if (url === "https://api.github.com/user/emails") {
      return ok([
        { email: "old@example.com", primary: false, verified: true },
        { email: "octo@example.com", primary: true, verified: true },
      ]);
    }
    return new Response("not stubbed", { status: 599 });
  });
});

afterEach(() => vi.unstubAllGlobals());

async function call(method: string, path: string, opts: { body?: unknown; token?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { Origin: DASH, ...opts.headers };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await worker.fetch(
    new Request(`${AUTH}${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }),
    env,
  );
  const text = await res.text();
  return { status: res.status, headers: res.headers, data: text ? (JSON.parse(text) as any) : null };
}

async function signUp(name: string, email: string, password = "correct horse") {
  const r = await call("POST", "/signup", { body: { name, email, password } });
  expect(r.status).toBe(200);
  return r.data as { refreshToken: string; accessToken: string; me: any };
}

const roles = async (token: string) => (await verifyJwt(secretBytes(SECRET), token))?.["_couchdb.roles"];

describe("accounts", () => {
  it("signs up, signs in and refreshes", async () => {
    const s = await signUp("Ada", "Ada@Example.com");
    expect(s.me).toMatchObject({ user: { name: "Ada", email: "ada@example.com", logins: ["email"] }, team: null, request: null });
    expect(await roles(s.accessToken)).toEqual([]);

    // CouchDB holds the password, not the app database.
    const uid = s.me.user.id as string;
    expect(couch.doc("_users", `org.couchdb.user:${uid}`)).toMatchObject({ name: uid, roles: [] });
    expect(JSON.stringify(couch.doc("resonance_auth", `user:${uid}`))).not.toContain("correct horse");

    expect((await call("POST", "/signup", { body: { name: "X", email: "ada@example.com", password: "something else" } })).status).toBe(409);
    expect((await call("POST", "/login", { body: { email: "ada@example.com", password: "nope nope" } })).status).toBe(401);
    expect((await call("POST", "/login", { body: { email: "nobody@example.com", password: "nope nope" } })).status).toBe(401);
    const login = await call("POST", "/login", { body: { email: " ADA@example.com ", password: "correct horse" } });
    expect(login.status).toBe(200);
    expect(login.data.me.user.id).toBe(uid);

    const refreshed = await call("POST", "/token", { body: { refreshToken: s.refreshToken } });
    expect(refreshed.status).toBe(200);
    expect((await verifyJwt(secretBytes(SECRET), refreshed.data.accessToken))?.sub).toBe(uid);

    expect((await call("POST", "/logout", { body: { refreshToken: s.refreshToken } })).status).toBe(200);
    expect((await call("POST", "/token", { body: { refreshToken: s.refreshToken } })).status).toBe(401);
  });

  it("validates sign-up input", async () => {
    expect((await call("POST", "/signup", { body: { name: "A", email: "not-an-email", password: "longenough" } })).status).toBe(400);
    expect((await call("POST", "/signup", { body: { name: "A", email: "a@b.co", password: "short" } })).status).toBe(400);
    expect((await call("POST", "/signup", { body: { email: "a@b.co", password: "longenough" } })).status).toBe(400);
  });

  it("rejects bad, expired and tampered access tokens", async () => {
    const s = await signUp("Ada", "ada@example.com");
    expect((await call("GET", "/me")).status).toBe(401);
    expect((await call("GET", "/me", { token: s.accessToken })).status).toBe(200);
    const expired = await signJwt(secretBytes(SECRET), { sub: s.me.user.id, exp: Math.floor(Date.now() / 1000) - 5 });
    expect((await call("GET", "/me", { token: expired })).status).toBe(401);
    const [h, , sig] = s.accessToken.split(".");
    const forged = `${h}.${btoa(JSON.stringify({ sub: s.me.user.id, "_couchdb.roles": ["_admin"], exp: 9e9 })).replace(/=+$/, "")}.${sig}`;
    expect((await call("GET", "/me", { token: forged })).status).toBe(401);
  });

  it("changes names and passwords", async () => {
    const s = await signUp("Ada", "ada@example.com");
    expect((await call("PATCH", "/me", { token: s.accessToken, body: { name: "Countess" } })).data.user.name).toBe("Countess");
    expect((await call("POST", "/me/password", { token: s.accessToken, body: { current: "wrong pass", password: "new password" } })).status).toBe(401);
    expect((await call("POST", "/me/password", { token: s.accessToken, body: { current: "correct horse", password: "new password" } })).status).toBe(200);
    expect((await call("POST", "/login", { body: { email: "ada@example.com", password: "new password" } })).status).toBe(200);
  });
});

describe("teams", () => {
  it("lets the first member register the team and approves the rest", async () => {
    const ada = await signUp("Ada", "ada@example.com");
    const bob = await signUp("Bob", "bob@example.com");

    expect((await call("GET", "/teams/9068")).status).toBe(404);
    expect((await call("POST", "/teams", { token: ada.accessToken, body: { number: "abc", name: "R" } })).status).toBe(400);
    const created = await call("POST", "/teams", { token: ada.accessToken, body: { number: "9068", name: "Resonance" } });
    expect(created.status).toBe(201);
    expect(created.data.me.team).toEqual({ number: 9068, name: "Resonance", role: "admin", db: "team-9068" });
    expect(await roles(created.data.accessToken)).toEqual(["team-9068"]);
    expect(couch.dbs.get("team-9068")?.security).toEqual({
      admins: { names: [], roles: [] },
      members: { names: [], roles: ["team-9068"] },
    });
    const adaToken = created.data.accessToken as string;

    // Someone else can't claim the same number.
    const dup = await call("POST", "/teams", { token: bob.accessToken, body: { number: 9068, name: "Imposters" } });
    expect(dup.status).toBe(409);
    expect(dup.data.error).toBe("team_exists");

    expect((await call("GET", "/teams/9068")).data).toEqual({ number: 9068, name: "Resonance" });
    const asked = await call("POST", "/teams/9068/requests", { token: bob.accessToken });
    expect(asked.status).toBe(201);
    expect(asked.data.request).toMatchObject({ team: 9068, name: "Resonance" });
    expect((await call("GET", "/teams/9068/members", { token: bob.accessToken })).status).toBe(403);

    const list = await call("GET", "/teams/9068/members", { token: adaToken });
    expect(list.data.members.map((m: any) => m.name)).toEqual(["Ada"]);
    expect(list.data.requests.map((m: any) => m.name)).toEqual(["Bob"]);

    const bobId = bob.me.user.id as string;
    expect((await call("POST", `/teams/9068/requests/${bobId}/approve`, { token: bob.accessToken })).status).toBe(403);
    expect((await call("POST", `/teams/9068/requests/${bobId}/approve`, { token: adaToken })).status).toBe(200);
    expect((await call("POST", `/teams/9068/requests/${bobId}/approve`, { token: adaToken })).status).toBe(404);

    const bobNow = await call("POST", "/token", { body: { refreshToken: bob.refreshToken } });
    expect(bobNow.data.me.team).toMatchObject({ number: 9068, role: "member" });
    expect(await roles(bobNow.data.accessToken)).toEqual(["team-9068"]);
    const bobToken = bobNow.data.accessToken as string;

    // Members see the roster but not requests, and can't manage it.
    const asMember = await call("GET", "/teams/9068/members", { token: bobToken });
    expect(asMember.data.members.map((m: any) => [m.name, m.role])).toEqual([["Ada", "admin"], ["Bob", "member"]]);
    expect(asMember.data.requests).toEqual([]);
    expect((await call("PATCH", `/teams/9068/members/${bobId}`, { token: bobToken, body: { role: "admin" } })).status).toBe(403);
    expect((await call("GET", "/teams/9068/sync", { token: bobToken })).status).toBe(403);

    // A team always keeps one admin.
    const adaId = ada.me.user.id as string;
    expect((await call("PATCH", `/teams/9068/members/${adaId}`, { token: adaToken, body: { role: "member" } })).status).toBe(409);
    expect((await call("DELETE", `/teams/9068/members/${adaId}`, { token: adaToken })).status).toBe(409);
    expect((await call("PATCH", `/teams/9068/members/${bobId}`, { token: adaToken, body: { role: "admin" } })).data.role).toBe("admin");
    expect((await call("PATCH", `/teams/9068/members/${adaId}`, { token: adaToken, body: { role: "member" } })).status).toBe(200);

    // Ada leaves; Bob (now the only admin) can't delete a team that still has... just himself.
    const left = await call("DELETE", `/teams/9068/members/${adaId}`, { token: adaToken });
    expect(left.status).toBe(200);
    expect(left.data.me.team).toBeNull();
    expect(await roles(left.data.accessToken)).toEqual([]);
  });

  it("denies and cancels join requests", async () => {
    const ada = await signUp("Ada", "ada@example.com");
    const bob = await signUp("Bob", "bob@example.com");
    const t = (await call("POST", "/teams", { token: ada.accessToken, body: { number: 254, name: "Cheesy" } })).data.accessToken;
    expect((await call("POST", "/teams/1/requests", { token: bob.accessToken })).status).toBe(404);
    await call("POST", "/teams/254/requests", { token: bob.accessToken });
    expect((await call("DELETE", `/teams/254/requests/${bob.me.user.id}`, { token: t })).status).toBe(200);
    expect((await call("GET", "/me", { token: bob.accessToken })).data.request).toBeNull();
    await call("POST", "/teams/254/requests", { token: bob.accessToken });
    expect((await call("DELETE", "/me/request", { token: bob.accessToken })).data.request).toBeNull();
    expect((await call("GET", "/teams/254/members", { token: t })).data.requests).toEqual([]);
  });

  it("creates tablet sync logins and deletes empty teams", async () => {
    const ada = await signUp("Ada", "ada@example.com");
    const t = (await call("POST", "/teams", { token: ada.accessToken, body: { number: 1678, name: "Citrus" } })).data.accessToken;
    expect((await call("GET", "/teams/1678/sync", { token: t })).data).toMatchObject({ username: "team-1678-sync", exists: false });
    const sync = await call("POST", "/teams/1678/sync", { token: t });
    expect(sync.data).toMatchObject({ username: "team-1678-sync", url: couch.url, db: "team-1678" });
    expect(sync.data.password).toMatch(/^[\w-]{20,}$/);
    expect(couch.doc("_users", "org.couchdb.user:team-1678-sync")).toMatchObject({ roles: ["team-1678"], password: sync.data.password });

    // What deleting the team clears in one batch, next to another team's key that must stay.
    const store = new Store(env);
    for (const doc of [
      { _id: "agent:a1678", type: "agent", team: 1678 },
      { _id: "agent:a9999", type: "agent", team: 9999 },
      { _id: "invite:i1678", type: "invite", team: 1678 },
      { _id: "gpukeys:1678", type: "gpukeys" },
      { _id: "invitequota:1678", type: "invitequota" },
    ]) await store.couch.put(store.db, doc);

    const del = await call("DELETE", "/teams/1678", { token: t });
    expect(del.status).toBe(200);
    for (const id of ["agent:a1678", "invite:i1678", "gpukeys:1678", "invitequota:1678"]) expect(couch.doc("resonance_auth", id)).toBeUndefined();
    expect(couch.doc("resonance_auth", "agent:a9999")).toBeDefined();
    expect(del.data.me.team).toBeNull();
    expect(couch.dbs.has("team-1678")).toBe(false);
    expect(couch.doc("_users", "org.couchdb.user:team-1678-sync")).toBeUndefined();
    expect((await call("GET", "/teams/1678")).status).toBe(404);
  });
});

describe("password resets and sign-in limits", () => {
  const reset = () => {
    const mail = emails.at(-1)!.body;
    const link = /https:\/\/\S+#\/reset\/([\w-]+)/.exec(mail.text)!;
    return { mail, link: link[0], token: link[1]! };
  };

  it("emails a one-time link that sets a new password and signs out old sessions", async () => {
    env.RESEND_API_KEY = "re_test_key";
    const s = await signUp("Ada", "ada@example.com");
    const r = await call("POST", "/password/forgot", { body: { email: " ADA@example.com", returnTo: `${DASH}/somewhere?x=1` } });
    expect(r.status).toBe(200);
    const { mail, link, token } = reset();
    expect(mail.to).toEqual(["ada@example.com"]);
    expect(mail.subject).toMatch(/reset/i);
    expect(link.startsWith(`${DASH}/somewhere#/reset/`)).toBe(true);
    expect(mail.html).toContain(link);
    // Only the hash is stored.
    expect(JSON.stringify([...couch.dbs.get("resonance_auth")!.docs.values()])).not.toContain(token);

    expect((await call("POST", "/password/reset", { body: { token, password: "short" } })).status).toBe(400);
    const done = await call("POST", "/password/reset", { body: { token, password: "brand new pass" } });
    expect(done.status).toBe(200);
    expect(done.data.me.user.id).toBe(s.me.user.id);
    // One use only; the old password and old sessions are gone, the new session works.
    expect((await call("POST", "/password/reset", { body: { token, password: "another pass" } })).data.error).toBe("bad_reset");
    expect((await call("POST", "/login", { body: { email: "ada@example.com", password: "correct horse" } })).status).toBe(401);
    expect((await call("POST", "/login", { body: { email: "ada@example.com", password: "brand new pass" } })).status).toBe(200);
    expect((await call("POST", "/token", { body: { refreshToken: s.refreshToken } })).status).toBe(401);
    expect((await call("POST", "/token", { body: { refreshToken: done.data.refreshToken } })).status).toBe(200);
  });

  it("answers the same for unknown addresses, limits emails, and refuses foreign return addresses", async () => {
    env.RESEND_API_KEY = "re_test_key";
    await signUp("Ada", "ada@example.com");
    expect((await call("POST", "/password/forgot", { body: { email: "nobody@example.com", returnTo: DASH } })).status).toBe(200);
    expect(emails).toHaveLength(0);
    expect((await call("POST", "/password/forgot", { body: { email: "ada@example.com", returnTo: "https://evil.example" } })).status).toBe(400);
    for (let i = 0; i < 5; i++) {
      expect((await call("POST", "/password/forgot", { body: { email: "ada@example.com", returnTo: DASH }, headers: { "CF-Connecting-IP": `10.0.0.${i}` } })).status).toBe(200);
    }
    expect(emails).toHaveLength(3);
    // Too many requests from one address.
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await call("POST", "/password/forgot", { body: { email: "x@example.com", returnTo: DASH }, headers: { "CF-Connecting-IP": "10.9.9.9" } })).status);
    expect(statuses.at(-1)).toBe(429);
  });

  it("says so when the site can't send email, and expires links", async () => {
    await signUp("Ada", "ada@example.com");
    expect((await call("POST", "/password/forgot", { body: { email: "ada@example.com", returnTo: DASH } })).data.error).toBe("email_off");
    env.RESEND_API_KEY = "re_test_key";
    await call("POST", "/password/forgot", { body: { email: "ada@example.com", returnTo: DASH } });
    const { token } = reset();
    const id = `reset:${await sha256(token)}`;
    const doc = couch.doc<Record<string, unknown>>("resonance_auth", id)!;
    couch.dbs.get("resonance_auth")!.docs.set(id, { ...doc, expiresAt: Date.now() - 1 } as never);
    expect((await call("POST", "/password/reset", { body: { token, password: "brand new pass" } })).data.error).toBe("bad_reset");
  });

  it("changing the password signs out other devices but keeps this one", async () => {
    const s = await signUp("Ada", "ada@example.com");
    const other = (await call("POST", "/login", { body: { email: "ada@example.com", password: "correct horse" } })).data;
    const changed = await call("POST", "/me/password", { token: s.accessToken, body: { current: "correct horse", password: "new password" } });
    expect(changed.status).toBe(200);
    expect((await call("POST", "/token", { body: { refreshToken: other.refreshToken } })).status).toBe(401);
    expect((await call("POST", "/token", { body: { refreshToken: s.refreshToken } })).status).toBe(401);
    expect((await call("POST", "/token", { body: { refreshToken: changed.data.refreshToken } })).status).toBe(200);
  });

  it("limits wrong passwords per address, so a stranger can't lock the owner out", async () => {
    await signUp("Ada", "ada@example.com");
    const attacker = { "CF-Connecting-IP": "203.0.113.7" };
    const tries = [];
    for (let i = 0; i < 6; i++) tries.push((await call("POST", "/login", { body: { email: "ada@example.com", password: "guess guess" }, headers: attacker })).status);
    expect(tries).toEqual([401, 401, 401, 401, 401, 429]);
    // Even the right password waits, from the guessing address...
    expect((await call("POST", "/login", { body: { email: "ada@example.com", password: "correct horse" }, headers: attacker })).status).toBe(429);
    // ...but the owner, elsewhere, signs straight in.
    expect((await call("POST", "/login", { body: { email: "ada@example.com", password: "correct horse" }, headers: { "CF-Connecting-IP": "198.51.100.2" } })).status).toBe(200);
  });
});

describe("review fixes", () => {
  const lastResetToken = () => /#\/reset\/([\w-]+)/.exec(emails.at(-1)!.body.text)![1]!;

  it("a password change stops old access tokens getting new ones, and kills reset links", async () => {
    env.RESEND_API_KEY = "re_test_key";
    const s = await signUp("Ada", "ada@example.com");
    await call("POST", "/password/forgot", { body: { email: "ada@example.com", returnTo: DASH } });
    const link = lastResetToken();
    const changed = await call("POST", "/me/password", { token: s.accessToken, body: { current: "correct horse", password: "new password" } });
    expect(changed.status).toBe(200);
    // The old access token can't make a team, accept an invite, or read the profile any more.
    expect((await call("GET", "/me", { token: s.accessToken })).status).toBe(401);
    expect((await call("GET", "/me", { token: changed.data.accessToken })).status).toBe(200);
    expect((await call("POST", "/password/reset", { body: { token: link, password: "attacker pass" } })).data.error).toBe("bad_reset");
  });

  it("using one reset link makes the others stale", async () => {
    env.RESEND_API_KEY = "re_test_key";
    await signUp("Ada", "ada@example.com");
    await call("POST", "/password/forgot", { body: { email: "ada@example.com", returnTo: DASH } });
    const first = lastResetToken();
    await call("POST", "/password/forgot", { body: { email: "ada@example.com", returnTo: DASH } });
    const second = lastResetToken();
    expect((await call("POST", "/password/reset", { body: { token: second, password: "second pass" } })).status).toBe(200);
    expect((await call("POST", "/password/reset", { body: { token: first, password: "first pass!" } })).data.error).toBe("bad_reset");
  });

  it("keeps spaces in passwords, so what's saved is what signs in", async () => {
    env.RESEND_API_KEY = "re_test_key";
    await signUp("Ada", "ada@example.com");
    await call("POST", "/password/forgot", { body: { email: "ada@example.com", returnTo: DASH } });
    expect((await call("POST", "/password/reset", { body: { token: lastResetToken(), password: "  spaced out  " } })).status).toBe(200);
    expect((await call("POST", "/login", { body: { email: "ada@example.com", password: "  spaced out  " } })).status).toBe(200);
    expect((await call("POST", "/login", { body: { email: "ada@example.com", password: "spaced out" } })).status).toBe(401);
  });

  it("limits unknown addresses exactly like real ones, so the limit doesn't reveal accounts", async () => {
    await signUp("Ada", "ada@example.com");
    const from = { "CF-Connecting-IP": "203.0.113.9" };
    const tries = async (email: string) => {
      const out = [];
      for (let i = 0; i < 6; i++) out.push((await call("POST", "/login", { body: { email, password: "guess guess" }, headers: from })).status);
      return out;
    };
    expect(await tries("ada@example.com")).toEqual(await tries("nobody@example.com"));
  });

  it("saves a Blue Alliance key on a site without the cloud runner", async () => {
    env.GPU_KEYS_SECRET = btoa("k".repeat(32));
    const ada = await signUp("Ada", "ada-tba@example.com");
    const t = (await call("POST", "/teams", { token: ada.accessToken, body: { number: 4100, name: "Own GPU" } })).data.accessToken as string;
    expect((await call("PATCH", "/teams/4100/gpu-keys", { token: t, body: { tba: "tba_goodkey" } })).status).toBe(200);
    expect((await call("PATCH", "/teams/4100/gpu-keys", { token: t, body: { runpod: "rpa_GOODKEY123" } })).status).toBe(503);
  });
});

describe("agent keys", () => {
  async function adminOf(team: number) {
    const ada = await signUp("Ada", `ada-${team}@example.com`);
    return (await call("POST", "/teams", { token: ada.accessToken, body: { number: team, name: "GPU Gang" } })).data.accessToken as string;
  }

  it("issues, lists and revokes keys that only write AI results", async () => {
    const t = await adminOf(2102);
    const made = await call("POST", "/teams/2102/agents", { token: t, body: { name: "Vast 5090" } });
    expect(made.status).toBe(201);
    expect(made.data.key).toMatch(/^rsa_[0-9a-f]{16}_[\w-]{16,}$/);
    expect(made.data.agent).toMatchObject({ name: "Vast 5090", lastUsedAt: null });
    expect(couch.doc("team-2102", "_design/agent-guard")).toMatchObject({ version: 8 });
    expect(couch.doc("team-2102", "_design/agent-guard")?.validate_doc_update).toContain("resonance-agent");
    // The self-test write is cleaned up.
    expect([...couch.dbs.get("team-2102")!.docs.keys()].filter((id) => id.startsWith("guard-check"))).toEqual([]);
    // Only the hash is stored.
    const stored = couch.doc<Record<string, unknown>>("resonance_auth", `agent:${made.data.agent.id}`);
    // (The secret is base64url, so it can contain "_" itself.)
    expect(JSON.stringify(stored)).not.toContain((made.data.key as string).slice("rsa_".length + 17));

    const tok = await call("POST", "/agent/token", { body: { key: made.data.key } });
    expect(tok.status).toBe(200);
    expect(tok.data).toMatchObject({ couchUrl: couch.url, db: "team-2102", team: 2102 });
    const claims = await verifyJwt(secretBytes(SECRET), tok.data.accessToken);
    expect(claims).toMatchObject({ sub: `agent:${made.data.agent.id}`, "_couchdb.roles": ["team-2102", "resonance-agent"] });
    expect((await call("GET", "/teams/2102/agents", { token: t })).data.agents[0].lastUsedAt).toBeTruthy();

    const put = (id: string) =>
      fetch(`${couch.url}/team-2102/${id}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${tok.data.accessToken}` },
        body: JSON.stringify({ type: id.startsWith("m-") ? "match" : "ai" }),
      });
    expect((await put("ai-2026test-9068")).status).toBe(201);
    expect((await put("gpu-vast")).status).toBe(201);
    expect((await put("m-1-254-1-abcdef")).status).toBe(403);
    // Members can't post AI results or GPU status (guard v3).
    const asMember = (id: string, type = "ai") =>
      fetch(`${couch.url}/team-2102/${id}`, { method: "PUT", headers: { Authorization: `Bearer ${t}` }, body: JSON.stringify({ type }) });
    expect((await asMember("ai-2026test-254")).status).toBe(403);
    expect((await asMember("gpu-fake", "gpu")).status).toBe(403);
    // Nor dress a document up as one under another id (the dashboard sorts by type, v4)...
    expect((await asMember("m-2-254-1-abcdef", "gpu")).status).toBe(403);
    expect((await asMember("m-2-254-1-abcdef", "match")).status).toBe(201);
    // ...and agents' documents must say what they are.
    expect((await put("ai-2026test-1")).status).toBe(201);
    const typed = (id: string, type: string) =>
      fetch(`${couch.url}/team-2102/${id}`, { method: "PUT", headers: { Authorization: `Bearer ${tok.data.accessToken}` }, body: JSON.stringify({ type }) });
    expect((await typed("ai-2026test-2", "match")).status).toBe(403);
    expect((await typed("gpu-home", "gpu")).status).toBe(201);

    // Only agents can publish event rankings and pick lists (v5).
    expect((await asMember("ai-insights-2026test", "ai-insights")).status).toBe(403);
    expect((await asMember("m-3-254-1-abcdef", "ai-insights")).status).toBe(403);
    expect((await typed("ai-insights-2026test", "ai-insights")).status).toBe(201);

    const id = made.data.agent.id;
    const second = await call("POST", "/teams/2102/agents", { token: t, body: { name: "Vast 5090" } });
    expect((await call("DELETE", `/teams/2102/agents/${id}`, { token: t })).status).toBe(200);
    // The computer hears that it was revoked and when; admins also see by whom.
    const refused = await call("POST", "/agent/token", { body: { key: made.data.key } });
    expect(refused.status).toBe(401);
    expect(refused.data).toMatchObject({ error: "key_revoked", message: expect.stringMatching(/^That agent key was revoked at \d{4}-\d\d-\d\d \d\d:\d\d UTC/) });
    expect(refused.data.message).not.toMatch(/Ada|Vast/);
    const listed = (await call("GET", "/teams/2102/agents", { token: t })).data;
    expect(listed.agents.map((a: { id: string }) => a.id)).toEqual([second.data.agent.id]);
    expect(listed.revoked).toMatchObject([{ id, name: "Vast 5090", revokedBy: "Ada" }]);
    expect(JSON.stringify(listed)).not.toContain("secretHash");
    // A key made or revoked beside it doesn't touch another one with the same name.
    expect((await call("POST", "/agent/token", { body: { key: second.data.key } })).status).toBe(200);
    expect((await call("DELETE", `/teams/2102/agents/${id}`, { token: t })).status).toBe(404);
  });

  it("refuses bad keys, members and other teams", async () => {
    const t = await adminOf(2103);
    expect((await call("POST", "/agent/token", { body: { key: "rsa_nope" } })).status).toBe(401);
    expect((await call("POST", "/agent/token", { body: {} })).status).toBe(401);
    const made = await call("POST", "/teams/2103/agents", { token: t, body: {} });
    expect(made.data.agent.name).toBe("GPU");
    const forged = made.data.key.replace(/.$/, (c: string) => (c === "A" ? "B" : "A"));
    expect((await call("POST", "/agent/token", { body: { key: forged } })).status).toBe(401);

    const bob = await signUp("Bob", "bob-2103@example.com");
    expect((await call("GET", "/teams/2103/agents", { token: bob.accessToken })).status).toBe(403);
    const other = await adminOf(2104);
    expect((await call("DELETE", `/teams/2104/agents/${made.data.agent.id}`, { token: other })).status).toBe(404);

    // Deleting the team removes its keys.
    expect((await call("DELETE", "/teams/2103", { token: t })).status).toBe(200);
    expect(couch.doc("resonance_auth", `agent:${made.data.agent.id}`)).toBeUndefined();
    expect((await call("POST", "/agent/token", { body: { key: made.data.key } })).status).toBe(401);
  });

  it("requires an admin and a live, capable machine to finish insights setup", async () => {
    const token = await adminOf(2120);
    const path = "/teams/2120/insights";
    const change = (body: unknown) => call("POST", path, { token, body });
    const db = "team-2120";
    const setup = { enabled: true, setup: "own", runner: "gpu-robotics" };
    const bob = await signUp("Bob", "setup-bob@example.com");
    await call("POST", "/teams/2120/requests", { token: bob.accessToken });
    await call("POST", `/teams/2120/requests/${bob.me.user.id}/approve`, { token });
    expect((await call("POST", path, { token: bob.accessToken, body: setup })).status).toBe(403);
    expect(couch.doc(db, "team-settings")).toMatchObject({ aiInsights: false });
    expect((await change({ enabled: true })).data.error).toBe("setup_required");
    expect((await change({ enabled: "true" })).status).toBe(400);
    const direct = await fetch(`${couch.url}/${db}/team-settings`, { method: "PUT", headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...couch.doc(db, "team-settings"), aiInsights: true, aiInsightsSetup: "own" }) });
    expect(direct.status).toBe(403);
    const machine = { _id: setup.runner, type: "gpu", updatedAt: Date.now(), runner: { mode: "local" }, insights: { state: "waiting" } };
    for (const patch of [{ updatedAt: 1 }, { insights: { state: "off" } }, { runner: { mode: "runpod" } }]) {
      couch.write(db, { ...machine, ...patch });
      expect((await change(setup)).data.error).toBe("runner_not_ready");
    }
    couch.write(db, machine);
    couch.write(db, { _id: "team-settings", activeEvent: "2026code", aiInsights: false });
    expect((await change(setup)).status).toBe(200);
    expect(couch.doc(db, "team-settings")).toMatchObject({ aiInsights: true, aiInsightsSetup: "own", gpuSource: "own", activeEvent: "2026code" });
    expect((await change({ enabled: false })).status).toBe(200);
    expect((await change({ enabled: true })).status).toBe(200);
    expect((await change({ gpuSource: "cloud" })).status).toBe(200);
    expect(couch.doc(db, "team-settings")).toMatchObject({ aiInsights: false, gpuSource: "cloud" });
    expect((await change({ enabled: true })).status).toBe(409);
    const hybrid = { ...setup, setup: "hybrid" };
    expect((await change({ ...hybrid, runner: "gpu-unknown" })).data.error).toBe("runner_not_ready");
    couch.write(db, { ...machine, runner: { mode: "local", insightsOnly: true } });
    expect((await change(setup)).data.error).toBe("runner_not_ready");
    expect((await change(hybrid)).status).toBe(200);
    expect(couch.doc(db, "team-settings")).toMatchObject({ aiInsights: true, aiInsightsSetup: "hybrid", gpuSource: "cloud", activeEvent: "2026code" });
    expect((await change({ enabled: false })).status).toBe(200);
    expect((await change({ enabled: true })).status).toBe(200);
    const start = { action: "start", event: "2026code", hours: 1, count: 1 };
    const send = (runner: string, body: unknown) => call("POST", `/teams/2120/runners/${runner}/command`, { token, body });
    expect((await send("robotics", start)).data.error).toBe("insights_only");
    couch.write(db, { ...machine, _id: "gpu-rental", runner: { mode: "runpod" } });
    expect((await send("rental", { ...start, runpodInsights: true })).data.error).toBe("setup_required");
    expect((await send("rental", start)).status).toBe(202);
  });

  it("caps keys per team", async () => {
    const t = await adminOf(2105);
    for (let i = 0; i < 10; i++) expect((await call("POST", "/teams/2105/agents", { token: t, body: { name: `k${i}` } })).status).toBe(201);
    const extra = await call("POST", "/teams/2105/agents", { token: t, body: { name: "one more" } });
    expect(extra.status).toBe(409);
    expect(extra.data.error).toBe("too_many_keys");
    // Revoked keys don't count, and only the last 10 stay on record.
    for (let i = 0; i < 12; i++) {
      const [first] = (await call("GET", "/teams/2105/agents", { token: t })).data.agents;
      expect((await call("DELETE", `/teams/2105/agents/${first.id}`, { token: t })).status).toBe(200);
      expect((await call("POST", "/teams/2105/agents", { token: t, body: { name: `r${i}` } })).status).toBe(201);
    }
    const { agents, revoked } = (await call("GET", "/teams/2105/agents", { token: t })).data;
    expect([agents.length, revoked.length]).toEqual([10, 10]);
  });

  it("lets only admins start and stop a Parallax runner", async () => {
    const t = await adminOf(2107);
    const made = await call("POST", "/teams/2107/agents", { token: t, body: { name: "Home server" } });
    const agent = (await call("POST", "/agent/token", { body: { key: made.data.key } })).data.accessToken as string;
    const put = (token: string, id: string, doc: Record<string, unknown>) =>
      fetch(`${couch.url}/team-2107/${id}`, { method: "PUT", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(doc) });
    const command = (token: string, body: unknown, runner = "home-server") =>
      call("POST", `/teams/2107/runners/${runner}/command`, { token, body });

    // Nobody has reported in under that name yet.
    expect((await command(t, { action: "stop" })).status).toBe(404);
    expect((await put(agent, "gpu-home-server", { type: "gpu", role: "coordinator", runner: { state: "idle" } })).status).toBe(201);

    const start = await command(t, { action: "start", event: " 2026COCC ", gpu: "NVIDIA GeForce RTX 5090", count: 2, hours: 9 });
    expect(start.status).toBe(202);
    const doc = couch.doc<{ command: Record<string, unknown> }>("team-2107", "runner-home-server");
    expect(doc?.command).toMatchObject({ action: "start", event: "2026cocc", gpu: "NVIDIA GeForce RTX 5090", count: 2, hours: 9, requestedBy: "Ada" });
    expect(typeof doc?.command.requestedAt).toBe("number");
    expect(doc?.command).not.toHaveProperty("runpodInsights");

    const run = { action: "start", event: "2026cocc" };
    for (const runpodInsights of ["true", "false", 1, null, {}]) {
      expect((await command(t, { ...run, runpodInsights })).status).toBe(400);
    }
    const disabled = await command(t, { ...run, runpodInsights: false });
    expect(disabled.status).toBe(202);
    expect(disabled.data.command).not.toHaveProperty("runpodInsights");
    expect((await command(t, { ...run, runpodInsights: true })).data.error).toBe("setup_required");
    couch.write("team-2107", { _id: "team-settings", gpuSource: "cloud", aiInsights: true, aiInsightsSetup: "cloud" });
    const optedIn = await command(t, { ...run, runpodInsights: true });
    expect(optedIn.status).toBe(202);
    expect(couch.doc("team-2107", "runner-home-server")).toMatchObject({ command: { ...run, runpodInsights: true } });

    const stop = await command(t, { action: "stop", runpodInsights: true });
    expect(stop.status).toBe(202);
    const after = couch.doc<{ command: Record<string, unknown> }>("team-2107", "runner-home-server");
    expect(after?.command).toMatchObject({ action: "stop" });
    expect(after?.command).not.toHaveProperty("runpodInsights");
    expect(after?.command.id).not.toBe(optedIn.data.command.id);

    for (const [body, error] of [
      [{ action: "start", event: "cocc" }, "bad_event"],
      [{ action: "start", event: "2026cocc", count: 9 }, "bad_request"],
      [{ action: "start", event: "2026cocc", count: 1.5 }, "bad_request"],
      [{ action: "start", event: "2026cocc", hours: 48 }, "bad_request"],
      [{ action: "reboot" }, "bad_request"],
    ] as const) {
      const res = await command(t, body);
      expect(res.status).toBe(400);
      expect(res.data.error).toBe(error);
    }
    expect((await command(t, { action: "stop" }, "Home_Server")).status).toBe(400);

    // Members, agent keys and other teams can't, through the API or straight to the database.
    const bob = await signUp("Bob", "bob-2107@example.com");
    await call("POST", "/teams/2107/requests", { token: bob.accessToken, body: {} });
    await call("POST", `/teams/2107/requests/${bob.me.user.id}/approve`, { token: t, body: {} });
    const bobToken = (await call("POST", "/token", { body: { refreshToken: bob.refreshToken } })).data.accessToken as string;
    expect((await command(bobToken, { ...run, runpodInsights: true })).status).toBe(403);
    expect((await command(bobToken, { action: "stop" })).status).toBe(403);
    const other = await adminOf(2108);
    expect((await command(other, { action: "stop" })).status).toBe(403);
    const forged = { type: "runner", command: { id: "x", action: "start", event: "2026cocc", count: 8, hours: 24 } };
    const byMember = await put(bobToken, "runner-home-server", forged);
    expect(byMember.status).toBe(403);
    expect(((await byMember.json()) as { reason: string }).reason).toContain("Only team admins");
    expect((await put(agent, "runner-home-server", forged)).status).toBe(403);
    expect((await put(agent, "runner-other", forged)).status).toBe(403);
    // Members still write their own reports.
    expect((await put(bobToken, "m-1-254-1-abcdef", { type: "match" })).status).toBe(201);
  });

  it("keeps the video engine choice and the camera answer beside the last Start", async () => {
    const t = await adminOf(2117);
    const made = await call("POST", "/teams/2117/agents", { token: t, body: { name: "Shop PC" } });
    const agent = (await call("POST", "/agent/token", { body: { key: made.data.key } })).data.accessToken as string;
    const put = (token: string, id: string, doc: Record<string, unknown>) =>
      fetch(`${couch.url}/team-2117/${id}`, { method: "PUT", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(doc) });
    const send = (body: unknown, token = t) => call("POST", "/teams/2117/runners/shop-pc/command", { token, body });
    const status = (runner: object) => couch.write("team-2117", { _id: "gpu-shop-pc", type: "gpu", runner });

    // Rented GPUs, and a runner from before this, can't use it.
    for (const runner of [{ mode: "runpod", engine: null }, { mode: "local" }]) {
      status(runner);
      expect((await send({ action: "engine", engine: "fvs" })).data.error).toBe("engine_unsupported");
    }
    status({ mode: "local", engine: { choice: "parallax", state: "off" } });
    expect((await send({ action: "engine", engine: "fvs" })).status).toBe(202);
    expect((await send({ action: "start", event: "2026cocc" })).status).toBe(202);
    const fit = "2026cocc_qm1-1800000000";
    expect((await send({ action: "camera", fit, approve: true })).status).toBe(202);
    expect(couch.doc("team-2117", "runner-shop-pc")).toMatchObject({
      command: { action: "start", event: "2026cocc" },
      engine: { choice: "fvs", requestedBy: "Ada" },
      camera: { fit, approve: true, requestedBy: "Ada" },
    });
    for (const body of [{ action: "engine", engine: "other" }, { action: "camera", fit, approve: "yes" }, { action: "camera", fit: "../x", approve: true }]) {
      expect((await send(body)).status).toBe(400);
    }
    const bob = await signUp("Bob", "bob-2117@example.com");
    await call("POST", "/teams/2117/requests", { token: bob.accessToken, body: {} });
    await call("POST", `/teams/2117/requests/${bob.me.user.id}/approve`, { token: t, body: {} });
    const bobToken = (await call("POST", "/token", { body: { refreshToken: bob.refreshToken } })).data.accessToken as string;
    expect((await send({ action: "camera", fit, approve: true }, bobToken)).status).toBe(403);

    // Only the computer posts the picture an admin decides on.
    const picture = { type: "ai-camera", runner: "shop-pc", fit, image: "data:image/jpeg;base64,anBn" };
    expect((await put(agent, "ai-camera-shop-pc", picture)).status).toBe(201);
    expect((await put(bobToken, "ai-camera-other", picture)).status).toBe(403);
    // The team asks for a match to be checked again; only the computer says how that went.
    expect((await put(bobToken, "recheck-2026cocc", { type: "recheck", event: "2026cocc" })).status).toBe(201);
    expect((await put(agent, "ai-recheck-2026cocc", { type: "ai-recheck", event: "2026cocc" })).status).toBe(201);
    expect((await put(bobToken, "ai-recheck-2026code", { type: "ai-recheck", event: "2026code" })).status).toBe(403);
  });

  it("upgrades an older guard when the agent next signs in", async () => {
    const t = await adminOf(2109);
    const made = await call("POST", "/teams/2109/agents", { token: t, body: {} });
    const guard = couch.doc<Record<string, unknown>>("team-2109", "_design/agent-guard")!;
    couch.dbs.get("team-2109")!.docs.set("_design/agent-guard", { ...guard, version: 1 } as never);
    expect((await call("POST", "/agent/token", { body: { key: made.data.key } })).status).toBe(200);
    expect(couch.doc("team-2109", "_design/agent-guard")).toMatchObject({ version: 8 });
  });

  it("puts the previous guard back if an upgrade would block members", async () => {
    const t = await adminOf(2110);
    const db = couch.dbs.get("team-2110")!;
    const guard = couch.doc<Record<string, unknown>>("team-2110", "_design/agent-guard")!;
    db.docs.set("_design/agent-guard", { ...guard, version: 2, validate_doc_update: "function () {}" } as never);
    const realFetch = couch.fetch.bind(couch);
    couch.fetch = async (input, init) =>
      String(input).includes("/guard-check-") ? new Response('{"error":"os_process_error"}', { status: 500 }) : realFetch(input, init);
    expect((await call("POST", "/teams/2110/agents", { token: t, body: {} })).data.error).toBe("guard_failed");
    expect(couch.doc("team-2110", "_design/agent-guard")).toMatchObject({ version: 2, validate_doc_update: "function () {}" });
  });

  it("takes the guard out again if it would block members", async () => {
    const realFetch = couch.fetch.bind(couch);
    couch.fetch = async (input, init) =>
      String(input).includes("/guard-check-") ? new Response('{"error":"os_process_error"}', { status: 500 }) : realFetch(input, init);
    // Registering the team still works; only agent keys wait for a database that can run the guard.
    const t = await adminOf(2106);
    expect(couch.doc("team-2106", "_design/agent-guard")).toBeUndefined();
    const made = await call("POST", "/teams/2106/agents", { token: t, body: {} });
    expect(made.status).toBe(502);
    expect(made.data.error).toBe("guard_failed");
    expect(couch.doc("team-2106", "_design/agent-guard")).toBeUndefined();
    expect((await call("GET", "/teams/2106/agents", { token: t })).data.agents).toEqual([]);
  });
});

describe("cloud GPUs", () => {
  const SERVICE = "svc-token-0123456789";
  const GOOD = { runpod: "rpa_GOODKEY123", hf: "hf_withsam3", tba: "tba_goodkey" };
  beforeEach(() => {
    env.GPU_KEYS_SECRET = btoa("k".repeat(32));
    env.RUNNER_SERVICE_TOKEN = SERVICE;
  });
  const service = (method: string, path: string, body?: unknown, token = SERVICE) =>
    call(method, path, { body, headers: { Authorization: `Bearer ${token}` } });
  const heartbeat = (limits: Record<string, unknown> = { gpus: ["default", "NVIDIA GeForce RTX 5090"], maxPods: 2, maxHours: 10, maxRuns: 2 }) =>
    service("POST", "/service/heartbeat", { limits, active: 0, version: "1.1.0" });
  async function adminOf(team: number) {
    const ada = await signUp("Ada", `ada-cloud-${team}@example.com`);
    return (await call("POST", "/teams", { token: ada.accessToken, body: { number: team, name: "Cloud" } })).data.accessToken as string;
  }

  it("checks, seals and reports a team's keys without giving them back", async () => {
    const t = await adminOf(3001);
    expect((await call("GET", "/config")).data.cloud).toEqual({ online: false, gpus: [], memory: null, cloud: "SECURE", maxPods: 1, maxHours: 10, apiInsights: false });
    const empty = await call("GET", "/teams/3001/gpu-keys", { token: t });
    expect(empty.data).toMatchObject({ configured: true, ready: false, keys: { runpod: { set: false } } });

    const bad = await call("PATCH", "/teams/3001/gpu-keys", { token: t, body: { ...GOOD, runpod: "rpa_WRONGKEY99" } });
    expect(bad.status).toBe(400);
    expect(bad.data.message).toContain("RunPod didn't accept");
    expect(couch.doc("resonance_auth", "gpukeys:3001")).toBeUndefined();
    const noSam = await call("PATCH", "/teams/3001/gpu-keys", { token: t, body: { hf: "hf_nosam3access" } });
    expect(noSam.status).toBe(400);
    expect(noSam.data).toMatchObject({ error: "no_access" });
    expect(noSam.data.message).toContain("ada-hf");
    expect((await call("PATCH", "/teams/3001/gpu-keys", { token: t, body: { tba: "has spaces in it" } })).status).toBe(400);

    const saved = await call("PATCH", "/teams/3001/gpu-keys", { token: t, body: GOOD });
    expect(saved.status).toBe(200);
    expect(saved.data).toMatchObject({
      ready: true,
      keys: { runpod: { set: true, last4: "Y123" }, hf: { set: true, last4: "sam3", detail: "Account ada-hf" }, tba: { set: true }, jev: { set: false } },
      updatedBy: "Ada",
    });
    const stored = JSON.stringify(couch.doc("resonance_auth", "gpukeys:3001"));
    for (const k of Object.values(GOOD)) expect(stored).not.toContain(k);
    expect(JSON.stringify((await call("GET", "/teams/3001/gpu-keys", { token: t })).data)).not.toContain("GOODKEY");

    // Jev is optional and not checked; null removes a key.
    expect((await call("PATCH", "/teams/3001/gpu-keys", { token: t, body: { jev: "jev-token-abcdef" } })).data.keys.jev).toMatchObject({ set: true });
    expect((await call("PATCH", "/teams/3001/gpu-keys", { token: t, body: { jev: null } })).data.keys.jev).toEqual({ set: false });

    const bob = await signUp("Bob", "bob-cloud@example.com");
    expect((await call("GET", "/teams/3001/gpu-keys", { token: bob.accessToken })).status).toBe(403);
    expect((await call("PATCH", "/teams/3001/gpu-keys", { token: bob.accessToken, body: GOOD })).status).toBe(403);

    // Deleting the team deletes its keys.
    expect((await call("DELETE", "/teams/3001", { token: t })).status).toBe(200);
    expect(couch.doc("resonance_auth", "gpukeys:3001")).toBeUndefined();
  });

  it("starts a run for the runner, which gets the keys and a token for that team only", async () => {
    const t = await adminOf(3002);
    const start = { action: "start", event: "2026cocc", count: 2, hours: 8, gpu: null, runpodInsights: true };
    const cmd = (body: unknown) => call("POST", "/teams/3002/runners/cloud/command", { token: t, body });
    expect((await cmd(start)).data.error).toBe("keys_missing");
    await call("PATCH", "/teams/3002/gpu-keys", { token: t, body: GOOD });
    expect((await cmd(start)).data.error).toBe("runner_offline");

    expect((await heartbeat()).status).toBe(200);
    expect((await call("GET", "/config")).data.cloud).toEqual({
      online: true,
      gpus: ["default", "NVIDIA GeForce RTX 5090"],
      memory: null,
      cloud: "SECURE",
      maxPods: 2,
      maxHours: 10,
      apiInsights: false,
    });
    expect((await cmd({ ...start, count: 3 })).status).toBe(400);
    expect((await cmd({ ...start, hours: 12 })).status).toBe(400);
    expect((await cmd({ ...start, gpu: "NVIDIA H100 80GB HBM3" })).status).toBe(400);
    expect((await cmd({ ...start, runpodInsights: "true" })).status).toBe(400);
    expect((await cmd(start)).data.error).toBe("setup_required");
    expect((await call("POST", "/teams/3002/insights", { token: t, body: { enabled: true, setup: "cloud" } })).status).toBe(200);
    const ok = await cmd(start);
    expect(ok.status).toBe(202);
    expect(ok.data.command).toMatchObject({ ...start, requestedBy: "Ada" });

    // The runner's view.
    expect((await service("POST", "/service/heartbeat", {}, "wrong")).status).toBe(401);
    expect((await call("POST", "/service/heartbeat", { body: {} })).status).toBe(401);
    const runs = (await heartbeat()).data.runs;
    expect(runs).toEqual([{ team: 3002, command: ok.data.command, status: null, failsafe: null }]);
    const keys = await service("GET", "/service/teams/3002/keys");
    expect(keys.data.env).toEqual({ RUNPOD_API: GOOD.runpod, HF_TOKEN: GOOD.hf, TBA_API_KEY: GOOD.tba });
    expect((await service("GET", "/service/teams/3003/keys")).status).toBe(404);
    expect((await call("GET", "/service/teams/3002/keys", { token: t })).status).toBe(401);
    const tok = await service("POST", "/service/teams/3002/token");
    expect(tok.data).toMatchObject({ db: "team-3002", team: 3002 });
    expect(await roles(tok.data.accessToken)).toEqual(["team-3002", "resonance-agent"]);
    // Its token can write status, not people's reports or the controls.
    const put = (id: string) =>
      fetch(`${couch.url}/team-3002/${id}`, { method: "PUT", headers: { Authorization: `Bearer ${tok.data.accessToken}` }, body: JSON.stringify({ type: "gpu" }) });
    expect((await put("gpu-cloud")).status).toBe(201);
    expect((await put("m-1-254-1-abcdef")).status).toBe(403);

    const report = { state: "running", step: "live", event: "2026cocc", swarm: "rs-3002-2026cocc", pods: ["pod1", "bad id!"], startedAt: Date.now(), hours: 8, cost: 1.5 };
    expect((await service("POST", "/service/teams/3002/run", report)).status).toBe(200);
    expect(couch.doc<{ status: Record<string, unknown> }>("resonance_auth", "cloudrun:3002")?.status).toMatchObject({ state: "running", pods: ["pod1"] });
    // One run per team at a time.
    expect((await cmd(start)).data.error).toBe("busy");
    // While its GPUs run, the keys they need and the team itself stay.
    expect((await call("PATCH", "/teams/3002/gpu-keys", { token: t, body: { runpod: null } })).data.error).toBe("busy");
    expect((await call("PATCH", "/teams/3002/gpu-keys", { token: t, body: { jev: null } })).status).toBe(200);
    expect((await call("DELETE", "/teams/3002", { token: t })).data.error).toBe("busy");
    expect((await cmd({ action: "stop" })).status).toBe(202);

    // Members can't start.
    const bob = await signUp("Bob", "bob-cloud2@example.com");
    expect((await call("POST", "/teams/3002/runners/cloud/command", { token: bob.accessToken, body: start })).status).toBe(403);
  });

  it("lists the cards a team may pick with RunPod's prices, and only starts those", async () => {
    const t = await adminOf(3006);
    const options = () => call("GET", "/teams/3006/gpu-options", { token: t });
    const cmd = (gpuId: string | null) =>
      call("POST", "/teams/3006/runners/cloud/command", { token: t, body: { action: "start", event: "2026cocc", count: 1, hours: 4, gpu: gpuId } });
    expect((await options()).data.error).toBe("keys_missing");
    await call("PATCH", "/teams/3006/gpu-keys", { token: t, body: GOOD });
    await heartbeat({ gpus: ["default"], memory: [32, 48], cloud: "SECURE", maxPods: 2, maxHours: 10, maxRuns: 2 });
    expect((await call("GET", "/config")).data.cloud).toMatchObject({ gpus: ["default"], memory: [32, 48], cloud: "SECURE" });

    const got = await options();
    expect(got.status).toBe(200);
    // 32-48 GB NVIDIA cards on secure cloud, cheapest first; not 24 or 80 GB, AMD, or community-only.
    expect(got.data.options.map((o: { id: string }) => o.id)).toEqual([
      "NVIDIA A40",
      "NVIDIA RTX PRO 4500 Blackwell",
      "NVIDIA RTX A6000",
      "NVIDIA GeForce RTX 5090",
      "NVIDIA L40S",
    ]);
    expect(got.data.options[3]).toEqual({ id: "NVIDIA GeForce RTX 5090", name: "RTX 5090", memory: 32, price: 0.89, availability: "HIGH" });
    // What Parallax's own list costs, among the ones on secure cloud.
    expect(got.data.parallaxPrice).toEqual({ min: 0.59, max: 1.09 });
    expect(got.data).toMatchObject({ cloud: "SECURE", memory: [32, 48] });

    // Prices are cached for a few minutes, per team.
    const calls = providerCalls.filter((u) => u.includes("/catalog/gpus")).length;
    await options();
    expect(providerCalls.filter((u) => u.includes("/catalog/gpus")).length).toBe(calls);

    expect((await cmd("NVIDIA A100 80GB PCIe")).status).toBe(400);
    expect((await cmd("NVIDIA GeForce RTX 4090")).status).toBe(400);
    const none = await cmd("NVIDIA A40");
    expect(none.status).toBe(409);
    expect(none.data).toMatchObject({ error: "unavailable" });
    expect(none.data.message).toContain("A40");
    const ok = await cmd("NVIDIA GeForce RTX 5090");
    expect(ok.status).toBe(202);
    expect(ok.data.command).toMatchObject({ gpu: "NVIDIA GeForce RTX 5090" });

    // Only admins see the prices.
    const bob = await signUp("Bob", "bob-cloud-options@example.com");
    expect((await call("GET", "/teams/3006/gpu-options", { token: bob.accessToken })).status).toBe(403);
  });

  it("asks for the RunPod key again when RunPod stops taking it", async () => {
    const t = await adminOf(3007);
    await call("PATCH", "/teams/3007/gpu-keys", { token: t, body: GOOD });
    await heartbeat({ gpus: ["default"], memory: [32, 48], cloud: "SECURE", maxPods: 2, maxHours: 10, maxRuns: 2 });
    runpodRevoked = true;
    const got = await call("GET", "/teams/3007/gpu-options", { token: t });
    expect(got.status).toBe(409);
    expect(got.data).toMatchObject({ error: "bad_key" });
    expect(got.data.message).toContain("Save it again");
    // Parallax's own choice doesn't need the price list.
    const start = { action: "start", event: "2026cocc", count: 1, hours: 4 };
    expect((await call("POST", "/teams/3007/runners/cloud/command", { token: t, body: { ...start, gpu: null } })).status).toBe(202);
  });

  it("terminates a run's GPUs itself when the runner goes quiet or a run overstays", async () => {
    const t = await adminOf(3004);
    await call("PATCH", "/teams/3004/gpu-keys", { token: t, body: GOOD });
    await heartbeat();
    await call("POST", "/teams/3004/runners/cloud/command", { token: t, body: { action: "start", event: "2026cocc", count: 1, hours: 4 } });
    const startedAt = Date.now();
    await service("POST", "/service/teams/3004/run", { state: "running", swarm: "rs-3004-2026cocc", pods: ["pod-a"], startedAt, hours: 4 });
    runpodPods = [
      { id: "pod-b", name: "rs-3004-2026cocc-1" },
      { id: "mine", name: "my-own-training-pod" },
    ];

    expect(await sweepCloudRuns(env, Date.now() + 60_000)).toBe(0);
    expect(runpodDeleted).toEqual([]);
    // Half an hour of silence: the GPUs go, but not the team's other pods.
    expect(await sweepCloudRuns(env, Date.now() + 31 * 60_000)).toBe(1);
    expect(runpodDeleted.sort()).toEqual(["pod-a", "pod-b"]);
    const run = couch.doc<{ status: { state: string; message: string }; command: { action: string }; failsafe: { terminated: string[] } }>(
      "resonance_auth",
      "cloudrun:3004",
    )!;
    expect(run.status.state).toBe("error");
    expect(run.status.message).toContain("stopped reporting");
    expect(run.command.action).toBe("stop");
    expect(run.failsafe.terminated.sort()).toEqual(["pod-a", "pod-b"]);
    // Done once: the run isn't active any more.
    expect(await sweepCloudRuns(env, Date.now() + 40 * 60_000)).toBe(0);

    // Overdue, with the runner still reporting.
    runpodDeleted = [];
    await service("POST", "/service/teams/3004/run", { state: "running", swarm: "rs-3004-2026cocc", pods: ["pod-c"], startedAt: startedAt - 8 * 3_600_000, hours: 4 });
    await heartbeat();
    expect(await sweepCloudRuns(env)).toBe(1);
    expect(runpodDeleted).toContain("pod-c");
  });

  it("keeps trying when RunPod fails to terminate a run's GPUs", async () => {
    const t = await adminOf(3008);
    await call("PATCH", "/teams/3008/gpu-keys", { token: t, body: GOOD });
    await heartbeat();
    await call("POST", "/teams/3008/runners/cloud/command", { token: t, body: { action: "start", event: "2026cocc", count: 1, hours: 4 } });
    await service("POST", "/service/teams/3008/run", { state: "running", swarm: "rs-3008-2026cocc", pods: ["pod-a"], startedAt: Date.now(), hours: 4 });
    runpodPods = [{ id: "pod-b", name: "rs-3008-2026cocc-1" }];
    runpodDown = true;
    const later = Date.now() + 31 * 60_000;
    expect(await sweepCloudRuns(env, later)).toBe(1);
    expect(runpodDeleted).toEqual([]);
    type Run = { status: { state: string; pods: string[]; message: string }; failsafe: { terminated: string[] } };
    let run = couch.doc<Run>("resonance_auth", "cloudrun:3008")!;
    // Still billing, so still active: the next sweep tries again.
    expect(run.status.state).toBe("running");
    expect(run.status.pods).toEqual(["pod-a"]);
    expect(run.status.message).toContain("RunPod");
    // A Stop from the dashboard says so rather than claiming the GPUs are gone.
    const svc = couch.doc<Record<string, unknown>>("resonance_auth", "service:runner")!;
    couch.dbs.get("resonance_auth")!.docs.set("service:runner", { ...svc, seenAt: Date.now() - 10 * 60_000 } as never);
    const stop = await call("POST", "/teams/3008/runners/cloud/command", { token: t, body: { action: "stop" } });
    expect(stop.status).toBe(502);
    expect(stop.data.error).toBe("upstream");
    expect((await call("DELETE", "/teams/3008", { token: t })).status).toBe(409);

    runpodDown = false;
    expect(await sweepCloudRuns(env, later + 10 * 60_000)).toBe(1);
    expect(runpodDeleted.sort()).toEqual(["pod-a", "pod-b"]);
    run = couch.doc<Run>("resonance_auth", "cloudrun:3008")!;
    expect(run.status.state).toBe("error");
    expect(run.status.pods).toEqual([]);
    expect(await sweepCloudRuns(env, later + 20 * 60_000)).toBe(0);
  });

  it("terminates GPUs a run ended with in an error, and holds the RunPod key until they're gone", async () => {
    const t = await adminOf(3011);
    await call("PATCH", "/teams/3011/gpu-keys", { token: t, body: GOOD });
    await heartbeat();
    await call("POST", "/teams/3011/runners/cloud/command", { token: t, body: { action: "start", event: "2026cocc", count: 1, hours: 4 } });
    await service("POST", "/service/teams/3011/run", { state: "running", swarm: "rs-3011-2026cocc", pods: ["pod-a"], startedAt: Date.now(), hours: 4 });
    // The runner's forced stop didn't take: it reports an error with the pod still billing.
    await service("POST", "/service/teams/3011/run", { state: "error", swarm: "rs-3011-2026cocc", pods: ["pod-a"], message: "Some GPUs may still be running." });
    // Can't swap the RunPod account, or start again, while that pod may bill.
    expect((await call("PATCH", "/teams/3011/gpu-keys", { token: t, body: { runpod: "rpa_GOODKEY123" } })).data.error).toBe("busy");
    expect((await call("POST", "/teams/3011/runners/cloud/command", { token: t, body: { action: "start", event: "2026cocc", count: 1, hours: 4 } })).data.error).toBe("busy");
    // The sweep terminates it straight away, runner or not.
    runpodDown = true;
    expect(await sweepCloudRuns(env)).toBe(1);
    expect(runpodDeleted).toEqual([]);
    runpodDown = false;
    expect(await sweepCloudRuns(env)).toBe(1);
    expect(runpodDeleted).toEqual(["pod-a"]);
    const run = couch.doc<{ status: { state: string; pods: string[] } }>("resonance_auth", "cloudrun:3011")!;
    expect(run.status).toMatchObject({ state: "error", pods: [] });
    expect(await sweepCloudRuns(env)).toBe(0);
    expect((await call("PATCH", "/teams/3011/gpu-keys", { token: t, body: { runpod: "rpa_GOODKEY123" } })).status).toBe(200);
  });

  it("gives the GPUs back on Stop even while the runner is offline", async () => {
    const t = await adminOf(3005);
    await call("PATCH", "/teams/3005/gpu-keys", { token: t, body: GOOD });
    await heartbeat();
    await call("POST", "/teams/3005/runners/cloud/command", { token: t, body: { action: "start", event: "2026cocc", count: 1, hours: 4 } });
    // Still starting: the runner went down before it could report the pod it was renting.
    await service("POST", "/service/teams/3005/run", { state: "starting", swarm: "rs-2026cocc", pods: [], startedAt: Date.now(), hours: 4 });
    runpodPods = [{ id: "pod-z", name: "rs-2026cocc-0" }];
    const svc = couch.doc<Record<string, unknown>>("resonance_auth", "service:runner")!;
    couch.dbs.get("resonance_auth")!.docs.set("service:runner", { ...svc, seenAt: Date.now() - 10 * 60_000 } as never);
    expect((await call("POST", "/teams/3005/runners/cloud/command", { token: t, body: { action: "stop" } })).status).toBe(202);
    expect(runpodDeleted).toEqual(["pod-z"]);
    // Given back, so the team can go.
    expect((await call("DELETE", "/teams/3005", { token: t })).status).toBe(200);
  });

  it("enrolls a computer with someone's ChatGPT or Claude account, whatever runs Parallax", async () => {
    const token = await adminOf(3021);
    const change = (body: unknown) => call("POST", "/teams/3021/insights", { token, body });
    const db = "team-3021";
    const setup = { enabled: true, setup: "account", runner: "gpu-laptop-account" };
    const pc = { _id: setup.runner, type: "gpu", role: "insights", updatedAt: Date.now(), intervalS: 60, insights: { state: "off", installed: true, provider: "openai", via: "chatgpt" } };
    await change({ gpuSource: "own" });
    for (const patch of [{ updatedAt: 1 }, { insights: { state: "error", via: "chatgpt" } }, { insights: { state: "ok", provider: "openai" } }]) {
      couch.write(db, { ...pc, ...patch });
      expect((await change(setup)).data.error).toBe("runner_not_ready");
    }
    couch.write(db, pc);
    expect((await change({ ...setup, setup: "own" })).data.error).toBe("runner_not_ready");
    expect((await change(setup)).status).toBe(200);
    expect(couch.doc(db, "team-settings")).toMatchObject({ aiInsights: true, aiInsightsSetup: "account", gpuSource: "own" });
    // The shared runner has no part in this, and moving Parallax leaves it on.
    expect((await service("GET", "/service/teams/3021/ai-key")).status).not.toBe(200);
    await change({ gpuSource: "cloud" });
    expect(couch.doc(db, "team-settings")).toMatchObject({ aiInsights: true, gpuSource: "cloud" });
    // Parallax on the team's own GPU and rankings from the account, chosen together.
    expect((await change({ ...setup, gpuSource: "own" })).status).toBe(200);
    expect(couch.doc(db, "team-settings")).toMatchObject({ aiInsights: true, aiInsightsSetup: "account", gpuSource: "own" });
    for (const bad of [{ gpuSource: "mainframe" }, { gpuSource: null }, { setup: "hybrid", gpuSource: "own" }, { enabled: false, gpuSource: "own" }]) {
      expect((await change({ ...setup, ...bad })).status).toBe(400);
    }
    await change({ enabled: false });
    expect((await change({ enabled: true })).status).toBe(200);
  });

  it("runs insights with the team's own Claude or OpenAI key, given out only while they're on", async () => {
    const t = await adminOf(3020);
    const CLAUDE = "sk-ant-api03-good-abcdefgh1234";
    const OPENAI = "sk-proj-good-abcdefgh5678";
    const put = (body: unknown, token = t) => call("PUT", "/teams/3020/ai-key", { token, body });
    const insights = (body: unknown) => call("POST", "/teams/3020/insights", { token: t, body });
    const beat = () => service("POST", "/service/heartbeat", { limits: {}, active: 0, version: "1.5.0", apiInsights: true });
    const claude = { provider: "anthropic", model: "claude-opus-5-5" };

    expect((await insights({ enabled: true, setup: "api" })).data.error).toBe("keys_missing");
    // The wrong kind of key is turned down without being sent to anyone.
    providerCalls = [];
    for (const [body, words] of [
      [{ ...claude, key: "sk-ant-oat01-abcdefghijklmnop" }, "subscription"],
      [{ ...claude, key: "sk-ant-admin01-abcdefghijklmnop" }, "admin key"],
      [{ ...claude, key: OPENAI }, "another service"],
      [{ provider: "openai", model: "gpt-6.2-sol", key: CLAUDE }, "for Claude"],
      [{ ...claude, model: "../files", key: CLAUDE }, "listed models"],
      [claude, "Paste"],
    ] as const) {
      const res = await put(body);
      expect(res.status).toBe(400);
      expect(res.data.message).toContain(words);
    }
    expect(providerCalls).toEqual([]);
    expect((await put({ ...claude, key: "sk-ant-api03-wrong-abcdefgh" })).data.error).toBe("bad_key");
    expect((await put({ provider: "openai", model: "gpt-6.3-astra", key: OPENAI })).data.message).toContain("can't use this model");

    const saved = await put({ ...claude, key: CLAUDE });
    expect(saved.data.saved).toMatchObject({ ...claude, last4: "1234", updatedBy: "Ada" });
    expect(JSON.stringify([saved.data, couch.doc("resonance_auth", "aikey:3020")])).not.toContain("good-abcdefgh");
    const bob = await signUp("Bob", "bob-aikey@example.com");
    expect((await put({ ...claude, key: CLAUDE }, bob.accessToken)).status).toBe(403);
    expect((await call("GET", "/teams/3020/ai-key", { token: bob.accessToken })).status).toBe(403);

    // Saved but off: the runner knows about the team, but doesn't get the key.
    expect((await beat()).data.insights).toMatchObject([{ team: 3020 }]);
    expect((await call("GET", "/config")).data.cloud.apiInsights).toBe(true);
    expect((await service("GET", "/service/teams/3020/ai-key")).data.error).toBe("off");
    expect((await insights({ enabled: true, setup: "api" })).status).toBe(200);
    expect((await service("GET", "/service/teams/3020/ai-key")).data).toEqual({ ...claude, key: CLAUDE });
    expect((await service("GET", "/service/teams/3020/ai-key", undefined, "wrong")).status).toBe(401);
    expect((await service("POST", "/service/teams/3020/token")).status).toBe(200);
    // No run, so no GPU keys; and these insights aren't the RunPod ones.
    expect((await service("GET", "/service/teams/3020/keys")).status).toBe(404);

    // Moving Parallax leaves them on; pausing and resuming needs no new setup.
    expect((await insights({ gpuSource: "own" })).status).toBe(200);
    expect(couch.doc("team-3020", "team-settings")).toMatchObject({ gpuSource: "own", aiInsights: true, aiInsightsSetup: "api" });
    await insights({ enabled: false });
    expect((await insights({ enabled: true })).status).toBe(200);

    // A new model keeps the key; another service needs its own.
    expect((await put({ ...claude, model: "claude-haiku-5-5" })).data.saved).toMatchObject({ model: "claude-haiku-5-5", last4: "1234" });
    expect((await service("GET", "/service/teams/3020/ai-key")).data.key).toBe(CLAUDE);
    expect((await put({ provider: "openai", model: "gpt-6.2-sol" })).data.error).toBe("keys_missing");
    expect((await put({ provider: "openai", model: "gpt-6.2-sol", key: OPENAI })).data.saved.provider).toBe("openai");

    expect((await call("DELETE", "/teams/3020/ai-key", { token: t })).data.saved).toBeNull();
    expect(couch.doc("team-3020", "team-settings")).toMatchObject({ aiInsights: false });
    expect((await beat()).data.insights).toEqual([]);
    expect((await service("POST", "/service/teams/3020/token")).status).toBe(404);
    expect((await insights({ enabled: true })).data.error).toBe("setup_required");

    await put({ ...claude, key: CLAUDE });
    expect((await call("DELETE", "/teams/3020", { token: t })).status).toBe(200);
    expect(couch.doc("resonance_auth", "aikey:3020")).toBeUndefined();
  });

  it("is off without its secrets", async () => {
    delete env.GPU_KEYS_SECRET;
    const t = await adminOf(3006);
    expect((await call("GET", "/config")).data.cloud).toBeNull();
    expect((await call("PATCH", "/teams/3006/gpu-keys", { token: t, body: GOOD })).status).toBe(503);
    expect((await heartbeat()).status).toBe(503);
    expect(await sweepCloudRuns(env)).toBe(0);
  });
});

describe("invites", () => {
  async function adminOf(team: number, email = `ada-${team}@example.com`) {
    const ada = await signUp("Ada Lovelace", email);
    return (await call("POST", "/teams", { token: ada.accessToken, body: { number: team, name: "Invites R Us" } })).data.accessToken as string;
  }
  const tokenOf = (link: string) => decodeURIComponent(link.split("#/invite/")[1]!);

  it("makes a one-time link without email, and the person who opens it joins right away", async () => {
    const t = await adminOf(3101);
    const made = await call("POST", "/teams/3101/invites", { token: t, body: { email: " Bob@Example.com " } });
    expect(made.status).toBe(201);
    expect(made.data).toMatchObject({ emailed: false, emailError: null, invite: { email: "bob@example.com", invitedBy: "Ada Lovelace", sends: 1 } });
    expect(made.data.link).toMatch(/^https:\/\/scout\.example\.org\/#\/invite\/rsi_[0-9a-f]{16}_[A-Za-z0-9_-]+$/);
    expect(emails).toEqual([]);
    const listed = await call("GET", "/teams/3101/invites", { token: t });
    expect(listed.data).toMatchObject({ email: false, days: 7, invites: [{ email: "bob@example.com" }] });
    // Only a hash of the secret is kept.
    expect(JSON.stringify(couch.dbs.get("resonance_auth")!.docs.get(`invite:${made.data.invite.id}`))).not.toContain(tokenOf(made.data.link).split("_")[2]);

    // Anyone with the link can see what it's for; signing in and accepting joins the team.
    const token = tokenOf(made.data.link);
    expect((await call("GET", `/invites/${token}`)).data).toMatchObject({ team: 3101, teamName: "Invites R Us", invitedBy: "Ada Lovelace", email: "bob@example.com" });
    const bob = await signUp("Bob", "bob@example.com");
    const joined = await call("POST", `/invites/${token}/accept`, { token: bob.accessToken });
    expect(joined.status).toBe(200);
    expect(joined.data.me.team).toMatchObject({ number: 3101, role: "member" });
    expect(await roles(joined.data.accessToken)).toEqual(["team-3101"]);
    // It works once.
    expect((await call("GET", `/invites/${token}`)).data.error).toBe("invite_gone");
    const carol = await signUp("Carol", "carol@example.com");
    expect((await call("POST", `/invites/${token}/accept`, { token: carol.accessToken })).data.error).toBe("invite_gone");
    expect((await call("GET", "/teams/3101/invites", { token: t })).data.invites).toEqual([]);
    expect((await call("POST", "/teams/3101/invites", { token: t, body: { email: "bob@example.com" } })).data.error).toBe("already_member");
    expect((await call("POST", "/teams/3101/invites", { token: t, body: { email: "not an email" } })).status).toBe(400);
    // Members can't invite; nobody can accept without signing in.
    expect((await call("POST", "/teams/3101/invites", { token: joined.data.accessToken, body: { email: "dan@example.com" } })).status).toBe(403);
    const again = await call("POST", "/teams/3101/invites", { token: t, body: { email: "dan@example.com" } });
    expect((await call("POST", `/invites/${tokenOf(again.data.link)}/accept`)).status).toBe(401);
  });

  it("emails the invite through Resend, sends it again with a new link, and can be revoked", async () => {
    env.RESEND_API_KEY = "re_test_key";
    env.INVITE_FROM = "invite@scout.example.org";
    const t = await adminOf(3102);
    const made = await call("POST", "/teams/3102/invites", { token: t, body: { email: "bob@example.com" } });
    expect(made.data).toMatchObject({ emailed: true, emailError: null });
    expect(emails).toHaveLength(1);
    const sent = emails[0]!.body;
    expect(sent.from).toBe("FRC 3102 via Resonance Scouting <invite@scout.example.org>");
    expect(sent.to).toEqual(["bob@example.com"]);
    expect(sent.subject).toBe("Ada Lovelace invited you to join FRC 3102 on Resonance Scouting");
    expect(sent.html).toContain(made.data.link.replaceAll("&", "&amp;"));
    expect(sent.text).toContain(made.data.link);
    expect(emails[0]!.headers.get("Idempotency-Key")).toBe(`invite-${made.data.invite.id}-1`);
    expect((await call("GET", "/teams/3102/invites", { token: t })).data.email).toBe(true);

    // Again right away: too soon. A minute later: a new link, and the old one stops working.
    expect((await call("POST", `/teams/3102/invites/${made.data.invite.id}/resend`, { token: t })).data.error).toBe("too_soon");
    const doc = couch.dbs.get("resonance_auth")!.docs.get(`invite:${made.data.invite.id}`) as Record<string, unknown>;
    couch.dbs.get("resonance_auth")!.docs.set(`invite:${made.data.invite.id}`, { ...doc, lastSentAt: Date.now() - 120_000 } as never);
    const resent = await call("POST", `/teams/3102/invites/${made.data.invite.id}/resend`, { token: t });
    expect(resent.data).toMatchObject({ emailed: true, invite: { sends: 2 } });
    expect(resent.data.link).not.toBe(made.data.link);
    expect((await call("GET", `/invites/${tokenOf(made.data.link)}`)).status).toBe(404);
    expect((await call("GET", `/invites/${tokenOf(resent.data.link)}`)).status).toBe(200);

    // Revoked: the link is dead.
    expect((await call("DELETE", `/teams/3102/invites/${made.data.invite.id}`, { token: t })).status).toBe(200);
    expect((await call("GET", `/invites/${tokenOf(resent.data.link)}`)).status).toBe(404);

    // When the email can't go, the admin still gets the link to send themselves.
    const full = await call("POST", "/teams/3102/invites", { token: t, body: { email: "full@example.com" } });
    expect(full.status).toBe(201);
    expect(full.data).toMatchObject({ emailed: false, emailError: "The site has sent all the email it can for today." });
    expect(full.data.link).toContain("#/invite/rsi_");
  });

  it("limits a team's invite emails per day, expires links, and keeps people on one team", async () => {
    env.RESEND_API_KEY = "re_test_key";
    const t = await adminOf(3103);
    for (let i = 0; i < 20; i++) expect((await call("POST", "/teams/3103/invites", { token: t, body: { email: `p${i}@example.com` } })).data.emailed).toBe(true);
    const over = await call("POST", "/teams/3103/invites", { token: t, body: { email: "p20@example.com" } });
    expect(over.data).toMatchObject({ emailed: false });
    expect(over.data.emailError).toContain("20 invite emails today");
    expect(emails).toHaveLength(20);

    // Expired.
    const id = over.data.invite.id as string;
    const doc = couch.dbs.get("resonance_auth")!.docs.get(`invite:${id}`) as Record<string, unknown>;
    couch.dbs.get("resonance_auth")!.docs.set(`invite:${id}`, { ...doc, expiresAt: Date.now() - 1 } as never);
    expect((await call("GET", `/invites/${tokenOf(over.data.link)}`)).data.error).toBe("invite_gone");
    expect((await call("GET", "/teams/3103/invites", { token: t })).data.invites).toHaveLength(20);

    // Someone on another team has to leave it first.
    const other = await adminOf(3104, "zed@example.com");
    const fresh = await call("POST", "/teams/3103/invites", { token: t, body: { email: "zed@example.com" } });
    const busy = await call("POST", `/invites/${tokenOf(fresh.data.link)}/accept`, { token: other });
    expect(busy.status).toBe(409);
    expect(busy.data.message).toContain("Leave it in Settings first");

    // Deleting the team deletes its invites.
    for (const inv of (await call("GET", "/teams/3103/invites", { token: t })).data.invites) await call("DELETE", `/teams/3103/invites/${inv.id}`, { token: t });
    await call("POST", "/teams/3103/invites", { token: t, body: { email: "last@example.com" } });
    expect((await call("DELETE", "/teams/3103", { token: t })).status).toBe(200);
    expect([...couch.dbs.get("resonance_auth")!.docs.keys()].filter((k) => k.startsWith("invite"))).toEqual([]);
  });
});

describe("oauth", () => {
  async function start(provider: string, ret = `${DASH}/`) {
    const r = await worker.fetch(new Request(`${AUTH}/oauth/${provider}/start?return=${encodeURIComponent(ret)}`), env);
    return r;
  }

  async function finish(provider: string, code = "good-code") {
    const s = await start(provider);
    expect(s.status).toBe(302);
    const location = new URL(s.headers.get("Location")!);
    const cookie = s.headers.get("Set-Cookie")!.split(";")[0]!;
    const cb = await worker.fetch(
      new Request(`${AUTH}/oauth/${provider}/callback?code=${code}&state=${encodeURIComponent(location.searchParams.get("state")!)}`, {
        headers: { Cookie: cookie },
      }),
      env,
    );
    expect(cb.status).toBe(302);
    const back = cb.headers.get("Location")!;
    expect(back.startsWith(`${DASH}/#/auth/callback?`)).toBe(true);
    return { location, params: new URLSearchParams(back.split("?")[1]) };
  }

  it("signs in with Google and returns a one-time code", async () => {
    const { location, params } = await finish("google");
    expect(location.origin).toBe("https://accounts.google.com");
    expect(location.searchParams.get("redirect_uri")).toBe(`${AUTH}/oauth/google/callback`);
    const code = params.get("code")!;
    const ex = await call("POST", "/oauth/exchange", { body: { code } });
    expect(ex.status).toBe(200);
    expect(ex.data.me.user).toMatchObject({ name: "Ada Lovelace", email: "ada@example.com", logins: ["google"] });
    expect((await call("POST", "/oauth/exchange", { body: { code } })).status).toBe(401);

    // Signing in again finds the same account.
    const again = await call("POST", "/oauth/exchange", { body: { code: (await finish("google")).params.get("code") } });
    expect(again.data.me.user.id).toBe(ex.data.me.user.id);
  });

  it("signs in with GitHub using the primary verified email", async () => {
    const { params } = await finish("github");
    const ex = await call("POST", "/oauth/exchange", { body: { code: params.get("code") } });
    expect(ex.data.me.user).toMatchObject({ name: "octo", email: "octo@example.com", logins: ["github"] });
  });

  it("reports provider failures back to the dashboard", async () => {
    const { params } = await finish("google", "bad-code");
    expect(params.get("code")).toBeNull();
    expect(params.get("error")).toMatch(/Google sign-in failed/);
  });

  it("refuses foreign return addresses, forged state and missing cookies", async () => {
    expect((await start("google", "https://evil.example.com/")).status).toBe(400);
    expect((await start("facebook")).status).toBe(404);
    const forged = await worker.fetch(new Request(`${AUTH}/oauth/google/callback?code=good-code&state=abc.def`), env);
    expect(forged.status).toBe(400);

    const s = await start("google");
    const state = new URL(s.headers.get("Location")!).searchParams.get("state")!;
    const noCookie = await worker.fetch(new Request(`${AUTH}/oauth/google/callback?code=good-code&state=${encodeURIComponent(state)}`), env);
    expect(new URLSearchParams(noCookie.headers.get("Location")!.split("?")[1]).get("error")).toMatch(/different browser/);
    expect(providerCalls).toEqual([]);
  });

  it("signs the Android app in through its URL scheme, with PKCE", async () => {
    const verifier = "v".repeat(20) + "-app-verifier-0123456789abcdef";
    const challenge = await pkceChallenge(verifier);
    const app = "org.chatfieldrobotics.scouting://auth";
    expect((await start("google", app)).status).toBe(400); // no challenge
    const s = await worker.fetch(new Request(`${AUTH}/oauth/google/start?return=${encodeURIComponent(app)}&challenge=${challenge}`), env);
    expect(s.status).toBe(302);
    const state = new URL(s.headers.get("Location")!).searchParams.get("state")!;
    const cb = await worker.fetch(
      new Request(`${AUTH}/oauth/google/callback?code=good-code&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: s.headers.get("Set-Cookie")!.split(";")[0]! },
      }),
      env,
    );
    expect(cb.status).toBe(200);
    const page = await cb.text();
    const target = page.match(/href="([^"]+)"/)![1]!.replaceAll("&amp;", "&");
    expect(target.startsWith(`${app}?code=`)).toBe(true);
    const code = new URL(target).searchParams.get("code")!;
    expect(page).toContain("location.replace(");

    // The code alone (or with the wrong verifier) is useless...
    expect((await call("POST", "/oauth/exchange", { body: { code } })).status).toBe(401);
    // ...and a failed attempt burns it, so start over for the real exchange.
    const s2 = await worker.fetch(new Request(`${AUTH}/oauth/google/start?return=${encodeURIComponent(app)}&challenge=${challenge}`), env);
    const cb2 = await worker.fetch(
      new Request(`${AUTH}/oauth/google/callback?code=good-code&state=${encodeURIComponent(new URL(s2.headers.get("Location")!).searchParams.get("state")!)}`, {
        headers: { Cookie: s2.headers.get("Set-Cookie")!.split(";")[0]! },
      }),
      env,
    );
    const code2 = new URL((await cb2.text()).match(/href="([^"]+)"/)![1]!.replaceAll("&amp;", "&")).searchParams.get("code")!;
    expect((await call("POST", "/oauth/exchange", { body: { code: code2, verifier: "wrong" } })).status).toBe(401);
  });

  it("app sign-in succeeds with the right verifier", async () => {
    const verifier = "the-right-verifier-with-enough-entropy-0123456789";
    const challenge = await pkceChallenge(verifier);
    const app = "org.chatfieldrobotics.scouting://auth";
    const s = await worker.fetch(new Request(`${AUTH}/oauth/github/start?return=${encodeURIComponent(app)}&challenge=${challenge}`), env);
    const cb = await worker.fetch(
      new Request(`${AUTH}/oauth/github/callback?code=good-code&state=${encodeURIComponent(new URL(s.headers.get("Location")!).searchParams.get("state")!)}`, {
        headers: { Cookie: s.headers.get("Set-Cookie")!.split(";")[0]! },
      }),
      env,
    );
    const code = new URL((await cb.text()).match(/href="([^"]+)"/)![1]!.replaceAll("&amp;", "&")).searchParams.get("code")!;
    const ex = await call("POST", "/oauth/exchange", { body: { code, verifier } });
    expect(ex.status).toBe(200);
    expect(ex.data.refreshToken).toBeTruthy();
    expect(ex.data.me.user.logins).toEqual(["github"]);
  });

  it("lets the app collect its sign-in with the verifier when the browser can't open the app", async () => {
    const app = "org.chatfieldrobotics.scouting://auth";
    const signIn = async (verifier: string) => {
      const challenge = await pkceChallenge(verifier);
      const s = await worker.fetch(new Request(`${AUTH}/oauth/google/start?return=${encodeURIComponent(app)}&challenge=${challenge}`), env);
      const cb = await worker.fetch(
        new Request(`${AUTH}/oauth/google/callback?code=good-code&state=${encodeURIComponent(new URL(s.headers.get("Location")!).searchParams.get("state")!)}`, {
          headers: { Cookie: s.headers.get("Set-Cookie")!.split(";")[0]! },
        }),
        env,
      );
      return new URL((await cb.text()).match(/href="([^"]+)"/)![1]!.replaceAll("&amp;", "&")).searchParams.get("code")!;
    };

    const verifier = "claim-verifier-with-plenty-of-entropy-0123456789";
    expect((await call("POST", "/oauth/claim", { body: { verifier } })).status).toBe(404); // nothing to collect yet
    const code = await signIn(verifier);
    expect((await call("POST", "/oauth/claim", { body: { verifier: "short" } })).status).toBe(400);
    expect((await call("POST", "/oauth/claim", { body: { verifier: "someone-elses-verifier-0123456789-abcdefghijk" } })).status).toBe(404);
    const claimed = await call("POST", "/oauth/claim", { body: { verifier } });
    expect(claimed.status).toBe(200);
    expect(claimed.data.refreshToken).toBeTruthy();
    expect(claimed.data.me.user.logins).toEqual(["google"]);
    // It spends the link code. The verifier can collect again (an answer can get lost on the way to the tablet).
    expect((await call("POST", "/oauth/exchange", { body: { code, verifier } })).status).toBe(401);
    expect((await call("POST", "/oauth/claim", { body: { verifier } })).status).toBe(200);

    // The link came back, but the answer to the exchange never reached the app: the verifier still collects it.
    const verifier2 = "second-claim-verifier-with-entropy-0123456789ab";
    const code2 = await signIn(verifier2);
    expect((await call("POST", "/oauth/exchange", { body: { code: code2, verifier: verifier2 } })).status).toBe(200);
    const again = await call("POST", "/oauth/claim", { body: { verifier: verifier2 } });
    expect(again.status).toBe(200);
    expect(again.data.me.user.logins).toEqual(["google"]);

    // Someone else tried the link without the verifier: the sign-in is spent for everyone.
    const verifier3 = "third-claim-verifier-with-entropy-0123456789abcd";
    const code3 = await signIn(verifier3);
    expect((await call("POST", "/oauth/exchange", { body: { code: code3, verifier: "not-the-apps-verifier-0123456789-abcdefghijkl" } })).status).toBe(401);
    expect((await call("POST", "/oauth/claim", { body: { verifier: verifier3 } })).status).toBe(404);

    // Claims expire with the sign-in, and the cron clears what nobody collected.
    const verifier4 = "fourth-claim-verifier-with-entropy-0123456789abc";
    await signIn(verifier4);
    const store = new Store(env);
    expect(await store.sweepExpiredSignIns()).toBe(0);
    expect(await store.sweepExpiredSignIns(Date.now() + 11 * 60_000)).toBeGreaterThanOrEqual(3); // claims 1, 2 and 4, code 4
    expect((await call("POST", "/oauth/claim", { body: { verifier: verifier4 } })).status).toBe(404);
  });

  it("a session lasts 30 days from its last use, not from the sign-in", async () => {
    const day = 24 * 60 * 60_000;
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    try {
      const { refreshToken } = (await call("POST", "/signup", { body: { name: "Ada", email: "ada@example.com", password: "correct horse" } })).data;
      const refresh = async (at: number) => {
        vi.setSystemTime(start + at);
        return (await call("POST", "/token", { body: { refreshToken } })).status;
      };
      const id = `session:${await sha256(refreshToken)}`;
      const rev = () => couch.doc<{ _rev: string }>("resonance_auth", id)?._rev;

      // Used within the first day: nothing is written.
      const first = rev();
      expect(await refresh(day / 2)).toBe(200);
      expect(rev()).toBe(first);

      for (let d = 1; d <= 90; d += 7) expect(await refresh(d * day)).toBe(200);
      // Last used on day 85.
      expect(await refresh(114 * day)).toBe(200);
      expect(await refresh(145 * day)).toBe(401);
      expect(rev()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renewing never brings back a session that was signed out, and a failed renewal still refreshes", async () => {
    const { refreshToken } = (await call("POST", "/signup", { body: { name: "Ada", email: "ada@example.com", password: "correct horse" } })).data;
    const id = `session:${await sha256(refreshToken)}`;
    const real = globalThis.fetch;
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 24 * 60 * 60_000 });
    try {
      const fail: typeof fetch = async (url, init) =>
        init?.method === "PUT" && String(url).includes(encodeURIComponent(id)) ? new Response("{}", { status: 503 }) : real(url, init);
      vi.stubGlobal("fetch", fail);
      expect((await call("POST", "/token", { body: { refreshToken } })).status).toBe(200);
      vi.stubGlobal("fetch", real);

      await call("POST", "/logout", { body: { refreshToken } });
      await new Store(env).renewSession(refreshToken, 0);
      expect(couch.doc("resonance_auth", id)).toBeUndefined();
    } finally {
      vi.stubGlobal("fetch", real);
      vi.useRealTimers();
    }
  });

  it("the cron clears sessions that ran out unused, a batch at a time", async () => {
    const store = new Store(env);
    const tokens = [await store.createSession({ uid: "u_sweep1" }), await store.createSession({ uid: "u_sweep2" }), await store.createSession({ uid: "u_sweep3" })];
    const left = async () => {
      let n = 0;
      for (const t of tokens) if (await store.couch.get(store.db, `session:${await sha256(t)}`)) n++;
      return n;
    };
    await store.sweepExpiredSignIns();
    expect(await left()).toBe(3);
    const later = Date.now() + 31 * 24 * 60 * 60_000;
    while ((await store.sweepExpiredSignIns(later, 1)) > 0);
    expect(await left()).toBe(0);
  });

  it("app sign-ins survive replays, races and lost accounts", async () => {
    const app = "org.chatfieldrobotics.scouting://auth";
    const begin = async (verifier: string) => {
      const s = await worker.fetch(new Request(`${AUTH}/oauth/google/start?return=${encodeURIComponent(app)}&challenge=${await pkceChallenge(verifier)}`), env);
      return encodeURIComponent(new URL(s.headers.get("Location")!).searchParams.get("state")!);
    };
    const callback = (state: string, code = "good-code") => worker.fetch(new Request(`${AUTH}/oauth/google/callback?code=${code}&state=${state}`), env);
    const claim = (verifier: string) => call("POST", "/oauth/claim", { body: { verifier } });

    // The browser reloads the callback page (Google's code is spent by then): the finished sign-in stays collectable.
    const reloaded = "reloaded-verifier-with-plenty-of-entropy-0123456";
    const state = await begin(reloaded);
    expect(await (await callback(state)).text()).toContain("Signed in.");
    expect(await (await callback(state, "bad-code")).text()).toContain("Sign-in didn't work");
    expect((await claim(reloaded)).status).toBe(200);

    // The poll and the switch back collect at the same moment: both get in.
    const raced = "raced-verifier-with-plenty-of-entropy-0123456789";
    await callback(await begin(raced));
    const both = await Promise.all([claim(raced), claim(raced)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);

    // Two sign-ins at once (two tablets) don't mix.
    const [a, b] = ["tablet-a-verifier-with-plenty-of-entropy-0123456", "tablet-b-verifier-with-plenty-of-entropy-0123456"];
    const [sa, sb] = [await begin(a), await begin(b)];
    await callback(sa);
    expect((await claim(b)).status).toBe(404);
    await callback(sb);
    expect((await claim(a)).status).toBe(200);
    expect((await claim(b)).status).toBe(200);

    // A link code for the app is useless without the verifier.
    const stolen = "stolen-verifier-with-plenty-of-entropy-01234567";
    const page = await (await callback(await begin(stolen))).text();
    const code = new URL(page.match(/href="([^"]+)"/)![1]!.replaceAll("&amp;", "&")).searchParams.get("code")!;
    expect((await call("POST", "/oauth/exchange", { body: { code } })).status).toBe(401);
    expect((await claim(stolen)).status).toBe(404);

    // The account behind the sign-in is gone: say so instead of "pending" forever.
    const orphan = "orphan-verifier-with-plenty-of-entropy-012345678";
    await callback(await begin(orphan));
    const users = couch.dbs.get("resonance_auth")!.docs;
    const uid = (users.get("login:google:google-123") as unknown as { uid: string }).uid;
    users.delete(`user:${uid}`);
    const lost = await claim(orphan);
    expect(lost.status).toBe(400);
    expect(lost.data.error).toBe("sign_in_failed");
    // Signing in again starts a fresh account instead of failing the same way every time.
    const again = "again-verifier-with-plenty-of-entropy-0123456789";
    await callback(await begin(again));
    const fresh = await claim(again);
    expect(fresh.status).toBe(200);
    expect(fresh.data.me.user.id).not.toBe(uid);

    // An expired or forged state on the app's page says to go back to the app, not the dashboard.
    const forged = await (await worker.fetch(new Request(`${AUTH}/oauth/google/callback?code=good-code&state=abc.def`), env)).text();
    expect(forged).not.toMatch(/dashboard/i);
  });

  it("app sign-ins don't need the browser's cookie, and the app hears about failures", async () => {
    const app = "org.chatfieldrobotics.scouting://auth";
    const begin = async (verifier: string, provider = "google") => {
      const s = await worker.fetch(new Request(`${AUTH}/oauth/${provider}/start?return=${encodeURIComponent(app)}&challenge=${await pkceChallenge(verifier)}`), env);
      return encodeURIComponent(new URL(s.headers.get("Location")!).searchParams.get("state")!);
    };

    // The browser lost the cookie (or it isn't the one that started): PKCE still ties the result to the app.
    const verifier = "cookieless-verifier-with-plenty-of-entropy-012345";
    const cb = await worker.fetch(new Request(`${AUTH}/oauth/google/callback?code=good-code&state=${await begin(verifier)}`), env);
    expect(await cb.text()).toContain("Signed in. Returning to the Resonance Scouting app");
    const claimed = await call("POST", "/oauth/claim", { body: { verifier } });
    expect(claimed.status).toBe(200);
    expect(claimed.data.me.user.logins).toEqual(["google"]);

    // Cancelled at Google: the page says so, and the app's claim says why instead of waiting.
    const cancelled = "cancelled-verifier-with-plenty-of-entropy-0123456";
    const page = await (await worker.fetch(new Request(`${AUTH}/oauth/google/callback?error=access_denied&state=${await begin(cancelled)}`), env)).text();
    expect(page).toContain("Sign-in didn't work");
    expect(page).toContain("Sign-in was cancelled.");
    const why = await call("POST", "/oauth/claim", { body: { verifier: cancelled } });
    expect(why.status).toBe(400);
    expect(why.data).toMatchObject({ error: "sign_in_failed", message: "Sign-in was cancelled." });
    expect((await call("POST", "/oauth/claim", { body: { verifier: cancelled } })).status).toBe(404); // once

    // The provider refused the code.
    const refused = "refused-verifier-with-plenty-of-entropy-01234567";
    await worker.fetch(new Request(`${AUTH}/oauth/google/callback?code=bad-code&state=${await begin(refused)}`), env);
    const failed = await call("POST", "/oauth/claim", { body: { verifier: refused } });
    expect(failed.status).toBe(400);
    expect(failed.data.message).toMatch(/Google sign-in failed/);

    // Dashboard sign-ins still need the cookie.
    const s = await start("google");
    const state = new URL(s.headers.get("Location")!).searchParams.get("state")!;
    const web = await worker.fetch(new Request(`${AUTH}/oauth/google/callback?code=good-code&state=${encodeURIComponent(state)}`), env);
    expect(new URLSearchParams(web.headers.get("Location")!.split("?")[1]).get("error")).toMatch(/different browser/);
  });

  it("only offers configured providers", async () => {
    delete env.GITHUB_CLIENT_SECRET;
    expect((await call("GET", "/config")).data.providers).toEqual(["google"]);
    expect((await start("github")).status).toBe(404);
  });
});

describe("http", () => {
  it("answers CORS preflights only for dashboard origins", async () => {
    const ok = await worker.fetch(new Request(`${AUTH}/me`, { method: "OPTIONS", headers: { Origin: DASH } }), env);
    expect(ok.status).toBe(204);
    expect(ok.headers.get("Access-Control-Allow-Origin")).toBe(DASH);
    const other = await worker.fetch(new Request(`${AUTH}/me`, { method: "OPTIONS", headers: { Origin: "https://evil.example.com" } }), env);
    expect(other.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const local = await call("GET", "/config", { headers: { Origin: "http://localhost:5173" } });
    expect(local.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
  });

  it("returns JSON errors for unknown routes and methods", async () => {
    expect((await call("GET", "/nope")).status).toBe(404);
    expect((await call("GET", "/signup")).status).toBe(405);
    expect((await call("POST", "/login", { body: undefined, headers: { "Content-Type": "application/json" } })).data.error).toBe("bad_request");
  });

  it("answers 400, not 500, for JSON bodies that aren't objects", async () => {
    for (const bad of [null, [], "text", 7, true]) {
      for (const path of ["/signup", "/login", "/token", "/logout", "/oauth/exchange", "/oauth/claim", "/agent/token"]) {
        const r = await call("POST", path, { body: bad });
        expect([r.status, path, bad]).toEqual([400, path, bad]);
        expect(r.data.error).toBe("bad_request");
      }
    }
  });

  it("answers 400, not 500, for a badly escaped path", async () => {
    const r = await call("GET", "/teams/%E0%A4%A/members");
    expect(r.status).toBe(400);
    expect(r.data.error).toBe("bad_request");
    expect((await call("GET", "/invites/%zz")).status).toBe(400);
  });

  it("reports an unreachable database as 502", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("connect ECONNREFUSED");
    });
    const r = await call("POST", "/login", { body: { email: "a@b.co", password: "whatever1" } });
    expect(r.status).toBe(502);
    expect(r.data.error).toBe("db_unreachable");
  });
});

describe("integrations", () => {
  const SERVICE = "svc-token-0123456789";
  /** Outgoing calls the integrations made: Slack/Discord posts and deletes, TBA reads. */
  let out: { url: string; method: string; body: any; headers: Headers }[];
  let slackGone: boolean;
  /** What the fake Statbotics answers for team_events. */
  let statbotics: unknown[];
  let discordKeys: CryptoKeyPair;
  const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

  beforeEach(async () => {
    env.GPU_KEYS_SECRET = btoa("k".repeat(32));
    env.RUNNER_SERVICE_TOKEN = SERVICE;
    env.DISCORD_APPLICATION_ID = "1234567890";
    env.DISCORD_CLIENT_SECRET = "discord-secret";
    env.DISCORD_BOT_TOKEN = "bot-token";
    discordKeys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    env.DISCORD_PUBLIC_KEY = hex((await crypto.subtle.exportKey("raw", discordKeys.publicKey)) as ArrayBuffer);
    out = [];
    slackGone = false;
    statbotics = [];
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const record = () => out.push({ url, method, body: init?.body ? (() => { try { return JSON.parse(String(init.body)); } catch { return String(init.body); } })() : null, headers: new Headers(init?.headers) });
      const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.startsWith("https://hooks.slack.com/")) {
        record();
        return slackGone ? new Response("no_service", { status: 404 }) : new Response("ok");
      }
      if (url === "https://discord.com/api/v10/oauth2/token") {
        record();
        const form = new URLSearchParams(String(init?.body));
        if (form.get("code") !== "discord-code") return new Response("{}", { status: 400 });
        return ok({
          access_token: "x",
          guild: { id: "g-1", name: "Resonance Robotics" },
          webhook: { id: "wh-1", url: "https://discord.com/api/webhooks/wh-1/secret-token", channel_id: "c-1", guild_id: "g-1" },
        });
      }
      if (url.startsWith("https://discord.com/api/")) {
        record();
        return method === "DELETE" ? new Response(null, { status: 204 }) : new Response(null, { status: 204 });
      }
      if (url.startsWith("https://api-statbotics.popcornpenguins.com/v3/team_events?")) {
        record();
        return ok(statbotics);
      }
      if (url.startsWith("https://www.thebluealliance.com/api/v3/event")) {
        record();
        return new Headers(init?.headers).get("X-TBA-Auth-Key") === "tba_goodkey" ? ok([{ key: "2026test_qm1" }]) : new Response("{}", { status: 401 });
      }
      return base(input, init);
    });
  });

  async function teamWithMember(n: number) {
    const ada = await signUp("Ada", `ada-int-${n}@example.com`);
    const admin = (await call("POST", "/teams", { token: ada.accessToken, body: { number: n, name: "Integrators" } })).data.accessToken as string;
    const bob = await signUp("Bob", `bob-int-${n}@example.com`);
    return { admin, bob };
  }

  async function approveBob(n: number, admin: string, bob: { accessToken: string; me: any }) {
    await call("POST", `/teams/${n}/requests`, { token: bob.accessToken });
    await call("POST", `/teams/${n}/requests/${bob.me.user.id}/approve`, { token: admin });
    return (await call("POST", "/token", { body: { refreshToken: (bob as any).refreshToken } })).data.accessToken as string;
  }

  it("reads The Blue Alliance with the team's saved key, for members, on a few paths only", async () => {
    const { admin, bob } = await teamWithMember(4001);
    const member = await approveBob(4001, admin, bob);
    expect((await call("GET", "/teams/4001/tba?path=event/2026test/matches", { token: member })).data.error).toBe("tba_key_missing");
    expect((await call("PATCH", "/teams/4001/gpu-keys", { token: admin, body: { tba: "tba_goodkey" } })).status).toBe(200);
    const r = await call("GET", "/teams/4001/tba?path=event/2026test/matches", { token: member });
    expect(r.status).toBe(200);
    expect(r.data).toEqual([{ key: "2026test_qm1" }]);
    expect(out.at(-1)!.url).toBe("https://www.thebluealliance.com/api/v3/event/2026test/matches");
    expect((await call("GET", "/teams/4001/tba?path=team/frc254/media/2026", { token: member })).status).toBe(400);
    // The season's event list, for picking the active event.
    expect((await call("GET", "/teams/4001/tba?path=events/2026/simple", { token: member })).status).toBe(200);
    expect((await call("GET", "/teams/4001/tba?path=events/2026", { token: member })).status).toBe(400);
    expect((await call("GET", "/teams/4001/tba?path=event/2026test/../../status", { token: member })).status).toBe(400);
    const outsider = await signUp("Eve", "eve-int@example.com");
    expect((await call("GET", "/teams/4001/tba?path=event/2026test/matches", { token: outsider.accessToken })).status).toBe(403);
  });

  it("links Slack, sends alerts for join requests and GPU runs, and notices a dead webhook", async () => {
    const { admin, bob } = await teamWithMember(4002);
    const hook = "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX";
    expect((await call("PUT", "/teams/4002/alerts/slack", { token: bob.accessToken, body: { webhookUrl: hook } })).status).toBe(403);
    expect((await call("PUT", "/teams/4002/alerts/slack", { token: admin, body: { webhookUrl: "https://evil.example/hook" } })).data.error).toBe("bad_webhook");
    const linked = await call("PUT", "/teams/4002/alerts/slack", { token: admin, body: { webhookUrl: hook } });
    expect(linked.status).toBe(200);
    expect(linked.data.slack.linked).toMatchObject({ last4: "XXXX", broken: false });
    expect(JSON.stringify(couch.doc("resonance_auth", "alerts:4002"))).not.toContain("hooks.slack.com");
    expect(out.at(-1)!.body.text).toContain("connected");

    await call("POST", "/teams/4002/requests", { token: bob.accessToken });
    expect(out.at(-1)!.body.text).toContain("Bob asked to join FRC 4002");
    // Turned off: no alert.
    await call("PATCH", "/teams/4002/alerts", { token: admin, body: { routes: { joins: { slack: false } } } });
    const before = out.length;
    await call("DELETE", "/me/request", { token: bob.accessToken });
    await call("POST", "/teams/4002/requests", { token: bob.accessToken });
    expect(out.length).toBe(before);

    // Slack removed the app: the next send marks it broken.
    slackGone = true;
    const test = await call("POST", "/teams/4002/alerts/test", { token: admin });
    expect(test.data.sent.slack).toBe("gone");
    expect((await call("GET", "/teams/4002/alerts", { token: admin })).data.slack.linked.broken).toBe(true);
    expect((await call("DELETE", "/teams/4002/alerts/slack", { token: admin })).data.slack.linked).toBeNull();
  });

  it("adds the Discord bot through Discord's own dialog and answers /scout", async () => {
    const { admin } = await teamWithMember(4003);
    const start = await call("POST", "/teams/4003/alerts/discord", { token: admin, body: { returnTo: `${DASH}/` } });
    expect(start.status).toBe(200);
    const authorize = new URL(start.data.url);
    expect(authorize.origin + authorize.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(authorize.searchParams.get("scope")).toBe("bot applications.commands webhook.incoming");
    expect(authorize.searchParams.get("redirect_uri")).toBe(`${AUTH}/discord/callback`);
    const state = authorize.searchParams.get("state")!;

    // A forged state goes nowhere.
    expect((await call("GET", `/discord/callback?code=discord-code&state=${state}x`)).status).toBe(400);
    const done = await call("GET", `/discord/callback?code=discord-code&state=${encodeURIComponent(state)}`);
    expect(done.status).toBe(302);
    expect(done.headers.get("Location")).toBe(`${DASH}/#/settings?discord=linked`);
    const settings = (await call("GET", "/teams/4003/alerts", { token: admin })).data;
    expect(settings.discord.linked).toMatchObject({ guildName: "Resonance Robotics", channelId: "c-1", broken: false });
    expect(JSON.stringify(couch.doc("resonance_auth", "alerts:4003"))).not.toContain("secret-token");
    const hello = out.find((o) => o.url === "https://discord.com/api/webhooks/wh-1/secret-token" && o.method === "POST")!;
    expect(hello.body.allowed_mentions).toEqual({ parse: [] });

    // Another team can't take the same server.
    const other = await teamWithMember(4004);
    const s2 = new URL((await call("POST", "/teams/4004/alerts/discord", { token: other.admin, body: { returnTo: DASH } })).data.url).searchParams.get("state")!;
    expect((await call("GET", `/discord/callback?code=discord-code&state=${encodeURIComponent(s2)}`)).headers.get("Location")).toContain("discord=server_taken");

    // /scout, signed like Discord signs it.
    const db = couch.dbs.get("team-4003")!.docs;
    db.set("team-settings", { _id: "team-settings", _rev: "1-a", activeEvent: "2026test" } as never);
    db.set("event-2026test", {
      _id: "event-2026test", _rev: "1-a", type: "event", event: "2026test", title: "Test Regional",
      schedule: [
        { match: "1", teams: ["4003", "254", "1678", "118", "148", "2056"] },
        { match: "2", teams: ["971", "4003", "1323", "604", "3476", "1690"] },
      ],
    } as never);
    db.set("m-1", { _id: "m-1", _rev: "1-a", type: "match", event: "2026test", matchNumber: "1", robotNumber: "254", autoPerformance: "4", pointScoring: "5", text: "Fast <@everyone> cycles", special: "Played Heavy Defense", timestamp: 1 } as never);
    const interact = async (payload: unknown, sign = true) => {
      const raw = JSON.stringify(payload);
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = hex(await crypto.subtle.sign("Ed25519", discordKeys.privateKey, new TextEncoder().encode(ts + raw)));
      const res = await worker.fetch(
        new Request(`${AUTH}/discord/interactions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Signature-Ed25519": sign ? sig : "00".repeat(64), "X-Signature-Timestamp": ts },
          body: raw,
        }),
        env,
      );
      return { status: res.status, data: res.status === 200 ? ((await res.json()) as any) : null };
    };
    expect((await interact({ type: 1 }, false)).status).toBe(401);
    expect((await interact({ type: 1 })).data).toEqual({ type: 1 });
    const cmd = (sub: string, options: unknown[] = [], guild = "g-1") => interact({ type: 2, guild_id: guild, data: { name: "scout", options: [{ type: 1, name: sub, options }] } });

    const next = (await cmd("next")).data.data;
    // No times in the schedule: match 1 has a report, so the next is match 2, where 4003 is red 2.
    expect(next.embeds[0].title).toContain("Q2");
    expect(next.embeds[0].description).toContain("Red 2");
    expect(next.embeds[0].description).toContain("Against: 604, 3476, 1690");
    const team = (await cmd("team", [{ type: 4, name: "number", value: 254 }])).data.data;
    expect(team.embeds[0].description).toContain("**1** report");
    // Heavy defense isn't a problem with the robot, here or on the dashboard.
    expect(team.embeds[0].description).toContain("No breakdowns reported");
    expect(team.embeds[0].description).toContain("Fast <@everyone> cycles");
    expect(team.allowed_mentions).toEqual({ parse: [] });
    expect((await cmd("status")).data.data.embeds[0].description).toContain("Match reports: **1**");
    expect((await cmd("status", [], "g-unknown")).data.data.content).toContain("isn't linked");

    // A mapping the team's settings don't agree with (a half-finished install) never answers.
    couch.dbs.get("resonance_auth")!.docs.set("discordguild:g-stale", { _id: "discordguild:g-stale", _rev: "1-a", type: "discordguild", guildId: "g-stale", team: 4003 } as never);
    expect((await cmd("status", [], "g-stale")).data.data.content).toContain("isn't linked");

    // Unlinking deletes the webhook, frees the server and has the bot leave.
    expect((await call("DELETE", "/teams/4003/alerts/discord", { token: admin })).data.discord.linked).toBeNull();
    expect(out.some((o) => o.method === "DELETE" && o.url === "https://discord.com/api/webhooks/wh-1/secret-token")).toBe(true);
    const leave = out.find((o) => o.method === "DELETE" && o.url === "https://discord.com/api/v10/users/@me/guilds/g-1")!;
    expect(leave.headers.get("Authorization")).toBe("Bot bot-token");
    expect(couch.doc("resonance_auth", "discordguild:g-1")).toBeUndefined();
  });

  const HOOK = "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX";
  const slackTexts = () => out.filter((o) => o.url === HOOK).map((o) => o.body.text as string);

  it("emails the chosen teammates, at most five alert emails a day, then says so in Slack", async () => {
    env.RESEND_API_KEY = "re_test_key";
    const { admin, bob } = await teamWithMember(4010);
    const bobToken = await approveBob(4010, admin, bob);
    const eve = await signUp("Eve", "eve-4010@example.com");
    // Only teammates can get them.
    expect((await call("PATCH", "/teams/4010/alerts", { token: admin, body: { emailRecipients: [eve.me.user.id] } })).status).toBe(400);
    const adminId = (await call("GET", "/me", { token: admin })).data.user.id;
    let settings = await call("PATCH", "/teams/4010/alerts", {
      token: admin,
      body: { emailRecipients: [adminId, bob.me.user.id], routes: { gpu: { email: true } } },
    });
    expect(settings.data.email).toMatchObject({ available: true, recipients: [adminId, bob.me.user.id], sentToday: 0, perDay: 5 });
    expect(settings.data.routes.gpu).toEqual({ discord: true, slack: true, email: true });
    expect(settings.data.routes.joins.email).toBe(false); // email is opt-in per kind
    await call("PUT", "/teams/4010/alerts/slack", { token: admin, body: { webhookUrl: HOOK } });

    const before = emails.length;
    for (let i = 0; i < 6; i++) await call("POST", "/teams/4010/alerts/test", { token: admin });
    const sent = emails.slice(before);
    expect(sent).toHaveLength(5);
    // One email per alert, to both of them.
    expect(sent[0]!.body.to.sort()).toEqual(["ada-int-4010@example.com", "bob-int-4010@example.com"]);
    expect(sent[0]!.body.subject).toBe("FRC 4010: Test alert");
    expect(sent[4]!.body.text).toContain("last alert email today");
    expect(slackTexts().filter((t) => t.includes("Alert emails paused"))).toHaveLength(1);
    settings = await call("GET", "/teams/4010/alerts", { token: admin });
    expect(settings.data.email.sentToday).toBe(5);
    void bobToken;
  });

  it("warns once when a cloud run nears its time limit", async () => {
    env.RESEND_API_KEY = undefined;
    const { admin } = await teamWithMember(4011);
    await call("PUT", "/teams/4011/alerts/slack", { token: admin, body: { webhookUrl: HOOK } });
    await call("PATCH", "/teams/4011/gpu-keys", { token: admin, body: { runpod: "rpa_GOODKEY123", hf: "hf_withsam3", tba: "tba_goodkey" } });
    const service = (path: string, b: unknown) => call("POST", path, { body: b, headers: { Authorization: `Bearer ${SERVICE}` } });
    await service("/service/heartbeat", { limits: { gpus: ["default"], maxPods: 2, maxHours: 10, maxRuns: 2 }, active: 0, version: "1" });
    await call("POST", "/teams/4011/runners/cloud/command", { token: admin, body: { action: "start", event: "2026cocc", count: 1, hours: 4 } });
    const startedAt = Date.now() - 3.3 * 3_600_000;
    const report = () => service("/service/teams/4011/run", { state: "running", event: "2026cocc", pods: ["p"], startedAt, hours: 4, cost: 12.5 });
    await report();
    await report();
    const warnings = slackTexts().filter((t) => t.includes("minutes left"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("80% of its 4-hour limit");
    expect(warnings[0]).toContain("$12.50");
  });

  it("watches new reports for pick-list problems and underrated teams", async () => {
    const { admin } = await teamWithMember(4012);
    await call("PUT", "/teams/4012/alerts/slack", { token: admin, body: { webhookUrl: HOOK } });
    const { sweepScoutingAlerts } = await import("../src/scouting");
    couch.write("team-4012", { _id: "team-settings", activeEvent: "2026test" });
    couch.write("team-4012", { _id: "pick-2026test-254", type: "pick", event: "2026test", team: "254", favorite: true });
    couch.write("team-4012", { _id: "pick-2026test-118", type: "pick", event: "2026test", team: "118", preference: "First", selected: true });
    // A report from before the watch started: not alerted about.
    const report = (id: string, team: string, match: string, extra: Record<string, unknown> = {}) =>
      couch.write("team-4012", { _id: id, type: "match", event: "2026test", robotNumber: team, matchNumber: match, autoPerformance: "3", pointScoring: "3", special: "None / Normal Operation", scouterName: "Ava", ...extra });
    report("old", "254", "1", { special: "Robot Broke Down" });
    expect(await sweepScoutingAlerts(env)).toBe(1); // first look: starts from now
    expect(slackTexts().filter((t) => !t.includes("connected"))).toEqual([]);

    report("r1", "254", "5", { special: "Robot Broke Down", text: "Intake fell <@everyone> off" });
    report("r2", "118", "5", { special: "Robot Broke Down" }); // drafted already
    report("r3", "1678", "5", { special: "Robot Broke Down" }); // not on the pick list
    await sweepScoutingAlerts(env);
    const picks = slackTexts().filter((t) => /pick-list/i.test(t));
    expect(picks).toHaveLength(1);
    expect(picks[0]).toContain("254 (favorite), Q5: Robot Broke Down");
    expect(picks[0]).not.toContain("118");
    expect(picks[0]).toContain("&lt;@everyone&gt;");

    // 2056 tops the scouting (3 matches of 5s) but sits low on Statbotics, at its first event.
    statbotics = [
      { team: 254, epa: { total_points: 90 } },
      { team: 1678, epa: { total_points: 80 } },
      { team: 118, epa: { total_points: 70 } },
      { team: 2056, epa: { total_points: 10 }, first_event: true },
    ];
    for (const m of ["6", "7", "8"]) {
      report(`a${m}`, "2056", m, { autoPerformance: "5", pointScoring: "5" });
      for (const t of ["254", "1678", "118"]) report(`b${t}${m}`, t, m);
    }
    await sweepScoutingAlerts(env);
    const under = slackTexts().filter((t) => t.includes("underrated"));
    expect(under).toHaveLength(1);
    expect(under[0]).toContain("2056: your scouts rank it #1 of 4");
    expect(under[0]).toContain("#4 of 4");
    expect(under[0]).toContain("First event");
    // Mentioned once per event.
    report("a9", "2056", "9", { autoPerformance: "5", pointScoring: "5" });
    await sweepScoutingAlerts(env);
    expect(slackTexts().filter((t) => t.includes("underrated"))).toHaveLength(1);

    // Turned off for Slack: nothing more.
    await call("PATCH", "/teams/4012/alerts", { token: admin, body: { routes: { picks: { slack: false }, underrated: { slack: false } } } });
    expect(await sweepScoutingAlerts(env)).toBe(0);
  });

  it("the cron gives older team databases the current guard", async () => {
    await teamWithMember(4005);
    couch.dbs.get("team-4005")!.docs.delete("_design/agent-guard");
    const { sweepAgentGuards } = await import("../src/api");
    await sweepAgentGuards(env);
    expect(couch.doc("team-4005", "_design/agent-guard")).toMatchObject({ version: 8 });
  });
});
