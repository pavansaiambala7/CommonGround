/**
 * Freshness (requirements §8.1). One table for the whole product: every live value,
 * on every screen, is classified here and nowhere else. See docs/BUILD_PLAN.md 2.5.
 */
export type FreshnessState = 'live' | 'delayed' | 'stale' | 'disconnected' | 'unavailable';

export type FreshnessKind = 'telemetry' | 'location' | 'video';

export interface FreshnessThreshold {
  /** How often a healthy source updates. Informational. */
  everyMs: number;
  /** Live needs age at or below this… */
  liveAgeMs: number;
  /** …and delivery lag at or below this. */
  liveLagMs: number;
  /** Above this age the value is Stale. */
  staleAgeMs: number;
}

export const FRESHNESS_THRESHOLDS: Record<FreshnessKind, FreshnessThreshold> = {
  telemetry: { everyMs: 1000, liveAgeMs: 2500, liveLagMs: 800, staleAgeMs: 5000 },
  location: { everyMs: 3000, liveAgeMs: 7000, liveLagMs: 2000, staleAgeMs: 15000 },
  video: { everyMs: 0, liveAgeMs: 1500, liveLagMs: Number.POSITIVE_INFINITY, staleAgeMs: 3000 },
};

/** A better state must hold this long before it is shown. A worse one shows at once. */
export const IMPROVE_AFTER_MS = 1000;

export interface FreshnessInput {
  kind: FreshnessKind;
  /** Current time on the server clock. */
  now: number;
  /** When the server received the sample from its source, or null when there has never been one. */
  serverTs: number | null;
  /** When this viewer received it (server clock). Omit for values replayed on connect. */
  receivedAt?: number;
  /** False when the source was removed or does not provide this value. */
  exists?: boolean;
  viewerConnected: boolean;
  sourceConnected: boolean;
}

export function classify(i: FreshnessInput): FreshnessState {
  if (i.exists === false || i.serverTs === null) return 'unavailable';
  if (!i.viewerConnected || !i.sourceConnected) return 'disconnected';
  const t = FRESHNESS_THRESHOLDS[i.kind];
  const age = i.now - i.serverTs;
  if (age > t.staleAgeMs) return 'stale';
  const lag = i.receivedAt === undefined ? 0 : i.receivedAt - i.serverTs;
  if (age > t.liveAgeMs || lag > t.liveLagMs) return 'delayed';
  return 'live';
}

const RANK: Record<FreshnessState, number> = { live: 0, delayed: 1, stale: 2, disconnected: 3, unavailable: 4 };

/** Larger means less trustworthy. */
export function freshnessRank(s: FreshnessState): number {
  return RANK[s];
}

export function worstOf(states: FreshnessState[]): FreshnessState {
  return states.reduce<FreshnessState>((w, s) => (RANK[s] > RANK[w] ? s : w), 'live');
}

export interface ShownFreshness {
  shown: FreshnessState;
  /** A better state waiting to be trusted, and since when. */
  pending?: { state: FreshnessState; since: number };
}

/** Hysteresis: drop at once, climb only after the better state has held for IMPROVE_AFTER_MS. */
export function stabilise(prev: ShownFreshness | undefined, next: FreshnessState, now: number): ShownFreshness {
  if (!prev || RANK[next] >= RANK[prev.shown]) return { shown: next };
  // Nothing was known before: there is no old impression to protect, so show the truth now.
  if (prev.shown === 'unavailable') return { shown: next };
  const since = prev.pending ? prev.pending.since : now;
  if (now - since >= IMPROVE_AFTER_MS) return { shown: next };
  return { shown: prev.shown, pending: { state: next, since } };
}

export const FRESHNESS_LABEL: Record<FreshnessState, string> = {
  live: 'Live',
  delayed: 'Delayed',
  stale: 'Stale',
  disconnected: 'Disconnected',
  unavailable: 'Unavailable',
};
