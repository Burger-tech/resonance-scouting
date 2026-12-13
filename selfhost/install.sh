#!/bin/sh
# Resonance Scouting — self-hosted install for one team (no accounts).
#
#   curl -fsSL https://scout.chatfieldrobotics.org/install.sh | sh
#
# Options (environment variables):
#   TEAM=9068                 your FRC team number (asked for if omitted)
#   RESONANCE_DIR=~/resonance-scouting   install location
#   DASHBOARD_PORT=8080  COUCHDB_PORT=5984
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
elif command -v docker-compose >/dev/null 2>&1; then
  compose() { docker-compose "$@"; }
else
  die "Docker Compose is required: https://docs.docker.com/compose/install/"
fi
docker info >/dev/null 2>&1 || die "Docker is installed but not running (or needs sudo / the docker group)."

mkdir -p "$DIR"
cd "$DIR"

# Settings persist in .env across updates.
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

umask 077
cat >.env <<ENV
# Resonance Scouting settings. Keep this file private: it holds the CouchDB admin password.
COUCHDB_PASSWORD=$COUCHDB_PASSWORD
TEAM_NUMBER=$TEAM
DASHBOARD_PORT=$DASHBOARD_PORT
COUCHDB_PORT=$COUCHDB_PORT
DB_NAME=$DB_NAME
ENV
umask 022

say "Downloading stack files"
for f in docker-compose.yml nginx.conf init.sh; do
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
compose pull --quiet
compose up -d --remove-orphans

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

  Update:      re-run this installer
  Stop:        cd $DIR && docker compose down
DONE
