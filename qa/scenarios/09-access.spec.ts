/** §8.4: who gets in, what they get, and that it stops. Tried from the outside, the way somebody curious would. */
import { randomBytes, randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { test, near, type Scene } from '../fixtures/index.ts';
import { http, type Started } from '../lib/api.ts';
import { API, API_ORIGIN, UI } from '../lib/config.ts';
import { sleep } from '../lib/util.ts';
import { askVideo, streamReady } from '../lib/whep.ts';

interface Heard {
  socket: Socket;
  refused: string | undefined;
  init: boolean;
  got: string[];
  closed: boolean;
}

/** Opens the incident socket with some token and writes down everything that comes. */
async function listen(token: string | undefined): Promise<Heard> {
  const socket = io(`${API_ORIGIN}/incident`, { auth: token === undefined ? {} : { token, lastSeq: 0 }, transports: ['websocket'], reconnection: false, forceNew: true });
  const h: Heard = { socket, refused: undefined, init: false, got: [], closed: false };
  socket.onAny((name: string, data: unknown) => {
    if (name === 'init') h.init = true;
    if (name !== 'hb') h.got.push(`${name} ${JSON.stringify(data) ?? ''}`);
  });
  socket.on('connect_error', (e) => (h.refused = e.message));
  socket.on('disconnect', () => (h.closed = true));
  for (let i = 0; i < 40 && !h.init && h.refused === undefined; i++) await sleep(100);
  return h;
}

const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
const status = async (path: string, headers: Record<string, string> = {}): Promise<number> => (await fetch(API + path, { headers })).status;

async function refusedEverywhere(scene: Scene, token: string, who: string, photoId: string | undefined, drone: string): Promise<void> {
  const h = await listen(token);
  await sleep(1500);
  scene.check(!h.init && h.got.length === 0, '8.4, FR-1.5', who, `${who} can still open the live connection.`, 'Refused, nothing sent', h.init ? 'Let in' : short(h.got));
  h.socket.disconnect();
  if (photoId) {
    const s = await status(`/incident/photos/${photoId}`, bearer(token));
    scene.check(s >= 400, '8.4', who, `${who} can still load photos of the incident.`, '401, 403 or 410', String(s));
  }
  const v = await askVideo(drone, token);
  scene.check(v >= 400, '8.4', who, `${who} still gets access to the live video.`, '401, 403 or 410', String(v));
}
const short = (x: string[]): string => x.join(' | ').slice(0, 200);

test('8.4 Guessing, leaving and ending @smoke', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  const inc = scene.diary.incident!;
  const drone = scene.world.fleet[0]!;
  const secret = scene.text('The code of the gate');
  await fiona.report(secret, { r: 120, g: 30, b: 160 });
  const photoId = (fiona.wire.events.find((e) => e.type === 'report.photo')?.data['photoId'] ?? olga.wire.events.find((e) => e.type === 'report.photo')?.data['photoId']) as string | undefined;
  scene.check(Boolean(photoId), 'FR-4.1', olga, 'The photo of a report never became available.', 'A photo', 'None');
  const token = (p: typeof olga) => p.look<string>(`JSON.parse(localStorage.getItem('lir.session.${inc.inviteToken}')).token`);
  const fionaToken = (await token(fiona)) ?? '';
  const olgaToken = (await token(olga)) ?? '';

  await scene.step('Whoever is in gets the photo and the video: otherwise "refused" below would mean nothing', async () => {
    if (photoId) scene.check((await status(`/incident/photos/${photoId}`, bearer(fionaToken))) === 200, 'FR-4.1', fiona, 'Somebody in the incident cannot load a photo of it.', '200', 'Refused');
    const v = await askVideo(drone, fionaToken);
    scene.check(v < 300, 'FR-2.3', fiona, 'Somebody in the incident cannot get the video.', '201', String(v));
  });

  await scene.step('Without the link there is nothing to find', async () => {
    const wrong = randomBytes(32).toString('base64url');
    const near1 = inc.inviteToken.slice(0, -1) + (inc.inviteToken.endsWith('A') ? 'B' : 'A');
    for (const t of [wrong, inc.id, near1, inc.inviteToken.slice(0, 20), '%2e%2e', '1'])
      scene.check((await status(`/incidents/invite/${t}`)) === 404, '8.4', 'A stranger', 'A wrong link opens something.', '404', t);
    for (const t of [wrong, inc.id, inc.inviteToken]) scene.check((await status(`/review/${t}`)) === 404, '8.4', 'A stranger', 'The record can be reached without its own link.', '404', t);
    const join = await http('POST', '/incidents/join', { inviteToken: wrong, joinId: randomUUID(), name: 'Mallory', role: 'field' });
    scene.check(join.status === 404 || join.status === 410 || join.status === 400, '8.4', 'A stranger', 'Somebody can join with an invented link.', 'Refused', String(join.status));
    scene.check((await status(`/review/${inc.reviewToken}`)) === 409, '8.4, FR-5.3', 'A reviewer', 'The record can be read while the incident is still live.', '409', 'Something else');
    for (const t of [undefined, '', wrong, olga.id, inc.inviteToken]) {
      const h = await listen(t);
      scene.check(!h.init && h.got.length === 0, '8.4', 'A stranger', 'The live connection lets in somebody without a valid session.', 'Refused', `Token “${String(t).slice(0, 12)}”: ${short(h.got)}`);
      h.socket.disconnect();
    }
    if (photoId) for (const h of [{}, bearer(wrong), bearer(inc.inviteToken)]) scene.check((await status(`/incident/photos/${photoId}`, h)) >= 400, '8.4', 'A stranger', 'A photo can be loaded without being in the incident.', 'Refused', 'The photo');
    const v = await askVideo(drone, wrong);
    scene.check(v >= 400, '8.4', 'A stranger', 'The video can be started without being in the incident.', 'Refused', String(v));
  });

  await scene.step('Somebody from another incident gets nothing of this one', async () => {
    const other = await http<Started>('POST', '/incidents', { name: 'Another site', ownerName: 'Zoe', drones: [scene.world.fleet[3]] });
    const t = other.body.session.token;
    if (photoId) scene.check((await status(`/incident/photos/${photoId}`, bearer(t))) >= 400, '8.4, FR-1.6', 'Somebody of another incident', 'A photo can be loaded from another incident.', 'Refused', 'The photo');
    const put = await fetch(`${API}/incident/photos/${photoId}`, { method: 'PUT', headers: { ...bearer(t), 'content-type': 'image/png' }, body: new Uint8Array([1, 2, 3]) });
    scene.check(put.status >= 400, '8.4, 8.5', 'Somebody of another incident', 'A photo of this incident can be replaced from another incident.', 'Refused', String(put.status));
    const v = await askVideo(drone, t);
    scene.check(v >= 400, '8.4, FR-1.6', 'Somebody of another incident', 'The video of a drone outside their incident can be started.', 'Refused', String(v));
    const h = await listen(t);
    await sleep(1500);
    const all = h.got.join(' ');
    scene.check(h.init && !all.includes(secret) && !all.includes(fiona.id) && !all.includes(`"${drone}"`), '8.4, FR-1.6', 'Somebody of another incident', 'The connection of another incident carries something of this one.', 'Only their own', 'Found text, a person or a drone of this incident');
    h.socket.disconnect();
    await http('POST', '/incidents/end', { reviewToken: other.body.reviewToken });
  });

  const before = await listen(olgaToken);
  await scene.step('Who has left gets nothing any more', async () => {
    const hers = await listen(fionaToken);
    scene.check(hers.init, '8.4', fiona, 'Somebody in the incident cannot open a second connection.', 'Let in', String(hers.refused));
    await fiona.leave();
    await sleep(1000);
    const n = hers.got.length;
    await sleep(2500);
    scene.check(hers.got.length === n, '8.4, FR-1.4', 'Somebody who left', 'A connection that was already open still gets everything after leaving.', 'Nothing more', short(hers.got.slice(n)));
    hers.socket.disconnect();
    await refusedEverywhere(scene, fionaToken, 'Somebody who left', photoId, drone);
  });

  await scene.step('When the incident ends, everything stops at once, also on connections that were open', async () => {
    scene.check(before.init, '8.4', 'The owner', 'The owner could not open a second connection.', 'Let in', String(before.refused));
    await olga.endIncident();
    await sleep(1000);
    const n = before.got.length;
    await sleep(2500);
    const later = before.got.slice(n);
    scene.check(later.length === 0, 'FR-1.5, 8.4', 'Somebody with an open connection', 'Live data still flows after the incident has ended.', 'Nothing', short(later));
    scene.check(before.closed, 'FR-1.5, 8.4', 'Somebody with an open connection', 'Connections stay open after the incident has ended.', 'Closed', 'Open');
    await refusedEverywhere(scene, olgaToken, 'The former owner', photoId, drone);
    scene.check((await status(`/incidents/invite/${inc.inviteToken}`)) === 410, 'FR-1.5', 'A stranger', 'The invitation still works after the end.', '410', 'Something else');
    const join = await http('POST', '/incidents/join', { inviteToken: inc.inviteToken, joinId: randomUUID(), name: 'Late', role: 'field' });
    scene.check(join.status === 410, 'FR-1.5', 'A stranger', 'Somebody can join after the end.', '410', String(join.status));
    const video = await streamReady(drone, `Bearer ${olgaToken}`);
    scene.diary.note('A curious person', `asks the video server directly for ${drone} and gets ${video.status}`);
  });

  await scene.step('The link shows an end screen, not the incident', async () => {
    await fiona.page.goto(scene.invite);
    await scene.expect(async () => !(await fiona.look<boolean>(`Boolean(document.querySelector('[data-testid=incident-page]'))`)) && Boolean(await fiona.look(`/ended|over|closed/i.test(document.body.innerText)`)), 8000, 'FR-1.5, 8.4', fiona, 'After the end the old link does not say that it is over.', 'The incident has ended', () => fiona.page.locator('body').innerText());
    const left = await fiona.page.locator('body').innerText();
    scene.check(!left.includes(secret), '8.4', fiona, 'After the end something of the incident can still be read.', 'Nothing', left.slice(0, 200));
    await olga.page.goto(`${UI}/`);
  });
  before.socket.disconnect();
});

test('8.4 What one may not do: commands that are not theirs', async ({ scene }) => {
  const olga = await scene.start();
  const fiona = await scene.join({ name: 'Fiona', team: 'Fire', at: near(0, 60) });
  await scene.step('The page offers closing and handing over only to the owner', async () => {
    await fiona.press(fiona.t('open-menu'));
    scene.check((await fiona.t('end-incident').count()) === 0, 'FR-1.5', fiona, 'Somebody who does not run the incident can end it.', 'No such button', 'The button is there');
    await fiona.closeDialog();
    await fiona.openTab('people');
    const n = await fiona.page.getByRole('button', { name: /hand over/i }).count();
    scene.check(n === 0, '6.7', fiona, 'Somebody who does not run the incident can hand it over.', 'No such button', `${n} buttons`);
  });
  await scene.step('Nor does the server accept it when the page is bypassed', async () => {
    const token = await fiona.look<string>(`JSON.parse(localStorage.getItem('lir.session.${scene.diary.incident!.inviteToken}')).token`);
    const h = await listen(token);
    // The same words the page of the owner uses, but with the session of a participant.
    const answers: string[] = [];
    for (const cmd of [
      { type: 'incident.end', opId: randomUUID() },
      { type: 'owner.change', opId: randomUUID(), participantId: fiona.id },
      { type: 'owner.handover', opId: randomUUID(), participantId: fiona.id, to: fiona.id },
    ]) {
      const a = await h.socket.timeout(3000).emitWithAck('cmd', cmd).catch((e: Error) => ({ error: e.message }));
      answers.push(JSON.stringify(a));
    }
    await sleep(800);
    const s = await olga.shown();
    scene.check(s?.incident.status === 'live' && s.incident.ownerId === olga.id, '8.4, FR-1.5', 'A participant without the page', 'A participant can end the incident or take it over.', 'Refused', answers.join(' '));
    h.socket.disconnect();
  });
  await scene.settle();
});
