import { useEffect, useState, type ReactNode } from 'react';
import { FRESHNESS_LABEL, type FreshnessState } from '@cockpit/protocol';
import { serverNow, useIncident } from '../core/store';
import { ago } from '../core/util';

const PATHS = {
  people: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9c0-3.5 3-6 7-6s7 2.500 7 6M16 3.500a4 4 0 0 1 0 7M18 14.500c2.500.800 4 2.800 4 5.500',
  drone: 'M12 9v6M9 12h6M5 5l4 4M19 5l-4 4M5 19l4-4M19 19l-4-4M5 7.500A2.500 2.500 0 1 0 5 2.500a2.500 2.500 0 0 0 0 5ZM19 7.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM5 21.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM19 21.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z',
  message: 'M4 5h16v11H9l-5 4V5Z',
  history: 'M12 7v5l3 2M4 12a8 8 0 1 0 2.500-5.800L4 8.500M4 4v4.500h4.500',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4V8Zm8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  pin: 'M12 21s7-6.300 7-11a7 7 0 1 0-14 0c0 4.700 7 11 7 11Zm0-8.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z',
  close: 'M6 6l12 12M18 6L6 18',
  invite: 'M10 14a4 4 0 0 0 6 .500l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-6-.500l-3 3a4 4 0 0 0 5.700 5.700l1-1',
  more: 'M5 12h.010M12 12h.010M19 12h.010',
  locate: 'M12 3v3M12 18v3M3 12h3M18 12h3M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z',
  warning: 'M12 4 2.500 20h19L12 4Zm0 6v5M12 17.500v.010',
  send: 'M4 12 20 4l-5 16-3.500-6.500L4 12Z',
  eye: 'M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12Zm9.500 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** One shape per state, so the state survives greyscale, glare and colour blindness. */
export const FRESH_ICON: Record<FreshnessState, string> = { live: '●', delayed: '◐', stale: '▲', disconnected: '✕', unavailable: '–' };

export function Fresh({ state, at, label, testid }: { state: FreshnessState; at?: number | null; label?: string; testid?: string }) {
  const now = useNow(1000);
  const old = state !== 'live' && state !== 'unavailable' && at ? ` ${ago(now - at)}` : '';
  return (
    <span className={`fresh fresh-${state}`} data-testid={testid} data-freshness={state}>
      <span aria-hidden="true">{FRESH_ICON[state]}</span> {label ?? FRESHNESS_LABEL[state]}
      {old}
    </span>
  );
}

export function useFresh(key: string): FreshnessState {
  return useIncident((s) => s.freshness[key] ?? 'unavailable');
}

/** Server time, re-rendered at the given pace. */
export function useNow(everyMs: number): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const t = setInterval(() => setNow(serverNow()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const fn = () => setOn(m.matches);
    m.addEventListener('change', fn);
    return () => m.removeEventListener('change', fn);
  }, [query]);
  return on;
}

export function Dialog({ title, onClose, children, testid }: { title: string; onClose: () => void; children: ReactNode; testid?: string }) {
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const fn = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', fn);
    return () => {
      window.removeEventListener('keydown', fn);
      before?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="dialog-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} data-testid={testid}>
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div className="dialog-body">{children}</div>
      </div>
    </div>
  );
}
