import { useEffect, useRef, useState } from 'react';
import {
  CAMERA_RANGE_M,
  DRONE_TEAM,
  STATUS_LABEL,
  alertText,
  bearing,
  classify,
  compass,
  isFacing,
  metresBetween,
  personName,
  stabilise,
  worstOf,
  type ContextLink,
  type FreshnessState,
  type LatLng,
  type RequestState,
  type ShownFreshness,
} from '@cockpit/protocol';
import { bug } from '../../bugs';
import { client } from '../core/client';
import { api } from '../core/session';
import { currentPosition, serverNow, useIncident, type Attribute } from '../core/store';
import { ago, clockTime, metres, shortTime } from '../core/util';
import { DroneVideo, type VideoStatus } from '../core/video';
import { Fresh, Icon, useFresh, useMedia, useNow } from './bits';

/** Friendly names for fields we know. Any other field is still shown, under its own name (FR-3.3). */
const KNOWN: Record<string, { label: string; unit?: string; digits?: number }> = {
  'battery.percent': { label: 'Battery', unit: '%', digits: 0 },
  'battery.remaining_flight_time': { label: 'Flight time left', unit: 's', digits: 0 },
  'battery.voltage': { label: 'Battery voltage', unit: 'V', digits: 1 },
  'battery.temperature': { label: 'Battery temperature', unit: '°C', digits: 0 },
  'global_position.position.height': { label: 'Height above ground', unit: 'm', digits: 0 },
  'global_position.position.elevation': { label: 'Height above sea', unit: 'm', digits: 0 },
  'global_position.position.latitude': { label: 'Latitude', digits: 5 },
  'global_position.position.longitude': { label: 'Longitude', digits: 5 },
  'global_position.position.gps_satellites': { label: 'GPS satellites', digits: 0 },
  'global_position.speed.horizontal': { label: 'Speed', unit: 'm/s', digits: 1 },
  'global_position.speed.vertical': { label: 'Climb rate', unit: 'm/s', digits: 1 },
  'global_position.home_position.distance': { label: 'Distance from dock', unit: 'm', digits: 0 },
  'attitude.yaw': { label: 'Heading', unit: '°', digits: 0 },
  'attitude.pitch': { label: 'Pitch', unit: '°', digits: 1 },
  'attitude.roll': { label: 'Roll', unit: '°', digits: 1 },
  'flight_status.flight_status': { label: 'Status' },
  'flight_status.mode': { label: 'Flight mode' },
  'flight_status.in_air': { label: 'In the air' },
  'flight_status.armed': { label: 'Motors armed' },
  'heartbeat.connected': { label: 'Drone connected' },
  'weather.wind.speed': { label: 'Wind', unit: 'm/s', digits: 1 },
  'weather.wind.direction': { label: 'Wind from' },
  'weather.temperature': { label: 'Air temperature', unit: '°C', digits: 0 },
  'weather.humidity': { label: 'Humidity', unit: '%', digits: 0 },
  'weather.rainfall': { label: 'Rain', unit: 'mm', digits: 1 },
};
const ORDER = Object.keys(KNOWN);
/** Clock readings that only exist to work out freshness, and the video switch, which has its own place. */
const INTERNAL = /(^|\.)(timestamp|system_time|device_heartbeat_timestamp)$|^video\.|home_position\.(latitude|longitude)$/;

const pretty = (path: string) => {
  const s = path.split('.').slice(1).join(' ').replace(/_/g, ' ') || path;
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export const windFrom = (direction: number) => compass((direction - 1) * 45);

function show(path: string, v: unknown): string {
  const k = KNOWN[path];
  if (path === 'flight_status.flight_status') return STATUS_LABEL[String(v)] ?? String(v);
  if (path === 'weather.wind.direction' && typeof v === 'number') return windFrom(v);
  if (path === 'battery.remaining_flight_time' && typeof v === 'number') return `${Math.floor(v / 60)} min ${Math.round(v % 60)} s`;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number') return `${k?.digits !== undefined ? v.toFixed(k.digits) : String(Math.round(v * 1000) / 1000)}${k?.unit ? ` ${k.unit}` : ''}`;
  return v === null || v === undefined ? '—' : String(v);
}

const num = (a: Attribute | undefined, path: string) => {
  const v = a?.fields[path];
  return v && !v.gone && typeof v.value === 'number' ? v.value : undefined;
};

export function useDrone(id: string) {
  const live = useIncident((s) => s.live[id]);
  const info = useIncident((s) => s.state.drones[id]);
  const battery = num(live?.battery, 'percent');
  const status = live?.flight_status?.fields.flight_status?.value as string | undefined;
  const yaw = num(live?.attitude, 'yaw');
  const lat = num(live?.global_position, 'position.latitude');
  const lng = num(live?.global_position, 'position.longitude');
  const position = lat !== undefined && lng !== undefined ? { lat, lng } : undefined;
  const warnings: Array<{ code: string; level: 'warning' | 'error' }> = [];
  if (info && !info.attached) warnings.push({ code: 'GONE', level: 'error' });
  else {
    if (battery !== undefined && battery <= 5) warnings.push({ code: 'CRITICAL_BATTERY', level: 'error' });
    else if (battery !== undefined && battery <= 20) warnings.push({ code: 'LOW_BATTERY', level: 'warning' });
    if (status === 'landing') warnings.push({ code: 'RETURNING', level: 'warning' });
  }
  return { id, name: info?.name ?? id, attached: !!info?.attached, live, battery, status, yaw, position, warnings };
}

const warningText = (code: string) => (code === 'GONE' ? 'is no longer available' : alertText(code));

// ---- video -------------------------------------------------------------------------------

export function VideoTile({ droneId, name }: { droneId: string; name: string }) {
  const el = useRef<HTMLVideoElement>(null);
  const tile = useRef<HTMLDivElement>(null);
  const phone = useMedia('(max-width: 899px)');
  const slow = useIncident((s) => s.slow);
  const enabled = useIncident((s) => (s.live[droneId]?.video?.payload as { enabled?: boolean } | undefined)?.enabled === true && !!s.state.drones[droneId]?.attached);
  const saving = slow || (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection?.saveData === true;
  const [wanted, setWanted] = useState<boolean | null>(null);
  // Video is the first thing to go when the link gets slow (§8.3), also when the person had started it.
  useEffect(() => {
    if (slow) setWanted(null);
  }, [slow]);
  const playing = enabled && (wanted ?? (!phone && !saving));
  const [status, setStatus] = useState<VideoStatus>({ link: 'connecting', pictureAt: null });
  const shown = useRef<ShownFreshness | undefined>(undefined);
  const now = useNow(250);

  const source = bug('B05') ? 'first' : droneId;
  useEffect(() => {
    shown.current = undefined;
    setStatus({ link: 'connecting', pictureAt: null });
    if (!playing || !el.current || !client.session) return;
    const v = new DroneVideo(client.session.token, droneId, el.current, setStatus);
    return () => v.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, source]);

  const offset = useIncident((s) => s.clockOffset);
  const pictureAt = status.pictureAt === null ? null : status.pictureAt + offset;
  const raw: FreshnessState = bug('B06')
    ? status.link === 'up' ? 'live' : 'disconnected'
    : classify({ kind: 'video', now: serverNow(), serverTs: pictureAt, exists: enabled, viewerConnected: status.link === 'up', sourceConnected: true });
  shown.current = stabilise(shown.current, raw, now);
  const state = playing ? shown.current.shown : 'unavailable';
  const firstPicture = playing && pictureAt === null;

  useEffect(() => {
    useIncident.setState({ video: { deviceId: droneId, state, pictureAt, paused: enabled && !playing } });
  }, [droneId, state, pictureAt, enabled, playing]);
  useEffect(() => () => useIncident.setState({ video: null }), []);

  const label = !enabled ? 'No video' : !playing ? 'Paused' : firstPicture ? 'Connecting' : undefined;
  const frozen = playing && !firstPicture && (state === 'stale' || state === 'disconnected');
  return (
    <div className={`video${frozen ? ' video-frozen' : ''}`} ref={tile} data-testid="drone-video" data-drone={droneId}>
      <video ref={el} autoPlay muted playsInline data-testid="drone-video-player" aria-label={`Live view from ${name}`} />
      <div className="video-bar">
        <strong>{name}</strong>
        <Fresh state={state} at={pictureAt} label={label} testid="video-freshness" />
      </div>
      {frozen && (
        <p className="video-note" role="status" data-testid="video-frozen">
          <strong>Frozen picture.</strong> This is from {ago(now - pictureAt!)} ago ({clockTime(pictureAt!)}).{status.link !== 'up' ? ' Reconnecting…' : ''}
        </p>
      )}
      {!enabled && <p className="video-note">This drone is not sending video.</p>}
      {enabled && !playing && (
        <button type="button" className="video-play" onClick={() => setWanted(true)} data-testid="video-play">
          ▶ Play live video
          <small>{saving ? 'Paused: your connection is slow, messages come first' : 'Uses about 1 MB a minute or more'}</small>
        </button>
      )}
      {playing && (
        <div className="video-tools">
          <button type="button" className="btn-sm" onClick={() => setWanted(false)}>Pause</button>
          <button type="button" className="btn-sm" aria-label="Full screen" onClick={() => void tile.current?.requestFullscreen?.()}>
            <Icon name="expand" size={16} />
          </button>
        </div>
      )}
    </div>
  );
}

// ---- one drone ---------------------------------------------------------------------------

function Telemetry({ droneId }: { droneId: string }) {
  const live = useIncident((s) => s.live[droneId]);
  const opened = useRef(droneId);
  const first = useIncident((s) => s.live[opened.current]);
  const now = useNow(1000);
  const freshness = useIncident((s) => s.freshness);
  const rows = Object.entries(live ?? {}).flatMap(([attribute, a]) => {
    const source = bug('B03') && attribute === 'battery' && first?.battery ? first.battery : a;
    return Object.entries(source.fields).map(([field, f]) => ({ path: `${attribute}.${field}`, attribute, ...f }));
  });
  const visible = rows.filter((r) => !INTERNAL.test(r.path));
  const rank = (p: string) => (ORDER.includes(p) ? ORDER.indexOf(p) : ORDER.length);
  visible.sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path));
  if (!visible.length) return <p className="empty">No readings from this drone yet.</p>;
  return (
    <dl className="telemetry-grid" data-testid="telemetry">
      {visible.map((r) => {
        const state: FreshnessState = r.gone ? 'unavailable' : (freshness[`drone:${droneId}:${r.attribute}`] ?? 'unavailable');
        return (
          <div key={r.path} className={`reading reading-${state}`} data-testid={`reading-${r.path}`} data-freshness={state}>
            <dt title={r.path}>{KNOWN[r.path]?.label ?? pretty(r.path)}</dt>
            <dd>
              <span className="reading-value">{show(r.path, r.value)}</span>
              <Fresh state={state} at={r.serverTs} label={r.gone ? `No longer reported (${ago(now - r.serverTs)})` : undefined} />
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function DroneDetail({ id, onAsk }: { id: string; onAsk: (link: ContextLink) => void }) {
  const d = useDrone(id);
  const fresh = useFresh(`drone:${id}:global_position`);
  const owner = useIncident((s) => s.state.ownerId === s.me);
  const at = d.live?.global_position?.serverTs;
  return (
    <section className="drone-detail" data-testid="drone-detail" data-drone={id} aria-label={d.name}>
      <header className="row">
        <h3>{d.name}</h3>
        <Fresh state={fresh} at={at} testid="drone-freshness" />
      </header>
      {d.warnings.map((w) => (
        <p key={w.code} className={`warn warn-${w.level}`} role="status" data-testid={`drone-warning-${w.code}`}>
          <Icon name="warning" size={18} /> {d.name} {warningText(w.code)}
        </p>
      ))}
      <VideoTile droneId={id} name={d.name} />
      <p className="looking">
        <Icon name="eye" size={18} />
        <span>{d.status === 'standby' ? 'On the ground in its dock, so it is not watching anything.' : d.yaw === undefined ? 'Camera direction not reported' : <>Looking <strong>{compass(d.yaw)}</strong>. The blue cone on the map shows the area.</>}</span>
      </p>
      <div className="actions">
        <button type="button" className="btn" onClick={() => onAsk({ kind: 'drone', id, label: d.name, position: d.position })}>Message about this drone</button>
        {owner && (
          <button type="button" className="btn btn-quiet" onClick={() => void client.ask({ type: d.attached ? 'drone.detach' : 'drone.attach', deviceId: id })}>
            {d.attached ? 'Take out of incident' : 'Put back in incident'}
          </button>
        )}
      </div>
      <Telemetry droneId={id} />
    </section>
  );
}

function DroneCard({ id, selected, onSelect }: { id: string; selected: boolean; onSelect: () => void }) {
  const d = useDrone(id);
  // The card shows status and battery too, so its label is that of the oldest of them.
  const fresh = useIncident((s) => worstOf(['global_position', 'battery', 'flight_status'].map((a) => s.freshness[`drone:${id}:${a}`]).filter((f) => f !== undefined)));
  return (
    <button type="button" className={`card card-btn${selected ? ' is-on' : ''}`} aria-pressed={selected} onClick={onSelect} data-testid={`drone-card-${id}`}>
      <span className="row">
        <strong>{d.name}</strong>
        <Fresh state={d.attached && d.live ? fresh : 'unavailable'} at={d.live?.global_position?.serverTs} />
      </span>
      <span className="sub">
        {d.status ? (STATUS_LABEL[d.status] ?? d.status) : 'Status unknown'}
        {d.battery !== undefined && ` · battery ${Math.round(d.battery)}%`}
        {d.yaw !== undefined && d.status !== 'standby' && ` · looking ${compass(d.yaw)}`}
      </span>
      {d.warnings.map((w) => (
        <span key={w.code} className={`warn-line warn-${w.level}`}>⚠ {warningText(w.code)}</span>
      ))}
    </button>
  );
}

/** "Two drones, one question": nobody asking should need to know which drone can see it. */
export function useBestView(target: LatLng | undefined): string | null {
  const drones = useIncident((s) => s.state.drones);
  const live = useIncident((s) => s.live);
  const freshness = useIncident((s) => s.freshness);
  if (!target) return null;
  const options = Object.values(drones)
    .filter((d) => d.attached && ['live', 'delayed'].includes(freshness[`drone:${d.id}:global_position`]))
    .map((d) => {
      const a = live[d.id];
      const lat = num(a?.global_position, 'position.latitude');
      const lng = num(a?.global_position, 'position.longitude');
      const yaw = num(a?.attitude, 'yaw');
      if (lat === undefined || lng === undefined) return null;
      const at = { lat, lng };
      const flying = a?.flight_status?.fields.flight_status?.value !== 'standby';
      return { name: d.name, flying, facing: yaw !== undefined && isFacing(at, yaw, target) && metresBetween(at, target) <= CAMERA_RANGE_M, dist: metresBetween(at, target), dir: compass(bearing(at, target)) };
    })
    .filter((o) => o !== null)
    .sort((a, b) => Number(b.flying) - Number(a.flying) || Number(b.facing) - Number(a.facing) || a.dist - b.dist);
  const best = options[0];
  if (!best) return null;
  return `${best.name} is ${best.flying ? '' : 'on the ground '}${metres(best.dist)} away${best.flying && best.facing ? ' and already facing it' : `, it would look ${best.dir}`}`;
}

const ASK: Record<RequestState['kind'], string> = { look: 'Look here', stay: 'Stay on this', show: 'Show this' };

function RequestCard({ r, onShow }: { r: RequestState; onShow: (l: ContextLink) => void }) {
  const s = useIncident((x) => x.state);
  const me = useIncident((x) => x.me);
  // "Stay on us" means where they are now, not where they were when they asked.
  const target = r.link && currentPosition(r.link);
  const best = useBestView(target);
  const pilot = s.participants[me]?.team === DRONE_TEAM || s.ownerId === me;
  const set = (status: RequestState['status']) => void client.ask({ type: 'request.update', requestId: r.id, status });
  return (
    <li className={`card request request-${r.status}`} data-testid={`request-${r.id}`} data-status={r.status}>
      <span className="row">
        <strong>{ASK[r.kind]}: {r.link?.label ?? 'see note'}</strong>
        <span className={`state state-${r.status}`}>{r.status === 'open' ? 'Waiting' : r.status === 'acknowledged' ? 'Being done' : 'Done'}</span>
      </span>
      <span className="sub">
        {personName(s, r.by)} · {shortTime(r.at)}
        {r.updatedBy && ` · ${r.status === 'done' ? 'finished' : 'taken'} by ${personName(s, r.updatedBy)} at ${shortTime(r.updatedAt!)}`}
      </span>
      {r.note && <p>{r.note}</p>}
      {pilot && r.status !== 'done' && best && <p className="hint">{best}</p>}
      <div className="actions">
        {target && <button type="button" className="btn btn-quiet" onClick={() => onShow(r.link!)}>Show on map</button>}
        {pilot && r.status === 'open' && <button type="button" className="btn btn-main" onClick={() => set('acknowledged')} data-testid="request-ack">We're on it</button>}
        {pilot && r.status === 'acknowledged' && <button type="button" className="btn btn-main" onClick={() => set('done')} data-testid="request-done">Done</button>}
      </div>
    </li>
  );
}

/** Drones the owner could still bring in. A new one may be on another job, so it never joins by itself. */
function OtherDrones() {
  const drones = useIncident((s) => s.state.drones);
  const [others, setOthers] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    const load = () => client.session && void api.otherDrones(client.session.token).then(setOthers, () => undefined);
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);
  const left = others.filter((d) => !drones[d.id]);
  if (!left.length) return null;
  return (
    <section>
      <h3>Not in this incident</h3>
      <div className="actions">
        {left.map((d) => (
          <button key={d.id} type="button" className="btn btn-quiet" onClick={() => void client.ask({ type: 'drone.attach', deviceId: d.id })} data-testid={`drone-add-${d.id}`}>Bring in {d.name}</button>
        ))}
      </div>
    </section>
  );
}

export function DronesPanel({ onAsk, onShow }: { onAsk: (link: ContextLink) => void; onShow: (l: ContextLink) => void }) {
  const owner = useIncident((s) => s.state.ownerId === s.me);
  const drones = useIncident((s) => s.state.drones);
  const requests = useIncident((s) => s.state.requests);
  const simOnline = useIncident((s) => s.simOnline);
  const selection = useIncident((s) => s.selection);
  const select = useIncident((s) => s.select);
  const ids = Object.keys(drones).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const [focus, setFocus] = useState<string | null>(null);
  const picked = selection?.kind === 'drone' ? selection.id! : null;
  useEffect(() => {
    if (picked) setFocus(picked);
  }, [picked]);
  const current = focus ?? ids.find((id) => drones[id].attached) ?? null;
  const open = Object.values(requests).filter((r) => r.status !== 'done').sort((a, b) => a.at - b.at);
  const done = Object.values(requests).filter((r) => r.status === 'done');
  return (
    <div className="panel-body" data-testid="panel-drones">
      {!simOnline && <p className="warn warn-error" role="status">No drone data is coming in. Everything below is the last known value.</p>}
      {open.length > 0 && (
        <section>
          <h3>Requests to the drone team</h3>
          <ul className="list">{open.map((r) => <RequestCard key={r.id} r={r} onShow={onShow} />)}</ul>
        </section>
      )}
      {ids.length === 0 && <p className="empty">No drones in this incident yet.</p>}
      <div className="drone-cards">
        {ids.map((id) => (
          <DroneCard key={id} id={id} selected={id === current} onSelect={() => { setFocus(id); select({ kind: 'drone', id }); }} />
        ))}
      </div>
      {current && <DroneDetail id={current} onAsk={onAsk} />}
      {owner && <OtherDrones />}
      {done.length > 0 && (
        <details>
          <summary>Finished requests ({done.length})</summary>
          <ul className="list">{done.map((r) => <RequestCard key={r.id} r={r} onShow={onShow} />)}</ul>
        </details>
      )}
    </div>
  );
}
