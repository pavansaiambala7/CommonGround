import type { FreshnessState, Shown } from '../lib/types.ts';
import type { VideoWatch } from '../fixtures/probe.ts';

/** Everything one screen shows at one moment, read in one go so all of it belongs together. */
export interface PageSample {
  /** Real time in the browser (same machine as the test). */
  now: number;
  /** For how long the page was too busy to draw, within the last 4 s. */
  stall: number;
  /** Live messages as the page took them in: local time, and the server time inside. */
  got: { t: number; ts: number }[];
  /** Longest time one message to this page took to be handled, within the last 4 s. Filled in by the watcher. */
  lag: number;
  lir: Shown | null;
  page: 'incident' | 'ended' | 'left' | 'join' | 'review' | 'other';
  link: string | null;
  linkText: string;
  banner: string | null;
  name: string;
  status: string;
  elapsed: string;
  people: { id: string; name: string; presence: string; fresh: FreshnessState | null; text: string }[];
  tally: string | null;
  cards: { id: string; text: string; label: string | null }[];
  detail: { drone: string; fresh: FreshnessState | null } | null;
  readings: { key: string; value: string; fresh: FreshnessState }[];
  video: { drone: string; fresh: FreshnessState | null; notice: boolean; hasPicture: boolean } | null;
  messages: { id: string; mine: boolean; delivery: string | null; text: string }[];
  urgent: { id: string; text: string; onTop: boolean; canPress: boolean; inView: boolean; textPx: number; contrast: number } | null;
  markers: { title: string; text: string; x: number; y: number }[];
  overflow: number;
  watch: VideoWatch | null;
}

/** Runs in the page. Must not use anything from outside. */
function read(): unknown {
  const q = (id: string, r: ParentNode = document): HTMLElement | null => r.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const all = (sel: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => e.getClientRects().length > 0);
  const text = (e: Element | null | undefined): string => (e as HTMLElement | null)?.innerText?.replace(/\s+/g, ' ').trim() ?? '';
  const words = ['Live', 'Delayed', 'Stale', 'Disconnected', 'Unavailable'];
  const label = (s: string): string | null => words.find((w) => new RegExp(`(^|[^A-Za-z])${w}([^a-z]|$)`).test(s))?.toLowerCase() ?? null;
  const rgb = (c: string): number[] => (c.match(/[\d.]+/g) ?? ['0', '0', '0']).map(Number);
  const lum = (c: number[]): number => {
    const f = (v: number): number => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const background = (e: Element | null): number[] => {
    for (let x = e; x; x = x.parentElement) {
      const c = rgb(getComputedStyle(x).backgroundColor);
      if (c.length < 4 || c[3]! > 0.9) return c;
    }
    return [255, 255, 255];
  };

  let urgent = null;
  const u = q('urgent-banner');
  if (u) {
    const b = q('urgent-ack');
    const r = b?.getBoundingClientRect();
    const hit = r ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null;
    const ur = u.getBoundingClientRect();
    const top = document.elementFromPoint(ur.x + ur.width / 2, ur.y + Math.min(ur.height / 2, 60));
    // The order itself: the largest text in the banner that is not a button.
    const parts = [...u.querySelectorAll<HTMLElement>('*'), u].filter((e) => !e.closest('button') && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()));
    const size = (e: HTMLElement): number => parseFloat(getComputedStyle(e).fontSize);
    const main = parts.sort((x, y) => size(y) - size(x))[0] ?? u;
    const fg = lum(rgb(getComputedStyle(main).color));
    const bg = lum(background(main));
    const mr = main.getBoundingClientRect();
    urgent = {
      id: u.dataset['message'] ?? '',
      text: text(u),
      onTop: Boolean(top && u.contains(top)),
      canPress: Boolean(b && hit && (b === hit || b.contains(hit))) && !(b as HTMLButtonElement).disabled,
      inView: Boolean(r && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1 && mr.left >= -1 && mr.right <= innerWidth + 1),
      textPx: size(main),
      contrast: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05),
    };
  }

  const v = q('drone-video');
  const el = v?.querySelector('video');
  const map = q('incident-map');
  return {
    now: window.__qa?.now() ?? Date.now(),
    stall: window.__qa?.stall(4000) ?? 0,
    lag: 0,
    got: window.__qa?.got.slice(-30) ?? [],
    lir: window.__lir?.read() ?? null,
    page: q('incident-page') ? 'incident' : q('ended-screen') ? 'ended' : q('left-screen') ? 'left' : q('join-page') ? 'join' : q('review-page') ? 'review' : 'other',
    link: q('link-state')?.dataset['link'] ?? null,
    linkText: text(q('link-state')),
    banner: q('connection-banner') ? text(q('connection-banner')) : null,
    name: text(q('incident-name')),
    status: text(q('incident-status')),
    elapsed: text(q('incident-elapsed')),
    people: all('[data-testid^="person-"][data-presence]').map((e) => ({
      id: e.dataset['testid']!.slice(7),
      name: e.dataset['name'] ?? '',
      presence: e.dataset['presence'] ?? '',
      fresh: e.querySelector<HTMLElement>('[data-freshness]')?.dataset['freshness'] ?? null,
      text: text(e),
    })),
    tally: q('people-tally') ? text(q('people-tally')) : null,
    cards: all('[data-testid^="drone-card-"]').map((e) => ({ id: e.dataset['testid']!.slice(11), text: text(e), label: label(text(e)) })),
    detail: q('drone-detail') ? { drone: q('drone-detail')!.dataset['drone'] ?? '', fresh: q('drone-freshness')?.dataset['freshness'] ?? null } : null,
    readings: all('[data-testid^="reading-"]').map((e) => ({ key: e.dataset['testid']!.slice(8), value: text(e.querySelector('.reading-value')), fresh: e.dataset['freshness'] })),
    video: v ? { drone: v.dataset['drone'] ?? '', fresh: q('video-freshness')?.dataset['freshness'] ?? null, notice: Boolean(q('video-frozen')), hasPicture: Boolean(el?.videoWidth) } : null,
    messages: all('[data-testid^="message-"][data-mine]').map((e) => ({ id: e.dataset['testid']!.slice(8), mine: e.dataset['mine'] === 'true', delivery: e.dataset['delivery'] ?? null, text: text(e) })),
    urgent,
    markers: map
      ? [...map.querySelectorAll<HTMLElement>('[role=button][title]')].map((e) => {
          const r = e.getBoundingClientRect();
          return { title: e.title, text: text(e), x: r.x + r.width / 2, y: r.y + r.height / 2 };
        })
      : [],
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    watch: window.__qa?.video() ?? null,
  };
}

export const READ_PAGE = `(${read.toString()})()`;
