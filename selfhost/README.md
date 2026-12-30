# Self-hosting Resonance Scouting

Run the scouting database and dashboard on one computer in your pit or the
stands: no accounts, no internet needed at the event, nothing leaves your
network. Good for a single team that wants full control of its data.

## Install

Needs [Docker](https://docs.docker.com/get-docker/) with Compose v2 or newer (`docker compose`).
The installer refuses the old Python `docker-compose` v1, which crashes on
Python 3.12 and newer.

```sh
curl -fsSL https://scout.chatfieldrobotics.org/install.sh | sh
```

It asks for your team number (or pass `TEAM=9068`), installs into
`~/resonance-scouting`, starts everything, and prints the addresses:

| What | Where |
| --- | --- |
| Dashboard | `http://<computer-ip>:8080` |
| Tablet sync | in the app choose **Self-hosted** and enter `http://<computer-ip>:8080` (or the CouchDB address `http://<computer-ip>:5984`); no login. Or plug the tablet into this computer by USB (below). |
| CouchDB admin (Fauxton) | `http://localhost:5984/_utils`, user `admin`, password in `.env` |

Options are environment variables: `TEAM`, `RESONANCE_DIR`,
`DASHBOARD_PORT` (8080), `COUCHDB_PORT` (5984), `USB_SYNC` (`auto`, `on` or
`off`). After the first install they live in `~/resonance-scouting/.env`; edit
that file and re-run to change them.

**Update:** re-run the installer. Reports and the admin password are kept.
**Stop:** `cd ~/resonance-scouting && docker compose down`.
**Remove everything, including reports:** `docker compose down -v` (backups stay).
**Backups:** hourly, in `~/resonance-scouting/backups`. Restore with
`docker compose run --rm backup restore`; see the
[docs](../docs/self-hosting.md#backups).

Install before the event while you still have internet. Docker images and the
dashboard are downloaded once; after that it all runs offline.

## USB sync: reports off the tablets without Wi-Fi

Most events don't allow team Wi-Fi, so the server also takes reports over USB.
Turn on **USB debugging** on each tablet once (About tablet → tap Build number
7 times → Developer options → USB debugging), plug it into this computer and
tap **Allow**. Within a few seconds:

- `usb/resonance_usb.py` reads the app's report files over adb and saves the
  ones the database doesn't have (never overwriting, never bringing back a
  report deleted on the server). This works with any version of the app, open
  or not.
- It opens `adb reverse tcp:5984`, so the app reaches the database at
  `http://127.0.0.1:5984` over the cable and syncs both ways ("Synced over
  USB"), self-hosted and "set up later" tablets alike.
- It also opens `adb reverse tcp:8080` to the dashboard, so a phone's browser
  opens it at `http://localhost:8080`. Browsers only keep a site for offline
  use over https or on localhost, so that's how browser scouts get a dashboard
  that opens offline (`web/plugins/sw-template.js`) and uploads over the cable.
- It keeps a status document, `usb-sync`, that the dashboard's Settings shows:
  the tablets plugged in, their state (for example "Tap Allow on the tablet")
  and how many reports were new.

On Linux the installer runs it as the `usb` service (profile `usb`, a
privileged container with `/dev/bus/usb`; adb's key persists in the
`usb-keys` volume so "Always allow" sticks). `USB_SYNC=auto` turns it on when
the computer is Linux with USB. Docker Desktop on a Mac or Windows can't pass
USB through, so there you install adb and run
`python3 usb/resonance_usb.py --couch http://localhost:5984 --dashboard-to 127.0.0.1:8080`
yourself (standard library only). Only one adb server can own the USB devices: stop any other
(`adb kill-server`) on the server computer. Logs: `docker compose logs -f usb`.

## What's in here

| File | Purpose |
| --- | --- |
| `install.sh` | The installer above. Writes `.env`, downloads the files below and the dashboard, runs Compose. |
| `docker-compose.yml` | CouchDB 3, an nginx container serving the dashboard, a one-shot `init` container, and (Linux) the `usb` service. |
| `init.sh` | Runs on each start: creates the `scouting` database, opens it (no login) for devices on your network, and applies CouchDB settings (CORS) through the config API. |
| `backup/` | `resonance_backup.py` (with its tests), run by the `backup` service: every database to one file in `./backups` (`BACKUP_DIR`) each hour (`BACKUP_EVERY_MIN`), and `restore`. The same script backs up the hosted site; see [auth/README.md](../auth/README.md#backups). |
| `usb/` | The USB sync: `resonance_usb.py` (with its tests, `test_resonance_usb.py`) and the `Dockerfile` the installer builds (Alpine with adb and Python). |
| `nginx.conf` | Serves the dashboard and a same-origin proxy to CouchDB at `/couchdb/`, so no CORS setup is needed. Besides reading (including `POST /couchdb/<db>/_changes`, how tablets ask for just the active event), the proxy only allows saving documents (`PUT /couchdb/<db>/<id>`): match and pit reports, event plans, picks and team settings. |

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

The `usb` service runs privileged so adb can reach tablets plugged in at any
time. It talks only to adb and to CouchDB on the Compose network, and the tunnel
it gives a plugged-in tablet reaches nothing a tablet on the network can't.

## CI

`.github/workflows/selfhost-ci.yml` runs `install.sh` against freshly built
files on a GitHub runner, then checks that the dashboard is served, a tablet
can write a report anonymously, the dashboard reads it through the proxy, the
dashboard can save a report through the proxy but can't touch design docs,
security, deletes or other databases, the USB sync reports in and its tunnel
reaches the database, and a re-install keeps data, the password and the USB
setting (and `USB_SYNC=off` removes the service). It also deletes every volume,
reinstalls and restores a backup. The USB sync's unit tests
fake adb and CouchDB: `python3 -m unittest discover -s selfhost/usb`.
