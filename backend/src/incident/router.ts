import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { IncidentManager } from './manager.js';
import { BadRequest } from './validate.js';

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/** Looks at the bytes, not the header: only real JPEG, PNG or WebP images are stored. */
function imageType(b: Buffer): string | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.length > 8 && b.subarray(1, 4).toString() === 'PNG') return 'image/png';
  if (b.length > 12 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

const bearer = (req: Request) => /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1];

export function incidentRouter(m: IncidentManager, whepBase: string): Router {
  const r = Router();

  const guard = (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (!(e instanceof BadRequest)) return next(e);
      res.status(e.message === 'ended' ? 410 : e.message === 'unknown link' ? 404 : 400).json({ error: e.message });
    }
  };

  /** 401 also covers "the incident has ended": an old session is simply no longer a key to anything. */
  const withSession = (req: Request) => {
    const s = m.session(bearer(req));
    if (!s || s.inc.state.participants[s.participantId]?.leftAt) return null;
    return s;
  };

  // ---- bringing people in ----
  r.post('/incidents', guard((req, res) => res.status(201).json(m.create(req.body))));
  r.get('/incidents/invite/:token', guard((req, res) => {
    const info = m.invite(req.params.token);
    if (!info) return res.status(404).json({ error: 'unknown link' });
    return res.status(info.status === 'ended' ? 410 : 200).json(info);
  }));
  r.post('/incidents/join', guard((req, res) => res.json(m.join(req.body))));

  /** For the operator when the owner's phone or browser is gone. The key to the record is the proof. */
  r.post('/incidents/end', guard((req, res) => (m.endByOperator(String(req.body?.reviewToken ?? '')) ? res.json({ ok: true }) : res.status(404).json({ error: 'unknown link or already ended' }))));
  r.get('/incident/other-drones', guard((req, res) => {
    const s = withSession(req);
    if (!s || s.inc.state.ownerId !== s.participantId) return res.status(401).json({ error: 'not allowed' });
    return res.json(m.otherDrones(s.inc));
  }));

  // ---- photos ----
  const photoPath = (incidentId: string, reportId: string) => join(m.photoDir(incidentId), reportId);

  r.put('/incident/photos/:reportId', express.raw({ type: () => true, limit: MAX_PHOTO_BYTES }), guard((req, res) => {
    const s = withSession(req);
    if (!s) return res.status(401).json({ error: 'not allowed' });
    const report = s.inc.state.reports[req.params.reportId];
    if (!report || report.by !== s.participantId) return res.status(404).json({ error: 'no such report' });
    if (report.photoId) return res.json({ ok: true });
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || !imageType(body)) throw new BadRequest('not an image');
    mkdirSync(m.photoDir(s.inc.id), { recursive: true });
    writeFileSync(photoPath(s.inc.id, report.id), body);
    s.inc.append('report.photo', s.inc.person(s.participantId), { reportId: report.id, photoId: report.id, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') });
    return res.status(201).json({ ok: true });
  }));

  const sendPhoto = (res: Response, incidentId: string, photoId: string) => {
    const file = photoPath(incidentId, photoId);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(photoId) || !existsSync(file)) return res.status(404).json({ error: 'no such photo' });
    const bytes = readFileSync(file);
    res.set({ 'content-type': imageType(bytes) ?? 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' });
    return res.send(bytes);
  };

  r.get('/incident/photos/:photoId', guard((req, res) => {
    const s = withSession(req);
    return s ? sendPhoto(res, s.inc.id, req.params.photoId) : res.status(401).json({ error: 'not allowed' });
  }));

  // ---- live video: the handshake goes through here, so access ends with the incident ----
  r.post('/incident/video/:deviceId', express.text({ type: 'application/sdp', limit: '64kb' }), guard(async (req, res) => {
    const s = withSession(req);
    if (!s) return res.status(401).json({ error: 'not allowed' });
    const { deviceId } = req.params;
    if (!s.inc.state.drones[deviceId]?.attached) return res.status(404).json({ error: 'no such drone' });
    let answer;
    try {
      answer = await fetch(`${whepBase}/${encodeURIComponent(deviceId)}/whep`, { method: 'POST', headers: { 'content-type': 'application/sdp' }, body: String(req.body) });
    } catch {
      return res.status(502).json({ error: 'video unavailable' });
    }
    const sdp = await answer.text();
    if (!answer.ok) return res.status(answer.status === 404 ? 404 : 502).json({ error: 'video unavailable' });
    const resource = answer.headers.get('location');
    const close = () => {
      if (resource) void fetch(new URL(resource, whepBase), { method: 'DELETE' }).catch(() => undefined);
    };
    // The incident may have ended while we were waiting for the media server.
    if (!s.inc.live || !s.inc.state.drones[deviceId]?.attached) {
      close();
      return res.status(401).json({ error: 'not allowed' });
    }
    m.trackVideo(s.inc.id, { participantId: s.participantId, deviceId, close });
    return res.type('application/sdp').send(sdp);
  }));

  // ---- the closed record: read only, there is no route that writes to it ----
  const closed = (req: Request, res: Response) => {
    const found = m.review(req.params.token);
    if (found === 'unknown') res.status(404).json({ error: 'unknown link' });
    else if (found === 'live') res.status(409).json({ error: 'still live' });
    else return found;
    return null;
  };
  r.get('/review/:token', guard((req, res) => {
    const f = closed(req, res);
    if (f) res.json({ incidentId: f.meta.id, events: f.events, integrity: { ...f.integrity, sealedHash: f.meta.sealed!.hash } });
  }));
  r.get('/review/:token/record.jsonl', guard((req, res) => {
    const f = closed(req, res);
    if (!f) return;
    res.set({ 'content-type': 'application/x-ndjson', 'content-disposition': `attachment; filename="incident-${f.meta.id}.jsonl"` });
    res.send(f.events.map((e) => `${JSON.stringify(e)}\n`).join(''));
  }));
  r.get('/review/:token/photos/:photoId', guard((req, res) => {
    const f = closed(req, res);
    return f && sendPhoto(res, f.meta.id, req.params.photoId);
  }));
  r.all('/review/*', (_req, res) => res.status(405).json({ error: 'the closed record is read-only' }));

  return r;
}
