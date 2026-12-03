import { describe, expect, it } from 'vitest';
import { centeredOn, rescale, SETTINGS_SIZE, settingsSize, type SettingsSizing } from '../../src/main/settings-size';

const desktop = { x: 0, y: 0, width: 1920, height: 1040 };
const laptop = { x: 0, y: 0, width: 1366, height: 728 };
const tiny = { x: 0, y: 0, width: 800, height: 560 };

describe('settingsSize', () => {
  it.each([
    ['100% is the size it always was', 1, desktop, { width: 860, height: 620 }, { width: 640, height: 440 }],
    ['90% is smaller by as much', 0.9, desktop, { width: 774, height: 558 }, { width: 576, height: 396 }],
    ['125% grows, and so does the smallest size', 1.25, desktop, { width: 1075, height: 775 }, { width: 800, height: 550 }],
    ['150% on a big screen', 1.5, desktop, { width: 1290, height: 930 }, { width: 960, height: 660 }],
    ['150% on a laptop stops at the screen', 1.5, laptop, { width: 1290, height: 728 }, { width: 960, height: 660 }],
    ['a screen smaller than the smallest size', 1.5, tiny, { width: 800, height: 560 }, { width: 800, height: 560 }],
  ])('%s', (_name, scale, area, size, min) => {
    expect(settingsSize(SETTINGS_SIZE, scale, area)).toEqual({ size, min });
  });

  it('never opens under the smallest size', () => {
    expect(settingsSize({ width: 100, height: 100 }, 1.25, desktop).size).toEqual({ width: 800, height: 550 });
  });
});

describe('centeredOn', () => {
  const size = { width: 860, height: 620 };
  it.each([
    ['over the window it came from', { x: 200, y: 100, width: 1280, height: 800 }, { x: 410, y: 190 }],
    ['kept on the screen at the left and top', { x: -300, y: -200, width: 600, height: 400 }, { x: 0, y: 0 }],
    ['kept on the screen at the right and bottom', { x: 1700, y: 900, width: 600, height: 400 }, { x: 1060, y: 420 }],
  ])('%s', (_name, around, at) => {
    expect(centeredOn(around, size, desktop)).toEqual({ ...size, ...at });
  });

  it('on a second screen, stays on it', () => {
    const second = { x: 1920, y: -200, width: 2560, height: 1400 };
    expect(centeredOn({ x: 1900, y: -250, width: 400, height: 300 }, size, second)).toEqual({ ...size, x: 1920, y: -200 });
  });
});

describe('rescale', () => {
  const opened: SettingsSizing = { scale: 1, wanted: SETTINGS_SIZE, given: SETTINGS_SIZE };
  const at = (size: { width: number; height: number }) => ({ x: 100, y: 50, ...size });

  /** Change the interface size step by step, the window being what it was last given. */
  const through = (scales: number[], area = desktop) => {
    let sizing = opened;
    let bounds = at(sizing.given);
    for (const scale of scales) ({ sizing, bounds } = rescale(sizing, bounds, scale, area));
    return bounds;
  };

  it('grows with the interface size, and its smallest size too', () => {
    const next = rescale(opened, at(SETTINGS_SIZE), 1.5, desktop);
    expect(next.bounds).toMatchObject({ width: 1290, height: 930 });
    expect(next.min).toEqual({ width: 960, height: 660 });
  });

  it.each([
    ['a big screen', desktop],
    ['a laptop it was clamped on', laptop],
    ['a screen it never fit at 150%', tiny],
  ])('comes back to its size on %s', (_name, area) => {
    expect(through([1.5, 0.9, 1.25, 1], area)).toMatchObject(settingsSize(SETTINGS_SIZE, 1, area).size);
  });

  it('keeps a size you gave it, in proportion', () => {
    expect(rescale(opened, at({ width: 1000, height: 700 }), 1.25, desktop).bounds).toMatchObject({ width: 1250, height: 875 });
  });

  it('takes the OS rounding a pixel or two as untouched', () => {
    const big = rescale(opened, at(SETTINGS_SIZE), 1.5, laptop);
    const back = rescale(big.sizing, { ...big.bounds, height: big.bounds.height - 2 }, 1, laptop);
    expect(back.bounds).toMatchObject(SETTINGS_SIZE);
  });

  it('stays centered where it was', () => {
    const next = rescale(opened, { x: 400, y: 200, ...SETTINGS_SIZE }, 1.25, desktop);
    // To the pixel: a window can't sit on half of one.
    expect(Math.abs(next.bounds.x + next.bounds.width / 2 - 830)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(next.bounds.y + next.bounds.height / 2 - 510)).toBeLessThanOrEqual(0.5);
  });
});
