import { test, near, type Person } from '../fixtures/index.ts';
import { areaOf } from '../oracles/geo.ts';
import { distance, fmt } from '../lib/util.ts';

test('6.2 Nobody past this line; the area grows; the old one no longer applies', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const pavel = await scene.join({ name: 'Pavel', team: 'Police', role: 'remote' });

  await scene.step('A line, an area and a staging point, drawn by three people on different devices', async () => {
    await olga.mark(scene.text('Nobody past the access road'), 'No-go', 'Line');
    await fiona.mark(scene.text('Tank about to fail'), 'Danger', 'Area');
    await pavel.mark(scene.text('Ambulances here'), 'Staging point', 'Spot');
    await scene.settle();
  });

  await scene.step('The fire spreads: the area grows, then is drawn again', async () => {
    const zone = await olga.mark(scene.text('Keep out'), 'No-go', 'Area');
    const before = (await pavel.shown())?.annotations.find((a) => a.label === zone.text)?.drawn;
    await olga.grow(zone);
    await scene.settle();
    const after = (await pavel.shown())?.annotations.find((a) => a.label === zone.text)?.drawn;
    if (before && after) scene.check(areaOf(after) > areaOf(before) * 1.05, '6.2, FR-2.4', pavel, 'The area was made bigger, but others still see the old size.', `More than ${Math.round(areaOf(before))} m²`, `${Math.round(areaOf(after))} m²`);
    await olga.redraw(zone, await olga.roomFor('Area'));
    await scene.settle();
    await fiona.openShape(zone).catch(() => undefined);
    const meta = (await fiona.t('annotation-meta').innerText().catch(() => '')) ?? '';
    scene.check(/olga/i.test(meta), '6.2, FR-4.4', fiona, 'The mark does not say who changed it.', 'Olga, with the time', meta || 'nothing');
    scene.check(/no longer|old|earlier|version 3|updated|changed/i.test(meta), '6.2', fiona, 'Nothing says that the earlier boundary no longer applies.', 'A note that it was updated', meta || 'nothing');
    await fiona.closeCard();
  });

  await scene.step('A mark that is wrong is taken away, for everybody', async () => {
    const wrong = await pavel.mark(scene.text('Wrong gate'), 'Marker', 'Spot');
    await scene.settle();
    await pavel.remove(wrong);
    await scene.settle();
  });
});

test('6.2 Pointing at the very spot where a colleague or a drone is', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 80) });
  const crowded = async (p: Person, what: string, at: { lat: number; lng: number }, label: string): Promise<void> => {
    await p.attempt('FR-4.3, 6.2', `mark the place where ${what} is`, async () => {
      await p.toMap();
      await p.press(p.t('mark-place'));
      await p.page.getByRole('dialog').getByRole('radio', { name: 'Danger', exact: true }).check({ force: true });
      await p.page.getByRole('dialog').getByRole('radio', { name: 'Spot', exact: true }).check({ force: true });
      await p.t('mark-label').fill(label);
      await p.press(p.t('mark-next'));
      await p.t('draw-bar').waitFor();
      const q = (await p.projection()).toScreen(at);
      const from = scene.truth.clock.now();
      const deed = { text: label, by: p.id, from, outcome: 'pending' as const, kind: 'point', purpose: 'danger', points: [at], version: 1, removed: false, changes: [] };
      scene.diary.marks.push(deed);
      if (p.touch) await p.page.touchscreen.tap(Math.round(q.x), Math.round(q.y));
      else await p.page.mouse.click(Math.round(q.x), Math.round(q.y));
      await p.markConfirmed(deed);
    });
  };
  await scene.step('“The cylinder is right next to Fiona”', () => crowded(olga, 'Fiona', near(0, 80), scene.text('Cylinder next to Fiona')));
  await scene.step('“The drone stands on the manhole”', async () => {
    const d = scene.truth.now(scene.world.fleet[2]!)!;
    await crowded(fiona, 'a drone', { lat: d.lat, lng: d.lng }, scene.text('Manhole under the drone'));
  });
  await scene.settle();
});

test('6.2 Search sectors: each team its own; two people change the same one', async ({ scene }) => {
  const cora = await scene.start({ name: 'Cora', incident: 'Missing child in the park' });
  const anna = await scene.join({ name: 'Anna', team: 'Alpha', at: near(50, 70) });
  const ben = await scene.join({ name: 'Ben', team: 'Bravo', role: 'remote' });
  const a = { text: '' };
  await scene.step('Each team gets a sector, and everybody sees whose it is', async () => {
    const one = await cora.mark(scene.text('Sector pond'), 'Search sector', 'Area', { team: 'Alpha' });
    a.text = one.text;
    await cora.mark(scene.text('Sector playground'), 'Search sector', 'Area', { team: 'Bravo' });
    await scene.settle();
    await anna.openShape(one).catch(() => undefined);
    const card = (await anna.t('context-card').innerText().catch(() => '')) ?? '';
    scene.check(/alpha/i.test(card), '6.2, FR-4.3', anna, 'The sector does not say which team it belongs to.', 'Alpha', card.replace(/\s+/g, ' ').slice(0, 160) || 'nothing');
    await anna.closeCard();
  });

  await scene.step('Ben is in a dead spot while Cora makes the sector bigger; his own change does not undo hers', async () => {
    const sector = scene.diary.marks.find((m) => m.text === a.text);
    if (!sector) return;
    await ben.openShape(sector);
    await ben.cutOff();
    await ben.press(ben.t('annotation-grow'));
    scene.diary.note('Ben', `makes “${sector.text}” bigger without a connection`);
    await cora.grow(sector);
    const right = (await cora.shown())?.annotations.find((x) => x.label === sector.text);
    await ben.backOnline();
    await ben.waitReconnected();
    await scene.settle();
    const now = (await ben.shown())?.annotations.find((x) => x.label === sector.text);
    const theirs = (await cora.shown())?.annotations.find((x) => x.label === sector.text);
    scene.check(JSON.stringify(now?.drawn) === JSON.stringify(theirs?.drawn) && now?.version === theirs?.version, '6.2, FR-4.3', ben, 'After two changes at once two people see two different boundaries.', `Version ${theirs?.version}`, `Version ${now?.version}`);
    scene.check(theirs?.version === right?.version, '6.2, 8.3', cora, 'A change made on old information replaced the newer boundary without a word.', `Version ${right?.version} stays`, `Version ${theirs?.version}`);
  });
});

/** The plain colour of a photo as the browser shows it, or why it cannot be seen. */
const photoOf = (p: Person, note: string): Promise<string | undefined> =>
  p.look<string>(`(() => {
    const r = [...document.querySelectorAll('[data-testid^="report-"]')].find(e => e.innerText.includes(${JSON.stringify(note)}));
    const i = r?.querySelector('img');
    if (!r) return 'no report'; if (!i) return 'no photo'; if (!i.complete || !i.naturalWidth) return 'photo not loaded';
    const c = document.createElement('canvas'); c.width = c.height = 1; const g = c.getContext('2d');
    try { g.drawImage(i, 0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3).join(','); } catch (e) { return 'cannot read: ' + e.message; }
  })()`);

test('6.3 A crew leader reports a venting cylinder with a photo; everybody sees it, where it is', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(20, 80) });
  const hanna = await scene.join({ name: 'Hanna', team: 'Hazmat', at: near(-50, 30) });

  await scene.step('Photos from two people, each must stay with its own report', async () => {
    const red = await fiona.report(scene.text('Gas cylinder venting behind C'), { r: 210, g: 40, b: 30 });
    const blue = await hanna.report(scene.text('Water at the substation'), { r: 30, g: 60, b: 200 });
    for (const p of [olga, fiona, hanna]) await p.openTab('messages');
    for (const p of [olga, fiona, hanna]) {
      for (const r of [red, blue]) {
        const want = [r.photo!.r, r.photo!.g, r.photo!.b];
        const good = (s: string | undefined): boolean => {
          const c = s?.split(',').map(Number) ?? [];
          // A JPEG may shift a plain colour by a few steps.
          return c.length === 3 && c.every((x, i) => Math.abs(x - want[i]!) <= 25);
        };
        // A photo below the fold is loaded when it is scrolled to, as people do.
        await p.look(`[...document.querySelectorAll('[data-testid^="report-"]')].find(e => e.innerText.includes(${JSON.stringify(r.text)}))?.scrollIntoView()`);
        await scene.expect(async () => good(await photoOf(p, r.text)), 10_000, 'FR-4.1, 6.3', p, `The photo of “${r.text}” cannot be seen, or it is another photo.`, `A picture of the colour ${want.join(',')}`, async () => String(await photoOf(p, r.text)));
      }
    }
  });

  await scene.step('A plant engineer knows something about the building, without a photo', async () => {
    await hanna.toMap();
    const r = await hanna.report(scene.text('Solvent store behind the east wall'));
    await scene.settle();
    const seen = (await olga.shown())?.reports.find((x) => x.note === r.text);
    scene.check(Boolean(seen?.position && distance(seen.position, near(-50, 30)) < 8), 'FR-4.4, 6.3', olga, 'The report does not say where it was seen.', fmt(near(-50, 30)), fmt(seen?.position));
  });

  await scene.step('A report about another place than where the person stands', async () => {
    await olga.answerUrgent();
    const note = scene.text('Person on the roof');
    const at = await olga.attempt('FR-4.1, 6.3', 'choose the roof on the map and report a person there', async () => {
      const place = await olga.pressEmpty();
      await olga.press(olga.t('here-report'));
      await olga.t('report-note').fill(note);
      scene.diary.reports.push({ text: note, by: olga.id, from: scene.truth.clock.now(), outcome: 'pending', at: place });
      await olga.press(olga.t('report-send'));
      await olga.reportConfirmed(scene.diary.reports.at(-1)!);
      return place;
    });
    await scene.settle();
    const seen = (await fiona.shown())?.reports.find((x) => x.note === note)?.position;
    scene.check(Boolean(seen && distance(seen, at) < 8), '6.3, FR-4.3', fiona, 'The paramedics do not see where the person on the roof is.', fmt(at), fmt(seen));
  });
});
