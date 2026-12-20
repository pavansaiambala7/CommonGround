---
name: incident-qa
description: Run the Live Incident Response testing system and explain the result. Use when asked to test, verify or check the product, after a product change, or to find out why a check failed.
---

# Testing Live Incident Response

1. The product must be running: `curl -s localhost:4000/api/health` must say `"simulator":"connected"` and `"video":"up"`. If not: `docker compose -f docker-compose.yml up --build -d`. After a product change, rebuild first, or you are testing the old version.
2. Choose the smallest run that answers the question:

| Question | Command |
|---|---|
| Did I break something obvious? | `scripts/qa.sh smoke` |
| Is this ready? | `scripts/qa.sh full` |
| Does it hold up over time? | `scripts/qa.sh soak --minutes 5 --seed 1` |
| Does it look right to a person? (costs model calls, needs a key) | `scripts/qa.sh vision` |

Only one run at a time: faults and drones are shared by the whole stack.

3. Read `qa/report/report.json`, not the console. There are three results:
   - `HEALTHY`: say so, with the run time. Nothing more.
   - Violations: for each, give the requirement ID, what the person would have experienced, expected against observed, and the steps. Open the screenshot before you explain it.
   - Test-system errors: the product was not judged. Fix the cause and run again. Never report this as healthy or as a product bug.
4. Before calling a violation false: repeat the scenario alone with the same seed. If it only happens sometimes, find the cause. A check is changed only for a reason found in `docs/requirements.md`, never to make a run pass.
5. Do not look up which bug flags are on. If you are testing the testing system, use `scripts/bug-matrix.sh`.
