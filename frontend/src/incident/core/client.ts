import { DRONE_TEAM, PURPOSE_LABEL, alertText, moveBy, personName, type IncidentAck, type IncidentCommandBody, type IncidentEvent, type LatLng, type LocationUpdate } from '@cockpit/protocol';
import { IncidentConnection } from './connection';
import { Outbox, compressPhoto } from './outbox';
import type { StoredSession } from './session';
import { useIncident } from './store';
import { readJson, uid, writeJson } from './util';

const LOCATE_EVERY_MS = 3000;
/** The oldest fix we accept from the phone. */
const MAX_FIX_AGE_MS = 1000;

/**
 * How old a position really is. Browsers may keep the first `timestamp` for as long as a person stands still,
 * which would make someone who is fine look lost. But the browser also promises that what it hands over is no older
 * than `maximumAge` at the moment we asked, so the true age is never more than that plus the time it took to answer.
 */
export function fixAge(now: number, askedAt: number, timestamp: number): number {
  return Math.max(0, Math.min(now - timestamp, now - askedAt + MAX_FIX_AGE_MS));
}

/** What this person decided about sharing, kept over a reload. */
type Choice = { mode: 'off' } | { mode: 'manual'; position: LatLng };

export type LocationMode = 'off' | 'waiting' | 'gps' | 'manual' | 'mock' | 'denied';

/** `?mockLocation=lat,lng` stands in for a phone's GPS (demo and tests). Survives in-app navigation. */
function mockFromUrl(): LatLng | null {
  const raw = new URLSearchParams(location.search).get('mockLocation');
  const [lat, lng] = (raw ?? '').split(',').map(Number);
  return raw && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

/** Everything the screens need to act on the incident they are in. One per page. */
class IncidentClient {
  session: StoredSession | null = null;
  private link: IncidentConnection | null = null;
  private outbox: Outbox | null = null;
  private locator: ReturnType<typeof setInterval> | undefined;
  private manual: LatLng | null = null;
  private mock: LatLng | null = null;
  /** This device's own latest position, also while it cannot be sent. */
  private fix: { position: LatLng; at: number } | null = null;
  private modeListeners = new Set<(m: LocationMode) => void>();
  locationMode: LocationMode = 'off';

  start(session: StoredSession, opts: { rejoin: boolean }): void {
    this.stop();
    useIncident.getState().reset();
    useIncident.setState({ me: session.participantId, incidentId: session.incidentId });
    this.session = session;
    this.link = new IncidentConnection(session.token, opts.rejoin, {
      onEvent: (e) => this.notice(e),
      onReady: (missed) => {
        this.outbox?.resume();
        this.confirmDelivery(useIncident.getState().events);
        const worth = missed.filter((e) => !e.type.startsWith('message.receipt') && !e.type.startsWith('participant.') && e.actor.id !== session.participantId);
        if (worth.length) useIncident.getState().toast('info', `Back online. ${worth.length} ${worth.length === 1 ? 'thing' : 'things'} happened while you were away: see What happened.`);
      },
    });
    this.outbox = new Outbox(this.link, session);
    this.mock = mockFromUrl();
    const choice = readJson<Choice | null>(this.choiceKey(), null);
    if (this.mock) this.shareLocation('mock');
    else if (choice?.mode === 'manual') this.setManual(choice.position);
  }

  stop(): void {
    clearInterval(this.locator);
    this.link?.close();
    this.link = null;
    this.outbox = null;
    this.session = null;
    this.manual = null;
    this.fix = null;
    this.setMode('off');
  }

  private choiceKey = () => `lir.where.${this.session?.incidentId}.${this.session?.participantId}`;

  /** They said "stop sharing" earlier. A reload must not quietly start it again. */
  get choseNotToShare(): boolean {
    return readJson<Choice | null>(this.choiceKey(), null)?.mode === 'off';
  }

  /** Where this device is, with its age. Null when the person is not sharing. */
  here(): { position: LatLng; ageMs: number } | null {
    return this.fix && !['off', 'denied'].includes(this.locationMode) ? { position: this.fix.position, ageMs: Date.now() - this.fix.at } : null;
  }

  /**
   * For things that must happen now or not at all: ending, leaving, handing over. If they waited in the outbox,
   * an incident could close by itself an hour after somebody pressed a button that seemed to do nothing.
   */
  async now(cmd: IncidentCommandBody): Promise<IncidentAck> {
    const { toast, hearing } = useIncident.getState();
    if (!this.link?.ready || !hearing) {
      toast('error', 'You are offline, so nothing was changed. Try again when you are connected.');
      return { ok: false, error: 'offline' };
    }
    try {
      const ack = await this.link.send({ ...cmd, opId: uid() });
      if (!ack.ok) toast('error', `That did not work: ${ack.error}`);
      return ack;
    } catch {
      toast('error', 'No answer came back. Check whether it worked before you try again.');
      return { ok: false, error: 'no answer' };
    }
  }

  do(cmd: IncidentCommandBody): Promise<IncidentAck> {
    return this.outbox ? this.outbox.add(cmd) : Promise.resolve({ ok: false, error: 'not connected' });
  }

  /** For actions where the person is waiting for the answer: says what went wrong instead of failing quietly. */
  async ask(cmd: IncidentCommandBody): Promise<IncidentAck> {
    const ack = await this.do(cmd);
    if (!ack.ok) {
      useIncident.getState().toast('error', `That did not work: ${ack.error}`);
      const stuck = useIncident.getState().outbox.find((q) => q.cmd === cmd);
      if (stuck) this.outbox?.discard(stuck.opId);
    }
    return ack;
  }

  discard(opId: string): void {
    this.outbox?.discard(opId);
  }

  async report(note: string, photo: File | null, position: LatLng | undefined, link?: Extract<IncidentCommandBody, { type: 'report.create' }>['link']): Promise<void> {
    const reportId = uid();
    const dataUrl = photo ? await compressPhoto(photo).catch(() => null) : null;
    void this.do({ type: 'report.create', reportId, note, position, photoExpected: !!dataUrl, link });
    if (dataUrl) this.outbox?.addPhoto(reportId, dataUrl);
    else if (photo) useIncident.getState().toast('warning', 'That picture could not be read. The note was shared without it.');
  }

  // ---- where I am ----

  onLocationMode(fn: (m: LocationMode) => void): () => void {
    this.modeListeners.add(fn);
    fn(this.locationMode);
    return () => this.modeListeners.delete(fn);
  }

  private setMode(m: LocationMode): void {
    this.locationMode = m;
    for (const fn of this.modeListeners) fn(m);
  }

  shareLocation(how: 'gps' | 'mock'): void {
    if (how === 'gps' && this.mock) how = 'mock';
    if (how === 'gps' && !('geolocation' in navigator)) return this.setMode('denied');
    clearInterval(this.locator);
    if (how === 'gps') writeJson(this.choiceKey(), undefined);
    this.setMode(how === 'mock' ? 'mock' : 'waiting');
    this.locateNow();
    this.locator = setInterval(() => this.locateNow(), LOCATE_EVERY_MS);
  }

  /** "I am here": for phones that refuse GPS and for people at a command post. */
  setManual(position: LatLng): void {
    this.manual = position;
    writeJson(this.choiceKey(), { mode: 'manual', position } satisfies Choice);
    clearInterval(this.locator);
    this.setMode('manual');
    this.locateNow();
    this.locator = setInterval(() => this.locateNow(), LOCATE_EVERY_MS);
  }

  stopSharing(): void {
    clearInterval(this.locator);
    writeJson(this.choiceKey(), { mode: 'off' } satisfies Choice);
    void this.do({ type: 'location.stop' });
    this.setMode('off');
  }

  walk(bearing: number, metres = 15): void {
    if (!this.mock) return;
    this.mock = moveBy(this.mock, bearing, metres);
    this.locateNow();
  }

  private locateNow(): void {
    const send = (u: LocationUpdate) => {
      this.fix = { position: u.position, at: Date.now() - u.fixAgeMs };
      this.link?.locate(u);
    };
    if (this.locationMode === 'mock' && this.mock) return send({ position: this.mock, accuracy: 5, source: 'gps', fixAgeMs: 0 });
    if (this.locationMode === 'manual' && this.manual) return send({ position: this.manual, source: 'manual', fixAgeMs: 0 });
    const askedAt = Date.now();
    navigator.geolocation.getCurrentPosition(
      (p) => {
        // The answer may come after the person stopped sharing.
        if (this.locationMode !== 'waiting' && this.locationMode !== 'gps') return;
        if (this.locationMode === 'waiting') this.setMode('gps');
        send({ position: { lat: p.coords.latitude, lng: p.coords.longitude }, accuracy: p.coords.accuracy, source: 'gps', fixAgeMs: fixAge(Date.now(), askedAt, p.timestamp) });
      },
      (err) => {
        if (err.code !== err.PERMISSION_DENIED) return;
        clearInterval(this.locator);
        this.setMode('denied');
      },
      { enableHighAccuracy: true, maximumAge: MAX_FIX_AGE_MS, timeout: 10_000 },
    );
  }

  // ---- what people are told without looking (§7.6) ----

  private confirmDelivery(events: IncidentEvent[]): void {
    const { state, me, outbox } = useIncident.getState();
    const queued = new Set(outbox.flatMap((q) => (q.cmd.type === 'message.receipt' ? [q.cmd.messageId] : [])));
    for (const e of events) {
      if (e.type !== 'message.sent' || e.actor.id === me || queued.has(e.data.messageId)) continue;
      if (!state.messages[e.data.messageId]?.receipts[me]?.delivered) void this.do({ type: 'message.receipt', messageId: e.data.messageId, state: 'delivered' });
    }
  }

  private notice(e: IncidentEvent): void {
    const { state, me, toast } = useIncident.getState();
    if (e.type === 'message.sent') {
      this.confirmDelivery([e]);
      if (e.actor.id !== me && !e.data.urgent && !useIncident.getState().readingMessages) toast('info', `${e.actor.name}: ${e.data.body}`);
      return;
    }
    if (e.actor.id === me) return;
    const who = e.actor.name;
    const team = state.participants[me]?.team;
    const drone = 'deviceId' in e.data && e.data.deviceId ? (state.drones[e.data.deviceId]?.name ?? e.data.deviceId) : '';
    switch (e.type) {
      case 'drone.alert':
        if (e.data.level !== 'info') toast(e.data.level, `${drone} ${alertText(e.data.code, e.data.message)}`);
        return;
      case 'drone.detached':
        return toast('warning', `${e.data.name} is no longer part of this incident`);
      case 'participant.alert': {
        const p = personName(state, e.data.participantId);
        if (e.data.kind === 'recovered') return toast('info', `${p} is reporting again`);
        return toast('warning', e.data.kind === 'silent' ? `No signal from ${p}` : `${p} has not moved for a while`);
      }
      case 'participant.left':
        return toast('info', `${who} left the incident`);
      case 'owner.changed':
        return toast('info', e.data.to === me ? 'You now own this incident' : `${personName(state, e.data.to)} now owns this incident`);
      case 'incident.area':
        return toast('warning', `${who} changed the incident area`);
      case 'annotation.created':
      case 'annotation.updated':
      case 'annotation.removed': {
        const a = state.annotations[e.data.annotationId];
        if (!a) return;
        const mine = a.assignedTeam && a.assignedTeam === team;
        const serious = a.purpose === 'danger' || a.purpose === 'nogo';
        const verb = e.type === 'annotation.created' ? 'marked' : e.type === 'annotation.updated' ? 'changed' : 'removed';
        return toast(serious ? 'warning' : 'info', `${who} ${verb} ${PURPOSE_LABEL[a.purpose].toLowerCase()}: ${a.label}${mine ? ' (your team)' : ''}`);
      }
      case 'report.created':
        return toast('warning', `${who} reported: ${e.data.note}`);
      case 'request.created':
        if (team === DRONE_TEAM || state.ownerId === me) toast('warning', `${who} asks the drone team: ${e.data.link?.label ?? e.data.note}`);
        return;
      case 'request.updated':
        if (state.requests[e.data.requestId]?.by === me) toast('info', e.data.status === 'done' ? 'The drone team finished your request' : 'The drone team is on your request');
    }
  }
}

export const client = new IncidentClient();
