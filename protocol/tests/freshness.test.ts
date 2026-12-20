import { describe, expect, it } from 'vitest';
import { classify, stabilise, FRESHNESS_THRESHOLDS, IMPROVE_AFTER_MS, type FreshnessInput } from '../src/index';

const now = 1_000_000;
const base: FreshnessInput = { kind: 'telemetry', now, serverTs: now, receivedAt: now, viewerConnected: true, sourceConnected: true };
const at = (age: number, lag = 0, kind: FreshnessInput['kind'] = 'telemetry') =>
  classify({ ...base, kind, serverTs: now - age, receivedAt: now - age + lag });

describe('classify (§8.1)', () => {
  it.each(['telemetry', 'location'] as const)('uses exact boundaries for %s', (kind) => {
    const t = FRESHNESS_THRESHOLDS[kind];
    expect(at(t.liveAgeMs, 0, kind)).toBe('live');
    expect(at(t.liveAgeMs + 1, 0, kind)).toBe('delayed');
    expect(at(t.staleAgeMs, 0, kind)).toBe('delayed');
    expect(at(t.staleAgeMs + 1, 0, kind)).toBe('stale');
    expect(at(t.liveLagMs, t.liveLagMs, kind)).toBe('live');
    expect(at(t.liveLagMs + 1, t.liveLagMs + 1, kind)).toBe('delayed');
  });

  it('video: a picture that has not changed for 3 s is stale, whatever the connection says', () => {
    expect(at(1500, 0, 'video')).toBe('live');
    expect(at(3000, 0, 'video')).toBe('delayed');
    expect(at(3001, 0, 'video')).toBe('stale');
  });

  it('puts unavailable before disconnected before age', () => {
    expect(classify({ ...base, serverTs: null, viewerConnected: false })).toBe('unavailable');
    expect(classify({ ...base, exists: false })).toBe('unavailable');
    expect(classify({ ...base, viewerConnected: false })).toBe('disconnected');
    expect(classify({ ...base, sourceConnected: false, serverTs: now - 60_000 })).toBe('disconnected');
  });

  it('does not count replayed values as late', () => {
    expect(classify({ ...base, serverTs: now - 1200, receivedAt: undefined })).toBe('live');
  });
});

describe('stabilise', () => {
  it('drops at once and climbs only after the better state has held', () => {
    let s = stabilise(undefined, 'live', 0);
    s = stabilise(s, 'stale', 10);
    expect(s.shown).toBe('stale');
    s = stabilise(s, 'live', 20);
    expect(s.shown).toBe('stale');
    s = stabilise(s, 'live', 20 + IMPROVE_AFTER_MS - 1);
    expect(s.shown).toBe('stale');
    s = stabilise(s, 'live', 20 + IMPROVE_AFTER_MS);
    expect(s.shown).toBe('live');
  });

  it('restarts the wait when the value relapses', () => {
    let s = stabilise({ shown: 'stale' }, 'live', 0);
    s = stabilise(s, 'stale', 500);
    s = stabilise(s, 'live', 600);
    s = stabilise(s, 'live', 1100);
    expect(s.shown).toBe('stale');
  });

  it('shows a first value straight away', () => {
    expect(stabilise({ shown: 'unavailable' }, 'live', 0).shown).toBe('live');
  });
});
