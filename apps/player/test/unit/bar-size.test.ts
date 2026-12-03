import { describe, expect, it } from 'vitest';
import { barSizes } from '../../src/main/bar-size';

const screen = { width: 1920, height: 1040 };

describe('the player’s bar at Chord’s interface size', () => {
  it.each([
    ['100% is as it was', 1, 120, { height: 40, smallest: { width: 480, height: 320 }, controls: 120 }],
    ['90%', 0.9, 120, { height: 36, smallest: { width: 432, height: 316 }, controls: 134 }],
    ['150%: taller, a wider smallest window, the same room for the page', 1.5, 120, { height: 60, smallest: { width: 720, height: 340 }, controls: 80 }],
    ['150% beside Windows’ caption buttons', 1.5, 138, { height: 60, smallest: { width: 720, height: 340 }, controls: 92 }],
  ])('%s', (_name, scale, controls, expected) => {
    expect(barSizes(scale, controls, screen)).toEqual(expected);
  });

  it('never asks for more than the screen', () => {
    expect(barSizes(1.5, 120, { width: 640, height: 330 }).smallest).toEqual({ width: 640, height: 330 });
  });
});
