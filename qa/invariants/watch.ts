/**
 * Looks at every open screen twice a second and runs every rule on it. A rule must be broken in two looks
 * in a row before it counts, so a screen that is just being redrawn is never a finding.
 */
import { SETTLE_MS } from '../lib/config.ts';
import type { Finding } from '../lib/ledger.ts';
import { sleep } from '../lib/util.ts';
import { screensAgainstEachOther } from '../oracles/consistency.ts';
import { marginOf } from '../oracles/freshness.ts';
import type { Person } from '../fixtures/participants.ts';
import type { Scene } from '../fixtures/scene.ts';
import { RULES } from './rules.ts';
import { READ_PAGE, type PageSample } from './sample.ts';

export const EVERY_MS = 500;
const PING_MS = 100;

export class Watch {
  private on = false;
  private loop: Promise<void> | undefined;
  private pings = new Map<Person, Promise<void>>();
  private before = new Map<string, Set<string>>();
  private lags = new Map<Person, { t: number; ms: number }[]>();
  readonly latest = new Map<Person, { s: PageSample; t: number }>();
  /** How many looks were made, per rule set. Zero looks would mean: nothing was checked. */
  looks = 0;
  errors: string[] = [];
  readonly worst = new Map<string, { lag: number; stall: number }>();

  constructor(private scene: Scene) {}

  start(): void {
    if (this.on) return;
    this.on = true;
    this.loop = (async () => {
      while (this.on) {
        const t = Date.now();
        await this.look();
        await sleep(Math.max(50, EVERY_MS - (Date.now() - t)));
      }
    })();
  }

  async stop(): Promise<void> {
    this.on = false;
    await this.loop;
    await Promise.all(this.pings.values());
  }

  /**
   * How long a message needs to reach this page, asked ten times a second for every page by itself. Our
   * question travels the same way as the messages. It must not wait for the looks: these wait for the
   * slowest page, and then a delay of another page in the meantime would not be noticed.
   */
  private async ping(p: Person): Promise<void> {
    while (this.on && p.page && !p.page.isClosed()) {
      const asked = Date.now();
      const now = await p.look<number>('window.__qa?.now()');
      const ms = now === undefined ? Date.now() - asked : Math.max(0, now - asked);
      const l = (this.lags.get(p) ?? []).filter((x) => asked - x.t < 5000);
      l.push({ t: asked, ms });
      this.lags.set(p, l);
      await sleep(PING_MS);
    }
    this.pings.delete(p);
  }

  private async look(): Promise<void> {
    const { scene } = this;
    for (const p of scene.persons) if (p.id && !this.pings.has(p)) this.pings.set(p, this.ping(p));
    const open = scene.persons.filter((p) => p.id && p.page && !p.page.isClosed() && p.expectLive);
    const views = await Promise.all(
      open.map(async (p) => {
        const asked = Date.now();
        const s = await p.look<PageSample>(READ_PAGE);
        if (!s || !p.expectLive) return undefined;
        s.lag = Math.max(s.now - asked, 0, ...(this.lags.get(p) ?? []).filter((l) => l.t + l.ms > asked - 4000).map((l) => l.ms));
        // And measured on the messages themselves, which can be slower than our question.
        for (const g of s.got) {
          const passed = p.wire.passed.get(g.ts);
          if (passed !== undefined && g.t > asked - 4000) s.lag = Math.max(s.lag, Math.round(scene.truth.clock.fromLocal(g.t) - passed));
        }
        const w = this.worst.get(p.name) ?? { lag: 0, stall: 0 };
        this.worst.set(p.name, { lag: Math.max(w.lag, s.lag), stall: Math.max(w.stall, Math.round(s.stall)) });
        return { p, s, t: scene.truth.clock.fromLocal(s.now) };
      }),
    );
    const ready = [];
    for (const v of views) {
      if (!v) continue;
      const { p, s, t } = v;
      const prev = this.latest.get(p);
      this.latest.set(p, { s, t });
      this.looks++;
      this.bookkeeping(p, s, t);
      const margin = marginOf(scene, s);
      const settled = p.wire.goodFor(t) > SETTLE_MS && p.wire.delayMs === 0 && s.stall < 500 && s.lag < 500 && !scene.diary.faultNear(t, SETTLE_MS, ['socket-refuse', 'socket-kick']);
      const now = new Map<string, Finding>();
      for (const rule of RULES) {
        try {
          rule.run({ scene, p, s, t, margin, settled, prev }, (f) => now.set(`${rule.name}|${f.key}`, { ...f, key: `${f.rule}|${f.key}`, who: p.who }));
        } catch (e) {
          this.error(`Rule ${rule.name}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
        }
      }
      this.count(p.who, now);
      if (settled && s.lir) ready.push({ p, s: s.lir });
    }
    // All screens against each other, when nobody has done anything for a while.
    const t = scene.truth.clock.now();
    const first = ready[0];
    const quiet = t - scene.diary.lastDeed > SETTLE_MS + 500 && !scene.diary.faultNear(t, 8000, ['sim-offline']);
    const now = new Map<string, Finding>();
    if (first && quiet) for (const other of ready.slice(1)) screensAgainstEachOther(first, other, (f) => now.set(f.key, { ...f, key: `${f.rule}|${f.key}`, who: `${first.p.name} and ${other.p.name}` }));
    this.count('all', now);
    if (scene.truth.silentFor() > 10_000) this.error('The simulator snapshot has not answered for 10 s');
  }

  private count(who: string, now: Map<string, Finding>): void {
    const last = this.before.get(who) ?? new Set();
    for (const [k, f] of now) if (last.has(k)) this.scene.ledger.add(f);
    this.before.set(who, new Set(now.keys()));
  }

  private error(text: string): void {
    if (this.errors.length < 10 && !this.errors.some((e) => e.slice(0, 80) === text.slice(0, 80))) this.errors.push(text);
  }

  /** Things done while cut off become certain at the moment the person's own screen says so. */
  private bookkeeping(p: Person, s: PageSample, t: number): void {
    const l = s.lir;
    if (!l) return;
    const d = this.scene.diary;
    const sure = (x: { outcome: string; confirmed?: number }): void => {
      x.outcome = 'sure';
      x.confirmed = t;
    };
    for (const m of d.said) {
      if (m.by === p.id && m.outcome === 'pending' && l.messages.some((x) => x.body === m.text)) sure(m);
      if (l.messages.some((x) => x.body === m.text) && !p.sawMessage.has(m.text)) p.sawMessage.set(m.text, t);
    }
    for (const r of d.reports) if (r.by === p.id && r.outcome === 'pending' && l.reports.some((x) => x.note === r.text && (!r.photo || x.hasPhoto))) sure(r);
    // A mark is drawn on the own map before the server has it. It is certain once it came back over the line.
    for (const m of d.marks) if (m.by === p.id && m.outcome === 'pending' && p.wire.events.some((e) => e.type === 'annotation.created' && e.data['label'] === m.text)) sure(m);
    for (const a of d.asks) if (a.by === p.id && a.outcome === 'pending' && p.askId(a)) sure(a);
  }
}
