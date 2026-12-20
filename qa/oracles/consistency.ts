/**
 * Does everybody work from the same picture (G2, FR-2.x, FR-4.x)?
 *
 * Two comparisons:
 * 1. each screen against the diary: what the test did must be there, once, as it was done, and nothing else;
 * 2. all screens against each other.
 *
 * Only people whose line has been good for SETTLE_MS take part, and only deeds older than SETTLE_MS count
 * (SETTLE_MS: one sign-of-life period of 2 s plus 1 s to draw, see lib/config.ts).
 *
 * Tolerance for places: a person presses whole pixels and we work out the place from markers that are
 * known to half a pixel. Both errors together stay below 3 pixels, so the limit is 3 pixels in metres at
 * the zoom of the person who pressed, and at least 3 m.
 */
import { SETTLE_MS } from '../lib/config.ts';
import type { Finding } from '../lib/ledger.ts';
import type { Shown } from '../lib/types.ts';
import { distance, fmt, short } from '../lib/util.ts';
import type { Person } from '../fixtures/participants.ts';
import type { Scene } from '../fixtures/scene.ts';
import { shapeError } from './geo.ts';

/** Pixels on the widest zoom we use are about 2.4 m: three of them. */
export const PLACE_M = 8;

type Out = (f: Omit<Finding, 'who' | 'key'> & { key: string }) => void;

const old = (scene: Scene, t: number | undefined): boolean => t !== undefined && scene.truth.clock.now() - t > SETTLE_MS;

/** May this person read this message? The sender, the recipients, and for "everyone" also who came later. */
export function entitled(scene: Scene, text: string, personId: string): boolean {
  const m = scene.diary.said.find((x) => x.text === text);
  if (!m) return false;
  return m.by === personId || m.recipients.includes(personId) || m.to === 'all';
}

export function screenAgainstDiary(scene: Scene, p: Person, s: Shown, out: Out): void {
  const d = scene.diary;

  // --- messages
  const count = new Map<string, number>();
  for (const m of s.messages) count.set(m.body, (count.get(m.body) ?? 0) + 1);
  for (const m of d.said) {
    const n = count.get(m.text) ?? 0;
    const may = entitled(scene, m.text, p.id);
    if (n > 1) out({ requirement: 'FR-4.2', rule: 'message-once', key: `twice|${m.text}`, sentence: `The message “${m.text}” appears ${n} times.`, expected: 'Once', observed: `${n} times` });
    if (!may && n > 0) out({ requirement: 'FR-4.2, 8.4', rule: 'private-message', key: `private|${m.text}`, sentence: `${p.name} can read a message that was not sent to them.`, expected: `Only ${d.name(m.by)} and the people addressed can read “${m.text}”`, observed: 'It is on the screen' });
    if (!may && p.wire.heardText(m.text)) out({ requirement: 'FR-4.2, 8.4', rule: 'private-message-sent', key: `private-wire|${m.text}`, sentence: `A private message was sent to the browser of ${p.name}, who is not addressed.`, expected: `“${m.text}” never reaches this browser`, observed: 'It arrived over the network' });
    if (may && n === 0 && old(scene, m.confirmed)) out({ requirement: 'FR-4.2', rule: 'message-arrives', key: `missing|${m.text}`, sentence: `${p.name} does not see a message that ${d.name(m.by)} was told had been sent.`, expected: `“${m.text}” within ${SETTLE_MS / 1000} s`, observed: 'Not there' });
    if (n > 0) {
      const seen = s.messages.find((x) => x.body === m.text)!;
      if (seen.by !== m.by || seen.byName !== d.name(m.by) || seen.urgent !== m.urgent)
        out({ requirement: 'FR-4.4', rule: 'message-right', key: `wrong|${m.text}`, sentence: `The message “${m.text}” is shown with the wrong sender or urgency.`, expected: `${d.name(m.by)}, ${m.urgent ? 'urgent' : 'not urgent'}`, observed: `${seen.byName}, ${seen.urgent ? 'urgent' : 'not urgent'}` });
    }
  }
  for (const m of s.messages)
    if (!d.said.some((x) => x.text === m.body)) out({ requirement: 'FR-4.4, 8.5', rule: 'message-nobody-sent', key: `unknown|${m.body}`, sentence: 'There is a message that nobody wrote.', expected: 'Only messages people sent', observed: `“${short(m.body, 80)}” by ${m.byName}` });

  // --- marks
  const labels = new Map<string, number>();
  for (const a of s.annotations) if (!a.removed) labels.set(a.label, (labels.get(a.label) ?? 0) + 1);
  for (const m of d.marks) {
    const n = labels.get(m.text) ?? 0;
    const a = s.annotations.find((x) => x.label === m.text && !x.removed);
    const lastChange = m.changes.at(-1)?.at;
    if (n > 1) out({ requirement: 'FR-4.3', rule: 'mark-once', key: `mark-twice|${m.text}`, sentence: `“${m.text}” is on the map ${n} times.`, expected: 'Once', observed: `${n} times` });
    if (m.removed && a && a.drawn && old(scene, lastChange)) out({ requirement: '6.2, FR-4.3', rule: 'mark-removed', key: `mark-still|${m.text}`, sentence: `“${m.text}” was removed but ${p.name} still sees it on the map.`, expected: 'Gone', observed: `Version ${a.version} is drawn` });
    if (m.removed || m.outcome !== 'sure') continue;
    if (!old(scene, Math.max(m.confirmed ?? Infinity, lastChange ?? 0))) continue;
    if (!a || !a.drawn) {
      out({ requirement: 'FR-4.3', rule: 'mark-arrives', key: `mark-missing|${m.text}`, sentence: `${p.name} does not see “${m.text}”, which ${d.name(m.by)} put on the map.`, expected: `Drawn within ${SETTLE_MS / 1000} s`, observed: a ? 'In the list but not drawn' : 'Not there' });
      continue;
    }
    if (a.version !== m.version) out({ requirement: '6.2, FR-2.4', rule: 'mark-version', key: `mark-version|${m.text}|${m.version}`, sentence: `${p.name} sees an old version of “${m.text}”.`, expected: `Version ${m.version}`, observed: `Version ${a.version}` });
    if (a.kind !== m.kind || a.purpose !== m.purpose || (a.team ?? undefined) !== m.team)
      out({ requirement: 'FR-4.3', rule: 'mark-right', key: `mark-wrong|${m.text}`, sentence: `“${m.text}” is shown as something else.`, expected: [m.purpose, m.kind, m.team].filter(Boolean).join(', '), observed: [a.purpose, a.kind, a.team].filter(Boolean).join(', ') });
    // After "make it bigger" the corners have moved on purpose; then only the other screens can tell.
    const lastWhat = m.changes.at(-1)?.what;
    if (lastWhat !== 'grown' && a.version === m.version) {
      const off = shapeError(a.drawn, m.points);
      if (off > PLACE_M) out({ requirement: 'FR-4.3', rule: 'mark-place', key: `mark-place|${m.text}|${m.version}`, sentence: `“${m.text}” is not where ${d.name(m.by)} put it.`, expected: m.points.map(fmt).join(' – '), observed: `${a.drawn.map(fmt).join(' – ')} (${Math.round(off)} m off)` });
    }
  }
  for (const a of s.annotations)
    if (!a.removed && !d.marks.some((m) => m.text === a.label)) out({ requirement: 'FR-4.3, 8.5', rule: 'mark-nobody-made', key: `mark-unknown|${a.label}`, sentence: 'There is a mark on the map that nobody made.', expected: 'Only marks people made', observed: a.label });

  // --- reports
  const notes = new Map<string, number>();
  for (const r of s.reports) notes.set(r.note, (notes.get(r.note) ?? 0) + 1);
  for (const r of d.reports) {
    const n = notes.get(r.text) ?? 0;
    const seen = s.reports.find((x) => x.note === r.text);
    if (n > 1) out({ requirement: 'FR-4.1', rule: 'report-once', key: `report-twice|${r.text}`, sentence: `The report “${r.text}” appears ${n} times.`, expected: 'Once', observed: `${n} times` });
    if (r.outcome !== 'sure' || !old(scene, r.confirmed)) continue;
    if (!seen) {
      out({ requirement: 'FR-4.1', rule: 'report-arrives', key: `report-missing|${r.text}`, sentence: `${p.name} does not see what ${d.name(r.by)} reported.`, expected: `“${r.text}” within ${SETTLE_MS / 1000} s`, observed: 'Not there' });
      continue;
    }
    if (seen.by !== r.by) out({ requirement: 'FR-4.4', rule: 'report-right', key: `report-by|${r.text}`, sentence: `The report “${r.text}” is shown under the wrong person.`, expected: d.name(r.by), observed: d.name(seen.by) });
    if (r.photo && !seen.hasPhoto) out({ requirement: 'FR-4.1', rule: 'report-photo', key: `report-photo|${r.text}`, sentence: `The photo of “${r.text}” did not reach ${p.name}.`, expected: 'With photo', observed: 'Without photo' });
    if (r.at && (!seen.position || distance(seen.position, r.at) > PLACE_M))
      out({ requirement: 'FR-4.4', rule: 'report-place', key: `report-place|${r.text}`, sentence: `The report “${r.text}” is not tied to where it was made.`, expected: fmt(r.at), observed: fmt(seen.position) });
  }
  for (const r of s.reports) if (!d.reports.some((x) => x.text === r.note)) out({ requirement: 'FR-4.1, 8.5', rule: 'report-nobody-made', key: `report-unknown|${r.note}`, sentence: 'There is a report that nobody made.', expected: 'Only reports people made', observed: r.note });

  // --- requests to the drone team: the one who asked and the one who runs the incident
  for (const a of d.asks) {
    const id = p.askId(a) ?? scene.persons.map((x) => x.askId(a)).find(Boolean);
    const hits = s.requests.filter((x) => x.id === id);
    const mine = a.by === p.id || d.owner() === p.id;
    if (hits.length > 1) out({ requirement: '6.5', rule: 'ask-once', key: `ask-twice|${a.text}`, sentence: `The request “${a.text}” appears twice.`, expected: 'Once', observed: String(hits.length) });
    if (!mine || a.outcome !== 'sure' || !old(scene, Math.max(a.confirmed ?? Infinity, d.lastDeed))) continue;
    const want = a.doneBy ? 'done' : a.acknowledgedBy ? 'acknowledged' : 'open';
    if (hits[0]?.status !== want) out({ requirement: '6.5', rule: 'ask-status', key: `ask-status|${a.text}|${want}`, sentence: `${p.name} does not see where the request “${a.text}” stands.`, expected: want, observed: hits[0]?.status ?? 'not there' });
  }

  // --- where the incident is, who runs it
  const area = d.areas.filter((a) => a.outcome === 'sure').at(-1);
  if (area && old(scene, area.confirmed)) {
    const seen = s.incident.area;
    if (!seen || seen.radiusM !== area.radiusM || distance(seen.center, area.center) > PLACE_M)
      out({ requirement: 'FR-2.4', rule: 'area-right', key: `area|${area.radiusM}`, sentence: `${p.name} sees the incident in the wrong place or size.`, expected: `${fmt(area.center)}, ${area.radiusM} m`, observed: seen ? `${fmt(seen.center)}, ${seen.radiusM} m` : 'no area' });
  }
  const owner = d.owners.at(-1);
  if (owner && old(scene, owner.at) && s.incident.ownerId !== owner.id)
    out({ requirement: '6.7', rule: 'owner-right', key: `owner|${owner.id}`, sentence: `${p.name} sees the wrong person in charge.`, expected: d.name(owner.id), observed: d.name(s.incident.ownerId) });
}

/** A short text for everything two people must agree on. Differences between these texts are differences between the screens. */
export function commonView(s: Shown): Map<string, string> {
  const v = new Map<string, string>();
  const put = (k: string, x: unknown): void => void v.set(k, typeof x === 'string' ? x : JSON.stringify(x));
  for (const p of s.people) put(`person ${p.name}`, `${p.team ?? 'no team'}, ${p.presence}`);
  for (const d of s.drones) if (d.attached) put(`drone ${d.id}`, d.name);
  for (const a of s.annotations) if (!a.removed) put(`mark ${a.label}`, { version: a.version, kind: a.kind, purpose: a.purpose, team: a.team, at: a.drawn?.map((x) => [x.lat.toFixed(6), x.lng.toFixed(6)]) });
  for (const r of s.reports) put(`report ${r.note}`, { by: r.by, photo: r.hasPhoto });
  put('incident name', s.incident.name);
  put('owner', s.incident.ownerId);
  put('incident area', s.incident.area ? [s.incident.area.center.lat.toFixed(6), s.incident.area.center.lng.toFixed(6), s.incident.area.radiusM] : 'none');
  put('started', s.incident.startedAt);
  return v;
}

export function screensAgainstEachOther(a: { p: Person; s: Shown }, b: { p: Person; s: Shown }, out: Out): void {
  const va = commonView(a.s);
  const vb = commonView(b.s);
  for (const k of new Set([...va.keys(), ...vb.keys()])) {
    const x = va.get(k) ?? 'not there';
    const y = vb.get(k) ?? 'not there';
    if (x !== y)
      out({
        requirement: k.startsWith('person') ? 'FR-1.4, FR-2.2' : k.startsWith('drone') ? 'FR-2.3' : k.startsWith('mark') ? 'FR-4.3, 6.2' : k.startsWith('report') ? 'FR-4.1' : 'FR-2.1, FR-2.4',
        rule: 'same-picture',
        key: `same|${k}`,
        sentence: `${a.p.name} and ${b.p.name} do not see the same: ${k}.`,
        expected: `The same on both screens within ${SETTLE_MS / 1000} s`,
        observed: `${a.p.name}: ${short(x, 200)} / ${b.p.name}: ${short(y, 200)}`,
      });
  }
}
