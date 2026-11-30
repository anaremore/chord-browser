/**
 * #606: the routes that made a fresh, unsandboxed page from a sandboxed source. A pinned tab's link to another site
 * gives Peek the popup Chromium made (or, when Peek can't take it now, a tab behind: never held, B4); a floating page's
 * (Peek's, a mini window's) new-tab link is a tab behind, in the page's window and chord, said; a sandboxed popup's tab
 * never opens Peek (B1); the page menu's open (route 6) is yours, keeps its background and skips Peek. A floating
 * popup's page carries a mark, as a tab's does, till it answers clean.
 */
import { EventEmitter } from 'node:events';
import { nodesFrom, type Command, type NodeId, type SidebarNode, type State, type TabNode } from '@chord/core';
import type { HandlerDetails, Session, WebContents, WebContentsView, WindowOpenHandlerResponse } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { FakeContents, FakeView } from './fake-view';

vi.mock('electron', async () => ({
  WebContentsView: (await import('./fake-view')).FakeView,
  webContents: { fromFrame: () => undefined, getAllWebContents: () => [] },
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
vi.mock('../../src/main/platform', () => ({ platform: 'linux', applyMaterial: vi.fn(), onUiScale: () => () => undefined, systemInfo: () => ({}), titleBarOverlay: () => ({}), trafficLightPosition: () => ({ x: 0, y: 0 }), windowChromeOptions: () => ({}) }));
const { TabManager } = await import('../../src/main/tabs');
const { openFromFrame } = await import('../../src/main/menu-open');

const NODE = 'n1' as NodeId;
const FLOAT = 'f1' as NodeId;
const CLEAN = { domain: "Failed to set the 'domain' property on 'Document': '' is an empty domain.", opaque: false, web: true };
const SANDBOXED = { domain: "Failed to set the 'domain' property on 'Document': Assignment is forbidden for sandboxed iframes.", opaque: true, web: true };

function setup({ section = 'pinned', sandbox, peekTakes = true, home = true }: { section?: string; sandbox?: TabNode['sandbox']; peekTakes?: boolean | undefined; home?: boolean } = {}) {
  const session = { name: 'shared' } as unknown as Session;
  const opener = { kind: 'tab', id: NODE, url: 'http://127.0.0.1/broken', section, chordId: 'c1' } as SidebarNode;
  const chordNamed = (id: string) => ({ id, profileId: 'default', name: id, icon: '✦', theme: {}, rank: id, createdAt: 0 });
  const state = { nodes: nodesFrom([opener]), live: {}, windows: { w1: { id: 'w1', activeChordId: 'c1' } }, chords: { c1: chordNamed('c1') }, settings: { tabCounts: {} } } as unknown as State;
  const commands: Command[] = [];
  const made: TabNode[] = [];
  const rebuild = () => ((state as { nodes: State['nodes'] }).nodes = nodesFrom([opener, ...made]));
  const peekGuests: WebContents[] = [];
  const behind: [NodeId, string, NodeId][] = [];
  const manager = new TabManager({
    state: () => state,
    dispatch: (c: Command) => {
      commands.push(c);
      if (c.t === 'tab.open' && c.id) {
        made.push({ kind: 'tab', id: c.id, url: c.url, section: 'today', chordId: c.chordId ?? 'c1', ...(c.sandbox ? { sandbox: c.sandbox } : {}) } as TabNode);
        rebuild();
        manager.ensure(c.id);
      }
    },
    sessionFor: () => session,
    proxyReady: () => null,
    createInternalView: () => new FakeView() as unknown as WebContentsView,
    windowFor: () => 'w1',
    onContentsCreated: vi.fn(),
    onVisit: vi.fn(),
    onTitle: vi.fn(),
    onPopupCreated: vi.fn(),
    onPeek: vi.fn(),
    ...(peekTakes === undefined
      ? {}
      : {
          onPeekGuest: (_o: NodeId, _u: string, guest: WebContents) => {
            if (!peekTakes) return false;
            peekGuests.push(guest);
            manager.createFloating(FLOAT, { session, url: 'https://news.example/a', private: false, guest });
            return true;
          },
        }),
    floatingHome: () => (home ? { windowId: 'w1', chordId: 'c1' } : undefined),
    onOpenedBehind: (f: NodeId, w: string, n: NodeId) => void behind.push([f, w, n]),
    onPopupRefused: vi.fn(),
  } as never);
  const view = manager.ensure(NODE) as unknown as FakeView;
  // A sandboxed popup's tab: its page came adopted; marked after (its view is there, as an adopted one's is).
  if (sandbox) {
    Object.assign(opener, { sandbox });
    rebuild();
  }
  const handlerOf = (page: FakeContents) => page.setWindowOpenHandler.mock.calls[0]![0] as (d: HandlerDetails) => WindowOpenHandlerResponse;
  const guestFor = () => {
    const guest = new FakeContents();
    Object.assign(guest, { session, opener: null, executeJavaScriptInIsolatedWorld: vi.fn(async () => null), mainFrame: {} });
    return guest;
  };
  const ask = (page: FakeContents, details: Partial<HandlerDetails> = {}) => {
    const response = handlerOf(page)({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '', frameName: '', referrer: { url: '', policy: 'default' }, postBody: undefined, ...details } as HandlerDetails);
    const guest = guestFor();
    const returned = response.action === 'allow' && response.createWindow ? response.createWindow({ webContents: guest } as never) : null;
    return { response, guest, returned, opened: commands.filter((c) => c.t === 'tab.open') as Extract<Command, { t: 'tab.open' }>[] };
  };
  return { manager, view, ask, commands, made, peekGuests, behind, session, guestFor, state };
}
const settle = () => new Promise<void>((done) => setImmediate(done));

describe('a pinned tab’s link to another site: Peek shows the popup Chromium made (#606, route 1)', () => {
  it('allowed, its guest Peek’s page (no load over it), no tab; pending till its page answers', () => {
    const t = setup();
    const { response, guest, returned, opened } = t.ask(t.view.page);
    expect(response).toMatchObject({ action: 'allow', outlivesOpener: true });
    expect(returned).toBe(guest);
    expect(t.peekGuests).toEqual([guest]);
    expect(opened).toEqual([]);
    expect(guest.loadURL).not.toHaveBeenCalled();
    expect((t.manager.getFloating(FLOAT) as unknown as FakeView).page).toBe(guest);
    expect(t.manager.floatingSandbox(FLOAT)).toEqual({ state: 'pending' });
  });

  it('Peek can’t take it now (growing, or the window isn’t showing the pinned tab): a tab behind, adopted, never held (B4)', () => {
    const t = setup({ peekTakes: false });
    const { guest, returned, opened } = t.ask(t.view.page);
    expect(returned).toBe(guest);
    expect(opened).toEqual([expect.objectContaining({ background: true, sandbox: { state: 'pending' } })]);
    expect((t.manager.ensure(opened[0]!.id!) as unknown as FakeView).page).toBe(guest);
  });

  it('⌘/Ctrl-click (background) is a tab, never Peek, as before', () => {
    const t = setup();
    const { opened } = t.ask(t.view.page, { disposition: 'background-tab' });
    expect(t.peekGuests).toEqual([]);
    expect(opened).toHaveLength(1);
  });

  it('a sandboxed popup’s tab, pinned, never opens Peek, pending or marked (B1): a tab, keeping its limits', () => {
    for (const sandbox of [{ state: 'pending' as const }, { state: 'marked' as const, opaque: true }]) {
      const t = setup({ sandbox });
      const { opened } = t.ask(t.view.page);
      expect(t.peekGuests, sandbox.state).toEqual([]);
      expect(opened, sandbox.state).toHaveLength(1);
    }
  });

  it('a Today tab’s link is a tab, as before', () => {
    const t = setup({ section: 'today' });
    t.ask(t.view.page);
    expect(t.peekGuests).toEqual([]);
  });
});

describe('a floating page’s new-tab link: a tab behind, said (#606, route 3)', () => {
  const floating = (t: ReturnType<typeof setup>) => {
    t.manager.createFloating(FLOAT, { session: t.session, url: 'https://peek.example/', private: false });
    const page = (t.manager.getFloating(FLOAT) as unknown as FakeView).page;
    // In the session it was made in, as Electron's page is.
    Object.assign(page, { session: t.session });
    return page;
  };

  it('allowed; the guest a tab behind in the page’s window and chord, pending; the floating page never loads the link; said with its id', () => {
    const t = setup();
    const page = floating(t);
    page.loadURL.mockClear();
    const { response, guest, returned, opened } = t.ask(page);
    expect(response).toMatchObject({ action: 'allow', outlivesOpener: true });
    expect(returned).toBe(guest);
    expect(opened).toEqual([expect.objectContaining({ windowId: 'w1', chordId: 'c1', background: true, sandbox: { state: 'pending' } })]);
    expect(page.loadURL).not.toHaveBeenCalled();
    expect(t.behind).toEqual([[FLOAT, 'w1', opened[0]!.id]]);
  });

  it('no home for it (its window gone): refused before any page is made', () => {
    const t = setup({ home: false });
    const { response } = t.ask(floating(t));
    expect(response).toEqual({ action: 'deny' });
  });

  it('a guest in other sign-ins: closed, no tab, nothing said (SF9)', async () => {
    const t = setup();
    const page = floating(t);
    const response = (page.setWindowOpenHandler.mock.calls[0]![0] as (d: HandlerDetails) => WindowOpenHandlerResponse)({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '' } as HandlerDetails);
    const guest = t.guestFor();
    Object.assign(guest, { session: { name: 'other' } });
    if (response.action === 'allow') response.createWindow!({ webContents: guest } as never);
    await settle();
    expect(guest.close).toHaveBeenCalled();
    expect(t.made).toEqual([]);
    expect(t.behind).toEqual([]);
  });
});

describe('a floating popup’s mark (#606, SF1)', () => {
  it('pending till its page answers: clean clears it; sandboxed marks it; Open as tab lets it go to the node (adopt)', async () => {
    const t = setup();
    const { guest } = t.ask(t.view.page);
    const top = {};
    Object.assign(guest, { mainFrame: top });
    guest.ipc.emit('page:sandbox', { senderFrame: top }, SANDBOXED);
    expect(t.manager.floatingSandbox(FLOAT)).toEqual({ state: 'marked', opaque: true });
    // A mark is for good: clean after it changes nothing.
    guest.ipc.emit('page:sandbox', { senderFrame: top }, CLEAN);
    expect(t.manager.floatingSandbox(FLOAT)?.state).toBe('marked');
    t.manager.adopt(FLOAT);
    expect(t.manager.floatingSandbox(FLOAT)).toBeUndefined();
  });

  it('clean while pending: none', () => {
    const t = setup();
    const { guest } = t.ask(t.view.page);
    const top = {};
    Object.assign(guest, { mainFrame: top });
    guest.ipc.emit('page:sandbox', { senderFrame: top }, CLEAN);
    expect(t.manager.floatingSandbox(FLOAT)).toBeUndefined();
  });

  it('a floating page of its own (no guest) has none, and closing one lets its mark go', () => {
    const t = setup();
    t.manager.createFloating('f2' as NodeId, { session: t.session, url: 'https://peek.example/', private: false });
    expect(t.manager.floatingSandbox('f2' as NodeId)).toBeUndefined();
    t.ask(t.view.page);
    t.manager.closeFloating(FLOAT);
    expect(t.manager.floatingSandbox(FLOAT)).toBeUndefined();
  });
});

describe('the page menu’s open from a frame (#606, route 6, SF4)', () => {
  /** The menu's open: the frame's window.open reaches the page's handler with its address, as Chromium sends it. */
  const viaMenu = async (t: ReturnType<typeof setup>, page: FakeContents, background: boolean, url = 'https://news.example/a') => {
    let result: ReturnType<typeof t.ask> | undefined;
    const frame = { parent: null, url: 'http://127.0.0.1/broken', detached: false, isDestroyed: () => false, executeJavaScript: vi.fn() };
    Object.assign(page, { mainFrame: frame, executeJavaScriptInIsolatedWorld: vi.fn(async () => void (result = t.ask(page, { url, disposition: 'foreground-tab' }))) });
    const refused = vi.fn();
    await openFromFrame(page as unknown as WebContents, frame as never, frame.url, url, background, refused);
    return { ...result!, refused };
  };

  it('from a pinned tab: never Peek; in front or behind as asked; nothing said', async () => {
    for (const background of [false, true]) {
      const t = setup();
      const { opened, refused } = await viaMenu(t, t.view.page, background);
      expect(t.peekGuests).toEqual([]);
      expect(opened).toEqual([expect.objectContaining({ background, sandbox: { state: 'pending' } })]);
      expect(refused).not.toHaveBeenCalled();
    }
  });

  it('one-shot: the page’s next popup to the same address is its own again (Peek)', async () => {
    const t = setup();
    await viaMenu(t, t.view.page, true);
    t.ask(t.view.page);
    expect(t.peekGuests).toHaveLength(1);
  });

  it('another address than the menu’s: not the menu’s (Peek as any), and the menu says it didn’t open', async () => {
    const t = setup();
    let asked: ReturnType<typeof t.ask> | undefined;
    const frame = { parent: null, url: 'http://127.0.0.1/broken', detached: false, isDestroyed: () => false, executeJavaScript: vi.fn() };
    Object.assign(t.view.page, { mainFrame: frame, executeJavaScriptInIsolatedWorld: vi.fn(async () => void (asked = t.ask(t.view.page, { url: 'https://elsewhere.example/' }))) });
    const refused = vi.fn();
    await openFromFrame(t.view.page as unknown as WebContents, frame as never, frame.url, 'https://news.example/a', true, refused);
    expect(asked!.opened).toEqual([]);
    expect(t.peekGuests).toHaveLength(1);
    expect(refused).toHaveBeenCalledWith('limited');
  });
});
