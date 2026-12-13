# Self-hosting Resonance Scouting

Run the scouting database and dashboard on one computer in your pit or the
stands: no accounts, no internet needed at the event, nothing leaves your
network. Good for a single team that wants full control of its data.

## Install

Needs [Docker](https://docs.docker.com/get-docker/) with Compose.

```sh
curl -fsSL https://scout.chatfieldrobotics.org/install.sh | sh
```

It asks for your team number (or pass `TEAM=9068`), installs into
`~/resonance-scouting`, starts everything, and prints the addresses:

| What | Where |
| --- | --- |
| Dashboard | `http://<computer-ip>:8080` |
| Tablet sync | in the app choose **Self-hosted** and enter `http://<computer-ip>:8080` (or the CouchDB address `http://<computer-ip>:5984`); no login |
| CouchDB admin (Fauxton) | `http://localhost:5984/_utils`, user `admin`, password in `.env` |

Options are environment variables: `TEAM`, `RESONANCE_DIR`,
`DASHBOARD_PORT` (8080), `COUCHDB_PORT` (5984). After the first install they
live in `~/resonance-scouting/.env`; edit that file and re-run to change them.

**Update:** re-run the installer. Reports and the admin password are kept.
**Stop:** `cd ~/resonance-scouting && docker compose down`.
**Remove everything, including reports:** `docker compose down -v`.

Install before the event while you still have internet. Docker images and the
dashboard are downloaded once; after that it all runs offline.

## What's in here

| File | Purpose |
| --- | --- |
| `install.sh` | The installer above. Writes `.env`, downloads the files below and the dashboard, runs Compose. |
| `docker-compose.yml` | CouchDB 3, an nginx container serving the dashboard, and a one-shot `init` container. |
| `init.sh` | Runs on each start: creates the `scouting` database, opens it (no login) for devices on your network, and applies CouchDB settings (CORS) through the config API. |
| `nginx.conf` | Serves the dashboard and a same-origin proxy to CouchDB at `/couchdb/`, so no CORS setup is needed. The proxy is read-only except for saving documents from the dashboard (`PUT /couchdb/<db>/<id>`): match and pit reports, and the match scouting setting. |

The dashboard is the same build as the public site. `install.sh` writes a
`config.json` next to it that switches it to local mode (no sign-in, reads
`/couchdb/scouting`).

## Parallax (AI match scouting)

The [Resonance agent](../agent/README.md) can feed Parallax's results and GPU
status into this server. It writes to CouchDB on port 5984 directly, so run it
somewhere on the stands network (for a rented GPU, a laptop using Parallax's
`rp tunnel`). Settings on the dashboard shows the command with this server's
address. Choose who scouts matches (people, AI or both) in Settings too.

## Security

The `scouting` database accepts reads and writes from anyone who can reach
port 5984, which is the point of "no auth" on a trusted pit network. Don't
expose port 5984 to the internet. Server settings and design documents still
require the admin password in `.env`.

## CI

`.github/workflows/selfhost-ci.yml` runs `install.sh` against freshly built
files on a GitHub runner, then checks that the dashboard is served, a tablet
can write a report anonymously, the dashboard reads it through the proxy, the
dashboard can save a report through the proxy but can't touch design docs,
security, deletes or other databases, and a re-install keeps data and the password.
