#!/bin/sh
# Resonance Scouting — self-hosted install for one team (no accounts).
#
#   curl -fsSL https://scout.chatfieldrobotics.org/install.sh | sh
#
# Options (environment variables):
#   TEAM=9068                 your FRC team number (asked for if omitted)
#   RESONANCE_DIR=~/resonance-scouting   install location
#   DASHBOARD_PORT=8080  COUCHDB_PORT=5984
#   USB_SYNC=auto             on/off: copy reports off tablets plugged in by USB
#                             (auto: on for Linux computers with USB)
#   BACKUP_DIR=./backups      where hourly backups go (a USB drive, another disk)
#   RESONANCE_BASE=<url>      where to download the bundle from
#
# Re-run any time to update. Your data and .env are kept.
set -eu

BASE="${RESONANCE_BASE:-https://scout.chatfieldrobotics.org/selfhost}"
DIR="${RESONANCE_DIR:-$HOME/resonance-scouting}"
DB_NAME="scouting"

say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null 2>&1 || die "curl is required"
command -v tar >/dev/null 2>&1 || die "tar is required"
command -v docker >/dev/null 2>&1 || die "Docker is required: https://docs.docker.com/get-docker/"
if docker compose version >/dev/null 2>&1; then
  compose() { docker compose "$@"; }
elif docker-compose version --short 2>/dev/null | grep -Eq '^v?([2-9]|[1-9][0-9]+)\.'; then
  # The standalone Compose binary, v2 or newer. The old Python Compose v1 isn't used:
  # it's unmaintained and crashes on Python 3.12+ (No module named 'distutils').
  compose() { docker-compose "$@"; }
else
  msg="Docker Compose v2 or newer is required (the 'docker compose' command)."
  if command -v docker-compose >/dev/null 2>&1; then
    msg="$msg The installed docker-compose is the old v1, which doesn't work on newer systems."
  fi
  if command -v apt-get >/dev/null 2>&1; then
    msg="$msg Install it with: sudo apt install docker-compose-v2 (or docker-compose-plugin if Docker came from docker.com), then run this installer again."
  else
    msg="$msg See https://docs.docker.com/compose/install/linux/, then run this installer again."
  fi
  die "$msg"
fi
docker info >/dev/null 2>&1 || die "Docker is installed but not running (or needs sudo / the docker group)."

mkdir -p "$DIR"
cd "$DIR"

# Settings persist in .env across updates; these options win over it.
USB_SYNC_ARG="${USB_SYNC:-}"
USB_DEVICES_ARG="${USB_DEVICES:-}"
BACKUP_DIR_ARG="${BACKUP_DIR:-}"
if [ -f .env ]; then
  say "Updating existing install in $DIR"
  # shellcheck disable=SC1091
  . ./.env
else
  say "Installing into $DIR"
fi

TEAM="${TEAM:-${TEAM_NUMBER:-}}"
if [ -z "$TEAM" ] && [ -r /dev/tty ] && { true </dev/tty; } 2>/dev/null; then
  printf 'Your FRC team number (optional): ' >/dev/tty
  read -r TEAM </dev/tty || TEAM=""
fi
case "$TEAM" in *[!0-9]*) die "TEAM must be a number, got '$TEAM'" ;; esac

if [ -z "${COUCHDB_PASSWORD:-}" ]; then
  COUCHDB_PASSWORD=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom 2>/dev/null | head -c 32)
fi
DASHBOARD_PORT="${DASHBOARD_PORT:-8080}"
COUCHDB_PORT="${COUCHDB_PORT:-5984}"

# USB sync runs in Docker only on Linux: Docker Desktop (Mac, Windows) can't reach USB devices.
USB_SYNC="${USB_SYNC_ARG:-${USB_SYNC:-auto}}"
USB_DEVICES="${USB_DEVICES_ARG:-${USB_DEVICES:-/dev/bus/usb}}"
case "$USB_SYNC" in
  on) usb=1 ;;
  off) usb=0 ;;
  auto) if [ "$(uname -s)" = Linux ] && [ -d "$USB_DEVICES" ]; then usb=1; else usb=0; fi ;;
  *) die "USB_SYNC must be auto, on or off, got '$USB_SYNC'" ;;
esac
if [ "$usb" = 1 ]; then PROFILES=usb; else PROFILES=; fi

# Backups belong to whoever runs this. In rootless Docker that person is root inside the container.
BACKUP_DIR="${BACKUP_DIR_ARG:-${BACKUP_DIR:-./backups}}"
case "$BACKUP_DIR" in
  *"'"*) die "BACKUP_DIR can't contain a quote (')" ;;
  /* | ./*) ;;
  *) BACKUP_DIR="./$BACKUP_DIR" ;; # without a slash, Compose would take it for a volume's name
esac
BACKUP_EVERY_MIN="${BACKUP_EVERY_MIN:-60}"
BACKUP_USER="$(id -u):$(id -g)"
if docker info --format '{{.SecurityOptions}}' 2>/dev/null | grep -q rootless; then BACKUP_USER="0:0"; fi
(umask 077 && mkdir -p "$BACKUP_DIR") || die "can't create the backup folder $BACKUP_DIR"

umask 077
cat >.env <<ENV
# Resonance Scouting settings. Keep this file private: it holds the CouchDB admin password.
COUCHDB_PASSWORD=$COUCHDB_PASSWORD
TEAM_NUMBER=$TEAM
DASHBOARD_PORT=$DASHBOARD_PORT
COUCHDB_PORT=$COUCHDB_PORT
DB_NAME=$DB_NAME
USB_SYNC=$USB_SYNC
USB_DEVICES=$USB_DEVICES
BACKUP_DIR='$BACKUP_DIR'
BACKUP_EVERY_MIN=$BACKUP_EVERY_MIN
BACKUP_USER=$BACKUP_USER
COMPOSE_PROFILES=$PROFILES
ENV
umask 022

say "Downloading stack files"
mkdir -p usb backup
for f in docker-compose.yml nginx.conf init.sh usb/Dockerfile usb/resonance_usb.py backup/resonance_backup.py; do
  curl -fsSL "$BASE/$f" -o "$f.tmp" || die "download failed: $BASE/$f"
  mv "$f.tmp" "$f"
done

say "Downloading dashboard"
rm -rf dashboard.new && mkdir dashboard.new
curl -fsSL "$BASE/dashboard.tar.gz" | tar -xzf - -C dashboard.new || die "download failed: $BASE/dashboard.tar.gz"
cat >dashboard.new/config.json <<JSON
{ "mode": "local", "couchUrl": "/couchdb", "db": "$DB_NAME", "teamNumber": "$TEAM" }
JSON
rm -rf dashboard && mv dashboard.new dashboard

say "Starting containers"
export COMPOSE_PROFILES="$PROFILES"
compose pull --quiet --ignore-pull-failures
compose up -d --build --remove-orphans
# The new dashboard folder, nginx.conf and backup script replaced the old ones; running
# containers still have the old (deleted) copies mounted until they restart.
compose restart dashboard backup >/dev/null
if [ "$usb" = 0 ]; then compose rm -sf usb >/dev/null 2>&1 || true; fi

say "Waiting for the database"
i=0
until curl -fsS "http://localhost:$DASHBOARD_PORT/couchdb/$DB_NAME" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 120 ]; then
    compose ps -a >&2 || true
    compose logs --no-color couchdb init >&2 || true
    die "the database didn't come up; see logs above"
  fi
  sleep 1
done

ip=""
if command -v hostname >/dev/null 2>&1; then ip=$(hostname -I 2>/dev/null | awk '{print $1}') || true; fi
if [ -z "$ip" ] && command -v ipconfig >/dev/null 2>&1; then ip=$(ipconfig getifaddr en0 2>/dev/null || true); fi
[ -n "$ip" ] || ip="<this-computer's-ip>"

cat <<DONE

Resonance Scouting is running.

  Dashboard:   http://localhost:$DASHBOARD_PORT   (on your network: http://$ip:$DASHBOARD_PORT)
  Tablet sync: server http://$ip:$COUCHDB_PORT   database $DB_NAME   (no login)
  Admin UI:    http://localhost:$COUCHDB_PORT/_utils   user admin, password in $DIR/.env

  Backups:     every hour, in $(cd "$BACKUP_DIR" && pwd). Copy them to another device now and then.

  Update:      re-run this installer
  Stop:        cd $DIR && docker compose down
DONE

if [ "$usb" = 1 ]; then
  cat <<NOTE
  USB sync:    on. Plug a tablet into this computer to copy its reports here
               (turn on USB debugging on the tablet first; see the docs).
               Logs: cd $DIR && docker compose logs -f usb
NOTE
elif [ "$USB_SYNC" = off ]; then
  cat <<NOTE
  USB sync:    off. To turn it on: USB_SYNC=on sh install.sh
NOTE
else
  cat <<NOTE
  USB sync:    off here (Docker can only reach USB devices on Linux). To copy reports off tablets
               plugged into this computer, install adb and run:
                 python3 $DIR/usb/resonance_usb.py --couch http://localhost:$COUCHDB_PORT
NOTE
fi
cat <<DOCS
  Docs:        https://scout.chatfieldrobotics.org/docs/self-hosting/
DOCS
