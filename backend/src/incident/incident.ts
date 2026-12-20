import {
  DRONE_TEAM,
  canSeeMessage,
  emptyState,
  metresBetween,
  reduce,
  type Actor,
  type Audience,
  type EventDataMap,
  type EventType,
  type IncidentAck,
  type IncidentCommand,
  type IncidentEvent,
  type IncidentState,
  type LatLng,
  type LiveLocation,
  type LocationUpdate,
  type Role,
} from '@cockpit/protocol';
import { bug } from '../bugs.js';
import { EventLog, SealedError, type Integrity } from './log.js';
import { BadRequest } from './validate.js';

export const SYSTEM: Actor = { kind: 'system', id: 'system', name: 'System' };
export const SIMULATOR: Actor = { kind: 'simulator', id: 'simulator', name: 'Drone system' };

export const SILENT_AFTER_MS = 30_000;
const STATIONARY_RADIUS_M = 10;
const LOG_LOCATION_MOVE_M = 5;
const LOG_LOCATION_EVERY_MS = 10_000;

/** What the fleet knows about a drone right now. */
export type DeviceLookup = (id: string) => { name: string; status?: string } | undefined;

interface Anchor {
  position: LatLng;
  since: number;
}

/** One incident: its log, the state computed from it, and the rules for changing it. No sockets, no HTTP. */
export class Incident {
  state: IncidentState = emptyState();
  readonly locations = new Map<string, LiveLocation>();
  onEvent: (e: IncidentEvent) => void = () => undefined;

  private anchors = new Map<string, Anchor>();
  private lastActiveId = '';
  /** The command being carried out. Its age goes into the event it causes. */
  private current: IncidentCommand | null = null;

  constructor(
    readonly id: string,
    readonly log: EventLog,
    private now: () => number = Date.now,
  ) {
    for (const e of log.events) this.state = reduce(this.state, e);
    // After a restart the last known positions come from the record. They keep their age, so they show as old.
    for (const p of Object.values(this.state.participants)) {
      if (p.location) this.locations.set(p.id, { participantId: p.id, position: p.location.position, source: p.location.source, serverTs: p.location.at });
    }
  }

  get live(): boolean {
    return this.state.status === 'live';
  }

  /** The single way anything gets into the record. */
  append<T extends EventType>(type: T, actor: Actor, data: EventDataMap[T], opId?: string): IncidentEvent {
    const e = this.log.append(type, actor, data, opId, opId && opId === this.current?.opId ? this.current.ageMs : 0);
    this.state = reduce(this.state, e);
    this.onEvent(e);
    return e;
  }

  person(id: string): Actor {
    const p = this.state.participants[id];
    return { kind: 'participant', id, name: p?.name ?? 'Unknown', ...(p?.team ? { team: p.team } : {}) };
  }

  start(name: string, owner: { id: string; name: string }, stationaryAfterSec: number): void {
    const actor: Actor = { kind: 'participant', id: owner.id, name: owner.name, team: DRONE_TEAM };
    this.append('incident.started', actor, { name, ownerId: owner.id, settings: { stationaryAfterSec } });
    this.join(owner.id, owner.name, DRONE_TEAM, 'remote');
  }

  join(id: string, name: string, team: string | undefined, role: Role): void {
    const actor: Actor = { kind: 'participant', id, name, ...(team ? { team } : {}) };
    this.append('participant.joined', actor, { participantId: id, name, ...(team ? { team } : {}), role });
  }

  connected(id: string): void {
    const p = this.state.participants[id];
    if (!p) return;
    this.lastActiveId = id;
    if (p.leftAt) this.append('participant.rejoined', this.person(id), { participantId: id });
    if (!p.connected) this.append('participant.connected', this.person(id), { participantId: id });
    if (p.alert?.kind === 'silent') this.alertPerson(id, 'recovered', this.now());
  }

  disconnected(id: string, reason: string): void {
    const p = this.state.participants[id];
    if (p?.connected && this.live) this.append('participant.disconnected', this.person(id), { participantId: id, reason });
  }

  /** Latest position of a person. Returns what to relay; writes to the record only when it adds something. */
  locate(id: string, u: LocationUpdate): LiveLocation {
    const now = this.now();
    this.lastActiveId = id;
    const loc: LiveLocation = {
      participantId: id,
      position: u.position,
      ...(u.accuracy !== undefined ? { accuracy: u.accuracy } : {}),
      source: u.source,
      serverTs: now - Math.min(Math.max(0, u.fixAgeMs), 3_600_000),
    };
    this.locations.set(id, loc);

    const logged = this.state.participants[id]?.location;
    if (!logged || metresBetween(logged.position, u.position) > LOG_LOCATION_MOVE_M || now - logged.at > LOG_LOCATION_EVERY_MS) {
      const { position, accuracy, source } = loc;
      this.append('participant.location', this.person(id), { participantId: id, position, ...(accuracy !== undefined ? { accuracy } : {}), source });
    }

    const anchor = this.anchors.get(id);
    if (!anchor || metresBetween(anchor.position, u.position) > STATIONARY_RADIUS_M) {
      this.anchors.set(id, { position: u.position, since: now });
      if (this.state.participants[id]?.alert?.kind === 'stationary') this.alertPerson(id, 'recovered', now);
    }
    if (this.state.participants[id]?.alert?.kind === 'silent' && now - loc.serverTs < SILENT_AFTER_MS) this.alertPerson(id, 'recovered', now);
    return loc;
  }

  /** §6.1 "A searcher stops moving" and §6.6 "A participant goes silent". Called about once a second. */
  watch(): void {
    if (!this.live) return;
    const now = this.now();
    for (const p of Object.values(this.state.participants)) {
      // Silence is worse news than standing still, so it replaces it.
      if (p.leftAt || p.alert?.kind === 'silent') continue;
      const loc = this.locations.get(p.id);
      // Someone who has just come back gets the same time as everybody else to send a first position.
      const quietSince = !p.connected ? p.connectionSince : loc ? Math.max(loc.serverTs, p.connectionSince) : null;
      if (quietSince !== null && now - quietSince > SILENT_AFTER_MS) {
        this.alertPerson(p.id, 'silent', quietSince);
        continue;
      }
      if (p.alert) continue;
      const anchor = this.anchors.get(p.id);
      // Someone at a desk is meant to sit still, and a hand-placed pin never moves by itself.
      if (p.connected && p.role === 'field' && loc?.source === 'gps' && anchor && now - anchor.since > this.state.settings.stationaryAfterSec * 1000) {
        this.alertPerson(p.id, 'stationary', anchor.since);
      }
    }
  }

  private alertPerson(id: string, kind: 'silent' | 'stationary' | 'recovered', since: number): void {
    const last = this.state.participants[id]?.location?.position;
    this.append('participant.alert', SYSTEM, { participantId: id, kind, since, ...(last ? { lastPosition: last } : {}) });
  }

  canSee(e: IncidentEvent, participantId: string): boolean {
    if (e.type !== 'message.sent' && e.type !== 'message.receipt') return true;
    const m = this.state.messages[e.data.messageId];
    const p = this.state.participants[participantId];
    return !!m && !!p && canSeeMessage(m, p);
  }

  private recipients(a: Audience, from: string): string[] {
    const here = Object.values(this.state.participants).filter((p) => !p.leftAt && p.id !== from);
    if (a.kind === 'all') return here.map((p) => p.id);
    if (a.kind === 'team') return here.filter((p) => p.team === a.team).map((p) => p.id);
    return a.ids.filter((id) => here.some((p) => p.id === id));
  }

  /** Applies one command. Sending the same opId again returns the first result and writes nothing. */
  command(participantId: string, c: IncidentCommand, device: DeviceLookup): IncidentAck {
    const senderId = bug('B10') ? this.lastActiveId || participantId : participantId;
    const done = this.log.findOp(senderId, c.opId);
    if (done) return { ok: true, seq: done.seq };
    try {
      this.current = c;
      const e = this.run(participantId, this.person(senderId), c, device);
      return { ok: true, ...(e ? { seq: e.seq } : {}) };
    } catch (err) {
      if (err instanceof BadRequest || err instanceof SealedError) return { ok: false, error: err.message };
      throw err;
    } finally {
      this.current = null;
    }
  }

  private run(me: string, actor: Actor, c: IncidentCommand, device: DeviceLookup): IncidentEvent | null {
    const s = this.state;
    const ownerOnly = () => {
      if (s.ownerId !== me) throw new BadRequest('only the incident owner can do this');
    };
    const sameVersion = (a: { version: number }, base: number | undefined) => {
      if (base !== undefined && base !== a.version) throw new BadRequest('someone changed it in the meantime, so look at it again first');
    };
    const fresh = (exists: unknown) => {
      if (exists) throw new BadRequest('already exists');
    };
    switch (c.type) {
      case 'message.send': {
        fresh(s.messages[c.messageId]);
        const recipients = this.recipients(c.audience, me);
        if (c.audience.kind !== 'all' && recipients.length === 0) throw new BadRequest('nobody in that group is here');
        const { opId, type, ageMs, ...d } = c;
        return this.append('message.sent', actor, { ...d, recipients }, opId);
      }
      case 'message.receipt': {
        const m = s.messages[c.messageId];
        if (!m || m.by === me || !canSeeMessage(m, s.participants[me])) throw new BadRequest('no such message');
        const had = m.receipts[me];
        const known = c.state === 'delivered' ? had?.delivered : c.state === 'read' ? had?.read : had?.ack;
        return known ? null : this.append('message.receipt', this.person(me), { messageId: c.messageId, participantId: me, state: c.state }, c.opId);
      }
      case 'annotation.create': {
        fresh(s.annotations[c.annotationId]);
        const { opId, type, ageMs, ...d } = c;
        return this.append('annotation.created', actor, { ...d, version: 1 }, opId);
      }
      case 'annotation.update': {
        const a = s.annotations[c.annotationId];
        if (!a || a.removed) throw new BadRequest('this marker was removed');
        sameVersion(a, c.baseVersion);
        if (c.points && c.points.length < { point: 1, line: 2, area: 3, sector: 3 }[a.kind]) throw new BadRequest('not enough points');
        const next = {
          annotationId: a.annotationId,
          version: a.version + 1,
          kind: a.kind,
          purpose: c.purpose ?? a.purpose,
          label: c.label ?? a.label,
          points: c.points ?? a.points,
          ...('assignedTeam' in c ? (c.assignedTeam ? { assignedTeam: c.assignedTeam } : {}) : a.assignedTeam ? { assignedTeam: a.assignedTeam } : {}),
        };
        if (bug('B07')) {
          const notify = this.onEvent;
          this.onEvent = (e) => notify({ ...e, data: next } as IncidentEvent);
          try {
            return this.append('annotation.updated', actor, { ...next, points: a.points, label: a.label }, c.opId);
          } finally {
            this.onEvent = notify;
          }
        }
        return this.append('annotation.updated', actor, next, c.opId);
      }
      case 'annotation.remove': {
        const a = s.annotations[c.annotationId];
        if (!a) throw new BadRequest('no such marker');
        if (a.removed) return null;
        sameVersion(a, c.baseVersion);
        return this.append('annotation.removed', actor, { annotationId: a.annotationId, version: a.version + 1, label: a.label }, c.opId);
      }
      case 'report.create': {
        fresh(s.reports[c.reportId]);
        const { opId, type, ageMs, ...d } = c;
        return this.append('report.created', actor, d, opId);
      }
      case 'request.create': {
        fresh(s.requests[c.requestId]);
        const { opId, type, ageMs, ...d } = c;
        return this.append('request.created', actor, d, opId);
      }
      case 'request.update': {
        const r = s.requests[c.requestId];
        if (!r) throw new BadRequest('no such request');
        if (me !== s.ownerId && me !== r.by && s.participants[me]?.team !== DRONE_TEAM) throw new BadRequest('only the drone team can do this');
        return r.status === c.status ? null : this.append('request.updated', actor, { requestId: r.id, status: c.status }, c.opId);
      }
      case 'area.set': {
        ownerOnly();
        return this.append('incident.area', actor, { center: c.center, radiusM: c.radiusM, ...(c.note ? { note: c.note } : {}) }, c.opId);
      }
      case 'drone.attach': {
        ownerOnly();
        const d = device(c.deviceId);
        if (!d) throw new BadRequest('no such drone');
        return s.drones[c.deviceId]?.attached ? null : this.append('drone.attached', actor, { deviceId: c.deviceId, ...d }, c.opId);
      }
      case 'drone.detach': {
        ownerOnly();
        const d = s.drones[c.deviceId];
        return d?.attached ? this.append('drone.detached', actor, { deviceId: d.id, name: d.name, reason: 'detached' }, c.opId) : null;
      }
      case 'owner.transfer': {
        ownerOnly();
        const to = s.participants[c.to];
        if (!to || to.leftAt) throw new BadRequest('that person is not here');
        return c.to === me ? null : this.append('owner.changed', actor, { from: me, to: c.to }, c.opId);
      }
      case 'participant.update':
        return this.append('participant.updated', this.person(me), { participantId: me, ...('team' in c ? { team: c.team } : {}), ...(c.role ? { role: c.role } : {}) }, c.opId);
      case 'location.stop':
        this.locations.delete(me);
        this.anchors.delete(me);
        return s.participants[me]?.location ? this.append('participant.location_off', this.person(me), { participantId: me }, c.opId) : null;
      case 'participant.leave': {
        if (s.ownerId === me) throw new BadRequest('hand the incident over or end it first');
        return s.participants[me]?.leftAt ? null : this.append('participant.left', this.person(me), { participantId: me }, c.opId);
      }
      case 'incident.end': {
        ownerOnly();
        return this.append('incident.ended', actor, {}, c.opId);
      }
    }
  }

  seal(): Integrity {
    return this.log.seal();
  }
}
