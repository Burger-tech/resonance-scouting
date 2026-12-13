# Resonance Scouting — web dashboard

The stands dashboard. It pulls the match reports the tablets sync into
CouchDB and shows them in Chatfield Robotics' colors: Overview, Scout, Teams
(rankings + per-team detail), Matches, Pit (planned), Settings. The Scout page
lets anyone on the team report a match from a laptop or phone, into the same
database as the tablets.

The list updates live: after the first load it follows CouchDB's `_changes`
feed with long-polling, so a tablet sync shows up within a second or two.

## Using it

- **Overview**: totals, top teams by composite, a live feed of incoming
  reports, flagged issues, and reports per scout. New reports pop a toast and
  highlight briefly.
- **Teams**: sortable rankings (rank, auto, teleop, composite, consistency,
  flags) with filters. A team page has a ratings-by-match chart (hover or
  arrow keys), match history, scout notes and issue counts; `[` / `]` step
  through the rankings.
- **Scout**: report a match from the browser. Big match/team fields (known
  teams are suggested), 1–5 auto and teleop ratings, robot status, notes.
  `Ctrl Enter` / `⌘ Enter` saves; the form keeps the match number for the next
  robot. The side panel shows who has already scouted that match. Reports that
  can't upload (offline, signed out) wait in this browser and retry every 20
  seconds and when the connection returns. "Scout" buttons on team and match
  pages open it prefilled.
- **Matches**: every scouted match; click a row to expand its reports.
- **Search**: `Ctrl K` / `⌘K` or `/` jumps to any team, match or page.

The layout is built for a laptop or projector in the stands; on phones it
switches to a bottom tab bar with Scout in the middle.

## Run it

```sh
cd web
npm install
npm run dev        # http://localhost:5173
```

Open **Settings**, enter the CouchDB URL and database, and hit *Save & connect*.
No server handy? Click **Load demo** to use built-in sample data.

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

`type` and `source` (`"android"` or `"web"`) are optional. Documents with a different `type` (e.g. future `"pit"`
reports), design docs, and documents without `matchNumber`/`robotNumber` are
ignored. Rankings use the tablet's composite: `(avg auto × 0.75 + avg teleop) ÷ 2`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server with hot reload |
| `npm run typecheck` | TypeScript, strict |
| `npm test` | Vitest unit + render tests |
| `npm run build` | Typecheck and build to `dist/` |
| `npm run seed` | Seed a CouchDB (`COUCHDB_URL`, `COUCHDB_DB`, `MATCHES`) |
