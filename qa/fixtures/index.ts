/**
 * The test object every scenario uses: `scene` gives a clean world, people with browsers, the truth, the
 * diary and the rules. All findings are collected and reported together at the end.
 */
import { test as base } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { StackDown } from '../lib/api.ts';
import { SEED } from '../lib/config.ts';
import { Ledger } from '../lib/ledger.ts';
import { loadClips, type ClipLibrary } from '../oracles/clips.ts';
import { Scene } from './scene.ts';
import { resetWorld, stackReachable } from './world.ts';

export { near, SITE, Scene } from './scene.ts';
export { Person } from './participants.ts';

/** Thrown at the end of a test that has findings. The reporter knows it and does not count it as a test failure of ours. */
export class ProductViolations extends Error {
  override name = 'ProductViolations';
}

export interface Evidence {
  seed: string;
  steps: string[];
  violations: Ledger['violations'];
  looks: number;
  finished: boolean;
  conditions: string[];
}

export const test = base.extend<{ scene: Scene }, { clips: ClipLibrary }>({
  clips: [
    async ({ browser }, use) => {
      // The first video connection of a browser takes Chrome some seconds on this machine. That is not the product's time.
      const page = await browser.newPage();
      await page.evaluate(async () => {
        const pc = new RTCPeerConnection();
        pc.addTransceiver('video', { direction: 'recvonly' });
        await pc.createOffer();
        pc.close();
      });
      await page.close();
      await use(await loadClips(browser));
    },
    { scope: 'worker', timeout: 180_000 },
  ],

  scene: [
    async ({ browser, clips }, use, info) => {
      const down = await stackReachable();
      if (down) throw new StackDown(`The stack is not reachable: ${down}`);
      const fleet = await resetWorld();
      const seed = `${SEED}:${info.title}`;
      const ledger = new Ledger(Date.now());
      const scene = new Scene(browser, ledger, clips, fleet, seed);
      const shots = join(info.outputDir, 'shots');
      ledger.shoot = async (who, name) => {
        const p = scene.persons.find((x) => who.startsWith(x.who) || who.startsWith(x.name)) ?? scene.persons[0];
        if (!p?.page || p.page.isClosed()) return undefined;
        mkdirSync(shots, { recursive: true });
        const path = join(shots, `${name}.png`);
        await p.page.screenshot({ path, timeout: 5000, animations: 'disabled' });
        return path;
      };
      await scene.truth.start();
      let finished = false;
      const problems: unknown[] = [];
      try {
        await use(scene);
        // `use` returns also when the test body failed; then we still collect, but do not judge the record.
        if (info.status === info.expectedStatus && info.errors.length === 0) {
          await scene.finish();
          finished = true;
        }
      } catch (e) {
        problems.push(e);
      }
      await ledger.settle().catch(() => undefined);
      await scene.close().catch((e: unknown) => problems.push(e));
      const evidence: Evidence = { seed, steps: scene.diary.steps(), violations: ledger.violations, looks: scene.watch.looks, finished, conditions: scene.conditions() };
      await info.attach('evidence', { body: JSON.stringify(evidence), contentType: 'application/json' });
      await resetWorld().catch((e: unknown) => problems.push(e));
      if (scene.watch.errors.length) throw new Error(`A check itself failed: ${scene.watch.errors.join('\n')}`);
      if (problems.length) throw problems[0];
      if (ledger.violations.length) throw new ProductViolations(`${ledger.violations.length} finding(s): ${ledger.violations.map((v) => `[${v.requirement}] ${v.sentence}`).join(' | ')}`);
    },
    { timeout: 180_000 },
  ],
});
