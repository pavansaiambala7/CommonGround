#!/usr/bin/env bash
# Runs the product on a server with https and an operator password. Run it on that server. See docs/DEPLOY.md
#   scripts/deploy.sh init incident.example.com 203.0.113.7    once: makes .env.deploy and prints the password
#   scripts/deploy.sh up                                       build and start, also after an update
#   scripts/deploy.sh check                                    is it up, and is it closed where it should be?
#   scripts/deploy.sh down                                     stop. Incident records stay in data/
set -euo pipefail
cd "$(dirname "$0")/.."
FILE=.env.deploy
dc() { docker compose --env-file "$FILE" -p incident -f docker-compose.yml -f docker-compose.deploy.yml "$@"; }
secret() { head -c 64 /dev/urandom | sha256sum | cut -c1-"$1"; }
need() { [ -f "$FILE" ] || { echo "run: scripts/deploy.sh init <domain> <public ip>" >&2; exit 1; }; }

case "${1:-}" in
  init)
    [ -n "${2:-}" ] && [ -n "${3:-}" ] || { echo "usage: scripts/deploy.sh init <domain> <public ip>" >&2; exit 2; }
    [ -f "$FILE" ] && { echo "$FILE exists already. Delete it yourself to start over: the old password stops working." >&2; exit 1; }
    password=$(secret 24)
    hash=$(docker run --rm caddy:2-alpine caddy hash-password --plaintext "$password")
    ( umask 077; printf "DOMAIN=%s\nPUBLIC_IP=%s\nOPERATOR_PASSWORD_HASH='%s'\nOPERATOR_KEY=%s\nSIM_SHARED_SECRET=%s\nMAP_TILES=osm\n" \
      "$2" "$3" "$hash" "$(secret 48)" "$(secret 48)" > "$FILE" )
    echo "Written: $FILE"
    echo "Sign in as: operator"
    echo "Password:   $password     (shown once, only its hash is kept)"
    ;;
  up) need; dc up -d --build; dc ps ;;
  down) need; dc down ;;
  check)
    need
    d=$(sed -n 's/^DOMAIN=//p' "$FILE"); base="https://$d${HTTPS_PORT:+:$HTTPS_PORT}"; bad=0
    opt=(-s -m 10); [ "$d" = localhost ] && opt+=(-k)
    want() { local got; got=$(curl "${opt[@]}" -o /dev/null -w '%{http_code}' "${@:3}" "$base$2" || true); [ "$got" = "$1" ] && echo "ok    $2 → $got" || { echo "WRONG $2 → $got, expected $1"; bad=1; }; }
    want 200 /api/health
    want 200 /i/anything
    want 200 /config.js
    want 401 /
    want 401 /dashboard
    want 401 /api/devices
    want 401 /api/incidents -X POST
    want 401 /api/control/fault -X POST
    want 401 /whep/drone-1/whep -X POST
    curl "${opt[@]}" "$base/api/health"; echo
    curl "${opt[@]}" "$base/api/health" | grep -q '"simulator":"connected","video":"up"' || bad=1
    exit $bad
    ;;
  *) sed -n '2,7p' "$0"; exit 2 ;;
esac
