# Resonance Scouting: auth service

Sign-in and team membership for the public dashboard
(https://scout.chatfieldrobotics.org). It's a Cloudflare Worker at
**https://auth.chatfieldrobotics.org**. It holds no data of its own: accounts,
teams, join requests and sessions all live in CouchDB.

## How it works

- **Accounts:** one per person, signed in with Google, GitHub or email +
  password. Email passwords are stored and hashed by CouchDB in `_users`
  (the Worker checks them with `POST /_session`). Profiles, logins, teams,
  join requests and sessions are documents in the `resonance_auth` database,
  which only CouchDB admins can open.
- **Teams:** the first person from a team registers it (number + name) and
  becomes its admin. Later people ask to join, and an admin approves or denies
  them. Admins can promote/demote, remove members and rename the team. A team
  always keeps at least one admin, and a sole admin can delete the team
  (including its data).
- **Data access:** each team gets a database `team-<n>` whose `_security`
  admits only the CouchDB role `team-<n>`. After sign-in the dashboard gets
  a 30-day refresh token plus 15-minute access tokens: HS256 JWTs with
  `sub` = account id and `_couchdb.roles` = `["team-<n>"]`. CouchDB verifies
  them itself (`jwt_authentication_handler`, shared key in `[jwt_keys]`), so
  the dashboard reads its team's database directly. Membership changes take
  effect at the next token refresh (at most 15 minutes).
- **Tablets:** admins create a per-team CouchDB user `team-<n>-sync` (role
  `team-<n>`) whose password is shown once and can be reset.
- **Agent keys:** admins make keys for the Parallax agent
  (`rsa_<id>_<secret>`, shown once, up to 10 per team; only a hash is stored).
  The agent trades its key at `POST /agent/token` for a 15-minute token with
  the roles `team-<n>` and `resonance-agent`. The first key installs
  `_design/agent-guard` in the team database: a `validate_doc_update` that lets
  `resonance-agent` tokens write only `ai-*` and `gpu-*` documents, so a key
  left on a rented GPU can't touch people's reports or the team's settings.
  The Worker test-writes with a member token right after installing it, and
  takes the guard out again (and refuses the key) if that write fails.
  Revoking a key stops the agent at its next token refresh.
- **Parallax runners:** a runner (`agent/parallax_runner.py`) rents RunPod
  GPUs when someone presses Start on the GPU page, so its controls
  (`runner-<name>`) are written only by this Worker, for team admins
  (`POST /teams/:n/runners/:runner/command`). The guard refuses `runner-*`
  writes from everyone but the server admin. Version 2 of the guard adds that
  rule; a team's guard is brought up to date when a key is made, when an agent
  signs in, and before each command.
- **Cloud GPUs:** on the hosted site a team admin saves the team's RunPod,
  Hugging Face, The Blue Alliance and (optionally) Jev keys
  (`PATCH /teams/:n/gpu-keys`). Each is checked with its service first, then
  sealed with AES-GCM under `GPU_KEYS_SECRET` (bound to the team and key name)
  and never returned; the dashboard only sees which ones are set. Start and
  Stop (`POST /teams/:n/runners/cloud/command`) go to the cloud runner
  (`agent/cloud_runner.py`), which signs in with `RUNNER_SERVICE_TOKEN` and
  polls `/service/heartbeat`. It gets a team's keys, and a 15-minute
  database token for AI results and GPU status, only while that team has a
  run. A cron job every 10 minutes is the failsafe: if the runner has been
  quiet for 30 minutes during a run, or a run is 3 hours past its limit, the
  Worker terminates the team's pods itself with the team's RunPod key. Stop
  while the runner is offline does the same.
- **Invites:** a team admin invites someone by email address. The invite is a
  one-time link (`#/invite/rsi_<id>_<secret>`; only a hash of the secret is
  kept) that expires after 7 days; whoever opens it and signs in joins as a
  member with no join request, since an admin asked them. Sending it again
  makes a new link and the old one stops working. With `RESEND_API_KEY` set the
  Worker emails it through [Resend](https://resend.com) from `INVITE_FROM`
  (`invite@scout.chatfieldrobotics.org`), at most 20 emails per team per day;
  without it, or when an email can't go, the admin gets the link to send
  themselves.
- **OAuth:** `/oauth/<provider>/start` redirects to Google/GitHub with a
  signed, expiring `state` tied to a cookie. The callback sends the browser
  back to the dashboard with a one-time code (`#/auth/callback?code=…`,
  valid 2 minutes), which the dashboard trades for a session at
  `POST /oauth/exchange`. Accounts are matched by provider id, never by email,
  so one person signing in with Google and GitHub gets two separate accounts.
- **Tablet app sign-in:** the Android app opens
  `/oauth/<provider>/start?return=org.chatfieldrobotics.scouting://auth&challenge=…`
  in a Custom Tab. That return address is the only non-dashboard one allowed,
  and it requires a PKCE challenge (S256 of a random verifier the app keeps).
  The callback shows a small page that opens the app with the one-time code,
  and `POST /oauth/exchange` only accepts that code together with the matching
  `verifier`, so another app that catches the redirect can't use it. A wrong
  verifier burns the code and the claim below. Some browsers won't open the app
  from that page, so the app also collects the sign-in with `POST /oauth/claim
  {verifier}`: every few seconds while the browser is open, and when the person
  switches back. It spends the link code but works again with the same verifier
  for 10 minutes, so an answer lost on the way to the tablet (after either call)
  doesn't strand the sign-in; the cron clears claims and codes nobody collected. If the browser part
  fails (cancelled, provider error), the claim answers 400 `sign_in_failed`
  with the reason instead of `pending`, so the app doesn't wait forever. App
  sign-ins skip the state cookie check: the PKCE verifier, which never leaves
  the app, already ties the result to the device that started it, and the
  browser an app opens doesn't always keep the cookie.

## API

| | |
| --- | --- |
| `GET /config` | Which providers are configured, and whether the cloud runner is online and its limits |
| `POST /signup` `{name, email, password}` | Email account → session |
| `POST /login` `{email, password}` | → session |
| `POST /token` `{refreshToken}` | New access token + profile |
| `POST /logout` `{refreshToken}` | Ends the session |
| `GET /oauth/:provider/start?return=<dashboard URL>` | Starts Google/GitHub sign-in (the app adds `&challenge=<PKCE S256>`) |
| `POST /oauth/exchange` `{code, verifier?}` | One-time code → session (`verifier` required for app sign-ins) |
| `POST /oauth/claim` `{verifier}` | App sign-in → session without the link back (404 `pending` until the browser part is done; 400 `sign_in_failed` with the reason if it failed) |
| `GET /me`, `PATCH /me` `{name}`, `POST /me/password` | Profile |
| `GET /teams/:n` | Public: is this team registered, and its name |
| `POST /teams` `{number, name}` | Register a team, become its admin |
| `PATCH /teams/:n` `{name}`, `DELETE /teams/:n` | Rename / delete (admin) |
| `POST /teams/:n/requests`, `DELETE /me/request` | Ask to join / cancel |
| `GET /teams/:n/members` | Roster (+ pending requests for admins) |
| `POST /teams/:n/requests/:id/approve`, `DELETE /teams/:n/requests/:id` | Approve / deny (admin) |
| `PATCH /teams/:n/members/:id` `{role}`, `DELETE /teams/:n/members/:id` | Change role / remove (admin) or leave (self) |
| `GET`/`POST /teams/:n/invites` `{email}` | Waiting invites, and whether email is on / invite someone (or send their invite again): returns the link and whether it was emailed (admin) |
| `POST /teams/:n/invites/:id/resend`, `DELETE /teams/:n/invites/:id` | Send again with a new link / revoke (admin) |
| `GET /invites/:token` | Public: the team and who sent an invite link |
| `POST /invites/:token/accept` | Join the invite's team (signed in, not on a team) → new session |
| `GET`/`POST /teams/:n/sync` | Tablet login details / create or reset its password (admin) |
| `GET`/`POST /teams/:n/agents` `{name}`, `DELETE /teams/:n/agents/:id` | List, create (the key is returned once) or revoke Parallax agent keys (admin) |
| `POST /agent/token` `{key}` | Agent key → 15-minute token, CouchDB URL and database |
| `POST /teams/:n/runners/:runner/command` `{action: "start", event, gpu?, count, hours}` or `{action: "stop"}` | Start or stop a Parallax runner that has reported in (admin) |
| `GET /teams/:n/gpu-keys`, `PATCH /teams/:n/gpu-keys` `{runpod?, hf?, tba?, jev?}` | Which cloud GPU keys are set / check and save them (a string sets, `null` removes) (admin) |
| `POST /teams/:n/runners/cloud/command` | Start or stop the team's cloud GPUs, same body as above (admin) |
| `POST /service/heartbeat`, `GET /service/teams/:n/keys`, `POST /service/teams/:n/token`, `POST /service/teams/:n/run` | The cloud runner only (`Authorization: Bearer <RUNNER_SERVICE_TOKEN>`) |

Authenticated calls use `Authorization: Bearer <access token>`. Errors are
`{ "error": "<code>", "message": "<for people>" }`.

## Setting up the public instance

`.github/workflows/auth-ci.yml` does everything on each push to `main` once
these **repository secrets** exist (until then the deploy job is skipped with a
warning):

| Secret | What |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | API token from the "Edit Cloudflare Workers" template, with the `chatfieldrobotics.org` zone included (it adds the `auth.` custom domain) |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account id |
| `COUCHDB_ADMIN_USER`, `COUCHDB_ADMIN_PASSWORD` | A server admin on https://db.burgernet.work |
| `JWT_SECRET` | 32 random bytes, base64 (`openssl rand -base64 32`). Shared by the Worker and CouchDB |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional. Google Cloud → APIs & Services → Credentials → OAuth client (Web). Redirect URI `https://auth.chatfieldrobotics.org/oauth/google/callback` |
| `OAUTH_GITHUB_CLIENT_ID`, `OAUTH_GITHUB_CLIENT_SECRET` | Optional. GitHub → Settings → Developer settings → OAuth Apps. Callback URL `https://auth.chatfieldrobotics.org/oauth/github/callback`. (GitHub doesn't allow secret names starting with `GITHUB_`.) |
| `GPU_KEYS_SECRET` | Optional, for cloud GPUs. 32 random bytes, base64. Encrypts teams' GPU keys; changing it makes every team enter them again |
| `RESEND_API_KEY` | Optional, for invite emails. A [Resend](https://resend.com) API key with sending access, for a domain verified in Resend that holds `INVITE_FROM` (set in `wrangler.toml`). Without it, invites are links admins copy |
| `RUNNER_SERVICE_TOKEN` | Optional, for cloud GPUs. A long random string, also given to the [cloud runner](../agent/README.md#running-the-cloud-runner-site-operators) |

The deploy job:

1. runs `scripts/setup-couchdb.mjs`, which turns on JWT auth in CouchDB with
   `JWT_SECRET`, creates and locks `resonance_auth`, closes `_users` to
   anonymous sign-ups if it's open (turning on
   `users_db_security_editable` to do so), adds the dashboard origin to
   CORS, and checks that CouchDB accepts a test token. The first run restarts
   CouchDB once (a few seconds), because it only loads authentication
   handlers at startup;
2. deploys the Worker with its secrets (`wrangler deploy --secrets-file`);
3. checks that https://auth.chatfieldrobotics.org/config answers.

A sign-in button appears only for providers whose id and secret are both set.
Cloud GPUs show up in the dashboard once `GPU_KEYS_SECRET` and
`RUNNER_SERVICE_TOKEN` are both set.

## Development

```sh
npm install
npm test            # unit tests against an in-memory CouchDB
npm run typecheck
```

To run it for real: start a CouchDB (e.g. `web/dev/docker-compose.yml`), copy
`.dev.vars.example` to `.dev.vars` and fill it in, run
`node scripts/setup-couchdb.mjs` with the same values, then `npm run dev`
(http://localhost:8787). `scripts/e2e.mjs` walks the whole flow against a
running Worker and CouchDB. CI runs it in the `e2e` job.
