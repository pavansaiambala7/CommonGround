/**
 * Which drone is this really a picture of (FR-2.3, FR-3.2)?
 *
 * drone-N streams clip N of video/samples. We grab small grey pictures from the <video> on the screen and
 * look up the clip they fit best (normalised correlation). One picture votes only when it is clear:
 * - score >= 0.65: over 240 measured live pictures, also with the degraded stream, the right clip never
 *   scored below 0.67;
 * - lead >= 0.05 over the second clip: the smallest lead measured for the right clip was 0.054.
 * The verdict needs two clear votes for the same clip and none for another. Otherwise: no verdict.
 */
import type { VideoWatch } from '../fixtures/probe.ts';
import { compare, type ClipLibrary } from './clips.ts';

export const MIN_SCORE = 0.65;
export const MIN_LEAD = 0.05;

export interface ClipVerdict {
  clip: number;
  votes: number;
  score: number;
}

/** Looks at the pictures of the last `withinMs`. */
export function whichClip(lib: ClipLibrary, w: VideoWatch, withinMs = 1600): ClipVerdict | undefined {
  const votes = new Map<number, number[]>();
  for (const f of w.frames) {
    if (w.now - f.t > withinMs) continue;
    const r = compare(lib, f.px);
    if (!r || r.score < MIN_SCORE || r.score - r.second < MIN_LEAD) continue;
    votes.set(r.clip, [...(votes.get(r.clip) ?? []), r.score]);
  }
  if (votes.size !== 1) return undefined;
  const [clip, scores] = [...votes][0]!;
  return scores.length >= 2 ? { clip, votes: scores.length, score: Math.max(...scores) } : undefined;
}

/** True when the newest pictures are plain black or grey: there is a player but nothing to see. */
export function isBlank(lib: ClipLibrary, w: VideoWatch): boolean {
  const last = w.frames.slice(-2);
  return last.length === 2 && last.every((f) => compare(lib, f.px) === null);
}
