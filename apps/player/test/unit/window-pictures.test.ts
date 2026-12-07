// #220: the player's pictures on a scaled screen. capturePage() on Electron 46 keeps the screen's scale (getSize() in DIPs),
// so still()'s size tiers and capture()'s joined bitmap count device pixels.
import { MAX_STILL_CHARS } from '@chord/player-protocol';
import { describe, expect, it, vi } from 'vitest';

const created = vi.hoisted(() => [] as { length: number; size: unknown }[]);
vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  const nativeImage = { createFromBitmap: (bits: Buffer, size: unknown) => (created.push({ length: bits.length, size }), { toPNG: () => Buffer.from('png') }) };
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : k === 'nativeImage' ? nativeImage : any), has: () => true });
});
const { PlayerWindow } = await import('../../src/main/window');

/**
 * A picture as Electron 46 gives it: `px` device pixels at `scale`, getSize() in DIPs (cut down). A JPEG over 1100 px wide
 * is too long for the channel. `log` gets each resize's width and each toBitmap()'s options.
 */
function picture(scale: number, px: { width: number; height: number }, log: unknown[]): unknown {
  return {
    isEmpty: () => false,
    getSize: () => ({ width: Math.floor(px.width / scale), height: Math.floor(px.height / scale) }),
    getScaleFactors: () => [scale],
    resize({ width }: { width: number }) {
      log.push(['resize', width]);
      return picture(scale, { width, height: Math.round((px.height * width) / px.width) }, log);
    },
    toJPEG: () => Buffer.alloc(px.width > 1100 ? MAX_STILL_CHARS : 100),
    toBitmap(options?: unknown) {
      log.push(['toBitmap', options]);
      return Buffer.alloc(px.width * px.height * 4);
    },
  };
}

const contents = (image: unknown) => ({ isDestroyed: () => false, capturePage: async () => image });

describe('the player’s pictures on a scaled screen', () => {
  it.each([
    // 2000 px is over the 1600 tier: resized to 1600, still too long, then 1100 (on getSize()'s 1000 DIPs, neither).
    { name: '2×: 1000 DIPs is 2000 px: the 1600 tier, then 1100', scale: 2, px: 2000, resizes: [1600, 1100] },
    // 1500 px is under the 1600 tier (kept as it is), over 1100.
    { name: '1.25×: 1200 DIPs is 1500 px: kept for the 1600 tier, then 1100', scale: 1.25, px: 1500, resizes: [1100] },
  ])('still(), $name', async ({ scale, px, resizes }) => {
    const log: unknown[] = [];
    const still = await PlayerWindow.prototype.still.call({ isDocked: true, page: { webContents: contents(picture(scale, { width: px, height: px / 2 }, log)) } } as never);
    expect([still?.startsWith('data:image/jpeg;base64,'), log]).toEqual([true, resizes.map((w) => ['resize', w])]);
  });

  it('capture(), 2×: the bar’s 1600 × 80 px over the page resized to 1600 px wide, each bitmap at the screen’s scale', async () => {
    const log: unknown[] = [];
    const bar = picture(2, { width: 1600, height: 80 }, log);
    const page = picture(2, { width: 1600, height: 1200 }, log);
    created.length = 0;
    await PlayerWindow.prototype.capture.call({ bar: { webContents: contents(bar) }, page: { webContents: contents(page) } } as never);
    expect(log).toEqual([
      ['toBitmap', { scaleFactor: 2 }],
      ['resize', 1600],
      ['toBitmap', { scaleFactor: 2 }],
    ]);
    expect(created).toEqual([{ length: 1600 * 1280 * 4, size: { width: 1600, height: 1280 } }]);
  });
});
