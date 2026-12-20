import { appendFileSync, mkdtempSync, readFileSync, writeFileSync, chmodSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as ioc, type Socket } from 'socket.io-client';
import { reduceAll, topic, type CreateIncidentResponse, type IncidentAck, type IncidentCommandBody, type IncidentEvent, type InitPayload, type LiveSample, type SessionGrant } from '@cockpit/protocol';
import { createApp } from '../src/app';
import { EventLog, SealedError, hashEvent, verifyChain } from '../src/incident/log';
import { Incident, SYSTEM } from '../src/incident/incident';

const tmp = () => mkdtempSync(join(tmpdir(), 'lir-'));

describe('event log', () => {
  it('chains hashes, survives a reload and notices any change', () => {
    const file = join(tmp(), 'a.jsonl');
    const log = new EventLog(file);
    log.append('incident.started', SYSTEM, { name: 'x', ownerId: 'o', settings: { stationaryAfterSec: 600 } });
    log.append('incident.ended', SYSTEM, {});
    const back = new EventLog(file);
    expect(verifyChain(back.events)).toMatchObject({ ok: true, count: 2, headHash: log.head!.hash });
    const forged = structuredClone(back.events);
    forged[0].serverTs += 1;
    expect(verifyChain(forged)).toMatchObject({ ok: false, brokenAt: 1 });
    expect(verifyChain([back.events[1]])).toMatchObject({ ok: false });
  });

  it('never goes back in time and refuses to write once sealed', () => {
    let now = 1000;
    const log = new EventLog(join(tmp(), 'a.jsonl'), () => now);
    log.append('incident.ended', SYSTEM, {});
    now = 500;
    expect(log.append('incident.ended', SYSTEM, {}).serverTs).toBe(1000);
    log.seal();
    expect(() => log.append('incident.ended', SYSTEM, {})).toThrow(SealedError);
  });
});

it('carries on cleanly after a crash in the middle of a write', () => {
  const file = join(tmp(), 'a.jsonl');
  const log = new EventLog(file);
  log.append('incident.started', SYSTEM, { name: 'x', ownerId: 'o', settings: { stationaryAfterSec: 600 } });
  log.close();
  appendFileSync(file, '{"seq":2,"id":"half');
  const back = new EventLog(file);
  back.append('incident.ended', SYSTEM, {});
  expect(verifyChain(EventLog.read(file))).toMatchObject({ ok: true, count: 2 });
});

describe('people watch', () => {
  const make = () => {
    let now = 0;
    const inc = new Incident('i', new EventLog(join(tmp(), 'a.jsonl'), () => now), () => now);
    inc.start('Fire', { id: 'o', name: 'Owner' }, 60);
    inc.join('p', 'Crew', 'Fire', 'field');
    inc.connected('p');
    const step = (ms: number, at?: { lat: number; lng: number }) => {
      now += ms;
      if (at) inc.locate('p', { position: at, source: 'gps', fixAgeMs: 0 });
      inc.watch();
    };
    const alerts = () => inc.log.events.filter((e) => e.type === 'participant.alert' && e.data.participantId === 'p').map((e) => (e.data as { kind: string }).kind);
    return { inc, step, alerts, alert: () => inc.state.participants.p.alert?.kind };
  };

  it('notices someone who stops moving, and when they move again', () => {
    const { step, alert } = make();
    for (let i = 0; i < 20; i++) step(3000, { lat: 1, lng: 1 });
    expect(alert()).toBeUndefined();
    for (let i = 0; i < 2; i++) step(3000, { lat: 1, lng: 1 });
    expect(alert()).toBe('stationary');
    step(3000, { lat: 1.001, lng: 1 });
    expect(alert()).toBeUndefined();
  });

  it('notices someone who goes silent', () => {
    const { inc, step, alert, alerts } = make();
    step(1000, { lat: 1, lng: 1 });
    inc.disconnected('p', 'x');
    step(29_000);
    expect(alert()).toBeUndefined();
    step(2000);
    expect(alert()).toBe('silent');
    inc.connected('p');
    expect(alert()).toBeUndefined();
    // Back, but the first new position takes a while: one "recovered", not a string of alarms.
    for (let i = 0; i < 10; i++) step(1000);
    step(1000, { lat: 1, lng: 1 });
    expect(alerts()).toEqual(['silent', 'recovered']);
  });

  it('silence replaces standing still', () => {
    const { inc, step, alert } = make();
    for (let i = 0; i < 22; i++) step(3000, { lat: 1, lng: 1 });
    expect(alert()).toBe('stationary');
    inc.disconnected('p', 'x');
    step(31_000);
    expect(alert()).toBe('silent');
  });

  it('raises no alarm about someone who chose to stop sharing', () => {
    const { inc, step, alert } = make();
    step(1000, { lat: 1, lng: 1 });
    expect(inc.command('p', { type: 'location.stop', opId: 'x' }, () => undefined).ok).toBe(true);
    for (let i = 0; i < 40; i++) step(1000);
    expect(alert()).toBeUndefined();
    expect(inc.locations.has('p')).toBe(false);
    expect(inc.state.participants.p.location).toBeUndefined();
  });

  it('knows the last positions after a restart', () => {
    const { inc, step } = make();
    step(1000, { lat: 1, lng: 1 });
    const again = new Incident('i', new EventLog(inc.log.file));
    expect(again.locations.get('p')).toMatchObject({ position: { lat: 1, lng: 1 }, serverTs: 1000 });
  });
});

describe('incident over HTTP and sockets', () => {
  let app: ReturnType<typeof createApp>;
  let url = '';
  let dataDir = '';
  let inc: CreateIncidentResponse;
  const open: Socket[] = [];
  let n = 0;

  beforeAll(async () => {
    dataDir = tmp();
    app = createApp({ simSharedSecret: 's', simUrl: 'http://127.0.0.1:1', corsOrigin: ['*'], orgId: 'flytbase', videoApiUrl: 'http://127.0.0.1:1', videoRtspInternal: '', videoWhepPublicUrl: 'http://127.0.0.1:1', videoSampleFiles: ['/x.mp4'], dataDir });
    await new Promise<void>((r) => app.httpServer.listen(0, r));
    url = `http://127.0.0.1:${(app.httpServer.address() as { port: number }).port}`;
    app.publish({ topic: 'devices', payload: [{ id: 'drone-1', type: 'drone', name: 'Drone 1' }] });
  });
  afterAll(() => {
    open.forEach((s) => s.close());
    app.incidents.stop();
    app.io.close();
    app.httpServer.close();
  });
  beforeEach(async () => {
    inc = (await request(app.app).post('/api/incidents').send({ name: 'Warehouse fire', ownerName: 'Olga' })).body;
  });

  const join_ = async (name: string, team?: string, joinId = `j${++n}`): Promise<SessionGrant> =>
    (await request(app.app).post('/api/incidents/join').send({ inviteToken: inc.inviteToken, joinId, name, team, role: 'field' })).body;

  interface Client { s: Socket; init: InitPayload; events: IncidentEvent[]; live: LiveSample[]; do: (c: IncidentCommandBody, opId?: string) => Promise<IncidentAck> }
  const connect = (token: string, extra: object = {}): Promise<Client> =>
    new Promise((resolve, reject) => {
      const s = ioc(`${url}/incident`, { auth: { token, ...extra }, transports: ['websocket'], reconnection: false, forceNew: true });
      open.push(s);
      const c = { s, events: [], live: [] } as unknown as Client;
      c.do = (cmd, opId = `op${++n}`) => new Promise((r) => s.emit('cmd', { ...cmd, opId }, r));
      s.on('event', (e: IncidentEvent) => c.events.push(e));
      s.on('live', (l: LiveSample[]) => c.live.push(...l));
      s.on('init', (init: InitPayload) => resolve(Object.assign(c, { init })));
      s.on('connect_error', reject);
    });
  const settle = () => new Promise((r) => setTimeout(r, 130));
  const say = (messageId: string, body = 'hi', audience: object = { kind: 'all' }) => ({ type: 'message.send', messageId, audience, body, urgent: false }) as IncidentCommandBody;

  it('joins once however often the same form is sent, and rejects bad links', async () => {
    const [a, b] = await Promise.all([join_('Fay', 'Fire', 'same'), join_('Fay', 'Fire', 'same')]);
    expect(a.participantId).toBe(b.participantId);
    expect((await request(app.app).get('/api/incidents/invite/nope')).status).toBe(404);
    expect((await request(app.app).post('/api/incidents/join').send({ inviteToken: 'nope', joinId: 'x', name: 'E', role: 'field' })).status).toBe(404);
    await expect(connect('nope')).rejects.toThrow('ended');
  });

  it('records the sender, applies an opId once and replays only what was missed', async () => {
    const owner = await connect(inc.session.token);
    const g = await join_('Fay', 'Fire');
    const fay = await connect(g.token);
    const first = await fay.do(say('m1'), 'op-1');
    expect(await fay.do(say('m1-other-id'), 'op-1')).toEqual(first);
    await settle();
    expect(owner.events.filter((e) => e.type === 'message.sent')).toHaveLength(1);
    expect(owner.events.find((e) => e.type === 'message.sent')!.actor).toMatchObject({ id: g.participantId, name: 'Fay', team: 'Fire' });
    fay.s.close();
    await settle();
    await owner.do(say('m2', 'while away'));
    const back = await connect(g.token, { lastSeq: first.seq });
    expect(back.init.events.every((e) => e.seq > first.seq!)).toBe(true);
    expect(back.init.events.some((e) => e.type === 'message.sent' && e.data.body === 'while away')).toBe(true);
  });

  it('keeps private and team messages away from everyone else', async () => {
    const owner = await connect(inc.session.token);
    const [f, h, p] = await Promise.all([join_('Fay', 'Fire'), join_('Hal', 'Hazmat'), join_('Pat', 'Police')]);
    const [fay, hal, pat] = await Promise.all([connect(f.token), connect(h.token), connect(p.token)]);
    await fay.do(say('private', 'to hal', { kind: 'people', ids: [h.participantId] }));
    await owner.do(say('team', 'hazmat only', { kind: 'team', team: 'Hazmat' }));
    await settle();
    const seen = (c: Client) => c.events.filter((e) => e.type === 'message.sent').map((e) => (e.data as { messageId: string }).messageId);
    expect(seen(hal)).toEqual(['private', 'team']);
    expect(seen(pat)).toEqual([]);
    expect(seen(owner)).toEqual(['team']);
    expect((await connect(p.token)).init.events.some((e) => e.type === 'message.sent')).toBe(false);
    // A team is only a typed name. Taking it later does not open what that team was told before.
    const late = await connect((await join_('Eve', 'Hazmat')).token);
    expect(late.init.events.some((e) => e.type === 'message.sent')).toBe(false);
    expect(await pat.do({ type: 'message.receipt', messageId: 'private', state: 'read' })).toMatchObject({ ok: false });
  });

  it('relays telemetry of attached drones, without the raw video address', async () => {
    const owner = await connect(inc.session.token);
    app.publish({ topic: topic('flytbase', 'drone-1', 'battery'), payload: { percent: 50 } });
    app.publish({ topic: topic('flytbase', 'drone-1', 'video'), payload: { enabled: true, url: 'http://secret' } });
    app.publish({ topic: topic('flytbase', 'drone-9', 'battery'), payload: { percent: 1 } });
    await settle();
    expect(owner.live.map((l) => [l.deviceId, l.attribute, l.payload])).toEqual([['drone-1', 'battery', { percent: 50 }], ['drone-1', 'video', { enabled: true }]]);
    await owner.do({ type: 'drone.detach', deviceId: 'drone-1' });
    app.publish({ topic: topic('flytbase', 'drone-1', 'battery'), payload: { percent: 49 } });
    await settle();
    expect(owner.live).toHaveLength(2);
  });

  it('ending cuts everyone off and leaves a record that nothing can change', async () => {
    const g = await join_('Fay', 'Fire');
    const [owner, fay] = [await connect(inc.session.token), await connect(g.token)];
    expect(await fay.do({ type: 'incident.end' })).toMatchObject({ ok: false });
    expect((await request(app.app).get(`/api/review/${inc.reviewToken}`)).status).toBe(409);
    await fay.do(say('m1', 'Pull back'));
    const gone = new Promise((r) => fay.s.on('disconnect', r));
    const ack = await owner.do({ type: 'incident.end' });
    expect(ack.reviewToken).toBeTruthy();
    await gone;
    app.publish({ topic: topic('flytbase', 'drone-1', 'battery'), payload: { percent: 3 } });
    await settle();
    expect(fay.live).toHaveLength(0);
    await expect(connect(g.token)).rejects.toThrow('ended');
    expect((await request(app.app).get(`/api/incidents/invite/${inc.inviteToken}`)).status).toBe(410);
    expect((await request(app.app).put('/api/incident/photos/x').set('authorization', `Bearer ${g.token}`).send('x')).status).toBe(401);

    for (const token of [inc.reviewToken, ack.reviewToken!]) {
      const res = await request(app.app).get(`/api/review/${token}`);
      expect(res.body.integrity).toMatchObject({ ok: true });
      expect(res.body.events.at(-1).type).toBe('incident.ended');
    }
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      expect((await request(app.app)[method](`/api/review/${inc.reviewToken}`)).status).toBe(405);
    }
    const file = join(dataDir, `${inc.incidentId}.jsonl`);
    const before = readFileSync(file, 'utf8');
    chmodSync(file, 0o666);
    writeFileSync(file, before.replace('Pull back', 'Go in...'));
    expect((await request(app.app).get(`/api/review/${inc.reviewToken}`)).body.integrity).toMatchObject({ ok: false });
    writeFileSync(file, before);
  });

  it('notices a photo that was swapped after the incident', async () => {
    const owner = await connect(inc.session.token);
    await owner.do({ type: 'report.create', reportId: 'r1', note: 'roof', photoExpected: true });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);
    const put = await request(app.app).put('/api/incident/photos/r1').set('authorization', `Bearer ${inc.session.token}`).set('content-type', 'image/jpeg').send(jpeg);
    expect(put.status).toBe(201);
    await owner.do({ type: 'incident.end' });
    const ok = async () => (await request(app.app).get(`/api/review/${inc.reviewToken}`)).body.integrity.ok;
    expect(await ok()).toBe(true);
    writeFileSync(join(dataDir, inc.incidentId, 'photos', 'r1'), Buffer.from([0xff, 0xd8, 0xff, 9]));
    expect(await ok()).toBe(false);
  });

  it('keeps when something was done apart from when it arrived', async () => {
    const owner = await connect(inc.session.token);
    const g = await join_('Fay');
    const fay = await connect(g.token);
    await fay.do({ ...say('old', 'All clear here'), ageMs: 1_200_000 } as never);
    await fay.do({ ...say('new'), ageMs: 300 } as never);
    await settle();
    const [a, b] = owner.events.filter((e) => e.type === 'message.sent');
    expect(a.serverTs - a.madeAt!).toBe(1_200_000);
    expect(b.madeAt).toBeUndefined();
  });

  it('refuses an edit of a shape that has changed since', async () => {
    const owner = await connect(inc.session.token);
    const p = (d: number) => [{ lat: 1, lng: 1 }, { lat: 1 + d, lng: 1 }, { lat: 1, lng: 1 + d }];
    await owner.do({ type: 'annotation.create', annotationId: 'z', kind: 'area', purpose: 'nogo', label: 'Tank', points: p(1) });
    expect(await owner.do({ type: 'annotation.update', annotationId: 'z', points: p(5), baseVersion: 1 })).toMatchObject({ ok: true });
    expect(await owner.do({ type: 'annotation.update', annotationId: 'z', points: p(1.25), baseVersion: 1 })).toMatchObject({ ok: false });
    expect(await owner.do({ type: 'annotation.remove', annotationId: 'z', baseVersion: 1 })).toMatchObject({ ok: false });
  });

  it('brings in only the chosen drones, and later ones only when the owner says so', async () => {
    const drones = (ids: number[]) => app.publish({ topic: 'devices', payload: ids.map((i) => ({ id: `drone-${i}`, type: 'drone', name: `Drone ${i}` })) });
    drones([1, 2]);
    const r = (await request(app.app).post('/api/incidents').send({ name: 'x', ownerName: 'O', drones: ['drone-2'] })).body as CreateIncidentResponse;
    drones([1, 2, 3]);
    const owner = await connect(r.session.token);
    expect(Object.keys(reduceAll(owner.init.events).drones)).toEqual(['drone-2']);
    const others = await request(app.app).get('/api/incident/other-drones').set('authorization', `Bearer ${r.session.token}`);
    expect(others.body.map((d: { id: string }) => d.id)).toEqual(['drone-1', 'drone-3']);
    expect(await owner.do({ type: 'drone.attach', deviceId: 'drone-3' })).toMatchObject({ ok: true });
    drones([1]);
  });

  it('lets the operator close an incident whose owner is gone, and nobody else', async () => {
    expect((await request(app.app).post('/api/incidents/end').send({ reviewToken: inc.inviteToken })).status).toBe(404);
    expect((await request(app.app).post('/api/incidents/end').send({ reviewToken: inc.reviewToken })).status).toBe(200);
    await expect(connect(inc.session.token)).rejects.toThrow('ended');
  });

  it('keeps the record with the operator after a hand-over', async () => {
    const owner = await connect(inc.session.token);
    const g = await join_('Police lead');
    const p = await connect(g.token);
    await owner.do({ type: 'owner.transfer', to: g.participantId });
    expect((await p.do({ type: 'incident.end' })).reviewToken).toBeUndefined();
    expect((await request(app.app).get(`/api/review/${inc.reviewToken}`)).status).toBe(200);
  });

  it('never writes a raw token to disk', () => {
    const all = readdirSync(dataDir).filter((f) => /json/.test(f)).map((f) => readFileSync(join(dataDir, f), 'utf8')).join('');
    for (const t of [inc.inviteToken, inc.reviewToken, inc.session.token]) expect(all).not.toContain(t);
  });

  it('annotation edits are versions, and a late joiner gets the newest', async () => {
    const owner = await connect(inc.session.token);
    const p = (d: number) => [{ lat: 1, lng: 1 }, { lat: 1 + d, lng: 1 }, { lat: 1, lng: 1 + d }];
    await owner.do({ type: 'annotation.create', annotationId: 'z', kind: 'area', purpose: 'nogo', label: 'Tank', points: p(1) });
    await owner.do({ type: 'annotation.update', annotationId: 'z', points: p(2) });
    const late = await connect((await join_('Late')).token);
    const a = reduceAll(late.init.events).annotations.z;
    expect(a).toMatchObject({ version: 2, points: p(2), label: 'Tank' });
  });
});

it('hash is over the event without its own hash', () => {
  const log = new EventLog(join(tmp(), 'a.jsonl'));
  const { hash, ...rest } = log.append('incident.ended', SYSTEM, {});
  expect(hashEvent(rest as never)).toBe(hash);
});
