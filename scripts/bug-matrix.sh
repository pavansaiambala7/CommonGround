#!/usr/bin/env bash
# Measures the testing system: clean runs first, then one run for each injected bug.
#   scripts/bug-matrix.sh                         everything: 3 clean runs, then B01 to B12
#   scripts/bug-matrix.sh --bugs B03,B07          only these bugs, no clean runs
#   scripts/bug-matrix.sh --clean 1 --soak 1      fewer clean runs, shorter soak (minutes, 0 = none)
#   scripts/bug-matrix.sh --table                 only write docs/RESULTS.md again from the last runs
#
# The tester is never told which bug is on. It gets a run number and a folder, nothing else.
# Which run had which bug is written to .matrix/key.tsv, which nothing under qa/ reads.
set -uo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd -W 2>/dev/null || pwd)
OUT=.matrix
CLEAN=3 SOAK=3 BUGS=all
while [ $# -gt 0 ]; do
  case "$1" in
    --clean) CLEAN=$2; shift 2 ;;
    --soak) SOAK=$2; shift 2 ;;
    --bugs) BUGS=$2; CLEAN=0; shift 2 ;;
    --table) exec node scripts/bug-matrix-table.mjs ;;
    *) sed -n '2,9p' "$0"; exit 2 ;;
  esac
done
[ "$BUGS" = all ] && BUGS=$(grep -oE '^\| B[0-9]{2} ' docs/BUGS.md | tr -d '| ' | sort -u | paste -sd,)
mkdir -p "$OUT"

# Whatever happens, leave the product correct.
trap 'scripts/bug.sh off' EXIT

run() { # what is on, suite, extra arguments
  local what=$1 suite=$2; shift 2
  local n; n=$(printf '%03d' $(($(cut -f1 "$OUT/key.tsv" 2>/dev/null | sort -n | tail -1 | sed 's/^0*//;s/^$/0/') + 1)))
  printf '%s\t%s\t%s\t%s\n' "$n" "$what" "$suite" "$(date -u +%FT%TZ)" >> "$OUT/key.tsv"
  echo "== run $n ($suite)"
  env -u BUG_FLAGS QA_OUT="$ROOT/$OUT/run-$n" scripts/qa.sh "$suite" "$@" > "$OUT/run-$n.log" 2>&1
  tail -3 "$OUT/run-$n.log"
}

if [ "$CLEAN" -gt 0 ]; then
  scripts/bug.sh off || exit 1
  for _ in $(seq 1 "$CLEAN"); do run clean full; done
  [ "$SOAK" != 0 ] && run clean soak --minutes "$SOAK"
fi

for b in ${BUGS//,/ }; do
  scripts/bug.sh on "$b" || { echo "could not switch $b on, skipped" >&2; continue; }
  run "$b" full
  [ "$SOAK" != 0 ] && run "$b" soak --minutes "$SOAK"
  scripts/bug.sh off || exit 1
done

node scripts/bug-matrix-table.mjs
