import type { AnnotationData, Audience, ContextLink, IncidentEvent, IncidentSettings, RequestKind, RequestStatus, Role } from './incident.js';
import type { LatLng } from './geometry.js';

export interface ParticipantState {
  id: string;
  name: string;
  team?: string;
  role: Role;
  joinedAt: number;
  leftAt?: number;
  connected: boolean;
  /** When `connected` last changed. */
  connectionSince: number;
  location?: { position: LatLng; accuracy?: number; source: 'gps' | 'manual'; at: number };
  alert?: { kind: 'silent' | 'stationary'; since: number };
}

export interface DroneState {
  id: string;
  name: string;
  attached: boolean;
  detachedReason?: 'removed' | 'detached';
  status?: string;
  sample?: { position?: LatLng; height?: number; yaw?: number; battery?: number; status?: string; at: number };
}

export interface AnnotationState extends AnnotationData {
  createdBy: string;
  createdAt: number;
  updatedBy: string;
  updatedAt: number;
  removed: boolean;
}

export interface ReportState {
  id: string;
  by: string;
  at: number;
  madeAt?: number;
  note: string;
  position?: LatLng;
  link?: ContextLink;
  photoExpected: boolean;
  photoId?: string;
}

export interface Receipt {
  delivered?: number;
  read?: number;
  ack?: number;
}

export interface MessageState {
  id: string;
  seq: number;
  by: string;
  byName: string;
  at: number;
  /** When it was written, if that was well before it arrived. */
  madeAt?: number;
  audience: Audience;
  body: string;
  urgent: boolean;
  context?: ContextLink;
  recipients: string[];
  receipts: Record<string, Receipt>;
}

export interface RequestState {
  id: string;
  by: string;
  at: number;
  kind: RequestKind;
  note: string;
  link?: ContextLink;
  status: RequestStatus;
  updatedBy?: string;
  updatedAt?: number;
}

export interface AlertState {
  seq: number;
  at: number;
  level: 'info' | 'warning' | 'error';
  about: { kind: 'drone' | 'person'; id: string };
  code: string;
}

export interface IncidentState {
  name: string;
  status: 'none' | 'live' | 'ended';
  startedAt: number;
  endedAt?: number;
  ownerId: string;
  settings: IncidentSettings;
  area?: { center: LatLng; radiusM: number; note?: string; by: string; at: number; changes: number };
  simOnline: boolean;
  participants: Record<string, ParticipantState>;
  drones: Record<string, DroneState>;
  annotations: Record<string, AnnotationState>;
  reports: Record<string, ReportState>;
  messages: Record<string, MessageState>;
  requests: Record<string, RequestState>;
  alerts: AlertState[];
  lastSeq: number;
}

export const DEFAULT_SETTINGS: IncidentSettings = { stationaryAfterSec: 600 };

export function emptyState(): IncidentState {
  return {
    name: '',
    status: 'none',
    startedAt: 0,
    ownerId: '',
    settings: DEFAULT_SETTINGS,
    simOnline: true,
    participants: {},
    drones: {},
    annotations: {},
    reports: {},
    messages: {},
    requests: {},
    alerts: [],
    lastSeq: 0,
  };
}

const put = <T>(rec: Record<string, T>, id: string, v: T): Record<string, T> => ({ ...rec, [id]: v });
const patch = <T extends object>(rec: Record<string, T>, id: string, p: Partial<T>): Record<string, T> =>
  rec[id] ? { ...rec, [id]: { ...rec[id], ...p } } : rec;

/**
 * The only place that says what an event means. The live view, the late joiner's catch-up
 * and the review slider all run events through this function. Pure: no clock, no I/O.
 */
export function reduce(s: IncidentState, e: IncidentEvent): IncidentState {
  return { ...apply(s, e), lastSeq: Math.max(s.lastSeq, e.seq) };
}

function apply(s: IncidentState, e: IncidentEvent): IncidentState {
  const at = e.serverTs;
  const person = (id: string, p: Partial<ParticipantState>): IncidentState => ({ ...s, participants: patch(s.participants, id, p) });
  switch (e.type) {
    case 'incident.started':
      return { ...s, status: 'live', name: e.data.name, ownerId: e.data.ownerId, settings: e.data.settings, startedAt: at };
    case 'incident.ended':
      // Who was connected stays as it was: ending must not make it look as if everyone went missing.
      return { ...s, status: 'ended', endedAt: at };
    case 'incident.area':
      return { ...s, area: { ...e.data, by: e.actor.id, at, changes: (s.area?.changes ?? 0) + 1 } };

    case 'participant.joined': {
      const d = e.data;
      const p: ParticipantState = { id: d.participantId, name: d.name, team: d.team, role: d.role, joinedAt: at, connected: false, connectionSince: at };
      return { ...s, participants: put(s.participants, p.id, p) };
    }
    case 'participant.rejoined':
      return person(e.data.participantId, { leftAt: undefined });
    case 'participant.updated': {
      const { participantId, ...rest } = e.data;
      return person(participantId, rest);
    }
    case 'participant.connected':
      return person(e.data.participantId, { connected: true, connectionSince: at });
    case 'participant.disconnected':
      return person(e.data.participantId, { connected: false, connectionSince: at });
    case 'participant.left':
      return person(e.data.participantId, { leftAt: at, connected: false, connectionSince: at, alert: undefined });
    case 'participant.location': {
      const { participantId, ...loc } = e.data;
      return person(participantId, { location: { ...loc, at } });
    }
    case 'participant.location_off':
      return person(e.data.participantId, { location: undefined, alert: undefined });
    case 'participant.alert': {
      const { participantId, kind, since } = e.data;
      const alert: AlertState = { seq: e.seq, at, level: kind === 'recovered' ? 'info' : 'warning', about: { kind: 'person', id: participantId }, code: kind };
      return { ...person(participantId, { alert: kind === 'recovered' ? undefined : { kind, since } }), alerts: [...s.alerts, alert] };
    }
    case 'owner.changed':
      return { ...s, ownerId: e.data.to };

    case 'drone.attached': {
      const { deviceId, name, status } = e.data;
      return { ...s, drones: put(s.drones, deviceId, { ...s.drones[deviceId], id: deviceId, name, attached: true, detachedReason: undefined, status: status ?? s.drones[deviceId]?.status }) };
    }
    case 'drone.detached':
      return { ...s, drones: patch(s.drones, e.data.deviceId, { attached: false, detachedReason: e.data.reason }) };
    case 'drone.sample': {
      const { deviceId, ...sample } = e.data;
      return { ...s, drones: patch(s.drones, deviceId, { sample: { ...sample, at }, status: sample.status ?? s.drones[deviceId]?.status }) };
    }
    case 'drone.alert':
      return { ...s, alerts: [...s.alerts, { seq: e.seq, at, level: e.data.level, about: { kind: 'drone', id: e.data.deviceId }, code: e.data.code }] };
    case 'sim.event':
      if (e.data.kind === 'offline' || e.data.kind === 'online') return { ...s, simOnline: e.data.kind === 'online' };
      if (e.data.kind === 'flight_status' && e.data.deviceId) return { ...s, drones: patch(s.drones, e.data.deviceId, { status: e.data.detail }) };
      return s;

    case 'annotation.created':
    case 'annotation.updated': {
      const prev = s.annotations[e.data.annotationId];
      const a: AnnotationState = {
        ...e.data,
        createdBy: prev?.createdBy ?? e.actor.id,
        createdAt: prev?.createdAt ?? at,
        updatedBy: e.actor.id,
        updatedAt: at,
        removed: false,
      };
      return { ...s, annotations: put(s.annotations, a.annotationId, a) };
    }
    case 'annotation.removed':
      return { ...s, annotations: patch(s.annotations, e.data.annotationId, { removed: true, version: e.data.version, updatedBy: e.actor.id, updatedAt: at }) };

    case 'report.created': {
      const { reportId, ...d } = e.data;
      return { ...s, reports: put(s.reports, reportId, { id: reportId, by: e.actor.id, at, madeAt: e.madeAt, ...d }) };
    }
    case 'report.photo':
      return { ...s, reports: patch(s.reports, e.data.reportId, { photoId: e.data.photoId }) };

    case 'message.sent': {
      const { messageId, ...d } = e.data;
      const m: MessageState = { id: messageId, seq: e.seq, by: e.actor.id, byName: e.actor.name, at, madeAt: e.madeAt, receipts: {}, ...d };
      return { ...s, messages: put(s.messages, messageId, m) };
    }
    case 'message.receipt': {
      const m = s.messages[e.data.messageId];
      if (!m) return s;
      const r: Receipt = { ...m.receipts[e.data.participantId] };
      // Reading implies it arrived; acknowledging implies it was read.
      r.delivered ??= at;
      if (e.data.state !== 'delivered') r.read ??= at;
      if (e.data.state === 'ack') r.ack ??= at;
      return { ...s, messages: put(s.messages, m.id, { ...m, receipts: { ...m.receipts, [e.data.participantId]: r } }) };
    }

    case 'request.created': {
      const { requestId, ...d } = e.data;
      return { ...s, requests: put(s.requests, requestId, { id: requestId, by: e.actor.id, at, status: 'open', ...d }) };
    }
    case 'request.updated':
      return { ...s, requests: patch(s.requests, e.data.requestId, { status: e.data.status, updatedBy: e.actor.id, updatedAt: at }) };
  }
}

/** State after every event up to a moment in time: the review slider. */
export function reduceAll(events: IncidentEvent[], upTo = Number.POSITIVE_INFINITY): IncidentState {
  let s = emptyState();
  for (const e of events) {
    if (e.serverTs > upTo) break;
    s = reduce(s, e);
  }
  return s;
}

/**
 * Who may see a message: the people it was sent to, as they were at that moment. A team is a name anyone can type, so
 * joining a team later does not open what it was told before. Enforced on the server; the browser never gets the rest.
 */
export function canSeeMessage(m: Pick<MessageState, 'by' | 'audience' | 'recipients'>, p: { id: string }): boolean {
  return m.audience.kind === 'all' || m.by === p.id || m.recipients.includes(p.id);
}
