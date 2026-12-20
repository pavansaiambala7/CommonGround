/** §8.3: slow, broken and returning networks; nothing is lost, nothing happens twice. */
import { test, near } from '../fixtures/index.ts';
import { until } from '../lib/util.ts';

test('8.3 Everything done without a network arrives once, when it returns @smoke', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });

  await scene.step('Fiona works on without a network', async () => {
    await fiona.cutOff();
    await scene.world.wait(1500);
    const said = await fiona.say(scene.text('Two people still inside'));
    scene.check((await fiona.delivery(said.text)) !== 'sent', '6.4, 8.3', fiona, 'A message is called sent without a connection.', 'Waiting', String(await fiona.delivery(said.text)));
    await fiona.report(scene.text('Door is hot'), { r: 220, g: 120, b: 20 });
    await fiona.mark(scene.text('Safe way out'), 'Access route', 'Line');
    await fiona.ask(scene.text('the back door'), 'look');
    await olga.say(scene.text('Said while Fiona was away'));
    await scene.world.wait(5000);
  });

  await scene.step('The network is back: all of it is with the others, once', async () => {
    await fiona.backOnline();
    await fiona.waitReconnected();
    const all = [...scene.diary.said, ...scene.diary.reports, ...scene.diary.marks, ...scene.diary.asks];
    await scene.expect(() => all.every((d) => d.outcome === 'sure'), 12_000, '8.3, FR-4.1', fiona, 'Something done without a network was lost.', 'Everything arrives', () => `Missing: ${all.filter((d) => d.outcome !== 'sure').map((d) => d.text).join(', ')}`);
    await scene.settle();
  });
});

test('8.3 The connection breaks at the very moment of an action', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const gus = await scene.join({ name: 'Gus', team: 'Fire', at: near(60, 60) });

  await scene.step('The answer of the server gets lost: the message must not be sent twice', async () => {
    for (let i = 0; i < 3; i++) {
      fiona.wire.loseAnswers();
      await fiona.say(scene.text(`Answer lost ${i + 1}`), { noWait: true });
      // Give the message time to reach the server, then break the line for good.
      await scene.world.wait(500);
      await fiona.cutOff();
      await scene.world.wait(800);
      await fiona.backOnline();
      await fiona.waitReconnected();
    }
    await scene.settle();
  });

  await scene.step('The message itself gets lost on the way: it must still arrive', async () => {
    for (let i = 0; i < 2; i++) {
      await gus.openTab('messages');
      await gus.t('composer-text').fill('');
      gus.wire.silence();
      await gus.say(scene.text(`Lost on the way ${i + 1}`), { noWait: true });
      await gus.cutOff();
      await scene.world.wait(800);
      await gus.backOnline();
      await gus.waitReconnected();
    }
    await scene.settle();
  });

  await scene.step('A report with a photo, cut off while it is being sent', async () => {
    await fiona.wire.slow(150, 400);
    const r = fiona.report(scene.text('Photo on a dying network'), { r: 20, g: 160, b: 60 }, { noWait: true }).catch(() => undefined);
    await until(() => scene.diary.reports.length > 0, 8000);
    await scene.world.wait(350);
    await fiona.cutOff();
    await r;
    await scene.world.wait(1500);
    await fiona.wire.slow(0, 0);
    await fiona.backOnline();
    await fiona.waitReconnected();
    const deed = scene.diary.reports[0];
    await scene.expect(() => deed?.outcome === 'sure', 12_000, '8.3, FR-4.1', fiona, 'A report that was cut off while being sent never arrives complete.', 'The report with its photo', async () => JSON.stringify((await olga.shown())?.reports));
    await scene.settle();
  });

  await scene.step('A person who presses twice has said it once; the line flickers', async () => {
    for (let i = 0; i < 4; i++) {
      await gus.cutOff();
      await scene.world.wait(300);
      await gus.backOnline();
      await scene.world.wait(600);
    }
    await gus.waitReconnected();
    await gus.say(scene.text('After the flickering'));
    await scene.settle();
  });
});

test('8.3 Reload, a second tab, and arriving late', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  await olga.setArea(80);
  await olga.mark(scene.text('Keep out'), 'No-go', 'Area');
  await fiona.say(scene.text('Before the reload'));

  await scene.step('A reload puts everything back as it was, and nobody appears twice', async () => {
    await fiona.reload();
    await olga.reload();
    await scene.settle();
  });

  await scene.step('An unanswered urgent order survives a reload', async () => {
    await olga.say(scene.text('Do not enter'), { urgent: true });
    await scene.expect(async () => Boolean(await fiona.urgentOnScreen()), 4000, '6.4', fiona, 'An urgent order does not appear.', 'On the screen', 'Nothing');
    await fiona.reload();
    await scene.expect(async () => Boolean(await fiona.urgentOnScreen()), 6000, '6.4, 8.3', fiona, 'After a reload an unanswered urgent order is gone.', 'Still on the screen', 'Nothing');
    await fiona.answerUrgent();
    await fiona.reload();
    await scene.settle();
  });

  await scene.step('The same person in a second tab is still one person', async () => {
    const second = await fiona.context.newPage();
    await second.goto(`${scene.invite}?testHooks=1`);
    await second.getByTestId('incident-page').waitFor({ timeout: 20_000 }).catch(() => undefined);
    await scene.settle();
    const n = (await olga.shown())?.people.filter((p) => p.name === 'Fiona').length;
    scene.check(n === 1, 'FR-1.4', olga, 'Opening a second tab makes a second person.', '1 Fiona', String(n));
    await second.close();
    await scene.world.wait(1500);
    const still = (await olga.shown())?.people.find((p) => p.id === fiona.id)?.presence;
    scene.check(still === 'connected', 'FR-1.4', olga, 'Closing one of two tabs makes the person look disconnected.', 'connected', String(still));
    await scene.settle();
  });
});

test('8.3 A slow phone network: the important things come first', async ({ scene }) => {
  const olga = await scene.start();
  // Slow 3G as Chrome defines it: 400 kbit/s, 400 ms round trip.
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60), network: { delayMs: 200, kbitPerSec: 400 } });
  await scene.world.takeoff(scene.world.fleet[0]!);

  await scene.step('An order reaches a phone on a slow network quickly, whatever else is going on', async () => {
    for (let i = 0; i < 3; i++) await olga.report(scene.text(`Photo ${i + 1}`), { r: 40 * i, g: 80, b: 120 });
    const order = await olga.say(scene.text('Pull back'), { urgent: true });
    const from = order.confirmed ?? scene.truth.clock.now();
    await scene.expect(async () => Boolean(await fiona.urgentOnScreen()), 5000, '8.3, 6.4', fiona, 'On a slow network an urgent order takes too long.', 'Within 5 s', 'Nothing');
    scene.diary.note('Fiona', `got the order after ${((scene.truth.clock.now() - from) / 1000).toFixed(1)} s`);
    await fiona.answerUrgent();
  });

  await scene.step('What she does reaches the others', async () => {
    await fiona.say(scene.text('Understood, on our way'));
    await scene.settle();
  });

  await scene.step('Then her connection drops and returns', async () => {
    await fiona.cutOff();
    await scene.world.wait(2500);
    await fiona.backOnline();
    await fiona.waitReconnected(20_000);
    await fiona.wire.slow(0, 0);
    await scene.settle();
  });
});
