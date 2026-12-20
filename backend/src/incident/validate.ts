import type { Audience, ContextLink, IncidentCommand, LatLng, Role } from '@cockpit/protocol';

export class BadRequest extends Error {}

const fail = (m: string): never => {
  throw new BadRequest(m);
};

export function text(v: unknown, field: string, max: number, required = true): string {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  if (required && !s) fail(`${field} is required`);
  if (s.length > max) fail(`${field} is too long (max ${max})`);
  return s;
}

export function id(v: unknown, field: string): string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) fail(`${field} is not valid`);
  return v as string;
}

function oneOf<T extends string>(v: unknown, field: string, allowed: readonly T[]): T {
  if (!allowed.includes(v as T)) fail(`${field} must be one of ${allowed.join(', ')}`);
  return v as T;
}

export function latLng(v: unknown, field: string): LatLng {
  const p = v as LatLng | undefined;
  const ok = !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;
  if (!ok) fail(`${field} is not a position`);
  return { lat: p!.lat, lng: p!.lng };
}

export const role = (v: unknown): Role => oneOf(v, 'role', ['field', 'remote'] as const);

function link(v: unknown): ContextLink | undefined {
  if (v === undefined || v === null) return undefined;
  const l = v as ContextLink;
  return {
    kind: oneOf(l.kind, 'link.kind', ['place', 'annotation', 'drone', 'report', 'person'] as const),
    ...(l.id ? { id: id(l.id, 'link.id') } : {}),
    label: text(l.label, 'link.label', 120),
    ...(l.position ? { position: latLng(l.position, 'link.position') } : {}),
  };
}

function audience(v: unknown): Audience {
  const a = v as Audience | undefined;
  if (a?.kind === 'all') return { kind: 'all' };
  if (a?.kind === 'team') return { kind: 'team', team: text(a.team, 'team', 40) };
  if (a?.kind === 'people' && Array.isArray(a.ids) && a.ids.length > 0 && a.ids.length <= 100) {
    return { kind: 'people', ids: [...new Set(a.ids.map((x) => id(x, 'person')))] };
  }
  return fail('audience is not valid');
}

const MIN_POINTS = { point: 1, line: 2, area: 3, sector: 3 } as const;
const PURPOSES = ['danger', 'nogo', 'staging', 'access', 'person', 'search', 'other'] as const;

export function points(v: unknown, kind: keyof typeof MIN_POINTS): LatLng[] {
  if (!Array.isArray(v) || v.length < MIN_POINTS[kind] || v.length > 200) fail('points are not valid for this shape');
  return (v as unknown[]).map((p) => latLng(p, 'point'));
}

/** Rebuilds the command from known fields only, so nothing unexpected reaches the record. */
export function parseCommand(raw: unknown): IncidentCommand {
  const c = (raw ?? {}) as Record<string, unknown>;
  const ageMs = Number(c.ageMs);
  return { ...parseBody(c), ...(ageMs > 0 ? { ageMs: Math.min(ageMs, 7 * 86_400_000) } : {}) };
}

function parseBody(c: Record<string, unknown>): IncidentCommand {
  const base = Number.isInteger(c.baseVersion) ? { baseVersion: c.baseVersion as number } : {};
  const opId = id(c.opId, 'opId');
  const team = (v: unknown) => (v === undefined ? {} : { assignedTeam: text(v, 'team', 40, false) || undefined });
  switch (c.type) {
    case 'message.send':
      return { opId, type: c.type, messageId: id(c.messageId, 'messageId'), audience: audience(c.audience), body: text(c.body, 'message', 1000), urgent: c.urgent === true, context: link(c.context) };
    case 'message.receipt':
      return { opId, type: c.type, messageId: id(c.messageId, 'messageId'), state: oneOf(c.state, 'state', ['delivered', 'read', 'ack'] as const) };
    case 'annotation.create': {
      const kind = oneOf(c.kind, 'kind', ['point', 'line', 'area', 'sector'] as const);
      return { opId, type: c.type, annotationId: id(c.annotationId, 'annotationId'), kind, purpose: oneOf(c.purpose, 'purpose', PURPOSES), label: text(c.label, 'label', 80), points: points(c.points, kind), ...team(c.assignedTeam) };
    }
    case 'annotation.update':
      return {
        opId,
        type: c.type,
        annotationId: id(c.annotationId, 'annotationId'),
        ...(c.purpose !== undefined ? { purpose: oneOf(c.purpose, 'purpose', PURPOSES) } : {}),
        ...(c.label !== undefined ? { label: text(c.label, 'label', 80) } : {}),
        ...(c.points !== undefined ? { points: points(c.points, 'point') } : {}),
        ...team(c.assignedTeam),
        ...base,
      };
    case 'annotation.remove':
      return { opId, type: c.type, annotationId: id(c.annotationId, 'annotationId'), ...base };
    case 'report.create':
      return { opId, type: c.type, reportId: id(c.reportId, 'reportId'), note: text(c.note, 'note', 1000), ...(c.position ? { position: latLng(c.position, 'position') } : {}), photoExpected: c.photoExpected === true, link: link(c.link) };
    case 'request.create':
      return { opId, type: c.type, requestId: id(c.requestId, 'requestId'), kind: oneOf(c.kind, 'kind', ['look', 'stay', 'show'] as const), note: text(c.note, 'note', 300, false), link: link(c.link) };
    case 'request.update':
      return { opId, type: c.type, requestId: id(c.requestId, 'requestId'), status: oneOf(c.status, 'status', ['open', 'acknowledged', 'done'] as const) };
    case 'area.set': {
      const radiusM = Number(c.radiusM);
      if (!(radiusM >= 5 && radiusM <= 50000)) fail('radius must be between 5 m and 50 km');
      return { opId, type: c.type, center: latLng(c.center, 'center'), radiusM, note: text(c.note, 'note', 200, false) || undefined };
    }
    case 'drone.attach':
    case 'drone.detach':
      return { opId, type: c.type, deviceId: id(c.deviceId, 'deviceId') };
    case 'owner.transfer':
      return { opId, type: c.type, to: id(c.to, 'to') };
    case 'participant.update':
      return { opId, type: c.type, ...(c.team !== undefined ? { team: text(c.team, 'team', 40, false) || undefined } : {}), ...(c.role !== undefined ? { role: role(c.role) } : {}) };
    case 'participant.leave':
    case 'location.stop':
    case 'incident.end':
      return { opId, type: c.type };
    default:
      return fail('unknown command');
  }
}
