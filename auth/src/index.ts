import * as api from "./api";
import type { Env } from "./env";
import { corsHeaders, HttpError, json } from "./http";

type Route = [method: string, pattern: string, handler: api.Handler];

const routes: Route[] = [
  ["GET", "/config", api.config],
  ["POST", "/signup", api.signup],
  ["POST", "/login", api.login],
  ["POST", "/token", api.token],
  ["POST", "/logout", api.logout],
  ["GET", "/oauth/:provider/start", api.oauthStart],
  ["GET", "/oauth/:provider/callback", api.oauthCallback],
  ["POST", "/oauth/exchange", api.oauthExchange],
  ["POST", "/oauth/claim", api.oauthClaim],
  ["GET", "/me", api.getMe],
  ["PATCH", "/me", api.patchMe],
  ["POST", "/me/password", api.changePassword],
  ["DELETE", "/me/request", api.cancelRequest],
  ["POST", "/teams", api.createTeam],
  ["GET", "/teams/:team", api.teamInfo],
  ["PATCH", "/teams/:team", api.renameTeam],
  ["DELETE", "/teams/:team", api.deleteTeam],
  ["POST", "/teams/:team/requests", api.requestJoin],
  ["POST", "/teams/:team/requests/:uid/approve", api.approve],
  ["DELETE", "/teams/:team/requests/:uid", api.deny],
  ["GET", "/teams/:team/members", api.members],
  ["PATCH", "/teams/:team/members/:uid", api.setRole],
  ["DELETE", "/teams/:team/members/:uid", api.removeMember],
  ["GET", "/teams/:team/sync", api.getSync],
  ["POST", "/teams/:team/sync", api.resetSync],
  ["GET", "/teams/:team/agents", api.listAgents],
  ["POST", "/teams/:team/agents", api.createAgent],
  ["DELETE", "/teams/:team/agents/:id", api.deleteAgent],
  ["POST", "/teams/:team/runners/:runner/command", api.runnerCommand],
  ["POST", "/agent/token", api.agentToken],
];

function match(pattern: string, path: string): Record<string, string> | null {
  const want = pattern.split("/");
  const got = path.replace(/\/+$/, "").split("/");
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    if (want[i]!.startsWith(":")) {
      if (!got[i]) return null;
      params[want[i]!.slice(1)] = decodeURIComponent(got[i]!);
    } else if (want[i] !== got[i]) return null;
  }
  return params;
}

async function route(req: Request, env: Env): Promise<Response> {
  const path = new URL(req.url).pathname;
  if (path === "/" && req.method === "GET") return json({ service: "resonance-scouting-auth", ok: true });
  let pathMatched = false;
  for (const [method, pattern, handler] of routes) {
    const params = match(pattern, path);
    if (!params) continue;
    pathMatched = true;
    if (method === req.method) return handler(api.context(req, env, params));
  }
  throw pathMatched ? new HttpError(405, "Method not allowed.", "method_not_allowed") : new HttpError(404, "Not found.", "not_found");
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    let res: Response;
    try {
      res = await route(req, env);
    } catch (e) {
      if (e instanceof HttpError) {
        res = json({ error: e.code, message: e.message }, e.status);
      } else {
        console.error(e);
        res = json({ error: "internal", message: "Something went wrong on our side." }, 500);
      }
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
} satisfies ExportedHandler<Env>;
