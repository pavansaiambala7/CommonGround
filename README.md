# CommonGround: Live Incident Response

One live page that everyone working an emergency shares: where the people and the drones are, what the drones see,
what has been marked, said and asked, and how old each of those things is. Join with a link and a name. Nothing to install.

Built on the FlytBase starter kit ([its own README](docs/starter-kit.md)), with a testing system that judges the
product the way its users would, and twelve bugs you can switch on to see it work.

## Run it

You need Docker, about 3 GB of disk and an internet connection for map tiles.

```bash
docker compose -f docker-compose.yml up --build -d
```

1. Open http://localhost:4010 and press **Start incident**.
2. Open the invite link in another window (a private one, so it is a different person) and join.
3. Fly drones and break things from http://localhost:4000/dashboard.

While editing code, use `docker compose watch` instead: changes appear without a rebuild.

**On a real phone:** open the cockpit with your computer's network address (`http://192.168.x.x:4010`), then invite from there.
Phones only share GPS over https, so on plain http use "Set it on the map". Video on a phone also needs your address in `video/mediamtx.yml` (`webrtcAdditionalHosts`).

## Test it

Needs Node 20 or newer and Google Chrome. The product must be running.

```bash
npm install --prefix qa
scripts/qa.sh smoke                        # a few minutes
scripts/qa.sh full                         # every scenario
scripts/qa.sh soak --minutes 5 --seed 1    # random people, random faults, repeatable
```

The answer is in `qa/report/index.html`: **HEALTHY**, or what is wrong, for whom, which requirement it breaks and how to repeat it.

## Break it on purpose

```bash
scripts/bug.sh list
scripts/bug.sh on B03
scripts/qa.sh full
scripts/bug.sh off
scripts/bug-matrix.sh      # all twelve, one after another
```

## Where things are

| Path | What |
|---|---|
| `protocol/src/` | Shared rules: freshness, the event types, the reducer that turns events into "the situation" |
| `backend/src/incident/` | The record, access, live sockets, photos |
| `frontend/src/incident/` | The incident page, join page and review page |
| `simulator/`, `video/` | From the starter kit: drones and their video |
| `qa/` | The testing system. It knows the product only through `qa/CONTRACT.md` |
| `data/incidents/` | One append-only file per incident |

| Document | What |
|---|---|
| [docs/requirements.md](docs/requirements.md) | What is correct |
| [docs/DESIGN.md](docs/DESIGN.md) | Two pages: product, testing, decisions |
| [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md) | The plan the build followed |
| [docs/BUGS.md](docs/BUGS.md), [docs/RESULTS.md](docs/RESULTS.md) | The injected bugs, and what the testing system caught |
| [docs/agent-log.md](docs/agent-log.md) | How the agents were used, phase by phase |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Putting it on a server, with https and a password |
| [docs/reference.md](docs/reference.md) | Control API, faults, settings |

Unit tests and types: `npm install`, then `npm test` and `npm run typecheck`.
