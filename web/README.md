# Resonance Scouting — web dashboard

A read-only dashboard for the stands. It pulls the match reports the tablets
sync into CouchDB and shows them with the same look as the Android app:
Overview, Matches, Teams (rankings + per-team detail), Pit (planned), Settings.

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
- **Matches**: every scouted match; click a row to expand its reports.
- **Search**: `Ctrl K` / `⌘K` or `/` jumps to any team, match or page.

The look follows the tablet app (palette, type, cards); the layout is built for
a laptop or projector in the stands and collapses to a top bar on phones.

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

- **hosted** (the public site): teams sign up and sign in. See below.
- **local** (dev server and [`selfhost/`](../selfhost)): no accounts; the
  dashboard reads one database configured in Settings or `config.json`.

```json
{ "mode": "hosted", "couchUrl": "https://db.burgernet.work" }
{ "mode": "local", "couchUrl": "/couchdb", "db": "scouting", "teamNumber": "9068" }
```

## Public instance and team accounts

Every push to `main` that touches `web/` or `selfhost/` deploys to GitHub
Pages at **https://scout.chatfieldrobotics.org** (see
`.github/workflows/web-ci.yml`), in hosted mode against `https://db.burgernet.work`.

Accounts live entirely in CouchDB; there is no other backend:

- **Sign up** creates `org.couchdb.user:frc<team>` in `_users` (CouchDB lets
  anonymous users create role-less user docs). One account per team; scouts and
  tablets share it.
- **Each team's data** goes in the database CouchDB's `couch_peruser` feature
  creates for that account, `userdb-<hex of "frc<team>">`, readable and
  writable only by that account.
- **Sign in** checks `/_session` with HTTP Basic auth. Requests use Basic auth
  rather than cookies because the site and database are on different domains
  and browsers block third-party cookies. "Keep this device signed in" stores
  the credentials in localStorage, otherwise sessionStorage.
- **Change password** rewrites the team's own `_users` doc.

Server requirements (CouchDB admin, `local.ini` or Fauxton → Config):

```ini
[couch_peruser]
enable = true
delete_dbs = true

[chttpd]
enable_cors = true

[cors]
origins = https://scout.chatfieldrobotics.org
credentials = true
methods = GET, PUT, POST, HEAD, DELETE
headers = accept, authorization, content-type
```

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
methods = GET, HEAD, OPTIONS
headers = accept, authorization, content-type
```

Local server for development (needs Docker):

```sh
docker compose -f dev/docker-compose.yml up -d
npm run seed       # creates "scouting" and adds sample reports
```

### Document format

Each match report is one document with the same fields the tablet writes to its
local JSON files (`MatchData` in `android/.../MatchScoring.kt`):

```json
{
  "_id": "12_2026-03-01_10-15_Avery",
  "type": "match",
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

`type` is optional. Documents with a different `type` (e.g. future `"pit"`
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
