# Resonance Scouting — web dashboard

The stands dashboard. It pulls the match reports the tablets sync into
CouchDB and shows them in Chatfield Robotics' colors: Overview, Scout, Teams
(rankings + per-team detail), Matches, Pit, Events, Strategy, AI, Settings. The Scout page
lets anyone on the team report a match from a laptop or phone, into the same
database as the tablets.

The list updates live: after the first load it follows CouchDB's `_changes`
feed with long-polling, so a tablet sync shows up within a second or two.

## Using it

- **Overview**: event progress, your next match with both alliances, your
  team's standing and matches, a to-do list, the top teams, a chart of teams
  against their EPA, the best at each thing, and the latest reports, robot
  problems and scouts. New reports pop a toast and highlight briefly. The
  schedule and The Blue Alliance's results are joined in `src/lib/games.ts`
  (Strategy's match plan uses it too); the to-do list, leaders and trend line
  are in `src/lib/overview.ts`.
- **Teams**: sortable rankings (rank, auto, teleop, composite, consistency,
  flags) with filters. A team page (`src/pages/Team.tsx`) is a
  profile card beside strips that place the team among all the others
  (`src/lib/standing.ts`), then every report, newest first, and what Parallax
  saw; `[` / `]` step through the rankings.
- **Scout**: report a match from the browser. On the left, step to a match and
  pick one of its six robots, which show who has already scouted them; *Always
  scout Blue 2* keeps that seat for every match. On the right, 1–5 auto and
  teleop ratings, robot status and notes. `Ctrl Enter` / `⌘ Enter` saves.
  Reports that
  can't upload (offline, signed out) wait in this browser and retry every 20
  seconds and when the connection returns. "Scout" buttons on team and match
  pages open it prefilled.
- **Matches**: the event as a schedule by the hour, coming up and played, with
  filters for your own, missing reports and robot problems. A match's page puts
  its six robots side by side, then their paths on the field and scouts' notes.
- **Pit**: the event's teams as a checklist (from Parallax's roster, or the
  match schedule and reports). Teams in your next match come first, then the
  rest to visit by number, then the visited ones with what was found. A team's
  form takes drivetrain, weight, auto starts and routines, scoring, endgame,
  notes and a photo, beside what's already known about the team. It can start
  from the last visit, and after saving it offers the next team to visit. Pit
  reports go through the same retrying outbox as match reports.
- **Events**: every event in a list beside the one in view, with its schedule and
  roster from The Blue Alliance; coverage by match and seat, and tablet readiness;
  scout shifts and custom questions;
  scouting accuracy; report corrections and removal, CSV export and QR or file transfer;
  a practice mode and offline copies.
- **Strategy**: the pick list in groups with adjustable weights, a live view of
  it for alliance selection, a match briefing with
  robot paths, team comparison and the AI's suggested partners.
- **AI**: what Parallax is analysing now and how far along the event is, with a
  frame per match (`src/lib/videos.ts` works out each one's state across every
  GPU). Below it, one panel per GPU machine running the
  [Resonance agent](../agent/README.md): online status and running cost; GPU
  load, memory, temperature and power, CPU, memory and disk as gauges; and
  30-minute charts, folded away. A
  [Parallax runner](../agent/README.md#runner-runpod-gpus-from-the-ai-page)
  comes first, with **Start** (event key, GPU type, how many, how
  long) and **Stop**, the GPUs it rented with their cost, and Parallax's
  output; each rented GPU then shows up as its own machine until it's given
  back. On the hosted site only team admins can press Start or Stop. The
  hosted site also has **Cloud GPUs** at the top: once an admin has saved the
  team's keys in Settings → AI insights → RunPod, Start rents GPUs on the team's own
  RunPod account with no computer of the team's needed (see
  [Cloud GPUs](../agent/README.md#cloud-gpus-hosted-site)).
- **AI results**: when Parallax results arrive, the team board gets a
  *People* / *AI* toggle (AI first when the team's match scouting is set to
  AI), and team pages add AI match stats, auto routine paths and match-by-match
  AI numbers. Overview adds Parallax's progress and cycle numbers, and in AI
  mode ranks teams by them.
- **Match scouting**: Settings sets whether people, AI or both scout matches.
  The tablets follow it. On the hosted site Settings also holds
  the Parallax agent keys (only when GPUs is set to the team's own computer)
  and, for admins, the team's cloud GPU keys (checked
  when saved, never shown again).
- **Official numbers**: Teams, team pages and Strategy show Statbotics EPA
  (`src/lib/statbotics.ts`, keyless, straight from the browser) and The Blue
  Alliance's OPR and rank (`src/lib/tba.ts`). Events → Accuracy compares
  scouted alliances with TBA's official scores (`src/lib/accuracy.ts`).
  Hosted, TBA goes through the auth service with the team's saved key
  (`GET /teams/<n>/tba?path=…`); self-hosted, the browser calls TBA with a read
  key kept in localStorage. Both are cached in memory and localStorage
  (`src/lib/cache.ts`: 10 minutes for Statbotics, 3 for TBA) and fail quietly.
- **Search**: `Ctrl K` / `⌘K` or `/` jumps to any team, match or page.

The layout is built for a laptop or projector in the stands; on phones it
switches to a bottom tab bar with Scout in the middle (Pit when the team is set
to *AI does matches*, which hides Scout from both menus).

## Docs library

`<dashboard>/docs/` is the user guide, built from the Markdown in
[`../docs`](../docs) by a Vite plugin (`plugins/docs.ts`): one static page per
file, with a sidebar, an "on this page" list and search, in the dashboard's
colors. `docs/SUMMARY.md` sets the order and groups; every page must be in it.

- "On this page" lists `##` sections with their `###` subsections (the section
  being read opens). Where the side column doesn't fit it folds up under the
  page's first paragraph, so write that paragraph as the page's summary.
- On phones, table rows show as cards with each cell labelled by its column
  (two-column tables, a name and what it means, skip the labels).
- Code blocks get a Copy button (it also works over a self-hosted server's
  plain http). Search opens with `/` or `Ctrl K` / `⌘K`, as on the dashboard.
- Printing leaves out the navigation and prints in black on white.

- Link pages as `tablets.md` or `tablets.md#syncing`, and the dashboard as
  `https://scout.chatfieldrobotics.org/#/settings`. Both become relative links,
  so the copy on a self-hosted server links to itself, and the Markdown still
  works on GitHub. Other relative links (`../agent/README.md`) go to GitHub.
- GitHub's `> [!TIP]` / `> [!NOTE]` / `> [!WARNING]` alerts become callouts.
- A link to a missing page or heading fails the build (and `npm test`).
- `npm run dev` serves the docs at `/docs/`, re-rendered on every reload.

The dashboard links to it from the sidebar (**Docs**), the Settings page, the
search palette, the setup guide and the sign-in pages.

## Run it

```sh
cd web
npm install
npm run dev        # http://localhost:5173
```

Open **Settings → Database**, enter the CouchDB URL and database, and hit *Save & connect*.
A fresh local install without a server URL opens with labeled demo data.
Use **Connect database** to set up a server or **Settings → Database → Exit demo** to clear
the sample view. You can return to it with **Load demo**.

`npm run build` writes a static site to `dist/`. Any static file server works
(`npm run preview`, nginx, `python -m http.server`). Serve it over plain
`http` on the stands network: a browser won't let an `https` page call an
`http` CouchDB server.

Optional build-time defaults live in `.env` (see `.env.example`).

## Modes

One build, two modes, picked at runtime by an optional `config.json` next to
`index.html` (falls back to `VITE_MODE`, default `local`):

- **hosted** (the public site): people sign in and join their team. See below.
- **local** (dev server and [`selfhost/`](../selfhost)): no accounts; the
  dashboard reads one database configured in Settings or `config.json`.

```json
{ "mode": "hosted", "couchUrl": "https://db.burgernet.work", "authUrl": "https://auth.chatfieldrobotics.org" }
{ "mode": "local", "couchUrl": "/couchdb", "db": "scouting", "teamNumber": "9068" }
```

## Public instance and accounts

Every push to `main` that touches `web/` or `selfhost/` deploys to GitHub
Pages at **https://scout.chatfieldrobotics.org** (see
`.github/workflows/web-ci.yml`), in hosted mode against `https://db.burgernet.work`.

Sign-in goes through the auth service in [`../auth`](../auth) at
`https://auth.chatfieldrobotics.org`; everything it stores lives in CouchDB.

- Everyone has their own account: **Google**, **GitHub**, or **email and
  password**.
- After signing up, people find their team by number. The **first person from a
  team registers it** (number + name) and becomes its admin. Everyone after
  that **asks to join**, and an admin approves them in Settings → Members.
- **Inviting people:** Settings → Invite teammates has the sign-up link for
  anyone to share and, for admins, invites by email. An invite link
  (`#/invite/<token>`) works once for 7 days: the person signs in or signs up
  (the link is remembered through Google/GitHub sign-in) and joins with one
  click, no approval needed. When the site can't email, the admin copies the
  link instead.
- Registering a team opens the **setup guide** (`#/setup`): how the team
  scouts matches, getting the tablets connected (the app's download link and
  the tablet login), inviting teammates and approving them as they ask, and,
  for AI scouting, the cloud GPU keys. Every step saves as it goes and can be
  skipped. Until an admin finishes or dismisses it, a new team's Overview
  offers it again; Settings → Setup guide reopens it any time.
- `<dashboard>/app` (`public/app/`) is a short link for tablets: it points
  straight at the newest APK in this repo's GitHub Releases.
- Each team gets a private CouchDB database, `team-<number>`, that only its
  members can open. The dashboard reads it directly with short-lived tokens
  (JWTs) that CouchDB verifies itself, refreshed in the background.
- Tablets sync with a per-team **tablet login** (`team-<number>-sync`) that
  admins create or reset in Settings → Tablets.

`config.json` for the public site:

```json
{ "mode": "hosted", "couchUrl": "https://db.burgernet.work", "authUrl": "https://auth.chatfieldrobotics.org" }
```

To run the hosted mode locally, start the auth Worker (`cd ../auth && npm run
dev`, see its README) and set `VITE_MODE=hosted`, `VITE_COUCHDB_URL` and
`VITE_AUTH_URL` in `.env`.

DNS: `scout.chatfieldrobotics.org` is a `CNAME` to `burger-tech.github.io`.

## CouchDB

The browser talks to CouchDB directly, so CouchDB must allow the dashboard's
origin. Add this to the server's `local.ini` (or `local.d/cors.ini`):

```ini
[chttpd]
enable_cors = true

[cors]
origins = http://<where-the-dashboard-is-served>
credentials = true
methods = GET, HEAD, OPTIONS, PUT
headers = accept, authorization, content-type
```

Local server for development (needs Docker):

```sh
docker compose -f dev/docker-compose.yml up -d
npm run seed       # creates "scouting" and adds sample reports
```

### Document format

Each match report is one document with the same fields the tablet writes to its
local JSON files (`MatchData` in `android/.../MatchScoring.kt`). The tablet and
the Scout page both write them with ids like
`m-<match>-<team>-<timestamp>-<random>`, so reports never overwrite each other:

```json
{
  "_id": "m-12-254-1740824100000-3fa9c1",
  "type": "match",
  "source": "android",
  "matchNumber": "12",
  "scouterName": "Avery",
  "scoutingTeam": "9068",
  "robotNumber": "254",
  "autoPerformance": "4",
  "pointScoring": "5",
  "special": "None / Normal Operation",
  "text": "Quick climb",
  "timestamp": 1740824100000
}
```

`special` is `None / Normal Operation`, or the match's problems joined with
` + ` (for example `Tipped Over + Lost Connection / Died`). `defense: true`
marks heavy defense; older reports wrote `Played Heavy Defense` in `special`
instead, and readers treat that the same way. `type` and `source` (`"android"` or `"web"`) are optional. Reports from an
active event add `event` (its key) and `answers` (custom questions, label →
text); a corrected report adds `history` (`[{ by, at, before }]`, where
`before` is the earlier fields as JSON). A report an admin removed keeps its
`_id` and fields, but its `type` becomes `removed-match` (or `removed-pit`) and
it gains `removed` (`{ by, at }`), so everything that looks for `match` or `pit`
skips it; restoring reverses both. It isn't deleted, because a tablet would
upload its copy again. Design docs and
documents without `matchNumber`/`robotNumber` aren't match reports. The composite is
`(avg auto × 0.75 + avg teleop) ÷ 2`. Tablets rank by it. The dashboard's Teams
and Overview pages rank by Overall (composite, EPA and OPR,
`src/lib/overall.ts`) unless **Rank by** is set to *Scouting only*; Strategy
uses Overall with its own weights.

The same database holds a few other kinds of document:

| `_id` | `type` | Written by | What |
| --- | --- | --- | --- |
| `p-<team>-<timestamp>-<random>` | `pit` | tablets, Pit page | A pit visit: `team`, `drivetrain`, `weightLb`, `autoStarts`, `autoRoutines`, `scoring`, `endgame`, `notes`, `scouterName`, and optionally `event`, `answers`, `history` and `photo` (a small JPEG data URL). A tablet that started from an earlier visit offline may write `photoFrom` (that visit's id) until it can add the photo itself; readers can ignore it. The newest per team counts |
| `ai-<event>-<team>` | `ai` | [agent](../agent/README.md) | Parallax's per-team summary, ranks, auto routine paths and per-match numbers |
| `ai-match-<event>-<match>` | `ai-match` | agent | Every robot's path in one match, for the briefing and replays |
| `ai-insights-<event>` | `ai-insights` | agent, cloud runner | Ranked teams and suggested partners, with the model and time |
| `event-<key>` | `event` | dashboard (admins set it up; any member orders the pick list) | An event: `event` (its key), `title`, `roster`, `schedule [{ match, teams[6], time? }]`, `shifts [{ from, to, names[6] }]`, `fields [{ label, form, kind, options? }]` (custom questions; kind is counter, choice, rating, number, text or check, and options lists a choice question's choices), `order` (pick list: the teams placed by hand, across all groups; the rest follow the ranking), `archived` |
| `pick-<event>-<team>` | `pick` | dashboard | A team's entry on the pick list: `favorite`, `selected` (taken), `preference` (`First`, `Second` or `Any`), `avoid` (don't pick; `preference` is `Any` then), `note` |
| `tablet-<uuid>` | `tablet` | tablets | A check-in: `scout`, `event`, `at`, `battery`, `pending`, `ready`, `seat` |
| `usb-sync` | `usb` | self-hosted [USB sync](../selfhost/README.md) | The tablets plugged into the server computer |
| `gpu-<machine>` | `gpu` | agent | GPU machine status and 30 minutes of readings, replaced every 15 s |
| `runner-<name>` | `runner` | auth service (admins), or the dashboard when self-hosted | A runner's Start/Stop: `command {id, action, event, gpu, count, hours, requestedBy, requestedAt}`. For a computer with its own GPU also `engine {choice, …}` (`fvs` or `parallax`) and `camera {fit, approve, …}` (the answer to its camera check) |
| `ai-camera-<name>` | `ai-camera` | agent | The camera position waiting to be checked: `runner`, `fit`, `event`, `match`, `image` (inline JPEG). Deleted once answered |
| `recheck-<event>` | `recheck` | dashboard (admins) | Matches for AI to check again: `matches { "<match>": { at, by } }`. Robots an admin said didn't play: `absent { "<match>/<team>": { at, by } }` |
| `ai-recheck-<event>` | `ai-recheck` | agent | How those went: `matches { "<match>": { asked, state, by, at } }`. `asked` is the request's `at`; `state` is `running`, `done` or `failed` |
| `team-settings` | | dashboard | `{ "matchScouting": "people" \| "ai" \| "both", "activeEvent", "brand", "color", "updatedAt", "updatedBy", "setupAt", "setupBy" }` (`setupAt`: when an admin finished or dismissed the setup guide). On the hosted site the auth service alone writes `aiInsights`, `aiInsightsSetup` and `gpuSource` |

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server with hot reload |
| `npm run typecheck` | TypeScript, strict |
| `npm test` | Vitest unit + render tests |
| `npm run build` | Typecheck and build to `dist/` |
| `npm run seed` | Seed a CouchDB (`COUCHDB_URL`, `COUCHDB_DB`, `MATCHES`) |
