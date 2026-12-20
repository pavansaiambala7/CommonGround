import type { BrowserContext, CDPSession, Page, WebSocketRoute } from '@playwright/test';
import { API_ORIGIN } from '../lib/config.ts';
import type { LatLng, RecordEvent } from '../lib/types.ts';
import type { ServerClock } from './truth.ts';

export interface Sample {
  serverTs: number;
  /** Server time when this browser got it, or undefined for values replayed on connect. */
  receivedAt?: number;
  /** Always set: when it arrived, replayed or not. */
  arrived: number;
  payload: Record<string, unknown>;
}
export interface LocSample extends LatLng {
  serverTs: number;
  receivedAt?: number;
  arrived: number;
}
interface Change<T> {
  t: number;
  v: T;
}

/**
 * The network of one person. Every WebSocket between their page and the server passes through here, so we
 * - know exactly what reached this browser and when (needed to decide which freshness label is right), and
 * - can cut the line, let it go silent, or make it slow.
 */
export class Wire {
  mode: 'ok' | 'cut' | 'silent' = 'ok';
  /** Extra one-way delay and speed limit (bytes per ms), for a slow phone network. */
  delayMs = 0;
  bytesPerMs = 0;

  readonly samples = new Map<string, Sample[]>();
  readonly locations = new Map<string, LocSample[]>();
  readonly link: Change<boolean>[] = [];
  readonly sim: Change<boolean>[] = [];
  readonly presence = new Map<string, Change<'connected' | 'disconnected' | 'left'>[]>();
  readonly attached = new Map<string, Change<boolean>[]>();
  readonly sharingOff = new Map<string, Change<boolean>[]>();
  readonly events: RecordEvent[] = [];
  /** Everything that reached this browser as text, for "did something leak". Kept for events only. */
  private heard: string[] = [];
  /** Last time anything at all arrived. */
  lastHeard = 0;
  /** Commands that left the page, by type. */
  readonly sent: { t: number; text: string }[] = [];

  /** Live messages by the server time in them: when they passed here. */
  readonly passed = new Map<number, number>();

  private open = new Set<{ page: WebSocketRoute; server: WebSocketRoute; toPage: Pipe; toServer: Pipe }>();
  private cdp: CDPSession | undefined;

  /** Only for the self-test: change or swallow what this one page is told, to see whether the rules notice. */
  tamper: ((m: string | Buffer) => string | Buffer | undefined) | undefined;

  constructor(private clock: ServerClock) {}

  async attach(context: BrowserContext): Promise<void> {
    const host = new URL(API_ORIGIN).host;
    await context.routeWebSocket((u) => u.host === host, (ws) => {
      if (this.mode !== 'ok') {
        void ws.close({ code: 4000, reason: 'no network' });
        return;
      }
      const server = ws.connectToServer();
      const entry = {
        page: ws,
        server,
        toPage: new Pipe(this, (m) => {
          // Still on its way when the line was cut: it never arrives.
          if (!this.open.has(entry)) return;
          this.hear(m);
          const told = this.tamper ? this.tamper(m) : m;
          if (told !== undefined) ws.send(told);
        }),
        toServer: new Pipe(this, (m) => server.send(m)),
      };
      this.open.add(entry);
      ws.onMessage((m) => {
        if (typeof m === 'string' && m.includes('"cmd"')) this.sent.push({ t: this.clock.now(), text: m });
        entry.toServer.push(m);
      });
      server.onMessage((m) => entry.toPage.push(m));
      const shut = (code?: number, reason?: string): void => {
        if (!this.open.delete(entry)) return;
        // A second tab has its own line: closing one of them leaves the other.
        if (this.open.size === 0) this.setLink(false);
        const c = code && code >= 3000 && code < 5000 ? { code, reason } : undefined;
        void ws.close(c).catch(() => undefined);
        void server.close(c).catch(() => undefined);
      };
      ws.onClose((code, reason) => shut(code, reason));
      // While the line is silent a goodbye from the server cannot get through either.
      server.onClose((code, reason) => entry.toPage.end(() => shut(code, reason)));
    });
  }

  async attachPage(page: Page): Promise<void> {
    this.cdp = await page.context().newCDPSession(page);
  }

  private setLink(up: boolean): void {
    if (this.link.at(-1)?.v !== up) this.link.push({ t: this.clock.now(), v: up });
  }

  /** The line is gone at once and the browser knows it. `lost` messages in flight never arrive. */
  async cut(page: Page): Promise<void> {
    this.mode = 'cut';
    for (const e of [...this.open]) {
      this.open.delete(e);
      void e.page.close({ code: 4000, reason: 'no network' }).catch(() => undefined);
      void e.server.close().catch(() => undefined);
    }
    this.setLink(false);
    await page.context().setOffline(true);
  }

  /** A dead spot: nothing gets through in either direction, and nobody tells the browser. */
  silence(): void {
    this.mode = 'silent';
    for (const e of this.open) {
      e.toPage.held = true;
      e.toServer.held = true;
    }
    this.startSilence();
  }
  silentSince: number | undefined;
  /** Every silence so far: the last thing heard before it, and when it was over. */
  readonly silences: { heard: number; to?: number }[] = [];
  private startSilence(): void {
    if (this.silentSince !== undefined) return;
    this.silentSince = this.clock.now();
    this.silences.push({ heard: Math.min(this.lastHeard, this.silentSince) });
  }

  /** Only answers get lost: what the person does still reaches the server, but they do not hear back. */
  loseAnswers(): void {
    for (const e of this.open) e.toPage.held = true;
    this.startSilence();
  }

  async restore(page: Page): Promise<void> {
    this.mode = 'ok';
    this.silentSince = undefined;
    const s = this.silences.at(-1);
    if (s) s.to ??= this.clock.now();
    for (const e of this.open) {
      e.toPage.release();
      e.toServer.release();
    }
    await page.context().setOffline(false);
  }

  /** Same limits for HTTP (through the browser) and for the socket (here). */
  async slow(delayMs: number, kbitPerSec: number): Promise<void> {
    this.delayMs = delayMs;
    this.bytesPerMs = kbitPerSec / 8;
    if (!this.cdp) return;
    const on = delayMs > 0 || kbitPerSec > 0;
    await this.cdp.send('Network.enable');
    await this.cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: on ? delayMs * 2 : 0,
      downloadThroughput: on ? (kbitPerSec * 1000) / 8 : -1,
      uploadThroughput: on ? (kbitPerSec * 1000) / 8 : -1,
    });
  }

  heardText(text: string): boolean {
    return this.heard.some((h) => h.includes(text));
  }

  connectedNow(): boolean {
    return this.link.at(-1)?.v === true && this.silentSince === undefined;
  }

  /** Time since this person's line has been good. 0 when it is not. */
  goodFor(now: number): number {
    if (!this.connectedNow()) return 0;
    return now - (this.link.at(-1)?.t ?? now);
  }

  linkAt(t: number): boolean {
    let v = false;
    for (const c of this.link) if (c.t <= t) v = c.v;
    return v;
  }

  private hear(m: string | Buffer): void {
    const now = this.clock.now();
    this.lastHeard = now;
    if (typeof m !== 'string') return;
    const at = m.indexOf('[');
    if (m.startsWith('41/incident')) this.setLink(false);
    if (!m.startsWith('42/incident,') || at < 0) return;
    // The same first time stamp the page looks at (see probe.ts): tells how long the last piece of the way took.
    if (m.startsWith('42/incident,["l')) {
      const ts = Number(/"serverTs":(\d+)/.exec(m)?.[1] ?? 0);
      if (ts && !this.passed.has(ts)) this.passed.set(ts, now);
      if (this.passed.size > 200) this.passed.delete(this.passed.keys().next().value!);
    }
    let name: string;
    let data: unknown;
    try {
      [name, data] = JSON.parse(m.slice(at)) as [string, unknown];
    } catch {
      return;
    }
    if (name === 'init') {
      const i = data as { events: RecordEvent[]; live: RawSample[]; locations: RawLoc[]; simOnline: boolean };
      this.setLink(true);
      this.heard.push(JSON.stringify(i.events));
      for (const e of i.events ?? []) this.event(e, now);
      for (const s of i.live ?? []) this.sample(s, now, true);
      for (const l of i.locations ?? []) this.loc(l, now, true);
      this.sim.push({ t: now, v: i.simOnline });
    } else if (name === 'event') {
      this.heard.push(m);
      this.event(data as RecordEvent, now);
    } else if (name === 'live') {
      for (const s of data as RawSample[]) this.sample(s, now, false);
    } else if (name === 'loc') {
      this.loc(data as RawLoc, now, false);
    } else if (name === 'sim') {
      this.sim.push({ t: now, v: (data as { online: boolean }).online });
    } else if (name === 'ended') {
      this.setLink(false);
    } else {
      this.heard.push(m);
    }
  }

  private event(e: RecordEvent, now: number): void {
    this.events.push(e);
    const who = String(e.data['participantId'] ?? '');
    const p = (v: 'connected' | 'disconnected' | 'left'): void => {
      const l = this.presence.get(who) ?? [];
      // Several events can come in one message: keep their order visible in the times.
      l.push({ t: Math.max(now, (l.at(-1)?.t ?? 0) + 0.01), v });
      this.presence.set(who, l);
    };
    // Coming back is written down a moment before the connection is: in between they are not connected.
    if (e.type === 'participant.rejoined') p('disconnected');
    if (e.type === 'participant.connected') p('connected');
    if (e.type === 'participant.disconnected' && this.presence.get(who)?.at(-1)?.v !== 'left') p('disconnected');
    if (e.type === 'participant.left') p('left');
    if (e.type === 'participant.location_off') push(this.sharingOff, who, { t: now, v: true });
    if (e.type === 'drone.attached' || e.type === 'drone.detached') push(this.attached, String(e.data['deviceId']), { t: now, v: e.type === 'drone.attached' });
  }

  private sample(s: RawSample, now: number, replay: boolean): void {
    const key = `${s.deviceId}|${s.attribute}`;
    const l = this.samples.get(key) ?? [];
    l.push({ serverTs: s.serverTs, receivedAt: replay ? undefined : now, arrived: now, payload: s.payload });
    if (l.length > 400) l.splice(0, 100);
    this.samples.set(key, l);
  }

  private loc(l: RawLoc, now: number, replay: boolean): void {
    if (!l?.position) return;
    const list = this.locations.get(l.participantId) ?? [];
    list.push({ ...l.position, serverTs: l.serverTs, receivedAt: replay ? undefined : now, arrived: now });
    if (list.length > 400) list.splice(0, 100);
    this.locations.set(l.participantId, list);
    this.sharingOff.delete(l.participantId);
  }
}

interface RawSample {
  deviceId: string;
  attribute: string;
  payload: Record<string, unknown>;
  serverTs: number;
}
interface RawLoc {
  participantId: string;
  position: LatLng;
  serverTs: number;
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const l = m.get(k) ?? [];
  l.push(v);
  m.set(k, l);
}

/** One direction of a line: keeps the order, adds delay, and can hold everything back. */
class Pipe {
  held = false;
  private waiting: (string | Buffer)[] = [];
  private ending: (() => void) | undefined;
  private freeAt = 0;
  constructor(
    private wire: Wire,
    private out: (m: string | Buffer) => void,
  ) {}

  push(m: string | Buffer): void {
    if (this.held) {
      this.waiting.push(m);
      return;
    }
    const { delayMs, bytesPerMs } = this.wire;
    const now = Date.now();
    if (!delayMs && !bytesPerMs && now >= this.freeAt) {
      this.safe(m);
      return;
    }
    const start = Math.max(now, this.freeAt - delayMs);
    const at = start + (bytesPerMs ? m.length / bytesPerMs : 0) + delayMs;
    this.freeAt = at;
    setTimeout(() => (this.held ? this.waiting.push(m) : this.safe(m)), at - now);
  }

  end(f: () => void): void {
    if (this.held) this.ending = f;
    else f();
  }

  release(): void {
    this.held = false;
    for (const m of this.waiting.splice(0)) this.safe(m);
    this.ending?.();
    this.ending = undefined;
  }

  private safe(m: string | Buffer): void {
    try {
      this.out(m);
    } catch {
      // The other side is gone already.
    }
  }
}
