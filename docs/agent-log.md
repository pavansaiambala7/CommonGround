# Agent log

What was asked of the agents in each phase, what came back, and what was wrong with it. Written while building.

**How this was run.** The build plan asks for one phase at a time with a stop for review after each. For this run I asked for
all phases in one go, with questions and API keys left to the end. So the reviews below were done by the agents and by checks, not by
a person between phases. Read the "what was wrong" columns with that in mind.

**Who does what**

| Role | May read | May write |
|---|---|---|
| Main session | everything | product, docs |
| `qa-author` | requirements, contract, control API, freshness thresholds. Not the product source, not the bug list | `qa/` |
| `req-reviewer` | everything | nothing |
| `qa-explorer` | same as `qa-author` | `qa/` |

The wall between the main session and `qa-author` is the point: whoever wrote the product must not also decide what correct looks like.

## Phase 0: setup
- Requirements and assignment turned from PDF into markdown. Tables were rebuilt by hand and spot-checked.
- `docs/BUILD_PLAN.md` was referred to but not in the repository. It was reconstructed from the phase prompts and says so at the top.
- Wrong at first: one kit test failed. Cause was our own partial `npm install`, not the kit.

## Phases 1 to 5: the product
- One event log per incident, one reducer shared by live view, late join and review.
- Wrong at first, found by our own unit test: two "skippable" socket packets sent in the same instant lost the second one. Live samples are now sent in batches.
- Wrong at first: the kit put the whole 3D globe library on every page. It now loads only in the cockpit.

## Phase 6: phones and networks
First look at real screenshots, after everything above had passed its unit tests. Found by looking and by a scripted tour with three browsers:

| What was wrong | Why | Fix |
|---|---|---|
| After drawing one shape, the map covered both side panels until reload | Toggling a style name wiped the ones the map library had put on the same element | The style is switched without touching the others |
| People standing still were shown as Stale, with "No signal" and "reporting again" notices over and over | Browsers may keep the time of the first GPS fix for as long as nobody moves | The age is also limited by when we asked, which the browser guarantees |
| After a short network gap the page could stay on "Reconnecting…" for good and never send what was waiting | The socket had survived, so nothing told the page it was back | Always dial again when the network returns; what was missed is replayed |
| A hung camera showed Live again for a moment after each reconnect | The first picture after a reconnect counted as "new" | After a reconnect the picture must move before it is Live |
| The closed record said everyone was missing at the end | Ending marked everybody as disconnected | Ending leaves people as they were |
| Invite and review links were written to the server log | The kit logs full addresses | Long keys are cut in the log |
| Button contrast 4.3 to 1; a list that could not be scrolled by keyboard; scale bar over buttons; squeezed header | | Fixed, accessibility check clean |

Before and after: `docs/screenshots/`.

## Phase 7: testability
- `qa/CONTRACT.md`, the read-only page hook, twelve bugs behind flags ([BUGS.md](BUGS.md)), `scripts/bug.sh`.

## Requirements review of phases 1 to 6
`req-reviewer` read the code against every requirement and came back with 28 defects and 8 smaller points. All unit tests and the tour had passed
before this. The ones that mattered most, now fixed:

| What could happen to a person | Fix |
|---|---|
| "All clear here", typed in a dead spot at 02:10, arrives at 02:30 and reads as new | The record keeps both times; message, report and timeline say how long it waited |
| Someone grows an old no-go area while offline and shrinks the commander's newer, larger one | An edit of a shape that has changed since is refused and the person is told |
| A report from a dead spot is pinned to where the signal was lost | The phone's own latest position is used, and an old one is called old |
| "End incident" pressed offline closes the incident an hour later by itself | Ending, leaving and handing over never wait: now or not at all |
| "Stay on us" sends the pilot to where the crew was when they asked | Links follow the person, drone or shape |
| A phone on a slow link kept playing video while the page said it was paused | Slow link stops video; the banner says what is true |
| "No signal" was never raised for someone already marked as not moving; reconnecting raised three alarms | Rules of the watch rewritten |
| Every drone of the operator, also later ones, appeared in every incident | The owner chooses; later drones are offered |
| Raw video could be opened by anyone on the network, also after the end | Ports bound to this computer; participants get video only through the backend |
| A drone parked in its dock showed a camera cone, as if it watched that side | No cone on the ground |
| The review said "stayed to the end" about someone whose phone had died | It says when the connection was lost |
| "Record intact" did not cover photos; a crash in the middle of a write could damage later events | Photo hash in the record; half lines are cut before writing on |

Left open on purpose, and listed in the design document: the cockpit and control API have no login (as in the starter kit), a leaked invite cannot be
replaced, two tabs of one person share one outbox, a reload inside a dead spot shows nothing.

One of these fixes broke the incident page completely. Types and unit tests were green; the browser tour caught it in half a minute.

## Deployment (asked for while phase 8 was running)
- Added an https proxy, an operator password and `scripts/deploy.sh` ([DEPLOY.md](DEPLOY.md)). Tried on localhost in front of the running product; not yet on a real server.
- Found while preparing: the kit's main socket takes drone commands from anyone who can reach it. On a public address it now needs the operator's key.
- Wrong at first: the proxy sorts its own rules, so the key would have been sent along with the "wrong password" answer. Seen before it was run, then checked.
