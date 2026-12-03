import { describe, expect, it } from 'vitest';
import { atLeastTall, atLeastWide, browserMinSize, keptInside, miniMinSize, placeOnDisplays } from '../../src/main/bounds';

const laptop = { x: 0, y: 0, width: 1440, height: 860 };
const monitor = { x: 1440, y: -200, width: 2560, height: 1400 };
const saved = { x: 2000, y: 100, width: 1200, height: 800, maximized: false };

describe('placeOnDisplays', () => {
  it('keeps a window that is still on a display', () => {
    expect(placeOnDisplays(saved, [laptop, monitor])).toEqual(saved);
  });

  it('keeps a window that hangs off an edge but can still be grabbed', () => {
    const partly = { ...saved, x: -900 };
    expect(placeOnDisplays(partly, [laptop])).toEqual(partly);
  });

  it('brings back a window whose monitor is gone, centered and shrunk to fit', () => {
    expect(placeOnDisplays({ ...saved, width: 1600, height: 1000 }, [laptop])).toEqual({
      x: 0,
      y: 0,
      width: 1440,
      height: 860,
      maximized: false,
    });
    expect(placeOnDisplays(saved, [laptop])).toEqual({ ...saved, x: 120, y: 30 });
  });

  it('rescues a window whose title bar is above the top of every display', () => {
    expect(placeOnDisplays({ ...saved, x: 100, y: -790 }, [laptop]).y).toBe(30);
  });
});

describe('browserMinSize', () => {
  it.each([
    ['100% is the size it always was', 1, laptop, 480],
    ['90% can be shorter by as much', 0.9, laptop, 432],
    ['125% grows in height', 1.25, laptop, 600],
    ['150%', 1.5, laptop, 720],
    ['150% on a screen too short for it stops at the screen', 1.5, { ...laptop, height: 680 }, 680],
  ])('%s', (_name, scale, area, height) => {
    // The width stays, so two windows still sit side by side.
    expect(browserMinSize(scale, area)).toEqual({ width: 720, height });
  });
});

describe('atLeastTall', () => {
  const small = { x: 100, y: 100, width: 720, height: 480, maximized: false };
  it.each([
    ['a window tall enough is left alone', { ...small, height: 800 }, { y: 100, height: 800 }],
    ['grows downward where there is room', small, { y: 100, height: 720 }],
    ['moves up rather than hang below the screen', { ...small, y: 380 }, { y: 140, height: 720 }],
  ])('%s', (_name, bounds, expected) => {
    expect(atLeastTall(bounds, 720, laptop)).toEqual({ ...bounds, ...expected });
  });

  it('never moves above its screen', () => {
    const second = { x: 1440, y: -200, width: 2560, height: 700 };
    expect(atLeastTall({ ...small, x: 1500, y: 100 }, 700, second).y).toBe(-200);
  });
});

describe('keptInside', () => {
  const window = { width: 480, height: 480 };
  it.each([
    ['a card that fits stays where it is', { x: 100, y: 40, width: 344, height: 300 }, { x: 100, y: 40 }],
    ['past the right edge, it moves left', { x: 248, y: 40, width: 344, height: 300 }, { x: 136, y: 40 }],
    ['past the bottom, it moves up', { x: 100, y: 40, width: 344, height: 450 }, { x: 100, y: 30 }],
    ['wider than the window, it starts at its edge', { x: 248, y: 40, width: 600, height: 300 }, { x: 0, y: 40 }],
  ])('%s', (_name, card, at) => {
    expect(keptInside(card, window)).toEqual({ ...card, ...at });
  });
});

describe('a mini window’s smallest size', () => {
  it.each([
    ['100% is the size it always was', 1, laptop, 420],
    ['150% grows in width, as its bar does', 1.5, laptop, 630],
    ['150% on a screen too narrow for it stops at the screen', 1.5, { ...laptop, width: 600 }, 600],
  ])('%s', (_name, scale, area, width) => {
    expect(miniMinSize(scale, area)).toEqual({ width, height: 320 });
  });

  it.each([
    ['grows to the right where there is room', 100, 100],
    ['moves left rather than hang off the screen', 1000, 810],
  ])('%s', (_name, x, at) => {
    expect(atLeastWide({ x, y: 50, width: 420, height: 320 }, 630, laptop)).toEqual({ x: at, y: 50, width: 630, height: 320 });
  });
});
