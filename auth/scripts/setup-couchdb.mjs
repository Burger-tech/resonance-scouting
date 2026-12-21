#!/usr/bin/env node
// Prepares a CouchDB server for the auth Worker. Safe to run repeatedly.
//
//   COUCHDB_URL=https://db.example.org COUCHDB_ADMIN_USER=admin \
//   COUCHDB_ADMIN_PASSWORD=... JWT_SECRET=<base64> \
//   [DASHBOARD_ORIGINS=https://scout.example.org] node scripts/setup-couchdb.mjs
//
// It turns on JWT authentication (so CouchDB accepts the Worker's tokens),
// creates the resonance_auth database, locks it and _users to admins, adds indexes,
// makes sure the dashboard origins pass CORS, and then checks that a token
// signed with JWT_SECRET is accepted.
import { createHmac } from "node:crypto";

const env = process.env;
for (const k of ["COUCHDB_URL", "COUCHDB_ADMIN_USER", "COUCHDB_ADMIN_PASSWORD", "JWT_SECRET"]) {
  if (!env[k]) {
    console.error(`Missing ${k}.`);
    process.exit(2);
  }
}
const base = env.COUCHDB_URL.replace(/\/+$/, "");
const appDb = env.APP_DB || "resonance_auth";
const auth = `Basic ${Buffer.from(`${env.COUCHDB_ADMIN_USER}:${env.COUCHDB_ADMIN_PASSWORD}`).toString("base64")}`;

async function couch(method, path, body, headers = { Authorization: auth }) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, ok: res.ok, data };
}

function must(r, what) {
  if (!r.ok) {
    console.error(`✗ ${what}: HTTP ${r.status} ${JSON.stringify(r.data)}`);
    process.exit(1);
  }
  return r.data;
}

const session = must(await couch("GET", "/_session"), "sign in as admin");
if (!session.userCtx?.roles?.includes("_admin")) {
  console.error(`✗ ${env.COUCHDB_ADMIN_USER} isn't a CouchDB server admin.`);
  process.exit(1);
}
console.log(`✓ Signed in to ${base} as ${session.userCtx.name}`);

const nodes = must(await couch("GET", "/_membership"), "list nodes").all_nodes;
const secret = env.JWT_SECRET.trim();
const settings = [
  ["chttpd", "authentication_handlers",
    "{chttpd_auth, cookie_authentication_handler}, {chttpd_auth, jwt_authentication_handler}, {chttpd_auth, default_authentication_handler}"],
  ["jwt_auth", "required_claims", "exp"],
  ["jwt_keys", "hmac:_default", secret],
  ["chttpd", "enable_cors", "true"],
  // The Worker limits wrong passwords per caller (api.ts). CouchDB's own lockout counts per account
  // only, and every sign-in reaches it from Cloudflare's addresses, so at its default a stranger
  // guessing could lock the owner out. Keep it as a far-off backstop.
  ["chttpd_auth_lockout", "threshold", "100"],
];
for (const node of nodes) {
  for (const [section, key, value] of settings) {
    must(await couch("PUT", `/_node/${encodeURIComponent(node)}/_config/${section}/${encodeURIComponent(key)}`, value), `set ${section}/${key} on ${node}`);
  }
  if (env.DASHBOARD_ORIGINS) {
    const current = await couch("GET", `/_node/${encodeURIComponent(node)}/_config/cors/origins`);
    const have = current.ok && typeof current.data === "string" ? current.data.split(",").map((s) => s.trim()).filter(Boolean) : [];
    if (!have.includes("*")) {
      const want = [...new Set([...have, ...env.DASHBOARD_ORIGINS.split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean)])];
      must(await couch("PUT", `/_node/${encodeURIComponent(node)}/_config/cors/origins`, want.join(",")), `set CORS origins on ${node}`);
    }
  }
}
console.log(`✓ JWT authentication and CORS configured on ${nodes.length} node(s)`);

// CouchDB reads [chttpd] authentication_handlers at startup, so the JWT
// handler only becomes active after a restart. Restart once, only if needed.
const handlers = async () => (await couch("GET", "/_session")).data?.info?.authentication_handlers ?? [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!(await handlers()).includes("jwt")) {
  console.log("… restarting CouchDB to turn on JWT authentication");
  for (const node of nodes) {
    await couch("POST", `/_node/${encodeURIComponent(node)}/_restart`).catch(() => {});
  }
  await sleep(3000);
  let active = false;
  for (let i = 0; i < 60 && !active; i++) {
    try {
      active = (await handlers()).includes("jwt");
    } catch {
      /* still restarting */
    }
    if (!active) await sleep(1000);
  }
  if (!active) {
    console.error("✗ JWT authentication still isn't active. Restart CouchDB yourself, then run this again.");
    process.exit(1);
  }
  console.log("✓ CouchDB restarted with JWT authentication on");
}

for (const db of ["_users", "_replicator", appDb]) {
  const r = await couch("PUT", `/${db}`);
  if (r.status !== 412) must(r, `create ${db}`);
}
// Accounts are created by the auth service (as admin), so nobody else needs to
// write to _users. If anonymous visitors can still create CouchDB users there,
// lock it (CouchDB only allows that with users_db_security_editable on).
const probeName = `resonance-signup-probe-${Date.now().toString(36)}`;
const probeId = `org.couchdb.user:${probeName}`;
const probe = await couch("PUT", `/_users/${encodeURIComponent(probeId)}`, { name: probeName, type: "user", roles: [], password: crypto.randomUUID() }, {});
if (probe.ok) {
  const doc = must(await couch("GET", `/_users/${encodeURIComponent(probeId)}`), "read sign-up probe");
  must(await couch("DELETE", `/_users/${encodeURIComponent(probeId)}?rev=${encodeURIComponent(doc._rev)}`), "remove sign-up probe");
  for (const node of nodes) {
    must(await couch("PUT", `/_node/${encodeURIComponent(node)}/_config/couchdb/users_db_security_editable`, "true"), `allow locking _users on ${node}`);
  }
  must(
    await couch("PUT", "/_users/_security", {
      admins: { names: [], roles: [] },
      members: { names: [], roles: ["_admin"] },
    }),
    "lock _users",
  );
  console.log("✓ _users locked: anonymous visitors can no longer create CouchDB accounts");
} else {
  console.log(`✓ _users already closed to anonymous sign-ups (HTTP ${probe.status})`);
}
must(
  await couch("PUT", `/${appDb}/_security`, {
    admins: { names: [], roles: [] },
    members: { names: [], roles: ["_admin"] },
  }),
  `lock ${appDb}`,
);
for (const [name, fields] of [
  ["user-team", ["type", "team"]],
  ["user-request", ["type", "request.team"]],
]) {
  must(await couch("POST", `/${appDb}/_index`, { index: { fields }, name, ddoc: name, type: "json" }), `index ${name}`);
}
console.log(`✓ ${appDb} ready (admins only, indexed)`);

// Prove CouchDB accepts tokens signed with this secret and reads their roles.
const b64url = (b) => Buffer.from(b).toString("base64url");
const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
const body = b64url(JSON.stringify({ sub: "resonance-setup-check", "_couchdb.roles": ["resonance-check"], exp: Math.floor(Date.now() / 1000) + 60 }));
const sig = createHmac("sha256", Buffer.from(secret, "base64")).update(`${head}.${body}`).digest("base64url");
const check = must(await couch("GET", "/_session", undefined, { Authorization: `Bearer ${head}.${body}.${sig}` }), "JWT check");
if (check.userCtx?.name !== "resonance-setup-check" || !check.userCtx.roles?.includes("resonance-check")) {
  console.error(`✗ CouchDB didn't accept the test token: ${JSON.stringify(check)}`);
  process.exit(1);
}
console.log("✓ CouchDB accepts tokens signed with JWT_SECRET");
