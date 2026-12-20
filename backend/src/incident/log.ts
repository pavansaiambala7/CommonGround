import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, existsSync, openSync, readFileSync, truncateSync, writeSync } from 'node:fs';
import type { Actor, EventDataMap, EventType, IncidentEvent } from '@cockpit/protocol';

/** Shorter waits are ordinary network time and not worth a note in the record. */
const WAITED_MS = 5000;

export const GENESIS = '0'.repeat(64);

/** sha256 over the event's JSON without its own `hash`. `prevHash` is inside, which makes it a chain. */
export function hashEvent(e: Omit<IncidentEvent, 'hash'>): string {
  return createHash('sha256').update(JSON.stringify(e)).digest('hex');
}

export interface Integrity {
  ok: boolean;
  headHash: string;
  count: number;
  /** seq of the first event that does not fit. */
  brokenAt?: number;
}

export function verifyChain(events: IncidentEvent[]): Integrity {
  let prev = GENESIS;
  for (let i = 0; i < events.length; i++) {
    const { hash, ...rest } = events[i];
    const broken = rest.seq !== i + 1 || rest.prevHash !== prev || hashEvent(rest as Omit<IncidentEvent, 'hash'>) !== hash;
    if (broken) return { ok: false, headHash: prev, count: i, brokenAt: i + 1 };
    prev = hash;
  }
  return { ok: true, headHash: prev, count: events.length };
}

export class SealedError extends Error {
  constructor() {
    super('ended');
  }
}

/**
 * Append-only event log, one JSON line per event (§8.5). Appends are synchronous, so the order on
 * disk is the order things happened. After seal() nothing can be added.
 */
export class EventLog {
  readonly events: IncidentEvent[] = [];
  sealed = false;

  private fd: number | null = null;
  /** `${actorId}:${opId}` → the event that command produced. */
  private ops = new Map<string, IncidentEvent>();

  constructor(
    readonly file: string,
    private now: () => number = Date.now,
  ) {
    if (existsSync(file)) {
      EventLog.dropHalfLine(file);
      for (const e of EventLog.read(file)) this.remember(e);
    }
  }

  /** A crash can leave half a line at the end. Left there, the next event would be glued to it and lost with it. */
  private static dropHalfLine(file: string): void {
    const bytes = readFileSync(file);
    const end = bytes.lastIndexOf(0x0a) + 1;
    if (end < bytes.length) truncateSync(file, end);
  }

  static read(file: string): IncidentEvent[] {
    const out: IncidentEvent[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        out.push(JSON.parse(line) as IncidentEvent);
      } catch {
        // A crash can leave half a line at the very end. Everything before it is intact.
        break;
      }
    }
    return out;
  }

  get head(): IncidentEvent | undefined {
    return this.events[this.events.length - 1];
  }

  findOp(actorId: string, opId: string): IncidentEvent | undefined {
    return this.ops.get(`${actorId}:${opId}`);
  }

  append<T extends EventType>(type: T, actor: Actor, data: EventDataMap[T], opId?: string, ageMs = 0): IncidentEvent {
    if (this.sealed) throw new SealedError();
    const head = this.head;
    // Never backwards, even if the machine clock is corrected mid-incident.
    const serverTs = Math.max(this.now(), head?.serverTs ?? 0);
    const body = {
      seq: (head?.seq ?? 0) + 1,
      id: randomUUID(),
      type,
      serverTs,
      actor,
      data,
      ...(opId ? { opId } : {}),
      ...(ageMs > WAITED_MS ? { madeAt: serverTs - Math.round(ageMs) } : {}),
      prevHash: head?.hash ?? GENESIS,
    };
    // Through JSON once, so what is hashed is exactly what a reader will parse back.
    const clean = JSON.parse(JSON.stringify(body)) as Omit<IncidentEvent, 'hash'>;
    const event = { ...clean, hash: hashEvent(clean) } as IncidentEvent;
    this.fd ??= openSync(this.file, 'a');
    writeSync(this.fd, `${JSON.stringify(event)}\n`);
    this.remember(event);
    return event;
  }

  seal(): Integrity {
    this.sealed = true;
    if (this.fd !== null) closeSync(this.fd);
    this.fd = null;
    try {
      chmodSync(this.file, 0o444);
    } catch {
      // Not every mounted file system supports this; `sealed` and the hash are the real guard.
    }
    return verifyChain(this.events);
  }

  close(): void {
    if (this.fd !== null) closeSync(this.fd);
    this.fd = null;
  }

  private remember(e: IncidentEvent): void {
    this.events.push(e);
    if (e.opId) this.ops.set(`${e.actor.id}:${e.opId}`, e);
  }
}
