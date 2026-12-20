/**
 * Is a marker where the thing really is (FR-2.2, FR-2.3)?
 *
 * A marker may be as old as its label admits, not older: "live" means a place where the drone was within
 * the last 2.5 s, "delayed" within 5 s, "stale" or "disconnected" somewhere it was earlier.
 * We measure the distance from the marker to the path the thing really took in that span.
 *
 * Tolerance: METRES = 3. The simulator snapshot and the telemetry come from the same step of the same
 * simulation (checked: 0.00 m apart), so this only has to cover rounding of shown coordinates
 * (5 decimals = 1.1 m) and a straight line between two snapshots on a curve.
 */
import { FRESHNESS_THRESHOLDS } from '../../protocol/src/freshness.ts';
import type { Diary } from '../fixtures/diary.ts';
import type { Truth } from '../fixtures/truth.ts';
import type { FreshnessState, LatLng } from '../lib/types.ts';
import { distance } from '../lib/util.ts';

export const METRES = 3;

export function maxAge(kind: 'telemetry' | 'location', label: FreshnessState): number {
  const t = FRESHNESS_THRESHOLDS[kind];
  return label === 'live' ? t.liveAgeMs : label === 'delayed' ? t.staleAgeMs : Infinity;
}

/** Distance in metres from where the drone is drawn to where it really was in the time its label allows. */
export function droneError(truth: Truth, id: string, at: LatLng, label: FreshnessState, t: number, margin: number): number {
  return truth.distanceToPath(id, at, t - maxAge('telemetry', label) - margin, t + margin);
}

/** The same for a person: the places their phone was at in that time. */
export function personError(diary: Diary, id: string, at: LatLng, label: FreshnessState, t: number, margin: number): number {
  const places = diary.people.get(id)?.places ?? [];
  const from = t - maxAge('location', label) - margin;
  let best = Infinity;
  places.forEach((p, i) => {
    const until = places[i + 1]?.t ?? Infinity;
    if (p.t <= t && until >= from) best = Math.min(best, distance(p.at, at));
  });
  return best;
}

export interface Placed {
  name: string;
  x: number;
  y: number;
  real: LatLng;
}

/**
 * Left of, right of, above and below must be the same on the screen as in the world. Pairs closer than
 * 10 px are skipped: they touch each other and their order is not something a person reads.
 * `slackM` is how far the faster of the two may have moved since the marker was drawn.
 */
export function wrongOrder(list: Placed[], slackM: number): string | undefined {
  for (const a of list) {
    for (const b of list) {
      if (a === b) continue;
      const e = (b.real.lng - a.real.lng) * 111_320 * Math.cos((a.real.lat * Math.PI) / 180);
      const n = (b.real.lat - a.real.lat) * 110_574;
      if (b.x - a.x > 10 && e < -slackM) return `${b.name} is drawn right of ${a.name}, but is really ${Math.round(-e)} m further west`;
      if (b.y - a.y > 10 && n > slackM) return `${b.name} is drawn below ${a.name}, but is really ${Math.round(n)} m further north`;
    }
  }
  return undefined;
}

/** Largest distance between matching corners of two shapes. Infinity when they have a different number of corners. */
export function shapeError(a: LatLng[], b: LatLng[]): number {
  if (a.length !== b.length) return Infinity;
  return Math.max(0, ...a.map((p, i) => distance(p, b[i]!)));
}

/** Area of a shape in square metres. */
export function areaOf(p: LatLng[]): number {
  const o = p[0];
  if (!o) return 0;
  const k = Math.cos((o.lat * Math.PI) / 180) * 111_320;
  let s = 0;
  p.forEach((a, i) => {
    const b = p[(i + 1) % p.length]!;
    s += (a.lng - o.lng) * k * ((b.lat - o.lat) * 110_574) - (b.lng - o.lng) * k * ((a.lat - o.lat) * 110_574);
  });
  return Math.abs(s) / 2;
}
