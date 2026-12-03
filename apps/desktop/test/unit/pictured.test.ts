/** A picture of a page never has a *Never read* site's frame in it (#734; control/pictured.ts). */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it } from 'vitest';
import { followFrames, hasNeverFrame, pictureWithoutNever } from '../../src/main/control/pictured';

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
  return { contents: contents as unknown as WebContents, tree, navigated: (url: string, main = false) => contents.emit('did-frame-navigate', {}, url, 200, 'OK', main), listeners: () => contents.listenerCount('did-frame-navigate') };
}

describe('a Never read site’s frame in a page', () => {
  it.each<[string, Frame, boolean]>([
    ['its page', frame('https://bank.example/widget'), true],
    ['a subdomain', frame('https://pay.bank.example/'), true],
    ['over http, on a port', frame('http://bank.example:8080/'), true],
    ['srcdoc, inside its page', frame('about:srcdoc', 'https://bank.example'), true],
    ['about:blank it made', frame('about:blank', 'https://bank.example'), true],
    ['a blob of its', frame('blob:https://bank.example/1234', 'https://bank.example'), true],
    ['a blob of its, with no origin given', frame('blob:https://bank.example/1234', 'null'), true],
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

describe('a Never read site’s frame that was there', () => {
  it('counts for as long as the tab is on that document, also if the site is put on the list later', () => {
    const p = page();
    followFrames(p.contents);
    p.navigated('https://ads.example/a');
    p.navigated('https://bank.example/widget?x=1');
    expect(hasNeverFrame(p.contents, never)).toBe(true);
    expect(hasNeverFrame(p.contents, ['ads.example'])).toBe(true);
    expect(hasNeverFrame(p.contents, ['other.example'])).toBe(false);
    // The tab goes to another document.
    p.navigated('https://shop.example/next', true);
    expect(hasNeverFrame(p.contents, never)).toBe(false);
  });

  it('past 200 sites what came isn’t known: no picture, until the next document; with no such sites, as before', () => {
    const p = page();
    followFrames(p.contents);
    for (let i = 0; i < 200; i++) for (const path of ['a', 'b']) p.navigated(`https://site${i}.example/${path}`);
    expect(hasNeverFrame(p.contents, never)).toBe(false);
    p.navigated('https://one-more.example/');
    expect(hasNeverFrame(p.contents, never)).toBe(true);
    expect(hasNeverFrame(p.contents, [])).toBe(false);
    p.navigated('https://shop.example/next', true);
    expect(hasNeverFrame(p.contents, never)).toBe(false);
  });

  it('one listener for a tab, however often it’s asked', () => {
    const p = page(frame('https://ads.example/'));
    followFrames(p.contents);
    for (let i = 0; i < 5; i++) hasNeverFrame(p.contents, never);
    expect(p.listeners()).toBe(1);
  });
});

describe('the picture', () => {
  const shot = { data: 'x' };
  it('there from the start, or gone since: never taken', async () => {
    let taken = 0;
    const take = async () => (taken++, shot);
    expect(await pictureWithoutNever(page(frame('https://bank.example/')).contents, () => never, take)).toBe('never-frame');
    const gone = page();
    followFrames(gone.contents);
    gone.navigated('https://bank.example/');
    expect(await pictureWithoutNever(gone.contents, () => never, take)).toBe('never-frame');
    expect(taken).toBe(0);
  });

  it('none there, or no such sites: taken', async () => {
    expect(await pictureWithoutNever(page().contents, () => never, async () => shot)).toBe(shot);
    expect(await pictureWithoutNever(page(frame('https://ads.example/')).contents, () => never, async () => shot)).toBe(shot);
    expect(await pictureWithoutNever(page(frame('https://bank.example/')).contents, () => [], async () => shot)).toBe(shot);
  });

  it.each<[string, (p: ReturnType<typeof page>) => void]>([
    ['comes as it’s taken, and stays', (p) => p.tree.list.push(frame('https://bank.example/'))],
    ['comes and goes as it’s taken', (p) => p.navigated('https://bank.example/')],
  ])('one that %s: thrown away', async (_what, happens) => {
    const p = page(frame('https://ads.example/'));
    expect(await pictureWithoutNever(p.contents, () => never, async () => (happens(p), shot))).toBe('never-frame');
  });

  it('the tab goes to another document as it’s taken: no picture, whichever document it was of', async () => {
    const p = page();
    expect(await pictureWithoutNever(p.contents, () => never, async () => (p.navigated('https://shop.example/next', true), shot))).toBeNull();
    // Also if the one it left had such a frame come just before.
    expect(await pictureWithoutNever(p.contents, () => never, async () => (p.navigated('https://bank.example/'), p.navigated('https://shop.example/on', true), shot))).toBeNull();
  });

  it('a site put on the list as it’s taken counts', async () => {
    let list: string[] = [];
    expect(await pictureWithoutNever(page(frame('https://bank.example/')).contents, () => list, async () => ((list = never), shot))).toBe('never-frame');
  });
});
