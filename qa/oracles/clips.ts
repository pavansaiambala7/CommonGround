import type { Browser } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Fingerprints of the four clips in video/samples: every second frame as 16x9 grey pixels.
 * Kept in clips.json and made again when a clip changes (its SHA-256 is stored next to it).
 */
const DIR = resolve(import.meta.dirname, '../../video/samples');
const FILE = resolve(import.meta.dirname, 'clips.json');
const STEP = 0.08;
export const W = 16;
export const H = 9;

interface Stored {
  [clip: string]: { sha: string; frames: string };
}
/** clip number -> normalised frames */
export type ClipLibrary = Map<number, Float32Array[]>;

export function normalise(px: ArrayLike<number>): Float32Array | null {
  let m = 0;
  for (let i = 0; i < px.length; i++) m += px[i] as number;
  m /= px.length;
  let s = 0;
  for (let i = 0; i < px.length; i++) s += ((px[i] as number) - m) ** 2;
  s = Math.sqrt(s);
  // Almost no contrast: a black or grey picture. It looks like nothing in particular.
  if (s / Math.sqrt(px.length) < 4) return null;
  return Float32Array.from({ length: px.length }, (_, i) => ((px[i] as number) - m) / s);
}

export async function loadClips(browser: Browser): Promise<ClipLibrary> {
  const stored: Stored = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as Stored) : {};
  const lib: ClipLibrary = new Map();
  let changed = false;
  for (const n of [1, 2, 3, 4]) {
    const bytes = readFileSync(resolve(DIR, `sample-${n}.mp4`));
    const sha = createHash('sha256').update(bytes).digest('hex');
    if (stored[n]?.sha !== sha) {
      stored[n] = { sha, frames: await scan(browser, bytes) };
      changed = true;
    }
    const raw = Buffer.from((stored[n] as { frames: string }).frames, 'base64');
    const frames: Float32Array[] = [];
    for (let i = 0; i + W * H <= raw.length; i += W * H) {
      const f = normalise(raw.subarray(i, i + W * H));
      if (f) frames.push(f);
    }
    lib.set(n, frames);
  }
  if (changed) writeFileSync(FILE, JSON.stringify(stored));
  return lib;
}

async function scan(browser: Browser, bytes: Buffer): Promise<string> {
  const page = await browser.newPage();
  try {
    await page.route('http://clips.qa/**', (r) =>
      r.request().url().endsWith('.mp4') ? r.fulfill({ contentType: 'video/mp4', body: bytes }) : r.fulfill({ contentType: 'text/html', body: '<html></html>' }),
    );
    await page.goto('http://clips.qa/');
    return await page.evaluate(
      async ([w, h, step]) => {
        const blob = await (await fetch('/clip.mp4')).blob();
        const v = document.createElement('video');
        v.muted = true;
        v.src = URL.createObjectURL(blob);
        await new Promise((ok, no) => {
          v.onloadeddata = ok;
          v.onerror = () => no(new Error('The clip cannot be played'));
        });
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const g = c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
        let out = '';
        for (let t = 0.02; t < v.duration - 0.02; t += step) {
          v.currentTime = t;
          await new Promise((ok) => (v.onseeked = ok));
          g.drawImage(v, 0, 0, w, h);
          const d = g.getImageData(0, 0, w, h).data;
          for (let i = 0; i < d.length; i += 4) out += String.fromCharCode(Math.round(0.3 * d[i]! + 0.59 * d[i + 1]! + 0.11 * d[i + 2]!));
        }
        return btoa(out);
      },
      [W, H, STEP] as const,
    );
  } finally {
    await page.close();
  }
}

/** How much a picture looks like each clip, from -1 to 1. */
export function compare(lib: ClipLibrary, px: number[]): { clip: number; score: number; second: number } | null {
  const f = normalise(px);
  if (!f) return null;
  const best: { clip: number; score: number }[] = [];
  for (const [clip, frames] of lib) {
    let top = -1;
    for (const g of frames) {
      let s = 0;
      for (let i = 0; i < f.length; i++) s += (f[i] as number) * (g[i] as number);
      if (s > top) top = s;
    }
    best.push({ clip, score: top });
  }
  best.sort((a, b) => b.score - a.score);
  return { clip: best[0]!.clip, score: best[0]!.score, second: best[1]!.score };
}
