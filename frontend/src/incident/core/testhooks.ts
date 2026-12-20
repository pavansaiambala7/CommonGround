import type { MapApi } from '../ui/IncidentMap';
import { useIncident } from './store';

declare global {
  interface Window {
    __lir?: { version: 1; read: () => unknown };
  }
}

const enabled = () => new URLSearchParams(location.search).get('testHooks') === '1';

/**
 * Read-only window onto what this page is showing, for the testing system. Only with ?testHooks=1.
 * The contract is in qa/CONTRACT.md. It returns copies, so nothing outside can change the app.
 */
export function installTestHooks(map: MapApi | null): (() => void) | undefined {
  if (!enabled()) return;
  const read = () => {
    const s = useIncident.getState();
    const st = s.state;
    const drawn = map?.drawn() ?? {};
    return structuredClone({
      at: Date.now() + s.clockOffset,
      me: s.me,
      incident: { id: s.incidentId, name: st.name, status: st.status, ownerId: st.ownerId, startedAt: st.startedAt, area: st.area ? { center: st.area.center, radiusM: st.area.radiusM } : null },
      link: s.link === 'connected' && !s.hearing ? 'reconnecting' : s.link,
      lastSeq: st.lastSeq,
      people: Object.values(st.participants).map((p) => ({
        id: p.id,
        name: p.name,
        team: p.team ?? null,
        presence: p.leftAt ? 'left' : p.connected ? 'connected' : 'disconnected',
        freshness: s.freshness[`person:${p.id}`] ?? 'unavailable',
        drawn: drawn[`person:${p.id}`] ?? null,
      })),
      drones: Object.values(st.drones).map((d) => ({
        id: d.id,
        name: d.name,
        attached: d.attached,
        freshness: s.freshness[`drone:${d.id}:global_position`] ?? 'unavailable',
        drawn: drawn[`drone:${d.id}`] ?? null,
      })),
      annotations: Object.values(st.annotations).map((a) => ({
        id: a.annotationId,
        kind: a.kind,
        purpose: a.purpose,
        label: a.label,
        version: a.version,
        removed: a.removed,
        team: a.assignedTeam ?? null,
        drawn: a.kind === 'point' ? (drawn[`note:${a.annotationId}`] ? [drawn[`note:${a.annotationId}`]] : null) : (map?.shape(`shape:${a.annotationId}`) ?? null),
      })),
      messages: Object.values(st.messages).map((m) => ({ id: m.id, by: m.by, byName: m.byName, body: m.body, urgent: m.urgent, at: m.at })),
      reports: Object.values(st.reports).map((r) => ({ id: r.id, by: r.by, note: r.note, hasPhoto: !!r.photoId, position: r.position ?? null })),
      requests: Object.values(st.requests).map((r) => ({ id: r.id, by: r.by, kind: r.kind, status: r.status })),
      video: s.video ? { droneId: s.video.deviceId, freshness: s.video.state, paused: s.video.paused } : null,
    });
  };
  window.__lir = Object.freeze({ version: 1 as const, read });
  return () => {
    delete window.__lir;
  };
}
