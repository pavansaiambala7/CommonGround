import type { LatLng } from './types.ts';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Wait until `check` returns something truthy. Returns it, or undefined when time runs out. */
export async function until<T>(check: () => T | Promise<T>, ms: number, everyMs = 100): Promise<T | undefined> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() >= end) return undefined;
    await sleep(everyMs);
  }
}

/** Small seeded random source: the same seed gives the same numbers. */
export class Random {
  private s: number;
  constructor(seed: number | string) {
    this.s = typeof seed === 'number' ? seed >>> 0 : hash32(seed);
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  pick<T>(list: readonly T[]): T {
    return list[this.int(0, list.length - 1)] as T;
  }
  code(n = 4): string {
    const a = 'abcdefghjkmnpqrstuvwxyz23456789';
    return Array.from({ length: n }, () => a[this.int(0, a.length - 1)]).join('');
  }
}

export function hash32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const R = 6371008.8;
const rad = (d: number): number => (d * Math.PI) / 180;

/** Metres east and north of `o`. Good enough over the few kilometres of an incident. */
export function metres(o: LatLng, p: LatLng): { e: number; n: number } {
  return { e: rad(p.lng - o.lng) * R * Math.cos(rad(o.lat)), n: rad(p.lat - o.lat) * R };
}

export function distance(a: LatLng, b: LatLng): number {
  const m = metres(a, b);
  return Math.hypot(m.e, m.n);
}

/** Shortest distance from `p` to the straight piece a-b, in metres. */
export function distanceToPiece(p: LatLng, a: LatLng, b: LatLng): number {
  const q = metres(p, a);
  const r = metres(p, b);
  const dx = r.e - q.e;
  const dy = r.n - q.n;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(q.e * dx + q.n * dy) / len2));
  return Math.hypot(q.e + t * dx, q.n + t * dy);
}

export function offset(o: LatLng, east: number, north: number): LatLng {
  return { lat: o.lat + (north / R) * (180 / Math.PI), lng: o.lng + (east / (R * Math.cos(rad(o.lat)))) * (180 / Math.PI) };
}

/** Web Mercator, as every web map draws it: x and y in "world" units from 0 to 1. */
export function mercator(p: LatLng): { x: number; y: number } {
  const s = Math.sin(rad(p.lat));
  return { x: (p.lng + 180) / 360, y: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) };
}

export function unmercator(m: { x: number; y: number }): LatLng {
  const n = Math.PI - 2 * Math.PI * m.y;
  return { lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lng: m.x * 360 - 180 };
}

export const fmt = (p: LatLng | null | undefined): string => (p ? `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` : 'nothing');
export const secs = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
export const short = (s: string, n = 160): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
