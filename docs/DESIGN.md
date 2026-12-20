# Live Incident Response: design

## 1. How the build was structured

Testing is the hard part, so the work was arranged around one rule: **whoever writes the product does not decide what correct looks like.**

- The requirements became a markdown file with IDs. Every phase, check and finding cites one.
- The work was cut into twelve phases: record first, then live picture, video, communication, review, phones, testing.
- Four agent roles. The **main session** writes the product. **`req-reviewer`** only reads, and compares code to requirements. **`qa-author`** writes the tests from the requirements and a public contract. It may not read product source or the bug list. **`qa-explorer`** uses the running product like a person would.
- What went wrong is in `agent-log.md`. The most useful step was the review: every unit test was green, and the reviewer still found 28 defects.

## 2. The product

**One record.** Everything people do is an event in one append-only file per incident. Each event carries the hash of the one before. One pure function turns events into "the situation". The live page, a late joiner and the review page all use that same function, so they cannot disagree.

**Two kinds of traffic.** Events are numbered, confirmed and replayed after a gap. Positions and telemetry are live samples: when a link is slow they are skipped, because an old position is worth less than a new message.

**Never look live when you are not.** One table decides live, delayed, stale, disconnected or unavailable. It uses server time, the delay of this viewer and the state of the source. Worse shows at once. Better must hold for a second. For video the page looks at the picture itself: a healthy connection can carry a frozen camera.

**Nothing is lost on a bad link.** Every action gets its own ID, waits on the phone and is sent until confirmed. The server writes each ID once. A message written in a dead spot arrives with both times: written and received.

**Simplifications.** A name instead of an account. Files instead of a database. One server. The cockpit and the fault panel have no login, as in the starter kit. A leaked invite cannot be replaced. Reloading the page with no network shows nothing. The browser must stay open for alarms.

## 3. The testing system

**How it knows what is correct.** Not from expected text. It compares each screen with something the screen cannot influence:

| Question | Independent truth |
|---|---|
| Where is the drone, what is its battery? | The simulator's own HTTP snapshot, kept as a history with times |
| Which drone is in this video? | A fingerprint of the picture, compared with the four source clips |
| Did this message exist, who wrote it? | The tester's own diary of what its people did |
| May this be called live? | The faults the tester injected, and the freshness table |

**How it judges.** Three layers use these truths.

1. *Rules that are always on.* Every half second, in every open browser, whatever the scenario is doing. "No position is called live when it is not." "Nobody appears twice." "Everyone sees the same shapes." A rule must be broken in two looks in a row. This is what finds bugs nobody wrote a test for.
2. *Scenarios.* Each moment in §6, each freshness state, and the measures in §10, played by several people on phones and desktops.
3. *Soak.* Random people, random actions, random faults, from a seed, with all rules on. The same seed repeats the run.

**What it returns.** HEALTHY, or violations: the requirement, what the person experienced, expected against observed, the screenshot, the steps and a trace. A crash of the tester is a third result. It never counts as healthy or as a bug found.

**Why it can be trusted.** A guard test fails if anything in `qa/` mentions a bug flag or imports product code, apart from the freshness thresholds. The tester is never told that a bug is on.

<!-- COVERAGE -->

## 4. The bugs

Twelve, chosen by asking "what would hurt somebody here and look fine on screen?"

| Level | Bugs |
|---|---|
| 1 | An urgent order hidden behind the panel on a phone |
| 2 | "Sent" for a message that is lost · battery of the other drone · position jumps back · label changes, video does not · frozen video called live · asked for your name again after a reload |
| 3 | Late joiners see the old danger zone · duplicates after a reconnect · access stays open after the end · the record names the wrong person · a dead phone still shown as live |

<!-- RESULT -->

## 5. Cost and flakiness

<!-- COST -->

## 6. Tools and models

Claude Code with Claude Opus 5.5 for all agents. Playwright with Chrome, axe for accessibility, Midscene with Gemini for the vision checks. TypeScript, React, Leaflet, socket.io, MediaMTX.

## 7. With two more weeks

<!-- NEXT -->
