/**
 * #601 PR 2: a sandboxed popup's tab's page made again with its limits put back, by a hidden sandboxed opener
 * (sandbox-remake.ts), never a fresh page. The order (B1): the guest is looked at on about:blank before anything loads;
 * the host is closed at once (SF1). Async against ensure (B4): one per tab, cancellable, checked again on arrival. A
 * remade page's mark is frozen, and its tripwire closes one that answers unsandboxed.
 */
import { EventEmitter } from 'node:events';
import { nodesFrom, sandboxPolicy, type Command, type NodeId, type SidebarNode, type State, type TabNode, type TabSandbox } from '@chord/core';
import type { HandlerDetails, Session, WebContentsView, WindowOpenHandlerResponse } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeContents, FakeView } from './fake-view';

vi.mock('electron', async () => ({
  WebContentsView: (await import('./fake-view')).FakeView,
  webContents: { fromFrame: () => undefined, getAllWebContents: () => [], getFocusedWebContents: () => null },
  BaseWindow: class extends EventEmitter {
    static getFocusedWindow = () => null;
  },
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
const { TabManager, fromTop } = await import('../../src/main/tabs');
const { frameFlags, hostPage, blankAnswered, remakeGuest } = await import('../../src/main/sandbox-remake');

const KEPT = 'kept' as NodeId;
const SANDBOXED_MESSAGE = "Failed to set the 'domain' property on 'Document': Assignment is forbidden for sandboxed iframes.";
const CLEAN_MESSAGE = "Failed to set the 'domain' property on 'Document': '' is an empty domain.";
/** The look on the blank guest, as Chromium answers it from an opaque host: sandboxed, opaque, scripts as made. */
const blank = (scripts: boolean) => ({ domain: SANDBOXED_MESSAGE, opaque: true, scripts, web: false });
const NAV = { entries: [{ url: 'https://news.example/a', title: 'A' }], index: 0 };

afterEach(() => vi.useRealTimers());

function setup({ sandbox = { state: 'marked', opaque: true, scripts: true } as TabSandbox | null, muted = false, agent = false } = {}) {
  const session = { name: 'shared' } as unknown as Session;
  /** The tab's chord's sign-ins now (a move to other sign-ins changes it). */
  const signIns = { now: session };
  const made: TabNode[] = [];
  const opener: SidebarNode = { kind: 'tab', id: 'n1' as NodeId, url: 'https://shop.example/', section: 'today', chordId: 'c1' } as SidebarNode;
  const kept = { kind: 'tab', id: KEPT, url: 'https://news.example/a', section: 'today', chordId: 'c1', muted, ...(sandbox ? { sandbox } : {}) } as TabNode;
  const state = { nodes: nodesFrom([opener, kept]), live: { [KEPT]: {} }, windows: { w1: { id: 'w1', activeChordId: 'c1' } }, chords: { c1: { id: 'c1', profileId: 'default', name: 'c1', icon: '✦', theme: {}, rank: 'a', createdAt: 0 } }, settings: { tabCounts: {} } } as unknown as State;
  const commands: Command[] = [];
  const rebuild = () => ((state as { nodes: State['nodes'] }).nodes = nodesFrom([opener, kept, ...made]));
  const hosts: FakeView[] = [];
  const shown: NodeId[] = [];
  const manager = new TabManager({
    state: () => state,
    dispatch: (c: Command) => {
      commands.push(c);
      if (c.t === 'tab.sandbox' && c.sandbox && kept.sandbox && !(kept.sandbox.state === 'marked' && c.sandbox.state === 'pending')) {
        kept.sandbox = c.sandbox;
        rebuild();
      }
      if (c.t === 'tab.live') (state.live as Record<string, unknown>)[c.nodeId] = { ...(state.live as Record<string, object>)[c.nodeId], ...c.live };
      // As the store does: tab.open makes the node, and its view.ensure runs at once.
      if (c.t === 'tab.open' && c.id) {
        made.push({ kind: 'tab', id: c.id, url: c.url, section: 'today', chordId: 'c1', ...(c.sandbox ? { sandbox: c.sandbox } : {}) } as TabNode);
        rebuild();
        manager.ensure(c.id);
      }
    },
    sessionFor: () => signIns.now,
    agentTab: () => agent,
    proxyReady: () => null,
    createInternalView: () => new FakeView() as unknown as WebContentsView,
    windowFor: () => 'w1',
    onContentsCreated: vi.fn(),
    onVisit: vi.fn(),
    onTitle: vi.fn(),
    onPopupCreated: vi.fn(),
    onPeek: vi.fn(),
    // As Browser's showPanes: the windows showing it ask for its page at once.
    onSandboxedPage: (id: NodeId) => {
      shown.push(id);
      manager.ensure(id);
    },
    createRemakeHost: (s: Session) => {
      const host = new FakeView();
      Object.assign(host.page, { session: s });
      hosts.push(host);
      return host as unknown as WebContentsView;
    },
  } as never);
  /** The host's frame opens its popup: Electron's guest for it (in `other` sign-ins if asked), answering the look with `answer`. */
  const popup = (answer: unknown, { url = 'about:blank', otherSignIns = false } = {}) => {
    const host = hosts.at(-1)!;
    const handler = host.page.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => WindowOpenHandlerResponse;
    const response = handler({ url });
    const guest = new FakeContents();
    Object.assign(guest, { session: otherSignIns ? { name: 'other' } : session, executeJavaScriptInIsolatedWorld: vi.fn(async () => answer), mainFrame: undefined });
    if (response.action === 'allow') response.createWindow!({ webContents: guest } as never);
    return { host, guest, response };
  };
  const live = () => (state.live as Record<string, { sandboxBlocked?: boolean; loading?: boolean }>)[KEPT];
  return { manager, commands, hosts, popup, live, shown, kept, rebuild, session, signIns, made };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise<void>((done) => setImmediate(done));
};

describe('the policy and the host (sandbox-remake.ts)', () => {
  it('flags: scripts and popups always (the frame opens the page), forms only with scripts, same-origin only when not opaque; never top navigation or escape', () => {
    expect(frameFlags({ opaque: true, scripts: true, forms: false })).toBe('allow-scripts allow-popups');
    expect(frameFlags({ opaque: false, scripts: true, forms: true })).toBe('allow-scripts allow-popups allow-forms allow-same-origin');
    expect(frameFlags({ opaque: true, scripts: false, forms: false })).toBe('allow-scripts allow-popups');
    const page = decodeURIComponent(hostPage({ opaque: false, scripts: true, forms: true }));
    expect(page).toContain('sandbox="allow-scripts allow-popups allow-forms allow-same-origin"');
    expect(page).toContain("window.open('about:blank', '_blank')");
    expect(page).not.toMatch(/top-navigation|escape/);
  });

  it('the mark’s policy: what the original showed; pending, or scripts unknown: opaque, scripts off, no forms, whatever its origin (#617 r1)', () => {
    expect(sandboxPolicy({ state: 'pending' })).toEqual({ opaque: true, scripts: false, forms: false });
    expect(sandboxPolicy({ state: 'marked', opaque: true })).toEqual({ opaque: true, scripts: false, forms: false });
    expect(sandboxPolicy({ state: 'marked', opaque: false })).toEqual({ opaque: true, scripts: false, forms: false });
    expect(sandboxPolicy({ state: 'marked', opaque: false, scripts: true })).toEqual({ opaque: false, scripts: true, forms: true });
    expect(sandboxPolicy({ state: 'marked', opaque: false, scripts: false })).toEqual({ opaque: false, scripts: false, forms: false });
  });

  it('the blank guest must answer sandboxed, opaque, with scripts as the policy says; anything else is refused', () => {
    const policy = { opaque: true, scripts: true, forms: false };
    expect(blankAnswered(blank(true), policy, SANDBOXED_MESSAGE)).toBe(true);
    const opaqueOrigin = "Failed to set the 'domain' property on 'Document': Assignment is forbidden for the 'data:' scheme.";
    for (const answer of [blank(false), { ...blank(true), domain: CLEAN_MESSAGE }, { ...blank(true), domain: 'no throw' }, { ...blank(true), domain: opaqueOrigin }, { ...blank(true), opaque: false }, undefined, null, 'x', { ...blank(true), scripts: 'yes' }]) {
      expect(blankAnswered(answer, policy, SANDBOXED_MESSAGE), JSON.stringify(answer)).toBe(false);
    }
  });

  it('remakeGuest: one blank popup, in the tab’s session, with JavaScript as the policy says; nothing else; the host closed on every exit', async () => {
    for (const scripts of [true, false]) {
      const host = new FakeView();
      const session = {} as Session;
      const guest = new FakeContents();
      Object.assign(guest, { session });
      const look = vi.fn(async () => blank(scripts));
      const made = remakeGuest(session, { opaque: true, scripts, forms: false }, { createHost: () => host as unknown as WebContentsView, look, sandboxed: SANDBOXED_MESSAGE }, () => false);
      const handler = host.page.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => WindowOpenHandlerResponse;
      expect(handler({ url: 'https://elsewhere.example/' })).toEqual({ action: 'deny' });
      const response = handler({ url: 'about:blank' });
      expect(response.action).toBe('allow');
      const options = (response as { overrideBrowserWindowOptions: { webPreferences: { javascript: boolean; sandbox: boolean } } }).overrideBrowserWindowOptions;
      expect(options.webPreferences).toMatchObject({ javascript: scripts, sandbox: true });
      (response as { createWindow: (o: object) => unknown }).createWindow({ webContents: guest });
      // Only once.
      expect(handler({ url: 'about:blank' })).toEqual({ action: 'deny' });
      expect(await made).toBe(guest);
      expect(host.page.close).toHaveBeenCalled();
      expect(look).toHaveBeenCalledWith(guest);
    }
  });

  it('remakeGuest: no popup in time, a page in other sign-ins, or cancelled: null, the guest and host closed', async () => {
    vi.useFakeTimers();
    const host = new FakeView();
    const timedOut = remakeGuest({} as Session, { opaque: true, scripts: true, forms: false }, { createHost: () => host as unknown as WebContentsView, look: async () => blank(true), sandboxed: SANDBOXED_MESSAGE }, () => false, 100);
    await vi.advanceTimersByTimeAsync(150);
    expect(await timedOut).toBeNull();
    expect(host.page.close).toHaveBeenCalled();
    vi.useRealTimers();

    const other = new FakeView();
    const stranger = new FakeContents();
    const wrong = remakeGuest({} as Session, { opaque: true, scripts: true, forms: false }, { createHost: () => other as unknown as WebContentsView, look: async () => blank(true), sandboxed: SANDBOXED_MESSAGE }, () => false);
    const r = (other.page.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => WindowOpenHandlerResponse)({ url: 'about:blank' });
    (r as { createWindow: (o: object) => unknown }).createWindow({ webContents: stranger });
    expect(await wrong).toBeNull();
    expect(stranger.close).toHaveBeenCalled();

    let cancelled = false;
    const third = new FakeView();
    const session = {} as Session;
    const guest = new FakeContents();
    Object.assign(guest, { session });
    const gone = remakeGuest(session, { opaque: true, scripts: true, forms: false }, { createHost: () => third as unknown as WebContentsView, look: async () => ((cancelled = true), blank(true)), sandboxed: SANDBOXED_MESSAGE }, () => cancelled);
    (((third.page.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => WindowOpenHandlerResponse)({ url: 'about:blank' })) as { createWindow: (o: object) => unknown }).createWindow({ webContents: guest });
    expect(await gone).toBeNull();
    expect(guest.close).toHaveBeenCalled();
  });
});

describe('a marked tab’s page made again (#601 PR 2)', () => {
  it('no view at first, loading; the host in its sign-ins with its policy; the guest, looked at blank, becomes its page; its history restored; windows told', async () => {
    const t = setup({ sandbox: { state: 'marked', opaque: false, scripts: true }, muted: true });
    t.manager.restoreHistoryOnLoad(KEPT, NAV);
    expect(t.manager.ensure(KEPT)).toBeUndefined();
    await settle();
    expect(t.live()).toMatchObject({ sandboxBlocked: false, loading: true });
    expect(t.hosts).toHaveLength(1);
    expect(t.hosts[0]!.page.session).toBe(t.session);
    expect(t.hosts[0]!.page.loadURL.mock.calls[0]![0]).toBe(hostPage({ opaque: false, scripts: true, forms: true }));
    // Meanwhile, its history is still there for whoever asks (B4).
    expect(t.manager.history(KEPT)).toEqual(NAV);
    const { guest, host } = t.popup(blank(true));
    await settle();
    expect(host.page.close).toHaveBeenCalled();
    expect((t.manager.ensure(KEPT) as unknown as FakeView).page).toBe(guest);
    expect(guest.navigationHistory.restore).toHaveBeenCalledWith(NAV);
    expect(guest.setAudioMuted).toHaveBeenCalledWith(true);
    expect(t.shown).toEqual([KEPT]);
    // Nothing loaded fresh anywhere.
    expect(guest.loadURL).not.toHaveBeenCalled();
  });

  it('no history: its address restored as its one entry, through the gate, never loaded (a load ran scripts with JavaScript off)', async () => {
    const t = setup();
    t.manager.ensure(KEPT);
    const { guest } = t.popup(blank(true));
    await settle();
    expect(guest.navigationHistory.restore).toHaveBeenCalledWith({ entries: [{ url: 'https://news.example/a', title: '' }], index: 0 });
    expect(guest.loadURL).not.toHaveBeenCalled();
  });

  it('pending (Chord closed before its page said): frozen at the remake as the strictest mark, opaque, scripts off (#617 r1)', async () => {
    const t = setup({ sandbox: { state: 'pending' } });
    t.manager.ensure(KEPT);
    await settle();
    expect(t.kept.sandbox).toEqual({ state: 'marked', opaque: true });
    expect(t.hosts[0]!.page.loadURL.mock.calls[0]![0]).toBe(hostPage({ opaque: true, scripts: false, forms: false }));
    const { response } = t.popup(blank(false));
    expect((response as { overrideBrowserWindowOptions: { webPreferences: { javascript: boolean } } }).overrideBrowserWindowOptions.webPreferences.javascript).toBe(false);
  });

  it('a no-scripts original: made with JavaScript off, and the blank guest must say so', async () => {
    const t = setup({ sandbox: { state: 'marked', opaque: true, scripts: false } });
    t.manager.ensure(KEPT);
    const { response, guest } = t.popup(blank(false));
    expect((response as { overrideBrowserWindowOptions: { webPreferences: { javascript: boolean } } }).overrideBrowserWindowOptions.webPreferences.javascript).toBe(false);
    await settle();
    expect((t.manager.ensure(KEPT) as unknown as FakeView).page).toBe(guest);
  });

  it('the blank guest answers clean, wrong scripts, or not at all: closed, never the tab’s; Chord’s frame', async () => {
    for (const answer of [{ domain: CLEAN_MESSAGE, opaque: false, scripts: true, web: false }, blank(false), undefined]) {
      const t = setup();
      t.manager.ensure(KEPT);
      const { guest } = t.popup(answer);
      await settle();
      expect(guest.close, JSON.stringify(answer)).toHaveBeenCalled();
      expect(t.manager.ensure(KEPT)).toBeUndefined();
      expect(t.live()?.sandboxBlocked).toBe(true);
      // The frame stays till Try again: no remake on every ensure.
      expect(t.hosts).toHaveLength(1);
    }
  });

  it('Try again: the remake once more (never a reload); only for a marked tab with no page', async () => {
    const t = setup();
    t.manager.ensure(KEPT);
    t.popup(undefined);
    await settle();
    expect(t.live()?.sandboxBlocked).toBe(true);
    // Never over a warning (Safe Browsing).
    Object.assign(t.live()!, { threat: {} });
    expect(t.manager.retrySandboxed(KEPT)).toBe(false);
    Object.assign(t.live()!, { threat: null });
    expect(t.manager.retrySandboxed(KEPT)).toBe(true);
    await settle();
    expect(t.live()).toMatchObject({ sandboxBlocked: false, loading: true });
    expect(t.hosts).toHaveLength(2);
    // On its way already: not twice.
    expect(t.manager.retrySandboxed(KEPT)).toBe(false);
    const { guest } = t.popup(blank(true));
    await settle();
    expect((t.manager.ensure(KEPT) as unknown as FakeView).page).toBe(guest);
    // Has its page: nothing to try.
    expect(t.manager.retrySandboxed(KEPT)).toBe(false);
  });

  it('cancelled while on its way (asleep, closed, moved, held): the guest closed when it comes, no page, no frame', async () => {
    const t = setup();
    t.manager.ensure(KEPT);
    t.manager.sleep(KEPT);
    const { guest } = t.popup(blank(true));
    await settle();
    expect(guest.close).toHaveBeenCalled();
    expect(t.shown).toEqual([]);
    expect(t.live()?.sandboxBlocked).not.toBe(true);
  });

  it('on arrival the tab must still be marked, with no page: one whose mark went (or that went to Chord’s page) gets none', async () => {
    const t = setup();
    t.manager.ensure(KEPT);
    t.kept.url = 'chord://settings';
    t.rebuild();
    const { guest } = t.popup(blank(true));
    await settle();
    expect(guest.close).toHaveBeenCalled();
    expect(t.shown).toEqual([]);
  });

  it('a guest in other sign-ins: closed (fail closed); the frame', async () => {
    const t = setup();
    t.manager.ensure(KEPT);
    const { guest } = t.popup(blank(true), { otherSignIns: true });
    await settle();
    expect(guest.close).toHaveBeenCalled();
    expect(t.live()?.sandboxBlocked).toBe(true);
  });
});

describe('a remade page’s answers (#601 PR 2; #617 r1)', () => {
  async function remade(sandbox: TabSandbox) {
    const t = setup({ sandbox });
    t.manager.ensure(KEPT);
    const { guest } = t.popup(blank(sandboxPolicy(sandbox).scripts));
    await settle();
    expect((t.manager.get(KEPT) as unknown as FakeView | undefined)?.page).toBe(guest);
    return { ...t, guest };
  }
  const say = (guest: FakeContents, answer: object) => guest.ipc.emit('page:sandbox', { senderFrame: undefined }, answer);
  const tripped = (t: Awaited<ReturnType<typeof remade>>) => !t.manager.get(KEPT) && t.guest.close.mock.calls.length > 0 && t.live()?.sandboxBlocked === true;

  it('frozen: its own answers never move its mark; the same answer on an adopted popup’s page does (the control, Opus’s N5)', async () => {
    const t = await remade({ state: 'marked', opaque: false, scripts: true });
    say(t.guest, { domain: SANDBOXED_MESSAGE, opaque: false, scripts: true, web: true });
    await settle();
    expect(t.commands.filter((c) => c.t === 'tab.sandbox')).toEqual([]);
    expect(tripped(t)).toBe(false);
    // The control: a popup's page in Peek (not remade), pending, takes the same answer as its mark.
    const page = new FakeContents();
    Object.assign(page, { session: t.session, opener: null, executeJavaScriptInIsolatedWorld: vi.fn(async () => null), mainFrame: undefined });
    t.manager.createFloating('f1' as NodeId, { session: t.session, url: 'https://x.example/', private: false, guest: page as never });
    say(page, { domain: SANDBOXED_MESSAGE, opaque: false, scripts: true, web: true });
    expect(t.manager.floatingSandbox('f1' as NodeId)).toEqual({ state: 'marked', opaque: false, scripts: true });
  });

  it.each([
    ['clean', { domain: CLEAN_MESSAGE, opaque: false, scripts: true, web: true }, { state: 'marked', opaque: false, scripts: true }],
    ['another refusal than the sandbox’s', { domain: "Failed to set the 'domain' property on 'Document': Assignment is forbidden for the 'data:' scheme.", opaque: true, scripts: true, web: true }, { state: 'marked', opaque: true, scripts: true }],
    ['its origin where the policy has none', { domain: SANDBOXED_MESSAGE, opaque: false, scripts: true, web: true }, { state: 'marked', opaque: true, scripts: true }],
    ['scripts where the policy has none', { domain: SANDBOXED_MESSAGE, opaque: true, scripts: true, web: true }, { state: 'marked', opaque: true, scripts: false }],
    ['its origin unknown where the policy has none', { domain: SANDBOXED_MESSAGE, scripts: true, web: true }, { state: 'marked', opaque: true, scripts: true }],
  ] as const)('the tripwire: a page of the site answering %s is closed; the frame, and no remake loop', async (_what, answer, sandbox) => {
    const t = await remade(sandbox as TabSandbox);
    say(t.guest, answer);
    await settle();
    expect(tripped(t)).toBe(true);
    expect(t.shown).toEqual([KEPT, KEPT]);
    expect(t.manager.ensure(KEPT)).toBeUndefined();
    expect(t.hosts).toHaveLength(1);
  });

  it('the preload’s report says nothing of scripts: no trip on a no-scripts page for that (only main’s look reads them)', async () => {
    const t = await remade({ state: 'marked', opaque: true, scripts: false });
    say(t.guest, { domain: SANDBOXED_MESSAGE, opaque: true, web: true });
    await settle();
    expect(tripped(t)).toBe(false);
  });

  it('Chromium’s error page (clean, not the web’s) never trips it; a page as made doesn’t either', async () => {
    const t = await remade({ state: 'marked', opaque: false, scripts: true });
    say(t.guest, { domain: CLEAN_MESSAGE, opaque: true, scripts: true, web: false });
    say(t.guest, { domain: SANDBOXED_MESSAGE, opaque: false, scripts: true, web: true });
    await settle();
    expect(tripped(t)).toBe(false);
  });

  it('no answer once it has stopped loading: tripped (it can’t be asked, so it isn’t trusted)', async () => {
    const t = await remade({ state: 'marked', opaque: true, scripts: true });
    (t.guest as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld.mockImplementation(async () => Promise.reject(new Error('gone')));
    t.guest.emit('did-stop-loading');
    await settle();
    expect(tripped(t)).toBe(true);
  });

  it('a no-scripts page’s popups are made with JavaScript off, and theirs too; a scripted page’s aren’t touched (#617 r1, Fable’s B1)', async () => {
    const ask = (page: FakeContents) => {
      const handler = page.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => WindowOpenHandlerResponse;
      const response = handler({ url: 'https://child.example/', disposition: 'foreground-tab', features: '', frameName: '' });
      const child = new FakeContents();
      Object.assign(child, { session: (page as unknown as { session: object }).session, opener: null, executeJavaScriptInIsolatedWorld: vi.fn(async () => null) });
      if (response.action === 'allow') response.createWindow!({ webContents: child } as never);
      return { response, child };
    };
    const js = (r: WindowOpenHandlerResponse) => (r as { overrideBrowserWindowOptions?: { webPreferences?: { javascript?: boolean } } }).overrideBrowserWindowOptions?.webPreferences?.javascript;
    const off = await remade({ state: 'marked', opaque: true, scripts: false });
    const first = ask(off.guest);
    expect(js(first.response)).toBe(false);
    // Its popup, a tab now: what it opens is made so too.
    expect(js(ask(first.child).response)).toBe(false);
    const on = await remade({ state: 'marked', opaque: true, scripts: true });
    expect(js(ask(on.guest).response)).not.toBe(false);
  });
});

describe('the remake’s other gates (#617 r1: each fails its row when removed)', () => {
  it('one remake at a time: ensure again while one is on its way makes no second host', async () => {
    const t = setup();
    t.manager.ensure(KEPT);
    t.manager.ensure(KEPT);
    await settle();
    expect(t.hosts).toHaveLength(1);
  });

  it('an agent’s tab is never remade: the frame', async () => {
    const t = setup({ agent: true });
    expect(t.manager.ensure(KEPT)).toBeUndefined();
    await settle();
    expect(t.hosts).toEqual([]);
    expect(t.live()?.sandboxBlocked).toBe(true);
  });

  it('Try again on a tab with no mark, or Chord’s own page: nothing to try', () => {
    expect(setup({ sandbox: null }).manager.retrySandboxed(KEPT)).toBe(false);
    const t = setup();
    t.kept.url = 'chord://archive/';
    t.rebuild();
    expect(t.manager.retrySandboxed(KEPT)).toBe(false);
  });

  it('the host is closed before the blank page is looked at', async () => {
    const t = setup();
    t.manager.ensure(KEPT);
    const host = t.hosts[0]!;
    let closedFirst: boolean | undefined;
    const { guest } = t.popup(undefined);
    (guest as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld.mockImplementation(async () => {
      closedFirst = host.page.close.mock.calls.length > 0;
      return blank(true);
    });
    await settle();
    expect(closedFirst).toBe(true);
  });

  it('the look never answers: null once its time is up, the guest closed (sandbox-remake’s timeout)', async () => {
    vi.useFakeTimers();
    const host = new FakeView();
    const session = {} as Session;
    const guest = new FakeContents();
    Object.assign(guest, { session });
    const made = remakeGuest(session, { opaque: true, scripts: true, forms: false }, { createHost: () => host as unknown as WebContentsView, look: () => new Promise(() => undefined), sandboxed: SANDBOXED_MESSAGE }, () => false, 100);
    ((host.page.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => { createWindow: (o: object) => unknown })({ url: 'about:blank' })).createWindow({ webContents: guest });
    await vi.advanceTimersByTimeAsync(150);
    expect(await made).toBeNull();
    expect(guest.close).toHaveBeenCalled();
  });

  it('a guest that comes after the wait is over is closed, never left open (Opus’s N3)', async () => {
    vi.useFakeTimers();
    const host = new FakeView();
    const session = {} as Session;
    const made = remakeGuest(session, { opaque: true, scripts: true, forms: false }, { createHost: () => host as unknown as WebContentsView, look: async () => blank(true), sandboxed: SANDBOXED_MESSAGE }, () => false, 100);
    const handler = host.page.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => { createWindow: (o: object) => unknown };
    await vi.advanceTimersByTimeAsync(150);
    expect(await made).toBeNull();
    const late = new FakeContents();
    Object.assign(late, { session });
    handler({ url: 'about:blank' }).createWindow({ webContents: late });
    expect(late.close).toHaveBeenCalled();
  });

  it('cancelled after its guest came, while it’s looked at: closed, no page', async () => {
    const t = setup();
    t.manager.ensure(KEPT);
    const { guest } = t.popup(undefined);
    (guest as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld.mockImplementation(async () => {
      t.manager.sleep(KEPT);
      return blank(true);
    });
    await settle();
    expect(guest.close).toHaveBeenCalled();
    expect(t.manager.get(KEPT)).toBeUndefined();
  });

  it('on arrival: its mark gone, or its sign-ins changed since: the guest closed; a page already there is kept', async () => {
    const t = setup();
    t.manager.ensure(KEPT);
    delete (t.kept as { sandbox?: unknown }).sandbox;
    t.rebuild();
    const { guest } = t.popup(blank(true));
    await settle();
    expect(guest.close).toHaveBeenCalled();
    const u = setup();
    u.manager.ensure(KEPT);
    u.signIns.now = { name: 'separated' } as unknown as Session;
    const second = u.popup(blank(true));
    await settle();
    expect(second.guest.close).toHaveBeenCalled();
    expect(u.manager.get(KEPT)).toBeUndefined();
    // A page there already when it comes (made another way meanwhile): kept, the guest closed.
    const v = setup();
    v.manager.ensure(KEPT);
    const there = new FakeView();
    (v.manager as unknown as { views: Map<NodeId, FakeView> }).views.set(KEPT, there);
    const third = v.popup(blank(true));
    await settle();
    expect(third.guest.close).toHaveBeenCalled();
    expect(v.manager.get(KEPT)).toBe(there);
  });

  it('an address typed while it was on its way: the page goes there, never back to its old history (Fable’s N2)', async () => {
    const t = setup();
    t.manager.restoreHistoryOnLoad(KEPT, NAV);
    t.manager.ensure(KEPT);
    t.kept.url = 'https://typed.example/';
    t.rebuild();
    const { guest } = t.popup(blank(true));
    await settle();
    expect(guest.navigationHistory.restore).toHaveBeenCalledWith({ entries: [{ url: 'https://typed.example/', title: '' }], index: 0 });
  });

  it('scripts read by the look go into an original’s mark: pending, then scripts; a later no-scripts page keeps the loosest seen', async () => {
    const t = setup();
    const page = new FakeContents();
    const look = vi.fn();
    Object.assign(page, { session: t.session, opener: null, executeJavaScriptInIsolatedWorld: look, mainFrame: undefined, isLoading: () => false });
    t.manager.createFloating('f1' as NodeId, { session: t.session, url: 'https://x.example/', private: false, guest: page as never });
    look.mockResolvedValueOnce({ domain: SANDBOXED_MESSAGE, opaque: true, scripts: true, web: true });
    page.emit('did-navigate', {}, 'https://x.example/', 200);
    await settle();
    expect(t.manager.floatingSandbox('f1' as NodeId)).toEqual({ state: 'marked', opaque: true, scripts: true });
    look.mockResolvedValueOnce({ domain: SANDBOXED_MESSAGE, opaque: true, scripts: false, web: true });
    page.emit('did-navigate', {}, 'https://x.example/', 200);
    await settle();
    expect(t.manager.floatingSandbox('f1' as NodeId)).toEqual({ state: 'marked', opaque: true, scripts: true });
  });

});

describe('a JavaScript-off page stays so (#617 r2, Fable’s B1)', () => {
  async function remadeOff() {
    const t = setup({ sandbox: { state: 'marked', opaque: true, scripts: false } });
    t.manager.ensure(KEPT);
    const { guest } = t.popup(blank(false));
    await settle();
    return { ...t, guest };
  }
  const prefs = (v: unknown) => (v as FakeView).options?.webPreferences;
  const ask = (page: FakeContents) => {
    const handler = page.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => WindowOpenHandlerResponse;
    const response = handler({ url: 'https://child.example/', disposition: 'foreground-tab', features: '', frameName: '' });
    const child = new FakeContents();
    Object.assign(child, { session: (page as unknown as { session: object }).session, opener: null, executeJavaScriptInIsolatedWorld: vi.fn(async () => null), mainFrame: undefined });
    if (response.action === 'allow') response.createWindow!({ webContents: child } as never);
    return { response, child };
  };
  const js = (r: WindowOpenHandlerResponse) => (r as { overrideBrowserWindowOptions?: { webPreferences?: { javascript?: boolean } } }).overrideBrowserWindowOptions?.webPreferences?.javascript;

  it('every view around such a page is made with its preferences whole, JavaScript off: the remade page’s, and its popup’s tab', async () => {
    const t = await remadeOff();
    expect(prefs(t.manager.get(KEPT))).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true, javascript: false });
    const { child } = ask(t.guest);
    const childTab = t.made.find((n) => n.url === 'https://child.example/')!;
    expect((t.manager.get(childTab.id) as unknown as FakeView).page).toBe(child);
    expect(prefs(t.manager.get(childTab.id))).toMatchObject({ sandbox: true, javascript: false });
    // A scripted page's popup's view: its preferences whole, scripts as made.
    const on = setup();
    on.manager.ensure(KEPT);
    const scripted = on.popup(blank(true));
    await settle();
    ask(scripted.guest);
    const tab = on.made.find((n) => n.url === 'https://child.example/')!;
    expect(prefs(on.manager.get(tab.id))).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true });
  });

  it('a popup window it opens (window features) is JavaScript off too, and what that opens (wirePopup)', async () => {
    const t = await remadeOff();
    const window = new FakeContents();
    Object.assign(window, { session: t.session });
    t.guest.emit('did-create-window', { removeMenu: vi.fn(), webContents: window });
    expect(js(ask(window).response)).toBe(false);
    // A scripted page's popup window: untouched.
    const on = setup();
    on.manager.ensure(KEPT);
    const scripted = on.popup(blank(true));
    await settle();
    const plain = new FakeContents();
    Object.assign(plain, { session: on.session });
    scripted.guest.emit('did-create-window', { removeMenu: vi.fn(), webContents: plain });
    expect(js(ask(plain).response)).not.toBe(false);
  });

  it('its popup’s tab running scripts anyway (its preferences slipped): closed, and the frame; its mark never says scripts', async () => {
    const t = await remadeOff();
    const { child } = ask(t.guest);
    const childTab = t.made.find((n) => n.url === 'https://child.example/')!;
    child.ipc.emit('page:sandbox', { senderFrame: undefined }, { domain: SANDBOXED_MESSAGE, opaque: true, web: true });
    (child as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld.mockResolvedValue({ domain: SANDBOXED_MESSAGE, opaque: true, scripts: true, web: true });
    child.emit('did-navigate', {}, 'https://child.example/', 200);
    await settle();
    expect(t.manager.get(childTab.id)).toBeUndefined();
    expect(child.close).toHaveBeenCalled();
    expect(t.commands.filter((c) => c.t === 'tab.sandbox' && c.nodeId === childTab.id && (c.sandbox as { scripts?: boolean } | null)?.scripts === true)).toEqual([]);
  });

  it('a popup that isn’t JavaScript off: a first page that sandboxed itself without scripts, then one with them, marks scripts (Fable’s N1: never remade broken)', async () => {
    const t = setup();
    const page = new FakeContents();
    const look = vi.fn();
    Object.assign(page, { session: t.session, opener: null, executeJavaScriptInIsolatedWorld: look, mainFrame: undefined, isLoading: () => false });
    t.manager.createFloating('f1' as NodeId, { session: t.session, url: 'https://x.example/', private: false, guest: page as never });
    look.mockResolvedValueOnce({ domain: SANDBOXED_MESSAGE, opaque: true, scripts: false, web: true });
    page.emit('did-navigate', {}, 'https://x.example/', 200);
    await settle();
    expect(t.manager.floatingSandbox('f1' as NodeId)).toEqual({ state: 'marked', opaque: true, scripts: false });
    look.mockResolvedValueOnce({ domain: SANDBOXED_MESSAGE, opaque: false, scripts: true, web: true });
    page.emit('did-navigate', {}, 'https://x.example/', 200);
    await settle();
    expect(t.manager.floatingSandbox('f1' as NodeId)).toEqual({ state: 'marked', opaque: false, scripts: true });
    expect(page.close).not.toHaveBeenCalled();
  });

  it('a JavaScript-off page as a floating page (createFloating): its view keeps JavaScript off, and running scripts anyway closes it', async () => {
    const t = await remadeOff();
    // A popup window of the remade page: JavaScript off (wirePopup), shown as a floating page.
    const window = new FakeContents();
    const look = vi.fn();
    Object.assign(window, { session: t.session, opener: null, executeJavaScriptInIsolatedWorld: look, mainFrame: undefined, isLoading: () => false });
    t.guest.emit('did-create-window', { removeMenu: vi.fn(), webContents: window });
    const view = t.manager.createFloating('f1' as NodeId, { session: t.session, url: 'https://x.example/', private: false, guest: window as never });
    expect(prefs(view)).toMatchObject({ sandbox: true, javascript: false });
    look.mockResolvedValueOnce({ domain: SANDBOXED_MESSAGE, opaque: true, scripts: true, web: true });
    window.emit('did-navigate', {}, 'https://x.example/', 200);
    await settle();
    expect(t.manager.getFloating('f1' as NodeId)).toBeUndefined();
    expect(window.close).toHaveBeenCalled();
  });


  it('a remade page whose restore fails is never loaded fresh: tripped (Opus’s N-1)', async () => {
    const t = setup();
    t.manager.ensure(KEPT);
    const host = t.hosts[0]!;
    void host;
    const { guest } = t.popup(blank(true));
    Object.assign(guest.navigationHistory, { restore: vi.fn(async () => Promise.reject(new Error('refused'))), length: () => 0 });
    await settle();
    expect(guest.loadURL).not.toHaveBeenCalled();
    expect(t.manager.get(KEPT)).toBeUndefined();
    expect(t.live()?.sandboxBlocked).toBe(true);
  });
});

/** #923: what only a page's top frame may send (the badge, a copy report) needs a sender that's still there and is its main frame. */
describe('fromTop', () => {
  const top = { parent: null };
  const contents = { mainFrame: top } as never;
  it.each<[string, unknown, boolean]>([
    ['no sender (gone)', null, false],
    ['a subframe', { parent: top }, false],
    ['a top frame that isn’t this page’s main frame', { parent: null }, false],
    ['its main frame', top, true],
  ])('%s', (_what, senderFrame, is) => {
    expect(fromTop({ senderFrame } as never, contents)).toBe(is);
  });
});

/** The test extension in `session`, its war.html web-accessible to https://shop.example (#954). */
const withExtension = (session: Session) =>
  Object.assign(session, {
    extensions: { getExtension: (id: string) => (id === 'a'.repeat(32) ? { manifest: { web_accessible_resources: [{ resources: ['war.html'], matches: ['https://shop.example/*'] }] } } : null) },
  });

describe('extension and sandboxed window opens (#946)', () => {
  const EXT = `chrome-extension://${'a'.repeat(32)}`;
  const flushImmediate = () => new Promise((r) => setImmediate(r));

  it('website with an opaque subframe opening an extension page without noopener opens a fresh tab without opener (Opus S1)', async () => {
    const t = setup();
    withExtension(t.session);
    const view = t.manager.ensure('n1' as NodeId)! as unknown as FakeView;
    const siteTop = { origin: 'https://shop.example', parent: null };
    Object.assign(view.page, {
      session: t.session,
      mainFrame: { ...siteTop, framesInSubtree: [siteTop, { origin: 'null', parent: siteTop }] },
    });
    const handler = view.page.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => WindowOpenHandlerResponse;
    const res = handler({ url: `${EXT}/war.html`, disposition: 'foreground-tab', features: '' });
    expect(res.action).toBe('allow');
    const guest = new FakeContents();
    Object.assign(guest, { session: t.session, opener: siteTop, executeJavaScriptInIsolatedWorld: vi.fn() });
    (res as { createWindow: (o: unknown) => unknown }).createWindow({ webContents: guest });
    // Closed once its first navigation has started (#954).
    guest.emit('did-start-navigation', { isMainFrame: true, url: `${EXT}/war.html`, initiator: siteTop });
    await flushImmediate();
    expect(guest.close).toHaveBeenCalled();
    const opened = t.commands.filter((c) => c.t === 'tab.open' && c.url === `${EXT}/war.html`);
    expect(opened).toHaveLength(1);
    expect((opened[0] as { sandbox?: unknown }).sandbox).toBeUndefined();
  });

  it('unrelated noopener popup window cannot navigate its top frame to an extension page, while an opaque-opened one only loads its extension URL (Opus S2, Neon B4)', async () => {
    const t = setup();
    const view = t.manager.ensure('n1' as NodeId)! as unknown as FakeView;
    const extTop = { origin: EXT, parent: null };
    Object.assign(view.page, {
      session: t.session,
      mainFrame: { ...extTop, framesInSubtree: [extTop, { origin: 'null', parent: extTop }] },
    });

    // 1. Unrelated https noopener popup cannot navigate top frame to chrome-extension://.
    const adPopup = new FakeContents();
    Object.assign(adPopup, { session: t.session, opener: null, mainFrame: { origin: 'https://ads.example', parent: null } });
    view.page.emit('did-create-window', { removeMenu: vi.fn(), webContents: adPopup }, { url: 'https://ads.example/' });
    const preventAd = vi.fn();
    adPopup.emit('will-frame-navigate', { isMainFrame: true, url: `${EXT}/war.html`, preventDefault: preventAd });
    expect(preventAd).toHaveBeenCalledTimes(1);

    // 2. Unsandboxed extension frame opening a sized noopener popup on a page with an opaque subframe turns into a fresh tab.
    const sizedFromExt = new FakeContents();
    Object.assign(sizedFromExt, { session: t.session, opener: null, mainFrame: { origin: 'null', parent: null } });
    view.page.emit('did-create-window', { removeMenu: vi.fn(), webContents: sizedFromExt }, { url: `${EXT}/page.html` });
    sizedFromExt.emit('did-start-navigation', { isMainFrame: true, url: `${EXT}/page.html`, initiator: extTop });
    const preventExt = vi.fn();
    sizedFromExt.emit('will-frame-navigate', { isMainFrame: true, url: `${EXT}/page.html`, preventDefault: preventExt });
    await flushImmediate();
    expect(preventExt).toHaveBeenCalledTimes(1);
    expect(sizedFromExt.close).toHaveBeenCalled();
    expect(t.commands.some((c) => c.t === 'tab.open' && c.url === `${EXT}/page.html` && !(c as { sandbox?: unknown }).sandbox)).toBe(true);

    // 3. Sandboxed opaque frame opening a sized popup (even after an interleaved https popup) keeps its sandboxed popup.
    const opaquePopup = new FakeContents();
    const opaqueFrame = { origin: 'null', url: `${EXT}/sbx-opener.html`, parent: extTop };
    Object.assign(opaquePopup, { session: t.session, opener: opaqueFrame, mainFrame: { origin: 'null', parent: null } });
    view.page.emit('did-create-window', { removeMenu: vi.fn(), webContents: opaquePopup }, { url: `${EXT}/sbx.html` });
    const preventOpaque = vi.fn();
    opaquePopup.emit('will-frame-navigate', { isMainFrame: true, url: `${EXT}/sbx.html`, initiator: opaqueFrame, preventDefault: preventOpaque });
    await flushImmediate();
    expect(preventOpaque).not.toHaveBeenCalled();
    expect(opaquePopup.close).not.toHaveBeenCalled();
  });

  it('adoptWindowOpen adopts sandboxed https and extension popups from extension UI surfaces and opens unsandboxed extension opens on their own (Opus S3, Neon B3)', async () => {
    const t = setup();
    const { ExtensionPopup } = await import('../../src/main/extensions/popup');
    const host = {
      window: Object.assign(new EventEmitter(), { isDestroyed: () => false, isFocused: () => true }),
      shell: new FakeView(),
      frameBounds: { x: 0, y: 0, width: 1000, height: 800 },
      showFloating: vi.fn(),
      releaseFloating: vi.fn(),
      placeCards: vi.fn(),
      popupShown: vi.fn(),
    };
    const popup = new ExtensionPopup(host as never, {
      extensionId: 'a'.repeat(32),
      session: t.session,
      url: `${EXT}/popup.html`,
      anchor: null,
      openTab: (url: string) => t.commands.push({ t: 'tab.open', windowId: 'w1', url }),
      adoptTab: (url, guest) => t.manager.adoptWindowOpen('w1', url, guest),
      onClosed: vi.fn(),
      made: vi.fn(),
      cardHasKeys: () => false,
      freeIfStuck: async () => false,
      wasEnded: () => false,
      stillStuck: vi.fn(),
    });
    const popupPage = (popup.view as unknown as FakeView).page;
    const extTop = { origin: EXT, parent: null };
    const sbxFrame = { origin: 'null', parent: extTop };
    Object.assign(popupPage, {
      session: t.session,
      mainFrame: { ...extTop, framesInSubtree: [extTop, sbxFrame] },
    });
    const handler = popupPage.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => WindowOpenHandlerResponse;

    // 1. Sandboxed iframe opening https:// preserves sandbox by adopting guest as a pending tab (Neon B3.1).
    const httpsRes = handler({ url: 'https://site.example/doc' });
    expect(httpsRes.action).toBe('allow');
    expect(typeof (httpsRes as { createWindow?: unknown }).createWindow).toBe('function');
    const httpsGuest = new FakeContents();
    Object.assign(httpsGuest, { session: t.session, opener: sbxFrame, executeJavaScriptInIsolatedWorld: vi.fn(() => new Promise(() => {})) });
    (httpsRes as { createWindow: (o: unknown) => unknown }).createWindow({ webContents: httpsGuest });
    expect(t.made.some((n) => n.sandbox?.state === 'pending')).toBe(true);

    // 2. Unsandboxed popup top calling window.open(EXT) without noopener closes guest and opens a fresh tab (Opus S3).
    const extRes = handler({ url: `${EXT}/options.html` });
    expect(extRes.action).toBe('allow');
    const extGuest = new FakeContents();
    Object.assign(extGuest, { session: t.session, opener: extTop, executeJavaScriptInIsolatedWorld: vi.fn() });
    (extRes as { createWindow: (o: unknown) => unknown }).createWindow({ webContents: extGuest });
    extGuest.emit('did-start-navigation', { isMainFrame: true, url: `${EXT}/options.html`, initiator: extTop });
    await flushImmediate();
    expect(extGuest.close).toHaveBeenCalled();
    expect(t.commands.some((c) => c.t === 'tab.open' && c.url === `${EXT}/options.html` && !(c as { sandbox?: unknown }).sandbox)).toBe(true);

    // 3. Unsandboxed popup top calling window.open('https://...') when a sibling opaque frame exists opens a fresh tab without opener (r2 Opus SF3).
    const plainHttpsRes = handler({ url: 'https://outside.example/hello' });
    expect(plainHttpsRes.action).toBe('allow');
    const plainHttpsGuest = new FakeContents();
    Object.assign(plainHttpsGuest, { session: t.session, opener: extTop, executeJavaScriptInIsolatedWorld: vi.fn() });
    (plainHttpsRes as { createWindow: (o: unknown) => unknown }).createWindow({ webContents: plainHttpsGuest });
    await flushImmediate();
    expect(plainHttpsGuest.close).toHaveBeenCalled();
    expect(t.commands.some((c) => c.t === 'tab.open' && c.url === 'https://outside.example/hello' && !(c as { sandbox?: unknown }).sandbox)).toBe(true);

    // 4. wirePopup fails closed when a noopener extension popup's initiator throws, and prevents main-frame navigation while closing an unsandboxed extension popup (r2 Opus Nit 2 & 3).
    const view = t.manager.ensure('n1' as NodeId)! as unknown as FakeView;
    const beforeCount = t.commands.length;
    const unreadablePopup = new FakeContents();
    Object.assign(unreadablePopup, { session: t.session, opener: null, mainFrame: { origin: 'null', parent: null } });
    view.page.emit('did-create-window', { removeMenu: vi.fn(), webContents: unreadablePopup }, { url: `${EXT}/unreadable.html` });
    unreadablePopup.emit('did-start-navigation', {
      isMainFrame: true,
      url: `${EXT}/unreadable.html`,
      initiator: { get origin(): string { throw new Error('gone'); } },
    });
    await flushImmediate();
    expect(unreadablePopup.close).toHaveBeenCalled();
    expect(t.commands.slice(beforeCount).some((c) => c.t === 'tab.open' && c.url === `${EXT}/unreadable.html`)).toBe(false);

    const unsandboxedPopup = new FakeContents();
    Object.assign(unsandboxedPopup, { session: t.session, opener: extTop, mainFrame: { origin: 'null', parent: null } });
    view.page.emit('did-create-window', { removeMenu: vi.fn(), webContents: unsandboxedPopup }, { url: `${EXT}/early.html` });
    const preventEarly = vi.fn();
    unsandboxedPopup.emit('will-frame-navigate', { isMainFrame: true, url: `${EXT}/early.html`, preventDefault: preventEarly });
    expect(preventEarly).toHaveBeenCalledTimes(1);
    popup.close();
  });
});

/**
 * #954: a website opens an extension's page (window.open, a link's target, a sized popup, noopener or not) only where the
 * extension's web_accessible_resources let it, as Chrome; its own extension's frames always may. Electron doesn't say which
 * frame asked, so a page whose frames don't all reach it alike leaves it to the window Chromium makes: its opener, or its
 * first navigation's initiator.
 */
describe('a website opening an extension’s page (#954)', () => {
  const EXT = `chrome-extension://${'a'.repeat(32)}`;
  const ECHO = `${EXT}/echo.html`;
  const WAR = `${EXT}/war.html`;
  const flushImmediate = () => new Promise((r) => setImmediate(r));
  const siteTop = { origin: 'https://shop.example', url: 'https://shop.example/', parent: null };
  const extFrame = { origin: EXT, url: `${EXT}/frame.html`, parent: siteTop };
  /** A sandboxed frame of the site's: opaque, its precursor the site. */
  const sandboxed = { origin: 'null', url: 'https://shop.example/sbx', parent: siteTop };
  const extTop = { origin: EXT, url: `${EXT}/page.html`, parent: null };
  const siteFrame = { origin: 'https://shop.example', url: 'https://shop.example/f', parent: extTop };

  function tab(frames: object[]) {
    const t = setup();
    withExtension(t.session);
    const view = t.manager.ensure('n1' as NodeId)! as unknown as FakeView;
    Object.assign(view.page, { session: t.session, mainFrame: { ...frames[0], framesInSubtree: frames } });
    const handler = view.page.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => WindowOpenHandlerResponse;
    const opened = (url: string) => t.commands.filter((c) => c.t === 'tab.open' && c.url === url) as { sandbox?: unknown }[];
    /** Chromium's window for it, opened by `opener` (null: none). */
    const guest = (res: WindowOpenHandlerResponse, opener: object | null) => {
      const g = new FakeContents();
      Object.assign(g, { session: t.session, opener, executeJavaScriptInIsolatedWorld: vi.fn(() => new Promise(() => {})) });
      (res as { createWindow: (o: unknown) => unknown }).createWindow({ webContents: g });
      return g;
    };
    /** A sized popup Chromium made for it (wirePopup). */
    const popup = (url: string, opener: object | null) => {
      const g = new FakeContents();
      Object.assign(g, { session: t.session, opener, mainFrame: { origin: 'null', parent: null } });
      view.page.emit('did-create-window', { removeMenu: vi.fn(), webContents: g }, { url });
      return g;
    };
    /** Its first navigation to `url`, started by `initiator`: whether it was stopped. */
    const first = (g: FakeContents, url: string, initiator: object | null) => {
      g.emit('did-start-navigation', { isMainFrame: true, url, initiator });
      const preventDefault = vi.fn();
      g.emit('will-frame-navigate', { isMainFrame: true, url, initiator, preventDefault });
      return preventDefault.mock.calls.length > 0;
    };
    return { t, handler, opened, guest, popup, first };
  }

  it.each<[string, object[], string, Partial<HandlerDetails>, 'refused' | 'own' | 'chromium']>([
    ['a website’s window.open, not web-accessible', [siteTop], ECHO, { disposition: 'foreground-tab', features: '' }, 'refused'],
    ['a website’s window.open, web-accessible', [siteTop], WAR, { disposition: 'foreground-tab', features: '' }, 'own'],
    ['a website’s link target, not web-accessible', [siteTop], ECHO, { disposition: 'foreground-tab', features: '' }, 'refused'],
    ['a website’s sized noopener popup, not web-accessible', [siteTop], ECHO, { disposition: 'new-window', features: 'width=300,noopener' }, 'refused'],
    ['a website’s sized noopener popup, web-accessible', [siteTop], WAR, { disposition: 'new-window', features: 'width=300,noopener' }, 'own'],
    ['a website with its frame of the extension’s, web-accessible (every frame may)', [siteTop, extFrame], WAR, { disposition: 'foreground-tab', features: '' }, 'own'],
    ['a website with its frame of the extension’s, not web-accessible (only that frame may)', [siteTop, extFrame], ECHO, { disposition: 'foreground-tab', features: '' }, 'chromium'],
    ['the extension’s page with a website’s frame, its own page (only it may)', [extTop, siteFrame], ECHO, { disposition: 'foreground-tab', features: '' }, 'chromium'],
    ['the extension’s own page alone', [extTop], ECHO, { disposition: 'foreground-tab', features: '' }, 'own'],
  ])('%s', (_what, frames, url, details, outcome) => {
    const { handler, opened, t } = tab(frames);
    const res = handler({ url, ...details });
    expect(res.action).toBe(outcome === 'chromium' ? 'allow' : 'deny');
    expect(opened(url)).toHaveLength(outcome === 'own' ? 1 : 0);
    if (outcome === 'refused') expect(t.commands.filter((c) => c.t === 'tab.open')).toEqual([]);
  });

  it('frames that don’t all reach it: by the window’s opener (a website’s: nothing; its extension’s: on its own)', async () => {
    const bySite = tab([siteTop, extFrame]);
    const g1 = bySite.guest(bySite.handler({ url: ECHO, disposition: 'foreground-tab', features: '' }), siteTop);
    // Not closed before its first navigation has started: closed at once, its opener's window.open never returned (measured).
    await flushImmediate();
    expect(g1.close).not.toHaveBeenCalled();
    expect(bySite.first(g1, ECHO, siteTop), 'that navigation stopped').toBe(true);
    await flushImmediate();
    expect([g1.close.mock.calls.length, bySite.opened(ECHO)]).toEqual([1, []]);
    const byExtension = tab([siteTop, extFrame]);
    const g2 = byExtension.guest(byExtension.handler({ url: ECHO, disposition: 'foreground-tab', features: '' }), extFrame);
    await flushImmediate();
    expect(g2.close).not.toHaveBeenCalled();
    expect(byExtension.first(g2, ECHO, extFrame)).toBe(true);
    await flushImmediate();
    expect([g2.close.mock.calls.length, byExtension.opened(ECHO).map((c) => c.sandbox)]).toEqual([1, [undefined]]);
  });

  it('a refused window whose first navigation never starts: closed after a while all the same, safe if destroyed first, and one already loading closes at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const t = tab([siteTop, extFrame]);
      const g = t.guest(t.handler({ url: ECHO, disposition: 'foreground-tab', features: '' }), siteTop);
      await flushImmediate();
      expect(g.close).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2000);
      await flushImmediate();
      expect(g.close).toHaveBeenCalledTimes(1);

      // Neon B2: a refused guest destroyed before FIRST_NAVIGATION_MS (e.g. w.close()) never calls setWindowOpenHandler after destruction.
      const early = tab([siteTop, extFrame]);
      const gDestroyed = early.guest(early.handler({ url: ECHO, disposition: 'foreground-tab', features: '' }), siteTop);
      let dead = false;
      gDestroyed.isDestroyed = () => dead;
      gDestroyed.setWindowOpenHandler.mockImplementation(() => {
        if (dead) throw new TypeError('Object has been destroyed');
      });
      dead = true;
      gDestroyed.emit('destroyed');
      expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
      await flushImmediate();
      expect(gDestroyed.close).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
    const t = tab([siteTop, extFrame]);
    expect(t.handler({ url: ECHO, disposition: 'new-window', features: 'width=300' }).action).toBe('allow');
    const g = new FakeContents();
    Object.assign(g, { session: t.t.session, opener: siteTop, mainFrame: { origin: 'null', parent: null }, isLoading: () => true });
    const hide = vi.fn();
    (t.t.manager.ensure('n1' as NodeId)! as unknown as FakeView).page.emit('did-create-window', { removeMenu: vi.fn(), hide, webContents: g }, { url: ECHO });
    await flushImmediate();
    expect(hide).toHaveBeenCalledTimes(1);
    expect(g.close).toHaveBeenCalledTimes(1);
  });

  it('frames that don’t all reach it, with no opener (a link’s target): held unadopted until its first navigation’s initiator decides', async () => {
    // A website's: stopped, closed, and zero tab.open ever dispatched (no flicker or URL leak: Opus S3, Neon Nit 3).
    const bySite = tab([siteTop, extFrame]);
    const g1 = bySite.guest(bySite.handler({ url: ECHO, disposition: 'foreground-tab', features: '' }), null);
    expect(bySite.t.commands.filter((c) => c.t === 'tab.open')).toEqual([]);
    expect(bySite.first(g1, ECHO, siteTop)).toBe(true);
    await flushImmediate();
    expect([g1.close.mock.calls.length, bySite.opened(ECHO)]).toEqual([1, []]);
    // Its extension's frame: stopped, closed, and only the fresh unsandboxed tab opens (no throwaway pending tab).
    const byExtension = tab([siteTop, extFrame]);
    const g2 = byExtension.guest(byExtension.handler({ url: ECHO, disposition: 'foreground-tab', features: '' }), null);
    expect(byExtension.t.commands.filter((c) => c.t === 'tab.open')).toEqual([]);
    expect(byExtension.first(g2, ECHO, extFrame)).toBe(true);
    await flushImmediate();
    expect(g2.close).toHaveBeenCalled();
    expect(byExtension.opened(ECHO)).toHaveLength(1);
    expect(byExtension.opened(ECHO)[0]?.sandbox).toBeUndefined();
    // A frame whose origin can't be read, or a non-extension first URL: refused with zero tabs opened.
    const unread = tab([siteTop, extFrame]);
    const g3 = unread.guest(unread.handler({ url: ECHO, disposition: 'foreground-tab', features: '' }), null);
    expect(unread.first(g3, ECHO, { get origin(): string { throw new Error('gone'); } })).toBe(true);
    const nonExt = tab([siteTop, extFrame]);
    const g4 = nonExt.guest(nonExt.handler({ url: ECHO, disposition: 'foreground-tab', features: '' }), null);
    expect(nonExt.first(g4, 'about:blank', extFrame)).toBe(true);
    await flushImmediate();
    expect([g3.close.mock.calls.length, g4.close.mock.calls.length, unread.opened(ECHO), nonExt.t.commands.filter((c) => c.t === 'tab.open')]).toEqual([1, 1, [], []]);
  });

  it('a website’s sandboxed frame (opaque): only what its site may reach, kept as Chromium made it', async () => {
    for (const [url, kept] of [[ECHO, false], [WAR, true]] as const) {
      // window.open, with an opener.
      const a = tab([siteTop, sandboxed]);
      const g1 = a.guest(a.handler({ url, disposition: 'foreground-tab', features: '' }), sandboxed);
      expect(a.first(g1, url, sandboxed), `${url} window.open stopped`).toBe(!kept);
      await flushImmediate();
      expect(g1.close.mock.calls.length > 0, `${url} window.open`).toBe(!kept);
      // A link's target, with none.
      const b = tab([siteTop, sandboxed]);
      const g2 = b.guest(b.handler({ url, disposition: 'foreground-tab', features: '' }), null);
      expect(b.first(g2, url, sandboxed), `${url} link stopped`).toBe(!kept);
      await flushImmediate();
      expect(g2.close.mock.calls.length > 0, `${url} link`).toBe(!kept);
      expect(b.opened(url)).toHaveLength(kept ? 1 : 0);
      // Sized, with an opener and without.
      const c = tab([siteTop, sandboxed]);
      expect(c.handler({ url, disposition: 'new-window', features: 'width=300' }).action).toBe('allow');
      const p1 = c.popup(url, sandboxed);
      const stopped1 = c.first(p1, url, sandboxed);
      await flushImmediate();
      expect([stopped1, p1.close.mock.calls.length > 0], `${url} sized`).toEqual([!kept, !kept]);
      const p2 = c.popup(url, null);
      const stopped2 = c.first(p2, url, sandboxed);
      await flushImmediate();
      expect([stopped2, p2.close.mock.calls.length > 0], `${url} sized noopener`).toEqual([!kept, !kept]);
      expect([...a.opened(url), ...b.opened(url), ...c.opened(url)].filter((cmd) => !cmd.sandbox), 'never a fresh tab').toEqual([]);
    }
  });

  it('a sized popup from frames that don’t all reach it: a website’s refused, with an opener or not; its extension’s on its own even if will-frame-navigate precedes did-start-navigation', async () => {
    const t = tab([siteTop, extFrame]);
    expect(t.handler({ url: ECHO, disposition: 'new-window', features: 'width=300' }).action).toBe('allow');
    const withOpener = t.popup(ECHO, siteTop);
    expect(t.first(withOpener, ECHO, siteTop)).toBe(true);
    const noOpener = t.popup(ECHO, null);
    expect(t.first(noOpener, ECHO, siteTop)).toBe(true);
    await flushImmediate();
    expect([withOpener.close.mock.calls.length, noOpener.close.mock.calls.length, t.opened(ECHO)]).toEqual([1, 1, []]);
    // Neon SF1: will-frame-navigate firing before did-start-navigation on an unsandboxed extension initiator prevents popup load and opens once on its own.
    const fromExtension = new FakeContents();
    const hide = vi.fn();
    Object.assign(fromExtension, { session: t.t.session, opener: null, mainFrame: { origin: 'null', parent: null } });
    (t.t.manager.ensure('n1' as NodeId)! as unknown as FakeView).page.emit('did-create-window', { removeMenu: vi.fn(), hide, webContents: fromExtension }, { url: ECHO });
    const preventFirst = vi.fn();
    fromExtension.emit('will-frame-navigate', { isMainFrame: true, url: ECHO, initiator: extFrame, preventDefault: preventFirst });
    fromExtension.emit('did-start-navigation', { isMainFrame: true, url: ECHO, initiator: extFrame });
    await flushImmediate();
    expect(preventFirst).toHaveBeenCalledTimes(1);
    expect(hide).toHaveBeenCalledTimes(1);
    expect([fromExtension.close.mock.calls.length, t.opened(ECHO).map((c) => c.sandbox)]).toEqual([1, [undefined]]);
  });

  it('an unsandboxed website frame inside an extension popup cannot open non-web-accessible pages, while the popup itself still can (Neon B1, Opus S1)', async () => {
    const t = setup();
    withExtension(t.session);
    const { ExtensionPopup } = await import('../../src/main/extensions/popup');
    const host = {
      window: Object.assign(new EventEmitter(), { isDestroyed: () => false, isFocused: () => true }),
      shell: new FakeView(),
      frameBounds: { x: 0, y: 0, width: 1000, height: 800 },
      showFloating: vi.fn(),
      releaseFloating: vi.fn(),
      placeCards: vi.fn(),
      popupShown: vi.fn(),
    };
    const popup = new ExtensionPopup(host as never, {
      extensionId: 'a'.repeat(32),
      session: t.session,
      url: `${EXT}/popup.html`,
      anchor: null,
      openTab: (url: string) => t.commands.push({ t: 'tab.open', windowId: 'w1', url }),
      adoptTab: (url, guest) => t.manager.adoptWindowOpen('w1', url, guest),
      onClosed: vi.fn(),
      made: vi.fn(),
      cardHasKeys: () => false,
      freeIfStuck: async () => false,
      wasEnded: () => false,
      stillStuck: vi.fn(),
    });
    const popupPage = (popup.view as unknown as FakeView).page;
    Object.assign(popupPage, {
      session: t.session,
      mainFrame: { ...extTop, framesInSubtree: [extTop, siteFrame] },
    });
    const handler = popupPage.setWindowOpenHandler.mock.calls[0]![0] as (d: Partial<HandlerDetails>) => WindowOpenHandlerResponse;

    // 1. Unsandboxed website iframe calling window.open(ECHO) routes through adoptWindowOpen and is refused.
    const siteRes = handler({ url: ECHO });
    expect(siteRes.action).toBe('allow');
    const siteGuest = new FakeContents();
    Object.assign(siteGuest, { session: t.session, opener: siteFrame, executeJavaScriptInIsolatedWorld: vi.fn() });
    (siteRes as { createWindow: (o: unknown) => unknown }).createWindow({ webContents: siteGuest });
    siteGuest.emit('did-start-navigation', { isMainFrame: true, url: ECHO, initiator: siteFrame });
    const preventSite = vi.fn();
    siteGuest.emit('will-frame-navigate', { isMainFrame: true, url: ECHO, initiator: siteFrame, preventDefault: preventSite });
    await flushImmediate();
    expect(preventSite).toHaveBeenCalledTimes(1);
    expect(siteGuest.close).toHaveBeenCalledTimes(1);
    expect(t.commands.filter((c) => c.t === 'tab.open')).toEqual([]);

    // 2. Unsandboxed website iframe clicking <a target="_blank" href=ECHO> (noopener) is refused with zero tabs opened.
    const linkGuest = new FakeContents();
    Object.assign(linkGuest, { session: t.session, opener: null, executeJavaScriptInIsolatedWorld: vi.fn() });
    (siteRes as { createWindow: (o: unknown) => unknown }).createWindow({ webContents: linkGuest });
    const preventLink = vi.fn();
    linkGuest.emit('will-frame-navigate', { isMainFrame: true, url: ECHO, initiator: siteFrame, preventDefault: preventLink });
    await flushImmediate();
    expect(preventLink).toHaveBeenCalledTimes(1);
    expect(linkGuest.close).toHaveBeenCalledTimes(1);
    expect(t.commands.filter((c) => c.t === 'tab.open')).toEqual([]);

    // 3. The popup's own extension frame opening ECHO still opens a fresh unsandboxed tab.
    const extGuest = new FakeContents();
    Object.assign(extGuest, { session: t.session, opener: extTop, executeJavaScriptInIsolatedWorld: vi.fn() });
    (siteRes as { createWindow: (o: unknown) => unknown }).createWindow({ webContents: extGuest });
    extGuest.emit('did-start-navigation', { isMainFrame: true, url: ECHO, initiator: extTop });
    await flushImmediate();
    expect(extGuest.close).toHaveBeenCalledTimes(1);
    expect(t.commands.filter((c) => c.t === 'tab.open' && c.url === ECHO && !(c as { sandbox?: unknown }).sandbox)).toHaveLength(1);
    popup.close();
  });
});
