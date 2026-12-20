import { http, must, StackDown, type SimState } from '../lib/api.ts';
import { UI } from '../lib/config.ts';
import { sleep, until } from '../lib/util.ts';
import { streamReady } from '../lib/whep.ts';
import type { Diary } from './diary.ts';

interface Device {
  id: string;
  type: string;
  name: string;
}

const HOME = { latitude: 18.5613, longitude: 73.6944, step: 0.001423 };

/** drone-N plays clip N, and starts again after the last one. */
export const clipOf = (droneId: string): number => ((Number(droneId.split('-')[1]) - 1) % 4) + 1;

export async function drones(): Promise<Device[]> {
  return (await must<{ devices: Device[] }>('GET', '/devices')).devices.filter((d) => d.type === 'drone');
}

/**
 * Puts the shared world back: no faults, normal fields, four drones on their docks, video on.
 * Drone ids come from a counter in the simulator, so a removed drone cannot return under its old id.
 * If one is missing we add new ones until the four clips are covered again, and drop the rest.
 */
export async function resetWorld(): Promise<string[]> {
  await must('DELETE', '/control/fault');
  await must('POST', '/control/fields', {});
  const keep = new Map<number, string>();
  for (let tries = 0; tries < 8; tries++) {
    keep.clear();
    for (const d of await drones()) if (!keep.has(clipOf(d.id))) keep.set(clipOf(d.id), d.id);
    if (keep.size === 4) break;
    const free = [0, 1, 2, 3].find((i) => !keep.has(i + 1)) ?? 0;
    await must('POST', '/control/drones', { latitude: HOME.latitude, longitude: HOME.longitude + HOME.step * free });
  }
  const fleet = [1, 2, 3, 4].map((c) => keep.get(c)).filter((x): x is string => Boolean(x));
  for (const d of await drones()) if (!fleet.includes(d.id)) await must('DELETE', `/control/drones/${d.id}`);
  if (fleet.length !== 4) throw new StackDown('Could not get four drones with four different clips');

  await must('POST', '/control/sim', { action: 'reset' });
  await must('POST', '/control/sim', { action: 'start', speed: 1 });
  await must('POST', '/control/video', { action: 'start' });

  const ok = await until(async () => {
    const h = await http<{ simulator: string; video: string }>('GET', '/health');
    if (h.body.simulator !== 'connected' || h.body.video !== 'up') return false;
    const s = await http<SimState>('GET', '/control/state');
    const list = Object.values(s.body.drones ?? {});
    return s.body.running && list.length === 4 && list.every((d) => d.status === 'standby' && d.battery > 99);
  }, 30_000, 300);
  if (!ok) throw new StackDown('The stack did not become healthy within 30 s');

  // A stream that a fault took away needs a moment to come back. Wait for it at the video server.
  for (const id of fleet) {
    const ready = await until(async () => (await streamReady(id)).ready, 45_000, 700);
    if (!ready) throw new StackDown(`The video of ${id} did not come back within 45 s`);
  }
  return fleet;
}

export async function stackReachable(): Promise<string | undefined> {
  try {
    const h = await http<{ status: string; simulator: string; video: string }>('GET', '/health');
    if (h.status !== 200) return `API health answered ${h.status}`;
    const page = await fetch(UI, { signal: AbortSignal.timeout(5000) });
    if (!page.ok) return `The product page answered ${page.status}`;
    return undefined;
  } catch (e) {
    return String(e);
  }
}

/** Faults and flights, written into the diary so the oracles know what to expect. */
export class World {
  constructor(
    readonly fleet: string[],
    private diary: Diary,
    private serverNow: () => number,
  ) {}

  async fault(kind: string, opts: { deviceId?: string; seconds?: number; value?: number } = {}): Promise<void> {
    const from = this.serverNow();
    const detail = [opts.deviceId, opts.value !== undefined ? `value ${opts.value}` : '', opts.seconds ? `${opts.seconds} s` : ''].filter(Boolean).join(', ');
    // Written down before it happens, so nothing it causes can be taken for a defect.
    const f = { kind, deviceId: opts.deviceId, value: opts.value, from, to: opts.seconds ? from + opts.seconds * 1000 : kind === 'socket-kick' ? from : undefined };
    this.diary.faults.push(f);
    this.diary.note('World', `fault ${kind}${detail ? ` (${detail})` : ''} starts`);
    const r = await must<{ faults: { kind: string; until: number | null }[] }>('POST', '/control/fault', { kind, ...opts });
    const mine = r.faults.filter((x) => x.kind === kind).at(-1);
    if (mine?.until) f.to = mine.until;
  }

  async clearFaults(): Promise<void> {
    await must('DELETE', '/control/fault');
    const now = this.serverNow();
    for (const f of this.diary.faults) if (f.to === undefined || f.to > now) f.to = now;
    this.diary.note('World', 'all faults cleared');
  }

  async takeoff(deviceId: string): Promise<void> {
    this.diary.note('World', `${deviceId} takes off`);
    await must('POST', '/control/command', { deviceId, type: 'takeoff' });
  }

  async land(deviceId: string): Promise<void> {
    this.diary.note('World', `${deviceId} is told to land`);
    await must('POST', '/control/command', { deviceId, type: 'land' });
  }

  async speed(speed: number): Promise<void> {
    this.diary.note('World', `time runs ${speed} times as fast`);
    await must('POST', '/control/sim', { action: 'start', speed });
  }

  async fields(body: { extra?: string[]; drop?: string[] }): Promise<void> {
    this.diary.note('World', `drones report other fields: ${JSON.stringify(body)}`);
    await must('POST', '/control/fields', body);
  }

  async addDrone(name: string): Promise<string> {
    const r = await must<{ drone: { id: string } }>('POST', '/control/drones', { name, latitude: 18.5626, longitude: 73.6958 });
    this.diary.note('World', `${r.drone.id} (${name}) is added to the simulator`);
    this.diary.dronesAdded.push({ id: r.drone.id, at: this.serverNow() });
    return r.drone.id;
  }

  async removeDrone(id: string): Promise<void> {
    this.diary.dronesRemoved.push({ id, at: this.serverNow() });
    this.diary.note('World', `${id} is removed from the simulator`);
    await must('DELETE', `/control/drones/${id}`);
  }

  async video(action: 'start' | 'stop', deviceId: string): Promise<void> {
    const now = this.serverNow();
    if (action === 'stop') this.diary.faults.push({ kind: 'video-stopped', deviceId, from: now });
    this.diary.note('World', `video of ${deviceId}: ${action}`);
    await must('POST', '/control/video', { action, deviceId });
    if (action === 'start') for (const f of this.diary.faults) if (f.kind === 'video-stopped' && f.deviceId === deviceId && !f.to) f.to = this.serverNow();
  }

  wait(ms: number): Promise<void> {
    return sleep(ms);
  }
}
