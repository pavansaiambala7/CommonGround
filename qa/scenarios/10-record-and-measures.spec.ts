/** §6.8 and §8.5: looking back. §10: the measures. */
import { test, near } from '../fixtures/index.ts';
import { fetchRecord } from '../oracles/record.ts';
import { API, UI } from '../lib/config.ts';
import type { LatLng } from '../lib/types.ts';
import { distance, sleep } from '../lib/util.ts';

/** Slow 4G as Chrome and Lighthouse define it: 1.6 Mbit/s, 150 ms round trip. */
const PHONE_NETWORK = { delayMs: 75, kbitPerSec: 1600 };

test('6.8 One week later: the record answers who knew what, and when @smoke', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const pia = await scene.join({ name: 'Pia', team: 'Paramedics', at: near(60, 30) });
  const said: Record<string, string> = {};

  await scene.step('What happened', async () => {
    await scene.world.takeoff(scene.world.fleet[0]!);
    await scene.world.wait(1200);
    said.person = (await fiona.report(scene.text('Person on the roof'), { r: 200, g: 180, b: 30 })).text;
    await scene.world.wait(1200);
    said.order = (await olga.say(scene.text('Pull back, tank is failing'), { urgent: true })).text;
    await fiona.answerUrgent();
    await pia.answerUrgent();
    await scene.world.wait(1200);
    said.tank = (await fiona.mark(scene.text('Tank failed here'), 'Danger', 'Spot')).text;
    await pia.moveTo(near(10, 70));
    await scene.world.wait(1500);
    said.done = (await pia.say(scene.text('We have the person'))).text;
    await pia.leave();
    await scene.settle();
    await olga.endIncident();
  });

  await scene.step('The reviewer opens the record', async () => {
    await olga.attempt('FR-5.2', 'open the closed record', async () => {
      await olga.page.goto(`${UI}/review/${scene.review}`);
      await olga.t('review-timeline').waitFor();
      await olga.see(async () => (await olga.page.locator('[data-testid=review-timeline] [data-seq]').count()) > 5, 'the events');
    });
    const ok = await olga.t('integrity').getAttribute('data-ok');
    scene.check(ok === 'true', '8.5, FR-5.3', olga, 'The record page does not confirm that the record is unchanged.', 'true', String(ok));
    const rec = await fetchRecord(scene.review);
    if (!rec) return;
    const rows = (await olga.look<{ seq: number; type: string; text: string }[]>(`[...document.querySelectorAll('[data-testid=review-timeline] [data-seq]')].map(e => ({ seq: Number(e.dataset.seq), type: e.dataset.type, text: e.innerText }))`)) ?? [];
    scene.check(rows.every((r, i) => i === 0 || r.seq > rows[i - 1]!.seq), '6.8, 8.5', olga, 'The timeline is not in the order in which things happened.', 'Rising event numbers', rows.map((r) => r.seq).join(', ').slice(0, 200));
    const must = /^(incident\.|participant\.(joined|left|disconnected)|annotation\.|report\.created|message\.sent|request\.|owner\.|sim\.event)/;
    const missing = rec.events.filter((e) => must.test(e.type) && !rows.some((r) => r.seq === e.seq));
    scene.check(missing.length === 0, 'FR-5.2', olga, 'Things that are in the record are not on its page.', 'All of them', missing.map((e) => `${e.seq} ${e.type}`).join(', '));
    const at = (t: string): number => rows.findIndex((r) => r.text.includes(t));
    for (const [k, t] of Object.entries(said)) scene.check(at(t) >= 0, 'FR-5.2, 6.8', olga, `The timeline does not show “${k}”.`, t, 'Not there');
    scene.check(at(said.person!) < at(said.order!) && at(said.order!) < at(said.tank!), '6.8', olga, 'The record cannot settle whether the order came before the tank failed.', 'Person, order, tank', [at(said.person!), at(said.order!), at(said.tank!)].join(', '));
    const body = (await olga.t('review-page').innerText()).replace(/\s+/g, ' ');
    for (const n of ['Olga', 'Fiona', 'Pia']) scene.check(body.includes(n), 'FR-5.2', olga, 'Somebody who took part is missing in the record.', n, 'Not there');
    scene.check(/started/i.test(await olga.t('review-period').innerText()) && /ended/i.test(await olga.t('review-period').innerText()), 'FR-5.2', olga, 'The record does not say when the incident started and ended.', 'Both', await olga.t('review-period').innerText());
  });

  await scene.step('The trainer goes back to an earlier moment and sees only what was known then', async () => {
    const rec = await fetchRecord(scene.review);
    const orderAt = rec?.events.find((e) => e.data['body'] === said.order)?.serverTs;
    const tankAt = rec?.events.find((e) => e.data['label'] === said.tank)?.serverTs;
    if (!orderAt || !tankAt) return;
    const go = async (t: number): Promise<string> => {
      await olga.page.evaluate((v) => {
        const s = document.querySelector<HTMLInputElement>('[data-testid=review-slider]')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(s, String(v));
        s.dispatchEvent(new Event('input', { bubbles: true }));
        s.dispatchEvent(new Event('change', { bubbles: true }));
      }, t);
      await sleep(700);
      return (await olga.t('summary').innerText()).replace(/\s+/g, ' ');
    };
    const between = await go(Math.round((orderAt + tankAt) / 2));
    scene.check(between.includes(said.order!), '6.8', olga, 'Going back in time does not show what was already known.', said.order!, between.slice(0, 300));
    scene.check(!between.includes(said.tank!), '6.8', olga, 'Going back in time shows something that was not known yet.', `Without “${said.tank}”`, between.slice(0, 300));
    const before = await go(orderAt - 600);
    scene.check(before.includes(said.person!) && !before.includes(said.order!), '6.8', olga, 'Going back to before the order does not show the situation of that moment.', `With “${said.person}”, without “${said.order}”`, before.slice(0, 300));
    const end = await go(Number.MAX_SAFE_INTEGER);
    scene.check(end.includes(said.tank!), '6.8', olga, 'Going forward to the end does not bring everything back.', said.tank!, end.slice(0, 300));
  });

  await scene.step('Finding the one moment that matters', async () => {
    await olga.t('review-search').fill('roof');
    await scene.expect(
      async () => {
        const t = (await olga.look<string[]>(`[...document.querySelectorAll('[data-testid=review-timeline] [data-seq]')].filter(e => e.getClientRects().length).map(e => e.innerText)`)) ?? [];
        return t.length > 0 && t.length < 6 && t.some((x) => x.includes(said.person!));
      },
      4000,
      '6.8',
      olga,
      'Searching the record does not lead to the moment.',
      'Only the events about the roof',
      () => olga.t('review-timeline').innerText(),
    );
  });

  await scene.step('Nobody can change the closed record', async () => {
    const was = JSON.stringify(await fetchRecord(scene.review));
    for (const [m, path] of [['POST', ''], ['PUT', ''], ['PATCH', ''], ['DELETE', ''], ['DELETE', '/events/3'], ['PUT', '/record.jsonl'], ['POST', '/events']] as const) {
      const r = await fetch(`${API}/review/${scene.review}${path}`, { method: m, headers: { 'content-type': 'application/json' }, ...(m === 'DELETE' ? {} : { body: '{"events":[]}' }) });
      scene.check(r.status >= 400, 'FR-5.3, 8.5', 'Somebody with the link of the record', 'The closed record accepts a change.', 'Refused', `${m} ${path || '/'}: ${r.status}`);
    }
    const end = await fetch(`${API}/incidents/end`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reviewToken: scene.review }) });
    scene.diary.note('Somebody', `tries to end the incident again and gets ${end.status}`);
    scene.check(JSON.stringify(await fetchRecord(scene.review)) === was, 'FR-5.3, 8.5', 'The closed record', 'The closed record has changed.', 'The same as before', 'Something is different');
    const editable = await olga.look<number>(`document.querySelectorAll('[data-testid=review-page] [contenteditable=true], [data-testid=review-page] textarea').length`);
    scene.check(editable === 0, 'FR-5.3', olga, 'The page of the record offers something to write in.', 'Nothing', String(editable));
  });
});

test('10 From the link to the live incident on a slow phone network @smoke', async ({ scene }) => {
  await scene.start();
  await scene.world.takeoff(scene.world.fleet[0]!);
  const fiona = scene.person({ name: 'Fiona', team: 'Fire', role: 'field', at: near(0, 60), network: PHONE_NETWORK });
  scene.joining = true;
  await fiona.openBrowser();
  scene.persons.push(fiona);
  const t0 = Date.now();
  let form = 0;
  await fiona.attempt('FR-1.3, 10', 'get from the link to the live incident on a slow phone network', async () => {
    await fiona.goto(scene.invite);
    await fiona.t('join-name').waitFor({ timeout: 30_000 });
    form = Date.now() - t0;
    await fiona.t('join-name').fill('Fiona');
    await fiona.t('join-team').fill('Fire');
    const from = scene.truth.clock.now();
    await fiona.press(fiona.t('join-submit'));
    await fiona.see(async () => Boolean((await fiona.shown())?.drones.some((d) => d.drawn && d.freshness === 'live')), 'a live drone on the map', 30_000);
    fiona.id = (await fiona.shown())!.me;
    fiona.enter(from);
  });
  const live = Date.now() - t0;
  scene.joining = false;
  scene.diary.note('Stopwatch', `join form after ${(form / 1000).toFixed(1)} s, live map after ${(live / 1000).toFixed(1)} s`);
  // "In seconds" (G1). Ten seconds is where people give up waiting; a machine doing the typing needs no time itself.
  scene.check(live <= 10_000, '10, G1', fiona, 'It takes too long from the link to the live incident on a phone network.', 'At most 10 s', `${(live / 1000).toFixed(1)} s`);
  await fiona.watchDrone(scene.world.fleet[0]!);
  const t1 = Date.now();
  await fiona.playVideo();
  await scene.expect(async () => (await fiona.shown())?.video?.freshness === 'live', 15_000, '10, FR-2.3', fiona, 'The live video does not start on a phone network.', 'Within 15 s of pressing play', async () => JSON.stringify((await fiona.shown())?.video));
  scene.diary.note('Stopwatch', `video live ${((Date.now() - t1) / 1000).toFixed(1)} s after pressing play`);
  await fiona.wire.slow(0, 0);
  await scene.settle();
});

test('10 The record alone is enough to tell the story again', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const id = scene.world.fleet[0]!;
  await scene.world.takeoff(id);
  for (let i = 1; i <= 3; i++) {
    await fiona.moveTo(near(i * 25, 60 + i * 10));
    await fiona.say(scene.text(`At post ${i}`));
    await scene.world.wait(3500);
  }
  await olga.mark(scene.text('Meeting point'), 'Staging point', 'Spot');
  await fiona.cutOff();
  await scene.world.wait(5000);
  await fiona.backOnline();
  await fiona.waitReconnected();
  await scene.settle();

  // Only the record is used below; the diary and the simulator say whether the story is true.
  const rec = await scene.finish();
  if (!rec) return;
  for (let i = 1; i <= 3; i++) {
    const m = rec.events.find((e) => String(e.data['body'] ?? '').startsWith(`At post ${i}`));
    if (!m) continue;
    const here = rec.events.filter((e) => e.type === 'participant.location' && e.data['participantId'] === fiona.id && e.serverTs <= m.serverTs + 6000).at(-1)?.data['position'] as LatLng | undefined;
    const real = near(i * 25, 60 + i * 10);
    scene.check(Boolean(here && distance(here, real) < 30), '10, FR-5.2', 'The closed record', 'The record cannot tell where somebody was when they said something.', `Near post ${i}`, here ? `${Math.round(distance(here, real))} m away` : 'No position');
  }
  const flown = rec.events.filter((e) => e.type === 'drone.sample' && e.data['deviceId'] === id);
  const mid = flown[Math.floor(flown.length / 2)];
  scene.check(flown.length >= 10 && Boolean(mid), '10, FR-5.2', 'The closed record', 'The record does not have the flight of the drone.', 'At least 10 samples', String(flown.length));
  const gone = rec.events.find((e) => e.type === 'participant.disconnected' && e.data['participantId'] === fiona.id);
  const back = rec.events.find((e) => e.type === 'participant.connected' && e.data['participantId'] === fiona.id && e.seq > (gone?.seq ?? Infinity));
  const cut = fiona.fact.cuts[0]!;
  const real = (cut.to ?? 0) - cut.from;
  const told = (back?.serverTs ?? 0) - (gone?.serverTs ?? 0);
  // The page may need a few seconds to find its way back after the network has returned.
  scene.check(Boolean(gone && back) && told >= real - 1500 && told <= real + 12_000, '10, FR-5.2', 'The closed record', 'The record cannot tell how long somebody was cut off.', `About ${(real / 1000).toFixed(0)} s`, gone && back ? `${(told / 1000).toFixed(0)} s` : 'Not there');
});
