import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CAMERA_FOV_DEG, CAMERA_RANGE_M, FRESHNESS_LABEL, PURPOSE_LABEL, centroid, moveBy, type AnnotationKind, type FreshnessState, type IncidentState, type LatLng, type Purpose } from '@cockpit/protocol';
import { config } from '../../config';
import { useIncident, type Attribute, type Selection, type SeenLocation } from '../core/store';
import { FRESH_ICON } from './bits';

export const PURPOSE_COLOR: Record<Purpose, string> = {
  danger: '#ff5a4d',
  nogo: '#ff5a4d',
  staging: '#4fd08a',
  access: '#58b7ff',
  person: '#ffd24a',
  search: '#c79bff',
  other: '#e8eaed',
};

const FRESH_COLOR: Record<FreshnessState, string> = { live: '#4fd08a', delayed: '#ffd24a', stale: '#ff9b42', disconnected: '#ff7a70', unavailable: '#a9adb5' };

export interface Draft {
  kind: AnnotationKind;
  purpose: Purpose;
  points: LatLng[];
}

/** Everything drawn on the map, live or replayed. The review page passes a past state through the same component. */
export interface MapScene {
  /** A moment from the closed record. Nothing in it may be called Live. */
  past?: boolean;
  state: IncidentState;
  me?: string;
  drones: Array<{ id: string; name: string; position: LatLng; yaw?: number; /** False on the ground: no cone, or people would think their side is being watched. */ looking: boolean; freshness: FreshnessState; serverTs?: number }>;
  people: Array<{ id: string; name: string; team?: string; position: LatLng; freshness: FreshnessState; manual: boolean; alert: boolean; heading?: number }>;
  wind?: { speed: number; direction: number };
}

export interface MapApi {
  map: L.Map;
  /** What is actually on the map right now, read back from the map objects themselves. */
  drawn: () => Record<string, { lat: number; lng: number; x: number; y: number }>;
  /** The outline of one line or area as it is drawn. */
  shape: (key: string) => LatLng[] | null;
}

interface Props {
  scene: MapScene;
  selection?: Selection | null;
  draft?: Draft | null;
  onPick?: (s: Selection) => void;
  onGround?: (p: LatLng) => void;
  onReady?: (api: MapApi) => void;
}

const ll = (p: LatLng): L.LatLngTuple => [p.lat, p.lng];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function tiles(): L.TileLayer {
  // OpenStreetMap refuses requests that do not say which site they come from. Only the origin is sent, never the invite link.
  if (config.mapTiles === 'osm') return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 22, maxNativeZoom: 19, referrerPolicy: 'origin', attribution: '© OpenStreetMap contributors' });
  return L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 22, maxNativeZoom: 20, attribution: 'Google' });
}

/** The ground a drone's camera covers. */
function cone(from: LatLng, yaw: number): LatLng[] {
  const out = [from];
  for (let a = -CAMERA_FOV_DEG / 2; a <= CAMERA_FOV_DEG / 2; a += 10) out.push(moveBy(from, yaw + a, CAMERA_RANGE_M));
  return out;
}

const PAST_LABEL: Record<FreshnessState, string> = { live: 'Known then', delayed: 'Known then', stale: 'Old then', disconnected: 'No signal then', unavailable: 'Not known then' };

function tag(name: string, f: FreshnessState, past: boolean, extra = ''): string {
  return `<span class="mk-tag">${esc(name)}${extra}<span class="mk-fresh" style="color:${FRESH_COLOR[f]}">${FRESH_ICON[f]} ${past ? PAST_LABEL[f] : FRESHNESS_LABEL[f]}</span></span>`;
}

const droneIcon = (d: MapScene['drones'][number], selected: boolean, past: boolean) =>
  L.divIcon({
    className: `mk mk-drone mk-${d.freshness}${selected ? ' mk-selected' : ''}`,
    iconSize: [44, 44],
    html: `<svg viewBox="0 0 44 44" aria-hidden="true" style="transform:rotate(${d.yaw ?? 0}deg)"><circle cx="22" cy="22" r="17" fill="#15181d" stroke="${FRESH_COLOR[d.freshness]}" stroke-width="3"/><path d="M22 10l8 21-8-5-8 5z" fill="#fff"/></svg>${tag(d.name, d.freshness, past)}`,
  });

const personIcon = (p: MapScene['people'][number], me: boolean, selected: boolean, past: boolean) =>
  L.divIcon({
    className: `mk mk-person mk-${p.freshness}${selected ? ' mk-selected' : ''}${p.alert ? ' mk-alert' : ''}`,
    iconSize: [34, 34],
    html: `${p.heading === undefined ? '' : `<span class="mk-heading" style="transform:rotate(${Math.round(p.heading / 10) * 10}deg)"></span>`}<span class="mk-dot" style="border-color:${FRESH_COLOR[p.freshness]}">${esc(p.name.slice(0, 2).toUpperCase())}</span>${tag(me ? `${p.name} (you)` : p.name, p.freshness, past, p.manual ? ' · set by hand' : '')}`,
  });

const shapeIcon = (label: string, purpose: Purpose, changed: boolean, pending: boolean) =>
  L.divIcon({
    className: `mk mk-note${changed ? ' mk-changed' : ''}`,
    iconSize: [0, 0],
    html: `<span class="mk-label" style="border-color:${PURPOSE_COLOR[purpose]}"><b style="color:${PURPOSE_COLOR[purpose]}">${esc(PURPOSE_LABEL[purpose])}</b> ${esc(label)}${changed ? ' <em>just changed</em>' : ''}${pending ? ' <em>waiting to send</em>' : ''}</span>`,
  });

const JUST_CHANGED_MS = 60_000;

/** Keeps one Leaflet layer per key: creates, updates in place, removes what is gone. */
class Layers {
  private items = new Map<string, L.Layer>();
  private seen = new Set<string>();
  constructor(private map: L.Map) {}
  begin() {
    this.seen.clear();
  }
  use<T extends L.Layer>(key: string, make: () => T, update?: (l: T) => void): T {
    this.seen.add(key);
    let l = this.items.get(key) as T | undefined;
    if (!l) {
      l = make();
      l.addTo(this.map);
      this.items.set(key, l);
    }
    update?.(l);
    return l;
  }
  end() {
    for (const [k, l] of this.items) {
      if (this.seen.has(k)) continue;
      l.remove();
      this.items.delete(k);
    }
  }
  outline(key: string): LatLng[] | null {
    const l = this.items.get(key);
    if (!(l instanceof L.Polyline)) return null;
    const raw = l.getLatLngs();
    const ring = (Array.isArray(raw[0]) ? raw[0] : raw) as L.LatLng[];
    return ring.map((p) => ({ lat: p.lat, lng: p.lng }));
  }
  markers(): Array<[string, L.Marker]> {
    return [...this.items].filter((e): e is [string, L.Marker] => e[1] instanceof L.Marker);
  }
}

export function IncidentMap({ scene, selection, draft, onPick, onGround, onReady }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layers = useRef<Layers | null>(null);
  const framed = useRef(false);
  const handlers = useRef({ onPick, onGround });
  handlers.current = { onPick, onGround };
  const icons = useRef(new Map<string, string>());

  useEffect(() => {
    const map = L.map(box.current!, { zoomControl: false, attributionControl: true, zoomSnap: 0.5 }).setView([18.5613, 73.6966], 15);
    map.attributionControl.setPrefix(false);
    L.control.zoom({ position: 'topright' }).addTo(map);
    L.control.scale({ imperial: false, position: 'bottomright' }).addTo(map);
    tiles().addTo(map);
    mapRef.current = map;
    layers.current = new Layers(map);
    map.on('click', (e: L.LeafletMouseEvent) => handlers.current.onGround?.({ lat: e.latlng.lat, lng: e.latlng.wrap().lng }));
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(box.current!);
    onReady?.({
      map,
      shape: (key) => layers.current!.outline(key),
      drawn: () =>
        Object.fromEntries(
          layers.current!.markers().map(([k, m]) => {
            const r = m.getElement()?.getBoundingClientRect();
            return [k, { ...m.getLatLng(), x: r ? r.x + r.width / 2 : -1, y: r ? r.y + r.height / 2 : -1 }];
          }),
        ),
    });
    return () => {
      ro.disconnect();
      map.remove();
      framed.current = false;
      icons.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const ls = layers.current;
    if (!map || !ls) return;
    const { state } = scene;
    const now = Date.now() + useIncident.getState().clockOffset;
    const pick = (s: Selection) => (e: L.LeafletMouseEvent) => {
      // While drawing, a tap on a marker is a tap on the ground under it.
      if (drawing.current) return;
      L.DomEvent.stopPropagation(e);
      handlers.current.onPick?.(s);
    };
    const marker = (key: string, at: LatLng, icon: L.DivIcon, title: string, z: number, s?: Selection) =>
      ls.use(
        key,
        () => {
          const m = L.marker(ll(at), { icon, zIndexOffset: z, keyboard: !!s, title, alt: title });
          if (s) m.on('click', pick(s));
          return m;
        },
        (m) => {
          m.setLatLng(ll(at));
          const html = `${icon.options.className}|${icon.options.html as string}`;
          if (icons.current.get(key) !== html) {
            icons.current.set(key, html);
            m.setIcon(icon);
          }
        },
      );

    ls.begin();

    if (state.area) {
      const { center, radiusM, note } = state.area;
      const c = ls.use('area', () => L.circle(ll(center), { radius: radiusM, color: '#ff9b42', weight: 3, fillOpacity: 0.12, interactive: false }));
      c.setLatLng(ll(center));
      c.setRadius(radiusM);
      marker('area-label', moveBy(center, 0, radiusM), L.divIcon({ className: 'mk mk-note', iconSize: [0, 0], html: `<span class="mk-label" style="border-color:#ff9b42"><b style="color:#ff9b42">Incident</b> ${esc(note ?? '')}</span>` }), 'Incident area', 100);
    }

    const shape = (key: string, kind: AnnotationKind, purpose: Purpose, points: LatLng[], dashed: boolean, s?: Selection) => {
      const style: L.PathOptions = { color: PURPOSE_COLOR[purpose], weight: kind === 'line' ? 5 : 3, dashArray: dashed ? '6 8' : undefined, fillOpacity: purpose === 'nogo' || purpose === 'danger' ? 0.28 : 0.15, interactive: !!s };
      const make = () => {
        const l: L.Polyline = kind === 'line' ? L.polyline(points.map(ll), style) : (L.polygon(points.map(ll), style) as unknown as L.Polyline);
        if (s) l.on('click', pick(s));
        return l;
      };
      ls.use<L.Polyline>(key, make, (l) => {
        l.setLatLngs(points.map(ll));
        l.setStyle(style);
      });
    };
    for (const a of Object.values(state.annotations)) {
      if (a.removed) continue;
      const s: Selection = { kind: 'annotation', id: a.annotationId };
      if (a.kind !== 'point') shape(`shape:${a.annotationId}`, a.kind, a.purpose, a.points, false, s);
      const changed = a.version > 1 && now - a.updatedAt < JUST_CHANGED_MS;
      const at = a.kind === 'line' ? a.points[Math.floor(a.points.length / 2)] : centroid(a.points);
      marker(`note:${a.annotationId}`, at, shapeIcon(`${a.label}${a.assignedTeam ? ` · ${a.assignedTeam}` : ''}`, a.purpose, changed, false), `${PURPOSE_LABEL[a.purpose]}: ${a.label}`, 200, s);
    }
    if (scene.me) {
      for (const q of useIncident.getState().outbox) {
        if (q.cmd.type !== 'annotation.create' || q.error) continue;
        const c = q.cmd;
        if (c.kind !== 'point') shape(`pending:${q.opId}`, c.kind, c.purpose, c.points, true);
        marker(`pendingnote:${q.opId}`, centroid(c.points), shapeIcon(c.label, c.purpose, false, true), c.label, 200);
      }
    }

    for (const r of Object.values(state.reports)) {
      if (!r.position) continue;
      marker(`report:${r.id}`, r.position, L.divIcon({ className: 'mk mk-report', iconSize: [32, 32], html: `<span class="mk-report-dot" aria-hidden="true">${r.photoExpected ? '📷' : '!'}</span>` }), `Report: ${r.note}`, 300, { kind: 'report', id: r.id });
    }

    for (const d of scene.drones) {
      if (d.yaw !== undefined && d.looking) {
        const old = d.freshness !== 'live' && d.freshness !== 'delayed';
        ls.use<L.Polygon>(
          `cone:${d.id}`,
          () => L.polygon([], { interactive: false, weight: 1, color: '#58b7ff' }),
          (p) => {
            p.setLatLngs(cone(d.position, d.yaw!).map(ll));
            p.setStyle({ color: old ? '#a9adb5' : '#58b7ff', dashArray: old ? '4 6' : undefined, fillOpacity: old ? 0.05 : 0.2 });
          },
        );
      }
      marker(`drone:${d.id}`, d.position, droneIcon(d, selection?.kind === 'drone' && selection.id === d.id, !!scene.past), d.name, 500, { kind: 'drone', id: d.id });
    }
    for (const p of scene.people) {
      marker(`person:${p.id}`, p.position, personIcon(p, p.id === scene.me, selection?.kind === 'person' && selection.id === p.id, !!scene.past), p.name, 600, { kind: 'person', id: p.id });
    }

    if (selection?.kind === 'place' && selection.position && !draft) marker('here', selection.position, L.divIcon({ className: 'mk mk-here', iconSize: [28, 28], html: '<span></span>' }), 'Chosen place', 700);

    if (draft) {
      if (draft.points.length > 1) shape('draft', draft.kind === 'area' || draft.kind === 'sector' ? (draft.points.length > 2 ? draft.kind : 'line') : draft.kind, draft.purpose, draft.points, true);
      draft.points.forEach((p, i) => marker(`draft:${i}`, p, L.divIcon({ className: 'mk mk-vertex', iconSize: [18, 18], html: '<span></span>' }), `Corner ${i + 1}`, 800));
    }

    ls.end();

    if (!framed.current) {
      const pts = [...scene.drones.map((d) => d.position), ...scene.people.map((p) => p.position), ...(state.area ? [state.area.center] : [])];
      const me = scene.people.find((p) => p.id === scene.me);
      if (pts.length) {
        framed.current = true;
        const focus = state.area ? [moveBy(state.area.center, 45, state.area.radiusM * 1.6), moveBy(state.area.center, 225, state.area.radiusM * 1.6), ...(me ? [me.position] : [])] : pts;
        map.fitBounds(L.latLngBounds(focus.map(ll)), { padding: [50, 50], maxZoom: 17, animate: false });
      }
    }
  });

  const drawing = useRef(false);
  drawing.current = !!draft;

  // Leaflet keeps its own classes on this element (they clip the map). A changing className would wipe them.
  useEffect(() => {
    box.current?.classList.toggle('drawing', !!draft);
  }, [draft]);

  return <div ref={box} className="lir-map" data-testid="incident-map" role="application" aria-label="Incident map" />;
}

export function sceneFrom(state: IncidentState, live: Record<string, Record<string, Attribute>>, locations: Record<string, SeenLocation>, freshness: Record<string, FreshnessState>, me: string): MapScene {
  let wind: MapScene['wind'];
  const drones: MapScene['drones'] = [];
  for (const d of Object.values(state.drones)) {
    const attrs = live[d.id] ?? {};
    const w = (attrs.weather?.payload as { wind?: { speed: number; direction: number } } | undefined)?.wind;
    if (w && d.attached) wind ??= w;
    const p = (attrs.global_position?.payload as { position?: { latitude?: number; longitude?: number } } | undefined)?.position;
    if (!d.attached || p?.latitude === undefined || p.longitude === undefined) continue;
    const yaw = (attrs.attitude?.payload as { yaw?: number } | undefined)?.yaw;
    drones.push({ id: d.id, name: d.name, position: { lat: p.latitude, lng: p.longitude }, yaw, looking: (attrs.flight_status?.payload as { flight_status?: string } | undefined)?.flight_status !== 'standby', freshness: freshness[`drone:${d.id}:global_position`] ?? 'unavailable', serverTs: attrs.global_position.serverTs });
  }
  const people: MapScene['people'] = [];
  for (const p of Object.values(state.participants)) {
    const l = locations[p.id];
    if (!l || p.leftAt) continue;
    people.push({ id: p.id, name: p.name, team: p.team, position: l.position, freshness: freshness[`person:${p.id}`] ?? 'unavailable', manual: l.source === 'manual', alert: !!p.alert, heading: l.heading });
  }
  return { state, me, drones, people, wind };
}
