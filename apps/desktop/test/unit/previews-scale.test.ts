// #220: a preview card's picture on a scaled screen. capturePage() on Electron 46 keeps the screen's scale: crop() takes
// getSize()'s DIPs, resize() pixels, so the card stays THUMB_WIDTH (560 px) wide on a 2× screen.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedState, setNode, type State } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});
const { Previews } = await import('../../src/main/previews');

/** A picture as Electron 46 gives it: `dip` (getSize()) at `scale`; what it was cropped to and resized to. */
function picture(scale: number, dip: { width: number; height: number }, calls: { crop: unknown[]; resize: unknown[] }) {
  return {
    isEmpty: () => false,
    getSize: () => dip,
    getScaleFactors: () => [scale],
    crop(rect: { width: number; height: number }) {
      calls.crop.push(rect);
      return picture(scale, { width: rect.width, height: rect.height }, calls);
    },
    resize(options: { width: number }) {
      calls.resize.push(options.width);
      return { toJPEG: () => Buffer.from('jpeg') };
    },
  };
}

describe('a preview card’s picture on a scaled screen', () => {
  it.each([
    { name: '2×: 400 × 300 DIPs (800 × 600 px) is cut in DIPs and resized to 560 px, not 400', scale: 2, resize: 560 },
    { name: '1.25×: 400 DIPs is 500 px, under 560: kept at 500', scale: 1.25, resize: 500 },
    { name: '1× (Electron 45): 400 px', scale: 1, resize: 400 },
  ])('$name', async ({ scale, resize }) => {
    const state: State = seedState({ now: 1, newId: (() => { let n = 0; return () => `id-${++n}`; })(), theme: { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' }, homeUrl: 'https://example.com/' });
    const chordId = Object.keys(state.chords)[0]!;
    setNode(state, { kind: 'tab', id: 'pinned-1', chordId, section: 'pinned', parentId: null, rank: 'a0', url: 'https://example.com/', title: '', pinnedUrl: 'https://example.com/', customTitle: null, favicon: null, lastActiveAt: 1, createdAt: 1 });
    state.settings.pagePreviews = true;
    const calls = { crop: [] as unknown[], resize: [] as unknown[] };
    const contents = { isDestroyed: () => false, capturePage: async () => picture(scale, { width: 400, height: 300 }, calls) };
    const previews = new Previews(mkdtempSync(join(tmpdir(), 'previews-')), { state: () => state, contentsOf: () => undefined, onScreen: () => true, animate: () => false });
    await previews.open();
    previews.leaving('pinned-1', contents as never);
    await vi.waitFor(() => expect(previews.pictured).toEqual(['pinned-1']));
    // The card's shape (280 / 175) from the top, in DIPs: 400 wide, 250 high.
    expect(calls).toEqual({ crop: [{ x: 0, y: 0, width: 400, height: 250 }], resize: [resize] });
  });
});
