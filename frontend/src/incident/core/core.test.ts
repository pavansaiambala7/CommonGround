import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncidentAck, IncidentCommand, LiveSample } from '@cockpit/protocol';

const memory = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
});
vi.stubGlobal('window', globalThis);
vi.stubGlobal('location', { search: '', hostname: 'localhost', origin: 'http://localhost' });

const { Outbox } = await import('./outbox');
const { useIncident } = await import('./store');
const { fixAge } = await import('./client');

const session = { token: 't', incidentId: 'i', participantId: 'p' };
const message = (body: string, urgent = false) => ({ type: 'message.send' as const, messageId: body, audience: { kind: 'all' as const }, body, urgent });
const settle = () => new Promise((r) => setTimeout(r, 5));

class FakeLink {
  ready = false;
  got: IncidentCommand[] = [];
  answer: (c: IncidentCommand) => Promise<IncidentAck> = () => Promise.resolve({ ok: true });
  send(c: IncidentCommand) {
    this.got.push(c);
    return this.answer(c);
  }
}

beforeEach(() => {
  memory.clear();
  useIncident.getState().reset();
});

describe('outbox (NFR: nothing a person does is lost or doubled)', () => {
  it('keeps actions while offline and sends them after reconnecting', async () => {
    const link = new FakeLink();
    const box = new Outbox(link, session);
    void box.add(message('a'));
    void box.add(message('b'));
    await settle();
    expect(link.got).toHaveLength(0);
    expect(useIncident.getState().outbox).toHaveLength(2);
    link.ready = true;
    box.resume();
    await settle();
    expect(link.got.map((c) => (c as { body: string }).body)).toEqual(['a', 'b']);
    expect(useIncident.getState().outbox).toHaveLength(0);
  });

  it('resends with the same opId when no answer came', async () => {
    const link = new FakeLink();
    link.ready = true;
    link.answer = () => {
      link.ready = false;
      return Promise.reject(new Error('timeout'));
    };
    const box = new Outbox(link, session);
    void box.add(message('a'));
    await settle();
    link.answer = () => Promise.resolve({ ok: true });
    link.ready = true;
    box.resume();
    await settle();
    expect(link.got).toHaveLength(2);
    expect(link.got[0].opId).toBe(link.got[1].opId);
  });

  it('survives a page reload', async () => {
    void new Outbox(new FakeLink(), session).add(message('a'));
    const link = new FakeLink();
    link.ready = true;
    new Outbox(link, session).resume();
    await settle();
    expect(link.got).toHaveLength(1);
  });

  it('sends an urgent message before ordinary ones', async () => {
    const link = new FakeLink();
    const box = new Outbox(link, session);
    for (const m of [message('one'), message('two'), message('pull back', true)]) void box.add(m);
    link.ready = true;
    box.resume();
    await settle();
    expect((link.got[0] as { body: string }).body).toBe('pull back');
  });

  it('shows a refusal instead of retrying it for ever', async () => {
    const link = new FakeLink();
    link.ready = true;
    link.answer = () => Promise.resolve({ ok: false, error: 'nobody in that group is here' });
    const box = new Outbox(link, session);
    await box.add(message('a'));
    box.resume();
    await settle();
    expect(link.got).toHaveLength(1);
    expect(useIncident.getState().outbox[0].error).toBe('nobody in that group is here');
  });
});

describe('live values', () => {
  const sample = (serverTs: number, percent: number): LiveSample => ({ deviceId: 'd', attribute: 'battery', payload: { percent }, serverTs }) as LiveSample;

  it('never lets an older sample replace a newer one', () => {
    const s = useIncident.getState();
    s.applyLive([sample(2000, 50)]);
    s.applyLive([sample(1000, 90)]);
    expect(useIncident.getState().live.d.battery.fields.percent.value).toBe(50);
  });

  it('marks a field the drone stopped sending, and keeps its last value', () => {
    const s = useIncident.getState();
    s.applyLive([{ ...sample(1000, 50), payload: { percent: 50, voltage: 20 } } as LiveSample]);
    s.applyLive([sample(2000, 49)]);
    expect(useIncident.getState().live.d.battery.fields.voltage).toMatchObject({ value: 20, gone: true, serverTs: 1000 });
  });
});

describe('age of a position', () => {
  it('uses the timestamp when it is believable', () => expect(fixAge(10_000, 9_900, 9_600)).toBe(400));
  it('does not call someone lost because they stand still', () => expect(fixAge(100_000, 99_950, 5_000)).toBe(1050));
  it('counts a slow answer', () => expect(fixAge(100_000, 92_000, 5_000)).toBe(9_000));
  it('ignores a phone clock that runs ahead', () => expect(fixAge(10_000, 9_990, 50_000)).toBe(0));
});
