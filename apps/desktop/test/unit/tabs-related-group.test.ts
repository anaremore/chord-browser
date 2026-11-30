/**
 * #607: a page's whole group (tabs.ts' relatedGroup), on #605's record of who opened whom (openedBy): siblings too,
 * which relatedPages alone doesn't give (a page reaches its sibling through their opener), and through a page since closed.
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

const live: object[] = [];
vi.mock('electron', async () => ({
  WebContentsView: (await import('./fake-view')).FakeView,
  webContents: { fromFrame: () => undefined, getAllWebContents: () => live },
  BaseWindow: class extends EventEmitter {},
  nativeTheme: { on: vi.fn(), off: vi.fn(), shouldUseDarkColors: false },
  screen: {},
  systemPreferences: {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}));
vi.mock('../../src/main/window', async () => {
  const { FakeView: View } = await import('./fake-view');
  return { createUiView: () => new View() };
});
vi.mock('../../src/main/app-icon', () => ({ windowIcon: () => undefined }));
const { openedBy, relatedGroup, relatedPages } = await import('../../src/main/tabs');

type Page = { name: string; opener: null; isDestroyed(): boolean; close(): void };
/** A page, live until closed; opened by `from`, as tabs.ts records it. */
function page(name: string, from?: Page): Page {
  let closed = false;
  const p: Page = { name, opener: null, isDestroyed: () => closed, close: () => void ((closed = true), live.splice(live.indexOf(p), 1)) };
  live.push(p);
  if (from) openedBy.set(p as unknown as WebContents, from as unknown as WebContents);
  return p;
}
const names = (pages: WebContents[]) => pages.map((p) => (p as unknown as { name: string }).name).sort();
const w = (p: Page) => p as unknown as WebContents;

describe('A page’s whole group (#607)', () => {
  it('siblings through their opener, and the sibling’s own popups: never the page itself', () => {
    const opener = page('opener');
    const acted = page('acted', opener);
    const sibling = page('sibling', opener);
    const nephew = page('nephew', sibling);
    const stranger = page('stranger');
    // relatedPages: what it came from and what came from it, only.
    expect(names(relatedPages(w(acted)))).toEqual(['opener']);
    expect(names(relatedGroup(w(acted)))).toEqual(['nephew', 'opener', 'sibling']);
    expect(names(relatedGroup(w(nephew)))).toEqual(['acted', 'opener', 'sibling']);
    expect(relatedGroup(w(stranger))).toEqual([]);
  });

  it('a page between them closed: the two it joined are still one group', () => {
    const first = page('first');
    const middle = page('middle', first);
    const last = page('last', middle);
    middle.close();
    expect(names(relatedGroup(w(last)))).toEqual(['first']);
    expect(names(relatedGroup(w(first)))).toEqual(['last']);
  });

  it('siblings whose opener closed: still one group (Opus’s B1 on #610)', () => {
    const opener = page('opener');
    const acted = page('acted', opener);
    const sibling = page('sibling', opener);
    const nephew = page('nephew', sibling);
    opener.close();
    expect(names(relatedGroup(w(acted)))).toEqual(['nephew', 'sibling']);
    expect(names(relatedGroup(w(nephew)))).toEqual(['acted', 'sibling']);
  });

  it('three hops, the root and both middles closed: the leaf and the root’s other child are still one group (Fable’s B3 on #610)', () => {
    const root = page('root');
    const child = page('child', root);
    const middle1 = page('middle1', root);
    const middle2 = page('middle2', middle1);
    const leaf = page('leaf', middle2);
    for (const p of [root, middle1, middle2]) p.close();
    expect(names(relatedGroup(w(leaf)))).toEqual(['child']);
    expect(names(relatedGroup(w(child)))).toEqual(['leaf']);
  });
});
