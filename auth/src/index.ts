import * as api from "./api";
import * as cloud from "./cloud";
import * as aikey from "./aikey";
import * as invites from "./invites";
import * as tba from "./tba";
import * as alerts from "./alerts";
import * as discord from "./discord";
import { sweepScoutingAlerts } from "./scouting";
import type { Env } from "./env";
import { Store } from "./store";
import { corsHeaders, HttpError, json } from "./http";

type Route = [method: string, pattern: string, handler: api.Handler];

const routes: Route[] = [
  ["GET", "/config", cloud.config],
  ["POST", "/signup", api.signup],
  ["POST", "/login", api.login],
  ["POST", "/token", api.token],
  ["POST", "/logout", api.logout],
  ["POST", "/password/forgot", api.forgotPassword],
  ["POST", "/password/reset", api.resetPassword],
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
  ["GET", "/teams/:team/invites", invites.list],
  ["POST", "/teams/:team/invites", invites.create],
  ["POST", "/teams/:team/invites/:id/resend", invites.resend],
  ["DELETE", "/teams/:team/invites/:id", invites.revoke],
  ["GET", "/invites/:token", invites.preview],
  ["POST", "/invites/:token/accept", invites.accept],
  ["GET", "/teams/:team/sync", api.getSync],
  ["POST", "/teams/:team/sync", api.resetSync],
  ["GET", "/teams/:team/agents", api.listAgents],
  ["POST", "/teams/:team/agents", api.createAgent],
  ["DELETE", "/teams/:team/agents/:id", api.deleteAgent],
  ["POST", "/teams/:team/insights", cloud.setInsights],
  ["GET", "/teams/:team/gpu-keys", cloud.getGpuKeys],
  ["PATCH", "/teams/:team/gpu-keys", cloud.putGpuKeys],
  ["GET", "/teams/:team/ai-key", aikey.getAiKey],
  ["PUT", "/teams/:team/ai-key", aikey.putAiKey],
  ["DELETE", "/teams/:team/ai-key", aikey.deleteAiKey],
  ["GET", "/teams/:team/gpu-options", cloud.getGpuOptions],
  ["GET", "/teams/:team/tba", tba.tbaProxy],
  ["GET", "/teams/:team/alerts", alerts.getAlertSettings],
  ["PATCH", "/teams/:team/alerts", alerts.patchAlertSettings],
  ["POST", "/teams/:team/alerts/test", alerts.testAlerts],
  ["PUT", "/teams/:team/alerts/slack", alerts.putSlack],
  ["DELETE", "/teams/:team/alerts/slack", alerts.deleteSlack],
  ["POST", "/teams/:team/alerts/discord", discord.discordInstall],
  ["DELETE", "/teams/:team/alerts/discord", discord.discordUnlink],
  ["GET", "/discord/callback", discord.discordCallback],
  ["POST", "/discord/interactions", discord.discordInteractions],
  // Before the general runner route: "cloud" is the hosted runner.
  ["POST", "/teams/:team/runners/cloud/command", cloud.cloudCommand],
  ["POST", "/teams/:team/runners/:runner/command", api.runnerCommand],
  ["POST", "/agent/token", api.agentToken],
  ["POST", "/service/heartbeat", cloud.serviceHeartbeat],
  ["GET", "/service/teams/:team/keys", cloud.serviceKeys],
  ["GET", "/service/teams/:team/ai-key", aikey.serviceAiKey],
  ["POST", "/service/teams/:team/token", cloud.serviceToken],
  ["POST", "/service/teams/:team/run", cloud.serviceRun],
];

function match(pattern: string, path: string): Record<string, string> | null {
  const want = pattern.split("/");
  const got = path.replace(/\/+$/, "").split("/");
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    if (want[i]!.startsWith(":")) {
      if (!got[i]) return null;
      try {
        params[want[i]!.slice(1)] = decodeURIComponent(got[i]!);
      } catch {
        throw new HttpError(400, "That address is badly escaped.", "bad_request");
      }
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

  /** Every 10 minutes (wrangler.toml): the cloud GPU failsafe, scouting alerts, agent guards, and expired sign-ins, resets and throttles. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(cloud.sweepCloudRuns(env).then(
      () => {},
      (e) => console.error("cloud sweep failed", e),
    ));
    ctx.waitUntil(sweepScoutingAlerts(env).then(
      () => {},
      (e) => console.error("scouting alerts sweep failed", e),
    ));
    ctx.waitUntil(api.sweepAgentGuards(env).then(
      () => {},
      (e) => console.error("agent guard sweep failed", e),
    ));
    ctx.waitUntil(new Store(env).sweepExpiredSignIns().then(
      () => {},
      (e) => console.error("sign-in sweep failed", e),
    ));
  },
} satisfies ExportedHandler<Env>;
