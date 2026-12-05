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
const { guardRelatedNavigations, openedBy, relatedGroup, relatedPages } = await import('../../src/main/tabs');
const { navigationUnderWay, reachReady } = await import('../../src/main/control/reach');
const { beginUserAction } = await import('../../src/main/control/user-watch');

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

describe('Navigations under way, as tabs.ts hears them (#610 r2: the wiring, which reach.test calls past)', () => {
  /** A page as Electron gives it: events, one frame of `origin` in its own process, and a debugger nobody can attach. */
  function webPage(name: string, origin: string, processId: number, from?: object) {
    const frame = { origin, processId, url: `${origin}/`, frameTreeNodeId: processId };
    const p = Object.assign(new EventEmitter(), {
      name,
      opener: null,
      mainFrame: Object.assign(frame, { framesInSubtree: [frame] }),
      isDestroyed: () => false,
      getURL: () => frame.url,
      debugger: Object.assign(new EventEmitter(), {
        isAttached: () => false,
        attach: () => {
          throw new Error('no');
        },
      }),
    });
    live.push(p);
    if (from) openedBy.set(p as unknown as WebContents, from as unknown as WebContents);
    guardRelatedNavigations(p as unknown as WebContents);
    return p;
  }
  const deps = { siteOf: (u: string) => new URL(u).origin, ask: async () => 'deny' as const, note: () => undefined, askDownload: async () => false, siteOfPage: (u: string) => new URL(u).hostname };
  const begin = async (p: object) => (await beginUserAction(p as WebContents, 'chat:1', deps)).begun;

  it('each page counts its navigations under way from its first (did-start-navigation), in any frame, until each has come (did-frame-navigate)', () => {
    const p = Object.assign(webPage('counts', 'https://shop.test', 803), { isLoading: () => true });
    const under = () => navigationUnderWay(p as unknown as WebContents);
    const start = (isMainFrame: boolean, isSameDocument = false) => p.emit('did-start-navigation', { url: 'https://shop.test/next', isSameDocument, isMainFrame, frame: p.mainFrame, initiator: p.mainFrame });
    p.emit('did-stop-loading');
    start(true, true);
    expect(under()).toBe(false);
    start(true);
    start(false);
    p.emit('did-frame-navigate');
    expect(under()).toBe(true);
    p.emit('did-frame-navigate');
    expect(under()).toBe(false);
  });

  it('a member’s navigation started (did-start-navigation) or redirected (did-redirect-navigation) into the acted tab’s site refuses the begin, till it stops loading', async () => {
    await reachReady();
    const acted = webPage('acted', 'https://shop.test', 801);
    const member = webPage('member', 'https://id.test', 802, acted);
    // Nothing under way: past the group's check (the debugger then can't be had: 'no').
    expect(await begin(acted)).toBe('no');
    member.emit('did-start-navigation', { url: 'https://shop.test/callback', isSameDocument: false, isMainFrame: true, frame: member.mainFrame, initiator: member.mainFrame });
    expect(await begin(acted)).toBe('reach');
    member.emit('did-stop-loading');
    expect(await begin(acted)).toBe('no');
    // Started on its own site, redirected into the acted tab's.
    member.emit('did-start-navigation', { url: 'https://id.test/next', isSameDocument: false, isMainFrame: true, frame: member.mainFrame, initiator: member.mainFrame });
    expect(await begin(acted)).toBe('no');
    member.emit('did-redirect-navigation', { url: 'https://www.shop.test/landing', isSameDocument: false, isMainFrame: true, frame: member.mainFrame });
    expect(await begin(acted)).toBe('reach');
    member.emit('did-stop-loading');
    // #610 r3, Fable's A: an empty frame's first page, no initiator, takes its parent's origin: the member's own (no
    // conflict), never unknown. A main frame's with none stays unknown (a conflict).
    const memberFrame = { origin: 'about:blank', processId: 802, url: 'about:blank', frameTreeNodeId: 9, parent: member.mainFrame };
    member.emit('did-start-navigation', { url: 'about:blank', isSameDocument: false, isMainFrame: false, frame: memberFrame, initiator: null });
    expect(await begin(acted)).toBe('no');
    acted.emit('did-start-navigation', { url: 'about:blank', isSameDocument: false, isMainFrame: false, frame: { ...memberFrame, parent: acted.mainFrame }, initiator: null });
    expect(await begin(acted)).toBe('no');
    member.emit('did-stop-loading');
    acted.emit('did-stop-loading');
    member.emit('did-start-navigation', { url: 'about:blank', isSameDocument: false, isMainFrame: true, frame: member.mainFrame, initiator: null });
    expect(await begin(acted)).toBe('reach');
    member.emit('did-stop-loading');
    // Fable's S1: sent to about:blank by the acted page (its origin is shop.test's then).
    member.emit('did-start-navigation', { url: 'about:blank', isSameDocument: false, isMainFrame: true, frame: member.mainFrame, initiator: acted.mainFrame });
    expect(await begin(acted)).toBe('reach');
    member.emit('did-stop-loading');
    expect(await begin(acted)).toBe('no');
  });
});
