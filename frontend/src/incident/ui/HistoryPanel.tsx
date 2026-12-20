import { useMemo } from 'react';
import { PURPOSE_LABEL, STATUS_LABEL, describe, emptyState, eventGroup, isRoutine, personName, reduce, type ContextLink, type EventGroup, type IncidentEvent, type IncidentState } from '@cockpit/protocol';
import { useIncident } from '../core/store';
import { clockTime, elapsed, shortTime } from '../core/util';
import { ContextChip } from './MessagesPanel';
import { useNow } from './bits';

/** What an event was about, so it can be shown on the map later (FR-4.4). */
export function linkOf(e: IncidentEvent): ContextLink | undefined {
  if (e.type === 'message.sent') return e.data.context;
  if (e.type === 'request.created') return e.data.link;
  if (e.type === 'report.created') return e.data.link ?? (e.data.position && { kind: 'place', label: 'Where this was seen', position: e.data.position });
  return undefined;
}

export interface TimelineItem {
  e: IncidentEvent;
  text: string;
  group: EventGroup;
  routine: boolean;
}

/** Each sentence is written with the state as it was right after that event, so names and labels are the ones of that time. */
export function timeline(events: IncidentEvent[]): TimelineItem[] {
  let s = emptyState();
  return events.map((e) => {
    s = reduce(s, e);
    return { e, text: describe(e, s), group: eventGroup(e), routine: isRoutine(e) };
  });
}

/** Two minutes to understand an incident (§6.7, §7.6): built from facts in the record, nothing generated. */
export function Summary({ state, now, onShow }: { state: IncidentState; now: number; onShow?: (l: ContextLink) => void }) {
  const people = Object.values(state.participants).filter((p) => !p.leftAt);
  const teams = [...new Set(people.map((p) => p.team).filter(Boolean))];
  const marks = Object.values(state.annotations).filter((a) => !a.removed);
  const hazards = marks.filter((a) => a.purpose === 'danger' || a.purpose === 'nogo');
  const places = marks.filter((a) => a.purpose !== 'danger' && a.purpose !== 'nogo');
  const orders = Object.values(state.messages).filter((m) => m.urgent).sort((a, b) => b.at - a.at);
  const reports = Object.values(state.reports).sort((a, b) => b.at - a.at);
  const open = Object.values(state.requests).filter((r) => r.status !== 'done');
  const drones = Object.values(state.drones).filter((d) => d.attached);
  const flying = drones.filter((d) => d.status && d.status !== 'standby');
  const lost = people.filter((p) => p.alert || !p.connected);
  const mark = (a: (typeof marks)[number]) => (
    <li key={a.annotationId}>
      <ContextChip link={{ kind: 'annotation', id: a.annotationId, label: a.label, position: a.points[0] }} onShow={onShow} />{' '}
      <span className="sub">
        {PURPOSE_LABEL[a.purpose]}
        {a.assignedTeam && ` for ${a.assignedTeam}`}, {a.version > 1 ? `version ${a.version}, changed` : 'set'} {shortTime(a.updatedAt)} by {personName(state, a.updatedBy)}
      </span>
    </li>
  );
  return (
    <section className="summary" aria-label="Situation now" data-testid="summary">
      <p>
        <strong>{state.name}</strong> {state.status === 'ended' ? 'ran' : 'has been running'} for {elapsed((state.endedAt ?? now) - state.startedAt)}, run by {personName(state, state.ownerId)}. {people.length} {people.length === 1 ? 'person' : 'people'} {state.status === 'ended' ? (people.length === 1 ? 'was' : 'were') : people.length === 1 ? 'is' : 'are'} in it
        {teams.length > 0 && ` (${teams.join(', ')})`}. {flying.length} of {drones.length} drones {state.status === 'ended' ? (flying.length === 1 ? 'was' : 'were') : flying.length === 1 ? 'is' : 'are'} in the air.
      </p>
      {state.area && <p>The incident area is {Math.round(state.area.radiusM)} m around the marked centre{state.area.note && `: ${state.area.note}`}. Last changed {shortTime(state.area.at)}.</p>}
      {hazards.length > 0 && <><h4>Stay clear of</h4><ul data-testid="summary-hazards">{hazards.map(mark)}</ul></>}
      {orders.length > 0 && (
        <>
          <h4>Latest orders</h4>
          <ul data-testid="summary-orders">
            {orders.slice(0, 3).map((m) => (
              <li key={m.id}>“{m.body}” <span className="sub">{m.byName}, {shortTime(m.at)}. Acknowledged by {m.recipients.filter((r) => m.receipts[r]?.ack).length} of {m.recipients.length}</span></li>
            ))}
          </ul>
        </>
      )}
      {lost.length > 0 && <><h4>{state.status === 'ended' ? 'Not accounted for at the end' : 'Check on'}</h4><ul>{lost.map((p) => <li key={p.id}>{p.name}: {p.alert?.kind === 'stationary' ? 'has not moved' : 'no signal'} since {shortTime(p.alert?.since ?? p.connectionSince)}</li>)}</ul></>}
      {reports.length > 0 && <><h4>What people have seen</h4><ul data-testid="summary-reports">{reports.slice(0, 5).map((r) => <li key={r.id}>{r.note} <span className="sub">{personName(state, r.by)}, {shortTime(r.at)}{r.photoId && ', with photo'}</span></li>)}</ul></>}
      {places.length > 0 && <><h4>Places to know</h4><ul>{places.map(mark)}</ul></>}
      {open.length > 0 && <><h4>The drone team is asked to</h4><ul>{open.map((r) => <li key={r.id}>{r.kind === 'stay' ? 'Stay on' : r.kind === 'show' ? 'Show' : 'Look at'} {r.link?.label ?? r.note} <span className="sub">{personName(state, r.by)}</span></li>)}</ul></>}
      {flying.length > 0 && <><h4>Drones in the air</h4><ul>{flying.map((d) => <li key={d.id}>{d.name}: {(STATUS_LABEL[d.status!] ?? d.status)!.toLowerCase()}</li>)}</ul></>}
    </section>
  );
}

export function HistoryPanel({ onShow }: { onShow: (l: ContextLink) => void }) {
  const events = useIncident((s) => s.events);
  const state = useIncident((s) => s.state);
  const now = useNow(1000);
  const items = useMemo(() => timeline(events).filter((i) => !i.routine && i.e.type !== 'participant.connected').reverse(), [events]);
  return (
    <div className="panel-body" data-testid="panel-history" tabIndex={0} role="region" aria-label="What happened">
      <h3>The situation now</h3>
      <Summary state={state} now={now} onShow={onShow} />
      <h3>How it got here</h3>
      <ol className="timeline" data-testid="timeline">
        {items.map(({ e, text, group }) => (
          <li key={e.seq} className={`ev ev-${group}`} data-seq={e.seq}>
            <time>{clockTime(e.serverTs)}</time> <span>{text}</span>
            {linkOf(e)?.position && <span className="chips"><ContextChip link={linkOf(e)!} onShow={onShow} /></span>}
          </li>
        ))}
      </ol>
    </div>
  );
}
