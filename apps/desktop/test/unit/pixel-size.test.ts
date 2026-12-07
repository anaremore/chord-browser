// #220: a capturePage() picture's size in device pixels, on Electron 45 (scale 1, pixels) and 46 (the screen's scale, DIPs).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pixelSize } from '../../src/main/pixel-size';

/** A picture as Electron gives it: getSize() at `scale` (DIPs), over a bitmap of `pixels`. */
const pictured = (scale: number, dip: [number, number]) => ({ getScaleFactors: () => [scale], getSize: () => ({ width: dip[0], height: dip[1] }) });

describe('a captured picture’s pixels', () => {
  it.each([
    { name: '45: scale 1, its size is its pixels', scale: 1, dip: [1280, 800], pixels: [1280, 800] },
    { name: '46 at 125%: 772 × 775 DIPs for 965 × 969 pixels (the probe’s)', scale: 1.25, dip: [772, 775], pixels: [965, 969] },
    { name: '46 at 150%', scale: 1.5, dip: [801, 601], pixels: [1202, 902] },
    { name: '46 at 200%: 468 × 468 DIPs for 936 × 936 pixels (the probe’s)', scale: 2, dip: [468, 468], pixels: [936, 936] },
    // A DIP size is its pixels' cut down (966 / 1.25 = 772.8 → 772), so rounding back misses by one: the bitmap settles it.
    { name: '46 at 125%, pixels the rounding misses: the bitmap’s length settles them', scale: 1.25, dip: [772, 775], pixels: [966, 970] },
    { name: '46 at 200%, an odd pixel count', scale: 2, dip: [468, 467], pixels: [937, 935] },
  ] as const)('$name', ({ scale, dip, pixels }) => {
    const image = pictured(scale, [dip[0], dip[1]]);
    expect(pixelSize(image, pixels[0] * pixels[1] * 4)).toEqual({ width: pixels[0], height: pixels[1] });
  });

  it('without the bitmap: the DIPs times the scale, rounded (a scale under 1 counts as 1)', () => {
    expect(pixelSize(pictured(1.25, [772, 775]))).toEqual({ width: 965, height: 969 });
    expect(pixelSize(pictured(2, [640, 400]))).toEqual({ width: 1280, height: 800 });
    expect(pixelSize(pictured(0.5, [640, 400]))).toEqual({ width: 640, height: 400 });
  });

  it('a bitmap no size near the DIPs fills: the rounded size, which the caller finds doesn’t fit', () => {
    expect(pixelSize(pictured(2, [468, 468]), 4)).toEqual({ width: 936, height: 936 });
  });

  it('Chord Player’s copy is the same function (the two apps share no main code)', () => {
    const body = (path: string) => readFileSync(join(import.meta.dirname, '../../..', path), 'utf8').replace(/^ \* .*has the same function.*\n/m, '');
    expect(body('player/src/main/pixel-size.ts')).toBe(body('desktop/src/main/pixel-size.ts'));
  });
});
