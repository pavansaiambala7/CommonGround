# Build plan: Live Incident Response

> Provenance: the phase prompts refer to a `BUILD_PLAN.md` that was not in the folder. This file was
> reconstructed by the agent from the phase prompts, `requirements.md`, `assignment.md` and the starter kit.
> Section numbers match the ones the prompts refer to.

## 0. Principles

1. The requirements decide what is correct. The plan, the code and the tests all point back to an ID in `requirements.md`.
2. **Never look live when you are not.** If the product is unsure how old something is, it shows the worse state.
3. The record is the product. Everything people share is an event in one ordered log. The live picture, catch-up and the review page are all computed from that log by the same function.
4. Outsiders first. The main user is a fire chief on a phone with two bars of signal who has never seen this before.
5. The tester is independent. It knows the requirements and the public contract, not the code and not which bug is on.

## 1. Phases

0 setup · 1 incident core · 2 live picture + freshness · 3 drone view · 4 contribute + communicate · 5 history + review · 6 phone + network · 7 hooks + bug flags · 8 QA core · 9 QA extras · 10 bug matrix · 11 design doc.

## 2. Product architecture

### 2.1 Shape

- Built inside the starter kit. No new service, no database.
- `protocol/` holds everything shared: event types, the reducer, freshness rules, geometry.
- `backend/src/incident/` holds the log, access, the socket namespace, the telemetry relay and the watchdog.
- `frontend/src/incident/` holds the participant app. It is a separate lazy bundle and never loads Cesium (about 5 MB) onto a phone; it uses Leaflet.

### 2.2 Event log

- One append-only JSONL file per incident: `data/incidents/<id>.jsonl`.
- Each line: `seq, id, type, actor, serverTs, data, opId?, prevHash, hash`. `hash = sha256(prevHash + canonical JSON of the rest)`.
- `seq` has no gaps. `serverTs` never goes backwards, even if the machine clock does.
- Commands carry a client-made `opId`. The same person sending the same `opId` again gets the first result back. Nothing is written twice.
- Ending writes `incident.ended`, stores the final hash and count, and seals the log. Every later append is refused.

### 2.3 Access

| Token | Who has it | Gives |
|---|---|---|
| invite | anyone it is passed to | join this one incident while it is live |
| session | one participant, in `localStorage` | act as that participant; reload keeps the same person |
| review | the owner | read the closed record |

256-bit random tokens; only hashes are written to disk. Ownership is a role in the incident state, so it can be handed over. Joining carries a client-made `joinId`, so a double click joins once.

### 2.4 Live channel

- A socket.io namespace `/incident` on the starter's server, so `socket-kick` and `socket-refuse` hit it too.
- Two kinds of traffic. **Record events** are ordered, acknowledged and replayed after a gap (`lastSeq`). **Live samples** (telemetry, people's positions) are batched and, for a viewer whose link cannot keep up, skipped instead of queued, because an old position is worth less than a new message.
- Private messages are filtered on the server for each socket. They never reach a browser that should not have them.

### 2.5 Freshness (one table, used everywhere: `protocol/src/freshness.ts`)

All times are on the server clock. `serverTs` is stamped when the sample reaches the server, **before** any injected delay. The browser measures its clock offset and corrects for it.

- `lag` = when this viewer received it − `serverTs`
- `age` = now − `serverTs`

| Kind | Expected every | Live | Delayed | Stale |
|---|---|---|---|---|
| telemetry (2 Hz and 1 Hz fields) | 1 s | age ≤ 2.5 s and lag ≤ 0.8 s | otherwise, age ≤ 5 s | age > 5 s |
| participant location | 3 s | age ≤ 7 s and lag ≤ 2 s | otherwise, age ≤ 15 s | age > 15 s |
| video (time since the picture last changed) | continuous | ≤ 1.5 s | ≤ 3 s | > 3 s |

Checked in this order, first match wins:

1. **Unavailable**: source never existed, was removed, or does not report this field.
2. **Disconnected**: the viewer's own link is down, the simulator is offline, or that participant's phone is disconnected.
3. **Stale** → **Delayed** → **Live** by the table.

Hysteresis: a worse state shows immediately. A better state must hold for 1 s before it shows. So the product never flickers up to Live.

### 2.6 Video

- A monitor samples the picture itself (a small greyscale thumbnail, twice a second) and asks "did it change?". A healthy WebRTC connection proves nothing about the picture.
- Switching drones destroys the old session before the new one starts.
- On phones, video starts paused. On a slow link it is the first thing dropped.

### 2.7 Live picture

- The store keeps, per drone and attribute, the newest sample by `serverTs`. Late older samples are ignored.
- Map: drones with a view cone, people, incident area, annotations. Every moving marker shows its state as text + colour + icon.
- `?mockLocation=lat,lng`, or tap the map to set your position by hand (also the fallback when a phone refuses GPS).

### 2.8 Contribution

- Annotations: point, line, area, search sector; with a purpose (danger, no-go, staging, access, person, other). Edits are versions, the old shape stops applying everywhere.
- Reports: note first, photo second. The note goes out at once and the photo follows when the link allows.
- Messages: everyone / people / team, with a context attached. Receipts: sent → delivered → read, per person. Urgent: full screen, vibrate, one large button.
- Outbox: every action is queued with its `opId` in `localStorage`, sent in order and retried until the server acknowledges. The UI says "Waiting to send" until then.
- Requests to the drone team: open → acknowledged → done.

### 2.9 Record and review

- Reducer is pure: `state = events.reduce(reduce)`. Live view, late join and the review slider share it.
- Catch-up: a summary built from state (not from an LLM) plus the timeline.
- Watchdog: silent participant (no position for 30 s), stationary field participant (default 10 minutes, set per incident).
- Review: filters, time slider, who received/read what and when, hash chain verified and shown.

### 2.10 Devices

360 px wide upward. Phone: full-screen map, bottom sheet, 44 px targets. Desktop: side panels. Choosing "on scene" or "remote" on joining sets the defaults.

### 2.11 Networks

Priority when bandwidth is short: urgent messages → messages and annotations → telemetry → photos → video. Auto reconnect, replay from `lastSeq`, banner "Reconnecting… showing data from HH:MM:SS".

## 3. Testability

- `window.__lir`, only with `?testHooks=1`, read-only: what the page is *showing*. The contract is in `qa/CONTRACT.md`.
- Bug flags: `scripts/bug.sh on|off|list`. Each is a small realistic code change. The tester has no access to the flag.
- Level 1 visual/responsive/functional/workflow. Level 2 API, map, video, telemetry. Level 3 multi-user, persistence, network, performance, soak, accessibility, security, audit.

## 4. Testing system

### 4.1 Where "correct" comes from

Not from expected strings. From **truth sources independent of the UI**:

| Question | Truth |
|---|---|
| Where is the drone? What is its battery? | simulator snapshot over HTTP (not affected by socket faults), kept as a time-stamped history |
| Which drone's video is this? | fingerprint of the picture against the four clips in `video/samples` |
| Did this happen? Who did it? | the tester's own diary of the actions it performed |
| Is this fresh? | the faults the tester injected + `freshness.ts` |

### 4.2 Invariants (always on)

Checked every 500 ms in every open browser during every scenario. A violation must hold for 2 samples in a row.

### 4.3 Scenarios

Every §6 moment, every §8.1 state, the §10 measures, Level 1 viewport and axe checks.

### 4.4 Soak

Seeded random actions by 4 participants and random faults, with all invariants on. The same seed gives the same run.

### 4.5 Independence

`qa/guard.test.ts` fails if anything in `qa/` mentions a bug flag or imports product code (the only exception is `protocol/src/freshness.ts`, the thresholds).

### 4.6 Evidence

`qa/report/index.html`: HEALTHY, or violations with requirement ID, expected vs observed, browser, seed, repro steps, trace and screenshots.

### 4.7 Vision and explorer

`@vision` checks (Midscene) only for what the DOM cannot confirm. `qa-explorer` agent for exploration; what it confirms becomes a scenario.
