/** A picture of a page never has a *Never read* site's frame in it (#734; control/pictured.ts). */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { hasNeverFrame, pictureWithoutNever } from '../../src/main/control/pictured';

type Frame = { url: string; origin: string };
const PAGE = 'https://shop.example/';
const frame = (url: string, origin = new URL(url).origin): Frame => ({ url, origin });
const never = ['bank.example'];

function page(...frames: Frame[]) {
  const main = frame(PAGE);
  const tree = { list: [main, ...frames] };
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    mainFrame: Object.defineProperty(main as Frame & { framesInSubtree?: Frame[] }, 'framesInSubtree', { get: () => tree.list }),
  });
  return { contents: contents as unknown as WebContents, tree, navigated: (url: string) => contents.emit('did-frame-navigate', {}, url, 200, 'OK', false), listeners: () => contents.listenerCount('did-frame-navigate') };
}

describe('a Never read site’s frame in a page', () => {
  it.each<[string, Frame, boolean]>([
    ['its page', frame('https://bank.example/widget'), true],
    ['a subdomain', frame('https://pay.bank.example/'), true],
    ['over http, on a port', frame('http://bank.example:8080/'), true],
    ['srcdoc, inside its page', frame('about:srcdoc', 'https://bank.example'), true],
    ['about:blank it made', frame('about:blank', 'https://bank.example'), true],
    ['a blob of its', frame('blob:https://bank.example/1234', 'https://bank.example'), true],
    ['sandboxed: an origin of no site, at its address', frame('https://bank.example/', 'null'), true],
    ['another site', frame('https://ads.example/'), false],
    ['a site whose name ends the same', frame('https://notbank.example/'), false],
    ['the page’s own blank frame', frame('about:blank', 'https://shop.example'), false],
    ['one with no site at all', frame('about:blank', 'null'), false],
    ['an extension’s', frame('chrome-extension://abcdef/x.html', 'chrome-extension://abcdef'), false],
  ])('%s', (_what, f, found) => expect(hasNeverFrame(page(frame('https://ads.example/'), f).contents, never)).toBe(found));

  it('the page’s own address is the caller’s to check; with no such sites, there’s nothing to look for', () => {
    expect(hasNeverFrame(page().contents, ['shop.example'])).toBe(false);
    expect(hasNeverFrame(page(frame('https://bank.example/')).contents, [])).toBe(false);
  });

  it('a frame that goes as it’s asked isn’t one; the others still are', () => {
    const gone = Object.defineProperty({ origin: '' }, 'url', {
      get: () => {
        throw new Error('Render frame was disposed');
      },
    }) as unknown as Frame;
    expect(hasNeverFrame(page(gone).contents, never)).toBe(false);
    expect(hasNeverFrame(page(gone, frame('https://bank.example/')).contents, never)).toBe(true);
  });
});

describe('the picture', () => {
  const shot = { data: 'x' };
  it('there from the start: never taken', async () => {
    let taken = 0;
    const p = page(frame('https://bank.example/'));
    expect(await pictureWithoutNever(p.contents, () => never, async () => (taken++, shot))).toBe('never-frame');
    expect([taken, p.listeners()]).toEqual([0, 0]);
  });

  it('none there: taken; it waits only in a page with frames, and only when there are sites to keep out', async () => {
    vi.useFakeTimers();
    try {
      // No timer is run for these two: they don't wait for one.
      expect(await pictureWithoutNever(page().contents, () => never, async () => shot)).toBe(shot);
      expect(await pictureWithoutNever(page(frame('https://bank.example/')).contents, () => [], async () => shot)).toBe(shot);
      const waited = pictureWithoutNever(page(frame('https://ads.example/')).contents, () => never, async () => shot);
      expect(vi.getTimerCount()).toBe(1);
      await vi.runAllTimersAsync();
      expect(await waited).toBe(shot);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each<[string, (p: ReturnType<typeof page>) => void]>([
    ['comes as it’s taken, and stays', (p) => p.tree.list.push(frame('https://bank.example/'))],
    ['comes and goes as it’s taken', (p) => p.navigated('https://bank.example/')],
  ])('one that %s: thrown away', async (_what, happens) => {
    const p = page(frame('https://ads.example/'));
    expect(await pictureWithoutNever(p.contents, () => never, async () => (happens(p), shot))).toBe('never-frame');
    expect(p.listeners()).toBe(0);
  });

  it('one in the page a moment before, still drawn: not taken', async () => {
    const p = page(frame('https://ads.example/'));
    let taken = 0;
    setTimeout(() => p.navigated('https://bank.example/'), 50);
    expect(await pictureWithoutNever(p.contents, () => never, async () => (taken++, shot))).toBe('never-frame');
    expect(taken).toBe(0);
  });

  it('a site put on the list as it’s taken counts; one that fails leaves nothing listening', async () => {
    let list: string[] = [];
    const p = page(frame('https://bank.example/'));
    expect(await pictureWithoutNever(p.contents, () => list, async () => ((list = never), shot))).toBe('never-frame');
    await expect(pictureWithoutNever(page().contents, () => never, () => Promise.reject(new Error('gone')))).rejects.toThrow('gone');
    expect(p.listeners()).toBe(0);
  });
});
