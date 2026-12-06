/** The frame preloads' cost against each runner's baseline (#922; perf.spec.ts, "frame preloads"): its margin, and the update command taking it in. */
import { describe, expect, it } from 'vitest';
import { framePreloadsLimit, withMeasured, type Baselines } from '../e2e/baselines';

describe('the frame preloads’ baseline (#922)', () => {
  it('lets the cost grow by half, or 15 ms or 5 MB, whichever is more', () => {
    expect([framePreloadsLimit(25.5, 'ms'), framePreloadsLimit(40.1, 'ms'), framePreloadsLimit(8.3, 'MB')]).toEqual([40.5, 60.2, 13.3]);
    expect([framePreloadsLimit(33.7, 'ms'), framePreloadsLimit(39.4, 'ms'), framePreloadsLimit(11.8, 'MB')]).toEqual([50.6, 59.1, 17.7]);
    expect(framePreloadsLimit(0, 'ms')).toBe(15);
  });

  it('a run that measured only it: its runner takes it, and keeps launch and memory', () => {
    const before: Baselines = { 'linux-x64-x11': { from: 'CI run 1', date: '2026-10-01', launch: 4.4, memoryMb: { main: 110 } } };
    const frames = { pageLoadMs: 30, firstScriptMs: 41, memoryMb: 9 };
    expect(withMeasured(before, { runner: 'linux-x64-x11', framePreloads: frames }, 'CI run 3', '2026-12-05')['linux-x64-x11']).toEqual({ from: 'CI run 3', date: '2026-12-05', launch: 4.4, memoryMb: { main: 110 }, framePreloads: frames });
  });
});
