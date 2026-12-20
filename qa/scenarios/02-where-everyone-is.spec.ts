import { test, near } from '../fixtures/index.ts';
import { sleep } from '../lib/util.ts';

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const toward = (deg: number): string => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;

test('6.1 The commander counts heads while crews move', async ({ scene }) => {
  const olga = await scene.start();
  const east = await scene.join({ name: 'Ewa', team: 'Fire', at: near(60, 20) });
  const west = await scene.join({ name: 'Walt', team: 'Fire', at: near(-60, 20) });

  await scene.step('The crews walk; the rules check every marker against the real place all the time', async () => {
    await olga.openTab('people');
    for (let i = 1; i <= 5; i++) {
      await east.moveTo(near(60 + i * 12, 20 + i * 6), i > 1);
      await west.moveTo(near(-60, 20 + i * 12), i > 1);
      await sleep(1800);
    }
  });

  await scene.step('A crew drifts toward the tanks: the new place shows within the time of one live position', async () => {
    const tanks = near(140, 120);
    await east.moveTo(tanks);
    await scene.expect(
      async () => {
        const d = (await olga.shown())?.people.find((p) => p.id === east.id)?.drawn;
        return Boolean(d && Math.abs(d.lat - tanks.lat) < 0.00005 && Math.abs(d.lng - tanks.lng) < 0.00005);
      },
      7000,
      'FR-2.2, 6.1',
      olga,
      'A crew has moved but the commander does not see it.',
      'The new place within 7 s',
      async () => JSON.stringify((await olga.shown())?.people.find((p) => p.id === east.id)?.drawn),
    );
  });

  await scene.step('Somebody stops sharing: their old place is not shown as live', async () => {
    await west.stopSharing();
    await scene.expect(
      async () => (await olga.shown())?.people.find((p) => p.id === west.id)?.freshness === 'unavailable',
      4000,
      'FR-2.2, 8.1',
      olga,
      'Somebody stopped sharing their position, but others are not told.',
      'Unavailable',
      async () => String((await olga.shown())?.people.find((p) => p.id === west.id)?.freshness),
    );
    await scene.settle();
  });
});

test('6.1 A searcher stops moving', async ({ scene }) => {
  // The time limit is a setting of the incident, so the test does not have to wait ten minutes.
  const limit = 12;
  const olga = await scene.start({ name: 'Cora', incident: 'Missing child in the park', stationaryAfterSec: limit });
  const still = await scene.join({ name: 'Stella', team: 'Volunteers', at: near(40, 60) });
  const active = await scene.join({ name: 'Axel', team: 'Volunteers', at: near(-40, 60) });
  await olga.openTab('people');
  const since = Date.now();
  const alert = (id: string) => olga.look<string | null>(`document.querySelector('[data-testid="person-${id}"] [data-testid=person-alert]')?.innerText ?? null`);

  await scene.step('One walks, one does not. Only the second raises an alarm, and not too early', async () => {
    let early = false;
    let wrong: string | null = null;
    let seen = 0;
    while (Date.now() - since < (limit + 10) * 1000 && !seen) {
      const i = (Date.now() - since) / 1000;
      await active.moveTo(near(-40 + i * 3, 60 + i * 2), true);
      const a = await alert(still.id);
      if (a && i < limit - 3) early = true;
      if (a) seen = i;
      wrong = (await alert(active.id)) ?? wrong;
      await sleep(1000);
    }
    scene.check(seen > 0, '6.1', olga, 'Nobody is warned that a searcher has not moved for too long.', `A warning after about ${limit} s`, `Nothing after ${limit + 10} s`);
    scene.check(!early, '6.1', olga, 'The warning about somebody who does not move comes too early.', `After ${limit} s`, 'Earlier');
    scene.check(wrong === null, '6.1', olga, 'Somebody who walks is reported as not moving.', 'No warning for Axel', String(wrong));
    const place = (await olga.shown())?.people.find((p) => p.id === still.id)?.drawn;
    scene.check(Boolean(place), '6.1', olga, 'The last place of the searcher who stopped is not on the map.', 'A marker', 'None');
  });

  await scene.step('They move again: the warning goes away', async () => {
    await still.moveTo(near(80, 100));
    await scene.expect(async () => (await alert(still.id)) === null, 10_000, '6.1', olga, 'The warning stays although the searcher moves again.', 'No warning', async () => String(await alert(still.id)));
  });
});

test('6.1 Where is the drone looking? 6.6 The battery is low', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(10, 90) });
  const id = scene.world.fleet[0]!;
  await scene.world.takeoff(id);

  await scene.step('In the air, both screens say which way the camera faces, and it is true', async () => {
    await scene.expect(() => scene.truth.now(id)?.status === 'in_flight', 30_000, 'FR-3.1', 'Simulator', 'The drone did not take off.', 'In flight', () => String(scene.truth.now(id)?.status));
    for (const p of [olga, fiona]) {
      await p.watchDrone(id);
      const said = await p.look<string>(`document.querySelector('[data-testid=drone-detail]').innerText.replace(/\\s+/g, ' ')`);
      const real = toward(scene.truth.now(id)!.heading);
      const m = /looking\s+(north-east|north-west|south-east|south-west|north|south|east|west)/i.exec(said ?? '');
      scene.check(m?.[1]?.toLowerCase() === real, 'FR-2.3, 6.1', p, 'The page is wrong about where the drone is looking.', `Looking ${real} (heading ${Math.round(scene.truth.now(id)!.heading)}°)`, m?.[0] ?? (said ?? '').slice(0, 120));
    }
  });

  await scene.step('The battery runs down: people are warned before the view is gone', async () => {
    await scene.world.speed(10);
    const low = await scene.expect(() => (scene.truth.now(id)?.battery ?? 100) < 35, 90_000, 'FR-3.1', 'Simulator', 'The battery did not run down.', 'Below 35 %', () => String(scene.truth.now(id)?.battery));
    if (!low) return;
    await scene.world.speed(3);
    let warnedWhileFlying: Record<string, boolean> = {};
    await scene.expect(
      async () => {
        const t = scene.truth.now(id)!;
        for (const p of [olga, fiona]) {
          const warned = await p.look<boolean>(`Boolean(document.querySelector('[data-testid^="drone-warning-"]'))`);
          if (warned && t.status === 'in_flight' && t.height > 1) warnedWhileFlying[p.name] = true;
        }
        return Object.keys(warnedWhileFlying).length === 2 || t.status === 'standby' || t.status === 'landing';
      },
      60_000,
      '6.6',
      'Simulator',
      'The drone did not come back with a low battery.',
      'Return or landing',
      () => String(scene.truth.now(id)?.status),
    );
    for (const p of [olga, fiona]) scene.check(Boolean(warnedWhileFlying[p.name]), '6.6, FR-3.2', p, 'Nobody is warned that the drone must land soon.', 'A battery warning while it still flies', `None; battery ${scene.truth.now(id)?.battery} %, ${scene.truth.now(id)?.status}`);
    warnedWhileFlying = {};
    await scene.world.speed(1);
  });
});
