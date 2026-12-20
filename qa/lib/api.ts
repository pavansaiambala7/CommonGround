import { API } from './config.ts';
import type { RecordEvent, Session } from './types.ts';

export interface Reply<T> {
  status: number;
  body: T;
}

/** The stack itself did not answer. This is never a finding about the product's behaviour. */
export class StackDown extends Error {
  override name = 'StackDown';
}

export async function http<T = unknown>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(API + path, {
        method,
        headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await r.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // Not JSON: keep the text.
      }
      return { status: r.status, body: parsed as T };
    } catch (e) {
      last = e;
      // Only reading is safe to repeat. A second POST could do the thing twice.
      if (method !== 'GET') break;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new StackDown(`${method} ${API}${path} did not answer: ${String(last)}`);
}

export async function must<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await http<T>(method, path, body);
  if (r.status >= 300) throw new StackDown(`${method} ${path} answered ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  return r.body;
}

export interface Started {
  incidentId: string;
  inviteToken: string;
  reviewToken: string;
  session: Session;
}

export interface ClosedRecord {
  incidentId: string;
  events: RecordEvent[];
  integrity: { ok: boolean; headHash: string; sealedHash: string; count: number };
}

export interface SimState {
  running: boolean;
  speed: number;
  tick: number;
  drones: Record<string, { id: string; status: string; latitude: number; longitude: number; height: number; heading: number; battery: number }>;
}
