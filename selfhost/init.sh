#!/bin/sh
# One-shot setup, run by the "init" service: create the team database and make
# it open (no login) so tablets and the dashboard on the LAN can use it.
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

code=$(curl -s -o /dev/null -w '%{http_code}' -u "$AUTH" -X PUT "$URL/$DB")
case "$code" in
  201 | 202) echo "init: created database '$DB'" ;;
  412) echo "init: database '$DB' already exists" ;;
  *) echo "init: creating '$DB' failed (HTTP $code)" >&2; exit 1 ;;
esac

# Empty members = anyone on the network may read and write reports.
# Design docs and server config still need the admin password from .env.
curl -fsS -u "$AUTH" -X PUT "$URL/$DB/_security" \
  -H 'Content-Type: application/json' \
  -d '{"admins":{"names":[],"roles":["_admin"]},"members":{"names":[],"roles":[]}}' >/dev/null
echo "init: '$DB' is open to the local network"
