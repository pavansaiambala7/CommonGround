/**
 * Is the closed record complete and true (FR-5.2, FR-5.3, §8.5)?
 *
 * Everything is recomputed or compared with the diary and the simulator; the product's own "record intact"
 * is checked too, but never believed.
 *
 * Tolerances: the server stamps an event after the person acted and before the person was told it worked,
 * so the time must lie between those two moments. The only slack is the measured error of our copy of the
 * server clock plus 100 ms for the trip.
 */
import { createHash } from 'node:crypto';
import { FRESHNESS_THRESHOLDS } from '../../protocol/src/freshness.ts';
import { http, type ClosedRecord } from '../lib/api.ts';
import { API } from '../lib/config.ts';
import type { Finding } from '../lib/ledger.ts';
import type { LatLng, RecordEvent } from '../lib/types.ts';
import { distance, fmt, secs, short } from '../lib/util.ts';
import type { Deed } from '../fixtures/diary.ts';
import type { Scene } from '../fixtures/scene.ts';
import { entitled, PLACE_M } from './consistency.ts';
import { areaOf, METRES, shapeError } from './geo.ts';

const ZERO = '0'.repeat(64);

export function hashOf(e: RecordEvent): string {
  const { hash: _h, ...rest } = e;
  return createHash('sha256').update(JSON.stringify(rest)).digest('hex');
}

export async function fetchRecord(reviewToken: string): Promise<ClosedRecord | undefined> {
  const r = await http<ClosedRecord>('GET', `/review/${reviewToken}`);
  return r.status === 200 ? r.body : undefined;
}

const str = (x: unknown): string => (typeof x === 'string' ? x : '');

export async function checkRecord(scene: Scene): Promise<ClosedRecord | undefined> {
  const d = scene.diary;
  const inc = d.incident;
  if (!inc) return undefined;
  const out = (requirement: string, rule: string, key: string, sentence: string, expected: string, observed: string): void => {
    const f: Finding = { requirement, rule, key: `record|${rule}|${key}`, sentence, expected, observed, who: 'The closed record' };
    scene.ledger.add(f);
  };

  const rec = await fetchRecord(inc.reviewToken);
  if (!rec) {
    out('FR-5.2', 'record-there', '', 'The closed record cannot be opened.', 'The record', 'An error');
    return undefined;
  }
  const ev = rec.events;
  const slack = scene.truth.clock.error + 100;

  // ---- 1. The chain: no gaps, in order of time, every hash right.
  ev.forEach((e, i) => {
    const prev = ev[i - 1];
    if (e.seq !== i + 1) out('8.5', 'record-sequence', 'seq', 'The numbers of the events have a gap or a double.', `Event ${i + 1}`, `Event ${e.seq} (${e.type})`);
    if (prev && e.serverTs < prev.serverTs) out('8.5', 'record-order', 'time', 'The record is not in the order things happened.', `Not before ${new Date(prev.serverTs).toISOString()}`, `${e.type} (${e.seq}) at ${new Date(e.serverTs).toISOString()}`);
    if (e.prevHash !== (prev?.hash ?? ZERO)) out('8.5, FR-5.3', 'record-chain', 'prev', 'The chain of the record is broken.', `Event ${e.seq} follows on event ${e.seq - 1}`, 'It does not');
    if (e.hash !== hashOf(e)) out('8.5, FR-5.3', 'record-hash', 'hash', 'An event was changed after it was written: its check sum is wrong.', hashOf(e).slice(0, 16), `${e.hash.slice(0, 16)} (event ${e.seq}, ${e.type})`);
  });
  const head = ev.at(-1);
  const i = rec.integrity;
  if (!i.ok || i.headHash !== head?.hash || i.sealedHash !== head?.hash || i.count !== ev.length)
    out('8.5, FR-5.3', 'record-integrity', '', 'The record does not confirm that it is complete and unchanged.', `ok, ${ev.length} events, sealed with ${head?.hash.slice(0, 12)}`, `${i.ok ? 'ok' : 'not ok'}, ${i.count} events, sealed with ${String(i.sealedHash).slice(0, 12)}`);
  const lines = await fetch(`${API}/review/${inc.reviewToken}/record.jsonl`).then((r) => r.text());
  const asLines = lines.split('\n').filter(Boolean);
  if (asLines.length !== ev.length || asLines.some((l, n) => l !== JSON.stringify(ev[n]))) out('FR-5.2, 8.5', 'record-download', '', 'The downloaded record is not the same as the record on the page.', `${ev.length} equal events`, `${asLines.length} lines`);

  // ---- 2. Start, end, people.
  const of = (type: string): RecordEvent[] => ev.filter((e) => e.type === type);
  const started = of('incident.started');
  if (started.length !== 1 || ev[0]?.type !== 'incident.started' || started[0]?.data['name'] !== inc.name || !near(started[0]!.serverTs, inc.startedBefore, inc.startedAt, slack))
    out('FR-5.2', 'record-start', '', 'The record does not have the start of the incident right.', `“${inc.name}” started once, as the first event`, `${started.length} start(s), first event ${ev[0]?.type}`);
  const ended = of('incident.ended');
  if (ended.length !== 1 || head?.type !== 'incident.ended') out('FR-5.2', 'record-end', '', 'The record does not end with the end of the incident.', 'One end, as the last event', `${ended.length} end(s), last event ${head?.type}`);

  for (const p of d.people.values()) {
    const joined = of('participant.joined').filter((e) => e.data['participantId'] === p.id);
    if (joined.length !== 1) out('FR-5.2', 'record-joined', p.id, `The record does not say exactly once that ${p.name} joined.`, 'Once', `${joined.length} times`);
    const j = joined[0];
    if (j && (j.data['name'] !== p.name || j.serverTs < p.joinedAt - slack)) out('FR-5.2', 'record-joined', `wrong ${p.id}`, `The record has ${p.name} joining under another name or too early.`, p.name, `${str(j.data['name'])}, ${secs(j.serverTs - p.joinedAt)} after the press`);
    const left = of('participant.left').filter((e) => e.data['participantId'] === p.id);
    if (left.length !== p.leftAt.length) out('FR-5.2, 6.7', 'record-left', p.id, `The record does not have ${p.name} leaving as it happened.`, `${p.leftAt.length} times`, `${left.length} times`);
    // Connection changes: they take turns, and every real loss of the line is there.
    let was = '';
    for (const e of ev) {
      if (e.data['participantId'] !== p.id) continue;
      if (e.type === 'participant.left') was = '';
      if (e.type !== 'participant.connected' && e.type !== 'participant.disconnected') continue;
      if (e.type === was) out('FR-5.2', 'record-connection', `turns ${p.id}`, `The record says twice in a row that ${p.name} ${e.type === 'participant.connected' ? 'connected' : 'disconnected'}.`, 'They take turns', `Event ${e.seq}`);
      was = e.type;
    }
    for (const c of p.cuts) {
      const lasted = (c.to ?? inc.endedAt ?? Infinity) - c.from;
      if (c.kind !== 'cut' || lasted < 3000) continue;
      if (!of('participant.disconnected').some((e) => e.data['participantId'] === p.id && e.serverTs >= c.from - slack && e.serverTs <= c.from + 3000))
        out('FR-5.2', 'record-connection', `cut ${p.id}`, `The record does not show that ${p.name} lost the connection.`, `At ${new Date(c.from).toISOString()}`, 'Nothing within 3 s');
    }
  }
  for (const e of of('participant.joined')) if (!d.people.has(str(e.data['participantId']))) out('8.5', 'record-nobody', e.id, 'The record has somebody joining who never did.', 'Only people who joined', str(e.data['name']));

  // ---- 3. Every deed exactly once, by the right person, with the right content, at the right time.
  const same = (deed: Deed, hits: RecordEvent[], what: string, requirement: string): RecordEvent | undefined => {
    if (deed.outcome === 'no') {
      if (hits.length) out('8.5', 'record-nobody', deed.text, `The record has a ${what} that was refused: “${deed.text}”.`, 'Not there', `${hits.length} times`);
      return undefined;
    }
    if (hits.length > 1 || (hits.length === 0 && deed.outcome === 'sure')) {
      out(requirement, 'record-once', `${what} ${deed.text}`, hits.length ? `The record has the ${what} “${deed.text}” ${hits.length} times.` : `The record lost the ${what} “${deed.text}” of ${d.name(deed.by)}.`, 'Once', `${hits.length} times`);
      return hits[0];
    }
    const e = hits[0];
    if (!e) return undefined;
    if (e.actor.id !== deed.by || e.actor.name !== d.name(deed.by)) out('8.5', 'record-actor', `${what} ${deed.text}`, `The record gives the ${what} “${deed.text}” to the wrong person.`, d.name(deed.by), e.actor.name);
    if (!near(e.serverTs, deed.from, deed.confirmed ?? Infinity, slack)) out('8.5', 'record-time', `${what} ${deed.text}`, `The record has the wrong time for the ${what} “${deed.text}”.`, `${new Date(deed.from).toISOString()} to ${deed.confirmed ? new Date(deed.confirmed).toISOString() : 'later'}`, new Date(e.serverTs).toISOString());
    const made = (e as unknown as { madeAt?: number }).madeAt;
    // Done without a connection: the record must keep when the person did it, not only when it arrived.
    if (e.serverTs - deed.from > 6000 && (made === undefined || Math.abs(made - deed.from) > 2000 + slack))
      out('8.5, FR-4.4', 'record-made-at', `${what} ${deed.text}`, `“${deed.text}” arrived late and the record does not say when it was really done.`, new Date(deed.from).toISOString(), made ? new Date(made).toISOString() : 'Only the arrival time');
    return e;
  };
  const extra = (type: string, known: (e: RecordEvent) => boolean, what: string): void => {
    for (const e of of(type)) if (!known(e)) out('8.5', 'record-nobody', `${type} ${e.seq}`, `The record has a ${what} that nobody made.`, 'Only what people did', short(`${e.actor.name}: ${JSON.stringify(e.data)}`, 200));
  };

  const order: { deed: Deed; seq: number }[] = [];
  const keep = (deed: Deed, e: RecordEvent | undefined): void => void (e && order.push({ deed, seq: e.seq }));

  for (const m of d.said) {
    const e = same(m, of('message.sent').filter((x) => x.data['body'] === m.text), 'message', 'FR-5.2');
    keep(m, e);
    if (!e) continue;
    const got = [...((e.data['recipients'] as string[]) ?? [])].sort();
    // Somebody who came or went in the same second may be on either side.
    const unsure = new Set([...d.people.values()].filter((p) => [p.joinedAt, ...p.leftAt, ...p.rejoinedAt].some((x) => Math.abs(x - m.from) < 2000)).map((p) => p.id));
    const diff = [...got.filter((x) => !m.recipients.includes(x)), ...m.recipients.filter((x) => !got.includes(x))].filter((x) => !unsure.has(x));
    if (Boolean(e.data['urgent']) !== m.urgent || (e.serverTs - m.from < 6000 && diff.length)) out('FR-5.2, FR-4.2', 'record-message', m.text, `The record has the wrong addressees or urgency for “${m.text}”.`, `${m.recipients.map((x) => d.name(x)).join(', ') || 'nobody'}${m.urgent ? ', urgent' : ''}`, `${got.map((x) => d.name(x)).join(', ') || 'nobody'}${e.data['urgent'] ? ', urgent' : ''}`);
    checkReceipts(scene, ev, e, m, out);
  }
  extra('message.sent', (e) => d.said.some((m) => m.text === e.data['body']), 'message');

  for (const m of d.marks) {
    const hits = of('annotation.created').filter((x) => x.data['label'] === m.text);
    const e = same(m, hits, 'mark', 'FR-5.2');
    keep(m, e);
    if (!e) continue;
    if (e.data['kind'] !== m.kind || e.data['purpose'] !== m.purpose) out('FR-5.2', 'record-mark', m.text, `The record has “${m.text}” as something else.`, `${m.purpose}, ${m.kind}`, `${str(e.data['purpose'])}, ${str(e.data['kind'])}`);
    if (!m.changes.length && shapeError(e.data['points'] as LatLng[], m.points) > PLACE_M) out('FR-5.2', 'record-mark', `place ${m.text}`, `The record has “${m.text}” in another place.`, m.points.map(fmt).join(' – '), (e.data['points'] as LatLng[]).map(fmt).join(' – '));
    const id = e.data['annotationId'];
    const updates = of('annotation.updated').filter((x) => x.data['annotationId'] === id);
    const removed = of('annotation.removed').filter((x) => x.data['annotationId'] === id);
    const wantUpdates = m.changes.filter((c) => c.what !== 'removed');
    const wantRemoved = m.changes.filter((c) => c.what === 'removed');
    if (m.outcome === 'sure' && (updates.length !== wantUpdates.length || removed.length !== wantRemoved.length))
      out('FR-5.2, 6.2', 'record-mark-changes', m.text, `The record does not have the changes of “${m.text}” as they were made.`, `${wantUpdates.length} changes, ${wantRemoved.length} removals`, `${updates.length} changes, ${removed.length} removals`);
    let last = e;
    updates.forEach((u, n) => {
      if (u.data['version'] !== n + 2) out('8.5, 6.2', 'record-mark-version', m.text, `The versions of “${m.text}” do not follow each other.`, `Version ${n + 2}`, `Version ${String(u.data['version'])}`);
      const c = wantUpdates[n];
      if (c && u.actor.id !== c.by) out('8.5', 'record-actor', `change ${m.text} ${n}`, `The record gives a change of “${m.text}” to the wrong person.`, d.name(c.by), u.actor.name);
      if (c?.what === 'grown' && (m.kind === 'area' || m.kind === 'sector') && areaOf(u.data['points'] as LatLng[]) <= areaOf(last.data['points'] as LatLng[])) out('6.2', 'record-mark-grown', m.text, `“${m.text}” was made bigger but the record has it no bigger.`, 'A larger area', 'Not larger');
      last = u;
    });
  }
  extra('annotation.created', (e) => d.marks.some((m) => m.text === e.data['label']), 'mark');

  for (const r of d.reports) {
    const e = same(r, of('report.created').filter((x) => x.data['note'] === r.text), 'report', 'FR-5.2');
    keep(r, e);
    if (!e) continue;
    const pos = e.data['position'] as LatLng | undefined;
    if (r.at && (!pos || distance(pos, r.at) > PLACE_M)) out('FR-4.4', 'record-report-place', r.text, `The record does not have where “${r.text}” was seen.`, fmt(r.at), fmt(pos));
    const photos = of('report.photo').filter((x) => x.data['reportId'] === e.data['reportId']);
    if (r.outcome === 'sure' && photos.length !== (r.photo ? 1 : 0)) out('FR-5.2', 'record-photo', r.text, `The record does not have the photo of “${r.text}” right.`, r.photo ? 'One photo' : 'No photo', `${photos.length} photos`);
  }
  extra('report.created', (e) => d.reports.some((r) => r.text === e.data['note']), 'report');

  for (const a of d.asks) {
    const e = same(a, of('request.created').filter((x) => x.data['note'] === a.text), 'request', 'FR-5.2');
    keep(a, e);
    if (!e) continue;
    if (e.data['kind'] !== a.kind) out('FR-5.2', 'record-ask', a.text, `The record has another kind of request for “${a.text}”.`, a.kind, str(e.data['kind']));
    const got = of('request.updated').filter((x) => x.data['requestId'] === e.data['requestId']).map((x) => `${str(x.data['status'])} by ${x.actor.name}`);
    const want = [a.acknowledgedBy && `acknowledged by ${d.name(a.acknowledgedBy)}`, a.doneBy && `done by ${d.name(a.doneBy)}`].filter(Boolean);
    if (a.outcome === 'sure' && got.join() !== want.join()) out('FR-5.2, 6.5', 'record-ask', `status ${a.text}`, `The record does not have what happened to the request “${a.text}”.`, want.join(', ') || 'no answer', got.join(', ') || 'no answer');
  }
  extra('request.created', (e) => d.asks.some((a) => a.text === e.data['note']), 'request');

  const areas = of('incident.area');
  const wantAreas = d.areas.filter((a) => a.outcome === 'sure');
  if (areas.length < wantAreas.length || areas.length > d.areas.length) out('FR-5.2, FR-2.4', 'record-area', '', 'The record does not have the changes of the incident area.', `${wantAreas.length}`, `${areas.length}`);
  for (const a of wantAreas) {
    const e = areas.find((x) => x.data['radiusM'] === a.radiusM && distance(x.data['center'] as LatLng, a.center) <= PLACE_M);
    if (!e) out('FR-5.2, FR-2.4', 'record-area', a.text, 'The record has the incident area in the wrong place or size.', `${fmt(a.center)}, ${a.radiusM} m`, areas.map((x) => `${fmt(x.data['center'] as LatLng)}, ${String(x.data['radiusM'])} m`).join('; '));
    keep(a, e);
  }
  const handed = of('owner.changed');
  if (handed.length !== d.owners.length - 1) out('FR-5.2, 6.7', 'record-owner', '', 'The record does not have who was in charge and when.', `${d.owners.length - 1} changes`, `${handed.length} changes`);

  // What was told to be done before something else was started must come first in the record.
  for (const a of order) for (const b of order) if (a.deed.confirmed && a.deed.confirmed < b.deed.from && a.seq > b.seq) out('8.5, 6.8', 'record-order', `${a.deed.text}`, `The record has “${a.deed.text}” after “${b.deed.text}”, but it came first.`, 'The order in which it happened', `Events ${a.seq} and ${b.seq}`);

  // ---- 4. Positions of people, drones, and what the simulator did.
  for (const e of of('participant.location')) {
    const f = d.people.get(str(e.data['participantId']));
    const pos = e.data['position'] as LatLng;
    if (!f || !pos) continue;
    const from = e.serverTs - FRESHNESS_THRESHOLDS.location.liveAgeMs - slack;
    const ok = f.places.some((p, n) => p.t <= e.serverTs + slack && (f.places[n + 1]?.t ?? Infinity) >= from && distance(p.at, pos) <= METRES);
    const anywhere = f.places.some((p) => distance(p.at, pos) <= METRES);
    // A position written down while the line was gone may arrive late; then it only has to be a real one.
    const late = f.cuts.some((c) => c.from <= e.serverTs + slack && (c.to ?? Infinity) >= from);
    if (!(ok || (late && anywhere))) out('FR-5.2, FR-2.2', 'record-location', f.id, `The record has ${f.name} in a place where they were not.`, fmt(f.places.at(-1)?.at), `${fmt(pos)} at ${new Date(e.serverTs).toISOString()}`);
  }
  for (const f of d.people.values()) {
    if (!f.sharing) continue;
    f.places.forEach((p, n) => {
      const end = Math.min(f.places[n + 1]?.t ?? Infinity, inc.endedAt ?? Infinity, ...f.leftAt.filter((x) => x > p.t));
      const broken = f.cuts.some((c) => c.from < end && (c.to ?? Infinity) > p.t) || d.faultNear(end, 0, ['socket-refuse', 'socket-kick']);
      const prev = f.places[n - 1];
      if (end - p.t < 8000 || broken || (prev && distance(prev.at, p.at) < 6)) return;
      if (!of('participant.location').some((e) => e.data['participantId'] === f.id && e.serverTs >= p.t - slack && e.serverTs <= end + slack && distance(e.data['position'] as LatLng, p.at) <= METRES))
        out('FR-5.2', 'record-location', `missing ${f.id}`, `The record does not have where ${f.name} was.`, `${fmt(p.at)} for ${secs(end - p.t)}`, 'No such position');
    });
  }

  const samples = of('drone.sample');
  for (const e of samples) {
    const id = str(e.data['deviceId']);
    const pos = e.data['position'] as LatLng | undefined;
    if (!pos || scene.truth.hasGapIn(e.serverTs - 4000, e.serverTs + 500)) continue;
    const off = scene.truth.distanceToPath(id, pos, e.serverTs - FRESHNESS_THRESHOLDS.telemetry.liveAgeMs - slack, e.serverTs + slack);
    if (Number.isFinite(off) && off > METRES) out('FR-5.2, FR-2.3', 'record-drone', id, `The record has ${id} where it was not.`, `Within ${METRES} m of its real path`, `${Math.round(off)} m away (event ${e.seq})`);
    const t = scene.truth.between(id, e.serverTs - 3000, e.serverTs + slack);
    const b = e.data['battery'];
    if (t.length && typeof b === 'number' && !t.some((x) => Math.abs(x.battery - b) <= 1)) out('FR-5.2', 'record-drone', `battery ${id}`, `The record has the wrong battery for ${id}.`, `${t.at(-1)!.battery} %`, `${b} %`);
  }
  const offline = d.faults.filter((f) => f.kind === 'sim-offline');
  for (const a of of('drone.attached')) {
    const id = str(a.data['deviceId']);
    const detached = of('drone.detached').find((x) => x.data['deviceId'] === id && x.seq > a.seq);
    const end = detached?.serverTs ?? head?.serverTs ?? 0;
    const times = [a.serverTs, ...samples.filter((x) => x.data['deviceId'] === id && x.serverTs >= a.serverTs && x.serverTs <= end).map((x) => x.serverTs), end];
    for (let n = 1; n < times.length; n++) {
      const from = times[n - 1]!;
      const to = times[n]!;
      if (offline.some((f) => f.from < to && (f.to ?? Infinity) + 8000 > from)) continue;
      const path = scene.truth.between(id, from, to);
      const flown = path.length > 1 ? Math.max(...path.map((x) => distance(x, path[0]!))) : 0;
      // At rest every 10 s, moving about every second (CONTRACT). Half again as much for a busy machine.
      if (to - from > 15_000 || (to - from > 4000 && flown > 60)) out('FR-5.2', 'record-drone-activity', id, `The record has a hole in what ${id} did.`, 'A sample every 10 s at rest, about every second in flight', `${secs(to - from)} without one${flown > 1 ? `, it moved ${Math.round(flown)} m` : ''}`);
    }
  }

  const sim = of('sim.event').map((e) => ({ t: e.serverTs, text: JSON.stringify(e.data) }));
  for (const f of d.faults) {
    if (f.kind === 'video-stopped' || f.from < inc.startedAt || (inc.endedAt && f.from > inc.endedAt - 1000)) continue;
    const hits = sim.filter((x) => x.text.includes(f.kind) && x.t >= f.from - slack && x.t <= f.from + 2000);
    if (hits.length === 0) out('FR-5.2', 'record-sim', f.kind, `The record does not have the simulator event “${f.kind}”.`, `At ${new Date(f.from).toISOString()}`, 'Not there');
  }
  return rec;
}

function near(t: number, from: number, to: number, slack: number): boolean {
  return t >= from - slack && t <= to + slack;
}

function checkReceipts(
  scene: Scene,
  ev: RecordEvent[],
  sent: RecordEvent,
  m: Scene['diary']['said'][number],
  out: (requirement: string, rule: string, key: string, sentence: string, expected: string, observed: string) => void,
): void {
  const d = scene.diary;
  const inc = d.incident!;
  const recipients = (sent.data['recipients'] as string[]) ?? [];
  const mine = ev.filter((e) => e.type === 'message.receipt' && e.data['messageId'] === sent.data['messageId']);
  const seen = new Set<string>();
  for (const r of mine) {
    const who = str(r.data['participantId']);
    const key = `${who}|${str(r.data['state'])}`;
    if (seen.has(key)) out('8.5', 'record-receipt', `twice ${m.text} ${key}`, `The record says twice that ${d.name(who)} got or answered “${m.text}”.`, 'Once', 'Twice');
    seen.add(key);
    // Who came later can read what was said to everyone, and then a receipt of theirs is true.
    if (r.actor.id !== who || !(recipients.includes(who) || entitled(scene, m.text, who))) out('8.5, 6.4', 'record-receipt', `who ${m.text} ${who}`, `The record has a receipt for “${m.text}” from somebody it was not sent to.`, recipients.map((x) => d.name(x)).join(', '), `${d.name(who)} (written by ${r.actor.name})`);
    if (r.seq < sent.seq) out('8.5', 'record-receipt', `before ${m.text}`, `A receipt for “${m.text}” comes before the message.`, 'After it', `Event ${r.seq}`);
    if (r.data['state'] === 'ack' && !m.acks.some((a) => a.by === who)) out('6.4, 8.5', 'record-ack-false', `${m.text} ${who}`, `The record says that ${d.name(who)} acknowledged “${m.text}”, but they never did.`, 'No acknowledgement', new Date(r.serverTs).toISOString());
  }
  for (const a of m.acks) if (!seen.has(`${a.by}|ack`) && scene.persons.find((p) => p.id === a.by)?.wire.mode === 'ok') out('6.4, FR-5.2', 'record-ack', `${m.text} ${a.by}`, `${d.name(a.by)} acknowledged “${m.text}”, but the record does not have it.`, 'One acknowledgement', 'None');
  for (const id of m.recipients) {
    const p = scene.persons.find((x) => x.id === id);
    // Only who certainly had the message on the screen for a while before the end.
    const had = p?.sawMessage.get(m.text);
    if (had === undefined || (inc.endedAt ?? 0) - had < 4000) continue;
    if (!['delivered', 'read', 'ack'].some((s) => seen.has(`${id}|${s}`))) out('6.4', 'record-delivered', `${m.text} ${id}`, `“${m.text}” reached ${d.name(id)}, but nobody can see that it did.`, 'A receipt', 'None');
  }
}
