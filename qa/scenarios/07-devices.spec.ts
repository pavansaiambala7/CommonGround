import AxeBuilder from '@axe-core/playwright';
import { test, near, type Person, type Scene } from '../fixtures/index.ts';
import { UI } from '../lib/config.ts';

/** WCAG 2.2 AA on the page as it is now. Map tiles come from outside and are left out. */
async function axe(scene: Scene, p: Person | { page: Person['page']; who: string }, where: string): Promise<void> {
  const r = await new AxeBuilder({ page: p.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).exclude('.leaflet-tile-pane').analyze();
  for (const v of r.violations)
    scene.ledger.add({
      requirement: '8.2',
      rule: 'accessibility',
      key: `axe|${where}|${v.id}`,
      who: p.who,
      sentence: `${where}: ${v.help} (${v.nodes.length} place${v.nodes.length > 1 ? 's' : ''}).`,
      expected: `WCAG 2.2 AA, rule ${v.id}`,
      observed: v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')}: ${(n.failureSummary ?? '').split('\n')[1]?.trim() ?? ''}`).join(' | ').slice(0, 500),
    });
}

/**
 * Can a finger or a mouse reach it? Inside the screen, not covered, and at least 24 x 24 px (WCAG 2.2, 2.5.8);
 * on a phone the main actions need 44 px in height, because people wear gloves (§8.2 "genuinely usable").
 */
const reach = (p: Person, id: string): Promise<string | undefined> =>
  p.look<string>(`(() => {
    const e = document.querySelector('[data-testid="${id}"]');
    if (!e || !e.getClientRects().length) return 'not on the screen';
    const r = e.getBoundingClientRect();
    if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) return 'partly outside the screen: ' + [r.left, r.top, r.right, r.bottom].map(Math.round);
    if (r.width < 24 || r.height < ${p.touch ? 43.5 : 24}) return 'too small: ' + Math.round(r.width) + ' x ' + Math.round(r.height);
    for (const [fx, fy] of [[0.5, 0.5], [0.15, 0.5], [0.85, 0.5]]) {
      const h = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
      if (!h || !(e.contains(h) || h.contains(e) && h.tagName === 'LABEL')) return 'covered by ' + (h?.dataset?.testid || h?.className || h?.tagName || 'nothing');
    }
    return 'ok';
  })()`);

for (const [device, width] of [['phone', 360], ['tablet', 768], ['desktop', 1440]] as const) {
  test(`8.2 Everything can be reached on a ${device} (${width} px)${device === 'phone' ? ' @smoke' : ''}`, async ({ scene }) => {
    const olga = await scene.start();
    const p = await scene.join({ name: 'Fiona', team: 'Fire', device, at: near(0, 60) });

    await scene.step('The main actions are on the screen, free, and large enough', async () => {
      await scene.world.wait(1000);
      for (const id of ['open-invite', 'open-menu', 'share-report', 'mark-place', 'tab-people', 'tab-drones', 'tab-messages', 'tab-history']) {
        await scene.expect(async () => (await reach(p, id)) === 'ok', 8000, '8.2', p, `“${id.replaceAll('-', ' ')}” cannot be reached on a ${device}.`, 'On the screen and free', async () => String(await reach(p, id)));
      }
    });

    await scene.step('Every panel opens and can be used; nothing makes the page scroll sideways', async () => {
      for (const tab of ['people', 'drones', 'messages', 'history'] as const) {
        await p.openTab(tab);
        await scene.world.wait(1100);
        const wide = await p.look<number>('document.documentElement.scrollWidth - innerWidth');
        scene.check((wide ?? 0) <= 1, '8.2', p, `The page scrolls sideways with the panel “${tab}” open.`, '0 px', `${wide} px`);
      }
      await p.openTab('messages');
      for (const id of ['composer-to', 'composer-text', 'composer-send']) scene.check((await reach(p, id)) === 'ok', '8.2', p, `“${id.replaceAll('-', ' ')}” cannot be reached on a ${device}.`, 'On the screen and free', String(await reach(p, id)));
      await p.toMap();
    });

    await scene.step('A long urgent order is readable and can be answered', async () => {
      await olga.say(scene.text('Everybody leave the north side of warehouse four at once and walk to the assembly point at the east gate, do not go back for equipment, count your people and report here'), { urgent: true });
      await scene.expect(async () => Boolean(await p.urgentOnScreen()), 4000, '6.4', p, 'A long urgent order does not appear.', 'On the screen', 'Nothing');
      await scene.world.wait(4500);
      await p.answerUrgent();
    });

    await scene.step('A drone with its video fits', async () => {
      await p.watchDrone(scene.world.fleet[0]!);
      const r = await p.look<number[]>(`(() => { const r = document.querySelector('[data-testid=drone-video]').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), innerWidth]; })()`);
      scene.check(Boolean(r && r[0]! >= 0 && r[1]! <= r[2]!), '8.2', p, 'The video does not fit on the screen.', 'Inside the screen', String(r));
    });
  });
}

test('8.2 Accessibility of the join page, the incident and the record', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = scene.person({ name: 'Fiona', team: 'Fire', role: 'field', at: near(0, 60) });
  await fiona.openBrowser();
  scene.persons.push(fiona);
  await fiona.goto(scene.invite);
  await fiona.attempt('FR-1.3', 'open the invitation', () => fiona.t('join-name').waitFor({ timeout: 20_000 }));
  await axe(scene, { page: fiona.page, who: fiona.who }, 'Join page');
  await fiona.join(scene.invite);

  await scene.step('With something of everything on the screens', async () => {
    await olga.setArea(100);
    await olga.mark(scene.text('Keep out'), 'No-go', 'Area');
    await fiona.report(scene.text('Smoke at the east wall'), { r: 90, g: 90, b: 90 });
    await olga.say(scene.text('Stay upwind'));
    await scene.world.wait(1500);
    await olga.openTab('drones');
    await olga.openTab('messages');
    await axe(scene, olga, 'Incident, drones and messages');
    await olga.openTab('people');
    await olga.openTab('history');
    await axe(scene, olga, 'Incident, people and history');
    await fiona.toMap();
    await axe(scene, fiona, 'Incident on a phone');
    await fiona.openTab('drones');
    await axe(scene, fiona, 'Drones on a phone');
    await fiona.toMap();
    await olga.say(scene.text('Leave the building'), { urgent: true });
    await scene.expect(async () => Boolean(await fiona.urgentOnScreen()), 4000, '6.4', fiona, 'An urgent order does not appear.', 'On the screen', 'Nothing');
    await axe(scene, fiona, 'Urgent order on a phone');
    await fiona.answerUrgent();
  });

  await scene.step('The closed record, on a desktop and on a phone', async () => {
    await olga.endIncident();
    for (const p of [olga, fiona]) {
      await p.attempt('FR-5.2', 'open the record', async () => {
        await p.page.goto(`${UI}/review/${scene.review}`);
        await p.t('review-page').waitFor();
        await p.t('review-timeline').waitFor();
      });
      await axe(scene, p, p.touch ? 'Closed record on a phone' : 'Closed record');
      const wide = await p.look<number>('document.documentElement.scrollWidth - innerWidth');
      scene.check((wide ?? 0) <= 1, '8.2', p, 'The record scrolls sideways.', '0 px', `${wide} px`);
    }
  });
});
