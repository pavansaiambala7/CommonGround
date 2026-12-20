import { create } from 'zustand';
import {
  classify,
  emptyState,
  reduce,
  stabilise,
  type ContextLink,
  type FreshnessState,
  type IncidentCommandBody,
  type IncidentEvent,
  type IncidentState,
  type InitPayload,
  type LatLng,
  type LiveLocation,
  type LiveSample,
  type ShownFreshness,
  bearing,
  centroid,
  metresBetween,
} from '@cockpit/protocol';
import { bug } from '../../bugs';

export type Link = 'connecting' | 'connected' | 'reconnecting' | 'ended' | 'left';

export interface Field {
  value: unknown;
  serverTs: number;
  /** The drone used to report this and stopped, while still reporting its neighbours. */
  gone: boolean;
}

export interface Attribute {
  payload: unknown;
  serverTs: number;
  receivedAt?: number;
  fields: Record<string, Field>;
}

export type SeenLocation = LiveLocation & {
  receivedAt?: number;
  /** Which way they are walking (§6.1), worked out from the last stretch of at least HEADING_STEP_M. */
  heading?: number;
  /** Where and when that stretch started. */
  from?: { position: LatLng; at: number };
};

const HEADING_STEP_M = 8;
/** Someone who has not covered a stretch for this long is no longer "heading" anywhere. */
const HEADING_KEEP_MS = 30_000;

function withHeading(prev: SeenLocation | undefined, l: LiveLocation): Pick<SeenLocation, 'heading' | 'from'> {
  const start = { position: l.position, at: l.serverTs };
  if (!prev?.from) return { from: start };
  if (metresBetween(prev.from.position, l.position) >= HEADING_STEP_M) return { heading: bearing(prev.from.position, l.position), from: start };
  return { heading: l.serverTs - prev.from.at > HEADING_KEEP_MS ? undefined : prev.heading, from: prev.from };
}

export interface Queued {
  opId: string;
  cmd: IncidentCommandBody;
  at: number;
  /** Refused by the server for good; shown to the person instead of retried. */
  error?: string;
}

export interface Selection {
  kind: ContextLink['kind'];
  id?: string;
  position?: LatLng;
}

export interface Toast {
  id: string;
  level: 'info' | 'warning' | 'error';
  text: string;
  at: number;
}

export interface VideoInfo {
  deviceId: string;
  state: FreshnessState;
  /** When the picture last changed (server clock), or null before the first frame. */
  pictureAt: number | null;
  paused: boolean;
}

export interface IncidentStore {
  me: string;
  incidentId: string;
  events: IncidentEvent[];
  state: IncidentState;
  live: Record<string, Record<string, Attribute>>;
  locations: Record<string, SeenLocation>;
  /** What each live value is currently labelled, for every screen that shows it. */
  freshness: Record<string, FreshnessState>;
  link: Link;
  /** False as soon as the server has been quiet for too long, even if the socket still claims to be open. */
  hearing: boolean;
  simOnline: boolean;
  clockOffset: number;
  /** Server time of the newest thing received. */
  dataAsOf: number;
  slow: boolean;
  endedAt?: number;
  reviewToken?: string;
  outbox: Queued[];
  sentOnlyLocally: Queued[];
  selection: Selection | null;
  toasts: Toast[];
  video: VideoInfo | null;
  /** The message list is on screen, so a new message needs no extra notice. */
  readingMessages: boolean;
  /** Server time of the newest report this person has had on screen. */
  reportsSeenAt: number;

  reset(): void;
  applyInit(p: InitPayload): { missed: IncidentEvent[] };
  applyEvent(e: IncidentEvent): boolean;
  applyLive(samples: LiveSample[], replay?: boolean): void;
  applyLocation(l: LiveLocation, replay?: boolean): void;
  tick(): void;
  select(s: Selection | null): void;
  toast(level: Toast['level'], text: string): void;
  dismiss(id: string): void;
}

/** Leaf values of a payload by dotted path. Nothing here knows which fields a drone has (FR-3.3). */
export function flatten(payload: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    for (const [k, v] of Object.entries(payload)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else {
    out[prefix || 'value'] = Array.isArray(payload) ? JSON.stringify(payload) : payload;
  }
  return out;
}

function mergeFields(prev: Record<string, Field> | undefined, payload: unknown, serverTs: number): Record<string, Field> {
  const now = flatten(payload);
  const out: Record<string, Field> = {};
  for (const [k, f] of Object.entries(prev ?? {})) if (!(k in now)) out[k] = { ...f, gone: true };
  for (const [k, value] of Object.entries(now)) out[k] = { value, serverTs, gone: false };
  return out;
}

/** Everything that belongs to one incident. `readingMessages` belongs to the screen and is left alone. */
const blank = () => ({
  me: '',
  incidentId: '',
  events: [] as IncidentEvent[],
  state: emptyState(),
  live: {},
  locations: {},
  freshness: {},
  link: 'connecting' as Link,
  hearing: false,
  simOnline: true,
  clockOffset: 0,
  dataAsOf: 0,
  slow: false,
  endedAt: undefined,
  reviewToken: undefined,
  outbox: [] as Queued[],
  sentOnlyLocally: [] as Queued[],
  selection: null,
  toasts: [] as Toast[],
  video: null,
  reportsSeenAt: 0,
});

let shown: Record<string, ShownFreshness> = {};
let toastSeq = 0;

export const useIncident = create<IncidentStore>((set, get) => ({
  ...blank(),
  readingMessages: false,

  reset() {
    shown = {};
    set(blank());
  },

  applyInit(p) {
    const s = get();
    const known = s.state.lastSeq;
    const fresh = p.events.filter((e) => e.seq > known);
    let state = s.state;
    for (const e of fresh) state = reduce(state, e);
    set({ me: p.participantId, incidentId: p.incidentId, events: [...s.events, ...fresh], state, simOnline: p.simOnline, dataAsOf: p.serverNow });
    get().applyLive(p.live, true);
    for (const l of p.locations) get().applyLocation(l, true);
    return { missed: known > 0 ? fresh : [] };
  },

  applyEvent(e) {
    const s = get();
    if (e.seq <= s.state.lastSeq) return false;
    set({ events: [...s.events, e], state: reduce(s.state, e) });
    if (e.type === 'participant.location_off') {
      const { [e.data.participantId]: _gone, ...rest } = s.locations;
      set({ locations: rest });
    }
    return true;
  },

  applyLive(samples, replay = false) {
    const s = get();
    const receivedAt = replay ? undefined : Date.now() + s.clockOffset;
    const live = { ...s.live };
    for (const { deviceId, attribute, payload, serverTs } of samples) {
      const prev = live[deviceId]?.[attribute];
      // Jitter can deliver samples out of order. An older one must never replace a newer one.
      if (prev && serverTs < prev.serverTs && !bug('B04')) continue;
      // The same sample again after a reconnect says nothing new about lateness.
      if (prev && serverTs === prev.serverTs && replay) continue;
      live[deviceId] = { ...live[deviceId], [attribute]: { payload, serverTs, receivedAt, fields: mergeFields(prev?.fields, payload, serverTs) } };
    }
    set({ live, dataAsOf: Math.max(s.dataAsOf, receivedAt ?? 0) });
  },

  applyLocation(l, replay = false) {
    const s = get();
    const prev = s.locations[l.participantId];
    if (prev && l.serverTs < prev.serverTs) return;
    const receivedAt = replay ? undefined : Date.now() + s.clockOffset;
    set({ locations: { ...s.locations, [l.participantId]: { ...l, receivedAt, ...withHeading(prev, l) } } });
  },

  /** Re-labels every live value, a few times a second. The only caller of classify() for telemetry and people. */
  tick() {
    const s = get();
    const now = Date.now() + s.clockOffset;
    const viewerConnected = s.link === 'connected' && s.hearing;
    const next: Record<string, FreshnessState> = {};
    const label = (key: string, raw: FreshnessState) => {
      shown[key] = stabilise(shown[key], raw, now);
      next[key] = shown[key].shown;
    };
    for (const d of Object.values(s.state.drones)) {
      const attrs = s.live[d.id] ?? {};
      const sourceConnected = s.simOnline && (attrs.heartbeat?.payload as { connected?: boolean } | undefined)?.connected !== false;
      for (const a of new Set(['global_position', ...Object.keys(attrs)])) {
        const v = attrs[a];
        const base = { kind: 'telemetry' as const, now, viewerConnected, sourceConnected, exists: d.attached };
        label(`drone:${d.id}:${a}`, classify({ ...base, serverTs: v?.serverTs ?? null, receivedAt: v?.receivedAt }));
      }
    }
    for (const p of Object.values(s.state.participants)) {
      const l = s.locations[p.id];
      const raw = classify({
        kind: 'location',
        now,
        serverTs: l?.serverTs ?? null,
        receivedAt: l?.receivedAt,
        exists: !p.leftAt,
        viewerConnected,
        sourceConnected: p.connected,
      });
      label(`person:${p.id}`, bug('B12') && l && !p.leftAt ? 'live' : raw);
    }
    const keys = Object.keys(next);
    if (keys.length !== Object.keys(s.freshness).length || keys.some((k) => next[k] !== s.freshness[k])) set({ freshness: next });
  },

  select: (selection) => set({ selection }),

  toast(level, text) {
    const t: Toast = { id: `t${++toastSeq}`, level, text, at: Date.now() };
    set((s) => ({ toasts: [...s.toasts.filter((x) => x.text !== text), t].slice(-4) }));
  },

  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

/** Where the thing a link is about is now. A crew that asked "stay on us" has moved since (§6.5). Falls back to the place it named. */
export function currentPosition(l: ContextLink): LatLng | undefined {
  const s = useIncident.getState();
  const id = l.id ?? '';
  if (l.kind === 'person') return s.locations[id]?.position ?? l.position;
  if (l.kind === 'annotation') {
    const a = s.state.annotations[id];
    return a && !a.removed ? (a.kind === 'line' ? a.points[Math.floor(a.points.length / 2)] : centroid(a.points)) : l.position;
  }
  if (l.kind === 'drone') {
    const p = (s.live[id]?.global_position?.payload as { position?: { latitude?: number; longitude?: number } } | undefined)?.position;
    return p?.latitude !== undefined && p.longitude !== undefined ? { lat: p.latitude, lng: p.longitude } : l.position;
  }
  return l.position;
}

export const serverNow = () => Date.now() + useIncident.getState().clockOffset;
