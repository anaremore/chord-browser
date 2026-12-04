/**
 * #189 (round 1 of #272): a page's load that waits for its session (its proxy, its chord's ad-blocking rules) never
 * lands over a newer one, waits again if the session isn't ready by then, shows the tab loading meanwhile, and tells
 * an agent's tool call that a load is on its way (agents/pickers.ts' firstLoadPending, which pageLoaded waits on).
 */
import { EventEmitter } from 'node:events';
import { nodeOf, nodesFrom, type Command, type NodeId, type SidebarNode, type State } from '@chord/core';
import type { Session, WebContents, WebContentsView } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { FakeView, type FakeContents } from './fake-view';

vi.mock('electron', async () => ({
  WebContentsView: (await import('./fake-view')).FakeView,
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
const { pageGate } = await import('../../src/main/page-gate');
const { SafeBrowsingGuard } = await import('../../src/main/safe-browsing/guard');
const { gateLoads } = await import('../../src/main/load-gate');
const { firstLoadPending } = await import('../../src/main/agents/pickers');
const NODE = 'n1' as NodeId;
const FIRST = 'https://first.test/';
const SECOND = 'https://second.test/';

/** The session's waits, in order: proxyReady answers the first not yet over (as index.ts' does), else null. */
function setup(waits: Array<ReturnType<typeof held>>, nav?: { entries: { url: string; title: string }[]; index: number }) {
  const state = { nodes: nodesFrom([{ kind: 'tab', id: NODE, url: FIRST, title: '', section: 'today', chordId: 'c1' } as SidebarNode]), live: {}, windows: {}, chords: { c1: { id: 'c1' } }, settings: { tabCounts: {} } } as unknown as State;
  const commands: Command[] = [];
  const proxyReady = vi.fn(() => waits.find((w) => !w.over)?.promise ?? null);
  const manager = new TabManager({
    state: () => state,
    dispatch: (c: Command) => void commands.push(c),
    sessionFor: () => ({}) as Session,
    proxyReady,
    createInternalView: () => new FakeView() as unknown as WebContentsView,
    windowFor: () => 'w1',
    onContentsCreated: vi.fn(),
    onVisit: vi.fn(),
    onTitle: vi.fn(),
    onPopupCreated: vi.fn(),
    onPeek: vi.fn(),
  } as never);
  // A tab put to sleep (or held for its proxy, #331): the history it had, loaded instead of its address.
  if (nav) manager.restoreHistoryOnLoad(NODE, nav as never);
  const view = manager.ensure(NODE) as unknown as FakeView;
  const page = view.page as FakeContents;
  const loaded = () => page.loadURL.mock.calls.map(([url]) => url as string);
  return { manager, page, loaded, commands, proxyReady };
}

function held() {
  const wait = { over: false, promise: Promise.resolve(), resolve: () => {} };
  wait.promise = new Promise<void>((r) => (wait.resolve = () => ((wait.over = true), r())));
  return wait;
}
const tick = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('a page’s load waiting for its session (#189)', () => {
  it('a navigation asked for during the wait is the one that loads: the first never lands over it', async () => {
    const rules = held();
    const t = setup([rules]);
    // By the navigation the session is ready (its rules on), so it loads at once; the first's wait ends after.
    rules.over = true;
    t.manager.navigate(NODE, SECOND);
    expect(t.loaded()).toEqual([SECOND]);
    rules.resolve();
    await tick();
    expect(t.loaded()).toEqual([SECOND]);
  });

  it('both waiting on one promise: only the newer loads', async () => {
    const rules = held();
    const t = setup([rules]);
    t.manager.navigate(NODE, SECOND);
    rules.resolve();
    await tick();
    expect(t.loaded()).toEqual([SECOND]);
  });

  it('a load main asks for itself (an upload into a new tab) replaces the tab’s own first load', async () => {
    const rules = held();
    const t = setup([rules]);
    const upload = vi.fn();
    t.manager.whenProxied(t.page as unknown as WebContents, upload);
    rules.resolve();
    await tick();
    expect(upload).toHaveBeenCalledOnce();
    expect(t.loaded()).toEqual([]);
  });

  it('the session not ready when its wait ends (its proxy changed meanwhile): waits again before loading', async () => {
    const rules = held();
    const proxy = held();
    const t = setup([rules, proxy]);
    rules.resolve();
    await tick();
    expect(t.loaded()).toEqual([]);
    proxy.resolve();
    await tick();
    expect(t.loaded()).toEqual([FIRST]);
  });

  it('while it waits, the tab shows loading, and a tool call knows a page is on its way', async () => {
    const rules = held();
    const t = setup([rules]);
    expect(t.commands).toContainEqual({ t: 'tab.live', nodeId: NODE, live: { loading: true, waitingForSession: true } });
    expect(firstLoadPending(t.page)).toBe(true);
    rules.resolve();
    await tick();
    expect(t.loaded()).toEqual([FIRST]);
    expect(firstLoadPending(t.page)).toBe(false);
  });

  it('Stop during the wait (#277): its load is dropped, the tab stops showing loading, nothing left pending', async () => {
    const rules = held();
    const t = setup([rules]);
    expect(t.manager.stopWaiting(t.page as never)).toBe(true);
    expect(t.commands.at(-1)).toEqual({ t: 'tab.live', nodeId: NODE, live: { loading: false, waitingForSession: false } });
    expect(firstLoadPending(t.page)).toBe(false);
    rules.resolve();
    await tick();
    expect(t.loaded()).toEqual([]);
    // A load asked for after Stop goes as usual.
    t.manager.navigate(NODE, SECOND);
    expect(t.loaded()).toEqual([SECOND]);
  });

  it('Reload after Stop on a page that never loaded (round 1 of #282): its tab’s address loads; a page with history reloads', async () => {
    const rules = held();
    const t = setup([rules]);
    t.manager.stopWaiting(t.page as never);
    rules.resolve();
    await tick();
    t.manager.reload(t.page as never);
    expect(t.loaded()).toEqual([FIRST]);
    expect(t.page.reload).not.toHaveBeenCalled();
    // Once it has history, Reload is the page's own.
    Object.assign(t.page.navigationHistory, { length: () => 1, getEntryAtIndex: () => ({ url: FIRST }) });
    t.manager.reload(t.page as never);
    expect(t.page.reload).toHaveBeenCalledOnce();
  });

  it('held for its proxy (#331, Neon’s SF1-r2): until its page restores, its saved back/forward history is the one it had, never an empty one', async () => {
    const rules = held();
    const nav = { entries: [{ url: 'https://a.test/', title: 'A' }, { url: FIRST, title: 'First' }], index: 1 };
    const t = setup([rules], nav);
    // Waiting for its session: the page has nothing yet, and a flush (every 2 s, or at quit) saves what this says.
    expect(t.manager.history(NODE)).toEqual(nav);
    rules.resolve();
    await tick();
    expect(t.page.navigationHistory.restore).toHaveBeenCalledWith({ entries: nav.entries, index: 1 });
    // Once the page has committed, its own history is what's saved.
    Object.assign(t.page.navigationHistory, { length: () => 2, getAllEntries: () => nav.entries, getActiveIndex: () => 1 });
    t.page.emit('did-navigate', {}, FIRST);
    expect(t.manager.history(NODE)).toEqual({ entries: nav.entries.map((e) => expect.objectContaining({ url: e.url })), index: 1 });
  });

  it('held for its proxy, with an icon (Carbon’s SF4 on #331): it says its page is waiting, so its spinner shows over the icon, until the page loads', async () => {
    const rules = held();
    const t = setup([rules]);
    expect(t.commands).toContainEqual({ t: 'tab.live', nodeId: NODE, live: { loading: true, waitingForSession: true } });
    rules.resolve();
    await tick();
    expect(t.loaded()).toEqual([FIRST]);
    expect(t.commands.at(-1)).toEqual({ t: 'tab.live', nodeId: NODE, live: { waitingForSession: false } });
  });

  it('your Stop on a tab held for its proxy (Carbon’s B3 on #331): only its spinner stops; its saved history comes back once the proxy takes', async () => {
    const rules = held();
    const nav = { entries: [{ url: 'https://a.test/', title: 'A' }, { url: FIRST, title: 'First' }], index: 1 };
    const t = setup([rules], nav);
    t.manager.userStop(t.page as never);
    expect(t.commands.at(-1)).toEqual({ t: 'tab.live', nodeId: NODE, live: { loading: false, waitingForSession: false } });
    expect(t.manager.history(NODE)).toEqual(nav);
    rules.resolve();
    await tick();
    expect(t.page.navigationHistory.restore).toHaveBeenCalledWith({ entries: nav.entries, index: 1 });
    expect(t.loaded()).toEqual([]);
  });

  it('Reload after your Stop on a held tab, its proxy still failing (Carbon’s N-R2-1): it shows waiting again, and its history still comes back once', async () => {
    const rules = held();
    const nav = { entries: [{ url: 'https://a.test/', title: 'A' }, { url: FIRST, title: 'First' }], index: 1 };
    const t = setup([rules], nav);
    t.manager.userStop(t.page as never);
    t.manager.reload(t.page as never);
    expect(t.commands.at(-1)).toEqual({ t: 'tab.live', nodeId: NODE, live: { loading: true, waitingForSession: true } });
    rules.resolve();
    await tick();
    expect(t.page.navigationHistory.restore).toHaveBeenCalledOnce();
    expect(t.loaded()).toEqual([]);
  });

  it('your Stop on a page whose own navigation waits (#277): still dropped', async () => {
    const rules = held();
    const t = setup([rules]);
    t.manager.userStop(t.page as never);
    rules.resolve();
    await tick();
    expect(t.loaded()).toEqual([]);
  });

  it('Reload of a held tab whose restore was dropped (Safe Browsing’s stopWaiting; Carbon’s B3): its saved history restores, once the session is ready, never a navigation over it', async () => {
    const rules = held();
    const nav = { entries: [{ url: 'https://a.test/', title: 'A' }, { url: FIRST, title: 'First' }], index: 1 };
    const t = setup([rules], nav);
    t.manager.stopWaiting(t.page as never);
    const proxy = held();
    (t.manager as unknown as { deps: { proxyReady: () => unknown } }).deps.proxyReady = () => (proxy.over ? null : proxy.promise);
    t.manager.reload(t.page as never);
    expect(t.page.navigationHistory.restore).not.toHaveBeenCalled();
    proxy.resolve();
    await tick();
    expect(t.page.navigationHistory.restore).toHaveBeenCalledWith({ entries: nav.entries, index: 1 });
    expect(t.loaded()).toEqual([]);
    expect(t.manager.history(NODE)).toEqual(nav);
  });

  it('Reload while its first load waits, the page having only an empty first entry (a tab held for its proxy, #331): left alone, it loads once the session is ready', async () => {
    const rules = held();
    const t = setup([rules]);
    // A page made again while its session is held can show one empty entry before anything loads.
    Object.assign(t.page.navigationHistory, { length: () => 1, getEntryAtIndex: () => ({ url: '' }) });
    t.manager.reload(t.page as never);
    expect(t.page.reload).not.toHaveBeenCalled();
    rules.resolve();
    await tick();
    expect(t.loaded()).toEqual([FIRST]);
    expect(t.page.reload).not.toHaveBeenCalled();
  });

  it('Reload while a navigation waits for its session (round 1 of #292, SF3; Neon’s B2): it takes that load’s place, and reloads once the session is ready', async () => {
    const rules = held();
    const t = setup([]);
    Object.assign(t.page.navigationHistory, { length: () => 1, getEntryAtIndex: () => ({ url: FIRST }) });
    rules.over = false;
    const waits = [rules];
    // The session waits again (its proxy set anew), and a navigation is queued behind it.
    (t.manager as unknown as { deps: { proxyReady: () => unknown } }).deps.proxyReady = () => waits.find((w) => !w.over)?.promise ?? null;
    t.manager.navigate(NODE, SECOND);
    t.manager.reload(t.page as never);
    expect(t.page.reload).not.toHaveBeenCalled();
    rules.resolve();
    await tick();
    expect(t.page.reload).toHaveBeenCalledOnce();
    expect(t.loaded()).not.toContain(SECOND);
  });

  it('Hard Reload (round 1 of #292, SF2): the same, ignoring the cache; a page that never loaded loads its address', async () => {
    const t = setup([]);
    const page = t.page as unknown as { reloadIgnoringCache: ReturnType<typeof vi.fn> };
    page.reloadIgnoringCache = vi.fn();
    Object.assign(t.page.navigationHistory, { length: () => 1, getEntryAtIndex: () => ({ url: FIRST }) });
    t.manager.reload(t.page as never, { ignoreCache: true });
    expect(page.reloadIgnoringCache).toHaveBeenCalledOnce();
    expect(t.page.reload).not.toHaveBeenCalled();
    Object.assign(t.page.navigationHistory, { length: () => 0 });
    t.page.loadURL.mockClear();
    t.manager.reload(t.page as never, { ignoreCache: true });
    expect(t.loaded()).toEqual([FIRST]);
  });

  it('Reload while the tab’s own first load still waits (round 1 of #292, Opus’s N1): left alone, it loads once', async () => {
    const rules = held();
    const t = setup([rules]);
    t.manager.reload(t.page as never);
    rules.resolve();
    await tick();
    expect(t.loaded()).toEqual([FIRST]);
    expect(t.page.reload).not.toHaveBeenCalled();
  });

  it.each(['reload', 'back', 'forward'] as const)('%s while its session waits again (Neon’s B2, round 1 of #292): after it’s ready, never before', async (what) => {
    const rules = held();
    const t = setup([]);
    const history = t.page.navigationHistory as unknown as Record<string, unknown>;
    Object.assign(history, { length: () => 2, getEntryAtIndex: () => ({ url: FIRST }), canGoBack: () => true, canGoForward: () => true, goBack: vi.fn(), goForward: vi.fn() });
    const waits = [rules];
    (t.manager as unknown as { deps: { proxyReady: () => unknown } }).deps.proxyReady = () => waits.find((w) => !w.over)?.promise ?? null;
    if (what === 'reload') t.manager.reload(t.page as never);
    else t.manager.go(t.page as never, what);
    const done = () => (what === 'reload' ? t.page.reload : history[what === 'back' ? 'goBack' : 'goForward']) as ReturnType<typeof vi.fn>;
    expect(done()).not.toHaveBeenCalled();
    rules.resolve();
    await tick();
    expect(done()).toHaveBeenCalledOnce();
  });

  it('Back or Forward with nowhere to go: nothing, and a load waiting isn’t dropped for it (round 2 of #292)', async () => {
    const rules = held();
    const t = setup([rules]);
    Object.assign(t.page.navigationHistory, { canGoBack: () => false, canGoForward: () => false, goBack: vi.fn(), goForward: vi.fn() });
    t.manager.go(t.page as never, 'back');
    rules.resolve();
    await tick();
    // The tab's first load, which was waiting, still came.
    expect(t.loaded()).toEqual([FIRST]);
  });

  it('Back once its session is ready, but nothing left to go back to by then: nothing, and the tab stops showing loading', async () => {
    const rules = held();
    const t = setup([]);
    let can = true;
    const goBack = vi.fn();
    Object.assign(t.page.navigationHistory, { canGoBack: () => can, goBack });
    (t.manager as unknown as { deps: { proxyReady: () => unknown } }).deps.proxyReady = () => (rules.over ? null : rules.promise);
    t.manager.go(t.page as never, 'back');
    can = false;
    rules.resolve();
    await tick();
    expect(goBack).not.toHaveBeenCalled();
    // Its spinner, put on while it waited, comes off (round 2 of #292).
    expect(t.commands.filter((c) => c.t === 'tab.live').at(-1)).toEqual({ t: 'tab.live', nodeId: NODE, live: { loading: false } });
  });

  it('closed while a load waits (Neon’s SF2): the close takes a moment, and no load starts in it', async () => {
    const rules = held();
    const t = setup([rules]);
    // Electron's close isn't at once: the page is still there while it goes.
    t.page.close.mockImplementation(() => undefined);
    t.manager.destroy(NODE);
    rules.resolve();
    await tick();
    expect(t.loaded()).toEqual([]);
  });

  it('a floating page (Peek, a mini window) closed while its load waits (round 2 of #292): no load starts in its close', async () => {
    const rules = held();
    const t = setup([rules]);
    const view = t.manager.createFloating('f1' as NodeId, { session: {} as Session, url: SECOND, private: false }) as unknown as FakeView;
    const page = view.page as FakeContents;
    page.close.mockImplementation(() => undefined);
    t.manager.closeFloating('f1' as NodeId);
    rules.resolve();
    await tick();
    expect(page.loadURL).not.toHaveBeenCalled();
  });

  it('Reload, Back or Forward on a page already gone (Neon’s SF3: its menu outlived it): nothing', () => {
    const t = setup([]);
    t.page.loadURL.mockClear();
    t.page.destroyed = true;
    const goBack = vi.fn();
    // As Electron's does: a page gone throws on its history (round 2 of #292).
    const gone = () => {
      throw new Error('Object has been destroyed');
    };
    Object.assign(t.page.navigationHistory, { goBack, canGoBack: gone, canGoForward: gone, length: gone, getEntryAtIndex: gone });
    expect(() => t.manager.reload(t.page as never)).not.toThrow();
    expect(() => t.manager.go(t.page as never, 'back')).not.toThrow();
    expect(t.page.reload).not.toHaveBeenCalled();
    expect(goBack).not.toHaveBeenCalled();
    expect(t.loaded()).toEqual([]);
  });

  it('Reload after Stop while it was primed (#287): a history of only the blank page is no history, so its address loads', () => {
    const t = setup([]);
    const history = t.page.navigationHistory as unknown as { length: () => number; getEntryAtIndex: (i: number) => { url: string } | null };
    history.length = () => 1;
    history.getEntryAtIndex = () => ({ url: 'about:blank' });
    t.page.loadURL.mockClear();
    t.manager.reload(t.page as never);
    expect(t.loaded()).toEqual([FIRST]);
    expect(t.page.reload).not.toHaveBeenCalled();
  });

  it.each(['back', 'forward'] as const)('%s while a load waits for its session (#287; Neon’s B2): it takes that load’s place, and goes once the session is ready', async (way) => {
    const rules = held();
    const t = setup([rules]);
    const history = t.page.navigationHistory as unknown as Record<string, unknown>;
    Object.assign(history, { canGoBack: () => true, canGoForward: () => true, goBack: vi.fn(), goForward: vi.fn() });
    t.manager.go(t.page as never, way);
    expect(history[way === 'back' ? 'goBack' : 'goForward']).not.toHaveBeenCalled();
    rules.resolve();
    await tick();
    expect(history[way === 'back' ? 'goBack' : 'goForward']).toHaveBeenCalledOnce();
    expect(t.loaded()).toEqual([]);
    expect(firstLoadPending(t.page)).toBe(false);
  });

  it('Stop on a page not waiting: nothing to drop (the page’s own Stop does the rest)', () => {
    const t = setup([]);
    expect(t.loaded()).toEqual([FIRST]);
    expect(t.manager.stopWaiting(t.page as never)).toBe(false);
  });

  it('a wait that rejects (#299; the gate never gives one since round 1 of #323, so a backstop): over, the page loads; asked again, the same rejected wait doesn’t spin', async () => {
    const failed = Promise.reject(new Error('a wait that rejects'));
    failed.catch(() => {});
    const t = setup([]);
    t.page.loadURL.mockClear();
    // The gate keeps answering the same rejected wait (page-gate.ts keeps one promise per session).
    (t.manager as unknown as { deps: { proxyReady: () => unknown } }).deps.proxyReady = () => failed;
    t.manager.navigate(NODE, SECOND);
    await tick();
    await tick();
    expect(t.loaded()).toEqual([SECOND]);
    expect(firstLoadPending(t.page)).toBe(false);
  });

  it('the rules’ wait failing while the proxy is still being set (Opus’s B1 on #323): nothing loads until the proxy is', async () => {
    const proxy = held();
    const failed = Promise.reject(new Error('the rules couldn’t be turned on'));
    failed.catch(() => {});
    const t = setup([]);
    t.page.loadURL.mockClear();
    const gate = pageGate<Session>({ proxy: () => (proxy.over ? null : proxy.promise), rules: () => failed });
    (t.manager as unknown as { deps: { proxyReady: unknown } }).deps.proxyReady = gate;
    t.manager.navigate(NODE, SECOND);
    await tick();
    await tick();
    expect(t.loaded()).toEqual([]);
    proxy.resolve();
    await tick();
    await tick();
    expect(t.loaded()).toEqual([SECOND]);
  });

  it.each([
    ['Reload', {}],
    ['Hard Reload', { ignoreCache: true }],
  ])('%s in a mini window or a Peek during its first load (Opus’s SF1 on #323): its page still loads, once', async (_, options) => {
    const rules = held();
    const t = setup([rules]);
    const view = t.manager.createFloating('f1' as NodeId, { session: {} as Session, url: SECOND, private: false }) as unknown as FakeView;
    const page = view.page as FakeContents;
    t.manager.reload(page as never, options);
    rules.resolve();
    await tick();
    expect(page.loadURL.mock.calls.map(([url]) => url)).toEqual([SECOND]);
    expect(page.reload).not.toHaveBeenCalled();
  });

  it('Reload in a mini window stopped before its first load (Opus’s SF1): its address loads, once the session is ready', async () => {
    const rules = held();
    const t = setup([rules]);
    const view = t.manager.createFloating('f1' as NodeId, { session: {} as Session, url: SECOND, private: false }) as unknown as FakeView;
    const page = view.page as FakeContents;
    t.manager.stopWaiting(page as never);
    t.manager.reload(page as never);
    expect(page.loadURL).not.toHaveBeenCalled();
    rules.resolve();
    await tick();
    expect(page.loadURL.mock.calls.map(([url]) => url)).toEqual([SECOND]);
    expect(page.reload).not.toHaveBeenCalled();
  });

  it('a load waiting, then Back (a mini window’s, or the menu’s), then the session ready (Opus’s N2): back, and no stale load', async () => {
    const rules = held();
    const t = setup([rules]);
    t.page.loadURL.mockClear();
    t.manager.navigate(NODE, SECOND);
    rules.over = false;
    const goBack = vi.fn();
    Object.assign(t.page.navigationHistory, { canGoBack: () => true, goBack });
    t.manager.go(t.page as never, 'back');
    rules.resolve();
    await tick();
    expect(goBack).toHaveBeenCalledOnce();
    expect(t.loaded()).toEqual([]);
  });

  it('a restored history that fails while the session changes (Neon’s NN2 on #323): its address loads once the session is ready', async () => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    t.manager.destroy(NODE);
    t.manager.restoreHistoryOnLoad(NODE, { entries: [{ url: FIRST, title: '' }], index: 0 } as never);
    const rules = held();
    waits.push(rules);
    const page = (t.manager.ensure(NODE) as unknown as FakeView).page as FakeContents;
    let fail!: (e: Error) => void;
    (page.navigationHistory as unknown as { restore: unknown }).restore = vi.fn(() => new Promise((_r, reject) => (fail = reject)));
    rules.resolve();
    await tick();
    const proxy = held();
    waits.push(proxy);
    fail(new Error('no'));
    await tick();
    expect(page.loadURL).not.toHaveBeenCalled();
    proxy.resolve();
    await tick();
    expect(page.loadURL.mock.calls.map(([url]) => url)).toEqual([FIRST]);
  });

  // #749 r1 (Opus's S1): a load refused before it started (load-gate.ts) has no events to take the tab's loading off.
  describe('an address for another program, refused', () => {
    const OTHER = 'zoommtg:x';
    const loadings = (commands: Command[]) => commands.flatMap((c) => (c.t === 'tab.live' && 'loading' in c.live ? [c.live.loading] : [])); // prettier-ignore
    const gate = (page: FakeContents) => {
      (page as unknown as { session: unknown }).session = { protocol: { isProtocolHandled: () => false } };
      const native = page.loadURL;
      gateLoads(page as never);
      return native;
    };
    /** The tab again, with that address as its own, its session not ready yet. */
    const again = (nav?: { url: string; title: string }[]) => {
      const t = setup([]);
      t.manager.destroy(NODE);
      if (nav) t.manager.restoreHistoryOnLoad(NODE, { entries: nav, index: 0 } as never);
      const state = (t.manager as unknown as { deps: { state(): State } }).deps.state();
      state.nodes = nodesFrom([{ kind: 'tab', id: NODE, url: OTHER, title: '', section: 'today', chordId: 'c1' } as SidebarNode]);
      const rules = held();
      t.proxyReady.mockImplementation(() => (rules.over ? null : rules.promise));
      return { ...t, rules, page: (t.manager.ensure(NODE) as unknown as FakeView).page as FakeContents };
    };

    it('sent there while its session waits: the tab isn’t loading for good', async () => {
      const waits: Array<ReturnType<typeof held>> = [];
      const t = setup(waits);
      const native = gate(t.page);
      const rules = held();
      waits.push(rules);
      t.manager.navigate(NODE, OTHER);
      expect(loadings(t.commands).at(-1)).toBe(true);
      rules.resolve();
      await tick();
      expect(native.mock.calls.map(([url]) => url)).toEqual([FIRST]);
      expect(loadings(t.commands).at(-1)).toBe(false);
    });

    it.each([
      ['its own address, from the first', undefined],
      ['its own address, after a history that’s never restored', [{ url: OTHER, title: '' }]],
    ])('%s: the same', async (_, nav) => {
      const t = again(nav);
      const native = gate(t.page);
      t.rules.resolve();
      await tick();
      await tick();
      expect(native).not.toHaveBeenCalled();
      expect(loadings(t.commands).at(-1)).toBe(false);
    });

    it('with a newer load on its way: that one’s loading stays', async () => {
      const t = setup([]);
      gate(t.page);
      t.page.isLoading = () => true;
      t.manager.navigate(NODE, OTHER);
      await tick();
      expect(loadings(t.commands).at(-1)).toBe(true);
    });

    it('with a newer load waiting for the session: the same', async () => {
      const waits: Array<ReturnType<typeof held>> = [];
      const t = setup(waits);
      gate(t.page);
      t.manager.navigate(NODE, OTHER);
      waits.push(held());
      t.manager.navigate(NODE, SECOND);
      await tick();
      expect(loadings(t.commands).at(-1)).toBe(true);
    });
  });

  it('a saved history with an address for another program in it (#712): never restored, the tab’s own address loads', async () => {
    const t = setup([]);
    t.manager.destroy(NODE);
    t.manager.restoreHistoryOnLoad(NODE, { entries: [{ url: FIRST, title: '' }, { url: 'zoommtg:x', title: '' }], index: 1 } as never);
    const rules = held();
    t.proxyReady.mockImplementation(() => (rules.over ? null : rules.promise));
    const page = (t.manager.ensure(NODE) as unknown as FakeView).page as FakeContents;
    (page as unknown as { session: unknown }).session = { protocol: { isProtocolHandled: () => false } };
    rules.resolve();
    await tick();
    expect(page.navigationHistory.restore).not.toHaveBeenCalled();
    expect(page.loadURL.mock.calls.map(([url]) => url)).toEqual([FIRST]);
  });

  it('a navigation while a restored history is on its way, then the restore failing (Neon’s round 2 of #323): the navigation stays', async () => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    t.manager.destroy(NODE);
    t.manager.restoreHistoryOnLoad(NODE, { entries: [{ url: FIRST, title: '' }], index: 0 } as never);
    let fail!: (e: Error) => void;
    const rules = held();
    waits.push(rules);
    const page = (t.manager.ensure(NODE) as unknown as FakeView).page as FakeContents;
    (page.navigationHistory as unknown as { restore: unknown }).restore = vi.fn(() => new Promise((_r, reject) => (fail = reject)));
    rules.resolve();
    await tick();
    t.manager.navigate(NODE, SECOND);
    fail(new Error('no'));
    await tick();
    expect(page.loadURL.mock.calls.map(([url]) => url)).toEqual([SECOND]);
  });

  it('Back or Forward waiting for the session (Neon’s round 2 of #323): Safe Browsing hears of it, as of a navigation', async () => {
    const rules = held();
    const t = setup([rules]);
    const navigationQueued = vi.fn();
    (t.manager as unknown as { deps: { navigationQueued: unknown } }).deps.navigationQueued = navigationQueued;
    Object.assign(t.page.navigationHistory, { canGoBack: () => true, canGoForward: () => true, goBack: vi.fn(), goForward: vi.fn() });
    t.manager.go(t.page as never, 'back');
    expect(navigationQueued).toHaveBeenCalledWith(t.page);
    navigationQueued.mockClear();
    rules.resolve();
    await tick();
    // The session ready: no wait, nothing to tell.
    t.manager.go(t.page as never, 'forward');
    expect(navigationQueued).not.toHaveBeenCalled();
  });

  it('a page on its way to an unsafe address, then your navigation waiting for the session (Opus’s L1, round 2 of #323): it never arrives unwarned; yours loads after', async () => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    const stop = vi.fn();
    Object.assign(t.page, { stop, session: { isPersistent: () => true } });
    let answer!: (v: unknown) => void;
    const guard = new SafeBrowsingGuard({ state: () => t.manager['deps'].state(), dispatch: (c: Command) => void t.commands.push(c), enabled: () => true, check: () => new Promise((r) => (answer = r)), isTab: () => true, warn: vi.fn(), openerOf: () => undefined, handOver: vi.fn(), closeTab: vi.fn() } as never);
    (t.manager as unknown as { deps: { navigationQueued: unknown } }).deps.navigationQueued = (c: WebContents) => guard.navigationQueued(c);
    guard.attach(t.page as never, NODE);
    // The page heads to an address whose check is still out.
    t.page.emit('did-start-navigation', { url: 'https://unsafe.test/', isMainFrame: true, isSameDocument: false });
    // The session starts changing; you type another address, which waits.
    const proxy = held();
    waits.push(proxy);
    t.page.loadURL.mockClear();
    t.manager.navigate(NODE, SECOND);
    // The unsafe navigation is stopped: it can't arrive while its answer no longer counts.
    expect(stop).toHaveBeenCalledOnce();
    // Stopping it doesn't end the tab's loading: your page is on its way.
    t.page.emit('did-stop-loading');
    expect(t.commands.filter((c) => c.t === 'tab.live').at(-1)).toMatchObject({ live: { loading: true } });
    answer({ verdict: 'unsafe', kind: 'malware' });
    await tick();
    expect(t.page.loadURL).not.toHaveBeenCalled();
    proxy.resolve();
    await tick();
    expect(t.loaded()).toEqual([SECOND]);
  });

  it('a tab with a warning (Safe Browsing) is made no page, till it’s gone; then the pages before it come back', async () => {
    const t = setup([]);
    const nav = { entries: [{ url: FIRST, title: '' }], index: 0 };
    const live = t.manager['deps'].state().live as Record<string, unknown>;
    live[NODE] = { threat: { url: SECOND } };
    t.manager.warned(NODE, nav as never);
    expect([t.manager.get(NODE), t.manager.ensure(NODE), t.manager.history(NODE)]).toEqual([undefined, undefined, nav]);
    t.manager.sleep(NODE);
    expect(t.manager.history(NODE)).toEqual(nav);
    live[NODE] = { threat: null };
    expect(t.manager.ensure(NODE)).toBeDefined();
  });

  it('an address opened over a warning never has the title of the page before it', async () => {
    const t = setup([]);
    const node = nodeOf(t.manager['deps'].state(), NODE) as { title: string; url: string };
    node.title = 'Your bank';
    t.manager.warned(NODE, { entries: [{ url: FIRST, title: 'Your bank' }], index: 0 } as never);
    node.url = SECOND;
    t.manager.openOver(NODE, SECOND);
    const page = (t.manager.get(NODE) as unknown as FakeView).page as FakeContents;
    Object.assign(page, { getTitle: () => '', getURL: () => SECOND });
    t.commands.length = 0;
    page.emit('did-navigate', {}, SECOND, 200);
    expect(JSON.stringify(t.commands)).not.toContain('Your bank');
  });

  it('an address opened over a warning comes after the pages before it; a file, or with none, by itself', () => {
    const nav = { entries: [FIRST, 'https://later.test/'].map((url) => ({ url, title: '' })), index: 0 };
    for (const [url, kept, after] of [[SECOND, nav, [FIRST, SECOND]], ['file:///a.html', nav, null], [SECOND, null, null]] as const) {
      const t = setup([]);
      t.manager.warned(NODE, kept as never);
      let given: unknown = 'none';
      vi.spyOn(t.manager, 'ensure').mockImplementation((id) => void (given = t.manager.history(id)));
      t.manager.openOver(NODE, url);
      expect(given).toEqual(after ? { entries: after.map((u) => ({ url: u, title: '' })), index: 1 } : null);
    }
  });

  it('your navigation waiting when the page before has arrived (nothing in flight): nothing stopped', async () => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    const stop = vi.fn();
    Object.assign(t.page, { stop, session: { isPersistent: () => true } });
    const guard = new SafeBrowsingGuard({ state: () => t.manager['deps'].state(), dispatch: vi.fn(), enabled: () => true, check: async () => ({ verdict: 'safe' }), isTab: () => true, warn: vi.fn(), openerOf: () => undefined, handOver: vi.fn(), closeTab: vi.fn() } as never);
    (t.manager as unknown as { deps: { navigationQueued: unknown } }).deps.navigationQueued = (c: WebContents) => guard.navigationQueued(c);
    guard.attach(t.page as never, NODE);
    t.page.emit('did-start-navigation', { url: FIRST, isMainFrame: true, isSameDocument: false });
    t.page.emit('did-navigate', {}, FIRST, 200);
    waits.push(held());
    t.manager.navigate(NODE, SECOND);
    expect(stop).not.toHaveBeenCalled();
  });

  it('a link that wants a new tab, in a mini window or a Peek: never loaded in the floating page itself (#606, was #326)', async () => {
    // #606 made it a tab behind (tabs-floating-sandbox.test.ts): a fresh load in the floating page's top would drop a
    // sandboxed frame's flags. With nowhere to put that tab (no floatingHome), nothing opens, and the page stays put.
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    const view = t.manager.createFloating('f1' as NodeId, { session: {} as Session, url: SECOND, private: false }) as unknown as FakeView;
    const page = view.page as FakeContents;
    page.loadURL.mockClear();
    const proxy = held();
    waits.push(proxy);
    const open = page.setWindowOpenHandler.mock.calls[0]![0] as (d: object) => { action: string };
    expect(open({ url: 'https://third.test/', disposition: 'foreground-tab', features: '', frameName: '', referrer: {}, postBody: null }).action).toBe('deny');
    proxy.resolve();
    await tick();
    expect(page.loadURL).not.toHaveBeenCalled();
  });

  it('a page that crashed, reloaded by itself (#326): once the session is ready', async () => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    // A page that had loaded: its history has it.
    Object.assign(t.page.navigationHistory, { length: () => 1, getEntryAtIndex: () => ({ url: FIRST }) });
    const proxy = held();
    waits.push(proxy);
    t.page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
    expect(t.page.reload).not.toHaveBeenCalled();
    proxy.resolve();
    await tick();
    expect(t.page.reload).toHaveBeenCalledOnce();
  });

  it('a page opened again at an address (a PDF citation’s page, #326): loaded, then reloaded, once the session is ready', async () => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    t.page.loadURL.mockClear();
    const proxy = held();
    waits.push(proxy);
    t.manager.reopenAt(t.page as never, 'https://first.test/doc.pdf#page=3');
    expect(t.page.loadURL).not.toHaveBeenCalled();
    proxy.resolve();
    await tick();
    expect(t.loaded()).toEqual(['https://first.test/doc.pdf#page=3']);
    expect(t.page.reload).toHaveBeenCalledOnce();
  });

  describe('a PDF citation’s page opened again (Neon’s B1, round 1 of #333): its reload', () => {
    /** The page's loadURL answered when the test says. */
    const answered = (t: ReturnType<typeof setup>) => {
      let resolve!: () => void;
      let reject!: (e: Error) => void;
      t.page.loadURL.mockImplementationOnce(() => new Promise<void>((res, rej) => ((resolve = res), (reject = rej))));
      return { resolve: () => resolve(), reject: () => reject(new Error('ERR_ABORTED')) };
    };

    it('not after a load that was stopped (Stop, your own navigation)', async () => {
      const t = setup([]);
      const load = answered(t);
      t.manager.reopenAt(t.page as never, 'https://first.test/doc.pdf#page=3');
      load.reject();
      await tick();
      expect(t.page.reload).not.toHaveBeenCalled();
    });

    it('not once another load was asked for meanwhile (yours, another citation’s)', async () => {
      const t = setup([]);
      const load = answered(t);
      t.manager.reopenAt(t.page as never, 'https://first.test/doc.pdf#page=3');
      t.manager.navigate(NODE, SECOND);
      load.resolve();
      await tick();
      expect(t.page.reload).not.toHaveBeenCalled();
    });

    it('through the gate: the session changing while it loaded, the reload waits for it', async () => {
      const waits: Array<ReturnType<typeof held>> = [];
      const t = setup(waits);
      const load = answered(t);
      t.manager.reopenAt(t.page as never, 'https://first.test/doc.pdf#page=3');
      const proxy = held();
      waits.push(proxy);
      const navigationQueued = vi.fn();
      (t.manager as unknown as { deps: { navigationQueued: unknown } }).deps.navigationQueued = navigationQueued;
      load.resolve();
      await tick();
      expect(t.page.reload).not.toHaveBeenCalled();
      // The reload's own wait: Safe Browsing hears of it (Opus's round 2 of #333).
      expect(navigationQueued).toHaveBeenCalledWith(t.page);
      proxy.resolve();
      await tick();
      expect(t.page.reload).toHaveBeenCalledOnce();
    });
  });

  it('a crash while your navigation waits for the session (Opus’s SF1, round 1 of #333): no reload over it; yours loads', async () => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    Object.assign(t.page.navigationHistory, { length: () => 1, getEntryAtIndex: () => ({ url: FIRST }) });
    t.page.loadURL.mockClear();
    const proxy = held();
    waits.push(proxy);
    t.manager.navigate(NODE, SECOND);
    t.page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
    proxy.resolve();
    await tick();
    expect(t.page.reload).not.toHaveBeenCalled();
    expect(t.loaded()).toEqual([SECOND]);
  });

  it('a crash reload that didn’t run (your navigation waited) isn’t counted (Opus’s round 2 of #333): two more crashes still reload', async () => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    Object.assign(t.page.navigationHistory, { length: () => 1, getEntryAtIndex: () => ({ url: FIRST }) });
    const proxy = held();
    waits.push(proxy);
    t.manager.navigate(NODE, SECOND);
    t.page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
    proxy.resolve();
    await tick();
    t.page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
    t.page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
    expect(t.page.reload).toHaveBeenCalledTimes(2);
    expect(t.commands).not.toContainEqual(expect.objectContaining({ live: expect.objectContaining({ crashed: true }) }));
  });

  it.each([
    ['tabs.load (extensions’ update, a link from Peek or a mini window)', (t: ReturnType<typeof setup>) => t.manager.load(t.page as never, SECOND)],
    ['tabs.reload', (t: ReturnType<typeof setup>) => t.manager.reload(t.page as never)],
    ['tabs.reopenAt (a PDF citation)', (t: ReturnType<typeof setup>) => t.manager.reopenAt(t.page as never, SECOND)],
    ['tabs.queueLoad (the agent’s navigate and back)', (t: ReturnType<typeof setup>) => t.manager.queueLoad(t.page as never, () => undefined)],
  ])('%s waiting for the session (Neon’s SF3, Opus’s SF2, round 1 of #333): Safe Browsing hears of it', (_, ask) => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    Object.assign(t.page.navigationHistory, { length: () => 1, getEntryAtIndex: () => ({ url: FIRST }) });
    const navigationQueued = vi.fn();
    (t.manager as unknown as { deps: { navigationQueued: unknown } }).deps.navigationQueued = navigationQueued;
    waits.push(held());
    ask(t);
    expect(navigationQueued).toHaveBeenCalledWith(t.page);
  });

  it('a load that waited, then didn’t load after all (round 1 of #333): the tab stops showing loading', async () => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    const proxy = held();
    waits.push(proxy);
    t.manager.queueLoad(t.page as never, () => false);
    expect(t.commands.at(-1)).toEqual({ t: 'tab.live', nodeId: NODE, live: { loading: true, waitingForSession: true } });
    proxy.resolve();
    await tick();
    expect(t.commands.at(-1)).toEqual({ t: 'tab.live', nodeId: NODE, live: { loading: false } });
  });

  it.each([
    ['before it asks', true],
    ['while it waits', false],
  ])('a page closed %s (Neon’s NB1, round 2 of #333): the load never runs, and whoever waits on it hears so', async (_, before) => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    const proxy = held();
    waits.push(proxy);
    const load = vi.fn();
    const overtaken = vi.fn();
    if (before) t.page.destroy();
    t.manager.queueLoad(t.page as never, load, overtaken);
    if (!before) t.page.destroy();
    proxy.resolve();
    await tick();
    expect(load).not.toHaveBeenCalled();
    expect(overtaken).toHaveBeenCalledOnce();
  });

  it('a second waiting load over the first, which then doesn’t load (Neon’s NSF2, round 2 of #333): the tab stops showing loading', async () => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    const proxy = held();
    waits.push(proxy);
    t.manager.queueLoad(t.page as never, () => undefined);
    t.manager.queueLoad(t.page as never, () => false);
    proxy.resolve();
    await tick();
    expect(t.commands.filter((c) => c.t === 'tab.live').at(-1)).toEqual({ t: 'tab.live', nodeId: NODE, live: { loading: false } });
  });

  it('a load given up on while it waits (its drop: Fable’s FN3 on #333): never runs, the tab no longer loading for it; a later drop does nothing', async () => {
    const waits: Array<ReturnType<typeof held>> = [];
    const t = setup(waits);
    const proxy = held();
    waits.push(proxy);
    const load = vi.fn();
    const drop = t.manager.queueLoad(t.page as never, load);
    expect(t.commands.at(-1)).toEqual({ t: 'tab.live', nodeId: NODE, live: { loading: true, waitingForSession: true } });
    drop();
    expect(t.commands.at(-1)).toEqual({ t: 'tab.live', nodeId: NODE, live: { loading: false, waitingForSession: false } });
    // Nothing waits there now: Stop has nothing to drop.
    expect(t.manager.stopWaiting(t.page as never)).toBe(false);
    proxy.resolve();
    await tick();
    expect(load).not.toHaveBeenCalled();
    // A load asked for after, then the old drop: the new one stays.
    const next = held();
    waits.push(next);
    const later = vi.fn();
    t.manager.queueLoad(t.page as never, later);
    drop();
    next.resolve();
    await tick();
    expect(later).toHaveBeenCalledOnce();
  });

  it('closed during the wait: nothing loads, nothing left pending', async () => {
    const rules = held();
    const t = setup([rules]);
    t.page.destroy();
    rules.resolve();
    await tick();
    expect(t.loaded()).toEqual([]);
    expect(firstLoadPending(t.page)).toBe(false);
  });
});
