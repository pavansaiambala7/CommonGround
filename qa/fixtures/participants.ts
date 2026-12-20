import type { Browser, BrowserContext, CDPSession, Locator, Page } from '@playwright/test';
import { ACTION_MS, UI } from '../lib/config.ts';
import { Blocked, type Ledger } from '../lib/ledger.ts';
import { StackDown } from '../lib/api.ts';
import type { LatLng, Session, Shown } from '../lib/types.ts';
import { photo, type Colour } from '../lib/png.ts';
import { fmt, mercator, sleep, unmercator, until, type Random } from '../lib/util.ts';
import type { AreaDeed, AskDeed, Diary, MarkDeed, PersonFact, ReportDeed, SaidDeed } from './diary.ts';
import { probe, type ProbeOptions } from './probe.ts';
import type { Truth } from './truth.ts';
import { Wire } from './wire.ts';
import { stackReachable } from './world.ts';

export type Device = 'phone' | 'tablet' | 'desktop';
export const SCREENS: Record<Device, { width: number; height: number }> = {
  phone: { width: 360, height: 740 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1440, height: 900 },
};

export type Purpose = 'Danger' | 'No-go' | 'Staging point' | 'Access route' | 'Person' | 'Search sector' | 'Marker';
export const PURPOSE_CODE: Record<Purpose, string> = {
  Danger: 'danger',
  'No-go': 'nogo',
  'Staging point': 'staging',
  'Access route': 'access',
  Person: 'person',
  'Search sector': 'search',
  Marker: 'other',
};
export type Shape = 'Spot' | 'Line' | 'Area';
const KIND: Record<Shape, string> = { Spot: 'point', Line: 'line', Area: 'area' };
export type Tab = 'people' | 'drones' | 'messages' | 'history';

export interface Spot extends LatLng {
  x: number;
  y: number;
}

export interface PersonOptions extends ProbeOptions {
  name: string;
  team?: string;
  role?: 'field' | 'remote';
  device?: Device;
  at?: LatLng;
  /** Says no when the browser asks for the position. */
  denyLocation?: boolean;
  /** Network limits from the very first request. */
  network?: { delayMs: number; kbitPerSec: number };
}

/** What a person needs from the scene. */
export interface Surroundings {
  browser: Browser;
  ledger: Ledger;
  diary: Diary;
  truth: Truth;
  rng: Random;
}

/**
 * One person with one browser. Every method does what a person would do on the screen. When it does not
 * work, that is written down as a violation of the requirement behind the action, and `Blocked` is thrown.
 */
export class Person {
  page!: Page;
  context!: BrowserContext;
  readonly wire: Wire;
  id = '';
  readonly name: string;
  readonly device: Device;
  /** The page should be showing the live incident now. */
  expectLive = false;
  dialogs: string[] = [];
  pageErrors: string[] = [];
  /** When each message was first seen on this screen (server time). Filled by the watcher. */
  readonly sawMessage = new Map<string, number>();
  crashed = false;
  private cdp: CDPSession | undefined;
  private askIds = new Map<string, string>();

  constructor(
    private s: Surroundings,
    readonly opts: PersonOptions,
  ) {
    this.name = opts.name;
    this.device = opts.device ?? (opts.role === 'remote' ? 'desktop' : 'phone');
    this.wire = new Wire(s.truth.clock);
  }

  get who(): string {
    return `${this.name} (${this.device})`;
  }
  get touch(): boolean {
    return this.device !== 'desktop';
  }
  get wide(): boolean {
    return (this.page.viewportSize()?.width ?? 0) >= 1100;
  }
  get fact(): PersonFact {
    const f = this.s.diary.people.get(this.id);
    if (!f) throw new Blocked(`${this.name} is not in the incident`);
    return f;
  }

  // ---------------------------------------------------------------- browser

  async openBrowser(session?: { key: string; value: Session & { name: string } }): Promise<void> {
    const size = SCREENS[this.device];
    this.context = await this.s.browser.newContext({
      viewport: size,
      screen: size,
      isMobile: this.touch,
      hasTouch: this.touch,
      deviceScaleFactor: this.touch ? 2 : 1,
      locale: 'en-GB',
      ...(this.opts.denyLocation ? {} : { permissions: ['geolocation'] }),
      ...(this.opts.at ? { geolocation: { latitude: this.opts.at.lat, longitude: this.opts.at.lng, accuracy: 8 } } : {}),
    });
    await this.context.addInitScript(probe, { clockSkewMs: this.opts.clockSkewMs, videoCuttable: this.opts.videoCuttable });
    if (session) {
      await this.context.addInitScript(
        ([k, v]) => {
          if (!localStorage.getItem(k)) localStorage.setItem(k, v);
        },
        [session.key, JSON.stringify(session.value)] as const,
      );
    }
    await this.wire.attach(this.context);
    await this.newPage();
  }

  async newPage(): Promise<void> {
    this.page = await this.context.newPage();
    this.page.setDefaultTimeout(ACTION_MS);
    this.page.on('dialog', (d) => {
      this.dialogs.push(d.message());
      void d.accept().catch(() => undefined);
    });
    this.page.on('pageerror', (e) => this.pageErrors.push(e.message));
    this.page.on('crash', () => (this.crashed = true));
    this.cdp = await this.context.newCDPSession(this.page);
    await this.wire.attachPage(this.page);
    if (this.opts.network) await this.wire.slow(this.opts.network.delayMs, this.opts.network.kbitPerSec);
  }

  /** Runs an expression in the page without leaving a mark in the trace. Undefined when the page is busy loading. */
  async look<T>(expression: string): Promise<T | undefined> {
    if (!this.cdp || this.page.isClosed()) return undefined;
    try {
      const r = await Promise.race([this.cdp.send('Runtime.evaluate', { expression, returnByValue: true }), sleep(4000).then(() => undefined)]);
      if (!r || r.exceptionDetails) return undefined;
      return r.result.value as T;
    } catch {
      return undefined;
    }
  }

  shown(): Promise<Shown | undefined> {
    return this.look<Shown>('window.__lir ? window.__lir.read() : undefined');
  }

  async close(): Promise<void> {
    this.expectLive = false;
    await this.context?.close().catch(() => undefined);
  }

  // ---------------------------------------------------------------- doing things

  t(id: string): Locator {
    return this.page.getByTestId(id);
  }

  async press(l: Locator): Promise<void> {
    if (this.touch) await l.tap();
    else await l.click();
  }

  /** The heart of "the person could not do X" (see class comment). */
  async attempt<T>(requirement: string, what: string, fn: () => Promise<T>): Promise<T> {
    this.s.diary.note(this.name, what);
    try {
      return await fn();
    } catch (e) {
      if (e instanceof Blocked || e instanceof StackDown) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      if (this.page.isClosed() && !this.crashed) throw e;
      const down = await stackReachable();
      if (down) throw new StackDown(`While ${this.name} tried to ${what}: ${down}`);
      this.s.ledger.add({
        requirement,
        rule: 'can-do',
        who: this.who,
        key: `can-do|${this.who}|${what.slice(0, 60)}`,
        sentence: `${this.name} could not ${what}.`,
        expected: `It works within ${ACTION_MS / 1000} s`,
        observed: msg
          // eslint-disable-next-line no-control-regex
          .replace(/\u001b\[[0-9;]*m/g, '')
          .split('\n')
          .filter((x) => x.trim())
          .slice(0, 5)
          .join(' / ')
          .slice(0, 500),
      });
      await this.tidy();
      throw new Blocked(`${this.name} could not ${what}`);
    }
  }

  /** After something did not work: close what is still open, so the next step starts from the normal screen. */
  private async tidy(): Promise<void> {
    const quick = { timeout: 1500 };
    const bar = this.t('draw-bar').getByRole('button', { name: /cancel/i });
    for (const l of [bar, this.page.getByRole('dialog').getByRole('button', { name: 'Close' }).first(), this.t('context-card').getByRole('button', { name: /close/i }).first()])
      if (await l.count().catch(() => 0)) await (this.touch ? l.tap(quick) : l.click(quick)).catch(() => undefined);
  }

  async see(check: () => Promise<boolean> | boolean, what: string, ms = ACTION_MS): Promise<void> {
    if (!(await until(check, ms))) throw new Error(`Did not see: ${what}`);
  }

  private now(): number {
    return this.s.truth.clock.now();
  }

  private online(): boolean {
    return this.wire.connectedNow() && this.wire.mode === 'ok';
  }

  private touchDeed(): void {
    this.s.diary.lastDeed = this.now();
  }

  async goto(url: string): Promise<void> {
    const u = new URL(url);
    u.searchParams.set('testHooks', '1');
    await this.page.goto(u.toString(), { waitUntil: 'commit', timeout: 30_000 });
  }

  /** Opens the link, fills in the name and presses Join, like somebody who has never seen this before. */
  async join(invite: string): Promise<void> {
    const { name, team, role = 'field' } = this.opts;
    await this.attempt('FR-1.3', 'open the invitation and join', async () => {
      await this.goto(invite);
      await this.t('join-name').waitFor({ timeout: 30_000 });
      await this.t('join-name').fill(name);
      if (team) await this.t('join-team').fill(team);
      await this.t(role === 'field' ? 'join-field' : 'join-remote').check({ force: true });
      const from = this.now();
      await this.press(this.t('join-submit'));
      await this.t('incident-page').waitFor({ timeout: 30_000 });
      await this.see(async () => Boolean((await this.shown())?.me), 'the live incident', 30_000);
      this.id = (await this.shown())?.me ?? '';
      this.enter(from);
      await this.see(async () => ((await this.shown())?.incident.startedAt ?? 0) > 0 && this.wire.connectedNow(), 'the incident itself, not only an empty page', 30_000);
    });
    if (this.fact.sharing)
      await this.attempt('FR-2.2', 'see their own position on the map', () => this.see(async () => Boolean((await this.shown())?.people.find((x) => x.id === this.id)?.drawn), 'the own marker'));
  }

  /** Writes down that this person is in, from this moment. */
  enter(from: number): void {
    const share = (this.opts.role ?? 'field') === 'field' && Boolean(this.opts.at) && !this.opts.denyLocation;
    this.s.diary.people.set(this.id, {
      id: this.id,
      name: this.name,
      team: this.opts.team ?? null,
      status: 'in',
      joinedAt: from,
      leftAt: [],
      rejoinedAt: [],
      places: this.opts.at ? [{ t: from, at: this.opts.at }] : [],
      cuts: [],
      sharing: share,
    });
    this.expectLive = true;
    this.touchDeed();
  }

  urgentOnScreen(): Promise<string | null | undefined> {
    return this.look<string | null>(`document.querySelector('[data-testid=urgent-banner]')?.dataset.message ?? null`);
  }

  /** An urgent order covers the screen: a person answers it before doing anything else. */
  async answerUrgent(): Promise<void> {
    for (let i = 0; i < 6; i++) {
      if (!(await this.urgentOnScreen())) return;
      await this.acknowledge();
    }
  }

  async acknowledge(): Promise<void> {
    await this.attempt('FR-4.2, 6.4', 'acknowledge the urgent order on the screen', async () => {
      const banner = this.t('urgent-banner');
      const id = await banner.getAttribute('data-message');
      const body = await banner.innerText();
      const said = this.s.diary.said.find((m) => body.includes(m.text));
      const ack = { by: this.id, at: this.now() };
      await this.press(this.t('urgent-ack'));
      await this.see(async () => (await this.urgentOnScreen()) !== id, 'the order going away after the press');
      if (said && !said.acks.some((a) => a.by === this.id)) said.acks.push(ack);
      this.touchDeed();
    });
  }

  isOpen(tab: Tab): Promise<boolean | undefined> {
    return this.look<boolean>(`Boolean(document.querySelector('[data-testid=panel-${tab}]')?.getClientRects().length)`);
  }

  async openTab(tab: Tab): Promise<void> {
    if (!(await this.isOpen(tab))) await this.press(this.t(`tab-${tab}`));
    await this.t(`panel-${tab}`).waitFor();
  }

  async toMap(): Promise<void> {
    if (this.wide) return;
    if (await this.look<boolean>(`Boolean(document.querySelector('[data-testid=sheet-close]'))`)) {
      await this.press(this.t('sheet-close'));
      await this.t('sheet-close').waitFor({ state: 'detached' });
    }
  }

  // ---------------------------------------------------------------- messages

  /** `to` is 'all', 't:<team>' or a Person. While cut off it is not confirmed; see `confirmed`. */
  async say(text: string, o: { to?: string | Person; urgent?: boolean; noWait?: boolean } = {}): Promise<SaidDeed> {
    await this.answerUrgent();
    const to = o.to instanceof Person ? `p:${o.to.id}` : (o.to ?? 'all');
    const label = o.to instanceof Person ? o.to.name : to === 'all' ? 'everyone' : `team ${to.slice(2)}`;
    const deed: SaidDeed = { text, by: this.id, from: this.now(), outcome: 'pending', to, urgent: Boolean(o.urgent), recipients: [], acks: [] };
    await this.attempt('FR-4.2', `send ${o.urgent ? 'an urgent order' : 'a message'} to ${label}: “${text}”`, async () => {
      await this.openTab('messages');
      await this.t('composer-to').selectOption(to);
      await this.t('composer-text').fill(text);
      await this.t('composer-urgent').setChecked(Boolean(o.urgent), { force: true });
      deed.from = this.now();
      deed.recipients = this.s.diary.recipientsOf(to, this.id);
      this.s.diary.said.push(deed);
      await this.press(this.t('composer-send'));
      this.touchDeed();
      if (this.online() && !o.noWait) await this.confirmed(deed);
    });
    return deed;
  }

  delivery(text: string): Promise<string | undefined> {
    return this.look<string>(`[...document.querySelectorAll('[data-testid^="message-"][data-mine=true]')].find(e => e.innerText.includes(${JSON.stringify(text)}))?.dataset.delivery`);
  }

  /** Waits until this person's screen says "sent". */
  async confirmed(deed: SaidDeed, ms = ACTION_MS): Promise<void> {
    await this.see(async () => (await this.delivery(deed.text)) === 'sent' || Boolean((await this.shown())?.messages.some((m) => m.body === deed.text)), `“${deed.text}” marked as sent`, ms);
    deed.confirmed = this.now();
    deed.outcome = 'sure';
  }

  // ---------------------------------------------------------------- places on the map

  /** Where a place is on this screen now, worked out from two markers and the projection every web map uses. */
  async projection(): Promise<{ toScreen(p: LatLng): { x: number; y: number }; toWorld(x: number, y: number): LatLng; metresPerPixel: number }> {
    const s = await this.shown();
    const marks = [...(s?.drones ?? []), ...(s?.people ?? [])].map((d) => d.drawn).filter((d): d is Spot => d !== null && Number.isFinite(d.x));
    let best: [Spot, Spot] | undefined;
    for (const a of marks) for (const b of marks) if (!best || Math.abs(a.x - b.x) > Math.abs(best[0].x - best[1].x)) best = [a, b];
    if (!best || Math.abs(best[0].x - best[1].x) < 30) throw new Error('Not enough markers on the map to find a place on it');
    const [a, b] = best;
    const ma = mercator(a);
    const scale = (a.x - b.x) / (ma.x - mercator(b).x);
    return {
      toScreen: (p) => {
        const m = mercator(p);
        return { x: a.x + (m.x - ma.x) * scale, y: a.y + (m.y - ma.y) * scale };
      },
      toWorld: (x, y) => unmercator({ x: ma.x + (x - a.x) / scale, y: ma.y + (y - a.y) / scale }),
      metresPerPixel: (40_075_016.686 * Math.cos((a.lat * Math.PI) / 180)) / scale,
    };
  }

  /** A free rectangle of the map, w by h pixels, that a finger can reach: no marker, shape or button on it. */
  async findRoom(w: number, h: number): Promise<{ x: number; y: number }> {
    const found = await until(
      () =>
        this.look<{ x: number; y: number }[]>(`(() => {
          const map = document.querySelector('[data-testid=incident-map]');
          if (!map) return null;
          const r = map.getBoundingClientRect(), out = [];
          const free = (x, y) => { const e = document.elementFromPoint(x, y); return e && map.contains(e) && !e.closest('button,a,[role=button],[title],.leaflet-interactive,[data-testid=wind],.leaflet-control'); };
          for (let y = Math.max(r.top, 0) + 12; y + ${h} < Math.min(r.bottom, innerHeight) - 12; y += 18)
            for (let x = r.left + 12; x + ${w} < r.right - 12; x += 18) {
              let ok = true;
              for (let i = 0; i <= 3 && ok; i++) for (let j = 0; j <= 3 && ok; j++) ok = free(x + ${w} * i / 3, y + ${h} * j / 3);
              if (ok) out.push({ x, y });
            }
          return out.length ? out : null;
        })()`),
      ACTION_MS,
      300,
    );
    if (!found) throw new Error(`No free ${w} x ${h} px piece of map to press on`);
    return this.s.rng.pick(found);
  }

  private async pressMap(x: number, y: number): Promise<void> {
    if (this.touch) await this.page.touchscreen.tap(x, y);
    else await this.page.mouse.click(x, y);
    // Two taps in the same place within 300 ms mean "zoom" on a map. People do not tap corners that fast.
    await sleep(320);
  }

  /** Presses the map at a place. Waits when something is passing over it, such as a notice. */
  private async pressPlace(p: LatLng, onGround = false): Promise<Spot> {
    let at = { x: 0, y: 0 };
    await this.see(async () => {
      const q = (await this.projection()).toScreen(p);
      at = { x: Math.round(q.x), y: Math.round(q.y) };
      const not = onGround ? 'button,[role=button],[title]' : 'button';
      return Boolean(await this.look(`(() => { const e = document.elementFromPoint(${at.x}, ${at.y}); return Boolean(e && e.closest('[data-testid=incident-map]') && !e.closest('${not}')); })()`));
    }, `a spot on the map that is not covered, at ${fmt(p)}`);
    const real = (await this.projection()).toWorld(at.x, at.y);
    await this.pressMap(at.x, at.y);
    return { ...real, ...at };
  }

  /** Corners of a shape that fits on this screen now. */
  async roomFor(shape: Shape): Promise<LatLng[]> {
    await this.toMap();
    const small = this.device === 'phone';
    const [w, h] = shape === 'Spot' ? [24, 24] : shape === 'Line' ? [small ? 70 : 120, small ? 30 : 50] : [small ? 70 : 110, small ? 50 : 80];
    const o = await this.findRoom(w, h);
    const p = await this.projection();
    const px: [number, number][] =
      shape === 'Spot' ? [[12, 12]] : shape === 'Line' ? [[0, h], [w / 2, 0], [w, h]] : [[0, 0], [w, 0], [w, h], [0, h]];
    return px.map(([x, y]) => p.toWorld(o.x + x, o.y + y));
  }

  async mark(label: string, purpose: Purpose, shape: Shape, o: { points?: LatLng[]; team?: string } = {}): Promise<MarkDeed> {
    await this.answerUrgent();
    const deed: MarkDeed = {
      text: label,
      by: this.id,
      from: this.now(),
      outcome: 'pending',
      kind: KIND[shape],
      purpose: PURPOSE_CODE[purpose],
      points: [],
      version: 1,
      removed: false,
      changes: [],
      ...(o.team ? { team: o.team } : {}),
    };
    await this.attempt('FR-4.3', `mark “${label}” on the map (${purpose}, ${shape.toLowerCase()})`, async () => {
      await this.toMap();
      await this.press(this.t('mark-place'));
      const dialog = this.page.getByRole('dialog');
      await dialog.getByRole('radio', { name: purpose, exact: true }).check({ force: true });
      // Some purposes have only one shape (a sector is always an area): then there is nothing to choose.
      const choice = dialog.getByRole('radio', { name: shape, exact: true });
      if (await choice.count()) await choice.check({ force: true });
      else deed.kind = 'sector';
      await this.t('mark-label').fill(label);
      if (o.team) await this.chooseTeam(o.team);
      await this.press(this.t('mark-next'));
      await this.t('mark-next').waitFor({ state: 'detached' });
      // Choose the spot only now: the bar that says what to do covers a piece of the map.
      const points = o.points ?? (await this.roomFor(shape));
      deed.from = this.now();
      this.s.diary.marks.push(deed);
      await this.drawCorners(points, deed.points);
      if (shape !== 'Spot') await this.press(this.t('draw-done'));
      this.touchDeed();
      if (this.online()) await this.markConfirmed(deed);
    });
    return deed;
  }

  /** Presses each corner on free ground. From three corners on the page counts them, and the count must be right. */
  private async drawCorners(points: LatLng[], drawn: LatLng[]): Promise<void> {
    for (const p of points) {
      const { lat, lng } = await this.pressPlace(p, true);
      drawn.push({ lat, lng });
      if (drawn.length >= 3)
        await this.see(async () => (await this.look<string>(`document.querySelector('[data-testid=draw-bar]')?.innerText ?? ''`))?.includes(`${drawn.length} points`) ?? false, `the page counting ${drawn.length} corners after ${drawn.length} presses`);
    }
  }

  private async chooseTeam(team: string): Promise<void> {
    const f = this.t('mark-team');
    if ((await f.evaluate((e) => e.tagName)) === 'SELECT') await f.selectOption({ label: team });
    else await f.fill(team);
  }

  async markConfirmed(deed: MarkDeed, ms = ACTION_MS): Promise<void> {
    await this.see(
      async () => Boolean((await this.shown())?.annotations.some((a) => a.label === deed.text && !a.removed && a.drawn && a.version === deed.version)),
      `“${deed.text}” drawn on the own map (version ${deed.version})`,
      ms,
    );
    deed.confirmed = this.now();
    deed.outcome = 'sure';
  }

  /** Presses the shape on the map and waits for its card. */
  async openShape(deed: MarkDeed): Promise<void> {
    await this.toMap();
    const a = (await this.shown())?.annotations.find((x) => x.label === deed.text);
    const p = await this.projection();
    const s = (a?.drawn ?? deed.points).map((x) => p.toScreen(x));
    const card = this.t('context-card');
    const mid = { x: s.reduce((q, v) => q + v.x, 0) / s.length, y: s.reduce((q, v) => q + v.y, 0) / s.length };
    // The middle first, then other places on the shape that nothing covers.
    const tries =
      deed.kind === 'line'
        ? s.slice(1).flatMap((v, i) => [0.5, 0.3, 0.7].map((k) => ({ x: v.x * k + s[i]!.x * (1 - k), y: v.y * k + s[i]!.y * (1 - k) })))
        : [mid, ...s.flatMap((v) => [0.4, 0.7].map((k) => ({ x: v.x * k + mid.x * (1 - k), y: v.y * k + mid.y * (1 - k) })))];
    // A single spot has no surface: people press what they see there, which is its name.
    if (deed.kind === 'point') {
      const box = await this.look<{ x: number; y: number } | null>(`(() => {
        const all = [...document.querySelectorAll('[data-testid=incident-map] *')].filter(e => e.getClientRects().length && e.textContent.includes(${JSON.stringify(deed.text)}));
        const r = all.at(-1)?.getBoundingClientRect();
        return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
      })()`);
      if (box) tries.unshift(box);
    }
    for (let round = 0; round < 2; round++) {
      for (const q of tries) {
        const x = Math.round(q.x);
        const y = Math.round(q.y);
        const hit = await this.look<boolean>(`(() => { const e = document.elementFromPoint(${x}, ${y}); return Boolean(e && e.closest('[data-testid=incident-map]') && !e.closest('button')); })()`);
        if (!hit) continue;
        await this.pressMap(x, y);
        if (await until(async () => (await card.count()) > 0 && (await card.innerText()).includes(deed.text), 1000)) return;
        await this.closeCard();
      }
      await sleep(1000);
    }
    throw new Error(`Pressing “${deed.text}” on the map did not open it`);
  }

  async closeCard(): Promise<void> {
    const card = this.t('context-card');
    if (await card.count()) await this.press(card.getByRole('button', { name: /close/i }).first()).catch(() => undefined);
  }

  async grow(deed: MarkDeed): Promise<void> {
    await this.answerUrgent();
    await this.attempt('FR-2.4, 6.2', `make “${deed.text}” bigger`, async () => {
      await this.openShape(deed);
      await this.press(this.t('annotation-grow'));
      deed.version++;
      deed.changes.push({ by: this.id, at: this.now(), what: 'grown' });
      this.touchDeed();
      if (this.online()) await this.markConfirmed(deed);
      await this.closeCard();
    });
  }

  async remove(deed: MarkDeed): Promise<void> {
    await this.answerUrgent();
    await this.attempt('FR-4.3, 6.2', `remove “${deed.text}” from the map`, async () => {
      await this.openShape(deed);
      await this.press(this.t('context-card').getByRole('button', { name: /^remove/i }));
      deed.changes.push({ by: this.id, at: this.now(), what: 'removed' });
      deed.removed = true;
      this.touchDeed();
      if (this.online()) await this.see(async () => !(await this.shown())?.annotations.some((a) => a.label === deed.text && !a.removed && a.drawn), `“${deed.text}” gone from the own map`);
    });
  }

  async redraw(deed: MarkDeed, points: LatLng[]): Promise<void> {
    await this.answerUrgent();
    await this.attempt('FR-2.4, 6.2', `draw “${deed.text}” again somewhere else`, async () => {
      await this.openShape(deed);
      await this.press(this.t('annotation-redraw'));
      await this.t('draw-bar').waitFor();
      const drawn: LatLng[] = [];
      await this.drawCorners(points, drawn);
      deed.changes.push({ by: this.id, at: this.now(), what: 'redrawn' });
      await this.press(this.t('draw-done'));
      deed.points = drawn;
      deed.version++;
      this.touchDeed();
      if (this.online()) await this.markConfirmed(deed);
    });
  }

  /** Presses an empty place and waits for the card with the things you can do there. */
  async pressEmpty(p?: LatLng): Promise<LatLng> {
    await this.toMap();
    const at = p ?? (await this.roomFor('Spot'))[0]!;
    const real = await this.pressPlace(at, true);
    await this.t('context-card').waitFor();
    return { lat: real.lat, lng: real.lng };
  }

  async setArea(radiusM: number, p?: LatLng): Promise<AreaDeed> {
    await this.answerUrgent();
    return this.attempt('FR-2.4', `say where the incident is (circle of ${radiusM} m)`, async () => {
      const center = await this.pressEmpty(p);
      await this.press(this.t('here-area'));
      await this.t('area-radius').fill(String(radiusM));
      const deed: AreaDeed = { text: `area ${radiusM} m`, by: this.id, from: this.now(), outcome: 'pending', center, radiusM };
      this.s.diary.areas.push(deed);
      await this.press(this.t('area-save'));
      await this.see(async () => (await this.shown())?.incident.area?.radiusM === radiusM, 'the incident area on the own map');
      deed.confirmed = this.now();
      deed.outcome = 'sure';
      this.touchDeed();
      return deed;
    });
  }

  // ---------------------------------------------------------------- reports and questions

  /** `noWait`: the test is about to break the line, so do not expect the confirmation now. */
  async report(note: string, colour?: Colour, o: { noWait?: boolean } = {}): Promise<ReportDeed> {
    await this.answerUrgent();
    const deed: ReportDeed = { text: note, by: this.id, from: this.now(), outcome: 'pending', at: this.fact.sharing ? (this.fact.places.at(-1)?.at ?? null) : null, ...(colour ? { photo: colour } : {}) };
    await this.attempt('FR-4.1', `share what they see: “${note}”${colour ? ' with a photo' : ''}`, async () => {
      await this.toMap();
      await this.press(this.t('share-report'));
      await this.t('report-note').fill(note);
      if (colour) await this.t('report-photo').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: photo(colour) });
      deed.from = this.now();
      this.s.diary.reports.push(deed);
      await this.press(this.t('report-send'));
      await this.t('report-note').waitFor({ state: 'detached' });
      this.touchDeed();
      if (this.online() && !o.noWait) await this.reportConfirmed(deed);
    });
    return deed;
  }

  async reportConfirmed(deed: ReportDeed, ms = ACTION_MS): Promise<void> {
    await this.see(async () => Boolean((await this.shown())?.reports.some((r) => r.note === deed.text && (!deed.photo || r.hasPhoto))), `the report “${deed.text}” as shared`, ms);
    deed.confirmed = this.now();
    deed.outcome = 'sure';
  }

  async ask(note: string, kind: AskDeed['kind']): Promise<AskDeed> {
    await this.answerUrgent();
    const words = { look: 'Look here', stay: 'Stay on this', show: 'Show me this' }[kind];
    const deed: AskDeed = { text: note, by: this.id, from: this.now(), outcome: 'pending', kind };
    await this.attempt('FR-4.3, 6.5', `ask the drone team “${words}: ${note}”`, async () => {
      await this.pressEmpty();
      await this.press(this.t('here-ask'));
      await this.page.getByRole('dialog').getByRole('radio', { name: words, exact: true }).check({ force: true });
      await this.t('ask-note').fill(note);
      deed.from = this.now();
      this.s.diary.asks.push(deed);
      await this.press(this.t('ask-send'));
      await this.t('ask-note').waitFor({ state: 'detached' });
      this.touchDeed();
      if (this.online()) await this.askConfirmed(deed);
    });
    return deed;
  }

  /** The product's id for a question. The hook has no note, so it is looked up in what reached this browser. */
  askId(deed: AskDeed): string | undefined {
    const old = this.askIds.get(deed.text);
    if (old) return old;
    const id = this.wire.events.find((e) => e.type === 'request.created' && e.data['note'] === deed.text)?.data['requestId'];
    if (typeof id !== 'string') return undefined;
    this.askIds.set(deed.text, id);
    return id;
  }

  async askConfirmed(deed: AskDeed, ms = ACTION_MS): Promise<void> {
    await this.see(
      async () => {
        const id = this.askId(deed);
        return Boolean(id && (await this.shown())?.requests.some((r) => r.id === id));
      },
      `the question “${deed.text}” as asked`,
      ms,
    );
    deed.confirmed = this.now();
    deed.outcome = 'sure';
  }

  async answerAsk(deed: AskDeed, done: boolean): Promise<void> {
    await this.answerUrgent();
    await this.attempt('6.5', `${done ? 'finish' : 'take on'} the request “${deed.text}”`, async () => {
      await this.openTab('drones');
      const card = this.page.locator('[data-testid^="request-"][data-status]').filter({ hasText: deed.text });
      await this.press(card.getByTestId(done ? 'request-done' : 'request-ack'));
      const want = done ? 'done' : 'acknowledged';
      const id = this.askId(deed);
      await this.see(async () => (await this.shown())?.requests.find((r) => r.id === id)?.status === want, `the request as ${want}`);
      if (done) deed.doneBy = this.id;
      else deed.acknowledgedBy = this.id;
      this.touchDeed();
    });
  }

  // ---------------------------------------------------------------- drones

  async watchDrone(droneId: string): Promise<void> {
    await this.answerUrgent();
    await this.attempt('FR-3.2', `open ${droneId}`, async () => {
      await this.openTab('drones');
      await this.press(this.t(`drone-card-${droneId}`));
      await this.see(async () => (await this.t('drone-detail').getAttribute('data-drone')) === droneId, `the details of ${droneId}`);
    });
  }

  async playVideo(): Promise<void> {
    await this.attempt('FR-2.3', 'start the live video', async () => {
      await this.t('drone-video').waitFor();
      if (await this.t('video-play').count()) await this.press(this.t('video-play'));
      await this.see(async () => (await this.shown())?.video?.paused === false, 'the video playing');
    });
  }

  // ---------------------------------------------------------------- position, network

  /** The phone is somewhere else now. */
  async moveTo(at: LatLng, quiet = false): Promise<void> {
    if (!quiet) this.s.diary.lines.push({ atMs: Date.now() - this.s.ledger.startedAt, who: this.name, what: `walks to ${fmt(at)}` });
    this.fact.places.push({ t: this.now(), at });
    await this.context.setGeolocation({ latitude: at.lat, longitude: at.lng, accuracy: 8 });
  }

  private async media(on: boolean): Promise<void> {
    if (this.opts.videoCuttable) await this.look(`void (window.__qa.media = ${on})`);
  }

  async cutOff(): Promise<void> {
    this.s.diary.note(this.name, 'loses the network completely');
    this.fact.cuts.push({ from: this.now(), kind: 'cut' });
    await this.media(false);
    await this.wire.cut(this.page);
  }

  /** Walks into a dead spot: nothing arrives, but the phone does not notice by itself. */
  async deadSpot(): Promise<void> {
    this.s.diary.note(this.name, 'walks into a dead spot (the phone still thinks it has a network)');
    this.fact.cuts.push({ from: this.now(), kind: 'silent' });
    await this.media(false);
    this.wire.silence();
  }

  async backOnline(): Promise<void> {
    this.s.diary.note(this.name, 'has a network again');
    const cut = this.fact.cuts.at(-1);
    if (cut && cut.to === undefined) cut.to = this.now();
    await this.media(true);
    await this.wire.restore(this.page);
    this.touchDeed();
  }

  /** The page must find its way back without help. */
  async waitReconnected(ms = 15_000): Promise<void> {
    await this.attempt('8.3', 'get back into the live incident without doing anything', () =>
      this.see(async () => (await this.shown())?.link === 'connected' && this.wire.connectedNow(), 'the page connected again', ms),
    );
  }

  async reload(): Promise<void> {
    await this.attempt('8.3, FR-1.3', 'reload the page and be back in the incident', async () => {
      this.expectLive = false;
      await this.page.reload({ waitUntil: 'commit' });
      await this.t('incident-page').waitFor({ timeout: 20_000 });
      await this.see(async () => (await this.shown())?.link === 'connected', 'the live incident', 20_000);
      this.expectLive = true;
    });
  }

  async stopSharing(): Promise<void> {
    await this.attempt('FR-2.2', 'stop sharing their position', async () => {
      await this.press(this.t('open-menu'));
      await this.press(this.page.getByRole('dialog').getByRole('button', { name: /stop sharing/i }));
      this.fact.sharing = false;
      this.touchDeed();
      await this.closeDialog();
    });
  }

  async closeDialog(): Promise<void> {
    const d = this.page.getByRole('dialog');
    if (await d.count()) await this.press(d.getByRole('button', { name: 'Close' }).first());
    await d.waitFor({ state: 'detached' });
  }

  async invite(): Promise<string> {
    await this.answerUrgent();
    return this.attempt('FR-1.2', 'get the link to bring somebody in', async () => {
      await this.press(this.t('open-invite'));
      const link = await this.t('invite-link').inputValue();
      await this.closeDialog();
      return link;
    });
  }

  // ---------------------------------------------------------------- coming and going

  async leave(): Promise<void> {
    await this.answerUrgent();
    await this.attempt('FR-1.4, 6.7', 'leave the incident', async () => {
      await this.press(this.t('open-menu'));
      this.expectLive = false;
      await this.press(this.t('leave-incident'));
      await this.t('left-screen').waitFor();
      this.fact.status = 'left';
      this.fact.leftAt.push(this.now());
      this.touchDeed();
    });
  }

  async rejoin(): Promise<void> {
    await this.attempt('FR-1.4', 'come back after leaving', async () => {
      const from = this.now();
      await this.press(this.t('rejoin'));
      await this.t('incident-page').waitFor();
      await this.see(async () => (await this.shown())?.link === 'connected', 'the live incident');
      this.fact.status = 'in';
      this.fact.rejoinedAt.push(from);
      this.expectLive = true;
      this.touchDeed();
    });
  }

  async handOver(to: Person): Promise<void> {
    await this.answerUrgent();
    await this.attempt('6.7', `hand the incident over to ${to.name}`, async () => {
      await this.openTab('people');
      await this.press(this.t(`person-${to.id}`).getByRole('button', { name: `Hand over to ${to.name}` }));
      await this.see(async () => (await this.shown())?.incident.ownerId === to.id, `${to.name} as the new owner`);
      this.s.diary.owners.push({ id: to.id, at: this.now() });
      this.touchDeed();
    });
  }

  async endIncident(): Promise<void> {
    await this.answerUrgent();
    await this.attempt('FR-1.5', 'end the incident', async () => {
      await this.press(this.t('open-menu'));
      this.expectLive = false;
      if (this.s.diary.incident) this.s.diary.incident.endedAt = this.now();
      await this.press(this.t('end-incident'));
      await this.t('ended-screen').waitFor();
    });
  }
}

export const inviteUrl = (token: string): string => `${UI}/i/${token}`;
