import { bearing, compass, metresBetween, type ContextLink, type ParticipantState } from '@cockpit/protocol';
import { client } from '../core/client';
import { useIncident } from '../core/store';
import { ago, metres, shortTime } from '../core/util';
import { Fresh, useNow } from './bits';

function Person({ p, onMessage, onShow }: { p: ParticipantState; onMessage: (id: string) => void; onShow: (l: ContextLink) => void }) {
  const now = useNow(1000);
  const me = useIncident((s) => s.me);
  const ownerId = useIncident((s) => s.state.ownerId);
  const area = useIncident((s) => s.state.area);
  const loc = useIncident((s) => s.locations[p.id]);
  const fresh = useIncident((s) => s.freshness[`person:${p.id}`] ?? 'unavailable');
  // While our own link is down we do not know how anybody else is doing.
  const hearing = useIncident((s) => s.link === 'connected' && s.hearing);
  const presence = p.leftAt ? `Left at ${shortTime(p.leftAt)}` : p.connected ? (hearing ? 'Connected' : 'Connected when last heard') : `Disconnected ${ago(now - p.connectionSince)} ago`;
  const current = fresh === 'live' || fresh === 'delayed';
  const where = loc && !p.leftAt
    ? area
      ? `${metres(metresBetween(area.center, loc.position))} ${compass(bearing(area.center, loc.position))} of the incident`
      : `${loc.position.lat.toFixed(5)}, ${loc.position.lng.toFixed(5)}`
    : null;
  return (
    <li
      className={`card person${p.leftAt ? ' is-gone' : ''}${p.alert ? ' is-alert' : ''}`}
      data-testid={`person-${p.id}`}
      data-name={p.name}
      data-presence={p.leftAt ? 'left' : p.connected ? 'connected' : 'disconnected'}
    >
      <span className="row">
        <strong>
          {p.name}
          {p.id === me && ' (you)'}
        </strong>
        <span className={`state ${p.leftAt ? 'state-left' : p.connected ? (hearing ? 'state-ok' : 'state-left') : 'state-bad'}`}>{presence}</span>
      </span>
      <span className="sub">
        {p.team ?? 'No team'} · {p.role === 'field' ? 'on scene' : 'remote'}
        {p.id === ownerId && ' · runs this incident'}
      </span>
      {p.alert && !p.leftAt && (
        <p className="warn warn-warning" data-testid="person-alert">
          ⚠ {p.alert.kind === 'silent' ? 'No signal' : 'Has not moved'} for {ago(now - p.alert.since)}
        </p>
      )}
      {!p.leftAt && (
        <span className="row">
          <span className="sub">
            {where ? `${current ? '' : 'Last seen '}${where}${current && loc?.heading !== undefined ? `, heading ${compass(loc.heading)}` : ''}` : 'Position not shared'}
          </span>
          <Fresh state={fresh} at={loc?.serverTs} testid={`person-freshness-${p.id}`} />
        </span>
      )}
      {!p.leftAt && (
        <div className="actions">
          {loc && <button type="button" className="btn btn-quiet" onClick={() => onShow({ kind: 'person', id: p.id, label: p.name, position: loc.position })}>Show on map</button>}
          {p.id !== me && <button type="button" className="btn btn-quiet" onClick={() => onMessage(p.id)}>Message</button>}
          {ownerId === me && p.id !== me && (
            <button type="button" className="btn btn-quiet" onClick={() => window.confirm(`Hand this incident over to ${p.name}? They will be the one who can end it.`) && void client.now({ type: 'owner.transfer', to: p.id })}>
              Hand over to {p.name}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function PeoplePanel({ onMessage, onShow }: { onMessage: (link: ContextLink | null, to: { person?: string; team?: string }) => void; onShow: (l: ContextLink) => void }) {
  const people = useIncident((s) => s.state.participants);
  const all = Object.values(people);
  const here = all.filter((p) => !p.leftAt);
  const gone = all.filter((p) => p.leftAt);
  const lost = here.filter((p) => !p.connected);
  const teams = [...new Set(here.map((p) => p.team ?? ''))].sort();
  return (
    <div className="panel-body" data-testid="panel-people">
      <p className="tally" data-testid="people-tally">
        <strong>{here.length}</strong> here
        {lost.length > 0 && <> · <strong className="bad">{lost.length}</strong> disconnected</>}
        {gone.length > 0 && <> · {gone.length} left</>}
      </p>
      {teams.map((t) => (
        <section key={t}>
          <h3 className="row">
            {t || 'No team'}
            {t && <button type="button" className="link" onClick={() => onMessage(null, { team: t })}>Message team</button>}
          </h3>
          <ul className="list">
            {here.filter((p) => (p.team ?? '') === t).map((p) => <Person key={p.id} p={p} onMessage={(id) => onMessage(null, { person: id })} onShow={onShow} />)}
          </ul>
        </section>
      ))}
      {gone.length > 0 && (
        <section>
          <h3>Left the incident</h3>
          <ul className="list">{gone.map((p) => <Person key={p.id} p={p} onMessage={() => undefined} onShow={onShow} />)}</ul>
        </section>
      )}
    </div>
  );
}
