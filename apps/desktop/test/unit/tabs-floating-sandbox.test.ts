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
// An agent's tab's holds (its file pickers, its service workers) need a debugger: here, held at once, nothing to hold.
vi.mock('../../src/main/agents/pickers', () => ({ holdFilePickers: async () => undefined, bypassServiceWorkers: async () => true, firstLoadPending: () => false, holdFailed: () => undefined, setFirstLoadPending: () => undefined }));
vi.mock('../../src/main/platform', () => ({ platform: 'linux', applyMaterial: vi.fn(), onUiScale: () => () => undefined, systemInfo: () => ({}), titleBarOverlay: () => ({}), trafficLightPosition: () => ({ x: 0, y: 0 }), windowChromeOptions: () => ({}) }));
const { TabManager, openedBy, openerRoot } = await import('../../src/main/tabs');
const { openFromFrame } = await import('../../src/main/menu-open');

const NODE = 'n1' as NodeId;
const FLOAT = 'f1' as NodeId;
const CLEAN = { domain: "Failed to set the 'domain' property on 'Document': '' is an empty domain.", opaque: false, web: true };
const SANDBOXED = { domain: "Failed to set the 'domain' property on 'Document': Assignment is forbidden for sandboxed iframes.", opaque: true, web: true };

function setup({ section = 'pinned', sandbox, peekTakes = true, home = true, shows = ['c1'], homeSession, miniTakes = true, noWindow = false, agent = false }: { section?: string; sandbox?: TabNode['sandbox']; peekTakes?: boolean; home?: boolean; shows?: string[]; homeSession?: Session; miniTakes?: boolean; noWindow?: boolean; agent?: boolean } = {}) {
  const flags = { agent };
  const session = { name: 'shared' } as unknown as Session;
  const opener = { kind: 'tab', id: NODE, url: 'http://127.0.0.1/broken', section, chordId: 'c1' } as SidebarNode;
  const chordNamed = (id: string) => ({ id, profileId: 'default', name: id, icon: '✦', theme: {}, rank: id, createdAt: 0 });
  const state = { nodes: nodesFrom([opener]), live: {}, windows: { w1: { id: 'w1', activeChordId: 'c1' } }, chords: Object.fromEntries(shows.map((id) => [id, chordNamed(id)])), settings: { tabCounts: {} } } as unknown as State;
  const refused: [string | undefined, string, string | undefined][] = [];
  const minis = new Set<NodeId>();
  const miniGuests: [NodeId, string, WebContents][] = [];
  const agentRefused: string[] = [];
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
    sessionFor: (n: { chordId: string }) => (homeSession && n.chordId === 'c1' && n !== opener ? homeSession : session),
    proxyReady: () => null,
    createInternalView: () => new FakeView() as unknown as WebContentsView,
    windowFor: () => (noWindow ? undefined : 'w1'),
    onContentsCreated: vi.fn(),
    onVisit: vi.fn(),
    onTitle: vi.fn(),
    onPopupCreated: vi.fn(),
    onPeek: vi.fn(),
    onPeekGuest: (_o: NodeId, _u: string, guest: WebContents) => {
      if (!peekTakes) return false;
      peekGuests.push(guest);
      manager.createFloating(FLOAT, { session, url: 'https://news.example/a', private: false, guest });
      return true;
    },
    agentTab: () => flags.agent,
    onAgentRefused: (_n: NodeId, _k: string, url: string) => void agentRefused.push(url),
    floatingHome: () => (home ? { windowId: 'w1', chordId: 'c1' } : undefined),
    isMini: (id: NodeId) => minis.has(id),
    onMiniGuest: (id: NodeId, url: string, guest: WebContents) => {
      if (!miniTakes) return false;
      miniGuests.push([id, url, guest]);
      return true;
    },
    onOpenedBehind: (f: NodeId, w: string, n: NodeId) => void behind.push([f, w, n]),
    onPopupRefused: (w: string | undefined, url: string, why?: string) => void refused.push([w, url, why]),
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
  return { manager, view, ask, commands, made, peekGuests, behind, session, guestFor, state, refused, minis, miniGuests, agentRefused, flags, handlerOf };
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

  it('the fallback’s tab behind is said, with Show (#613 r1, Opus’s N2)', () => {
    const t = setup({ peekTakes: false });
    const { opened } = t.ask(t.view.page);
    expect(t.behind).toEqual([[NODE, 'w1', opened[0]!.id]]);
  });

  it('no window for the pinned tab: refused before any page is made, and said (S5)', () => {
    const t = setup({ noWindow: true });
    const { response } = t.ask(t.view.page);
    expect(response).toEqual({ action: 'deny' });
    expect(t.refused).toEqual([[undefined, 'https://news.example/a', 'nowhere']]);
  });

  it('checked again when its page comes: an agent’s by then, or other sign-ins: closed, no Peek, no tab (T8a/b)', async () => {
    for (const change of ['agent', 'session'] as const) {
      const t = setup();
      const response = t.handlerOf(t.view.page)({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '', frameName: '' } as HandlerDetails);
      const guest = t.guestFor();
      if (change === 'agent') t.flags.agent = true;
      else Object.assign(guest, { session: { name: 'other' } });
      if (response.action === 'allow') response.createWindow!({ webContents: guest } as never);
      await settle();
      expect(guest.close, change).toHaveBeenCalled();
      expect(t.peekGuests, change).toEqual([]);
      expect(t.commands.filter((c) => c.t === 'tab.open'), change).toEqual([]);
    }
  });

  it('#626: Peek’s popup from a clean top loses its pending mark at its first navigation; one already marked keeps it', () => {
    for (const marked of [false, true]) {
      const t = setup();
      const top = {};
      Object.assign(t.view.page, { mainFrame: top });
      t.view.page.ipc.emit('page:sandbox', { senderFrame: top }, { domain: CLEAN.domain, opaque: false, web: true, url: 'http://127.0.0.1/broken' });
      const { guest } = t.ask(t.view.page);
      if (marked) guest.ipc.emit('page:sandbox', { senderFrame: (guest as unknown as { mainFrame: unknown }).mainFrame }, SANDBOXED);
      guest.emit('did-start-navigation', { isMainFrame: true, url: 'https://news.example/a', initiator: top });
      expect(t.manager.floatingSandbox(FLOAT), String(marked)).toEqual(marked ? { state: 'marked', opaque: true } : undefined);
    }
  });

  it('a guest its opener can still reach: Peek’s address is about:blank till its first page commits (T16)', () => {
    const t = setup();
    const response = t.handlerOf(t.view.page)({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '', frameName: '' } as HandlerDetails);
    const guest = t.guestFor();
    // Nothing committed yet: Electron's getURL is empty.
    Object.assign(guest, { opener: {}, getURL: () => '' });
    if (response.action === 'allow') response.createWindow!({ webContents: guest } as never);
    expect(t.manager.floatingAddress(FLOAT)).toBe('about:blank');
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

describe('Peek’s page’s new-tab link: a tab behind, said (#606, route 3)', () => {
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

  it('a guest its opener can still reach: its tab shows about:blank till its first page commits (T16)', () => {
    const t = setup();
    const page = floating(t);
    const response = t.handlerOf(page)({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '', frameName: '' } as HandlerDetails);
    const guest = t.guestFor();
    Object.assign(guest, { opener: {} });
    if (response.action === 'allow') response.createWindow!({ webContents: guest } as never);
    expect(t.commands.filter((c) => c.t === 'tab.open')).toEqual([expect.objectContaining({ url: 'about:blank' })]);
  });

  it.each([
    ['no home for it (its window gone)', { home: false }, [undefined, 'nowhere']],
    ['its chord not one the window shows', { shows: ['c2'] }, ['w1', 'chord']],
    ['its sign-ins not its chord’s', { homeSession: { name: 'elsewhere' } as unknown as Session }, ['w1', 'signins']],
  ])('%s: refused before any page is made, and said (S5)', (_what, options, [w, why]) => {
    const t = setup(options);
    const { response } = t.ask(floating(t));
    expect(response).toEqual({ action: 'deny' });
    expect(t.refused).toEqual([[w, 'https://news.example/a', why]]);
  });

  it.each([
    ['a guest in other sign-ins', (t: ReturnType<typeof setup>, guest: FakeContents) => void Object.assign(guest, { session: { name: 'other' } })],
    ['its page gone meanwhile', (_t: ReturnType<typeof setup>, _guest: FakeContents, page?: FakeContents) => page!.destroy()],
  ])('%s: closed, no tab, nothing said (SF9; each check alone)', async (_what, change) => {
    const t = setup();
    const page = floating(t);
    const response = t.handlerOf(page)({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '' } as HandlerDetails);
    const guest = t.guestFor();
    change(t, guest, page);
    if (response.action === 'allow') response.createWindow!({ webContents: guest } as never);
    await settle();
    expect(guest.close).toHaveBeenCalled();
    expect(t.made).toEqual([]);
    expect(t.behind).toEqual([]);
  });
});

describe('a mini window’s new-tab link: a mini window of its own (#613 r1, the planner’s call)', () => {
  const mini = (t: ReturnType<typeof setup>) => {
    t.minis.add(FLOAT);
    t.manager.createFloating(FLOAT, { session: t.session, url: 'https://mini.example/', private: false });
    const page = (t.manager.getFloating(FLOAT) as unknown as FakeView).page;
    Object.assign(page, { session: t.session });
    return page;
  };

  it('allowed; the guest goes to a mini window of its own; no tab, no normal window, nothing loaded in the first', () => {
    const t = setup({ home: false });
    const page = mini(t);
    page.loadURL.mockClear();
    const { response, guest, returned, opened } = t.ask(page);
    expect(response).toMatchObject({ action: 'allow', outlivesOpener: true });
    expect(returned).toBe(guest);
    expect(t.miniGuests).toEqual([[FLOAT, 'https://news.example/a', guest]]);
    // A `noopener` guest (every target=_blank link) has no record: no page of the mini window's can reach it (#610 r1, S1).
    expect(openedBy.get(guest as never)).toBeUndefined();
    expect(opened).toEqual([]);
    expect(t.refused).toEqual([]);
    expect(page.loadURL).not.toHaveBeenCalled();
  });

  it('a guest its opener can reach is recorded with the mini window’s page, for #605’s related-navigation guard (#613 r2, Fable’s S1)', () => {
    const t = setup();
    const page = mini(t);
    const response = t.handlerOf(page)({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '' } as HandlerDetails);
    const guest = t.guestFor();
    Object.assign(guest, { opener: {} });
    expect(response.action === 'allow' && response.createWindow!({ webContents: guest } as never)).toBe(guest);
    expect(openedBy.get(guest as never)).toBe(page);
  });

  it('opened from a frame whose page is another (an iframe’s): recorded with that page, not the mini window’s (N1)', async () => {
    const { webContents } = await import('electron');
    const t = setup();
    const page = mini(t);
    const framePage = new FakeContents();
    const spy = vi.spyOn(webContents, 'fromFrame').mockReturnValue(framePage as never);
    try {
      const response = t.handlerOf(page)({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '' } as HandlerDetails);
      const guest = t.guestFor();
      Object.assign(guest, { opener: {} });
      expect(response.action === 'allow' && response.createWindow!({ webContents: guest } as never)).toBe(guest);
      expect(openedBy.get(guest as never)).toBe(framePage);
    } finally {
      spy.mockRestore();
    }
  });

  it('other sign-ins, or no mini window to take it: closed', async () => {
    for (const how of ['session', 'refused'] as const) {
      const t = setup({ miniTakes: how !== 'refused' });
      const page = mini(t);
      const response = t.handlerOf(page)({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '' } as HandlerDetails);
      const guest = t.guestFor();
      if (how === 'session') Object.assign(guest, { session: { name: 'other' } });
      if (response.action === 'allow') response.createWindow!({ webContents: guest } as never);
      await settle();
      expect(guest.close, how).toHaveBeenCalled();
      expect(t.commands.filter((c) => c.t === 'tab.open'), how).toEqual([]);
    }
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
  /** What the menu's window.open asks of main's handler: its address, its nonce name, noopener (menu-open.ts). */
  const heard = (code: string) => {
    const m = /^void window\.open\(("[^"]+"), '_blank', "([^"]+)"\)$/.exec(code)!;
    return { url: JSON.parse(m[1]!) as string, frameName: '', features: m[2]! };
  };
  /** The menu's open: the top frame's window.open, run in Chord's world, reaches the page's handler as Chromium sends it. */
  const viaMenu = async (t: ReturnType<typeof setup>, page: FakeContents, background: boolean, url = 'https://news.example/a', asked?: (d: ReturnType<typeof heard>) => Partial<HandlerDetails>) => {
    let result: ReturnType<typeof t.ask> | undefined;
    const frame = { parent: null, url: 'http://127.0.0.1/broken', detached: false, isDestroyed: () => false, executeJavaScript: vi.fn() };
    Object.assign(page, {
      mainFrame: frame,
      executeJavaScriptInIsolatedWorld: vi.fn(async (_w: number, scripts: { code: string }[]) => {
        const { code } = scripts[0]!;
        const d = heard(code);
        result = t.ask(page, { disposition: 'foreground-tab', ...d, ...asked?.(d) });
      }),
    });
    const refused = vi.fn();
    const scriptless = vi.fn();
    await openFromFrame(page as unknown as WebContents, frame as never, frame.url, url, background, refused, scriptless);
    return { ...result!, refused, scriptless };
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

  it('from Peek’s page: in front when asked (Opus’s N3), said only when behind', async () => {
    for (const background of [false, true]) {
      const t = setup();
      t.manager.createFloating(FLOAT, { session: t.session, url: 'https://peek.example/', private: false });
      const page = (t.manager.getFloating(FLOAT) as unknown as FakeView).page;
      Object.assign(page, { session: t.session });
      const { opened } = await viaMenu(t, page, background);
      expect(opened, String(background)).toEqual([expect.objectContaining({ background })]);
      expect(t.behind, String(background)).toHaveLength(background ? 1 : 0);
    }
  });

  it('one-shot: the page’s next popup to the same address is its own again (Peek)', async () => {
    const t = setup();
    await viaMenu(t, t.view.page, true);
    t.ask(t.view.page);
    expect(t.peekGuests).toHaveLength(1);
  });

  it('another address, or other features than the menu’s: not the menu’s (Peek as any), and the menu says it didn’t open', async () => {
    for (const change of [{ url: 'https://elsewhere.example/' }, { features: 'noopener' }, { features: '' }]) {
      const t = setup();
      const { opened, refused } = await viaMenu(t, t.view.page, true, 'https://news.example/a', () => change);
      expect(opened, JSON.stringify(change)).toEqual([]);
      expect(t.peekGuests, JSON.stringify(change)).toHaveLength(1);
      expect(refused, JSON.stringify(change)).toHaveBeenCalledWith('limited');
    }
  });

  it('in an agent’s tab: nothing opens; the menu says it’s the agent’s, and the agent hears nothing of your menu (Fable’s S4)', async () => {
    const t = setup({ section: 'today', agent: true });
    const { opened, refused } = await viaMenu(t, t.view.page, false);
    expect(opened).toEqual([]);
    expect(refused).toHaveBeenCalledWith('agent');
    expect(t.agentRefused).toEqual([]);
    // The page's own popup there: the agent hears of it, as ever.
    t.ask(t.view.page);
    expect(t.agentRefused).toEqual(['https://news.example/a']);
  });
});

describe('#619: a link you clicked in a floating page’s clean top loads right there', () => {
  /** A floating page (Peek's, or a mini window's), its top clean or not; and a click the preload reported, if any. */
  function floatingPage({ clean = true, mini = false, click = 'https://news.example/a' as string | null, fromFrame = false } = {}) {
    const t = setup({ home: true });
    if (mini) t.minis.add(FLOAT);
    t.manager.createFloating(FLOAT, { session: t.session, url: 'https://peek.example/', private: false });
    const page = (t.manager.getFloating(FLOAT) as unknown as FakeView).page;
    const top = {};
    Object.assign(page, { session: t.session, mainFrame: top, getURL: () => 'https://peek.example/' });
    if (clean) page.ipc.emit('page:sandbox', { senderFrame: top }, { domain: CLEAN.domain, opaque: false, web: true, url: 'https://peek.example/' });
    if (click) page.ipc.emit('page:linkClick', { senderFrame: fromFrame ? {} : top }, { href: click });
    page.loadURL.mockClear();
    const ask = (details: Partial<HandlerDetails> = {}) => t.ask(page, { disposition: 'foreground-tab', features: '', ...details });
    return { t, page, ask };
  }

  it.each([
    ['Peek', false],
    ['a mini window', true],
  ])('%s: the popup refused; the address loaded in its own page; no tab, no mini window, nothing said', (_what, mini) => {
    const f = floatingPage({ mini });
    const { response, opened } = f.ask();
    expect(response).toEqual({ action: 'deny' });
    expect(f.page.loadURL).toHaveBeenCalledWith('https://news.example/a');
    expect(opened).toEqual([]);
    expect(f.t.miniGuests).toEqual([]);
    expect(f.t.behind).toEqual([]);
  });

  it.each([
    ['no click', { click: null }, {}],
    ['a click on another link', { click: 'https://elsewhere.example/' }, {}],
    ['a click in a frame', { fromFrame: true }, {}],
    ['a top that hasn’t said it’s clean', { clean: false }, {}],
    ['asked for behind (⌘/Ctrl-click)', {}, { disposition: 'background-tab' }],
    ['with window features (a script’s window.open)', {}, { features: 'width=400' }],
  ] as const)('%s: as #606 has it (a tab behind)', (_what, options, details) => {
    const f = floatingPage(options);
    const { response, opened } = f.ask(details as Partial<HandlerDetails>);
    expect(response).toMatchObject({ action: 'allow' });
    expect(f.page.loadURL).not.toHaveBeenCalled();
    expect(opened).toHaveLength(1);
  });

  it('one click, one load: the next popup to the same address is a tab behind', () => {
    const f = floatingPage();
    f.ask();
    const { response } = f.ask();
    expect(response).toMatchObject({ action: 'allow' });
  });

  it('a click more than a second ago: a tab behind', () => {
    vi.useFakeTimers();
    try {
      const f = floatingPage();
      vi.advanceTimersByTime(1001);
      expect(f.ask().response).toMatchObject({ action: 'allow' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a click the page cancelled after all (taken back a task on): a tab behind (#629 r1, Opus’s S1)', () => {
    const f = floatingPage();
    const top = (f.page as unknown as { mainFrame: object }).mainFrame;
    f.page.ipc.emit('page:linkClick', { senderFrame: top }, { href: null });
    expect(f.ask().response).toMatchObject({ action: 'allow' });
    expect(f.page.loadURL).not.toHaveBeenCalled();
  });

  it('a new top document since the click: its click is gone', () => {
    const f = floatingPage();
    f.page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    // The new document says it's clean too: only the click's going stops it.
    f.page.ipc.emit('page:sandbox', { senderFrame: (f.page as unknown as { mainFrame: object }).mainFrame }, { domain: CLEAN.domain, opaque: false, web: true, url: 'https://peek.example/' });
    expect(f.ask().response).toMatchObject({ action: 'allow' });
  });

  it('a popup’s page in Peek (it has a mark), even clean and clicked: never loaded in place', () => {
    const t = setup();
    const { guest } = t.ask(t.view.page);
    const top = {};
    Object.assign(guest, { mainFrame: top, getURL: () => 'https://news.example/a' });
    // Its first page said it's sandboxed (marked, for good); a later one says it's clean.
    guest.ipc.emit('page:sandbox', { senderFrame: top }, { ...SANDBOXED, url: 'https://news.example/a' });
    guest.ipc.emit('page:sandbox', { senderFrame: top }, { ...CLEAN, url: 'https://news.example/a' });
    expect(t.manager.floatingSandbox(FLOAT)?.state).toBe('marked');
    guest.ipc.emit('page:linkClick', { senderFrame: top }, { href: 'https://third.example/' });
    const handler = guest.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => WindowOpenHandlerResponse;
    expect(handler({ url: 'https://third.example/', disposition: 'foreground-tab', features: '' }).action).toBe('allow');
    expect(guest.loadURL).not.toHaveBeenCalled();
  });
});

describe('#621: the popup cap at the handler', () => {
  it('a page opening tabs on its own: the cap’s worth, then refused before any page, said as flood; the menu’s opens never counted', async () => {
    const t = setup({ section: 'today' });
    for (let i = 0; i < 3; i++) expect(t.ask(t.view.page, { url: `https://news.example/${i}` }).response.action, String(i)).toBe('allow');
    const fourth = t.ask(t.view.page, { url: 'https://news.example/3' });
    expect(fourth.response).toEqual({ action: 'deny' });
    expect(t.refused.at(-1)).toEqual(['w1', 'https://news.example/3', 'flood']);
    // Your menu's open, past the cap: yours.
    const frame = { parent: null, url: 'http://127.0.0.1/broken', detached: false, isDestroyed: () => false, executeJavaScript: vi.fn() };
    let menuResponse: WindowOpenHandlerResponse | undefined;
    Object.assign(t.view.page, {
      mainFrame: frame,
      executeJavaScriptInIsolatedWorld: vi.fn(async (_w: number, scripts: { code: string }[]) => {
        const m = /^void window\.open\(("[^"]+"), '_blank', "([^"]+)"\)$/.exec(scripts[0]!.code)!;
        menuResponse = t.handlerOf(t.view.page)({ url: JSON.parse(m[1]!) as string, disposition: 'foreground-tab', features: m[2]!, frameName: '' } as HandlerDetails);
      }),
    });
    await openFromFrame(t.view.page as unknown as WebContents, frame as never, frame.url, 'https://news.example/menu', false, vi.fn(), vi.fn());
    expect(menuResponse?.action).toBe('allow');
  });

  it('popups that open popups count against the page that began it (#632 r1, B1): the fourth across the chain is refused', () => {
    const t = setup({ section: 'today' });
    const first = t.ask(t.view.page, { url: 'https://news.example/1' });
    t.ask(t.view.page, { url: 'https://news.example/2' });
    // `noopener`, so in no group of its opener's (#610 r1, S1); its chain still counts all the same (#610's merge of #632).
    expect(openedBy.get(first.guest as never)).toBeUndefined();
    // The first popup, a tab now, opens on its own: still the same count.
    expect(t.ask(first.guest, { url: 'https://news.example/3' }).response.action).toBe('allow');
    expect(t.ask(first.guest, { url: 'https://news.example/4' }).response).toEqual({ action: 'deny' });
    expect(t.refused.at(-1)).toEqual(['w1', 'https://news.example/4', 'flood']);
  });

  it('an agent’s page: never capped (it opens nothing; the agent hears of each)', () => {
    const t = setup({ section: 'today', agent: true });
    for (let i = 0; i < 5; i++) t.ask(t.view.page, { url: `https://news.example/${i}` });
    expect(t.agentRefused).toHaveLength(5);
    expect(t.refused.filter((r) => r[2] === 'flood')).toEqual([]);
  });
});

describe('#632’s chain cap reaches the page that began it from every route that makes a page (#610’s merge verify, S1)', () => {
  /** Each route: the setup it needs and the page whose open makes the guest, which is the chain's root here. */
  const routes: [string, () => { t: ReturnType<typeof setup>; page: FakeContents }][] = [
    ['a tab’s popup, adopted as a tab', () => { const t = setup({ section: 'today' }); return { t, page: t.view.page }; }],
    ['a pinned tab’s link, to Peek', () => { const t = setup(); return { t, page: t.view.page }; }],
    ['Peek’s page’s new-tab link, a tab behind', () => {
      const t = setup();
      t.manager.createFloating(FLOAT, { session: t.session, url: 'https://peek.example/', private: false });
      const page = (t.manager.getFloating(FLOAT) as unknown as FakeView).page;
      Object.assign(page, { session: t.session });
      return { t, page };
    }],
    ['a mini window’s new-tab link, a mini window of its own', () => {
      const t = setup();
      t.minis.add(FLOAT);
      t.manager.createFloating(FLOAT, { session: t.session, url: 'https://mini.example/', private: false });
      const page = (t.manager.getFloating(FLOAT) as unknown as FakeView).page;
      Object.assign(page, { session: t.session });
      return { t, page };
    }],
  ];
  for (const [route, make] of routes) {
    for (const opener of [true, false]) {
      it(`${route}, ${opener ? 'with its opener' : 'noopener'}`, () => {
        const { t, page } = make();
        const response = t.handlerOf(page)({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '', frameName: '' } as HandlerDetails);
        const guest = t.guestFor();
        Object.assign(guest, { opener: opener ? {} : null });
        expect(response.action === 'allow' && response.createWindow!({ webContents: guest } as never)).toBe(guest);
        expect(openerRoot(guest as never)).toBe(page);
      });
    }
  }
});
