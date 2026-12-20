/**
 * Do the numbers shown for a drone belong to that drone, now (FR-3.2, FR-3.3)?
 *
 * Truth 1: the simulator snapshot (battery, height, position, heading). Faults of the socket do not touch it.
 * Truth 2: for all other fields, what the drone itself reports on its raw topics.
 * A shown value is right when the drone really had it at some moment the label allows (see geo.ts).
 *
 * Tolerance: one unit of the last digit shown, because a screen may round or cut off.
 */
import type { Truth } from '../fixtures/truth.ts';
import type { FreshnessState } from '../lib/types.ts';
import { maxAge } from './geo.ts';

const SNAPSHOT: Record<string, 'battery' | 'height' | 'lat' | 'lng' | 'heading'> = {
  'battery.percent': 'battery',
  'global_position.position.height': 'height',
  'global_position.position.latitude': 'lat',
  'global_position.position.longitude': 'lng',
  'attitude.yaw': 'heading',
};

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

/** Does the text on the screen say this value? `undefined`: we cannot tell (for example a translated word). */
export function says(text: string, raw: unknown, windCode = false): boolean | undefined {
  const s = text.trim().toLowerCase();
  if (typeof raw === 'boolean') {
    if (/^(yes|on|true)$/.test(s)) return raw;
    if (/^(no|off|false)$/.test(s)) return !raw;
    return undefined;
  }
  if (typeof raw === 'number') {
    const c = COMPASS.indexOf(s.replace(/\s+/g, '-'));
    // Docks report the wind as a number from 1 (north) to 8 (north-west), clockwise; headings are degrees.
    if (c >= 0 && windCode) return raw === c + 1;
    if (c >= 0) return Math.abs(((raw - c * 45 + 540) % 360) - 180) <= 23.5;
    const time = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*min)?\s*(?:(\d+)\s*s)?$/.exec(s);
    if (time && (time[1] || time[2] || time[3])) {
      const shown = Number(time[1] ?? 0) * 3600 + Number(time[2] ?? 0) * 60 + Number(time[3] ?? 0);
      return Math.abs(shown - raw) <= (time[3] ? 1 : 60);
    }
    const m = /^-?[\d,]*\.?\d+/.exec(s.replace('−', '-'));
    if (!m) return undefined;
    const n = Number(m[0].replaceAll(',', ''));
    const unit = 10 ** -(m[0].split('.')[1]?.length ?? 0);
    return Math.abs(n - raw) <= unit * 1.0001;
  }
  if (typeof raw === 'string') return s === raw.toLowerCase() ? true : undefined;
  return undefined;
}

function dig(o: unknown, path: string[]): unknown {
  let x = o;
  for (const k of path) x = x !== null && typeof x === 'object' ? (x as Record<string, unknown>)[k] : undefined;
  return x;
}

export interface Verdict {
  ok: boolean;
  /** What the drone really had, for the report. */
  real: string;
}

/** `rawUsable` is false while a fault is delaying or dropping our own copy of the raw topics. */
export function checkReading(truth: Truth, drone: string, key: string, text: string, label: FreshnessState, t: number, margin: number, rawUsable: boolean): Verdict | undefined {
  const age = Math.min(maxAge('telemetry', label), 600_000);
  const from = t - age - margin;
  const field = SNAPSHOT[key];
  let values: unknown[];
  if (field) {
    if (truth.hasGap(from, t)) return undefined;
    values = truth.between(drone, from, t + margin).map((d) => d[field]);
  } else {
    if (!rawUsable) return undefined;
    const [attribute, ...path] = key.split('.') as [string, ...string[]];
    // Weather is measured by the dock of this drone.
    const source = attribute === 'weather' ? truth.reported(drone.replace('drone-', 'dock-'), 'dock', from, t + margin) : truth.reported(drone, attribute, from, t + margin);
    const p = attribute === 'weather' ? ['weather', ...path] : path;
    values = source.map((r) => dig(r.payload, p)).filter((v) => v !== undefined);
  }
  if (values.length === 0) return undefined;
  const judged = values.map((v) => says(text, v, key === 'weather.wind.direction'));
  if (judged.some((j) => j === true)) return { ok: true, real: '' };
  if (judged.some((j) => j === undefined)) return undefined;
  const nums = [...new Set(values.map((v) => (typeof v === 'number' ? Number(v.toFixed(5)) : String(v))))];
  return { ok: false, real: nums.length > 4 ? `between ${nums[0]} and ${nums.at(-1)}` : nums.join(', ') };
}
