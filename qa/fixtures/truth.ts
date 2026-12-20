import { API, API_ORIGIN } from '../lib/config.ts';
import { io, type Socket } from 'socket.io-client';
import type { SimState } from '../lib/api.ts';
import type { LatLng } from '../lib/types.ts';
import { distanceToPiece, sleep } from '../lib/util.ts';

export interface DroneTruth extends LatLng {
  t: number;
  height: number;
  heading: number;
  battery: number;
  status: string;
}

/**
 * The server's clock, read from the `Date` header of its answers. The header only has whole seconds, but
 * each answer says: the offset is between (date - time I got it) and (date + 1 s - time I asked).
 * Many answers at different moments leave a narrow band. `error` is half of that band.
 */
export class ServerClock {
  private lo = -Infinity;
  private hi = Infinity;
  /** Every time the two clocks were found to have moved apart: local time and the new offset. */
  readonly jumps: { at: number; from: number; to: number }[] = [];

  see(dateHeader: string | null, asked: number, got: number): void {
    if (!dateHeader) return;
    const d = Date.parse(dateHeader);
    if (Number.isNaN(d)) return;
    const lo = d - got;
    const hi = d + 1000 - asked;
    if (lo > this.hi + 50 || hi < this.lo - 50) {
      // The two clocks moved apart (a container clock can jump). Start again.
      const before = this.offset;
      this.lo = lo;
      this.hi = hi;
      this.jumps.push({ at: got, from: before, to: this.offset });
      return;
    }
    this.lo = Math.max(this.lo, lo);
    this.hi = Math.min(this.hi, hi);
    // Let the band breathe a little, so slow drift does not make it empty.
    this.lo -= 0.02;
    this.hi += 0.02;
  }
  get offset(): number {
    return Number.isFinite(this.lo) && Number.isFinite(this.hi) ? (this.lo + this.hi) / 2 : 0;
  }
  get error(): number {
    return Number.isFinite(this.lo) && Number.isFinite(this.hi) ? Math.max(0, (this.hi - this.lo) / 2) : 1000;
  }
  now(): number {
    return Date.now() + this.offset;
  }
  fromLocal(local: number): number {
    return local + this.offset;
  }
}

export interface Reported {
  t: number;
  payload: Record<string, unknown>;
}

/**
 * What is really going on, from two sources that have nothing to do with the incident page:
 * 1. the simulator snapshot over HTTP, five times a second (socket faults do not touch it);
 * 2. the raw telemetry topics of the operator's own socket, for fields the snapshot does not have.
 *    Socket faults do touch these, so oracles only use them when no such fault is active.
 */
export class Truth {
  readonly clock = new ServerClock();
  private history = new Map<string, DroneTruth[]>();
  private removedAt = new Map<string, number>();
  private raw = new Map<string, Reported[]>();
  private socket: Socket | undefined;
  private running = false;
  private loop: Promise<void> | undefined;
  /** Moments when the snapshot could not be read. */
  readonly gaps: { from: number; to: number }[] = [];
  private lastOk = Date.now();
  latest: SimState | undefined;

  /** Asks quickly for a moment, across the change of a second, so the clock is known well from the start. */
  private async sync(): Promise<void> {
    const end = Date.now() + 4000;
    while (Date.now() < end && this.clock.error > 25) {
      const asked = Date.now();
      const r = await fetch(`${API}/control/fault`, { signal: AbortSignal.timeout(3000) }).catch(() => undefined);
      this.clock.see(r?.headers.get('date') ?? null, asked, Date.now());
      await sleep(8);
    }
  }

  async start(): Promise<void> {
    this.running = true;
    await this.sync();
    await this.poll();
    this.loop = (async () => {
      while (this.running) {
        const t = Date.now();
        await this.poll();
        await sleep(Math.max(20, 200 - (Date.now() - t)));
      }
    })();
    this.socket = io(API_ORIGIN, { auth: { 'org-id': 'flytbase' }, reconnectionDelay: 300, reconnectionDelayMax: 1000 });
    const follow = (id: string): void => {
      for (const a of ['heartbeat', 'global_position', 'attitude', 'battery', 'flight_status']) this.follow(id, a);
    };
    this.socket.on('connect', () => {
      this.socket?.emit('Subscribe', { topic: 'devices' });
      for (const key of this.raw.keys()) this.socket?.emit('Subscribe', { topic: key });
    });
    this.socket.on('devices', (list: unknown) => {
      const devices = Array.isArray(list) ? (list as { id: string; type: string; dockId?: string }[]) : [];
      for (const d of devices) {
        if (d.type === 'drone') follow(d.id);
        else this.follow(d.id, 'dock');
      }
    });
  }

  private follow(id: string, attribute: string): void {
    const topic = `flytbase/${id}/telemetry/${attribute}`;
    if (this.raw.has(topic)) return;
    this.raw.set(topic, []);
    this.socket?.on(topic, (payload: Record<string, unknown>) => {
      const list = this.raw.get(topic);
      if (!list) return;
      list.push({ t: this.clock.now(), payload });
      if (list.length > 1500) list.splice(0, 300);
    });
    this.socket?.emit('Subscribe', { topic });
  }

  async stop(): Promise<void> {
    this.running = false;
    this.socket?.disconnect();
    await this.loop;
  }

  private async poll(): Promise<void> {
    const asked = Date.now();
    try {
      const r = await fetch(`${API}/control/state`, { signal: AbortSignal.timeout(3000) });
      const got = Date.now();
      this.clock.see(r.headers.get('date'), asked, got);
      if (!r.ok) throw new Error(String(r.status));
      const s = (await r.json()) as SimState;
      this.latest = s;
      const t = this.clock.fromLocal((asked + got) / 2);
      for (const d of Object.values(s.drones)) {
        const list = this.history.get(d.id) ?? [];
        list.push({ t, lat: d.latitude, lng: d.longitude, height: d.height, heading: d.heading, battery: d.battery, status: d.status });
        if (list.length > 6000) list.splice(0, 1000);
        this.history.set(d.id, list);
        this.removedAt.delete(d.id);
      }
      for (const id of this.history.keys()) if (!s.drones[id] && !this.removedAt.has(id)) this.removedAt.set(id, t);
      if (got - this.lastOk > 1000) this.gaps.push({ from: this.clock.fromLocal(this.lastOk), to: t });
      this.lastOk = got;
    } catch {
      // Written down as a gap when the next answer comes.
    }
  }

  /** Milliseconds since the snapshot was last read. */
  silentFor(): number {
    return Date.now() - this.lastOk;
  }

  hasGap(from: number, to: number): boolean {
    return this.gaps.some((g) => g.from < to && g.to > from) || this.silentFor() > 1000;
  }

  /** Like hasGap, for a time that lies further back. */
  hasGapIn(from: number, to: number): boolean {
    return this.gaps.some((g) => g.from < to && g.to > from);
  }

  exists(id: string): boolean {
    return this.history.has(id) && !this.removedAt.has(id);
  }

  drones(): string[] {
    return [...this.history.keys()].filter((id) => this.exists(id));
  }

  now(id: string): DroneTruth | undefined {
    return this.history.get(id)?.at(-1);
  }

  /** The readings between two moments, with one on each side so nothing in between is missed. */
  between(id: string, from: number, to: number): DroneTruth[] {
    const list = this.history.get(id) ?? [];
    let a = list.length - 1;
    while (a > 0 && (list[a] as DroneTruth).t > from) a--;
    const out: DroneTruth[] = [];
    for (let i = Math.max(0, a); i < list.length; i++) {
      out.push(list[i] as DroneTruth);
      if ((list[i] as DroneTruth).t > to) break;
    }
    return out;
  }

  /** Shortest distance from `p` to the way this drone flew between two moments. */
  distanceToPath(id: string, p: LatLng, from: number, to: number): number {
    const list = this.between(id, from, to);
    if (list.length === 0) return Infinity;
    let best = Infinity;
    for (let i = 0; i < list.length; i++) {
      best = Math.min(best, distanceToPiece(p, list[Math.max(0, i - 1)] as DroneTruth, list[i] as DroneTruth));
    }
    return best;
  }

  /** What the drone itself reported on the raw topic between two moments, with one before. */
  reported(device: string, attribute: string, from: number, to: number): Reported[] {
    const list = this.raw.get(`flytbase/${device}/telemetry/${attribute}`) ?? [];
    const out: Reported[] = [];
    let before: Reported | undefined;
    for (const r of list) {
      if (r.t < from) before = r;
      else if (r.t <= to) out.push(r);
    }
    return before ? [before, ...out] : out;
  }
}
