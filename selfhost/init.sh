#!/bin/sh
# One-shot setup, run by the "init" service on every `docker compose up`:
# create the system databases and the team database, open the team database
# (no login) to the local network, and apply CouchDB settings. Idempotent.
set -eu
URL="http://couchdb:5984"
DB="${DB_NAME:-scouting}"
AUTH="admin:${COUCHDB_PASSWORD}"

i=0
until curl -fsS "$URL/_up" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 90 ]; then echo "init: CouchDB did not start" >&2; exit 1; fi
  sleep 1
done

create_db() {
  code=$(curl -s -o /dev/null -w '%{http_code}' -u "$AUTH" -X PUT "$URL/$1")
  case "$code" in
    201 | 202) echo "init: created database '$1'" ;;
    412) ;;
    *) echo "init: creating '$1' failed (HTTP $code)" >&2; exit 1 ;;
  esac
}

set_config() {
  curl -fsS -u "$AUTH" -X PUT "$URL/_node/_local/_config/$1/$2" -d "\"$3\"" >/dev/null
}

create_db _users
create_db _replicator
create_db "$DB"

# Empty members = anyone on the network may read and write reports.
# Design docs and server config still need the admin password from .env.
curl -fsS -u "$AUTH" -X PUT "$URL/$DB/_security" \
  -H 'Content-Type: application/json' \
  -d '{"admins":{"names":[],"roles":["_admin"]},"members":{"names":[],"roles":[]}}' >/dev/null

# CORS, for browser apps that talk to port 5984 directly. The bundled dashboard
# goes through nginx's same-origin /couchdb proxy and doesn't need it.
set_config chttpd enable_cors true
set_config cors origins '*'
set_config cors credentials true
set_config cors methods 'GET, PUT, POST, HEAD, DELETE'
set_config cors headers 'accept, authorization, content-type, origin, referer'

echo "init: '$DB' is ready and open to the local network"
