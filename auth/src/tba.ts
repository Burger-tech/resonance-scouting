/**
 * The Blue Alliance for the dashboard, with the team's own key.
 *
 * An admin saves the team's TBA read key once (Settings, with the cloud GPU
 * keys; it's sealed and never shown again). Any member's dashboard can then
 * read official match results, rankings and OPRs through here without seeing
 * the key. Only a few read-only paths are passed through.
 */
import { parseTeam, requireMember, requireUser, type Handler } from "./api";
import { teamTbaKey } from "./cloud";
import { HttpError } from "./http";

export const TBA_API = "https://www.thebluealliance.com/api/v3/";

/** `event/<key>/<what>` for the few things the dashboard reads, and a season's event list. */
const ALLOWED = /^(event\/20\d\d[a-z0-9]{2,16}\/(matches|matches\/simple|teams\/simple|oprs|coprs|rankings)|events\/20\d\d\/simple)$/;

/** Results change during an event; a short cache keeps a busy stands from spending the team's TBA quota. */
const CACHE_S = 60;

export const tbaProxy: Handler = async (ctx) => {
  const user = await requireUser(ctx);
  const n = parseTeam(ctx.params.team);
  requireMember(user, n);
  const path = (ctx.url.searchParams.get("path") ?? "").replace(/^\/+/, "").toLowerCase();
  if (!ALLOWED.test(path)) throw new HttpError(400, "The dashboard can't read that from The Blue Alliance.", "bad_request");
  const key = await teamTbaKey(ctx.env, ctx.store, n);
  if (!key) {
    throw new HttpError(409, "Your team hasn't saved a Blue Alliance key yet. An admin can add one in Settings.", "tba_key_missing");
  }
  let res: Response;
  try {
    res = await fetch(TBA_API + path, {
      headers: { "X-TBA-Auth-Key": key, "User-Agent": "resonance-scouting-auth" },
      // Same event, same public data whichever team asks; errors (a bad key) aren't cached.
      cf: { cacheTtlByStatus: { "200-299": CACHE_S, "300-599": 0 }, cacheEverything: true },
    } as RequestInit);
  } catch {
    throw new HttpError(502, "The Blue Alliance didn't answer. Try again in a minute.", "upstream");
  }
  if (res.status === 401 || res.status === 403) {
    throw new HttpError(409, "The Blue Alliance no longer accepts the team's key. An admin can save a new one in Settings.", "tba_key_missing");
  }
  if (res.status === 404) throw new HttpError(404, "The Blue Alliance doesn't know that event.", "not_found");
  if (!res.ok) throw new HttpError(502, `The Blue Alliance answered ${res.status}. Try again in a minute.`, "upstream");
  return new Response(await res.text(), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": `private, max-age=${CACHE_S}` },
  });
};
