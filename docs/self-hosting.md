# Self-hosting

Instead of using scout.chatfieldrobotics.org, a team can run its own scouting
server on one computer in the pits or the stands. There are no accounts, no
internet is needed at the event, and nothing leaves your network. Tablets sync
over Wi-Fi when there is some, and over a USB cable when there isn't.

It suits a single team that wants full control of its data. If you'd rather
not look after a server, use the hosted site.

## Install

You need a computer with [Docker](https://docs.docker.com/get-docker/) and
Docker Compose v2 or newer (the `docker compose` command). Install before the
event, while you still have internet. After that everything runs offline.

On Ubuntu, Linux Mint or Debian, install Compose with
`sudo apt install docker-compose-v2` (or `docker-compose-plugin` if Docker came
from docker.com). Don't use the old `docker-compose` package: it's Compose v1,
which crashes on newer systems with `No module named 'distutils'`.

```sh
curl -fsSL https://scout.chatfieldrobotics.org/install.sh | sh
```

It asks for your team number, installs into `~/resonance-scouting`, starts
everything, and prints the addresses:

| What | Where |
| --- | --- |
| Dashboard | `http://<computer-ip>:8080` |
| Tablets | In the app choose **Self-hosted** and enter `http://<computer-ip>:8080`, or [plug them in by USB](#getting-reports-off-the-tablets) |
| Database admin | `http://localhost:5984/_utils`, user `admin`, password in `~/resonance-scouting/.env` |

Use the computer's address on the stands network, like `192.168.1.20`. Use
`http`, not `https`: browsers won't let an `https` page reach a plain `http`
server. You can leave `http://` off (`192.168.1.20:5984`); the app and the
dashboard's Settings add it.

## Getting reports off the tablets

Most events don't let teams run their own Wi-Fi, so tablets often can't reach
the server. Plug them in instead: the server copies every report off a tablet
connected to it by USB within a few seconds. Nobody has to press anything.

### Set up each tablet once

The server reads the tablet through Android's **USB debugging**, which is off
until you turn it on:

1. In the tablet's **Settings**, open **About tablet** (on Samsung tablets,
   then **Software information**) and tap **Build number** 7 times, until
   Android says you're a developer.
2. Back in **Settings**, open **Developer options** (on some tablets it's under
   **System**) and turn on **USB debugging**.

The app's **Settings → Connection** shows whether USB debugging is on, with a
button that opens the right screen.

### Plug in

Connect the tablet to the server computer with a USB cable that carries data
(some cables only charge). The first time, the tablet asks **Allow USB
debugging?** Tick **Always allow from this computer** and tap **Allow**.

While it's plugged in:

- The server copies the tablet's reports into the database, whether or not the
  app is open. Reports it already has are skipped, so plug in as often as you
  like.
- With the app open, the tablet syncs over the cable as it would over Wi-Fi.
  It shows **Synced over USB** and downloads the team's reports, pit notes and
  AI results for its team board.

This works for tablets set to **Self-hosted** and for ones set up with **Set up
later**. A good routine is to plug each tablet in when its scout comes back to
the pits.

The dashboard's **Settings → Tablets over USB** lists the tablets plugged in,
how many reports each has and how many were new. A tablet shows **Synced** only
once every report on it is in the database. If some couldn't be copied (a file
that can't be read, or one the database refused), it shows how many instead:
keep it plugged in while it tries again, and don't wipe the tablet until it
says **Synced**.

> [!TIP]
> A powered USB hub lets you plug in several tablets at once.

### Scouting in a browser

Scouts without the app can use the dashboard's **Scout** page on an Android
phone or tablet. Over the server's Wi-Fi it works while there's a connection,
but a browser won't keep a plain-http site for offline use. Over USB it can:

1. Turn on USB debugging on the phone, as for a tablet above, and plug it into
   the server computer.
2. In the phone's browser, open `http://localhost:8080` (your dashboard's port,
   if you changed it). The cable carries it to the server.
3. From then on that address opens on the phone even unplugged. Reports scouted
   away from the server wait in the browser and upload the next time the phone
   is plugged in.

Keep using `http://localhost:8080` on that phone: reports saved there stay with
that address.

This needs an Android phone or tablet: iPhones and iPads can't connect to the
server this way, so on a self-hosted server they scout only while on its Wi-Fi.
A server installed before December 2026 gets this after you
[run the installer again](#day-to-day).

### Which computers can do it

On **Linux**, the installer sets USB sync up with the rest of the server, as
long as the computer has USB. Run the installer with `USB_SYNC=off` to turn it
off, or `USB_SYNC=on` to turn it back on.

On a **Mac or Windows** computer, Docker can't reach USB devices, so run the USB
sync yourself beside the server:

1. Install Android's platform tools, which include `adb`. On a Mac, run
   `brew install android-platform-tools`. On Windows, download
   [SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools)
   and add its folder to your `PATH`.
2. Install [Python 3](https://www.python.org/downloads/).
3. Run the USB sync and leave it running. On a Mac it's in the install folder:
   `python3 ~/resonance-scouting/usb/resonance_usb.py --dashboard-to 127.0.0.1:8080`.
   On Windows, download
   [resonance_usb.py](https://scout.chatfieldrobotics.org/selfhost/usb/resonance_usb.py)
   and run `python resonance_usb.py --dashboard-to 127.0.0.1:8080`. The
   `--dashboard-to` part lets phones open the dashboard over the cable; leave
   it off if you don't need that.

Only one copy of `adb` can use a computer's USB devices at a time. If Android
Studio or another `adb` is running on the server computer, close it or run
`adb kill-server`, or the USB sync won't see the tablets.

## Day to day

- **Update:** run the installer again. Reports and the admin password are
  kept. Updating also brings new server features, such as opening the
  dashboard over USB, a dashboard that loads faster (it is sent
  compressed and browsers keep its files between visits), and tablets that
  download only the active event instead of everything.
- **Stop:** `cd ~/resonance-scouting && docker compose down`
- **Start again:** run the installer again, or `docker compose up -d` in the
  same folder.
- **Remove everything, including every report:**
  `cd ~/resonance-scouting && docker compose down -v`. The
  [backups](#backups) stay until you delete their folder.

Options such as the ports are environment variables (`TEAM`, `DASHBOARD_PORT`,
`COUCHDB_PORT`, `USB_SYNC`, `BACKUP_DIR`, `RESONANCE_DIR`). After the first install they live
in `~/resonance-scouting/.env`: edit that file and run the installer again.

To watch the USB sync, run `docker compose logs -f usb` in the install folder.

## Backups

The server saves the whole database to `~/resonance-scouting/backups` when it
starts and every hour while it runs: reports, pit photos, event plans, picks and
settings. When nothing changed, it makes no new file. It keeps the 12 newest
backups and the last one of each of the 14 most recent days that have one.

Servers installed before January 2027 start doing this once you
[run the installer again](#day-to-day).

> [!IMPORTANT]
> These files are on the same computer as the database. Copy the newest one to
> another device after each day of an event, or have them saved to a USB drive
> or a synced folder: run the installer again with
> `BACKUP_DIR=/path/to/folder`. A backup holds everything your team recorded,
> so keep it private.

To put a backup back, on this computer or a new one:

1. On a new computer, [install the server](#install) and copy the backup file
   into `~/resonance-scouting/backups`.
2. In `~/resonance-scouting`, run `docker compose run --rm backup list` to see
   the backups and how many documents each has.
3. Run `docker compose run --rm backup restore`, followed by the file's name to
   use one that isn't the newest.

Restoring adds what the database is missing, deleted reports included, and
leaves everything that's there alone, so it's safe on a server in use. To also
undo changes made since the backup, add `--overwrite`; it saves a backup of how
things are first. Reports newer than the backup always stay.

To check that backups are working, run `docker compose logs backup`.

## How it differs from the hosted site

- **No sign-in.** Anyone who can reach the server can read and add reports,
  which is the point on a trusted pit network. Don't open its ports to the
  internet.
- **Settings** on the dashboard holds the connection, the tablets plugged in
  by USB, who scouts matches, and the command to connect Parallax. There are no
  members, invites or tablet logins.
- **AI scouting** works with Parallax on a GPU you rent and run yourself. The
  Resonance agent writes to the server directly, so it has to run somewhere
  that can reach it, such as a laptop on the stands network. See
  [AI scouting with Parallax](ai-scouting.md#ways-to-run-it).

More detail, including what each file does, is in the
[self-hosting README](../selfhost/README.md).
