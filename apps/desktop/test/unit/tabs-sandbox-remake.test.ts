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
const { frameFlags, hostPage, blankAnswered, remakeGuest } = await import('../../src/main/sandbox-remake');

const KEPT = 'kept' as NodeId;
const SANDBOXED_MESSAGE = "Failed to set the 'domain' property on 'Document': Assignment is forbidden for sandboxed iframes.";
const CLEAN_MESSAGE = "Failed to set the 'domain' property on 'Document': '' is an empty domain.";
/** The look on the blank guest, as Chromium answers it from an opaque host: sandboxed, opaque, scripts as made. */
const blank = (scripts: boolean) => ({ domain: SANDBOXED_MESSAGE, opaque: true, scripts, web: false });
const NAV = { entries: [{ url: 'https://news.example/a', title: 'A' }], index: 0 };

afterEach(() => vi.useRealTimers());

function setup({ sandbox = { state: 'marked', opaque: true, scripts: true } as TabSandbox, muted = false } = {}) {
  const session = { name: 'shared' } as unknown as Session;
  const opener: SidebarNode = { kind: 'tab', id: 'n1' as NodeId, url: 'https://shop.example/', section: 'today', chordId: 'c1' } as SidebarNode;
  const kept = { kind: 'tab', id: KEPT, url: 'https://news.example/a', section: 'today', chordId: 'c1', sandbox, muted } as TabNode;
  const state = { nodes: nodesFrom([opener, kept]), live: { [KEPT]: {} }, windows: { w1: { id: 'w1', activeChordId: 'c1' } }, chords: {}, settings: { tabCounts: {} } } as unknown as State;
  const commands: Command[] = [];
  const rebuild = () => ((state as { nodes: State['nodes'] }).nodes = nodesFrom([opener, kept]));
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
    onSandboxedPage: (id: NodeId) => void shown.push(id),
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
    Object.assign(guest, { session: otherSignIns ? { name: 'other' } : session, executeJavaScriptInIsolatedWorld: vi.fn(async () => answer) });
    if (response.action === 'allow') response.createWindow!({ webContents: guest } as never);
    return { host, guest, response };
  };
  const live = () => (state.live as Record<string, { sandboxBlocked?: boolean; loading?: boolean }>)[KEPT];
  return { manager, commands, hosts, popup, live, shown, kept, rebuild, session };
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

  it('the mark’s policy: what the original showed; pending, or no answer: opaque, scripts, no forms', () => {
    expect(sandboxPolicy({ state: 'pending' })).toEqual({ opaque: true, scripts: true, forms: false });
    expect(sandboxPolicy({ state: 'marked', opaque: true })).toEqual({ opaque: true, scripts: true, forms: false });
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

  it('no history: its address, loaded in the guest through the gate', async () => {
    const t = setup();
    t.manager.ensure(KEPT);
    const { guest } = t.popup(blank(true));
    await settle();
    expect(guest.loadURL).toHaveBeenCalledWith('https://news.example/a');
  });

  it('pending (Chord closed before its page said): frozen at the remake as the strictest mark, opaque, scripts on', async () => {
    const t = setup({ sandbox: { state: 'pending' } });
    t.manager.ensure(KEPT);
    await settle();
    expect(t.kept.sandbox).toEqual({ state: 'marked', opaque: true });
    expect(t.hosts[0]!.page.loadURL.mock.calls[0]![0]).toBe(hostPage({ opaque: true, scripts: true, forms: false }));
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

describe('a remade page’s answers (#601 PR 2)', () => {
  async function remade(sandbox: TabSandbox) {
    const t = setup({ sandbox });
    t.manager.ensure(KEPT);
    const { guest } = t.popup(blank(true));
    await settle();
    return { ...t, guest };
  }

  it('frozen: a looser sandboxed answer never moves its mark', async () => {
    const t = await remade({ state: 'marked', opaque: true, scripts: false });
    t.guest.ipc.emit('page:sandbox', { senderFrame: undefined }, { domain: SANDBOXED_MESSAGE, opaque: true, scripts: true, web: true });
    expect(t.kept.sandbox).toEqual({ state: 'marked', opaque: true, scripts: false });
    expect(t.commands.filter((c) => c.t === 'tab.sandbox')).toEqual([]);
  });

  it('the tripwire: a page of the site that answers clean, or with its origin where the policy has none, is closed; the frame', async () => {
    for (const answer of [{ domain: CLEAN_MESSAGE, opaque: false, scripts: true, web: true }, { domain: SANDBOXED_MESSAGE, opaque: false, scripts: true, web: true }]) {
      const t = await remade({ state: 'marked', opaque: true, scripts: true });
      t.guest.ipc.emit('page:sandbox', { senderFrame: undefined }, answer);
      await settle();
      expect(t.manager.get(KEPT), JSON.stringify(answer)).toBeUndefined();
      expect(t.guest.close).toHaveBeenCalled();
      expect(t.live()?.sandboxBlocked).toBe(true);
      expect(t.shown).toEqual([KEPT, KEPT]);
      // The windows told find the frame: no remake again of their ensure.
      expect(t.manager.ensure(KEPT)).toBeUndefined();
      expect(t.hosts).toHaveLength(1);
    }
  });

  it('not opaque by policy: its own origin is as made, never tripped', async () => {
    const t = await remade({ state: 'marked', opaque: false, scripts: true });
    t.guest.ipc.emit('page:sandbox', { senderFrame: undefined }, { domain: SANDBOXED_MESSAGE, opaque: false, scripts: true, web: true });
    await settle();
    expect(t.manager.get(KEPT)).toBeDefined();
  });
});
