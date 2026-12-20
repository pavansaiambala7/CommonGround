/**
 * A test system that never complains proves nothing. Here the product is healthy, but one page is lied to on
 * the way from the server, and each lie must be noticed by the rule that protects against it.
 * HEALTHY here means: every lie was noticed, and nothing was reported before the first lie.
 */
import { test, near, type Person, type Scene } from '../fixtures/index.ts';
import { until } from '../lib/util.ts';

type Payload = Record<string, unknown>;
interface Live {
  deviceId: string;
  attribute: string;
  payload: Payload;
  serverTs: number;
}

/** Passes every message of one kind through `change`. `undefined` swallows it. */
function lie(p: Person, kind: string, change: (data: never) => unknown): void {
  const head = `42/incident,["${kind}",`;
  p.wire.tamper = (m) => {
    if (typeof m !== 'string' || !m.startsWith(head)) return m;
    const data = change((JSON.parse(m.slice(m.indexOf('['))) as [string, never])[1]);
    return data === undefined ? undefined : `42/incident,${JSON.stringify([kind, data])}`;
  };
}

const LIES: { what: string; rules: string[]; start(scene: Scene, p: Person, other: Person): Promise<void> | void }[] = [
  {
    what: 'drones are drawn 60 m further north',
    rules: ['drone-place'],
    start: (_s, p) =>
      lie(p, 'live', (list: Live[]) =>
        list.map((x) => (x.attribute === 'global_position' ? { ...x, payload: JSON.parse(JSON.stringify(x.payload), (k, v: unknown) => (k === 'latitude' && typeof v === 'number' ? v + 60 / 111_320 : v)) as Payload } : x)),
      ),
  },
  {
    what: 'the battery of every drone is told 9 % too low',
    rules: ['telemetry'],
    start: (_s, p) => lie(p, 'live', (list: Live[]) => list.map((x) => (x.attribute === 'battery' ? { ...x, payload: { ...x.payload, percent: Number(x.payload['percent']) - 9 } } : x))),
  },
  {
    what: 'old telemetry is given a new time',
    rules: ['freshness', 'drone-place', 'telemetry'],
    start: (scene, p) => {
      const first = new Map<string, Live>();
      lie(p, 'live', (list: Live[]) =>
        list.map((x) => {
          const k = `${x.deviceId}|${x.attribute}`;
          if (!first.has(k)) first.set(k, x);
          return { ...first.get(k)!, serverTs: scene.truth.clock.now() };
        }),
      );
    },
  },
  {
    what: 'a message of a colleague never reaches this page',
    rules: ['message-arrives'],
    start: async (scene, p, other) => {
      lie(p, 'event', (e: { type: string }) => (e.type === 'message.sent' ? undefined : e));
      await other.say(scene.text('Swallowed on the way'));
    },
  },
  {
    what: 'a colleague walks, but this page is told the old place with a new time',
    rules: ['person-place'],
    start: async (_s, p, other) => {
      let first: { position: unknown } | undefined;
      lie(p, 'loc', (l: { participantId: string; position: unknown }) => {
        if (l.participantId !== other.id) return l;
        first ??= l;
        return { ...l, position: first.position };
      });
      // The lie needs an old place first.
      await until(() => first !== undefined, 15_000);
      await other.moveTo(near(-60, 120));
    },
  },
];

for (const l of LIES)
  test(`Noticed when ${l.what}`, async ({ scene }) => {
    const olga = await scene.start();
    const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
    await scene.world.takeoff(scene.world.fleet[0]!);
    await scene.world.wait(6000);
    const early = [...scene.ledger.violations];
    scene.diary.note('Self-test', `from now on ${l.what}, on the screen of ${olga.name} only`);
    await l.start(scene, olga, fiona);
    const found = await until(() => scene.ledger.violations.find((v) => !early.includes(v) && l.rules.some((r) => v.rule === r || v.rule.startsWith(r)) && v.who.includes('Olga')), 20_000);
    const all = scene.ledger.violations.slice(early.length).map((v) => `${v.rule}: ${v.sentence}`);
    olga.wire.tamper = undefined;
    await scene.finish();
    // Everything after the lie was caused by us. What is left is what the self-test itself has to say.
    scene.ledger.violations.splice(0, Infinity, ...early);
    if (!found) throw new Error(`Not noticed within 20 s: ${l.what}. Noticed instead: ${all.join(' | ') || 'nothing'}`);
    scene.diary.note('Self-test', `noticed: [${found.requirement}] ${found.sentence}`);
  });
