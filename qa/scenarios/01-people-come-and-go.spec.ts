import { test, near, Person } from '../fixtures/index.ts';
import { inviteUrl } from '../fixtures/participants.ts';
import { UI } from '../lib/config.ts';
import { http, type Started } from '../lib/api.ts';

test('6.7 Bringing in the gas company: from the cockpit to a stranger on a phone', async ({ scene }) => {
  const name = scene.text('Gas smell at gate');
  const owner = scene.person({ name: 'Olga', team: 'Drone team', role: 'remote' });
  await owner.openBrowser();
  scene.persons.push(owner);
  let answer: Started | undefined;
  owner.page.on('response', (r) => {
    if (r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/incidents') void r.json().then((j: Started) => (answer = j)).catch(() => undefined);
  });

  let link = '';
  // Loading the cockpit with its 3D map is not part of the product under test; wait until it reacts.
  await owner.goto(`${UI}/`);
  await owner.t('start-incident').click({ trial: true, timeout: 60_000 });
  const started = await scene.step('The operator starts an incident in the cockpit and gets a link', () =>
    owner.attempt('FR-1.1, FR-1.2', 'start an incident in the cockpit', async () => {
      await owner.press(owner.t('start-incident'));
      await owner.t('incident-name-input').fill(name);
      await owner.t('owner-name-input').fill('Olga');
      const before = scene.truth.clock.now();
      await owner.press(owner.t('start-incident-submit'));
      link = await owner.t('invite-link').inputValue();
      await owner.see(() => Boolean(answer), 'the incident being started');
      const at = scene.truth.clock.now();
      scene.diary.incident = { id: answer!.incidentId, name, startedAt: at, startedBefore: before, reviewToken: answer!.reviewToken, inviteToken: answer!.inviteToken };
      owner.id = answer!.session.participantId;
      scene.diary.owners.push({ id: owner.id, at });
      scene.invite = link.split('?')[0]!;
      scene.review = answer!.reviewToken;
      await owner.press(owner.t('open-incident'));
      await owner.t('incident-page').waitFor();
      await owner.see(async () => (await owner.shown())?.link === 'connected', 'the live incident');
      owner.enter(before);
      scene.watch.start();
    }),
  );
  if (!started) return;

  await scene.step('The link can be passed on through any channel and cannot be guessed', async () => {
    const u = new URL(link);
    scene.check(/^https?:$/.test(u.protocol) && !/\s/.test(link), 'FR-1.2', owner, 'The invitation is not a plain web link.', 'One link that fits in a text message', link);
    const secret = u.pathname.split('/').pop() ?? '';
    // 22 characters of a 64 letter alphabet are 128 bits: the usual size of a secret nobody can guess.
    scene.check(/^[A-Za-z0-9_-]{22,}$/.test(secret) && !link.includes(owner.id), '8.4, FR-1.2', owner, 'The secret in the link is too short.', 'At least 128 random bits', secret);
    const again = await owner.invite();
    scene.check(again.includes(scene.diary.incident!.inviteToken), 'FR-1.2', owner, 'The link inside the incident is another one than the first.', link, again);
  });

  await scene.step('The gas company has never heard of this product and joins on a phone', async () => {
    const gas = await scene.join({ name: 'Gita', team: 'Gas company', at: near(30, 40) });
    await scene.settle();
    const s = await gas.shown();
    scene.check((s?.drones.length ?? 0) === 4, 'FR-1.3, FR-2.3', gas, 'A newcomer does not see the drones at once.', '4 drones', String(s?.drones.length));
    const asked = gas.dialogs;
    scene.check(asked.length === 0, 'FR-1.3', gas, 'A newcomer has to click away questions first.', 'No pop-ups', asked.join('; '));
    await gas.say(scene.text('Valve is behind the pump house'));
    await scene.settle();
  });

  await scene.step('The fire is out: the one who started it closes it and can open the record', async () => {
    await owner.endIncident();
    await owner.attempt('FR-5.2', 'open the record after ending the incident', async () => {
      await owner.press(owner.t('open-review'));
      await owner.t('review-page').waitFor();
      await owner.see(async () => (await owner.t('review-page').innerText()).includes(name), 'the name of the incident in the record');
    });
  });
});

test('6.7 Shift change, leaving and coming back', async ({ scene }) => {
  const night = await scene.start({ name: 'Nadia' });
  const police = await scene.join({ name: 'Pavel', team: 'Police', at: near(-60, 80) });
  const day = await scene.join({ name: 'Dmitri', team: 'Fire', role: 'remote' });

  const line = { text: '' };
  await scene.step('The night commander has made decisions', async () => {
    line.text = (await night.mark(scene.text('Nobody past this line'), 'No-go', 'Line')).text;
    await night.say(scene.text('Keep the road closed'));
  });

  await scene.step('The police lead leaves the scene', async () => {
    await police.leave();
    await scene.expect(async () => (await night.shown())?.people.find((p) => p.id === police.id)?.presence === 'left', 3000, 'FR-1.4, 6.7', night, 'Nobody is told that the police lead has left.', 'Pavel: left', async () => String((await night.shown())?.people.find((p) => p.id === police.id)?.presence));
    const s = await night.shown();
    scene.check(!s?.people.find((p) => p.id === police.id)?.drawn, '6.7, 8.1', night, 'Somebody who left is still drawn on the map.', 'No marker', 'A marker');
    await night.openTab('messages');
    const open = await night.look<string[]>(`[...document.querySelectorAll('[data-testid=composer-to] option')].map(o => o.textContent)`);
    scene.check(!open?.some((o) => o.includes('Pavel')), '6.7', night, 'A message can still be addressed to somebody who has left.', 'Pavel not offered', (open ?? []).join(', '));
    await scene.settle();
  });

  await scene.step('They come back and are the same person', async () => {
    await police.rejoin();
    await scene.settle();
    const same = (await night.shown())?.people.filter((p) => p.name === 'Pavel');
    scene.check(same?.length === 1 && same[0]?.id === police.id, 'FR-1.4', night, 'Somebody who comes back is another person in the list.', 'One Pavel', `${same?.length}`);
  });

  await scene.step('The night commander hands over to the day commander; nothing is lost', async () => {
    await night.handOver(day);
    await scene.settle();
    const s = await day.shown();
    scene.check(Boolean(s?.annotations.some((a) => a.label === line.text && a.drawn)), '6.7', day, 'After the handover the no-go line is gone.', line.text, 'Not there');
    await night.press(night.t('open-menu'));
    scene.check((await night.t('end-incident').count()) === 0, 'FR-1.5, 6.7', night, 'Who handed over can still end the incident.', 'Only the new commander can', 'The button is there');
    await night.closeDialog();
  });

  await scene.step('The day commander runs it now and can end it', async () => {
    await day.setArea(90);
    await scene.settle();
    await day.endIncident();
  });
});

test('6.7 The hazmat lead arrives late and understands what is going on @smoke', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 70) });
  const t = { order: '', zone: '', report: '', later: '' };
  await scene.step('An hour of work in short', async () => {
    await olga.setArea(140);
    t.zone = (await olga.mark(scene.text('Solvent store'), 'Danger', 'Area')).text;
    t.report = (await fiona.report(scene.text('Cylinder venting behind C'), { r: 30, g: 90, b: 200 })).text;
    t.order = (await olga.say(scene.text('Stay upwind'), { urgent: true })).text;
    await fiona.answerUrgent();
    await scene.world.takeoff(scene.world.fleet[1]!);
  });

  await scene.step('The hazmat lead joins and nobody briefs them', async () => {
    const hazmat = await scene.join({ name: 'Hanna', team: 'Hazmat', at: near(-40, 90) });
    // The rules compare this screen with the diary: area, marks, reports and messages that were there before.
    await scene.settle();
    await hazmat.openTab('history');
    const said = (await hazmat.t('panel-history').innerText()).replace(/\s+/g, ' ');
    for (const [what, text] of [['the danger', t.zone], ['the report', t.report], ['the order', t.order]] as const)
      scene.check(said.includes(text), 'FR-5.1', hazmat, `The summary for a newcomer does not mention ${what}.`, text, said.slice(0, 300));
    scene.check(said.includes('Olga'), 'FR-5.1', hazmat, 'The summary does not say who runs the incident.', 'Olga', said.slice(0, 200));
    await hazmat.toMap();
    t.later = (await hazmat.say(scene.text('Hazmat is on scene'))).text;
    await scene.settle();
  });
});

test('FR-1.6 Two incidents at once stay apart', async ({ scene, browser }) => {
  const olga = await scene.start();
  const other = await http<Started>('POST', '/incidents', { name: 'Break-in at the data centre', ownerName: 'Zoe', drones: [scene.world.fleet[0]] });
  const zoe = new Person({ browser, ledger: scene.ledger, diary: scene.diary, truth: scene.truth, rng: scene.rng }, { name: 'Zoe', role: 'remote' });
  try {
    await zoe.openBrowser({ key: `lir.session.${other.body.inviteToken}`, value: { ...other.body.session, name: 'Zoe' } });
    await zoe.goto(inviteUrl(other.body.inviteToken));
    await zoe.t('incident-page').waitFor();
    const secret = scene.text('Code of the gate is 4711');
    await scene.step('Something is said and marked in the first incident', async () => {
      await olga.say(secret);
      await olga.mark(scene.text('Gate'), 'Marker', 'Spot');
      await scene.settle();
    });
    const s = await zoe.shown();
    const text = await zoe.page.locator('body').innerText();
    scene.check(s?.people.length === 1 && s.messages.length === 0 && s.annotations.length === 0 && !zoe.wire.heardText(secret) && !text.includes(secret), 'FR-1.6, 8.4', zoe, 'Something of another incident can be seen.', 'Only their own incident', JSON.stringify({ people: s?.people.map((p) => p.name), messages: s?.messages.length, marks: s?.annotations.length }));
    const d = s?.drones.filter((x) => x.attached).map((x) => x.id) ?? [];
    scene.check(d.length === 1 && d[0] === scene.world.fleet[0], 'FR-1.6, 8.4', zoe, 'Drones that were not given to this incident can be seen in it.', scene.world.fleet[0]!, d.join(', '));
    const foreign = [...zoe.wire.samples.keys()].map((k) => k.split('|')[0]!).filter((x) => x.startsWith('drone-') && x !== scene.world.fleet[0]);
    scene.check(foreign.length === 0, 'FR-1.6, 8.4', zoe, 'Telemetry of drones outside this incident is sent to the browser.', 'None', [...new Set(foreign)].join(', '));
  } finally {
    await zoe.close();
    await http('POST', '/incidents/end', { reviewToken: other.body.reviewToken });
  }
});
