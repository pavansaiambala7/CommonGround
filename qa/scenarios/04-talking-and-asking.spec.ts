import { test, near, type Person } from '../fixtures/index.ts';

/** What the sender sees under a message: the status line and the list of who got it. */
async function statusOf(p: Person, text: string): Promise<string> {
  await p.openTab('messages');
  const card = p.page.locator('[data-testid^="message-"][data-mine=true]').filter({ hasText: text });
  // The list may be in the page but folded away: what counts is whether somebody can read it.
  if (!(await card.getByTestId('receipts').isVisible())) await p.press(card.getByTestId('message-status')).catch(() => undefined);
  return (await card.innerText().catch(() => '')).replace(/\s+/g, ' ');
}

test('6.4 One to everyone: pull back, and who has received it @smoke', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const pavel = await scene.join({ name: 'Pavel', team: 'Police', at: near(60, 60) });
  const order = { text: '' };

  await scene.step('Fiona has a list open on her phone; Pavel is about to share something', async () => {
    await fiona.openTab('people');
    await pavel.press(pavel.t('share-report'));
  });

  await scene.step('The order covers everything on both phones, at once', async () => {
    const at = Date.now();
    order.text = (await olga.say(scene.text('All crews pull back to the east gate'), { urgent: true })).text;
    for (const p of [fiona, pavel])
      await scene.expect(async () => Boolean(await p.urgentOnScreen()), Math.max(0, 3000 - (Date.now() - at)), '6.4', p, 'An urgent order does not appear at once.', 'Within 3 s', 'Nothing yet');
    // Both leave it on the screen for a while: the rules look at it many times (on top, readable, can be pressed).
    await scene.world.wait(5000);
    const s = await statusOf(olga, order.text);
    scene.check(/0 of 2/.test(s), '6.4', olga, 'The commander cannot see that nobody has answered yet.', '0 of 2', s.slice(0, 200));
  });

  await scene.step('One answers: the commander sees who did and who did not', async () => {
    await fiona.acknowledge();
    await scene.expect(async () => /1 of 2/.test(await statusOf(olga, order.text)), 4000, '6.4', olga, 'The commander does not see that one of two has answered.', '1 of 2', () => statusOf(olga, order.text));
    const s = await statusOf(olga, order.text);
    const about = (n: string): string => new RegExp(`${n}([^.]*?)(?=Fiona|Pavel|$)`).exec(s.slice(s.indexOf(order.text) + order.text.length))?.[1] ?? '';
    scene.check(/acknowledged/i.test(about('Fiona')) && !/acknowledged/i.test(about('Pavel')), '6.4', olga, 'The commander cannot tell who has answered and who has not.', 'Fiona acknowledged, Pavel not', s.slice(0, 300));
    await pavel.acknowledge();
    await scene.expect(async () => /2 of 2/.test(await statusOf(olga, order.text)), 4000, '6.4', olga, 'The commander does not see that everybody has answered.', '2 of 2', () => statusOf(olga, order.text));
  });
  await scene.settle();
});

test('6.4 One to one, one to a group: private stays private', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const frank = await scene.join({ name: 'Frank', team: 'Fire', at: near(40, 60) });
  const pavel = await scene.join({ name: 'Pavel', team: 'Police', role: 'remote' });

  await scene.step('The pilot asks one crew leader; the crew talks among itself', async () => {
    await olga.say(scene.text('Shall I move the drone closer'), { to: fiona });
    await fiona.say(scene.text('Yes please, ten metres'), { to: olga });
    await pavel.say(scene.text('Only people near the tanks'), { to: 't:Fire' });
    await fiona.say(scene.text('Hose two is down'), { to: 't:Fire' });
    await frank.say(scene.text('Everyone can read this'));
    await scene.settle();
  });

  await scene.step('An urgent order to one team does not cover the screens of the others', async () => {
    await pavel.say(scene.text('Fire team, leave the north side'), { to: 't:Fire', urgent: true });
    await scene.settle();
    await fiona.answerUrgent();
    await frank.answerUrgent();
    await scene.settle();
  });

  await scene.step('Somebody who joins the team later does not get its old messages', async () => {
    await scene.join({ name: 'Felix', team: 'Fire', at: near(-40, 60) });
    await scene.settle();
  });
});

test('6.4 Did it land? One crew is in a dead spot', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const gus = await scene.join({ name: 'Gus', team: 'Fire', at: near(60, 60) });
  const m = { text: '' };

  await scene.step('Gus cannot be reached: the sender sees that he has not got the message', async () => {
    await gus.deadSpot();
    m.text = (await olga.say(scene.text('Leave the north side now'), { urgent: true })).text;
    await fiona.answerUrgent();
    await scene.world.wait(4000);
    const s = await statusOf(olga, m.text);
    const gusPart = /Gus (.*)$/.exec(s)?.[1] ?? '';
    scene.check(/1 of 2/.test(s) && /not/i.test(gusPart) && !/acknowledged \d/i.test(gusPart), '6.4', olga, 'The sender cannot see that one crew did not get the order.', '1 of 2; Gus has not received it', s.slice(-200));
  });

  await scene.step('He has a signal again: the order arrives, he answers, the sender sees it', async () => {
    await gus.backOnline();
    await gus.waitReconnected();
    await scene.expect(async () => Boolean(await gus.urgentOnScreen()), 8000, '6.4, 8.3', gus, 'An urgent order that was sent while somebody had no signal never reaches them.', 'The order on the screen', 'Nothing');
    await gus.answerUrgent();
    await scene.expect(async () => /2 of 2/.test(await statusOf(olga, m.text)), 5000, '6.4', olga, 'The sender does not see that the order has landed after all.', '2 of 2', () => statusOf(olga, m.text));
  });

  await scene.step('Two orders at once: each has to be answered', async () => {
    await olga.say(scene.text('Order one'), { urgent: true });
    await olga.say(scene.text('Order two'), { urgent: true });
    await scene.settle();
    await fiona.answerUrgent();
    await gus.answerUrgent();
    await scene.settle();
    const left = scene.diary.said.filter((x) => x.urgent && x.recipients.includes(gus.id) && !x.acks.some((a) => a.by === gus.id));
    scene.check(left.length === 0, '6.4', gus, 'One of two urgent orders was never shown for an answer.', 'Both', left.map((x) => x.text).join(', '));
  });
});

test('6.5 Asking the drone team: look, stay, show', async ({ scene }) => {
  const olga = await scene.start();
  const ewa = await scene.join({ name: 'Ewa', team: 'Fire', at: near(60, 40) });
  const pia = await scene.join({ name: 'Pia', team: 'Paramedics', at: near(-40, 70) });

  await scene.step('“Can you look behind building C?” reaches the pilot with the exact place', async () => {
    const a = await ewa.ask(scene.text('behind building C'), 'look');
    await olga.openTab('drones');
    const card = olga.page.locator('[data-testid^="request-"][data-status]').filter({ hasText: a.text });
    await scene.expect(async () => (await card.count()) > 0, 3000, '6.5', olga, 'A request to the drone team does not reach the pilot.', 'Within 3 s', 'Not there');
    const s = (await card.innerText().catch(() => '')).replace(/\s+/g, ' ');
    scene.check(s.includes('Ewa'), '6.5, FR-4.4', olga, 'The request does not say who asks.', 'Ewa', s.slice(0, 200));
    await olga.answerAsk(a, false);
    await scene.settle();
    await olga.answerAsk(a, true);
    await scene.settle();
  });

  await scene.step('“Stay on us” and “show me the person again”, at the same time', async () => {
    const stay = await ewa.ask(scene.text('stay on us at the east side'), 'stay');
    const show = await pia.ask(scene.text('the person on the roof'), 'show');
    await scene.settle();
    await olga.answerAsk(show, false);
    await scene.settle();
    await olga.answerAsk(stay, false);
    await olga.answerAsk(show, true);
    await scene.settle();
  });
});
