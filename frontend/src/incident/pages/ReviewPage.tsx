import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { audienceText, emptyState, reduce, reduceAll, type ContextLink, type EventGroup, type IncidentState, type ReviewResponse } from '@cockpit/protocol';
import { ApiError, api } from '../core/session';
import type { Selection } from '../core/store';
import { clockTime, elapsed } from '../core/util';
import { Summary, linkOf, timeline } from '../ui/HistoryPanel';
import { IncidentMap, type MapApi, type MapScene } from '../ui/IncidentMap';
import { ContextChip, Photo, Receipts } from '../ui/MessagesPanel';
import '../incident.css';

const GROUPS: Array<[EventGroup, string]> = [
  ['incident', 'Incident'],
  ['people', 'People'],
  ['messages', 'Messages'],
  ['reports', 'Reports'],
  ['map', 'Map'],
  ['requests', 'Requests'],
  ['drones', 'Drones'],
  ['system', 'Faults'],
];

/** A moment in the past, drawn by the same map as the live one. Freshness here means "known at that moment". */
function pastScene(state: IncidentState, at: number): MapScene {
  return {
    state,
    past: true,
    drones: Object.values(state.drones).flatMap((d) => (d.attached && d.sample?.position ? [{ id: d.id, name: d.name, position: d.sample.position, yaw: d.sample.yaw, looking: d.sample.status !== 'standby', freshness: !state.simOnline ? ('disconnected' as const) : at - d.sample.at > 12_000 ? ('stale' as const) : ('live' as const) }] : [])),
    people: Object.values(state.participants).flatMap((p) => (p.location && !p.leftAt ? [{ id: p.id, name: p.name, team: p.team, position: p.location.position, manual: p.location.source === 'manual', alert: !!p.alert, freshness: !p.connected ? ('disconnected' as const) : at - p.location.at > 15_000 ? ('stale' as const) : ('live' as const) }] : [])),
  };
}

export function ReviewPage() {
  const { reviewToken = '' } = useParams();
  const [data, setData] = useState<ReviewResponse | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const load = () =>
      void api.review(reviewToken).then(setData, (e: ApiError) => {
        if (e.status === 404) return setProblem('This review link does not work.');
        setProblem(e.status === 409 ? 'This incident is still live. The record opens when it ends.' : 'No connection. Trying again…');
        timer = setTimeout(load, 3000);
      });
    load();
    return () => clearTimeout(timer);
  }, [reviewToken]);
  if (!data) return <main className="lir-note"><h1>Incident record</h1><p role="status">{problem || 'Opening the record…'}</p></main>;
  return <Review data={data} token={reviewToken} />;
}

function Review({ data, token }: { data: ReviewResponse; token: string }) {
  const { events, integrity } = data;
  const final = useMemo(() => reduceAll(events), [events]);
  /** For each report, who was connected when it was shared. One pass over the record. */
  const sawReport = useMemo(() => {
    const out: Record<string, string[]> = {};
    let s = emptyState();
    for (const e of events) {
      s = reduce(s, e);
      if (e.type === 'report.created') out[e.data.reportId] = Object.values(s.participants).filter((p) => p.connected && p.id !== e.actor.id).map((p) => p.name);
    }
    return out;
  }, [events]);
  const items = useMemo(() => timeline(events), [events]);
  const start = final.startedAt;
  const end = final.endedAt ?? events[events.length - 1].serverTs;
  const [at, setAt] = useState(end);
  const [groups, setGroups] = useState<Set<EventGroup>>(new Set(GROUPS.map(([g]) => g)));
  const [routine, setRoutine] = useState(false);
  const [person, setPerson] = useState('');
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState<Selection | null>(null);
  const [playing, setPlaying] = useState(0);
  const map = useRef<MapApi | null>(null);
  const past = useMemo(() => reduceAll(events, at), [events, at]);

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => setAt((x) => Math.min(end, x + 250 * playing)), 250);
    return () => clearInterval(t);
  }, [playing, end]);
  useEffect(() => {
    if (at >= end) setPlaying(0);
  }, [at, end]);

  const q = search.trim().toLowerCase();
  const visible = items.filter(
    ({ e, text, group, routine: r }) =>
      groups.has(group) && (routine || !r) && (!person || e.actor.id === person || ('participantId' in e.data && e.data.participantId === person)) && (!q || text.toLowerCase().includes(q)),
  );
  const jump = (ts: number) => {
    setPlaying(0);
    setAt(ts);
  };
  const show = (l: ContextLink) => {
    if (l.position) map.current?.map.setView([l.position.lat, l.position.lng], 18);
    setSel(l.id ? { kind: l.kind, id: l.id } : l.position ? { kind: 'place', position: l.position } : null);
  };
  const people = Object.values(final.participants);

  return (
    <div className="lir review" data-testid="review-page">
      <header className="lir-top">
        <div className="lir-title">
          <h1>{final.name}</h1>
          <p data-testid="review-period">
            Closed record · started {new Date(start).toLocaleString()} · ended {new Date(end).toLocaleString()} ({Intl.DateTimeFormat().resolvedOptions().timeZone}) · lasted {elapsed(end - start)}
          </p>
        </div>
        <a className="btn" href={api.recordUrl(token)} download>Download record</a>
      </header>
      <p className={`banner ${integrity.ok ? 'banner-ok' : 'banner-bad'}`} data-testid="integrity" data-ok={integrity.ok}>
        {integrity.ok ? `Record intact: ${integrity.count} events, none changed since it was closed.` : `This record has been altered${integrity.brokenAt ? ` from event ${integrity.brokenAt} on` : ''}. Do not rely on it.`} <code title={integrity.sealedHash}>{integrity.sealedHash.slice(0, 16)}</code>
      </p>
      <main className="review-main">
        <section className="stage" aria-label="Map at the chosen time">
          <IncidentMap scene={pastScene(past, at)} selection={sel} onPick={setSel} onReady={(m) => (map.current = m)} />
          <div className="slider">
            <div className="row">
              <button type="button" className="btn" onClick={() => { if (at >= end) setAt(start); setPlaying(playing ? 0 : 10); }}>{playing ? 'Pause' : 'Play ×10'}</button>
              <strong data-testid="review-at">{clockTime(at)}</strong>
              <span className="sub">{elapsed(at - start)} after the start</span>
              <button type="button" className="btn btn-quiet" onClick={() => jump(end)}>Show the end</button>
            </div>
            <input type="range" min={start} max={end} step={100} value={at} onChange={(e) => jump(Number(e.target.value))} aria-label="Time in the incident" aria-valuetext={clockTime(at)} data-testid="review-slider" />
          </div>
        </section>
        <aside className="side" aria-label="Record" tabIndex={0}>
          <div className="panel-body">
            <details open>
              <summary>What was known at {clockTime(at)}</summary>
              <Summary state={past} now={at} onShow={show} />
            </details>
            <details>
              <summary>Who took part ({people.length})</summary>
              <ul className="list" data-testid="review-people">
                {people.map((p) => (
                  <li key={p.id} className="card">
                    <strong>{p.name}</strong> <span className="sub">{p.team ?? 'No team'} · joined {clockTime(p.joinedAt)} · {p.leftAt ? `left ${clockTime(p.leftAt)}` : p.connected ? 'connected to the end' : `connection lost ${clockTime(p.connectionSince)} and never came back`}</span>
                  </li>
                ))}
              </ul>
            </details>
            <h3>Everything that happened</h3>
            <div className="filters">
              <input type="search" placeholder="Find a word, for example roof" aria-label="Search the record" value={search} onChange={(e) => setSearch(e.target.value)} data-testid="review-search" />
              <select aria-label="Person" value={person} onChange={(e) => setPerson(e.target.value)} data-testid="review-person">
                <option value="">Everyone</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <div className="chips">
                {GROUPS.map(([g, name]) => (
                  <button key={g} type="button" className={`chip${groups.has(g) ? ' is-on' : ''}`} aria-pressed={groups.has(g)} onClick={() => setGroups((s) => { const n = new Set(s); if (!n.delete(g)) n.add(g); return n; })}>{name}</button>
                ))}
                <button type="button" className={`chip${routine ? ' is-on' : ''}`} aria-pressed={routine} onClick={() => setRoutine(!routine)} data-testid="review-routine">Positions and receipts</button>
              </div>
            </div>
            <ol className="timeline" data-testid="review-timeline">
              {visible.map(({ e, text, group }) => {
                const m = e.type === 'message.sent' ? final.messages[e.data.messageId] : null;
                const r = e.type === 'report.created' ? final.reports[e.data.reportId] : null;
                return (
                  <li key={e.seq} className={`ev ev-${group}${e.serverTs > at ? ' ev-future' : ''}`} data-seq={e.seq} data-type={e.type} data-actor={e.actor.id}>
                    <button type="button" className="link" onClick={() => jump(e.serverTs)} title="Show this moment on the map">{clockTime(e.serverTs)}</button> <span>{text}</span>
                    {linkOf(e)?.position && <span className="chips"><ContextChip link={linkOf(e)!} onShow={show} /></span>}
                    {r?.photoId && <Photo photoId={r.photoId} access={{ review: token }} alt={r.note} />}
                    {m && (
                      <details>
                        <summary>Who got it and when ({audienceText(final, m.audience)})</summary>
                        <Receipts m={m} state={final} />
                      </details>
                    )}
                    {r && <p className="sub">Shared with everyone in the incident at that time: {sawReport[r.id]?.join(', ') || 'nobody else was connected'}.</p>}
                  </li>
                );
              })}
            </ol>
            {visible.length === 0 && <p className="empty">Nothing matches. Change the search or the filters.</p>}
          </div>
        </aside>
      </main>
    </div>
  );
}
