<!-- Converted from requirements.pdf. Section numbers and IDs are unchanged. -->
# Live Incident Response: Product Requirements

This document describes the product you build for the FlytBase Hiring Assignment: the situation, the people involved, the moments the product has to handle and what it must do. It describes what is needed, not how to build it.

## 1. Summary

It is 2 a.m. at a chemical storage site on the edge of a city. A fire alarm goes off in one of the warehouses. Within minutes, site security is moving staff out, the site's drone team is in the air over the building, and fire engines are on their way. Over the next hour, police close the roads around the site, paramedics set up near the gate, a gas utility crew is called in to cut the supply, and the site's management is woken up and asking what is happening. Dozens of people from half a dozen organizations are now working on the same fire, and none of them knows everything that is going on.

This is a live incident: an emergency or disruption that people have to respond to while it is still happening. Other examples:

- A missing child in a large park at dusk, with volunteers, police and a search team covering the ground.

- A break-in at a data centre, with security staff, police and the facility operator all responding.

- A collapsed bridge section after a storm, with engineers, emergency services and traffic control.

- Flooding across an industrial estate, with utility crews, site owners and rescue teams.

What makes an incident "live" is that it keeps changing while people work on it. The fire spreads, people move, roads close, new information keeps coming in. Something that was true ten minutes ago may not be true now. Decisions can't wait for a full picture. They have to be made now, by people working together.

No single person or team can handle a live incident alone. Each one holds part of the picture: one sees the fire from above, one knows where the gas lines run, one knows where their crew is standing, one has the authority to evacuate. A good response depends on putting those parts together fast, so that everyone acts on the same understanding of what is happening right now. When they don't, the response breaks down in predictable ways:

- Wrong or late decisions. A commander orders an approach from a side that someone else saw collapsing two minutes ago.

- People put in danger. A crew moves into an area others know is unsafe, because that knowledge never reached them.

- Duplicated or missed work. Two teams search the same area while another goes unchecked.

- Conflicting actions. Police open a road that fire teams need closed, because each is working from a different picture.

- Slow response. Time goes into asking, repeating and confirming instead of acting.

More and more sites, such as industrial plants, ports, utilities, campuses and large facilities, now have drones ready to fly at a moment's notice, often from docks on site that can be launched remotely. When something goes wrong, a drone is frequently the first thing to reach the scene. It shows the whole incident from above, live, with an exact position for everything it sees. For most incidents, it is the single most useful view anyone has.

At FlytBase, that view lives in Cockpit, the operations app where a drone operator's team runs live flights. Cockpit is built for that team and only that team can get into it. The fire commander, the police, the paramedics and the utility crew, who are the people acting on the ground, are not part of that organization. They don't see the drone view. They hear about it secondhand, by phone, radio and chat. It arrives late, loses detail, and can't be trusted to still be true. And what they know never makes it back to the drone team.

## 2. How incidents are handled today

### 2.1 Why the drone view matters

A drone at an incident gives responders things no one on the ground can get:

| What the drone gives | Why it matters |
|---|---|
| The whole scene at once | People on the ground see only what is in front of them. From above, you see the fire, the buildings around it, the roads, the crews and the crowd together. |
| Places people can't reach | Roofs, the far side of a burning building, a flooded area, a hillside. The drone goes there without putting anyone at risk. |
| What eyes can't see | Thermal cameras show heat through smoke, a person in the dark, or a hotspot inside a wall. |
| Exact location | Everything the drone sees comes with a position. "That's where it is" becomes a point on a map, not a description. |
| Speed | A drone docked on site can be over the incident in minutes, often before the first responders arrive. |
| A continuous view | It keeps watching while people on the ground are busy, so changes are noticed as they happen. |

### 2.2 FlytBase Cockpit today

FlytBase is a platform for running drone operations, including drones that live in docks on site and fly without a pilot on location. Cockpit is its live operations app, the heart of front-line drone ops. When something happens at a customer's site, Cockpit is where their operators:

- see their sites, docks and drones on a map

- launch drones and fly them, or send them on missions

- watch live drone video, including thermal, and control the camera

- follow each drone's position, status and telemetry in real time

- see zones, alerts and warnings around the operation

- mark up what they see on the map For the operator's own team, Cockpit already shows the live picture of an incident from the air. It is where an incident is usually first seen, and where the drone view, with exact positions, already exists.

### 2.3 What Cockpit is missing for a live incident

Cockpit was built for drone operations, not for incident response. It assumes the people involved are the operator's own trained staff, working inside the operator's organization. A live incident breaks that assumption:

| Cockpit assumes | A live incident needs |
|---|---|
| Everyone is a member of the operator's organization, with an account and a role. | Most of the people involved come from other organizations and have no account. Setting one up mid-incident isn't realistic. |
| Users are trained operators. | Fire chiefs, police officers and paramedics have never used it and have no time to learn. |
| Membership is permanent and covers the whole operation: all sites, all drones, all missions. | Outsiders should see only this incident, only while it lasts, and nothing else of the operator's. |
| Information flows from drones to operators. | People on the ground know and see things the drone can't. That needs to reach everyone else too. |
| Communication happens elsewhere. | People need to reach each other quickly and be sure they are talking about the same thing. |
| Operators work at a desk on a reliable connection. | People on the scene are on phones, on weak mobile networks. |
| Work is organized around drones, docks and missions. | There is no single "incident" that groups everyone, every feed and everything that happened from start to finish, so there is nothing to review afterwards. |

So the most useful live view of the incident already exists in Cockpit, but only the operator's own team can use it, and Cockpit has no way to bring anyone else into the response.

### 2.4 Who is involved

Take a fire at a large industrial site where the site operator runs drones. Within the first hour, people from several organizations are working the same event. Each holds something the others don't:

| Who | Where they are | What only they have |
|---|---|---|
| Drone pilot / ops team (site operator) | Remote ops centre or site control room | The view from above: where the fire is, how it is moving, what is behind buildings |
| Site security / plant staff | On site, spread out | Knowledge of the site: what is stored where, shut-off points, access routes, who is still inside |
| Fire department | Arriving at the gate, then on the fire line | Command of the response, and the view from the ground at the fire itself |
| Police | Perimeter, roads | Control of the area around the site and who can enter |
| Paramedics | Staging area | Knowledge of who is injured and in what condition |
| Utility / hazmat crews | Arriving later | The ability to isolate gas and power, and expertise on what is dangerous |
| Management / insurer / regulator | Remote | Decisions about escalation, and later, accountability |

Only the first group works for the organization that operates the drones. Everyone else is an outsider to it.

### 2.5 A typical incident

An alarm goes off. Site security calls the fire department and alerts the ops centre, and the drone team launches. Within minutes they have the clearest view of the fire anyone will have, well before the fire department arrives.

When the fire department arrives, the incident commander stands at the gate and asks what is going on. The drone team tells them over the phone: "Smoke is heaviest on the north side, near tank 3." The commander doesn't know which tank is tank 3. Someone from site security walks over to point.

The pilot takes screenshots and sends them to a chat group the site manager created a few minutes earlier. Half the people who need them aren't in the group. On the weak mobile signal at the gate, the images take a minute to load. By then the fire has moved.

Someone starts a video call and the pilot shares their screen. People on the call see smoke and rooftops but can't tell which building they're looking at or which way the camera is facing. Three people talk at once.

The firefighters coordinate on their own radio channel, which the drone team can't hear. When a crew leader wants to know what's behind building C, the question goes through the commander, then a site staff member with a phone, then the pilot. The answer comes back the same way. Each step takes time, and each retelling loses something.

The pilot has no idea where the fire crews are. The commander knows roughly. No one knows exactly.

An hour in, the hazmat team arrives. Someone has to stop what they're doing and explain everything from the start. At the shift change, the handover happens from memory.

A week later, the debrief tries to rebuild what happened from chat history, call logs, radio recordings and recollection. The accounts don't agree. Nobody can say for certain who knew what, and when.

### 2.6 It is all improvised

There is no common way of working across organizations during an incident. Each time, people grab whatever happens to be at hand: someone's phone, a chat group made on the spot, a call somebody starts, a radio, a printout of the site plan. Who gets included depends on who has whose number. What gets passed on depends on who remembers to pass it on.

It changes from one incident to the next, and from one person to the next. And it breaks down under pressure, which is exactly when it is needed most.

## 3. The problem

### 3.1 Problems

| ID | Problem | How it shows up | Consequence |
|---|---|---|---|
| P1 | Each party sees only its own slice. | The pilot doesn't know where crews are. Crews don't see what the drone sees. The commander puts it together by asking around. | No one, including the commander, has the whole situation in front of them. |
| P2 | The people who most need the information are outside the systems that hold it. | The richest live view sits in a platform built for one organization's staff. The fire department, police and others aren't part of that organization. | The people making decisions on the ground get the view secondhand, if at all. |
| P3 | Information decays as it is passed along. | What the drone sees becomes a description, then a phone call, then a radio message. | By the time it arrives it is late, incomplete or wrong. |
| P4 | People can't be sure they mean the same place or thing. | "Tank 3," "behind building C," "left of the red truck" all mean different things to different people. | Time is lost confirming, and mistakes happen when the confirming is skipped. |
| P5 | People can't tell how old information is. | A forwarded photo, a position given over the phone, or a video that has quietly frozen all look current. | People act on something that is no longer true, in a situation where that is dangerous. |
| P6 | What already happened is lost. | Newcomers have to be briefed by hand. Afterwards, the story is rebuilt from scattered fragments and memory. | Arrivals mid-incident slow everyone down, and reviews, insurance and regulatory reports rest on guesswork. |

### 3.2 Problem statement

Responding to a live incident takes people from many organizations acting together on the same understanding of a situation that keeps changing. Today that understanding is split. Each party's information stays within its own people and tools, and the systems holding the richest live information are closed to everyone outside the organization that owns them. What does get passed on arrives late, loses detail, can't be tied to a place everyone recognises, and can't be trusted to still be true. When the incident is over, no one has a complete account of what happened.

## 4. Goals and non-goals

### 4.1 Goals

- G1. People outside the operator's organization can be brought into the response. A fire chief, a police officer or a utility crew lead can get into the live incident the operator is working in seconds, with no FlytBase account, no install and no training, and see only that incident. (P2)

- G2. Everyone works from the same picture. Everyone in an incident has the same, current understanding of where people, drones and the incident itself are, and of what is happening. (P1, P3, P4)

- G3. Everyone can contribute, not just watch. What any participant knows or sees on site can reach everyone else as easily as the drone view reaches them. (P1, P3)

- G4. Information is honest about how current it is. Nobody mistakes old information for live information. (P5)

- G5. It works where incidents happen. On whatever device people have, on whatever network is available at the scene. (P2, P5)

- G6. Nothing that happened is lost. Late joiners can catch up, and once the incident is closed it can be reviewed in full. (P6)

### 4.2 Non-goals

- Flying or controlling drones. Drone control stays in Cockpit. This product only shows drone state.

- Replacing responder radio or agency command systems.

- Managing a permanent organization, its users or fleet administration.

- Native mobile apps.

- Integration with real drone hardware. The drone source is a simulation environment (see §9).

## 5. Users

| Persona | Description | What they care about |
|---|---|---|
| Incident owner | Usually the drone operator or site lead. Starts the incident, brings others in, and closes it. | Getting the right people in fast, and knowing who is there. |
| Drone operator | Flies or monitors the drones during the incident. | Knowing what the people on the ground need to see, and where they are. |
| Field participant | On the ground: firefighter, police officer, paramedic, site staff. On a phone, often on a poor network, with their hands and attention mostly elsewhere. | The essentials at a glance, and getting what they see and know to others quickly. |
| Remote participant | At a command post, ops centre or HQ, usually on a laptop or desktop. | The whole picture, and steering the response. |
| Reviewer | After the incident: management, insurer, regulator, trainer. | Reconstructing what happened, when, and who knew what. |

Any of these people may be an outsider to the operator's organization. Nothing can assume otherwise.

## 6. Moments that matter

These are situations from real responses. They describe what people are trying to do, not how the product should do it. They are grouped by the kind of communication involved. A good solution handles all of them, using the same product throughout.

Most take place at the chemical-site fire from §1. A few come from other kinds of incident, because the product has to work for those too.

### 6.1 Knowing where everyone is

- The pilot can't see the crews. The drone operator is about to move the drone to the north side of the warehouse, but doesn't know whether any fire crews are there or which way they are heading.

- The commander is counting heads. Four crews went in on the east side. The commander wants to know, without calling each of them, that all four are where they should be and none has drifted toward the tanks.

- A searcher stops moving. In a missing-child search across a park at dusk, one volunteer's position hasn't changed for ten minutes. The search coordinator needs to notice that, and to know where they were last.

- Where is the drone looking? A crew leader can see the drone overhead but doesn't know whether it is watching their side of the building or the other one.

### 6.2 Pointing at the same thing

- "Which tank?" The commander needs everyone to understand exactly which structure is about to fail, not "the second tank from the road."

- "Nobody past this line." The commander decides that no one goes beyond the access road on the north side. Every crew, the police on the perimeter, and the drone operator need to know exactly where that line is.

- The area changes. Twenty minutes later the fire spreads and the no-go area has to grow. Everyone needs to see the new boundary, and know that the old one no longer applies.

- Where to set up. The paramedics need a staging point that is upwind, out of the smoke, and reachable by ambulance. Once it's chosen, everyone arriving needs to find it.

- "Search here next." In the park search, the coordinator splits the remaining ground into sections and gives each team its own, so that no two teams cover the same area.

### 6.3 Sharing what you see

- The firefighter sees something the drone can't. A crew leader behind building C sees a gas cylinder venting. The drone can't see it, the commander needs to know now, and so does the hazmat team on its way.

- The drone spots a person. The thermal camera picks up someone on a roof. The paramedics at the gate need to know exactly where they are, and how to get to them.

- Site staff know the building. A plant engineer knows there is a solvent store behind the east wall. The fire crews don't. That knowledge has to reach them before they open that wall.

- A view from inside. A firefighter at a doorway can see how far the fire has spread inside, which no one outside can. The commander wants to see it for themselves rather than have it described.

- The water is rising. During flooding on an industrial estate, a utility worker at a substation sees the water a few centimetres below the equipment. The people deciding whether to cut power need to see that too.

### 6.4 Talking to each other

- One to everyone. The commander orders all crews to pull back. Everyone has to get that message at once, and the commander needs to know it has been received.

- One to one. The pilot wants to ask a single crew leader whether to move the drone closer, without interrupting everyone else.

- One to a group. The hazmat lead wants to talk only to the people working near the tanks.

- Hands full, eyes busy. A firefighter holding a hose can't type and can't read a long message. What reaches them has to be short and impossible to miss.

- Did it land? A message went out while one crew was in a dead spot. Nobody knows whether they got it.

### 6.5 Asking the drone team

- "Can you look behind building C?" A crew leader on the ground asks the drone operator to check a spot they can't see. The request has to reach the pilot directly, and it has to be clear where they mean.

- "Stay on us." A crew going in on the east side asks the drone to keep watching them, so the commander can see if anything changes around them.

- Two drones, one question. Two drones are in the air. A paramedic asks to see the person on the roof again and doesn't know, or care, which drone can see them.

### 6.6 Knowing what to trust

- "Is that still true?" A participant's connection has been unstable for two minutes. What they are looking at may be old, and they need to know that before they act on it.

- The frozen picture. The drone view on a field participant's phone stopped updating thirty seconds ago, but it still looks like a normal picture.

- The drone's battery is low. A drone is about to return to its dock. People relying on its view need to know it is about to disappear, before it does.

- A participant goes silent. A crew leader's position stops updating. Has their phone died, have they lost signal, or has something happened to them?

### 6.7 People coming and going

- Bringing in the gas company. An hour in, the commander realizes they need the gas utility. The gas company's lead has never heard of FlytBase. They have to be part of the response within minutes.

- The hazmat lead arrives. They need to understand what is going on, and how it got here, without anyone stopping to brief them.

- Shift change. The night commander hands over to the day commander. Nothing should be lost between them.

- Someone leaves. The police lead leaves the scene. Everyone should know they are no longer there, so nobody keeps waiting on them.

- It's over. The fire is out. The incident is closed, and no one outside the operator should be able to see anything from it any more.

### 6.8 Looking back

- One week later. A reviewer needs to establish when the person on the roof was first seen, who knew, and when help reached them.

- The disputed order. The fire department and the site operator disagree about whether the pull-back order came before or after the tank failed. The record has to settle it.

- Learning from it. A trainer wants to walk a new crew through the first thirty minutes of the incident, showing what was known at each point and who knew it.

## 7. Functional requirements

These say what people must be able to do, not how. Deciding how is part of the challenge: think about who is involved (§2.4), what each of them knows and needs (§5), and the moments in §6.

### 7.1 Bringing people in (G1; P2)

| ID | Requirement |
|---|---|
| FR-1.1 | An incident owner can start an incident. |
| FR-1.2 | Starting an incident gives the owner a secure way to bring others in that can be passed on through any channel. |
| FR-1.3 | Anyone given access can get in without complicated onboarding: no account creation, no install. |
| FR-1.4 | Everyone can see who is part of the incident, and who has joined, left, connected or disconnected. |
| FR-1.5 | The incident owner can end the incident. Once it ends, live access stops. |
| FR-1.6 | Access covers one incident only. It gives nothing else of the operator's. |

### 7.2 A shared live picture (G2; P1, P3)

| ID | Requirement |
|---|---|
| FR-2.1 | Everyone can see the status of the incident and how long it has been running. |
| FR-2.2 | Everyone can see where each participant is, as it changes. |
| FR-2.3 | Everyone can see where each drone is and what it is seeing. |
| FR-2.4 | Everyone can see where the incident itself is, and how that changes. |

### 7.3 Drones (G2; P1, P5)

| ID | Requirement |
|---|---|
| FR-3.1 | One or more drones can be connected from the simulation environment through a common simulator interface. |
| FR-3.2 | For any drone, a participant can see everything about it together: its state, telemetry, position, live view and warnings, and how current each of these is. |
| FR-3.3 | Telemetry fields are not fixed in advance. The product handles whatever fields a drone reports. |

### 7.4 Contributing and communicating (G3; P1, P3, P4)

| ID | Requirement |
|---|---|
| FR-4.1 | Any participant can share what they are seeing on site with everyone in the incident. |
| FR-4.2 | Participants can communicate with each other during the incident, with everyone or with particular people. |
| FR-4.3 | Any participant can point out a specific place, area or thing so that everyone else understands exactly what they mean. |
| FR-4.4 | What is shared and said stays connected to the context it refers to, so it can be understood later without the person who shared it. |

### 7.5 History and review (G6; P6)

| ID | Requirement |
|---|---|
| FR-5.1 | A participant who joins late can understand what has happened so far. |
| FR-5.2 | After the incident ends, a reviewer can see its start and end times, who took part and when, participant and drone activity, location and connection changes, everything that was shared, and simulator events. |
| FR-5.3 | The closed history is read-only. |

### 7.6 Going further

If you cover everything above, you can go further. Anything added must be part of the same product, not a separate demo. Some directions to consider:

- What would let a newcomer understand the incident in two minutes?

- What should people be told without having to look for it?

- How would a reviewer find the one moment that matters in hours of history?

- What would a report on the incident contain, and who would it be for?

- How should the experience differ between someone on a phone at the fire line and someone at a desk at HQ?

## 8. Non-functional requirements

### 8.1 Freshness (G4; P5)

Every piece of live information is always in exactly one of these states, and that state is visible to everyone looking at it:

| State | Meaning |
|---|---|
| Live | Updating as expected. |
| Delayed | Updating, but behind. |
| Stale | No recent update. The last known value is shown and marked as old. |
| Disconnected | The source or the viewer has lost connection. |
| Unavailable | The source never existed, was removed, or doesn't provide this information. |

- Old or disconnected information must never look live.

- The thresholds between states should be defined and consistent across the product.

### 8.2 Devices (G5)

- Works in modern browsers on phones, tablets, laptops and desktops.

- Nothing to install.

- Genuinely usable on a phone, not just a desktop scaled down.

### 8.3 Networks (G5; P5)

- Stays useful on slow or unstable networks.

- Recovers automatically when the connection returns.

- When bandwidth runs short, the most important information is the last thing to go.

### 8.4 Access and security (P2)

- Access to an incident is hard to guess and limited to that incident.

- Ending an incident cuts off live access.

- A participant can only see what belongs to that incident.

### 8.5 Integrity of the record (G6; P6)

- Events are recorded in the order they happened, with timestamps.

- The closed record cannot be edited.

## 9. Assumptions and dependencies

- Drones come from a simulation environment through a common simulator interface. Real drone hardware is out of scope.

- Simulated drones may report different telemetry fields. The product can't assume a fixed schema.

- Participants have a modern browser and some network connection, possibly a poor one.

- How access reaches a person is outside the product. Any channel works.

## 10. Success measures

| Measure | What it shows |
|---|---|
| Time from receiving access to seeing the live incident, on a phone on a mobile network | G1, G5 |
| Share of participants who get in without help | G1 |
| Whether each moment in §6 can be handled without leaving the product | G2, G3 |
| Whether every piece of live information shows the correct freshness state under simulated network loss | G4 |
| Whether a late joiner can explain the current situation without being briefed | G6 |
| Whether a reviewer can reconstruct the incident timeline from the record alone | G6 |

## 11. Out of scope

- Drone flight control or mission planning.

- Permanent user accounts, organizations or roles.

- Native mobile apps.

- Real drone hardware integration.

- Replacing radio or agency command systems.
