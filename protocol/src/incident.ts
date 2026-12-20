import type { LatLng } from './geometry.js';

export const INCIDENT_NAMESPACE = '/incident';
export const DRONE_TEAM = 'Drone team';

export type Role = 'field' | 'remote';

export interface Actor {
  kind: 'participant' | 'system' | 'simulator';
  id: string;
  name: string;
  team?: string;
}

export type AnnotationKind = 'point' | 'line' | 'area' | 'sector';
export type Purpose = 'danger' | 'nogo' | 'staging' | 'access' | 'person' | 'search' | 'other';

/** What a message, report or request is about. Label and position are copied in, so it still makes sense later. */
export interface ContextLink {
  kind: 'place' | 'annotation' | 'drone' | 'report' | 'person';
  id?: string;
  label: string;
  position?: LatLng;
}

export type Audience = { kind: 'all' } | { kind: 'people'; ids: string[] } | { kind: 'team'; team: string };
export type ReceiptState = 'delivered' | 'read' | 'ack';
export type RequestKind = 'look' | 'stay' | 'show';
export type RequestStatus = 'open' | 'acknowledged' | 'done';

export interface AnnotationData {
  annotationId: string;
  version: number;
  kind: AnnotationKind;
  purpose: Purpose;
  label: string;
  points: LatLng[];
  assignedTeam?: string;
}

export interface IncidentSettings {
  /** Warn when someone on scene has not moved for this long. */
  stationaryAfterSec: number;
}

export interface EventDataMap {
  'incident.started': { name: string; ownerId: string; settings: IncidentSettings };
  'incident.ended': Record<string, never>;
  'incident.area': { center: LatLng; radiusM: number; note?: string };
  'participant.joined': { participantId: string; name: string; team?: string; role: Role };
  'participant.rejoined': { participantId: string };
  'participant.updated': { participantId: string; team?: string; role?: Role };
  'participant.connected': { participantId: string };
  'participant.disconnected': { participantId: string; reason: string };
  'participant.left': { participantId: string };
  'participant.location': { participantId: string; position: LatLng; accuracy?: number; source: 'gps' | 'manual' };
  /** They stopped sharing on purpose. Nobody should be worried about them, and their last spot must not stay on the map. */
  'participant.location_off': { participantId: string };
  'participant.alert': { participantId: string; kind: 'silent' | 'stationary' | 'recovered'; since: number; lastPosition?: LatLng };
  'owner.changed': { from: string; to: string };
  'drone.attached': { deviceId: string; name: string; status?: string };
  'drone.detached': { deviceId: string; name: string; reason: 'removed' | 'detached' };
  'drone.sample': { deviceId: string; position?: LatLng; height?: number; yaw?: number; battery?: number; status?: string };
  'drone.alert': { deviceId: string; code: string; level: 'info' | 'warning' | 'error'; message: string };
  'sim.event': { kind: 'flight_status' | 'fault' | 'fault_cleared' | 'offline' | 'online'; deviceId?: string; detail: string };
  'annotation.created': AnnotationData;
  'annotation.updated': AnnotationData;
  'annotation.removed': { annotationId: string; version: number; label: string };
  'report.created': { reportId: string; note: string; position?: LatLng; photoExpected: boolean; link?: ContextLink };
  'report.photo': { reportId: string; photoId: string; bytes: number; sha256: string };
  'message.sent': { messageId: string; audience: Audience; body: string; urgent: boolean; context?: ContextLink; recipients: string[] };
  'message.receipt': { messageId: string; participantId: string; state: ReceiptState };
  'request.created': { requestId: string; kind: RequestKind; note: string; link?: ContextLink };
  'request.updated': { requestId: string; status: RequestStatus };
}

export type EventType = keyof EventDataMap;

export type IncidentEvent = {
  [T in EventType]: {
    seq: number;
    id: string;
    type: T;
    serverTs: number;
    actor: Actor;
    data: EventDataMap[T];
    opId?: string;
    /** When the person did it, if it had to wait for a connection. `serverTs` is when it arrived. */
    madeAt?: number;
    prevHash: string;
    hash: string;
  };
}[EventType];

/** What a participant may ask for. Every command carries an `opId`; the same opId is applied at most once. */
export type IncidentCommandBody =
  | { type: 'message.send'; messageId: string; audience: Audience; body: string; urgent: boolean; context?: ContextLink }
  | { type: 'message.receipt'; messageId: string; state: ReceiptState }
  | { type: 'annotation.create'; annotationId: string; kind: AnnotationKind; purpose: Purpose; label: string; points: LatLng[]; assignedTeam?: string }
  | { type: 'annotation.update'; annotationId: string; purpose?: Purpose; label?: string; points?: LatLng[]; assignedTeam?: string; baseVersion?: number }
  | { type: 'annotation.remove'; annotationId: string; baseVersion?: number }
  | { type: 'report.create'; reportId: string; note: string; position?: LatLng; photoExpected: boolean; link?: ContextLink }
  | { type: 'request.create'; requestId: string; kind: RequestKind; note: string; link?: ContextLink }
  | { type: 'request.update'; requestId: string; status: RequestStatus }
  | { type: 'area.set'; center: LatLng; radiusM: number; note?: string }
  | { type: 'drone.attach'; deviceId: string }
  | { type: 'drone.detach'; deviceId: string }
  | { type: 'owner.transfer'; to: string }
  | { type: 'participant.update'; team?: string; role?: Role }
  | { type: 'participant.leave' }
  | { type: 'location.stop' }
  | { type: 'incident.end' };

export type IncidentCommand = IncidentCommandBody & {
  opId: string;
  /** How long ago the person did this, when it had to wait in the outbox. */
  ageMs?: number;
};

export interface IncidentAck {
  ok: boolean;
  seq?: number;
  error?: string;
  /** Present when the owner ends the incident: a key to the closed record. */
  reviewToken?: string;
}

export interface LiveSample {
  deviceId: string;
  attribute: string;
  payload: unknown;
  serverTs: number;
}

export interface LiveLocation {
  participantId: string;
  position: LatLng;
  accuracy?: number;
  source: 'gps' | 'manual';
  serverTs: number;
}

export interface LocationUpdate {
  position: LatLng;
  accuracy?: number;
  source: 'gps' | 'manual';
  /** How old the fix already was when the phone sent it. */
  fixAgeMs: number;
}

export interface InitPayload {
  participantId: string;
  incidentId: string;
  events: IncidentEvent[];
  headSeq: number;
  live: LiveSample[];
  locations: LiveLocation[];
  simOnline: boolean;
  serverNow: number;
}

export const INCIDENT_EVENTS = {
  INIT: 'init',
  EVENT: 'event',
  LIVE: 'live',
  LOCATION: 'loc',
  SIM: 'sim',
  HEARTBEAT: 'hb',
  ENDED: 'ended',
  CMD: 'cmd',
  TIME: 'time',
} as const;

export interface SessionGrant {
  token: string;
  participantId: string;
  incidentId: string;
}

export interface CreateIncidentRequest {
  name: string;
  ownerName: string;
  area?: { center: LatLng; radiusM: number };
  /** Drones to bring in. Left out: all the operator has right now. */
  drones?: string[];
  settings?: Partial<IncidentSettings>;
}

export interface CreateIncidentResponse {
  incidentId: string;
  inviteToken: string;
  reviewToken: string;
  session: SessionGrant;
}

export interface InviteInfo {
  name: string;
  status: 'live' | 'ended';
  startedAt: number;
  people: number;
  teams: string[];
}

export interface JoinRequest {
  inviteToken: string;
  /** Made by the browser once per join form, so pressing Join twice still joins once. */
  joinId: string;
  name: string;
  team?: string;
  role: Role;
}

export interface ReviewResponse {
  incidentId: string;
  events: IncidentEvent[];
  integrity: { ok: boolean; headHash: string; sealedHash: string; count: number; brokenAt?: number };
}
