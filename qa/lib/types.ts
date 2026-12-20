import type { FreshnessState } from '../../protocol/src/freshness.ts';

export type { FreshnessState };

export interface LatLng {
  lat: number;
  lng: number;
}
export type Drawn = (LatLng & { x: number; y: number }) | null;

/** What `window.__lir.read()` gives (CONTRACT). */
export interface Shown {
  at: number;
  me: string;
  incident: {
    id: string;
    name: string;
    status: 'live' | 'ended' | 'none';
    ownerId: string;
    startedAt: number;
    area: { center: LatLng; radiusM: number } | null;
  };
  link: 'connecting' | 'connected' | 'reconnecting' | 'ended' | 'left';
  lastSeq: number;
  people: { id: string; name: string; team: string | null; presence: 'connected' | 'disconnected' | 'left'; freshness: FreshnessState; drawn: Drawn }[];
  drones: { id: string; name: string; attached: boolean; freshness: FreshnessState; drawn: Drawn }[];
  annotations: { id: string; kind: string; purpose: string; label: string; version: number; removed: boolean; team: string | null; drawn: LatLng[] | null }[];
  messages: { id: string; by: string; byName: string; body: string; urgent: boolean; at: number }[];
  reports: { id: string; by: string; note: string; hasPhoto: boolean; position: LatLng | null }[];
  requests: { id: string; by: string; kind: 'look' | 'stay' | 'show'; status: 'open' | 'acknowledged' | 'done' }[];
  video: { droneId: string; freshness: FreshnessState; paused: boolean } | null;
}

export interface Session {
  token: string;
  participantId: string;
  incidentId: string;
}

export interface RecordEvent {
  seq: number;
  id: string;
  type: string;
  serverTs: number;
  actor: { kind: string; id: string; name: string; team?: string };
  data: Record<string, unknown>;
  opId?: string;
  prevHash: string;
  hash: string;
}
