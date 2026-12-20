/**
 * §8.1 and §6.6: every state of freshness, for drones, people and video, caused on purpose.
 * The rules check every label on every screen all the time. These scenarios also ask that the right state
 * is reached at all, and that everything recovers by itself.
 */
import { test, near, type Person, type Scene } from '../fixtures/index.ts';
import { FRESHNESS_THRESHOLDS as T, IMPROVE_AFTER_MS } from '../../protocol/src/freshness.ts';
import type { FreshnessState } from '../lib/types.ts';
import { whichClip } from '../oracles/video.ts';

/** One redraw, the 1 s a better label has to hold, and two telemetry periods. */
const BACK_MS = IMPROVE_AFTER_MS + 2 * T.telemetry.everyMs + 1500;

const dronesSay = async (p: Person): Promise<string> => [...new Set((await p.shown())?.drones.map((d) => d.freshness) ?? [])].join(', ');

async function allSay(scene: Scene, people: Person[], state: FreshnessState, ms: number, why: string): Promise<void> {
  await Promise.all(
    people.map((p) =>
      scene.expect(async () => (await dronesSay(p)) === state, ms, '8.1', p, `${why}, but the drones are not shown as ${state}.`, `All drones: ${state}`, () => dronesSay(p)),
    ),
  );
}

const video = async (p: Person): Promise<string> => (await p.shown())?.video?.freshness ?? 'no video';

test('8.1 Telemetry that is late, missing or cut off @smoke', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const both = [olga, fiona];
  await scene.world.takeoff(scene.world.fleet[0]!);
  await allSay(scene, both, 'live', 15_000, 'Everything works');

  await scene.step('Delayed: everything arrives 1.5 s late or more', async () => {
    await scene.world.fault('socket-delay', { value: 1500 });
    await allSay(scene, both, 'delayed', 1500 * 1.5 + T.telemetry.liveAgeMs + 2000, 'Telemetry is 1.5 s late');
    await scene.world.wait(4000);
    await scene.world.clearFaults();
    await allSay(scene, both, 'live', BACK_MS + 1500, 'The delay is over');
  });

  await scene.step('Stale: nothing arrives any more, then it comes back', async () => {
    await scene.world.fault('socket-drop', { value: 100 });
    await allSay(scene, both, 'stale', T.telemetry.staleAgeMs + 2000, 'Nothing has arrived for 5 s');
    await scene.world.wait(3000);
    await scene.world.clearFaults();
    await allSay(scene, both, 'live', BACK_MS, 'Telemetry is back');
  });

  await scene.step('Disconnected: the drones lose their connection to us', async () => {
    await scene.world.fault('sim-offline', { seconds: 7 });
    await allSay(scene, both, 'disconnected', 3000, 'The drone system is offline');
    await scene.world.wait(6000);
    await allSay(scene, both, 'live', 15_000, 'The drone system is back');
  });
});

test('8.1 Half of the telemetry is lost; very late telemetry; the server throws everybody out', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const both = [olga, fiona];
  await scene.world.takeoff(scene.world.fleet[1]!);
  await olga.watchDrone(scene.world.fleet[1]!);

  await scene.step('Half of it is lost: every label must follow what really arrived', async () => {
    await scene.world.fault('socket-drop', { value: 60 });
    await scene.world.wait(12_000);
    await scene.world.clearFaults();
  });

  await scene.step('Seven seconds late is stale, however regularly it comes', async () => {
    await scene.world.fault('socket-delay', { value: 7000 });
    await allSay(scene, both, 'stale', 7000 * 1.5 + 4000, 'Telemetry is 7 s late');
    await scene.world.clearFaults();
    await allSay(scene, both, 'live', BACK_MS + 8000, 'The delay is over');
  });

  await scene.step('The server throws everybody out and lets nobody in for 8 s', async () => {
    await scene.world.fault('socket-refuse', { seconds: 8 });
    await scene.world.fault('socket-kick');
    await allSay(scene, both, 'disconnected', 2500, 'The page has no connection');
    const said = scene.text('Written while the server was away');
    await fiona.say(said, { noWait: true });
    await scene.world.wait(6000);
    await Promise.all(both.map((p) => p.waitReconnected()));
    await allSay(scene, both, 'live', BACK_MS, 'The connection is back');
    await scene.expect(async () => Boolean((await olga.shown())?.messages.some((m) => m.body === said)), 5000, '8.3, FR-4.2', olga, 'A message written while the server was away never arrives.', said, 'Not there');
  });
  await scene.settle();
});

test('6.6 The frozen picture, and it comes back by itself @smoke', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const id = scene.world.fleet[0]!;
  await olga.watchDrone(id);
  await fiona.watchDrone(id);
  await fiona.playVideo();
  const both = [olga, fiona];
  for (const p of both) await scene.expect(async () => (await video(p)) === 'live', 15_000, 'FR-2.3', p, 'The live video does not start.', 'Live within 15 s', () => video(p));

  await scene.step('The picture stands still: it stops being called live, and people are told', async () => {
    await scene.world.fault('video-freeze', { deviceId: id, seconds: 8 });
    // Frames already on their way keep the picture moving for a moment; the rules measure the exact time.
    for (const p of both) {
      await scene.expect(async () => ['stale', 'disconnected', 'unavailable'].includes(await video(p)), T.video.staleAgeMs + 5000, '8.1, 6.6', p, 'A frozen picture still looks like a live one.', 'Marked as old', () => video(p));
      const notice = await p.look<boolean>(`Boolean(document.querySelector('[data-testid=video-frozen]')?.getClientRects().length)`);
      scene.check(Boolean(notice), '6.6', p, 'There is no notice over a frozen picture.', 'A notice on the picture itself', 'None');
    }
    const others = (await olga.shown())?.drones.map((d) => d.freshness);
    scene.check(others?.every((x) => x === 'live') ?? false, '8.1', olga, 'When only the video fails, the position is called old as well.', 'Positions stay live', (others ?? []).join(', '));
  });

  await scene.step('It recovers without anybody doing anything', async () => {
    for (const p of both) await scene.expect(async () => (await video(p)) === 'live', 40_000, '8.3, 6.6', p, 'The video does not come back by itself.', 'Live again', () => video(p));
  });
});

test('8.1 Video: low quality, few pictures, flicker, switched off', async ({ scene }) => {
  const olga = await scene.start();
  const id = scene.world.fleet[1]!;
  await olga.watchDrone(id);
  const live = (ms: number, why: string) => scene.expect(async () => (await video(olga)) === 'live', ms, '8.1, 8.3', olga, why, 'Live', () => video(olga));
  await live(15_000, 'The live video does not start.');

  await scene.step('Three pictures a second are still live', async () => {
    await scene.world.fault('video-stutter', { deviceId: id });
    await scene.world.wait(4000);
    await live(40_000, 'A video with few pictures per second is not shown as live.');
    await scene.world.wait(3000);
    await scene.world.clearFaults();
  });

  await scene.step('The stream starts again every few seconds: the label follows the picture', async () => {
    await scene.world.fault('video-flicker', { deviceId: id, seconds: 12, value: 5 });
    await scene.world.wait(12_000);
    await live(45_000, 'The video does not come back after flickering.');
  });

  await scene.step('The video is switched off at the source, and on again', async () => {
    await scene.world.video('stop', id);
    await scene.expect(async () => ['unavailable', 'disconnected'].includes(await video(olga)), 12_000, '8.1', olga, 'The video was switched off, but the page does not say so.', 'Unavailable or disconnected', () => video(olga));
    await scene.world.video('start', id);
    await live(45_000, 'The video does not come back after it was switched on again.');
  });
});

test('8.1 A hung camera: the stream is fine, the picture never changes', async ({ scene }) => {
  const olga = await scene.start();
  const id = scene.world.fleet[2]!;
  await olga.watchDrone(id);
  await scene.expect(async () => (await video(olga)) === 'live', 15_000, 'FR-2.3', olga, 'The live video does not start.', 'Live', () => video(olga));
  await scene.world.fault('video-still', { deviceId: id });
  // Wait until we ourselves see the still picture: it was connected again and has not changed for 6 s.
  await scene.expect(
    async () => {
      const w = scene.watch.latest.get(olga)?.s.watch;
      return Boolean(w && w.now - w.lastChange > 6000 && scene.truth.clock.now() - scene.diary.faults.at(-1)!.from > 12_000);
    },
    40_000,
    '8.1',
    'Simulator',
    'The fault did not give a still picture.',
    'A still picture',
    'It moves',
  );
  scene.check((await video(olga)) !== 'live' && (await video(olga)) !== 'delayed', '8.1, 6.6', olga, 'A camera that hangs is shown as live.', 'Stale', await video(olga));
  await scene.world.clearFaults();
  await scene.expect(async () => (await video(olga)) === 'live', 45_000, '8.3', olga, 'The video does not come back after the camera hung.', 'Live', () => video(olga));
});

test('6.6 A crew leader goes silent; a viewer loses the network and knows it', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const gus = await scene.join({ name: 'Gus', team: 'Fire', at: near(70, 60) });
  await olga.openTab('people');
  const seen = async (): Promise<string> => {
    const p = (await olga.shown())?.people.find((x) => x.id === gus.id);
    return `${p?.presence}, position ${p?.freshness}${p?.drawn ? '' : ', not on the map'}`;
  };

  await scene.step('Gus walks into a dead spot: his last place stays, marked as old', async () => {
    await gus.deadSpot();
    await gus.moveTo(near(160, 160));
    await scene.expect(async () => /position (stale|disconnected)$/.test(await seen()), T.location.staleAgeMs + 3000, '6.6, 8.1', olga, 'Somebody went silent, but their position still looks current.', 'Stale or disconnected, last place on the map', seen);
    await scene.expect(async () => /disconnected, /.test(await seen()), 15_000, '6.6, FR-1.4', olga, 'Nobody is told that somebody has lost the connection.', 'Gus: disconnected', seen);
  });

  await scene.step('Fiona has no network at all: her page says that everything may be old', async () => {
    await fiona.cutOff();
    await allSay(scene, [fiona], 'disconnected', 2500, 'The phone has no network');
    await scene.world.wait(5000);
    await olga.say(scene.text('While you were away'));
    await fiona.backOnline();
    await fiona.waitReconnected();
    await allSay(scene, [fiona], 'live', BACK_MS, 'The phone has a network again');
  });

  await scene.step('Gus is back: live again, at the new place', async () => {
    await gus.backOnline();
    await gus.waitReconnected();
    await scene.expect(async () => /connected, position live$/.test(await seen()), 12_000, '8.3, FR-2.2', olga, 'Somebody who is back is not shown as live again.', 'Connected, live', seen);
  });
  await scene.settle();
});

test('8.1 A phone with a wrong clock shows the same truth', async ({ scene }) => {
  const olga = await scene.start();
  const late = await scene.join({ name: 'Lars', team: 'Fire', at: near(0, 60), clockSkewMs: -4 * 60_000 });
  const early = await scene.join({ name: 'Ella', team: 'Fire', at: near(60, 60), clockSkewMs: 7 * 60_000 });
  await scene.step('Both see live things as live, and their own reports have the right time', async () => {
    await allSay(scene, [olga, late, early], 'live', 8000, 'Everything works');
    await late.say(scene.text('Sent from a phone that is slow'));
    await early.report(scene.text('Seen with a phone that is fast'));
    await scene.settle();
  });
  await scene.step('And old things as old', async () => {
    await scene.world.fault('socket-drop', { value: 100 });
    await allSay(scene, [olga, late, early], 'stale', T.telemetry.staleAgeMs + 2500, 'Nothing has arrived for 5 s');
    await scene.world.clearFaults();
    await allSay(scene, [olga, late, early], 'live', BACK_MS, 'Telemetry is back');
  });
});

test('FR-2.3 Two drones, one screen: the picture and the numbers change together', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  await scene.world.takeoff(scene.world.fleet[2]!);
  await scene.step('Olga looks at every drone in turn; Fiona watches one all the time', async () => {
    await fiona.watchDrone(scene.world.fleet[3]!);
    await fiona.playVideo();
    for (const id of [...scene.world.fleet, scene.world.fleet[0]!]) {
      await olga.watchDrone(id);
      const ok = await scene.expect(
        async () => {
          const w = scene.watch.latest.get(olga)?.s;
          return Boolean(w?.video?.drone === id && w.watch && whichClip(scene.clips, w.watch)?.clip === ((Number(id.split('-')[1]) - 1) % 4) + 1 && w.video.fresh === 'live');
        },
        15_000,
        'FR-2.3, FR-3.2',
        olga,
        'After choosing another drone its own live picture does not appear.',
        `The view of ${id}, live`,
        () => JSON.stringify(scene.watch.latest.get(olga)?.s.video),
      );
      if (ok) await scene.world.wait(1500);
    }
  });
});
