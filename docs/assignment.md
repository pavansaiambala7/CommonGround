<!-- Converted from assignment.pdf. -->
# FlytBase Hiring Assignment: Agentic Development and Testing

## Why this assignment

Coding agents can now build large parts of a product. What separates engineers today is how they direct that work: how they break a complex system into pieces, guide agents through it, understand what the agents produced, and prove that the result actually works. We call this the agentic development lifecycle (ADLC). In it, the hardest engineering problem is no longer writing the code. It is testing it.

This assignment puts you in that situation. You will use coding agents to build a real-time product from a detailed set of requirements, build a system that tests it the way its users would, then break your own product on purpose and show that your system catches what you broke.

It is also a fair taste of the work at FlytBase. We build live operations dashboards: maps, drone video and telemetry that change every second, used by several people at once, often on poor networks. Frontends like these are much harder to build and test than a typical web app, and that is the challenge here.

We are evaluating you, not the AI's output. Use any agents and tools you like. What we look at is how you structured and directed the work, how well you understand what was built, and how you reasoned about testing it. See How we are evaluating.

Time window 2 days from the time you receive this Submit to Assignment portal (link in email) Questions hello@flytbase.com

## Why testing is the hard part

AI can now write features, fixes and whole applications very quickly. Verifying them is now the slow step. Someone still has to understand what changed, check that it works, find unexpected problems, reproduce failures, confirm the fixes and make sure nothing else broke.

The loop usually becomes: AI writes code, a person tests it and finds a problem, AI attempts a fix, and the person tests everything again. Code that has not been verified is unfinished inventory, not delivered software.

Each existing approach covers only part of the problem:

- Manual testing brings judgment, but people cannot keep up with changes arriving continuously from developers and coding agents.

- Scripted automation is fast and repeatable, but it only follows the paths it was given and will not notice that two individually correct features fail together.

- AI agents can reason about intent and explore, but running a large agent across the whole application after every change is slow and expensive.

The frontend is where this is hardest. A successful API call does not guarantee a correct screen: the interface can show stale data, confirm an action too early, put a drone in the wrong place on the map, or keep a frozen video labelled as live. Operating the browser is the easy part. The hard part is knowing what correct behaviour means to the user, and judging it by meaning rather than by exact text, pixels or selectors.

Your testing system has to combine product understanding, intelligent exploration, reliable evidence and economical operation.

## Part 1: Build the product

The product is Live Incident Response: a shared live space where everyone working an emergency, such as a fire at an industrial site, can join in seconds and work from the same picture. Think of it as a Google Meet built for incident response. Instead of a grid of faces, the call is a live map: everyone who joins sees the same drones, their positions, telemetry and camera feeds, where the other people are, and what has been marked and said, all updating in real time.

Read the full requirements: Live Incident Response: Product Requirements. They describe the situation, the people involved, the moments the product has to handle (§6) and what it must do (§7 and §8). They describe what is needed, not how to build it. Deciding how is part of the challenge, and these same requirements are what your testing system should check the product against.

The requirements mention FlytBase Cockpit, our live operations app. You do not need access to it. You will build on a small, simplified version of it, described below.

### Building it

The starter kit (see Setup) is a small, simplified version of FlytBase Cockpit. It runs on your laptop with one command and gives you the plumbing, so your time goes into the product and the testing.

Section numbers in the table refer to the product requirements.

| The starter kit gives you | You build |
|---|---|
| A map with simulated docks and drones, and drones you can take off and land from a control panel | Incidents: starting, joining, leaving and ending them (§7.1) |
| Live drone telemetry over a socket connection. This is the "common simulator interface" in FR-3.1 and §9 | The shared live picture for everyone in an incident: participants, drones and the incident itself (§7.2) |
| Live drone video, one looping clip per drone | Everything a participant needs to know about a drone in one place, with its freshness (§7.3) |
| A control panel and HTTP API to add drones, change flight state and inject faults such as dropped telemetry, socket disconnects and frozen video | Contributing and communicating: sharing, pointing at places, talking to everyone or to particular people (§7.4) |
| No incidents, participants, accounts, chat or history | History, late joining and review (§7.5), and the freshness, device, network, access and record requirements (§8) |

Some practical notes:

- You can build the product inside the starter kit's app or as a separate app that uses the same backend and simulator. Either is fine.

- You can simulate participants, for example several browser sessions with mocked locations. You do not need real people or real devices.

- The starter kit's telemetry has a fixed set of fields. FR-3.3 asks that your product does not depend on them; you can add or change fields in the simulator to check that it copes.

- The simulated video is an ordinary clip. Features that depend on real camera hardware, such as thermal imaging, are not expected.

- Make sensible simplifications where you need to (for example, a name-only join instead of real authentication) and record them in your design document.

## Part 2: Build the testing system

Build a system that tests your running product from the user's point of view and returns reproducible evidence. How you build it is up to you: agents, scripts, models, browser tooling or any combination. Source-code analysis and unit tests alone do not count.

Base what your system checks on the requirements. The moments in §6 and the freshness states in §8.1 are a good source of scenarios: they describe what people are trying to do and what must never go wrong for them.

Inject bugs and catch them. Introduce realistic bugs into your own product, then show that your testing system finds them. Your testing system must not be told which bug is active: it tests the product as a whole and should report whatever is wrong. With no bug switched on, it should report the product as healthy. Choosing which bugs to inject is part of the assignment, because it shows how well you understand what can go wrong for the people using this product.

A simple example:

Expected behaviour: when someone clicks Join, the button is disabled until they are inside the incident, so they join exactly once.

Injected bug: the button stays enabled while joining. A quick double-click adds the same person to the incident twice.

What your system should catch: the same participant appears twice in the participant list, and the evidence shows how it happened.

Aim for bugs a real user could run into, not changes that simply break the page. Make each bug something you can switch on and off, for example with a flag, a script or a branch per bug, so you can show it on demand in your video. The starter kit's control panel can also inject environment faults such as dropped telemetry, socket disconnects and frozen video. Use these too; they count as scenarios when your system detects their effect on the product.

### Levels

The testing areas below are grouped into three levels of increasing difficulty. All three levels are part of the assignment. The hardest problems, such as the map, video, live data and several users at once, are where your testing system has the most to show.

| Level | Categories | What it tests |
|---|---|---|
| Level 1 | Visual UI, Responsive UI, Functional UI, End-to-end workflow | What one user sees and does in the product |
| Level 2 | API and data, Map and geospatial, Video and media, Telemetry | Whether what is shown matches the live data behind it |
| Level 3 | Real-time and multi-user, State and persistence, Network and recovery, Performance, Long-running use, Usability, Accessibility, Security and permissions, Audit and history | Behaviour across users, time, failures and load |

Examples of what to look for:

| Category | Example of a problem to detect |
|---|---|
| Functional UI | An action shows success but does not produce the expected result |
| End-to-end workflow | Each screen works, but the complete user journey cannot be finished |
| Map and geospatial | A live object is in the wrong place, or an old position looks current |
| Video and media | Switching drones changes the label but not the video, or a dropped stream still looks live |
| Telemetry | Data belongs to the wrong drone, arrives out of order, or looks current when stale |
| Real-time and multi-user | A marker one person places reaches others late, twice, or not at all |
| Network and recovery | A brief interruption causes lost work, duplicate entries or incorrect recovery |
| Audit and history | An event in the closed record is missing, out of order or attributed to the wrong person |

## How we are evaluating

We read the design document and watch the video. We do not review your code. We are looking for:

| What we look at | What good looks like |
|---|---|
| How you directed the agents | You broke a large build into a clear structure and guided your agents through it, rather than handing over the whole problem and accepting whatever came back. |
| How well you understand what was built | You can explain the architecture and the important decisions in your own words, including the parts the agents wrote. |
| Your testing strategy | Your approach to the hard areas is thought through and original: you know why map, video, live data and multi-user behaviour are hard to test, and your system has a real answer for them. New testing methods, skills you gave your agents, and how you orchestrated them all count here. |
| The bugs you chose | Your injected bugs are ones real users would hit, they span the levels, and your system catches them with clear evidence and without false alarms. |
| Your judgement | You made deliberate choices about what to build and test, for good reasons, and you can say what you would do next. |
| How clearly you communicate | Your design document is crisp and your video explains your thinking, not just your screen. |

## What to submit

Submit two things. Both are needed.

| Item | What it contains |
|---|---|
| Design document | Two pages at most, as a PDF or a link anyone can open. Cover: how you structured the build and directed your agents; the product's architecture and main simplifications; the testing system's architecture and how it decides what correct behaviour is; which levels and categories it covers; the bugs you injected; how you keep cost and flakiness down; the tools and models you used; and what you would do next with two more weeks. |
| Video | Five minutes at most, as a link anyone can open (unlisted YouTube, Loom, Google Drive or similar). Spend about one minute on a demo: switch on one or two of your bugs and show your testing system catching them. Use the rest to explain, in your own voice rather than a generated voice-over, your architecture, how you used and orchestrated agents, and what you built for testing, such as new methods, agent skills or harness changes. |

Writing two clear pages is part of the challenge, so please keep to the limit. The work must be your own.

## Setup

Starter kit: github.com/FlytBaseAILabs/flytbase-ahc-swe-qa-hackathon

You need Docker (Docker Desktop on macOS or Windows with WSL2, or Docker Engine with the compose plugin on Linux), Git and an internet connection for map tiles. Node, npm and accounts are not required. The first build takes a few minutes.

```bash
git clone https://github.com/FlytBaseAILabs/flytbase-ahc-swe-qa-hackathon.git
cd flytbase-ahc-swe-qa-hackathon
docker compose watch
```

| URL | Page | Use it for |
|---|---|---|
| http://localhost:4010 | Cockpit | The starter app: map, telemetry, video |
| http://localhost:4000/dashboard | Control panel | Add drones, take off, land, switch video on and off, inject environment faults |

Within about 30 seconds the top bar should say socket connected, four drones should appear on the map, and the video tile should say live. Everything the control panel does is a plain HTTP call under http://localhost:4000/api, so your testing system can drive it too. The repository README, docs/reference.md and AGENTS.md cover the control API, fault injection, the socket protocol and where to add things.

## Where to start

A few starting points on how teams test software with agents today. None of these tools are required.

- Watch: Beyond Code Coverage: Functionality Testing with Playwright MCP (Microsoft) and From Scripts to Agents (Browserbase)

- Read: Just-in-Time Catching Test Generation at Meta, Mutation-Guided LLM-based Test Generation at Meta and WebTestPilot

- Tools: Playwright Test Agents, agent-browser, Stagehand, Midscene, Chrome DevTools MCP Good luck. We look forward to seeing how you think.
