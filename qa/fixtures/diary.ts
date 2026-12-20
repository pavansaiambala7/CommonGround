import type { LatLng } from '../lib/types.ts';

/** One line of "what the test did". These lines are the steps to reproduce a finding. */
export interface DiaryLine {
  /** Milliseconds since the start of the test. */
  atMs: number;
  who: string;
  what: string;
}

export interface Deed {
  /** The text or label that identifies it. Every one is unique within a test. */
  text: string;
  /** Participant id of who did it. */
  by: string;
  /** Server time just before and just after the action. `sentBy` is undefined while it is not confirmed. */
  from: number;
  confirmed?: number;
  /** 'sure' = the person was told it worked. 'maybe' = the line broke, either is right. 'no' = was refused. */
  outcome: 'sure' | 'pending' | 'maybe' | 'no';
}

export interface SaidDeed extends Deed {
  to: string;
  urgent: boolean;
  /** Who must get it: participant ids that were in the incident and addressed, without the sender. */
  recipients: string[];
  acks: { by: string; at: number }[];
}
export interface MarkDeed extends Deed {
  kind: string;
  purpose: string;
  points: LatLng[];
  version: number;
  removed: boolean;
  team?: string;
  changes: { by: string; at: number; what: 'grown' | 'redrawn' | 'removed' }[];
}
export interface ReportDeed extends Deed {
  photo?: { r: number; g: number; b: number };
  at: LatLng | null;
}
export interface AskDeed extends Deed {
  kind: 'look' | 'stay' | 'show';
  acknowledgedBy?: string;
  doneBy?: string;
}
export interface AreaDeed extends Deed {
  center: LatLng;
  radiusM: number;
}

export interface PersonFact {
  id: string;
  name: string;
  team: string | null;
  status: 'in' | 'left';
  joinedAt: number;
  leftAt: number[];
  rejoinedAt: number[];
  /** Where this phone really was, from when. The last one still holds. */
  places: { t: number; at: LatLng }[];
  /** Times without any connection, in server time. `to` is undefined while it lasts. */
  cuts: { from: number; to?: number; kind: 'cut' | 'silent' }[];
  sharing: boolean;
}

export interface InjectedFault {
  kind: string;
  deviceId?: string;
  value?: number;
  from: number;
  to?: number;
}

/** Everything the test did, kept apart from the product. This is the truth for "did it happen, and who did it". */
export class Diary {
  readonly lines: DiaryLine[] = [];
  readonly people = new Map<string, PersonFact>();
  readonly said: SaidDeed[] = [];
  readonly marks: MarkDeed[] = [];
  readonly reports: ReportDeed[] = [];
  readonly asks: AskDeed[] = [];
  readonly areas: AreaDeed[] = [];
  readonly faults: InjectedFault[] = [];
  readonly owners: { id: string; at: number }[] = [];
  readonly dronesAdded: { id: string; at: number }[] = [];
  readonly dronesRemoved: { id: string; at: number }[] = [];
  incident: { id: string; name: string; startedAt: number; startedBefore: number; endedAt?: number; reviewToken: string; inviteToken: string } | undefined;
  /** Server time of the last thing anybody did, for "has it settled". */
  lastDeed = 0;

  constructor(
    private startedAt: number,
    private serverNow: () => number,
  ) {}

  note(who: string, what: string): void {
    this.lines.push({ atMs: Date.now() - this.startedAt, who, what });
    this.lastDeed = this.serverNow();
  }

  owner(): string | undefined {
    return this.owners.at(-1)?.id;
  }

  name(id: string): string {
    return this.people.get(id)?.name ?? id;
  }

  /** The people a message to this address must reach, at this moment. */
  recipientsOf(address: string, sender: string): string[] {
    const inside = [...this.people.values()].filter((p) => p.status === 'in' && p.id !== sender);
    if (address === 'all') return inside.map((p) => p.id);
    if (address.startsWith('t:')) return inside.filter((p) => p.team === address.slice(2)).map((p) => p.id);
    return inside.filter((p) => p.id === address.slice(2)).map((p) => p.id);
  }

  faultsAt(t: number, kinds?: string[]): InjectedFault[] {
    return this.faults.filter((f) => f.from <= t && (f.to === undefined || f.to >= t) && (!kinds || kinds.includes(f.kind)));
  }

  /** Is any such fault active, or was it in the last `tail` ms? */
  faultNear(t: number, tail: number, kinds: string[], deviceId?: string): boolean {
    return this.faults.some(
      (f) => kinds.includes(f.kind) && f.from <= t && (f.to === undefined || f.to + tail >= t) && (!deviceId || !f.deviceId || f.deviceId === deviceId),
    );
  }

  steps(untilMs = Infinity): string[] {
    return this.lines.filter((l) => l.atMs <= untilMs + 1).map((l) => `${(l.atMs / 1000).toFixed(1)} s  ${l.who}: ${l.what}`);
  }
}
