import type { Browser } from '@playwright/test';
import { http, StackDown, type ClosedRecord, type Started } from '../lib/api.ts';
import { SETTLE_MS } from '../lib/config.ts';
import { Blocked, type Ledger } from '../lib/ledger.ts';
import type { LatLng } from '../lib/types.ts';
import { offset, Random, sleep, until } from '../lib/util.ts';
import { Watch } from '../invariants/watch.ts';
import type { ClipLibrary } from '../oracles/clips.ts';
import { checkRecord } from '../oracles/record.ts';
import { Diary } from './diary.ts';
import { inviteUrl, Person, type PersonOptions } from './participants.ts';
import { Truth } from './truth.ts';
import { World } from './world.ts';

/** The middle of the four docks. People are placed around it. */
export const SITE: LatLng = { lat: 18.5619, lng: 73.6962 };
export const near = (east: number, north: number): LatLng => offset(SITE, east, north);

/**
 * One incident with its people, the shared world and everything that watches them. A scenario is a list of
 * `step`s. A step that a person cannot finish becomes a finding, and the next step goes on.
 */
export class Scene {
  readonly truth = new Truth();
  readonly diary: Diary;
  readonly rng: Random;
  readonly watch: Watch;
  readonly world: World;
  readonly persons: Person[] = [];
  invite = '';
  review = '';
  /** Somebody is joining right now and has no id in the diary yet. */
  joining = false;
  private gone = new Map<string, number>();
  private finished = false;

  /** Moments when this test process itself could not run: [ms since start, length]. */
  readonly hiccups: [number, number][] = [];
  private pulse: NodeJS.Timeout;

  constructor(
    readonly browser: Browser,
    readonly ledger: Ledger,
    readonly clips: ClipLibrary,
    fleet: string[],
    readonly seed: string,
  ) {
    const now = (): number => this.truth.clock.now();
    this.diary = new Diary(ledger.startedAt, now);
    this.world = new World(fleet, this.diary, now);
    this.rng = new Random(seed);
    this.watch = new Watch(this);
    let last = Date.now();
    this.pulse = setInterval(() => {
      const t = Date.now();
      if (t - last > 300) this.hiccups.push([last - ledger.startedAt, t - last]);
      last = t;
    }, 50);
  }

  /** A text that exists only once in the whole run, so it can be found anywhere. */
  text(words: string): string {
    return `${words} #${this.rng.code()}`;
  }

  async step(title: string, fn: () => Promise<void>): Promise<boolean> {
    this.diary.lines.push({ atMs: Date.now() - this.ledger.startedAt, who: '', what: `— ${title}` });
    try {
      await fn();
      return true;
    } catch (e) {
      if (e instanceof Blocked) return false;
      throw e;
    }
  }

  person(o: PersonOptions): Person {
    return new Person({ browser: this.browser, ledger: this.ledger, diary: this.diary, truth: this.truth, rng: this.rng }, o);
  }

  /** Starts an incident over HTTP and opens the page of its owner. */
  async start(o: Partial<PersonOptions> & { incident?: string; stationaryAfterSec?: number; noPage?: boolean } = {}): Promise<Person> {
    const { incident, stationaryAfterSec, noPage, ...rest } = o;
    const name = incident ?? `Warehouse fire ${this.rng.code()}`;
    const owner = this.person({ name: 'Olga', team: 'Drone team', role: 'remote', ...rest });
    const before = this.truth.clock.now();
    const r = await http<Started>('POST', '/incidents', { name, ownerName: owner.name, drones: this.world.fleet, ...(stationaryAfterSec ? { settings: { stationaryAfterSec } } : {}) });
    if (r.status !== 201) throw new StackDown(`Starting an incident answered ${r.status}`);
    const at = this.truth.clock.now();
    this.diary.incident = { id: r.body.incidentId, name, startedAt: at, startedBefore: before, reviewToken: r.body.reviewToken, inviteToken: r.body.inviteToken };
    this.diary.note(owner.name, `starts the incident “${name}”`);
    this.invite = inviteUrl(r.body.inviteToken);
    this.review = r.body.reviewToken;
    owner.id = r.body.session.participantId;
    this.diary.owners.push({ id: owner.id, at });
    if (noPage) return owner;
    await owner.openBrowser({ key: `lir.session.${r.body.inviteToken}`, value: { ...r.body.session, name: owner.name } });
    this.persons.push(owner);
    await owner.goto(this.invite);
    await owner.attempt('FR-1.1', 'open the incident they started', async () => {
      await owner.t('incident-page').waitFor({ timeout: 30_000 });
      await owner.see(async () => (await owner.shown())?.link === 'connected', 'the live incident', 30_000);
    });
    owner.enter(before);
    this.watch.start();
    return owner;
  }

  /** Somebody gets the link and joins through the page. */
  async join(o: PersonOptions): Promise<Person> {
    const p = this.person(o);
    this.joining = true;
    try {
      await p.openBrowser();
      this.persons.push(p);
      await p.join(this.invite);
    } finally {
      // Others may hear of the newcomer a moment before the newcomer's own page is ready.
      setTimeout(() => (this.joining = false), 1500);
    }
    this.watch.start();
    return p;
  }

  dropField(key: string): void {
    this.gone.set(key, this.truth.clock.now());
  }
  fieldsBack(): void {
    this.gone.clear();
  }
  fieldGoneSince(key: string): number | undefined {
    return this.gone.get(key);
  }

  /** Nobody does anything until every screen must be up to date, and has been looked at twice since. */
  async settle(): Promise<void> {
    const end = this.diary.lastDeed + SETTLE_MS + 1800;
    await sleep(Math.max(1200, end - this.truth.clock.now()));
  }

  /** A single check in a scenario. */
  check(ok: boolean, requirement: string, who: Person | string, sentence: string, expected: string, observed: string): boolean {
    const name = who instanceof Person ? who.who : who;
    return this.ledger.check(ok, { requirement, rule: 'scenario', key: `scenario|${sentence.slice(0, 90)}`, who: name, sentence, expected, observed });
  }

  /** Something must become true within a time. When it does not, that is a finding; the scenario goes on. */
  async expect(check: () => Promise<boolean> | boolean, ms: number, requirement: string, who: Person | string, sentence: string, expected: string, observed: string | (() => Promise<string> | string)): Promise<boolean> {
    const ok = Boolean(await until(check, ms, 150));
    return this.check(ok, requirement, who, sentence, expected, ok ? '' : typeof observed === 'string' ? observed : await observed());
  }

  get live(): Person[] {
    return this.persons.filter((p) => p.expectLive);
  }

  /** Ends the incident if nobody did, checks that live access stops everywhere, and checks the whole record. */
  async finish(): Promise<ClosedRecord | undefined> {
    if (this.finished || !this.diary.incident) return undefined;
    this.finished = true;
    await this.watch.stop();
    const inc = this.diary.incident;
    const open = this.live.filter((p) => p.wire.connectedNow());
    if (!inc.endedAt) {
      for (const p of this.persons) p.expectLive = false;
      inc.endedAt = this.truth.clock.now();
      const r = await http('POST', '/incidents/end', { reviewToken: inc.reviewToken });
      this.diary.note('The operator', 'ends the incident');
      if (r.status >= 300) throw new StackDown(`Ending the incident answered ${r.status}`);
    }
    for (const p of open) {
      await this.expect(
        async () => Boolean(await p.look(`Boolean(document.querySelector('[data-testid=ended-screen]')) && !document.querySelector('[data-testid=incident-page]')`)),
        5000,
        'FR-1.5, 8.4',
        p,
        'The incident has ended, but a page still shows it.',
        'The end screen within 5 s',
        () => 'The live page is still open',
      );
    }
    return checkRecord(this);
  }

  /** Did this test process stand still in the `within` ms before server time `t` or since? */
  hiccup(t: number, within: number): boolean {
    return this.hiccups.some(([at, ms]) => this.truth.clock.fromLocal(at + this.ledger.startedAt + ms) > t - within);
  }

  /** How well the machine and the clocks behaved. Helps to judge a surprising result. */
  conditions(): string[] {
    return [
      `server clock known to ±${Math.round(this.truth.clock.error)} ms, offset ${Math.round(this.truth.clock.offset)} ms`,
      ...this.truth.clock.jumps.map((j) => `clocks moved apart at ${((j.at - this.ledger.startedAt) / 1000).toFixed(1)} s: ${Math.round(j.from)} -> ${Math.round(j.to)} ms`),
      ...this.hiccups.map(([a, b]) => `test process stood still at ${(a / 1000).toFixed(1)} s for ${b} ms`),
      ...[...this.watch.worst].map(([p, w]) => `${p}: slowest delivery to the page ${w.lag} ms, page busy up to ${w.stall} ms`),
    ];
  }

  async close(): Promise<void> {
    clearInterval(this.pulse);
    await this.watch.stop();
    await Promise.all(this.persons.map((p) => p.close()));
    await this.truth.stop();
  }
}
