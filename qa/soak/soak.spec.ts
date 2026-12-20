/**
 * A long incident with four people who do random things while random things break. Nothing here expects a
 * certain result: the rules that always hold are checked all the time, and the whole record at the end.
 *
 * QA_MINUTES and QA_SEED decide what happens. To see the same again, use the same seed.
 *
 * `video-still` is not used: taking that fault away leaves an encoder running in the video server, and a
 * long run would slow the whole machine down. Scenario 05 covers it once.
 */
import { near, test, type Person, type Scene } from '../fixtures/index.ts';
import type { MarkDeed } from '../fixtures/diary.ts';
import { SEED } from '../lib/config.ts';
import { line, plan, type Step } from './plan.ts';

const MINUTES = Number(process.env.QA_MINUTES ?? 5);

async function act(scene: Scene, people: Person[], marks: Map<number, MarkDeed>, s: Step): Promise<void> {
  const p = people[s.who]!;
  const drone = (i: number): string => scene.world.fleet[i % scene.world.fleet.length]!;
  switch (s.do) {
    case 'say':
      await p.say(scene.text(s.urgent ? 'Urgent' : 'Message'), { urgent: s.urgent, to: s.to === 'person' ? people[s.other]! : s.to === 'team' ? `t:${people[s.other]!.opts.team}` : 'all' });
      // Whoever has an order on the screen answers it, as people do.
      if (s.urgent) {
        await scene.world.wait(1500);
        for (const o of people) if (o !== p) await o.answerUrgent();
      }
      return;
    case 'mark': {
      const m = await p.mark(scene.text('Mark'), s.purpose, s.shape);
      marks.set(s.mark, m);
      return;
    }
    case 'grow':
    case 'remove': {
      const m = marks.get(s.mark);
      if (!m) return scene.diary.note('Plan', 'that mark was never made, so nothing to do');
      if (s.do === 'remove') await p.remove(m);
      // Only an area has a size.
      else if (m.points.length > 2) await p.grow(m);
      return;
    }
    case 'report':
      await p.report(scene.text('Report'), s.photo);
      return;
    case 'ask':
      await p.ask(scene.text('Question'), s.kind);
      return;
    case 'move':
      return p.moveTo(near(s.east, s.north));
    case 'watch':
      await p.watchDrone(drone(s.drone));
      if (s.play) await p.playVideo();
      return;
    case 'fly':
      return s.up ? scene.world.takeoff(drone(s.drone)) : scene.world.land(drone(s.drone));
    case 'reload':
      return p.reload();
    case 'handover': {
      const owner = people.find((x) => x.id === scene.diary.owner());
      const to = people[s.other]!;
      if (owner && owner !== to) await owner.handOver(to);
      return;
    }
    case 'away':
      await p.answerUrgent();
      try {
        if (s.how === 'cut') await p.cutOff();
        else await p.deadSpot();
        if (s.meanwhile) await p.say(scene.text('Said without a network'), { noWait: true });
        await scene.world.wait(s.ms);
      } finally {
        await p.backOnline();
      }
      return p.waitReconnected(20_000);
    case 'leave': {
      // Whoever runs the incident hands it over first; that is another step.
      if (p.id === scene.diary.owner()) return;
      await p.leave();
      await scene.world.wait(s.ms);
      return p.rejoin();
    }
    case 'fault': {
      const video = s.kind.startsWith('video');
      await scene.world.fault(s.kind, { ...(video ? { deviceId: drone(s.drone) } : {}), ...(s.value !== undefined ? { value: s.value } : {}), ...(s.seconds ? { seconds: s.seconds } : {}) });
      await scene.world.wait(s.ms + (s.seconds ?? 0) * 1000);
      await scene.world.clearFaults();
      if (s.kind === 'socket-kick' || s.kind === 'socket-refuse') await Promise.all(people.map((x) => x.waitReconnected(20_000)));
      return;
    }
  }
}

test(`Soak: four people, ${MINUTES} minutes, seed ${SEED}`, async ({ scene }) => {
  // Time to set up, to let everything settle and to read a long record.
  test.setTimeout(MINUTES * 60_000 + 240_000);
  const people = [
    await scene.start(),
    await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) }),
    await scene.join({ name: 'Pia', team: 'Paramedics', at: near(60, 30), device: 'tablet' }),
    await scene.join({ name: 'Sam', team: 'Fire', at: near(-70, -20) }),
  ];
  const marks = new Map<number, MarkDeed>();
  scene.diary.note('Plan', `seed ${SEED}, ${MINUTES} minutes`);
  const end = Date.now() + MINUTES * 60_000;
  for (const s of plan(SEED)) {
    if (Date.now() > end) break;
    await scene.world.wait(s.pauseMs);
    await scene.step(line(s), () => act(scene, people, marks, s));
  }
  await scene.step('Everything is quiet again', async () => {
    await scene.world.clearFaults();
    for (const p of people) await p.answerUrgent();
    const all = (): { text: string; outcome: string }[] => [...scene.diary.said, ...scene.diary.reports, ...scene.diary.marks, ...scene.diary.asks];
    await scene.expect(() => all().every((d) => d.outcome === 'sure'), 15_000, '8.3', 'Everybody', 'Something a person did never arrived.', 'All of it', () => all().filter((d) => d.outcome !== 'sure').map((d) => d.text).join(', '));
    await scene.settle();
  });
});
