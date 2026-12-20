import { describe, expect, it } from 'vitest';
import { reshape } from '../src/fields';

const battery = { topic: 'flytbase/drone-1/telemetry/battery', payload: { percent: 80, temperature: 30 } };
const pos = { topic: 'flytbase/drone-1/telemetry/global_position', payload: { position: { latitude: 1, gps_satellites: 18 } } };
const run = (extra: string[], drop: string[]) => reshape([battery, pos], { extra, drop }, 'flytbase', ['drone-1'], 5, true);

describe('reshape (FR-3.3)', () => {
  it('adds a field to a known attribute and a whole new attribute', () => {
    const out = run(['battery.cell_min', 'payload_temp'], []);
    expect(out[0].payload).toMatchObject({ percent: 80, cell_min: expect.any(Number) });
    expect(out[2]).toEqual({ topic: 'flytbase/drone-1/telemetry/payload', payload: { payload_temp: expect.any(Number) } });
    expect(run(['payload_temp'], [])[2]).toEqual(out[2]);
  });

  it('removes a field, nested or not, and leaves the original alone', () => {
    const out = run([], ['battery.temperature', 'global_position.position.gps_satellites']);
    expect(out[0].payload).toEqual({ percent: 80 });
    expect(out[1].payload).toEqual({ position: { latitude: 1 } });
    expect(battery.payload.temperature).toBe(30);
  });
});
