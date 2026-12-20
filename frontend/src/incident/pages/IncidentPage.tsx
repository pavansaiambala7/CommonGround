import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PURPOSE_LABEL, centroid, compass, personName, type ContextLink, type FreshnessState, type LatLng } from '@cockpit/protocol';
import { bug } from '../../bugs';
import { client, type LocationMode } from '../core/client';
import { installTestHooks } from '../core/testhooks';
import { keepAwake, unlockSound } from '../core/alarm';
import { myIncidents, sessions, type StoredSession } from '../core/session';
import { currentPosition, useIncident, type Selection } from '../core/store';
import { clockTime, elapsed, shortTime, uid } from '../core/util';
import { AreaDialog, AskDronesDialog, InviteDialog, MarkDialog, MenuDialog, ReportDialog, type MarkPlan } from '../ui/Dialogs';
import { DronesPanel, useBestView, windFrom } from '../ui/DronePanels';
import { HistoryPanel } from '../ui/HistoryPanel';
import { IncidentMap, sceneFrom, type Draft as Drawing } from '../ui/IncidentMap';
import { MessagesPanel, Photo, UrgentBanner, type Draft } from '../ui/MessagesPanel';
import { PeoplePanel } from '../ui/PeoplePanel';
import { FRESH_ICON, Fresh, Icon, useMedia, useNow, type IconName } from '../ui/bits';
import { JoinPage } from './JoinPage';
import '../incident.css';

type Tab = 'drones' | 'people' | 'messages' | 'history';
const TABS: Array<[Tab, string, IconName]> = [
  ['people', 'People', 'people'],
  ['drones', 'Drones', 'drone'],
  ['messages', 'Messages', 'message'],
  ['history', 'What happened', 'history'],
];

export function IncidentPage() {
  const { inviteToken = '' } = useParams();
  const [session, setSession] = useState<StoredSession | null>(() => sessions.get(inviteToken));
  const [attempt, setAttempt] = useState({ n: 0, rejoin: false });
  const link = useIncident((s) => s.link);
  const endedAt = useIncident((s) => s.endedAt);
  const given = useIncident((s) => s.reviewToken);
  const unsent = useIncident((s) => s.outbox.filter((q) => ['message.send', 'report.create', 'request.create', 'annotation.create', 'annotation.update'].includes(q.cmd.type)).length);
  const reviewToken = given ?? myIncidents.list().find((i) => i.inviteToken === inviteToken)?.reviewToken;

  useEffect(() => {
    if (!session) return;
    client.start(session, { rejoin: attempt.rejoin });
    return () => client.stop();
  }, [session, attempt]);
  useEffect(() => {
    if (link === 'ended') sessions.clear(inviteToken);
  }, [link, inviteToken]);

  if (!session) {
    return (
      <JoinPage
        inviteToken={inviteToken}
        onJoined={(s) => {
          sessions.set(inviteToken, s);
          setSession(s);
        }}
      />
    );
  }
  if (link === 'ended') {
    return (
      <main className="lir-note" data-testid="ended-screen">
        <h1>This incident has ended</h1>
        <p>{endedAt ? `It was closed at ${shortTime(endedAt)}. ` : ''}Live access has stopped for everyone.</p>
        {unsent > 0 && <p className="warn warn-warning" role="status" data-testid="never-sent">⚠ {unsent} {unsent === 1 ? 'thing' : 'things'} you did while offline never reached anyone, because the incident ended first.</p>}
        {reviewToken ? <p><Link className="btn btn-main" to={`/review/${reviewToken}`} data-testid="open-review">Open the record</Link></p> : <p>The organisation that ran it keeps the record.</p>}
      </main>
    );
  }
  if (link === 'left') {
    return (
      <main className="lir-note" data-testid="left-screen">
        <h1>You left this incident</h1>
        <p>Everyone can see that you are no longer there.</p>
        <p><button type="button" className="btn btn-main" onClick={() => setAttempt((a) => ({ n: a.n + 1, rejoin: true }))} data-testid="rejoin">Come back as {session.name}</button></p>
      </main>
    );
  }
  return <LivePage inviteToken={inviteToken} />;
}

function Header({ onInvite, onMenu }: { onInvite: () => void; onMenu: () => void }) {
  const name = useIncident((s) => s.state.name);
  const startedAt = useIncident((s) => s.state.startedAt);
  const link = useIncident((s) => s.link);
  const hearing = useIncident((s) => s.hearing);
  const now = useNow(500);
  const ok = link === 'connected' && hearing;
  return (
    <header className="lir-top">
      <div className="lir-title">
        <h1 data-testid="incident-name">{name || 'Incident'}</h1>
        <p>
          <span className={ok ? 'live-dot' : 'live-dot is-old'} aria-hidden="true" /> <span data-testid="incident-status">{ok || link === 'connecting' ? 'Incident live' : 'Live when last heard'}</span>
          {startedAt > 0 && <> · <time data-testid="incident-elapsed">{elapsed(now - startedAt)}</time></>}
        </p>
      </div>
      <span className={`link-state ${ok ? 'is-ok' : 'is-bad'}`} data-testid="link-state" data-link={ok ? 'connected' : link === 'connected' ? 'reconnecting' : link}>
        {ok ? 'Connected' : link === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
      </span>
      <button type="button" className="btn" onClick={onInvite} data-testid="open-invite"><Icon name="invite" size={18} /> Invite</button>
      <button type="button" className="icon-btn" aria-label="You and this incident" onClick={onMenu} data-testid="open-menu"><Icon name="more" /></button>
    </header>
  );
}

/** §6.6 "Is that still true?": says so across the whole screen, with the time the picture is from. */
function ConnectionBanner() {
  const link = useIncident((s) => s.link);
  const hearing = useIncident((s) => s.hearing);
  const asOf = useIncident((s) => s.dataAsOf);
  const waiting = useIncident((s) => s.outbox.filter((q) => !q.error && q.cmd.type !== 'message.receipt').length);
  const slow = useIncident((s) => s.slow);
  const videoPaused = useIncident((s) => s.video?.paused === true);
  if (link === 'connected' && hearing) return slow ? <p className="banner banner-slow" role="status" data-testid="slow-banner">Slow connection. Messages go first.{videoPaused && ' Video is paused.'}</p> : null;
  if (link === 'connecting') return <p className="banner" role="status">Connecting…</p>;
  return (
    <p className="banner banner-bad" role="alert" data-testid="connection-banner">
      Reconnecting… showing data from {clockTime(asOf)}.{waiting > 0 && ` ${waiting} waiting to send.`}
    </p>
  );
}

function Toasts() {
  const toasts = useIncident((s) => s.toasts);
  const dismiss = useIncident((s) => s.dismiss);
  useEffect(() => {
    const timers = toasts.map((t) => setTimeout(() => dismiss(t.id), Math.max(500, (t.level === 'info' ? 6000 : 12_000) - (Date.now() - t.at))));
    return () => timers.forEach(clearTimeout);
  }, [toasts, dismiss]);
  return (
    <div className="toasts" role="status" aria-live="polite" data-testid="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.level}`}>
          <span>{t.text}</span>
          <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => dismiss(t.id)}><Icon name="close" size={16} /></button>
        </div>
      ))}
    </div>
  );
}

function useContextLink(sel: Selection | null): ContextLink | null {
  const s = useIncident((x) => x.state);
  const locations = useIncident((x) => x.locations);
  const live = useIncident((x) => x.live);
  if (!sel) return null;
  const id = sel.id ?? '';
  switch (sel.kind) {
    case 'place':
      return { kind: 'place', label: 'This spot', position: sel.position };
    case 'annotation': {
      const a = s.annotations[id];
      return a && !a.removed ? { kind: 'annotation', id, label: a.label, position: a.kind === 'line' ? a.points[Math.floor(a.points.length / 2)] : centroid(a.points) } : null;
    }
    case 'report': {
      const r = s.reports[id];
      return r ? { kind: 'report', id, label: r.note.slice(0, 80), position: r.position } : null;
    }
    case 'person': {
      const p = s.participants[id];
      return p ? { kind: 'person', id, label: p.name, position: locations[id]?.position } : null;
    }
    case 'drone': {
      const p = (live[id]?.global_position?.payload as { position?: { latitude: number; longitude: number } } | undefined)?.position;
      return s.drones[id] ? { kind: 'drone', id, label: s.drones[id].name, position: p && { lat: p.latitude, lng: p.longitude } } : null;
    }
  }
}

type Open =
  | { what: 'invite' }
  | { what: 'menu' }
  | { what: 'mark'; at?: LatLng }
  | { what: 'report'; at?: LatLng; link?: ContextLink }
  | { what: 'ask'; link: ContextLink }
  | { what: 'area'; center: LatLng };

function ContextCard({ link, sel, onOpen, onMessage, onDraw, onDrone, onClose }: {
  link: ContextLink;
  sel: Selection;
  onOpen: (o: Open) => void;
  onMessage: (l: ContextLink) => void;
  onDraw: (d: Drawing & { plan: MarkPlan; editing: string; base: number }) => void;
  onDrone: (id: string) => void;
  onClose: () => void;
}) {
  const s = useIncident((x) => x.state);
  const me = useIncident((x) => x.me);
  const loc = useIncident((x) => (sel.kind === 'person' ? x.locations[sel.id!] : undefined));
  const fresh = useIncident((x): FreshnessState | null => (sel.kind === 'person' ? (x.freshness[`person:${sel.id}`] ?? 'unavailable') : sel.kind === 'drone' ? (x.freshness[`drone:${sel.id}:global_position`] ?? 'unavailable') : null));
  const best = useBestView(link.position);
  const a = sel.kind === 'annotation' ? s.annotations[sel.id!] : null;
  const r = sel.kind === 'report' ? s.reports[sel.id!] : null;
  const p = sel.kind === 'person' ? s.participants[sel.id!] : null;
  const place = sel.kind === 'place';
  const grow = () => {
    if (!a) return;
    const c = centroid(a.points);
    void client.ask({ type: 'annotation.update', annotationId: a.annotationId, baseVersion: a.version, points: a.points.map((q) => ({ lat: c.lat + (q.lat - c.lat) * 1.25, lng: c.lng + (q.lng - c.lng) * 1.25 })) });
  };
  return (
    <section className="context-card" data-testid="context-card" aria-label={link.label}>
      <header className="row">
        <strong>{a ? `${PURPOSE_LABEL[a.purpose]}: ${a.label}` : place ? 'Chosen spot' : link.label}</strong>
        {fresh && <Fresh state={fresh} at={loc?.serverTs} />}
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="close" size={18} /></button>
      </header>
      {a && <p className="sub" data-testid="annotation-meta">{a.version > 1 ? `Updated by ${personName(s, a.updatedBy)} at ${shortTime(a.updatedAt)} (version ${a.version}). The earlier one no longer applies.` : `Marked by ${personName(s, a.createdBy)} at ${shortTime(a.createdAt)}.`}{a.assignedTeam && ` For ${a.assignedTeam}.`}</p>}
      {p && <p className="sub">{p.team ?? 'No team'}{p.alert && (p.alert.kind === 'silent' ? ' · no signal' : ' · has not moved')}</p>}
      {r && <p className="sub">Seen by {personName(s, r.by)} at {shortTime(r.at)}.</p>}
      {r?.photoId && <Photo photoId={r.photoId} access={{ session: client.session?.token }} alt={r.note} />}
      {(place || a || r) && best && <p className="hint">{best}.</p>}
      <div className="actions">
        {place && <button type="button" className="btn btn-main" onClick={() => onOpen({ what: 'mark', at: link.position })} data-testid="here-mark">Mark it</button>}
        {place && <button type="button" className="btn" onClick={() => onOpen({ what: 'report', at: link.position })} data-testid="here-report">Share what you see</button>}
        {sel.kind === 'drone' && <button type="button" className="btn btn-main" onClick={() => onDrone(sel.id!)}>Open {link.label}</button>}
        {sel.kind !== 'drone' && link.position && <button type="button" className="btn" onClick={() => onOpen({ what: 'ask', link })} data-testid="here-ask">Ask the drones</button>}
        {sel.id !== me && <button type="button" className="btn" onClick={() => onMessage(link)} data-testid="here-message">Message about it</button>}
        {place && s.ownerId === me && <button type="button" className="btn" onClick={() => onOpen({ what: 'area', center: link.position! })} data-testid="here-area">{s.area ? 'Move the incident here' : 'The incident is here'}</button>}
        {a && a.kind !== 'point' && a.kind !== 'line' && <button type="button" className="btn" onClick={grow} data-testid="annotation-grow">Make it bigger</button>}
        {a && <button type="button" className="btn" onClick={() => onDraw({ kind: a.kind, purpose: a.purpose, points: [], editing: a.annotationId, base: a.version, plan: { kind: a.kind, purpose: a.purpose, label: a.label } })} data-testid="annotation-redraw">{a.kind === 'point' ? 'Move it' : 'Draw it again'}</button>}
        {a?.kind === 'sector' && (
          <label className="field field-inline">
            Searched by
            <select value={a.assignedTeam ?? ''} onChange={(e) => void client.ask({ type: 'annotation.update', annotationId: a.annotationId, baseVersion: a.version, assignedTeam: e.target.value })} data-testid="annotation-team">
              <option value="">No team yet</option>
              {[...new Set([a.assignedTeam, ...Object.values(s.participants).map((x) => x.team)].filter((t): t is string => !!t))].sort().map((t) => <option key={t}>{t}</option>)}
            </select>
          </label>
        )}
        {a && <button type="button" className="btn btn-quiet" onClick={() => window.confirm(`Remove “${a.label}” for everyone?`) && void client.ask({ type: 'annotation.remove', annotationId: a.annotationId, baseVersion: a.version }).then(onClose)}>Remove</button>}
      </div>
    </section>
  );
}

function LivePage({ inviteToken }: { inviteToken: string }) {
  const wide = useMedia('(min-width: 1100px)');
  const store = useIncident();
  const { state, live, locations, freshness, me, selection, select, outbox } = store;
  const [tab, setTab] = useState<Tab | null>(null);
  const [left, setLeft] = useState<Tab>('drones');
  const [right, setRight] = useState<Tab>('messages');
  const [open, setOpen] = useState<Open | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [drawing, setDrawing] = useState<(Drawing & { plan: MarkPlan; editing?: string; base?: number }) | null>(null);
  const [placingMe, setPlacingMe] = useState(false);
  const [mode, setMode] = useState<LocationMode>('off');
  const api = useRef<Parameters<typeof installTestHooks>[0]>(null);

  useEffect(() => client.onLocationMode(setMode), []);
  useEffect(() => installTestHooks(api.current), []);
  useEffect(() => unlockSound(), []);

  // Someone on scene shares where they are from the start; someone at a desk decides for themselves.
  const role = state.participants[me]?.role;
  useEffect(() => {
    if (role !== 'field') return;
    if (client.locationMode === 'off' && !client.choseNotToShare) client.shareLocation('gps');
    return keepAwake();
  }, [role]);

  const scene = useMemo(() => sceneFrom(state, live, locations, freshness, me), [state, live, locations, freshness, me, outbox]);
  const link = useContextLink(selection);
  const windKey = Object.keys(live).find((id) => live[id].weather && state.drones[id]?.attached);
  const windState = windKey ? (freshness[`drone:${windKey}:weather`] ?? 'unavailable') : 'unavailable';

  const show = (t: Tab) => {
    if (!wide) setTab(t);
    else if (t === 'drones' || t === 'people') setLeft(t);
    else setRight(t);
  };
  const message = (l: ContextLink | null, to?: Draft['to']) => {
    setDraft({ link: l, to });
    show('messages');
  };
  const showOnMap = (l: ContextLink) => {
    if (!wide) setTab(null);
    const at = currentPosition(l);
    if (l.kind !== 'place' && l.id) select({ kind: l.kind, id: l.id, position: at });
    else if (at) select({ kind: 'place', position: at });
    if (at) api.current?.map.setView([at.lat, at.lng], Math.max(17, api.current.map.getZoom()));
  };

  const finish = (d: NonNullable<typeof drawing>) => {
    if (d.editing) void client.ask({ type: 'annotation.update', annotationId: d.editing, baseVersion: d.base, points: d.points });
    else void client.do({ type: 'annotation.create', annotationId: uid(), ...d.plan, points: d.points });
    setDrawing(null);
  };
  const onGround = (p: LatLng) => {
    if (placingMe) {
      client.setManual(p);
      setPlacingMe(false);
    } else if (drawing) {
      const next = { ...drawing, points: [...drawing.points, p] };
      if (drawing.kind === 'point') finish(next);
      else setDrawing(next);
    } else select({ kind: 'place', position: p });
  };
  const onPlan = (plan: MarkPlan, at?: LatLng) => {
    setOpen(null);
    select(null);
    if (at && plan.kind === 'point') return finish({ ...plan, plan, points: [at] });
    if (!wide) setTab(null);
    setDrawing({ kind: plan.kind, purpose: plan.purpose, plan, points: at ? [at] : [] });
  };

  const unread = Object.values(state.messages).filter((m) => m.by !== me && !m.receipts[me]?.read).length + Object.values(state.reports).filter((r) => r.by !== me && r.at > store.reportsSeenAt).length;
  const asks = Object.values(state.requests).filter((r) => r.status === 'open').length;
  const badge = (t: Tab) => (t === 'messages' ? unread : t === 'drones' ? asks : 0);

  const panel = (t: Tab) =>
    t === 'drones' ? <DronesPanel onAsk={(l) => message(l)} onShow={showOnMap} />
    : t === 'people' ? <PeoplePanel onMessage={message} onShow={showOnMap} />
    : t === 'messages' ? <MessagesPanel draft={draft} onClear={() => setDraft({})} onShow={showOnMap} visible />
    : <HistoryPanel onShow={showOnMap} />;
  const tabButton = ([t, name, icon]: (typeof TABS)[number], on: boolean, press: () => void) => (
    <button key={t} type="button" className={on ? 'is-on' : ''} aria-pressed={on} onClick={press} data-testid={`tab-${t}`}>
      <Icon name={icon} /> <span>{name}</span>
      {badge(t) > 0 && <b className="count" aria-label={`${badge(t)} new`}>{badge(t)}</b>}
    </button>
  );
  const needed = drawing ? { point: 1, line: 2, area: 3, sector: 3 }[drawing.kind] : 0;

  return (
    <div className="lir" data-testid="incident-page">
      <Header onInvite={() => setOpen({ what: 'invite' })} onMenu={() => setOpen({ what: 'menu' })} />
      <ConnectionBanner />
      <main className="lir-main">
        {wide && (
          <aside className="side" aria-label="Drones and people">
            <div className="side-tabs">{TABS.filter(([t]) => t === 'drones' || t === 'people').map((t) => tabButton(t, left === t[0], () => setLeft(t[0])))}</div>
            {panel(left)}
          </aside>
        )}
        <section className="stage" aria-label="Map">
          <IncidentMap scene={scene} selection={selection} draft={drawing} onPick={(s) => { select(s); if (s.kind === 'drone' && wide) setLeft('drones'); }} onGround={onGround} onReady={(m) => { api.current = m; }} />
          {scene.wind && (
            <p className="wind" data-testid="wind">
              <span aria-hidden="true" style={{ display: 'inline-block', transform: `rotate(${(scene.wind.direction - 1) * 45 + 180}deg)` }}>↑</span> Wind from the {windFrom(scene.wind.direction)}, {scene.wind.speed.toFixed(0)} m/s
              {windState !== 'live' && <span className={`fresh fresh-${windState}`}> {FRESH_ICON[windState]} {windState}</span>}
            </p>
          )}
          {!drawing && !placingMe && state.ownerId === me && !state.area && state.status === 'live' && <p className="map-tip">Tap the map where the incident is, then choose “The incident is here”.</p>}
          {placingMe && <div className="draw-bar" role="status"><span>Tap the map where you are.</span><button type="button" className="btn" onClick={() => setPlacingMe(false)}>Cancel</button></div>}
          {drawing && (
            <div className="draw-bar" role="status" data-testid="draw-bar">
              <span>{drawing.kind === 'point' ? `Tap the map to place “${drawing.plan.label}”.` : drawing.points.length < needed ? `Tap each ${drawing.kind === 'line' ? 'point along the line' : 'corner'} of “${drawing.plan.label}”.` : `${drawing.points.length} points. Tap to add more.`}</span>
              <button type="button" className="btn" onClick={() => setDrawing(null)}>Cancel</button>
              {drawing.points.length > 0 && <button type="button" className="btn" onClick={() => setDrawing({ ...drawing, points: drawing.points.slice(0, -1) })}>Undo</button>}
              {drawing.kind !== 'point' && <button type="button" className="btn btn-main" disabled={drawing.points.length < needed} onClick={() => finish(drawing)} data-testid="draw-done">Done</button>}
            </div>
          )}
          {!drawing && !placingMe && link && selection && (
            <ContextCard link={link} sel={selection} onOpen={setOpen} onMessage={(l) => message(l, l.kind === 'person' ? { person: l.id } : undefined)} onDraw={(d) => { select(null); setDrawing(d); }} onDrone={(id) => { select({ kind: 'drone', id }); show('drones'); }} onClose={() => select(null)} />
          )}
          {!drawing && !placingMe && !link && (
            <div className="main-actions">
              <button type="button" className="btn btn-main btn-big" onClick={() => setOpen({ what: 'report' })} data-testid="share-report"><Icon name="camera" /> Share what you see</button>
              <button type="button" className="btn btn-big" onClick={() => setOpen({ what: 'mark' })} data-testid="mark-place"><Icon name="pin" /> Mark a place</button>
            </div>
          )}
          {mode === 'mock' && import.meta.env.DEV && (
            <div className="walk" aria-label="Walk (test mode)">
              {[[0, '↑'], [270, '←'], [90, '→'], [180, '↓']].map(([b, s]) => <button key={b} type="button" aria-label={`Walk ${compass(b as number)}`} onClick={() => client.walk(b as number)}>{s}</button>)}
            </div>
          )}
          {mode === 'denied' && <p className="map-tip">We cannot see where you are. <button type="button" className="link" onClick={() => setPlacingMe(true)}>Set your position on the map</button></p>}
        </section>
        {wide && (
          <aside className="side" aria-label="Messages and history">
            <div className="side-tabs">{TABS.filter(([t]) => t === 'messages' || t === 'history').map((t) => tabButton(t, right === t[0], () => setRight(t[0])))}</div>
            {panel(right)}
          </aside>
        )}
        {!wide && tab && (
          <section className="sheet" data-testid="sheet" aria-label={TABS.find(([t]) => t === tab)![1]}>
            <button type="button" className="sheet-close" onClick={() => setTab(null)} data-testid="sheet-close">Back to map</button>
            {panel(tab)}
          </section>
        )}
      </main>
      {!wide && <nav className="tabs" aria-label="Sections">{TABS.map((t) => tabButton(t, tab === t[0], () => setTab(tab === t[0] ? null : t[0])))}</nav>}
      <Toasts />
      <div className={bug('B02') ? 'urgent-low' : undefined}><UrgentBanner /></div>

      {open?.what === 'invite' && <InviteDialog url={`${location.origin}/i/${inviteToken}`} onClose={() => setOpen(null)} />}
      {open?.what === 'menu' && <MenuDialog mode={mode} onClose={() => setOpen(null)} onPlaceMe={() => { setOpen(null); if (!wide) setTab(null); setPlacingMe(true); }} />}
      {open?.what === 'mark' && <MarkDialog at={open.at} onClose={() => setOpen(null)} onPlan={(p) => onPlan(p, open.at)} />}
      {open?.what === 'report' && <ReportDialog at={open.at} link={open.link} onClose={() => { setOpen(null); select(null); }} />}
      {open?.what === 'ask' && <AskDronesHere link={open.link} onClose={() => { setOpen(null); select(null); }} />}
      {open?.what === 'area' && <AreaDialog center={open.center} onClose={() => { setOpen(null); select(null); }} />}
    </div>
  );
}

function AskDronesHere({ link, onClose }: { link: ContextLink; onClose: () => void }) {
  return <AskDronesDialog link={link} hint={useBestView(link.position)} onClose={onClose} />;
}
