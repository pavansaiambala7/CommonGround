/**
 * Which freshness labels are right at a moment (requirements §8.1).
 *
 * The rule itself is the product's one shared table, protocol/src/freshness.ts. What goes into it comes
 * from us: when each value reached this browser (measured on the wire), whether the line was up, whether
 * the source was really there (our own faults, the simulator), and for video our own look at the picture.
 *
 * Tolerances, and where they come from:
 * - REPAINT_MS 500: the label is a picture of a clock-driven value. A screen that redraws at least twice a
 *   second is as good as immediate for a person; a label may lag by one such redraw.
 * - DELIVERY_MS 100: from "passed our interceptor" to "handled by the page"; also the pause between two
 *   measurements of that delay, so a delay that starts in between is never missed.
 * - the measured error of our copy of the server clock (some tens of ms), and
 * - the measured time the page could not run at all because the machine was busy, and
 * - the measured time a message needs to reach the page right now (longest of the last 4 s).
 * - IMPROVE_AFTER_MS: a better label is shown only after it has held for 1 s. This works in one direction
 *   only: a label may be worse than the raw state for that second, never better.
 * All labels that were right at some moment inside that span are accepted; nothing else.
 */
import { classify, FRESHNESS_THRESHOLDS, freshnessRank, IMPROVE_AFTER_MS, worstOf, type FreshnessState } from '../../protocol/src/freshness.ts';
import type { Person } from '../fixtures/participants.ts';
import type { Scene } from '../fixtures/scene.ts';
import type { PageSample } from '../invariants/sample.ts';
import type { LocSample, Sample } from '../fixtures/wire.ts';

export const REPAINT_MS = 500;
export const DELIVERY_MS = 100;

/** When the line, the simulator or the presence of `id` changed, as this browser heard it. */
export function turnsOf(p: Person, id: string): number[] {
  return [...p.wire.link, ...p.wire.sim, ...(p.wire.presence.get(id) ?? []), ...(p.wire.attached.get(id) ?? [])].map((c) => c.t);
}

/** How much later than we think the page may have handled a message. */
export const lateOf = (s: PageSample): number => s.stall + s.lag;

export const marginOf = (scene: Scene, s: PageSample): number => REPAINT_MS + DELIVERY_MS + scene.truth.clock.error + s.stall + s.lag;

/** The labels that may be on the screen at `t`, given the raw state at every moment. */
/** `turns`: moments when something changed. A state that lasted a few ms still makes a careful label stay for a second. */
export function acceptable(raw: (t: number) => FreshnessState[], t: number, margin: number, turns: number[] = []): Set<FreshnessState> {
  const recent = new Set<FreshnessState>();
  for (const x of turns) if (x >= t - margin && x <= t) for (const s of raw(x)) recent.add(s);
  for (let x = t - margin; x <= t; x += 50) for (const s of raw(x)) recent.add(s);
  for (const s of raw(t)) recent.add(s);
  const best = Math.min(...[...recent].map(freshnessRank));
  const ok = new Set(recent);
  for (const x of turns) if (x >= t - margin - IMPROVE_AFTER_MS - 100 && x < t - margin) for (const s of raw(x)) if (freshnessRank(s) >= best) ok.add(s);
  for (let x = t - margin - IMPROVE_AFTER_MS - 100; x < t - margin; x += 50) for (const s of raw(x)) if (freshnessRank(s) >= best) ok.add(s);
  return ok;
}

function newest(list: Sample[] | undefined, t: number): Sample | undefined {
  let best: Sample | undefined;
  for (let i = (list?.length ?? 0) - 1, n = 0; i >= 0 && n < 60; i--, n++) {
    const s = list![i]!;
    if (s.arrived <= t && (!best || s.serverTs > best.serverTs)) best = s;
  }
  return best;
}

/** Nothing at all for longer than the promised sign of life: the page may already say "disconnected". */
const quiet = (p: Person, t: number): boolean => p.wire.silences.some((s) => t - s.heard > 2000 && t <= (s.to ?? Infinity));

/** Raw state of one value of one drone, as this browser could know it at `t`. */
export function rawTelemetry(p: Person, device: string, attribute: string, t: number, late = 0): FreshnessState[] {
  const s = newest(p.wire.samples.get(`${device}|${attribute}`), t);
  const attached = [...(p.wire.attached.get(device) ?? [])].reverse().find((c) => c.t <= t)?.v;
  const sim = [...p.wire.sim].reverse().find((c) => c.t <= t)?.v ?? true;
  const judge = (receivedAt: number | undefined): FreshnessState =>
    classify({ kind: 'telemetry', now: t, serverTs: s?.serverTs ?? null, receivedAt, exists: attached !== false, viewerConnected: p.wire.linkAt(t), sourceConnected: sim });
  return withLate(judge, s?.receivedAt, late, quiet(p, t));
}

/**
 * The page may have handled a message up to `late` ms after we passed it on (measured: the page was busy).
 * Then it counts a longer delivery than we do. That can only make the label more careful, never better.
 */
function withLate(judge: (receivedAt: number | undefined) => FreshnessState, receivedAt: number | undefined, late: number, isQuiet: boolean): FreshnessState[] {
  const state = judge(receivedAt);
  const out = [state];
  const later = receivedAt === undefined ? state : judge(receivedAt + late);
  if (later !== state) out.push(later);
  if (isQuiet && state !== 'unavailable') out.push('disconnected');
  return out;
}

/** Did the newest sample this browser had at `t` contain the field at all? `key` is `<attribute>.<path>`. */
export function hasField(p: Person, device: string, key: string, t: number): boolean {
  const [a, ...path] = key.split('.') as [string, ...string[]];
  let v: unknown = newest(p.wire.samples.get(`${device}|${a}`), t)?.payload;
  for (const k of path) v = v !== null && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
  return v !== undefined && v !== null;
}

const CARD = ['global_position', 'battery', 'flight_status'];

/** Labels that stand for the drone as a whole: its position, or the oldest of position, battery and status. */
export function rawDrone(p: Person, device: string, t: number, late = 0): FreshnessState[] {
  const each = CARD.map((a) => rawTelemetry(p, device, a, t, late));
  return [...each[0]!, worstOf(each.map((e) => e[0]!)), ...each.flatMap((e) => e.slice(1))];
}

/** Where the label must be `disconnected` or `unavailable` because of what the test did, whatever the wire says. */
export function droneSourceGone(scene: Scene, device: string, t: number): 'disconnected' | 'unavailable' | undefined {
  // One second for the server to notice the closed connection and pass it on.
  const removed = scene.diary.dronesRemoved.find((d) => d.id === device);
  if (removed && t - removed.at > 2000) return 'unavailable';
  const off = scene.diary.faultsAt(t, ['sim-offline'])[0];
  return off && t - off.from > 1000 + REPAINT_MS + 500 ? 'disconnected' : undefined;
}

export function rawPerson(viewer: Person, id: string, t: number, late = 0): FreshnessState[] {
  const list = viewer.wire.locations.get(id);
  let last: LocSample | undefined;
  for (const l of list ?? []) if (l.arrived <= t && (!last || l.serverTs >= last.serverTs)) last = l;
  const pres = [...(viewer.wire.presence.get(id) ?? [])].reverse().find((c) => c.t <= t)?.v ?? 'connected';
  const off = (viewer.wire.sharingOff.get(id) ?? []).some((c) => c.t <= t);
  const judge = (receivedAt: number | undefined): FreshnessState =>
    classify({ kind: 'location', now: t, serverTs: last?.serverTs ?? null, receivedAt, exists: pres !== 'left' && !off, viewerConnected: viewer.wire.linkAt(t), sourceConnected: pres === 'connected' });
  return withLate(judge, last?.receivedAt, late, quiet(viewer, t));
}

/**
 * Video: how long ago did the picture last become a different picture, by our own measurement in the page.
 * The line to the incident and the line to the video are two different lines, so while the first is down
 * both "live" (the picture moves) and "disconnected" are honest.
 */
export function rawVideo(p: Person, s: PageSample, toServer: (local: number) => number, t: number, cut?: { until: number }): FreshnessState[] {
  const w = s.watch;
  const linkUp = p.wire.linkAt(t);
  const changes = w?.changes.map(toServer).filter((c) => c <= t) ?? [];
  const last = changes.at(-1);
  // No picture has been shown yet: anything that does not claim to be current.
  if (!w || last === undefined) return ['unavailable', 'disconnected', 'stale'];
  const state = classify({ kind: 'video', now: t, serverTs: last, viewerConnected: true, sourceConnected: true });
  const out: FreshnessState[] = [state];
  // Two observers look at the same picture: we every 100 ms, the page at least twice a second. They can
  // disagree by REPAINT_MS + 100 about when it last changed. That counts only towards the careful side.
  const careful = classify({ kind: 'video', now: t + REPAINT_MS + 100, serverTs: last, viewerConnected: true, sourceConnected: true });
  if (careful !== state) out.push(careful);
  // One picture after a long pause is a stream that starts again. "Updating" needs a second one. A page may
  // wait for it; a page that does not is fine too.
  const before = changes.at(-2);
  if (before !== undefined && last - before > FRESHNESS_THRESHOLDS.video.staleAgeMs) out.push('stale', 'disconnected');
  if (!linkUp) out.push('disconnected');
  // An old picture: the source may be known to be gone, which says more than "stale".
  if (state === 'stale') out.push('disconnected', 'unavailable');
  // We took the stream away ourselves: "disconnected" or "unavailable" is the exact word of §8.1 for that,
  // however few seconds ago the last picture came. Not any more once new pictures come.
  if (cut && (state !== 'live' || last <= cut.until)) out.push('disconnected', 'unavailable');
  return out;
}

/** For the report: how the picture moved lately. */
export function motion(s: PageSample): string {
  const w = s.watch;
  const c = w?.changes.slice(-40) ?? [];
  if (!w || !c.length) return 'no picture yet';
  const gaps = c.slice(1).map((x, i) => x - c[i]!);
  return `picture last changed ${((s.now - c.at(-1)!) / 1000).toFixed(1)} s ago, longest pause before that ${(Math.max(0, ...gaps) / 1000).toFixed(1)} s; pauses between the last changes, newest first: ${gaps.slice(-8).reverse().map((g) => (g / 1000).toFixed(1)).join(', ')} s`;
}

export const list = (s: Set<FreshnessState>): string => [...s].join(' or ');
