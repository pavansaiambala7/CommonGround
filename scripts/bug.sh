#!/usr/bin/env bash
# Switches injected bugs on and off in the running Docker stack. What each one does: docs/BUGS.md
#   scripts/bug.sh on B03        one bug (replaces whatever was on)
#   scripts/bug.sh on B03,B07    several
#   scripts/bug.sh off           back to the correct product
#   scripts/bug.sh list          what exists and what is on
set -euo pipefail
cd "$(dirname "$0")/.."
FILE=.env.bugs

known() { grep -oE '^\| B[0-9]{2} ' docs/BUGS.md | tr -d '| ' | sort -u; }

apply() {
  local env=(--env-file "$FILE")
  [ -f .env ] && env=(--env-file .env --env-file "$FILE")
  docker compose "${env[@]}" -f docker-compose.yml up -d --no-deps backend frontend >/dev/null 2>&1
  for _ in $(seq 1 60); do
    if curl -fs http://localhost:4000/api/health 2>/dev/null | grep -q '"simulator":"connected"' && curl -fs http://localhost:4010/config.js >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "the stack did not become healthy within 60 s" >&2
  return 1
}

case "${1:-}" in
  on)
    [ -n "${2:-}" ] || { echo "usage: scripts/bug.sh on B03" >&2; exit 2; }
    for b in ${2//,/ }; do known | grep -qx "$b" || { echo "no such bug: $b" >&2; exit 2; }; done
    echo "BUG_FLAGS=$2" > "$FILE"
    apply
    echo "on: $2"
    ;;
  off)
    echo "BUG_FLAGS=" > "$FILE"
    apply
    echo "all bugs off"
    ;;
  list)
    on=$(sed -n 's/^BUG_FLAGS=//p' "$FILE" 2>/dev/null || true)
    grep -E '^\| B[0-9]{2} \| [0-9]' docs/BUGS.md | awk -F'|' -v on=",$on," '{id=$2; gsub(/ /,"",id); printf "%s %-4s%s\n", (index(on, "," id ",") ? "[on] " : "[off]"), id, $5}'
    ;;
  *) sed -n '2,7p' "$0"; exit 2 ;;
esac
