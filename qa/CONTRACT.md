# What the product offers the testing system

This page is the only thing the testing system knows about how the product is built. It says **where to look and what to press**.
It does not say what is correct: that comes from `docs/requirements.md` and the thresholds in `protocol/src/freshness.ts`.
If the product and the requirements disagree, the requirements win.

Version 1. A change to anything below is a change to this file.

## Addresses

| URL | Page |
|---|---|
| `http://localhost:4010/` | Operator's cockpit. "Start incident" is in the top bar. |
| `http://localhost:4010/i/<inviteToken>` | Join page, then the live incident for the same browser |
| `http://localhost:4010/review/<reviewToken>` | The closed record |
| `http://localhost:4000/api/...` | Control API, see `docs/reference.md` |

Query parameters: `?testHooks=1` turns on `window.__lir`. `?mockLocation=lat,lng` replaces the phone's GPS with a fixed simulated position.
Both survive from the cockpit into the incident. An ordinary emulated geolocation works too.

## `window.__lir` (read-only, only with `?testHooks=1`)

`window.__lir.read()` returns a copy of what this page is **showing**. Nothing outside can change the product through it.

```ts
{
  at: number,                 // server clock, ms, as this page believes it
  me: string,                 // my participant id
  incident: { id, name, status: 'live' | 'ended' | 'none', ownerId, startedAt, area: { center: {lat,lng}, radiusM } | null },
  link: 'connecting' | 'connected' | 'reconnecting' | 'ended' | 'left',
  lastSeq: number,
  people:      [{ id, name, team, presence: 'connected' | 'disconnected' | 'left', freshness, drawn: {lat,lng,x,y} | null }],
  drones:      [{ id, name, attached, freshness, drawn: {lat,lng,x,y} | null }],
  annotations: [{ id, kind, purpose, label, version, removed, team, drawn: [{lat,lng}...] | null }],
  messages:    [{ id, by, byName, body, urgent, at }],     // confirmed by the server, not ones still waiting
  reports:     [{ id, by, note, hasPhoto, position }],
  requests:    [{ id, by, kind: 'look'|'stay'|'show', status: 'open'|'acknowledged'|'done' }],
  video:       { droneId, freshness, paused } | null,
}
```

- `drawn` is read back from the map objects themselves. `x`, `y` are the middle of the marker on the screen, in CSS pixels.
- `freshness` is one of `live`, `delayed`, `stale`, `disconnected`, `unavailable`: the label a person sees.
- `unavailable` for a person means they are not sharing a position, or stopped.
- The hook exists only on the live incident page. It is gone on the join, ended, left and review pages.

## Elements (`data-testid`)

**Cockpit:** `start-incident`, `incident-name-input`, `owner-name-input`, `start-incident-submit`, then `invite-link` (input) and `open-incident`.

**Join:** `join-page`, `join-name`, `join-team`, `join-field` / `join-remote` (radio), `join-submit`.

**Incident page:** `incident-page`, `incident-name`, `incident-status`, `incident-elapsed`, `link-state` (`data-link`), `connection-banner` (only while the link is down), `open-invite` (dialog with `invite-link`), `open-menu`, `wind`, `toasts`.

From 1100 px wide there are two side panels, each with two tabs. Below that, four tabs at the bottom open a sheet; `sheet-close` goes back to the map. Pressing the open tab again also closes it.
Tabs: `tab-people`, `tab-drones`, `tab-messages`, `tab-history`. Panels: `panel-people`, `panel-drones`, `panel-messages`, `panel-history`.

**People:** `people-tally`, `person-<id>` (`data-name`, `data-presence`), `person-freshness-<id>` (`data-freshness`), `person-alert`. The owner has a button "Hand over to <name>" on each card (asks for confirmation).

**Drones:** `drone-add-<droneId>` (owner only, for a drone that is not in the incident), `drone-card-<droneId>` (button; its label is the oldest of position, battery and status), `drone-detail` (`data-drone`), `drone-freshness`, `drone-warning-<CODE>`, `telemetry`, `reading-<attribute>.<path>` (`data-freshness`; the value is in `.reading-value`), for example `reading-battery.percent`, `reading-global_position.position.height`.
Clock fields, home position and the video switch are not shown as readings.

**Video:** `drone-video` (`data-drone`), `drone-video-player` (the `<video>`), `video-freshness` (`data-freshness`), `video-frozen` (notice over an old picture), `video-play` (shown when paused; on small screens video starts paused).

**Messages:** `composer-to` (select: `all`, `t:<team>`, `p:<participantId>`), `composer-text`, `composer-urgent` (checkbox), `composer-send`, `message-<id>` (`data-mine`, `data-delivery` on your own: `waiting` | `sent` | `failed`), `message-status` inside it (opens `receipts`), `report-<id>`. `written-earlier` appears inside a message or report that arrived long after it was written. A new message shows no toast while the message list is on screen.

**Urgent:** `urgent-banner` (`data-message`), `urgent-ack`. One order at a time, the newest first.

**Map:** `incident-map`. A tap on empty ground opens `context-card` with `here-mark`, `here-report`, `here-ask`, `here-message`, `here-area` (owner only). A tap on a marker or shape opens the same card for that thing, with `annotation-meta`, `annotation-grow` (25 % bigger), `annotation-redraw` for shapes and `annotation-team` for a search sector.
`mark-place` starts marking without choosing a spot first: radio buttons "What is it?" (Danger, No-go, Staging point, Access route, Person, Search sector, Marker) and "Shape" (Spot, Line, Area), `mark-label`, `mark-team` (sectors), `mark-next`. Then tap the points on the map (`draw-bar`) and press `draw-done`. A spot is finished by the first tap.
Incident area: `area-radius`, `area-note`, `area-save`.

**Sharing:** `share-report`, `report-note`, `report-photo` (file input), `report-send`.

**Asking the drones:** `ask-note`, `ask-send`; the drone team and the owner see `request-<id>` (`data-status`) with `request-ack`, `request-done`.

**Menu (`open-menu`):** `location-mode` (`data-mode`), `end-incident` (owner), `leave-incident` (others). Both ask for confirmation with a browser dialog. `left-screen` has `rejoin`.

**After the end:** `ended-screen`; only the browser the incident was started from gets `open-review`. `never-sent` appears when things done offline never reached anyone.

**Review:** `review-page`, `review-period`, `integrity` (`data-ok`), `review-at`, `review-slider` (range input in server ms), `summary`, `review-people`, `review-search`, `review-person`, `review-routine` (also show positions and receipts), `review-timeline` with items carrying `data-seq`, `data-type`, `data-actor`.

## HTTP

| Call | Answer |
|---|---|
| `POST /api/incidents` `{ name, ownerName, settings?: { stationaryAfterSec }, drones?: string[] }` (drones left out: all there are at that moment) | 201 `{ incidentId, inviteToken, reviewToken, session: { token, participantId, incidentId } }` |
| `GET /api/incidents/invite/:inviteToken` | 200, 410 when ended, 404 when unknown |
| `POST /api/incidents/join` `{ inviteToken, joinId, name, team?, role: 'field' \| 'remote' }` | `{ token, participantId, incidentId }`, 410 when ended |
| `PUT /api/incident/photos/:reportId`, `GET /api/incident/photos/:photoId`, `POST /api/incident/video/:deviceId` | `Authorization: Bearer <session token>` |
| `POST /api/incidents/end` `{ reviewToken }` | the operator closes an incident whose owner is gone |
| `GET /api/review/:reviewToken` | 200 `{ incidentId, events, integrity: { ok, headHash, sealedHash, count } }`, 409 while live, 404 when unknown |
| `GET /api/review/:reviewToken/record.jsonl` | the same events, one per line |

A browser keeps its place in an incident in `localStorage` under `lir.session.<inviteToken>` as `{ token, participantId, incidentId, name, team }`. A test may put one there to open a page as the owner of an incident it started over HTTP.

## Socket

socket.io namespace `/incident` on `http://localhost:4000`, `auth: { token: <session token>, lastSeq: 0 }`.
Server sends `init` (`{ participantId, events, headSeq, live, locations, simOnline, serverNow }`), `event` (one record event), `live` (batch of telemetry samples `{ deviceId, attribute, payload, serverTs }`), `loc`, `sim`, `hb` (at least every 2 s) and `ended`. Commands go out as `cmd` with an acknowledgement; tests may watch them on the wire but act through the page.
Refused connections get `connect_error` with the message `ended`, `left` or another reason.

## Record events

`{ seq, id, type, serverTs, actor: { kind, id, name, team? }, data, opId?, madeAt?, prevHash, hash }`

- `madeAt` is there when the person did it more than 5 s before it reached the server. `serverTs` is when it arrived.
- `seq` starts at 1. `prevHash` of the first event is 64 zeros. `hash` is the SHA-256, in hex, of the event's JSON (keys in the order they are stored) without `hash`.
- Types: `incident.started|area|ended`, `participant.joined|rejoined|updated|connected|disconnected|left|location|location_off|alert`, `owner.changed`, `drone.attached|detached|sample|alert`, `sim.event`, `annotation.created|updated|removed`, `report.created|photo`, `message.sent|receipt`, `request.created|updated`.
- `drone.sample` is written about once a second for a drone that is moving or changing, otherwise every 10 s. `participant.location` on movement of more than 5 m or every 10 s.
- `message.sent` carries `{ messageId, audience, body, urgent, context?, recipients }`; `recipients` are the people in that team or incident at that moment; a message to a team or to people is visible to the sender and the recipients, never to somebody who takes that team name later. `message.receipt` carries `{ messageId, participantId, state: 'delivered' | 'read' | 'ack' }`.
- `annotation.*` carries `{ annotationId, version, kind, purpose, label, points, assignedTeam? }`.

## The test environment

- Faults, drones and the simulator are shared by the whole stack. Run tests one after another, and put the world back before each one.
- A drone added while an incident is running does not join it by itself; the owner brings it in. One that disappears and returns under the same id does.
- An edit or removal of a shape that somebody else has changed in the meantime is refused, and the person is told.
- Ending, leaving and handing over are never kept for later: offline they are refused at once, with a toast.
- A drone on the ground has no camera cone.
- A drone that has taken off flies straight away at 10 m/s and lands itself when the battery is low. Faster time: `POST /api/control/sim { action: 'start', speed: 10 }`.
- Use the installed Chrome (`channel: 'chrome'`): it plays the H.264 video, and the bundled browsers do not start on the machine this was built on.
- Browser "offline" emulation fires the `offline` event but does not always cut an open WebSocket. To really cut one person off, intercept their WebSocket.
- Map tiles come from the internet. Never judge the product by them.
