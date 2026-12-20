#!/usr/bin/env bash
# Tests the running product from the outside.
#
#   scripts/qa.sh smoke                        the most important moments, a few minutes
#   scripts/qa.sh full                         every scenario
#   scripts/qa.sh soak --minutes 5 --seed 1    four people doing random things while random things break
#
#   scripts/qa.sh selftest                     lies to one page on purpose: do the rules notice?
#
# Exit code 0 only when the result is HEALTHY. The report is in qa/report (or $QA_OUT): index.html, report.json.
# Other settings: QA_SEED, QA_UI, QA_API, QA_WHEP (see qa/lib/config.ts).
set -uo pipefail

usage() { sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

suite="${1:-}"
[ $# -gt 0 ] && shift
minutes=5
seed="${QA_SEED:-1}"
while [ $# -gt 0 ]; do
  case "$1" in
    --minutes) minutes="${2:-}"; shift 2 || usage ;;
    --seed) seed="${2:-}"; shift 2 || usage ;;
    *) usage ;;
  esac
done
[[ "$minutes" =~ ^[0-9]+(\.[0-9]+)?$ && "$seed" =~ ^[0-9]+$ ]] || usage

case "$suite" in
  smoke) args=(scenarios --grep @smoke) ;;
  full) args=(scenarios) ;;
  soak) args=(soak) ;;
  selftest) args=(selftest) ;;
  *) usage ;;
esac

root="$(cd "$(dirname "$0")/.." && pwd)"
out="${QA_OUT:-$root/qa/report}"
mkdir -p "$out" || exit 2
out="$(cd "$out" && pwd)"
# Node on Windows wants a drive path.
command -v cygpath >/dev/null 2>&1 && out="$(cygpath -m "$out")"
cd "$root/qa" || exit 2

[ -d node_modules ] || npm ci --no-audit --no-fund || exit 2

# An old result must never be taken for this one.
rm -f "$out/report.json" "$out/index.html"

echo "Guard: the tests may not know the product from the inside"
node --test guard.test.ts || { echo "The guard failed. Nothing was tested."; exit 2; }

echo "Running $suite (seed $seed)"
QA_OUT="$out" QA_SUITE="$suite" QA_SEED="$seed" QA_MINUTES="$minutes" npx playwright test "${args[@]}"

# The report decides, not the exit code of the runner.
node -e '
  const fs = require("fs");
  let verdict = "NO REPORT";
  try { verdict = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).verdict; } catch {}
  process.exit(verdict === "HEALTHY" ? 0 : verdict === "VIOLATIONS" ? 1 : 2);
' "$out/report.json"
