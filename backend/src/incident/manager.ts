import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEVICES_TOPIC,
  INCIDENT_EVENTS as EV,
  metresBetween,
  parseTopic,
  type AlertPayload,
  type BatteryPayload,
  type CreateIncidentRequest,
  type DeviceInfo,
  type DockPayload,
  type FlightStatusPayload,
  type GlobalPositionPayload,
  type AttitudePayload,
  type IncidentAck,
  type IncidentEvent,
  type InitPayload,
  type InviteInfo,
  type JoinRequest,
  type LiveSample,
  type LocationUpdate,
  type PublishMessage,
  type SessionGrant,
} from '@cockpit/protocol';
import type { Namespace, Socket } from 'socket.io';
import { bug } from '../bugs.js';
import { Incident, SIMULATOR } from './incident.js';
import { EventLog, verifyChain, type Integrity } from './log.js';
import { hashToken, newToken } from './tokens.js';
import { BadRequest, latLng, parseCommand, role, text } from './validate.js';

/** Heard nothing from a phone for this long: treat it as disconnected instead of waiting for TCP to notice. */
const SILENT_SOCKET_MS = 12_000;
const HEARTBEAT_MS = 2000;
/** Samples arriving together leave together: one small message instead of twenty. */
const LIVE_BATCH_MS = 50;
/** A viewer with this many unsent packets is on a link that cannot keep up. */
const CONGESTED_PACKETS = 6;
const SAMPLE_MOVE_M = 1;
const SAMPLE_EVERY_MS = 10_000;

interface Meta {
  id: string;
  name: string;
  inviteHash: string;
  reviewHashes: string[];
  /** session token hash → participant id */
  sessions: Record<string, string>;
  startedAt: number;
  sealed?: { hash: string; count: number; endedAt: number };
}

interface SampleNote {
  at: number;
  lat?: number;
  lng?: number;
  battery?: number;
  status?: string;
}

/** Closes a participant's live video on the media server. */
export type VideoSession = { participantId: string; deviceId: string; close: () => void };

export interface ManagerOptions {
  dataDir: string;
  /** Sends through the starter's socket faults (delay / drop), like any other live topic. */
  throughFaults: (topic: string, emit: () => void) => void;
}

export class IncidentManager {
  private metas = new Map<string, Meta>();
  private incidents = new Map<string, Incident>();
  private byInvite = new Map<string, string>();
  private byReview = new Map<string, string>();
  private bySession = new Map<string, { incidentId: string; participantId: string }>();
  private joins = new Map<string, SessionGrant>();
  private video = new Map<string, Set<VideoSession>>();
  private batches = new Map<string, LiveSample[]>();

  private devices: DeviceInfo[] = [];
  private hadNoDevices = true;
  private latest = new Map<string, LiveSample>();
  private droneNow = new Map<string, SampleNote & { height?: number; yaw?: number }>();
  private noted = new Map<string, SampleNote>();
  private lastAlert = new Map<string, { code: string; at: number }>();
  private simOnline = false;

  private nsp: Namespace | null = null;
  private timers: NodeJS.Timeout[] = [];

  constructor(private opts: ManagerOptions) {
    mkdirSync(opts.dataDir, { recursive: true });
    for (const f of readdirSync(opts.dataDir)) {
      if (!f.endsWith('.meta.json')) continue;
      const meta = JSON.parse(readFileSync(join(opts.dataDir, f), 'utf8')) as Meta;
      this.index(meta);
      if (!meta.sealed) this.restore(meta);
    }
  }

  // ---- storage ---------------------------------------------------------------------------

  private logFile = (id: string) => join(this.opts.dataDir, `${id}.jsonl`);
  photoDir = (id: string) => join(this.opts.dataDir, id, 'photos');

  private index(meta: Meta): void {
    this.metas.set(meta.id, meta);
    this.byInvite.set(meta.inviteHash, meta.id);
    for (const h of meta.reviewHashes) this.byReview.set(h, meta.id);
    for (const [h, participantId] of Object.entries(meta.sessions)) this.bySession.set(h, { incidentId: meta.id, participantId });
  }

  private save(meta: Meta): void {
    const file = join(this.opts.dataDir, `${meta.id}.meta.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(meta, null, 2));
    renameSync(`${file}.tmp`, file);
  }

  private adopt(inc: Incident): Incident {
    this.incidents.set(inc.id, inc);
    inc.onEvent = (e) => {
      this.broadcast(inc, e);
      if (e.type === 'drone.attached' && this.socketsOf(inc.id).length) for (const l of this.latest.values()) if (l.deviceId === e.data.deviceId) this.queueLive(inc.id, l);
      if (e.type === 'drone.detached') this.closeVideo(inc.id, (v) => v.deviceId === e.data.deviceId);
    };
    return inc;
  }

  /** After a backend restart: nobody is connected yet, and the record must say so. */
  private restore(meta: Meta): void {
    const inc = this.adopt(new Incident(meta.id, new EventLog(this.logFile(meta.id))));
    for (const p of Object.values(inc.state.participants)) inc.disconnected(p.id, 'server restarted');
    if (!inc.live) this.close(inc);
  }

  // ---- access ----------------------------------------------------------------------------

  private grant(meta: Meta, participantId: string): SessionGrant {
    const token = newToken();
    const h = hashToken(token);
    meta.sessions[h] = participantId;
    this.bySession.set(h, { incidentId: meta.id, participantId });
    this.save(meta);
    return { token, participantId, incidentId: meta.id };
  }

  private grantReview(meta: Meta): string {
    const token = newToken();
    const h = hashToken(token);
    meta.reviewHashes.push(h);
    this.byReview.set(h, meta.id);
    this.save(meta);
    return token;
  }

  create(req: CreateIncidentRequest) {
    const name = text(req?.name, 'incident name', 80);
    const ownerName = text(req?.ownerName, 'your name', 60);
    const stationary = Number(req.settings?.stationaryAfterSec ?? 600);
    if (!(stationary >= 5 && stationary <= 86_400)) throw new BadRequest('stationaryAfterSec must be between 5 and 86400');
    const id = randomUUID();
    const inviteToken = newToken();
    const meta: Meta = { id, name, inviteHash: hashToken(inviteToken), reviewHashes: [], sessions: {}, startedAt: Date.now() };
    const inc = this.adopt(new Incident(id, new EventLog(this.logFile(id))));
    const ownerId = randomUUID();
    inc.start(name, { id: ownerId, name: ownerName }, stationary);
    if (req.area) inc.append('incident.area', inc.person(ownerId), { center: latLng(req.area.center, 'center'), radiusM: Math.min(50_000, Math.max(5, Number(req.area.radiusM) || 150)) });
    const wanted = Array.isArray(req.drones) ? new Set(req.drones.map(String)) : null;
    for (const d of this.devices) if (d.type === 'drone' && (!wanted || wanted.has(d.id))) inc.append('drone.attached', SIMULATOR, { deviceId: d.id, ...this.device(d.id)! });
    if (!this.simOnline) inc.append('sim.event', SIMULATOR, { kind: 'offline', detail: 'simulator not connected' });
    this.index(meta);
    const reviewToken = this.grantReview(meta);
    return { incidentId: id, inviteToken, reviewToken, session: this.grant(meta, ownerId) };
  }

  invite(token: string): InviteInfo | null {
    const meta = this.metas.get(this.byInvite.get(hashToken(token)) ?? '');
    if (!meta) return null;
    const inc = this.incidents.get(meta.id);
    if (!inc?.live) return { name: meta.name, status: 'ended', startedAt: meta.startedAt, people: 0, teams: [] };
    const here = Object.values(inc.state.participants).filter((p) => !p.leftAt);
    return {
      name: inc.state.name,
      status: 'live',
      startedAt: inc.state.startedAt,
      people: here.length,
      teams: [...new Set(here.map((p) => p.team).filter((t): t is string => !!t))].sort(),
    };
  }

  join(req: JoinRequest): SessionGrant {
    const meta = this.metas.get(this.byInvite.get(hashToken(String(req?.inviteToken ?? ''))) ?? '');
    const inc = meta && this.incidents.get(meta.id);
    if (!meta) throw new BadRequest('unknown link');
    if (!inc?.live) throw new BadRequest('ended');
    const key = `${meta.id}:${text(req.joinId, 'joinId', 64)}`;
    const before = this.joins.get(key);
    if (before) return before;
    const participantId = randomUUID();
    inc.join(participantId, text(req.name, 'your name', 60), text(req.team, 'team', 40, false) || undefined, role(req.role));
    const grant = this.grant(meta, participantId);
    this.joins.set(key, grant);
    setTimeout(() => this.joins.delete(key), 600_000).unref();
    return grant;
  }

  /** Every request made with a session goes through here: valid token, incident still live, person still in it. */
  session(token: string | undefined): { inc: Incident; participantId: string } | null {
    const s = token ? this.bySession.get(hashToken(token)) : undefined;
    const inc = s && this.incidents.get(s.incidentId);
    return s && inc?.live ? { inc, participantId: s.participantId } : null;
  }

  review(token: string): { meta: Meta; events: IncidentEvent[]; integrity: Integrity } | 'unknown' | 'live' {
    const meta = this.metas.get(this.byReview.get(hashToken(token)) ?? '');
    if (!meta) return 'unknown';
    if (!meta.sealed) return 'live';
    const events = EventLog.read(this.logFile(meta.id));
    const chain = verifyChain(events);
    const photosOk = events.every((e) => e.type !== 'report.photo' || this.photoHash(meta.id, e.data.photoId) === e.data.sha256);
    const ok = chain.ok && photosOk && chain.headHash === meta.sealed.hash && chain.count === meta.sealed.count;
    return { meta, events, integrity: { ...chain, ok } };
  }

  private photoHash(incidentId: string, photoId: string): string | null {
    const file = join(this.photoDir(incidentId), photoId);
    return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;
  }

  /** The operator's way out when the owner is gone: whoever holds the key to the record can close the incident. */
  endByOperator(reviewToken: string): boolean {
    const id = this.byReview.get(hashToken(reviewToken)) ?? '';
    const inc = this.incidents.get(id);
    if (!inc?.live) return false;
    inc.append('incident.ended', { kind: 'system', id: 'operator', name: 'The operator' }, {});
    this.close(inc);
    return true;
  }

  // ---- ending ----------------------------------------------------------------------------

  /** Seals the record, ends every live connection and every video stream. Tokens stop working by themselves. */
  private close(inc: Incident): void {
    const meta = this.metas.get(inc.id)!;
    const { headHash, count } = inc.seal();
    meta.sealed = { hash: headHash, count, endedAt: inc.state.endedAt ?? Date.now() };
    this.save(meta);
    this.closeVideo(inc.id, () => true);
    if (bug('B09')) return;
    for (const s of this.socketsOf(inc.id)) {
      s.emit(EV.ENDED, { endedAt: meta.sealed.endedAt });
      s.disconnect(true);
    }
    this.incidents.delete(inc.id);
  }

  trackVideo(incidentId: string, v: VideoSession): void {
    const set = this.video.get(incidentId) ?? new Set();
    this.video.set(incidentId, set);
    set.add(v);
  }

  private closeVideo(incidentId: string, which: (v: VideoSession) => boolean): void {
    const set = this.video.get(incidentId);
    for (const v of [...(set ?? [])]) {
      if (!which(v)) continue;
      v.close();
      set!.delete(v);
    }
  }

  // ---- sockets ---------------------------------------------------------------------------

  private socketsOf(incidentId: string): Socket[] {
    const ids = this.nsp?.adapter.rooms.get(incidentId) ?? new Set<string>();
    return [...ids].map((id) => this.nsp!.sockets.get(id)).filter((s): s is Socket => !!s);
  }

  attach(nsp: Namespace): void {
    this.nsp = nsp;
    nsp.use((socket, next) => {
      const s = this.session(socket.handshake.auth?.token);
      if (!s) return next(new Error('ended'));
      const left = s.inc.state.participants[s.participantId]?.leftAt;
      if (left && !socket.handshake.auth?.rejoin) return next(new Error('left'));
      socket.data = { participantId: s.participantId, heard: Date.now() };
      next();
    });
    nsp.on('connection', (socket) => this.onSocket(socket));
    this.timers.push(
      setInterval(() => nsp.emit(EV.HEARTBEAT, { now: Date.now() }), HEARTBEAT_MS),
      setInterval(() => {
        for (const s of nsp.sockets.values()) if (Date.now() - s.data.heard > SILENT_SOCKET_MS) s.disconnect(true);
        for (const inc of this.incidents.values()) inc.watch();
      }, 1000),
    );
  }

  private onSocket(socket: Socket): void {
    const s = this.session(socket.handshake.auth.token);
    if (!s) return void socket.disconnect(true);
    const { inc, participantId: me } = s;

    inc.connected(me);
    const since = Number(socket.handshake.auth.lastSeq) || 0;
    const attached = (id: string) => inc.state.drones[id]?.attached;
    const init: InitPayload = {
      participantId: me,
      incidentId: inc.id,
      // Raw samples and positions are for the reviewer; a phone only needs the latest, which follows below.
      events: inc.log.events.filter((e) => e.seq > since && e.type !== 'drone.sample' && e.type !== 'participant.location' && inc.canSee(e, me)),
      headSeq: inc.state.lastSeq,
      live: [...this.latest.values()].filter((l) => attached(l.deviceId)),
      locations: [...inc.locations.values()],
      simOnline: this.simOnline,
      serverNow: Date.now(),
    };
    socket.emit(EV.INIT, init);
    void socket.join(inc.id);

    // Any packet counts, also the automatic answer to a ping: browsers slow down the page's own timers in a hidden tab.
    socket.conn.on('packet', () => {
      socket.data.heard = Date.now();
    });

    socket.on(EV.TIME, (_t: unknown, ack?: (now: number) => void) => ack?.(Date.now()));

    socket.on(EV.LOCATION, (u: LocationUpdate) => {
      if (!inc.live) return;
      try {
        const source = u.source === 'manual' ? 'manual' : 'gps';
        const accuracy = Number.isFinite(u.accuracy) ? Number(u.accuracy) : undefined;
        const loc = inc.locate(me, { position: latLng(u.position, 'position'), accuracy, source, fixAgeMs: Number(u.fixAgeMs) || 0 });
        this.opts.throughFaults(`incident/${inc.id}/location`, () => this.emitLive(inc.id, EV.LOCATION, loc));
      } catch (e) {
        if (!(e instanceof BadRequest)) throw e;
      }
    });

    socket.on(EV.CMD, (raw: unknown, ack?: (a: IncidentAck) => void) => {
      const reply = (a: IncidentAck) => ack?.(a);
      if (!inc.live) return reply({ ok: false, error: 'ended' });
      let cmd;
      try {
        cmd = parseCommand(raw);
      } catch (e) {
        if (e instanceof BadRequest) return reply({ ok: false, error: e.message });
        throw e;
      }
      const result = inc.command(me, cmd, (id) => this.device(id));
      if (result.ok && cmd.type === 'incident.end') {
        // The record stays with the operator who started the incident (§6.7), also after a hand-over to someone else.
        const first = inc.log.events[0].actor.id === me;
        reply(first ? { ...result, reviewToken: this.grantReview(this.metas.get(inc.id)!) } : result);
        return this.close(inc);
      }
      reply(result);
      if (result.ok && cmd.type === 'participant.leave') {
        this.closeVideo(inc.id, (v) => v.participantId === me);
        for (const other of this.socketsOf(inc.id)) if (other.data.participantId === me) other.disconnect(true);
      }
    });

    socket.on('disconnect', (reason) => {
      const still = this.socketsOf(inc.id).some((o) => o.id !== socket.id && o.data.participantId === me);
      if (!still) inc.disconnected(me, reason);
    });
  }

  private broadcast(inc: Incident, e: IncidentEvent): void {
    // Samples reach browsers on the live channel; sending them twice would waste a phone's bandwidth.
    if (e.type === 'drone.sample' || e.type === 'participant.location') return;
    for (const s of this.socketsOf(inc.id)) if (inc.canSee(e, s.data.participantId)) s.emit(EV.EVENT, e);
  }

  // ---- simulator -------------------------------------------------------------------------

  private device(id: string): { name: string; status?: string } | undefined {
    const d = this.devices.find((x) => x.id === id && x.type === 'drone');
    const status = this.droneNow.get(id)?.status;
    return d && { name: d.name, ...(status ? { status } : {}) };
  }

  /** Drones the owner could still bring in. */
  otherDrones(inc: Incident): Array<{ id: string; name: string }> {
    return this.devices.filter((d) => d.type === 'drone' && !inc.state.drones[d.id]).map((d) => ({ id: d.id, name: d.name }));
  }

  // ---- what comes from it -------------------------------------------------------------------------

  private each(fn: (inc: Incident) => void): void {
    for (const inc of this.incidents.values()) if (inc.live) fn(inc);
  }

  simStatus(online: boolean): void {
    if (online === this.simOnline) return;
    this.simOnline = online;
    this.each((inc) => inc.append('sim.event', SIMULATOR, { kind: online ? 'online' : 'offline', detail: online ? 'simulator connected' : 'simulator disconnected' }));
    this.nsp?.emit(EV.SIM, { online });
  }

  fault(kind: 'fault' | 'fault_cleared', detail: string): void {
    this.each((inc) => inc.append('sim.event', SIMULATOR, { kind, detail }));
  }

  /** What the simulator really said, before any injected drop or delay: this is what the record keeps. */
  observe(msg: PublishMessage, serverTs: number): void {
    if (msg.topic === DEVICES_TOPIC) return this.setDevices(msg.payload as DeviceInfo[]);
    const t = parseTopic(msg.topic);
    if (!t) return;
    const id = t.deviceId;
    if (!this.devices.some((d) => d.id === id && d.type === 'drone')) return;
    const now = this.droneNow.get(id) ?? { at: 0 };
    this.droneNow.set(id, now);
    const attachedTo = (fn: (inc: Incident) => void) => this.each((inc) => inc.state.drones[id]?.attached && fn(inc));

    switch (t.attribute) {
      case 'global_position': {
        const p = msg.payload as GlobalPositionPayload;
        Object.assign(now, { lat: p.position.latitude, lng: p.position.longitude, height: p.position.height });
        return this.sample(id, serverTs);
      }
      case 'attitude':
        now.yaw = (msg.payload as AttitudePayload).yaw;
        return;
      case 'battery':
        now.battery = (msg.payload as BatteryPayload).percent;
        return;
      case 'alerts': {
        const a = msg.payload as AlertPayload;
        this.lastAlert.set(id, { code: a.code, at: serverTs });
        return attachedTo((inc) => inc.append('drone.alert', SIMULATOR, { deviceId: id, code: a.code, level: a.level, message: a.message }));
      }
      case 'flight_status': {
        const { flight_status: status } = msg.payload as FlightStatusPayload;
        const before = now.status;
        now.status = status;
        if (before === undefined || before === status) return;
        const last = this.lastAlert.get(id);
        const critical = last?.code === 'CRITICAL_BATTERY' && serverTs - last.at < 5000;
        return attachedTo((inc) => {
          inc.append('sim.event', SIMULATOR, { kind: 'flight_status', deviceId: id, detail: status });
          // §6.6: people relying on this view need to know before it disappears.
          if (status === 'landing' && !critical) inc.append('drone.alert', SIMULATOR, { deviceId: id, code: 'RETURNING', level: 'warning', message: 'returning to dock' });
        });
      }
    }
  }

  /** At most 2 Hz from the simulator; kept when something moved or changed, otherwise every 10 s. */
  private sample(id: string, serverTs: number): void {
    const d = this.droneNow.get(id)!;
    const prev = this.noted.get(id);
    const moved = !prev || prev.lat === undefined || metresBetween({ lat: prev.lat, lng: prev.lng! }, { lat: d.lat!, lng: d.lng! }) > SAMPLE_MOVE_M;
    const changed = moved || prev.status !== d.status || Math.round(prev.battery ?? 0) !== Math.round(d.battery ?? 0);
    const gap = serverTs - (prev?.at ?? 0);
    if (gap < 900 || (!changed && gap < SAMPLE_EVERY_MS)) return;
    this.noted.set(id, { ...d, at: serverTs });
    this.each((inc) => {
      if (!inc.state.drones[id]?.attached) return;
      inc.append('drone.sample', SIMULATOR, { deviceId: id, position: { lat: d.lat!, lng: d.lng! }, height: d.height, yaw: d.yaw, battery: d.battery, status: d.status });
    });
  }

  private setDevices(devices: DeviceInfo[]): void {
    if (!Array.isArray(devices)) return;
    this.hadNoDevices = this.devices.length === 0;
    this.devices = devices;
    const drones = new Map(devices.filter((d) => d.type === 'drone').map((d) => [d.id, d]));
    for (const key of [...this.latest.keys()]) if (!drones.has(key.split('|')[0])) this.latest.delete(key);
    for (const id of [...this.droneNow.keys()]) if (!drones.has(id)) this.droneNow.delete(id);
    this.each((inc) => {
      // The incident was started before the simulator had told us about any drone.
      const nothingYet = this.hadNoDevices && Object.keys(inc.state.drones).length === 0;
      for (const d of Object.values(inc.state.drones)) {
        if (d.attached && !drones.has(d.id)) inc.append('drone.detached', SIMULATOR, { deviceId: d.id, name: d.name, reason: 'removed' });
      }
      for (const d of drones.values()) {
        const known = inc.state.drones[d.id];
        // One that dropped out comes back by itself. One the operator adds later may be on another job: the owner decides.
        const back = known && !known.attached && known.detachedReason === 'removed';
        if (back || nothingYet) inc.append('drone.attached', SIMULATOR, { deviceId: d.id, ...this.device(d.id)! });
      }
    });
  }

  /** Passes a sample on to every incident its drone belongs to. Runs after the starter's delay / drop faults. */
  relay(msg: PublishMessage, serverTs: number): void {
    const t = parseTopic(msg.topic);
    if (!t) return;
    const device = this.devices.find((d) => d.id === t.deviceId);
    let deviceId = t.deviceId;
    let attribute: string = t.attribute;
    let payload = msg.payload;
    if (attribute === 'alerts') return;
    if (device?.type === 'dock') {
      // The dock is the operator's business; the wind above it matters to whoever picks a staging point.
      if (attribute !== 'dock' || !device.droneId) return;
      deviceId = device.droneId;
      attribute = 'weather';
      payload = (msg.payload as DockPayload).weather;
    }
    // The raw stream address would keep working after the incident ends, so participants never get it.
    if (attribute === 'video') payload = { enabled: (msg.payload as { enabled?: boolean })?.enabled === true };

    const sample: LiveSample = { deviceId, attribute, payload, serverTs };
    const key = `${deviceId}|${attribute}`;
    const prev = this.latest.get(key);
    if (!prev || prev.serverTs <= serverTs) this.latest.set(key, sample);
    for (const inc of this.incidents.values()) {
      if (inc.state.drones[deviceId]?.attached) this.queueLive(inc.id, sample);
    }
  }

  private queueLive(incidentId: string, sample: LiveSample): void {
    const waiting = this.batches.get(incidentId);
    if (waiting) return void waiting.push(sample);
    const batch = [sample];
    this.batches.set(incidentId, batch);
    setTimeout(() => {
      this.batches.delete(incidentId);
      this.emitLive(incidentId, EV.LIVE, batch);
    }, LIVE_BATCH_MS).unref();
  }

  /**
   * Live values are skipped, never queued, for a viewer who is falling behind: a newer one is coming,
   * and the space belongs to messages (§8.3). socket.io's own `volatile` is too eager for this. It drops
   * the second of two packets sent in the same tick even on a perfect link.
   */
  private emitLive(incidentId: string, event: string, data: unknown): void {
    for (const s of this.socketsOf(incidentId)) {
      const queued = (s.conn as unknown as { writeBuffer?: unknown[] }).writeBuffer?.length ?? 0;
      if (queued < CONGESTED_PACKETS) s.emit(event, data);
    }
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    for (const inc of this.incidents.values()) inc.log.close();
  }
}
