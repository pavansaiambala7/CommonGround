/**
 * What happens in a soak, worked out from the seed alone, before anything runs. Nothing that happens during
 * the run changes it, so the same seed always gives the same list. The clock only decides how far we get.
 */
import type { Colour } from '../lib/png.ts';
import type { Purpose, Shape } from '../fixtures/participants.ts';
import { Random } from '../lib/util.ts';

export type Step = { n: number; pauseMs: number; who: number } & (
  | { do: 'say'; to: 'all' | 'team' | 'person'; other: number; urgent: boolean }
  | { do: 'mark'; mark: number; purpose: Purpose; shape: Shape }
  | { do: 'grow' | 'remove'; mark: number }
  | { do: 'report'; photo: Colour | undefined }
  | { do: 'ask'; kind: 'look' | 'stay' | 'show' }
  | { do: 'move'; east: number; north: number }
  | { do: 'watch'; drone: number; play: boolean }
  | { do: 'fly'; drone: number; up: boolean }
  | { do: 'reload' }
  | { do: 'handover'; other: number }
  | { do: 'away'; how: 'cut' | 'silent'; ms: number; meanwhile: boolean }
  | { do: 'leave'; ms: number }
  | { do: 'fault'; kind: string; drone: number; value?: number; seconds?: number; ms: number }
);

export const PEOPLE = 4;

/** Things that go wrong by themselves. `video-still` is left out: see soak.spec.ts. */
const FAULTS: readonly ((r: Random) => { kind: string; value?: number; seconds?: number; ms: number })[] = [
  (r) => ({ kind: 'socket-delay', value: r.pick([400, 1200, 2500]), ms: r.int(4000, 9000) }),
  (r) => ({ kind: 'socket-drop', value: r.pick([30, 60, 100]), ms: r.int(4000, 9000) }),
  (r) => ({ kind: 'sim-offline', seconds: r.int(3, 8), ms: 0 }),
  () => ({ kind: 'socket-kick', ms: 0 }),
  (r) => ({ kind: 'socket-refuse', seconds: r.int(3, 8), ms: 0 }),
  (r) => ({ kind: 'video-freeze', seconds: r.int(4, 9), ms: 0 }),
  (r) => ({ kind: 'video-stutter', ms: r.int(5000, 9000) }),
  (r) => ({ kind: 'video-degrade', ms: r.int(5000, 9000) }),
  (r) => ({ kind: 'video-flicker', seconds: r.int(8, 12), value: r.int(4, 6), ms: 0 }),
];

/** An endless list. Take as many as there is time for. */
export function* plan(seed: number | string): Generator<Step> {
  const r = new Random(`soak:${seed}`);
  const marks: number[] = [];
  let nextMark = 0;
  for (let n = 1; ; n++) {
    const base = { n, pauseMs: r.int(200, 2200), who: r.int(0, PEOPLE - 1) };
    const other = (base.who + r.int(1, PEOPLE - 1)) % PEOPLE;
    const x = r.next();
    if (x < 0.2) yield { ...base, do: 'say', to: r.pick(['all', 'all', 'team', 'person'] as const), other, urgent: r.next() < 0.3 };
    else if (x < 0.36) {
      const act = marks.length === 0 ? 'mark' : marks.length >= 4 ? 'remove' : r.pick(['mark', 'mark', 'grow', 'remove'] as const);
      if (act === 'mark') {
        marks.push(nextMark);
        yield { ...base, do: 'mark', mark: nextMark++, purpose: r.pick(['Danger', 'No-go', 'Staging point', 'Access route', 'Person', 'Search sector', 'Marker'] as const), shape: r.pick(['Spot', 'Line', 'Area'] as const) };
      } else {
        const mark = r.pick(marks);
        if (act === 'remove') marks.splice(marks.indexOf(mark), 1);
        yield { ...base, do: act, mark };
      }
    } else if (x < 0.44) yield { ...base, do: 'report', photo: r.next() < 0.6 ? { r: r.int(0, 255), g: r.int(0, 255), b: r.int(0, 255) } : undefined };
    else if (x < 0.49) yield { ...base, do: 'ask', kind: r.pick(['look', 'stay', 'show'] as const) };
    else if (x < 0.59) yield { ...base, do: 'move', east: r.int(-110, 110), north: r.int(-110, 110) };
    else if (x < 0.66) yield { ...base, do: 'watch', drone: r.int(0, 3), play: r.next() < 0.5 };
    else if (x < 0.72) yield { ...base, do: 'fly', drone: r.int(0, 3), up: r.next() < 0.7 };
    else if (x < 0.76) yield { ...base, do: 'reload' };
    else if (x < 0.78) yield { ...base, do: 'handover', other };
    else if (x < 0.87) yield { ...base, do: 'away', how: r.pick(['cut', 'cut', 'silent'] as const), ms: r.int(500, 12_000), meanwhile: r.next() < 0.6 };
    else if (x < 0.89) yield { ...base, do: 'leave', ms: r.int(500, 5000) };
    else yield { ...base, do: 'fault', drone: r.int(0, 3), ...r.pick(FAULTS)(r) };
  }
}

/** One line per step, for the report. */
export function line(s: Step): string {
  const { n, pauseMs, who, do: what, ...rest } = s;
  const more = Object.entries(rest)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' ');
  return `#${n} person ${who + 1} ${what} ${more} (after ${pauseMs} ms)`;
}
