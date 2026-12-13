# Resonance Scouting — web dashboard

A read-only dashboard for the stands. It pulls the match reports the tablets
sync into CouchDB and shows them with the same look as the Android app:
Overview, Matches, Teams (rankings + per-team detail), Pit (planned), Settings.

The list updates live: after the first load it follows CouchDB's `_changes`
feed with long-polling, so a tablet sync shows up within a second or two.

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

## Public instance

Every push to `main` that touches `web/` deploys to GitHub Pages at
**https://scout.chatfieldrobotics.org** (see `.github/workflows/web-ci.yml`).
That build defaults to the `scouting` database on `https://db.burgernet.work`;
visitors can still point it elsewhere in Settings.

DNS: `scout.chatfieldrobotics.org` needs a `CNAME` record to
`burger-tech.github.io` (DNS-only / grey cloud in Cloudflare so GitHub can issue
the HTTPS certificate). The CouchDB server's CORS `origins` must include
`https://scout.chatfieldrobotics.org`.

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
