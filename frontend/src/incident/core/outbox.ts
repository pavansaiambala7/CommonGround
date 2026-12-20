import type { IncidentAck, IncidentCommand, IncidentCommandBody } from '@cockpit/protocol';
import { bug } from '../../bugs';
import { api, ApiError } from './session';
import { useIncident, type Queued } from './store';
import { readJson, uid, writeJson } from './util';

interface Sender {
  readonly ready: boolean;
  send(c: IncidentCommand): Promise<IncidentAck>;
}

const PARALLEL = 4;
/** Lower goes first. When the link is poor, the order to pull back must not wait behind a read receipt (§8.3). */
function priority(c: IncidentCommandBody): number {
  if (c.type === 'message.send') return c.urgent ? 0 : 1;
  return c.type === 'message.receipt' ? 3 : 2;
}

/**
 * Everything a person does goes through here. It is written to the device first, then sent, and only
 * forgotten once the server has confirmed it. A retry reuses the same opId, so it lands exactly once.
 */
export class Outbox {
  private items: Queued[];
  private flying = new Set<string>();
  private photos: string[];
  private uploading = false;
  /** Photos by report id. The copy on the device is only for after a reload, and may not fit. */
  private images = new Map<string, string>();
  private waiters = new Map<string, (a: IncidentAck) => void>();
  private readonly key: string;

  constructor(
    private link: Sender,
    private session: { token: string; incidentId: string; participantId: string },
  ) {
    this.key = `lir.outbox.${session.incidentId}.${session.participantId}`;
    this.items = readJson<Queued[]>(this.key, []);
    this.photos = readJson<string[]>(`${this.key}.photos`, []);
    this.publish();
  }

  private publish(): void {
    writeJson(this.key, this.items.length ? this.items : undefined);
    useIncident.setState({ outbox: this.items });
  }

  /** Queues an action. The promise settles when the server has accepted or refused it. */
  add(cmd: IncidentCommandBody): Promise<IncidentAck> {
    const item: Queued = { opId: uid(), cmd, at: Date.now() };
    if (bug('B01') && cmd.type === 'message.send' && !this.link.ready) {
      useIncident.setState((s) => ({ sentOnlyLocally: [...s.sentOnlyLocally, item] }));
      return Promise.resolve({ ok: true });
    }
    this.items = [...this.items, item];
    this.publish();
    this.flush();
    return new Promise((resolve) => this.waiters.set(item.opId, resolve));
  }

  addPhoto(reportId: string, dataUrl: string): void {
    this.images.set(reportId, dataUrl);
    writeJson(`${this.key}.photo.${reportId}`, dataUrl);
    this.photos = [...this.photos, reportId];
    writeJson(`${this.key}.photos`, this.photos);
    this.flush();
  }

  /** Called after every (re)connect. Anything without a confirmation is sent again. */
  resume(): void {
    if (bug('B08')) {
      this.items = this.items.map((i) => (i.cmd.type === 'message.send' ? { ...i, opId: uid(), cmd: { ...i.cmd, messageId: uid() } } : i));
      this.publish();
    }
    this.flying.clear();
    this.flush();
  }

  flush(): void {
    if (!this.link.ready) return;
    const waiting = this.items.filter((i) => !i.error && !this.flying.has(i.opId)).sort((a, b) => priority(a.cmd) - priority(b.cmd));
    for (const item of waiting.slice(0, Math.max(0, PARALLEL - this.flying.size))) void this.sendOne(item);
    // Something refused for good stays on the list until the person removes it. It must not hold up the photos.
    if (this.items.every((i) => i.error)) void this.uploadNext();
  }

  private async sendOne(item: Queued): Promise<void> {
    this.flying.add(item.opId);
    let ack: IncidentAck | null = null;
    try {
      ack = await this.link.send({ ...item.cmd, opId: item.opId, ageMs: Math.max(0, Date.now() - item.at) });
    } catch {
      // No answer in time. It may or may not have arrived: keep it and send the same opId again.
    }
    this.flying.delete(item.opId);
    if (ack) {
      const quiet = item.cmd.type === 'message.receipt' || ack.ok;
      this.items = quiet ? this.items.filter((i) => i.opId !== item.opId) : this.items.map((i) => (i.opId === item.opId ? { ...i, error: ack!.error ?? 'refused' } : i));
      this.publish();
      this.waiters.get(item.opId)?.(ack);
      this.waiters.delete(item.opId);
    }
    this.flush();
  }

  discard(opId: string): void {
    this.items = this.items.filter((i) => i.opId !== opId);
    this.publish();
  }

  /** Photos wait until every message has gone out. */
  private async uploadNext(): Promise<void> {
    const reportId = this.photos[0];
    if (!reportId || this.uploading) return;
    this.uploading = true;
    const photoKey = `${this.key}.photo.${reportId}`;
    const dataUrl = this.images.get(reportId) ?? readJson<string | null>(photoKey, null);
    let done = !dataUrl;
    try {
      if (dataUrl) await api.uploadPhoto(this.session.token, reportId, await (await fetch(dataUrl)).blob());
      done = true;
    } catch (e) {
      // 4xx will not get better by trying again; anything else will.
      done = e instanceof ApiError && e.status >= 400 && e.status < 500;
    }
    this.uploading = false;
    if (done) {
      this.images.delete(reportId);
      this.photos = this.photos.filter((p) => p !== reportId);
      writeJson(`${this.key}.photos`, this.photos.length ? this.photos : undefined);
      writeJson(photoKey, undefined);
      this.flush();
    } else {
      setTimeout(() => this.flush(), 3000);
    }
  }
}

/** Shrinks a camera picture to about 150–250 KB before it goes anywhere near the network. */
export async function compressPhoto(file: File, maxSide = 1280, quality = 0.7): Promise<string> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', quality);
}
