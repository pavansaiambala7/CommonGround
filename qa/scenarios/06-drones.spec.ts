import { test, near, type Person } from '../fixtures/index.ts';
import { FRESHNESS_THRESHOLDS as T, IMPROVE_AFTER_MS } from '../../protocol/src/freshness.ts';
import { says } from '../oracles/telemetry.ts';

const reading = (p: Person, key: string): Promise<{ value: string; fresh: string } | null | undefined> =>
  p.look(`(() => { const e = document.querySelector('[data-testid="reading-${key}"]'); return e ? { value: e.querySelector('.reading-value')?.innerText ?? '', fresh: e.dataset.freshness } : null; })()`);

test('FR-3.3 Drones report fields nobody knew before, and stop reporting others', async ({ scene }) => {
  const olga = await scene.start();
  const id = scene.world.fleet[1]!;
  await olga.watchDrone(id);

  await scene.step('New fields appear with a name, a value and a label, without anybody changing the product', async () => {
    // Really new, also when the same seed ran before: the server remembers the last values of every field.
    const suffix = Date.now().toString(36);
    const extra = [`battery.cell_${suffix}`, `payload.gas_${suffix}`];
    await scene.world.fields({ extra });
    for (const key of extra) {
      await scene.expect(async () => Boolean(await reading(olga, key)), 6000, 'FR-3.3', olga, 'A field the drone reports is not shown.', key, 'Not there');
      const r = await reading(olga, key);
      const [a, ...rest] = key.split('.') as [string, ...string[]];
      const t = scene.truth.clock.now();
      const real = scene.truth.reported(id, a, t - 4000, t).map((x) => (x.payload as Record<string, unknown>)[rest.join('.')]);
      // Nothing to compare when our own copy has no such topic (a new group of fields).
      if (r && real.some((x) => x !== undefined)) scene.check(real.some((x) => says(r.value, x) !== false), 'FR-3.3, FR-3.2', olga, 'A new field is shown with a wrong value.', real.join(', '), r.value);
      // A better label has to hold for 1 s (CONTRACT, freshness.ts), so a group of fields that was silent before may need that.
      await scene.expect(async () => (await reading(olga, key))?.fresh === 'live', IMPROVE_AFTER_MS + T.telemetry.everyMs + 500, 'FR-3.3, 8.1', olga, 'A new field that arrives every second is not shown as live.', 'live', async () => String((await reading(olga, key))?.fresh));
    }
  });

  await scene.step('A field the drone stops reporting does not keep its last value as if it were live', async () => {
    await scene.world.fields({ drop: ['battery.temperature', 'global_position.position.gps_satellites'] });
    scene.dropField('battery.temperature');
    scene.dropField('global_position.position.gps_satellites');
    await scene.world.wait(7500);
    const r = await reading(olga, 'battery.temperature');
    scene.check(!r || ['unavailable', 'stale'].includes(r.fresh), 'FR-3.3, 8.1', olga, 'A field that is no longer reported still looks current.', 'Gone, unavailable or stale', JSON.stringify(r));
    const other = await reading(olga, 'battery.percent');
    scene.check(other?.fresh === 'live', 'FR-3.3', olga, 'When one field disappears, others of the same drone suffer.', 'Battery live', JSON.stringify(other));
    await scene.world.fields({});
    await scene.world.wait(1000);
    scene.fieldsBack();
    await scene.expect(async () => (await reading(olga, 'battery.temperature'))?.fresh === 'live', 5000, 'FR-3.3', olga, 'A field that is reported again does not come back.', 'Live', async () => JSON.stringify(await reading(olga, 'battery.temperature')));
  });
});

test('FR-3.1 A drone is added during the incident, brought in, and disappears', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const name = `Scout ${scene.rng.code()}`;
  const id = await scene.world.addDrone(name);

  const inside = await scene.step('The owner brings the new drone in; everybody sees it', async () => {
    await scene.world.wait(1500);
    scene.check(!(await fiona.shown())?.drones.some((d) => d.id === id && d.attached), 'FR-1.6, 8.4', fiona, 'A drone that nobody brought into the incident can be seen in it.', 'Not there', id);
    await olga.attempt('FR-3.1', `bring ${name} into the incident`, async () => {
      await olga.openTab('drones');
      await olga.press(olga.t(`drone-add-${id}`));
      await olga.see(async () => Boolean((await olga.shown())?.drones.some((d) => d.id === id && d.attached)), 'the new drone');
    });
    await scene.settle();
    const d = (await fiona.shown())?.drones.find((x) => x.id === id);
    scene.check(Boolean(d?.attached && d.drawn && d.name === name && d.freshness === 'live'), 'FR-3.1, FR-2.3', fiona, 'A drone that was brought in is not on the map of the others.', `${name}, live, on the map`, JSON.stringify(d));
    await olga.watchDrone(id);
    await scene.world.wait(2000);
  });

  if (inside)
    await scene.step('The drone is gone: nobody sees it as if it were still there', async () => {
      await scene.world.removeDrone(id);
      for (const p of [olga, fiona])
        await scene.expect(
          async () => {
            const d = (await p.shown())?.drones.find((x) => x.id === id);
            return !d || !d.attached || d.freshness === 'unavailable';
          },
          4000,
          '8.1, FR-3.1',
          p,
          'A drone that was removed still looks as if it were there.',
          'Gone or unavailable',
          async () => JSON.stringify((await p.shown())?.drones.find((x) => x.id === id)),
        );
      await scene.settle();
      const offered = await olga.look<boolean>(`Boolean(document.querySelector('[data-testid="drone-add-${id}"]'))`);
      scene.check(!offered, 'FR-3.1, 8.1', olga, 'A drone that no longer exists is still offered.', 'Not offered', `A button to bring in ${name}`);
    });
});
