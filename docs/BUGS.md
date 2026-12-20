# Injected bugs

Twelve deliberate bugs, all off by default. Each one is a small change a developer could plausibly have made.
With everything off, the product behaves correctly.

```bash
scripts/bug.sh list        # what exists, and what is on
scripts/bug.sh on B03      # switch one on (replaces any other)
scripts/bug.sh off         # back to the correct product
```

The switch sets `BUG_FLAGS` for the backend and frontend containers and restarts only those two.
Use it on a stack that was built once with `docker compose -f docker-compose.yml up --build -d`.

Levels follow the assignment: 1 is what one screen shows, 2 is one feature working end to end, 3 is several people, devices or time.

| ID | Level | Category | What a person would experience | Breaks |
|---|---|---|---|---|
| B01 | 2 | Messaging, lost data | You send a message while the phone is reconnecting. It says "Sent ✓". Nobody ever gets it, and it is gone after a reload. | §6.4, §6.6 |
| B02 | 1 | Layout on phones | An urgent order appears in the lower half of a phone screen, behind the open panel and the tab bar. The button to acknowledge it cannot be pressed. | §6.4 "Hands full, eyes busy" |
| B03 | 2 | Wrong data | You switch from one drone to another. Every reading changes except the battery, which still belongs to the first drone. | §6.3 |
| B04 | 2 | Time and order | On an uneven connection a drone jumps back to where it was a moment ago, while the screen says the position is live. | §6.6, §8.1 |
| B05 | 2 | Video, wrong data | You switch drones. The name above the video changes. The picture is still from the first drone. | §6.3 |
| B06 | 2 | Video, freshness | The camera hangs and the picture never changes again. The video is still labelled Live. | §6.3, §8.1 |
| B07 | 3 | Stored record | Someone makes a danger area bigger. Everybody who is connected sees the new shape. Anyone who joins or reloads later sees the old one, and so does the review. | §6.2, §6.7 |
| B08 | 3 | Messaging, duplicates | The connection drops just as a message goes out. After reconnecting, everyone has it twice. | §6.4, §6.6 |
| B09 | 3 | Access | The owner ends the incident. People who still have it open stay connected and keep seeing live data. | §8.4, §6.7 |
| B10 | 3 | Accountability | The record says a message or a map change came from somebody who did not make it: whoever's phone spoke last. | §6.8 |
| B11 | 2 | Identity | You reload the page and are asked for your name again. The incident now has you twice, once as disconnected. | §6.6, §6.1 |
| B12 | 3 | Presence, freshness | A searcher's phone dies. Their dot stays on everyone's map, labelled Live, where it last was. | §6.1, §6.6, §8.1 |

## Files touched by each bug

| ID | Where the flag is read |
|---|---|
| B01 | `frontend/src/incident/core/outbox.ts` (`add`); the fake "Sent ✓" row is drawn in `frontend/src/incident/ui/MessagesPanel.tsx` |
| B02 | `frontend/src/incident/pages/IncidentPage.tsx`; the misplaced style is `.urgent-low` in `frontend/src/incident/incident.css` |
| B03 | `frontend/src/incident/ui/DronePanels.tsx` (`Telemetry`) |
| B04 | `frontend/src/incident/core/store.ts` (`applyLive`) |
| B05 | `frontend/src/incident/ui/DronePanels.tsx` (`VideoTile`) |
| B06 | `frontend/src/incident/ui/DronePanels.tsx` (`VideoTile`) |
| B07 | `backend/src/incident/incident.ts` (`annotation.update`) |
| B08 | `frontend/src/incident/core/outbox.ts` (`resume`) |
| B09 | `backend/src/incident/manager.ts` (`close`) |
| B10 | `backend/src/incident/incident.ts` (`command`) |
| B11 | `frontend/src/incident/core/session.ts` (`get`) |
| B12 | `frontend/src/incident/core/store.ts` (`tick`) |

Both `bugs.ts` files (`backend/src/bugs.ts`, `frontend/src/bugs.ts`) only answer "is this flag on?".
