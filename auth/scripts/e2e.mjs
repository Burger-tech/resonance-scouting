#!/usr/bin/env node
// End-to-end check of a running auth Worker and the CouchDB behind it.
//
//   AUTH_URL=http://localhost:8787 COUCHDB_URL=http://localhost:5984 node scripts/e2e.mjs
//
// Walks the real flow: sign up, register a team, ask to join, approve, read
// the team database with the issued tokens, sync as a tablet, leave. With
// FAKE_COUCH=1 it skips the checks that need CouchDB's own JWT/_security
// enforcement (for running against the in-memory test double).
const AUTH = (process.env.AUTH_URL ?? "http://localhost:8787").replace(/\/+$/, "");
const COUCH = (process.env.COUCHDB_URL ?? "http://localhost:5984").replace(/\/+$/, "");
const realCouch = process.env.FAKE_COUCH !== "1";
const ORIGIN = process.env.ORIGIN ?? "http://localhost:5173";
const run = Date.now().toString(36);
const team = 90000 + Math.floor(Math.random() * 9000);

let failures = 0;
function check(ok, what, detail) {
  console.log(`${ok ? "✓" : "✗"} ${what}${ok || detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

async function auth(method, path, { body, token } = {}) {
  const res = await fetch(`${AUTH}${path}`, {
    method,
    headers: {
      Origin: ORIGIN,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, cors: res.headers.get("access-control-allow-origin"), data: await res.json().catch(() => null) };
}

async function couch(method, path, { token, basic, body } = {}) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (basic) headers.Authorization = `Basic ${Buffer.from(basic).toString("base64")}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${COUCH}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}

const cfg = await auth("GET", "/config");
check(cfg.status === 200 && Array.isArray(cfg.data?.providers), "GET /config", cfg);
check(cfg.cors === ORIGIN, "CORS allows the dashboard origin", cfg.cors);

const ada = await auth("POST", "/signup", { body: { name: "Ada Admin", email: `ada-${run}@example.com`, password: "ada password 1" } });
check(ada.status === 200 && ada.data?.refreshToken, "sign up first member", ada);
const bob = await auth("POST", "/signup", { body: { name: "Bob Builder", email: `bob-${run}@example.com`, password: "bob password 1" } });
check(bob.status === 200, "sign up second member", bob);
check((await auth("POST", "/login", { body: { email: `ada-${run}@example.com`, password: "wrong password" } })).status === 401, "wrong password rejected");
check((await auth("POST", "/login", { body: { email: `ADA-${run}@example.com`, password: "ada password 1" } })).status === 200, "email sign-in");

const created = await auth("POST", "/teams", { token: ada.data.accessToken, body: { number: team, name: "E2E Robotics" } });
check(created.status === 201 && created.data?.me?.team?.role === "admin", `register team ${team}`, created);
const adaToken = created.data?.accessToken;

if (realCouch) {
  const read = await couch("GET", `/team-${team}`, { token: adaToken });
  check(read.status === 200, "CouchDB accepts the admin's token for the team database", read);
  const outsider = await couch("GET", `/team-${team}`, { token: bob.data.accessToken });
  check(outsider.status === 403 || outsider.status === 401, "CouchDB refuses a non-member's token", outsider);
  const appDb = await couch("GET", "/resonance_auth", { token: adaToken });
  check(appDb.status === 403 || appDb.status === 401, "the account database is admin-only", appDb);
  const signup = await couch("PUT", `/_users/org.couchdb.user:e2e-${run}`, { body: { name: `e2e-${run}`, type: "user", roles: [], password: "x" } });
  check(signup.status === 401 || signup.status === 403, "anonymous sign-ups straight into CouchDB are blocked", signup);
  const forged = await couch("GET", `/team-${team}`, { token: `${adaToken.slice(0, -4)}AAAA` });
  // CouchDB answers a bad signature with 400 "Bad HMAC" (expired tokens get 401).
  check(forged.status === 400 || forged.status === 401, "CouchDB rejects a tampered token", forged);
}

const lookup = await auth("GET", `/teams/${team}`);
check(lookup.data?.name === "E2E Robotics", "look up team by number", lookup);
const dup = await auth("POST", "/teams", { token: bob.data.accessToken, body: { number: team, name: "Imposters" } });
check(dup.status === 409 && dup.data?.error === "team_exists", "can't register an existing team", dup);
const asked = await auth("POST", `/teams/${team}/requests`, { token: bob.data.accessToken });
check(asked.status === 201 && asked.data?.request?.team === team, "ask to join", asked);

const roster = await auth("GET", `/teams/${team}/members`, { token: adaToken });
check(roster.data?.requests?.length === 1 && roster.data.members.length === 1, "admin sees the request (Mango query)", roster);
const bobId = bob.data.me.user.id;
check((await auth("POST", `/teams/${team}/requests/${bobId}/approve`, { token: bob.data.accessToken })).status === 403, "members can't approve themselves");
const approved = await auth("POST", `/teams/${team}/requests/${bobId}/approve`, { token: adaToken });
check(approved.status === 200 && approved.data?.role === "member", "admin approves", approved);

const bobNow = await auth("POST", "/token", { body: { refreshToken: bob.data.refreshToken } });
check(bobNow.data?.me?.team?.number === team, "approved member's refresh picks up the team", bobNow);
if (realCouch) {
  const read = await couch("GET", `/team-${team}/_changes?include_docs=true`, { token: bobNow.data.accessToken });
  check(read.status === 200, "approved member reads the team database", read);
  const settings = await couch("GET", `/team-${team}/team-settings`, { token: bobNow.data.accessToken });
  check(settings.data?.aiInsights === false, "a new team hasn't opted into insights", settings);
  const bypass = await couch("PUT", `/team-${team}/team-settings`, {
    token: bobNow.data.accessToken, body: { ...settings.data, aiInsights: true, aiInsightsSetup: "cloud" },
  });
  check(bypass.status === 403, "a member can't bypass insights setup", bypass);
  const event = await couch("PUT", `/team-${team}/team-settings`, {
    token: adaToken, body: { ...settings.data, activeEvent: "2026e2e" },
  });
  check(event.status === 201, "setting the active event still works", event);
  // The dashboard's Scout page writes with the member's own token.
  const web = await couch("PUT", `/team-${team}/m-e2e-web-1`, {
    token: bobNow.data.accessToken,
    body: { type: "match", source: "web", matchNumber: "1", robotNumber: "1619", autoPerformance: "3", pointScoring: "4", timestamp: Date.now() },
  });
  check(web.status === 201, "approved member scouts a match from the dashboard", web);
}

const sync = await auth("POST", `/teams/${team}/sync`, { token: adaToken });
check(sync.status === 200 && sync.data?.password && sync.data.username === `team-${team}-sync`, "create tablet login", sync);
if (realCouch) {
  const put = await couch("PUT", `/team-${team}/match-e2e-1`, {
    basic: `${sync.data.username}:${sync.data.password}`,
    body: { type: "match", matchNumber: "1", robotNumber: "254", autoPerformance: "4", pointScoring: "3", timestamp: Date.now() },
  });
  check(put.status === 201, "tablet login writes a report", put);
  const seen = await couch("GET", `/team-${team}/_changes?include_docs=true`, { token: bobNow.data.accessToken });
  check(seen.data?.results?.some((r) => r.id === "match-e2e-1"), "members see the tablet's report", seen.data);
  const elsewhere = await couch("GET", "/resonance_auth", { basic: `${sync.data.username}:${sync.data.password}` });
  check(elsewhere.status === 403 || elsewhere.status === 401, "tablet login can't read other databases", elsewhere);
}

// Parallax agent keys: AI results and GPU status only (validate_doc_update in the team database).
const agentKey = await auth("POST", `/teams/${team}/agents`, { token: adaToken, body: { name: "E2E GPU" } });
check(agentKey.status === 201 && agentKey.data?.key?.startsWith("rsa_"), "create an agent key", agentKey);
const agentTok = await auth("POST", "/agent/token", { body: { key: agentKey.data?.key } });
check(agentTok.status === 200 && agentTok.data?.db === `team-${team}`, "agent key → database token", agentTok);
if (realCouch && agentTok.data?.accessToken) {
  const asAgent = (id, body) => couch("PUT", `/team-${team}/${id}`, { token: agentTok.data.accessToken, body });
  const ai = await asAgent("ai-e2e-254", { type: "ai", source: "parallax", event: "2026e2e", team: "254", summary: {} });
  check(ai.status === 201, "agent writes AI results", ai);
  check((await asAgent("gpu-e2e", { type: "gpu", gpus: [], role: "coordinator", runner: { state: "idle" } })).status === 201, "agent writes GPU status");
  const report = await asAgent("m-e2e-agent-1", { type: "match", matchNumber: "1", robotNumber: "254" });
  check(report.status === 403, "agent can't write people's reports", report);
  const member = await couch("PUT", `/team-${team}/m-e2e-web-2`, {
    token: bobNow.data.accessToken,
    body: { type: "match", source: "web", matchNumber: "2", robotNumber: "254", autoPerformance: "3", pointScoring: "3", timestamp: Date.now() },
  });
  check(member.status === 201, "members still write with the agent guard in place", member);

  // A runner's Start/Stop rents GPUs: admins only, through this service.
  const forged = { type: "runner", command: { id: "forged", action: "start", event: "2026e2e", count: 8, hours: 24 } };
  const memberRunner = await couch("PUT", `/team-${team}/runner-e2e`, { token: bobNow.data.accessToken, body: forged });
  check(memberRunner.status === 403, "members can't write a runner's controls", memberRunner);
  check((await asAgent("runner-e2e", forged)).status === 403, "agent keys can't write a runner's controls");
  const notAdmin = await auth("POST", `/teams/${team}/runners/e2e/command`, { token: bobNow.data.accessToken, body: { action: "stop" } });
  check(notAdmin.status === 403, "members can't start or stop a runner", notAdmin);
  const started = await auth("POST", `/teams/${team}/runners/e2e/command`, { token: adaToken, body: { action: "start", event: "2026e2e", count: 1, hours: 1 } });
  check(started.status === 202, "admin starts a runner", started);
  const control = await couch("GET", `/team-${team}/runner-e2e`, { token: agentTok.data.accessToken });
  check(control.data?.command?.id === started.data?.command?.id, "the runner reads its controls", control.data);
}
const revoked = await auth("DELETE", `/teams/${team}/agents/${agentKey.data?.agent?.id}`, { token: adaToken });
check(revoked.status === 200, "revoke the agent key", revoked);
check((await auth("POST", "/agent/token", { body: { key: agentKey.data?.key } })).status === 401, "a revoked key stops working");

const demote = await auth("PATCH", `/teams/${team}/members/${ada.data.me.user.id}`, { token: adaToken, body: { role: "member" } });
check(demote.status === 409 && demote.data?.error === "last_admin", "the last admin can't step down", demote);
const left = await auth("DELETE", `/teams/${team}/members/${bobId}`, { token: bobNow.data.accessToken });
check(left.status === 200 && left.data?.me?.team === null, "member leaves", left);
if (realCouch) {
  const read = await couch("GET", `/team-${team}`, { token: left.data.accessToken });
  check(read.status === 403 || read.status === 401, "after leaving, new tokens no longer open the database", read);
}

const del = await auth("DELETE", `/teams/${team}`, { token: adaToken });
check(del.status === 200 && del.data?.me?.team === null, "sole admin deletes the team", del);
if (realCouch && process.env.COUCHDB_ADMIN_BASIC) {
  check((await couch("GET", `/team-${team}`, { basic: process.env.COUCHDB_ADMIN_BASIC })).status === 404, "team database is gone");
}
check((await auth("POST", "/logout", { body: { refreshToken: ada.data.refreshToken } })).status === 200, "sign out");
check((await auth("POST", "/token", { body: { refreshToken: ada.data.refreshToken } })).status === 401, "signed-out refresh token stops working");

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
