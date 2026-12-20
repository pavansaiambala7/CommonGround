import { topic } from '@cockpit/protocol';
import type { FieldConfig, PublishMessage, TelemetryAttribute } from '@cockpit/protocol';

/** `payload.payload_temp` → attribute `payload`, field `payload_temp`. A bare name goes into `payload`. */
export function splitField(path: string): { attribute: string; field: string } {
  const i = path.indexOf('.');
  return i < 0 ? { attribute: 'payload', field: path } : { attribute: path.slice(0, i), field: path.slice(i + 1) };
}

export const parseFields = (csv: string | undefined): string[] => (csv ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Same simulated time, same value: no randomness. */
export function extraValue(field: string, simTime: number): number {
  const phase = [...field].reduce((s, c) => s + c.charCodeAt(0), 0) % 10;
  return Math.round((40 + phase + 5 * Math.sin(simTime / 10)) * 10) / 10;
}

const omit = (payload: unknown, path: string[]): unknown => {
  if (!payload || typeof payload !== 'object' || !(path[0] in payload)) return payload;
  const copy = { ...(payload as Record<string, unknown>) };
  if (path.length === 1) delete copy[path[0]];
  else copy[path[0]] = omit(copy[path[0]], path.slice(1));
  return copy;
};

/** Makes drones report a different set of fields than usual (FR-3.3). */
export function reshape(messages: PublishMessage[], cfg: FieldConfig, orgId: string, droneIds: string[], simTime: number, slow: boolean): PublishMessage[] {
  if (cfg.extra.length === 0 && cfg.drop.length === 0) return messages;
  const out = messages.map((m) => {
    const [, id, , attribute] = m.topic.split('/');
    if (!droneIds.includes(id)) return m;
    let payload = m.payload;
    for (const d of cfg.drop.map(splitField)) if (d.attribute === attribute) payload = omit(payload, d.field.split('.'));
    const extra = cfg.extra.map(splitField).filter((e) => e.attribute === attribute);
    if (extra.length) payload = { ...(payload as object), ...Object.fromEntries(extra.map((e) => [e.field, extraValue(e.field, simTime)])) };
    return { ...m, payload };
  });
  if (slow) {
    const known = new Set(messages.map((m) => m.topic.split('/')[3]));
    const added = new Map<string, Record<string, number>>();
    for (const e of cfg.extra.map(splitField)) {
      if (!known.has(e.attribute)) added.set(e.attribute, { ...added.get(e.attribute), [e.field]: extraValue(e.field, simTime) });
    }
    for (const id of droneIds) for (const [attribute, payload] of added) out.push({ topic: topic(orgId, id, attribute as TelemetryAttribute), payload });
  }
  return out;
}
