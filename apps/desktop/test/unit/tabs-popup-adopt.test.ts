/**
 * #598: a popup that becomes a tab is the page Chromium made for it (so a sandboxed frame's flags stay on it), never a
 * fresh page loading its address. It goes in its opener's chord. One that can't be a tab is closed, never replaced by
 * a fresh page. An adopted tab found sandboxed (or that can't be asked) is marked, for good, so it never sleeps.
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
vi.mock('../../src/main/agents/pickers', async (actual) => ({ ...(await actual<Record<string, unknown>>()), holdFilePickers: vi.fn(() => null) }));
vi.mock('../../src/main/app-icon', () => ({ windowIcon: () => undefined }));
vi.mock('../../src/main/platform', () => ({ platform: 'linux', applyMaterial: vi.fn(), onUiScale: () => () => undefined, systemInfo: () => ({}), titleBarOverlay: () => ({}), trafficLightPosition: () => ({ x: 0, y: 0 }), windowChromeOptions: () => ({}) }));
const { relatedGroup, TabManager } = await import('../../src/main/tabs');
const NODE = 'n1' as NodeId;
const SANDBOXED_MESSAGE = "Failed to set the 'domain' property on 'Document': Assignment is forbidden for sandboxed iframes.";
const CLEAN_MESSAGE = "Failed to set the 'domain' property on 'Document': '' is an empty domain.";
/** What the page answers the look (#601): Chromium's message, its origin opaque or not, and whether its document is the page's own (http or https). */
const SANDBOXED = { domain: SANDBOXED_MESSAGE, opaque: true, web: true };
const CLEAN = { domain: CLEAN_MESSAGE, opaque: false, web: true };

/**
 * `chord`: the opener's chord. `shows`: the chords the window can show (tab.open's rule for a chord asked for).
 * `agent`: the opener's chord is an agent's.
 */
function setup({ chord = 'c1', shows = ['c1', 'c2'], muted = false, agentTab = false } = {}) {
  const agent = { on: agentTab };
  const onAgentRefused = vi.fn();
  const session = { name: 'shared', protocol: { isProtocolHandled: () => false } } as unknown as Session;
  const onProgramLink = vi.fn();
  const mayProgramLink = vi.fn(() => true);
  const opener: SidebarNode = { kind: 'tab', id: NODE, url: 'https://shop.example/', section: 'today', chordId: chord } as SidebarNode;
  const chordNamed = (id: string) => ({ id, profileId: 'default', name: id, icon: '✦', theme: {}, rank: id, createdAt: 0 });
  const state = { nodes: nodesFrom([opener]), live: {}, windows: { w1: { id: 'w1', activeChordId: 'c1' } }, chords: Object.fromEntries(shows.map((id) => [id, chordNamed(id)])), settings: { tabCounts: {} } } as unknown as State;
  const commands: Command[] = [];
  const refused: string[] = [];
  /** The tabs made since (each its node, as the store keeps it). */
  const made: TabNode[] = [];
  const rebuild = () => ((state as { nodes: State['nodes'] }).nodes = nodesFrom([opener, ...made]));
  const manager = new TabManager({
    state: () => state,
    dispatch: (c: Command) => {
      commands.push(c);
      // As the store does: tab.open makes the node (in a chord the window can show), and its view.ensure runs at once.
      if (c.t === 'tab.open' && c.id && (c.chordId === undefined || shows.includes(c.chordId))) {
        made.push({ kind: 'tab', id: c.id, url: c.url, section: 'today', chordId: c.chordId ?? 'c1', muted, ...(c.sandbox ? { sandbox: c.sandbox } : {}) } as TabNode);
        rebuild();
        manager.ensure(c.id);
      }
      // tab.sandbox, as core's reducer has it: a clean answer clears only a pending one; a mark is for good.
      if (c.t === 'tab.sandbox') {
        const node = made.find((n) => n.id === c.nodeId);
        if (!node?.sandbox) return;
        if (c.sandbox === null) {
          if (node.sandbox.state === 'pending') delete node.sandbox;
        } else if (!(node.sandbox.state === 'marked' && c.sandbox.state === 'pending')) node.sandbox = c.sandbox;
        rebuild();
      }
      if (c.t === 'tab.live') (state.live as Record<string, unknown>)[c.nodeId] = { ...(state.live as Record<string, object>)[c.nodeId], ...c.live };
    },
    sessionFor: () => session,
    proxyReady: () => null,
    createInternalView: () => new FakeView() as unknown as WebContentsView,
    windowFor: () => 'w1',
    agentTab: () => agent.on,
    onAgentRefused,
    onProgramLink,
    mayProgramLink,
    onContentsCreated: vi.fn(),
    onVisit: vi.fn(),
    onTitle: vi.fn(),
    onPopupCreated: vi.fn(),
    onPeek: vi.fn(),
    onPopupRefused: (_w: string, url: string) => void refused.push(url),
  } as never);
  const view = manager.ensure(NODE) as unknown as FakeView;
  Object.assign(view.page, { session });
  const handler = view.page.setWindowOpenHandler.mock.calls[0]![0] as (d: HandlerDetails) => WindowOpenHandlerResponse;
  /** Asks for a popup with `details`; if it's allowed, Electron's guest for it (in `other` sign-ins, or with an opener). */
  const open = (details: Partial<HandlerDetails>, { otherSignIns = false, opener: hasOpener = false } = {}) => {
    const response = handler({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '', frameName: '', referrer: { url: '', policy: 'default' }, postBody: undefined, ...details } as HandlerDetails);
    const guest = new FakeContents();
    Object.assign(guest, { session: otherSignIns ? ({ name: 'other' } as unknown as Session) : session, opener: hasOpener ? {} : null, executeJavaScriptInIsolatedWorld: vi.fn() });
    const returned = response.action === 'allow' && response.createWindow ? response.createWindow({ webContents: guest } as never) : null;
    const opened = commands.filter((c) => c.t === 'tab.open') as Extract<Command, { t: 'tab.open' }>[];
    return { response, guest, returned, opened };
  };
  /** The tab closed: its node gone, as the store's tab.close leaves it. */
  const close = (id: NodeId) => {
    made.splice(made.findIndex((n) => n.id === id), 1);
    rebuild();
    manager.destroy(id);
  };
  return { manager, open, commands, refused, agent, made, rebuild, close, state, onProgramLink, mayProgramLink, onAgentRefused, page: view.page };
}

const settle = () => new Promise<void>((done) => setImmediate(done));
/** A node as the store has it now. */
const nodeOfTest = (t: { state: State }, id: NodeId) => Object.values(t.state.nodes).flatMap((b) => Object.values(b as object)).find((n) => (n as { id: string }).id === id);

describe('A popup that becomes a tab is the page Chromium made (#598)', () => {
  it('a link or window.open that wants a tab, in front or behind: allowed, outliving its opener, the new tab’s one page, in its opener’s chord', () => {
    for (const disposition of ['foreground-tab', 'background-tab', 'default'] as const) {
      for (const chord of ['c1', 'c2']) {
        const what = `${disposition}, opener in ${chord}`;
        const t = setup({ chord });
        const { response, guest, returned, opened } = t.open({ disposition });
        expect(response, what).toMatchObject({ action: 'allow', outlivesOpener: true });
        expect(returned, what).toBe(guest);
        expect(opened, what).toEqual([{ t: 'tab.open', windowId: 'w1', url: 'https://news.example/a', background: disposition === 'background-tab', id: expect.any(String), chordId: chord, sandbox: { state: 'pending' } }]);
        // One page: the guest, nothing loaded over it.
        expect((t.manager.ensure(opened[0]!.id!) as unknown as FakeView).page, what).toBe(guest);
        expect(guest.loadURL, what).not.toHaveBeenCalled();
        expect(guest.close, what).not.toHaveBeenCalled();
      }
    }
  });

  it('its address till its first page: about:blank when its opener can still reach it, the address asked for when not', () => {
    expect(setup().open({}, { opener: true }).opened[0]!.url).toBe('about:blank');
    expect(setup().open({}, { opener: false }).opened[0]!.url).toBe('https://news.example/a');
  });

  it('one that can’t be a tab once its page is made is closed, and no fresh tab opens in its place: not in its opener’s sign-ins', async () => {
    const t = setup();
    const { guest, returned, opened } = t.open({}, { otherSignIns: true });
    expect(returned).toBe(guest);
    // Nor does it open anything till it's closed.
    expect(guest.setWindowOpenHandler.mock.lastCall![0]({ url: 'https://news.example/' })).toEqual({ action: 'deny' });
    await settle();
    expect(guest.close).toHaveBeenCalled();
    expect(opened).toEqual([]);
    expect(t.refused).toEqual([]);
  });

  it('a window that can’t show its opener’s chord: refused before any page is made, so no request leaves; said there (#605 r1, Fable’s N1)', () => {
    const t = setup({ chord: 'c9' });
    const { response, opened } = t.open({});
    expect(response).toEqual({ action: 'deny' });
    expect(opened).toEqual([]);
    expect(t.refused).toEqual(['https://news.example/a']);
  });

  it('its opener’s chord an agent’s by the time the guest comes: closed, no tab (a second wall behind openFrom’s)', async () => {
    const t = setup();
    // The tab was wired as yours; its chord is an agent's now.
    t.agent.on = true;
    const { guest, opened } = t.open({});
    await settle();
    expect(opened).toEqual([]);
    expect(guest.close).toHaveBeenCalled();
  });

  it('Alt-click’s save to disk (Electron says `save-to-disk`), and `other`: the popup Chromium made too, never a fresh unsandboxed page (#605 r1, Fable’s N2); a popup with features stays a window', () => {
    for (const disposition of ['save-to-disk', 'other']) {
      const t = setup();
      const { response, guest, opened } = t.open({ disposition: disposition as HandlerDetails['disposition'] });
      expect(response, disposition).toMatchObject({ action: 'allow', outlivesOpener: true });
      expect((t.manager.ensure(opened[0]!.id!) as unknown as FakeView).page, disposition).toBe(guest);
      expect(guest.loadURL, disposition).not.toHaveBeenCalled();
    }
    const t = setup();
    expect(t.open({ disposition: 'new-window', features: 'width=300' }).response).toMatchObject({ action: 'allow', overrideBrowserWindowOptions: { webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } } });
    expect(t.commands).toEqual([]);
  });

  describe('a link to another program that wants a new tab or window (#712)', () => {
    const starts = (guest: FakeContents, url: string, initiator: object | null) => guest.emit('did-start-navigation', { url, initiator, isMainFrame: true });

    it.each<[string, Partial<HandlerDetails>]>([
      ['a tab', {}],
      ['behind', { disposition: 'background-tab' }],
      ['a window of its size', { disposition: 'new-window', features: 'width=1' }],
    ])('%s: no tab and no window; who started it is told, once, and the page Chromium made is closed', async (_, details) => {
      const t = setup();
      const { response, guest, returned } = t.open({ url: 'mailto:ada@example.com', ...details });
      expect(response).toMatchObject({ action: 'allow', outlivesOpener: true, overrideBrowserWindowOptions: { webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, disableDialogs: true } } });
      expect(returned).toBe(guest);
      expect(t.onProgramLink).not.toHaveBeenCalled();
      const frame = { origin: 'https://ads.example' };
      starts(guest, 'mailto:ada@example.com', frame);
      starts(guest, 'mailto:again@example.com', frame);
      expect(t.onProgramLink.mock.calls).toEqual([[t.page, 'mailto:ada@example.com', frame]]);
      await settle();
      expect(guest.close).toHaveBeenCalledOnce();
      expect(t.commands).toEqual([]);
    });

    it('is asked about by the address it goes to, not the one it was opened with', () => {
      const t = setup();
      starts(t.open({ url: 'mailto:a@example.com' }).guest, 'zoommtg:b', { origin: 'https://shop.example' });
      expect(t.onProgramLink.mock.calls).toEqual([[t.page, 'zoommtg:b', { origin: 'https://shop.example' }]]);
    });

    it('is of its opener’s group while it lives, though the page takes its `opener` away; not with `noopener`', () => {
      const t = setup();
      const group = (guest: FakeContents) => relatedGroup(guest as unknown as WebContents) as unknown[];
      const { guest } = t.open({ url: 'zoommtg:x' }, { opener: true });
      Object.assign(guest, { opener: null });
      expect(group(guest)).toEqual([t.page]);
      expect(t.manager.forProgramLink(guest as unknown as WebContents)).toBe(true);
      expect(t.manager.forProgramLink(t.page as unknown as WebContents)).toBe(false);
      expect(group(setup().open({ url: 'zoommtg:x' }, { opener: false }).guest)).toEqual([]);
    });

    it('whose frame went, or never starts: closed, and nobody’s', async () => {
      const t = setup();
      const first = t.open({ url: 'zoommtg:x' }).guest;
      starts(first, 'zoommtg:x', null);
      expect(t.onProgramLink.mock.calls).toEqual([[t.page, 'zoommtg:x', null]]);
      await settle();
      first.emit('destroyed');
      vi.useFakeTimers();
      try {
        const { guest } = t.open({ url: 'zoommtg:x' });
        await vi.advanceTimersByTimeAsync(1900);
        expect(guest.close).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(200);
        expect(guest.close).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });

    it('closed, and the next one made, though the asking threw', async () => {
      const t = setup();
      const { guest } = t.open({ url: 'zoommtg:x' });
      t.onProgramLink.mockImplementation(() => {
        throw new Error('no');
      });
      expect(() => starts(guest, 'zoommtg:x', null)).toThrow('no');
      await settle();
      expect(guest.close).toHaveBeenCalledOnce();
    });

    it('from a popup window of the tab’s: refused, with a size or not', () => {
      const t = setup();
      const popup = Object.assign(new FakeContents(), { session: t.page.session, opener: null });
      t.page.emit('did-create-window', Object.assign(new EventEmitter(), { webContents: popup, removeMenu: () => undefined, isDestroyed: () => false }));
      const handler = popup.setWindowOpenHandler.mock.calls[0]![0] as (d: object) => unknown;
      for (const size of [{ disposition: 'foreground-tab', features: '' }, { disposition: 'new-window', features: 'width=200,height=200' }]) expect(handler({ url: 'zoommtg:x', frameName: '', referrer: { url: '', policy: 'default' }, ...size })).toEqual({ action: 'deny' });
      expect(t.mayProgramLink).not.toHaveBeenCalled();
      expect(t.onProgramLink).not.toHaveBeenCalled();
    });

    it('from a page in Peek (#904, Neon’s verify S1): asked about as a tab’s, with a size or not; a mini window’s is AppLinks’ to refuse', () => {
      const t = setup();
      const floating = t.manager.createFloating('peeked' as NodeId, { session: t.page.session as Session, url: 'https://news.example/a', private: false }) as unknown as FakeView;
      Object.assign(floating.page, { session: t.page.session });
      const handler = floating.page.setWindowOpenHandler.mock.calls[0]![0] as (d: object) => unknown;
      const sizes = [{ disposition: 'foreground-tab', features: '' }, { disposition: 'new-window', features: 'width=200,height=200' }];
      for (const size of sizes) expect(handler({ url: 'zoommtg:x', frameName: '', referrer: { url: '', policy: 'default' }, ...size })).toMatchObject({ action: 'allow' });
      expect(t.mayProgramLink.mock.calls).toEqual([[floating.page, 'zoommtg:x'], [floating.page, 'zoommtg:x']]);
      t.mayProgramLink.mockReturnValue(false);
      for (const size of sizes) expect(handler({ url: 'zoommtg:x', frameName: '', referrer: { url: '', policy: 'default' }, ...size })).toEqual({ action: 'deny' });
      expect(t.onProgramLink).not.toHaveBeenCalled();
    });

    it('one at a time for a page, and it opens nothing itself and isn’t heard', () => {
      const t = setup();
      const { guest } = t.open({ url: 'zoommtg:x' });
      expect(guest.setWindowOpenHandler.mock.calls[0]![0]({ url: 'https://news.example/' })).toEqual({ action: 'deny' });
      expect(guest.setAudioMuted).toHaveBeenCalledWith(true);
      expect(t.open({ url: 'zoommtg:y' }).response).toEqual({ action: 'deny' });
      guest.emit('destroyed');
      expect(t.open({ url: 'zoommtg:y' }).response).toMatchObject({ action: 'allow' });
    });

    it('nothing’s made when nobody could be asked, with a size or not, nor in an agent’s tab', () => {
      // Each on its own: past three, the popup cap refuses anything.
      for (const url of ['ssh://example.com', 'chord://shell/index.html'])
        for (const how of [{}, { disposition: 'new-window', features: 'width=1' } as const]) {
          const t = setup();
          t.mayProgramLink.mockReturnValue(false);
          expect(t.open({ url, ...how }).response, url).toEqual({ action: 'deny' });
          expect(t.mayProgramLink.mock.calls, url).toEqual([[t.page, url]]);
          expect(t.refused).toEqual([]);
        }
      const agents = setup({ agentTab: true });
      expect(agents.open({ url: 'mailto:ada@example.com' }).response).toEqual({ action: 'deny' });
      expect(agents.onAgentRefused.mock.calls).toEqual([[NODE, 'popup', 'mailto:ada@example.com']]);
      expect(agents.mayProgramLink).not.toHaveBeenCalled();
    });
  });

  it('marked never to sleep when its page answers sandboxed, or doesn’t answer; not when clean; for good once marked', async () => {
    // [what its page answers at each commit, marked after]
    const rows: [string, (() => Promise<unknown>)[], boolean][] = [
      ['sandboxed', [async () => SANDBOXED], true],
      ['clean', [async () => CLEAN], false],
      ['another message', [async () => ({ domain: 'Something else', opaque: false, web: true })], true],
      ['an error', [async () => Promise.reject(new Error('gone'))], true],
      // The first clean answer is final: a later page that sandboxes itself (a CSP header) never marks it (#601's B2).
      ['clean, then a page sandboxed by its own header', [async () => CLEAN, async () => SANDBOXED], false],
      ['sandboxed, then clean: still marked', [async () => SANDBOXED, async () => CLEAN], true],
    ];
    for (const [what, answers, marked] of rows) {
      const t = setup();
      const { guest, opened } = t.open({});
      const ask = (guest as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld;
      for (const answer of answers) {
        ask.mockImplementationOnce(answer);
        guest.emit('did-navigate', {}, 'https://news.example/a', 200);
        await settle();
      }
      expect(t.manager.sandboxed(opened[0]!.id!), what).toBe(marked);
    }
    // A tab never adopted is never asked, nor marked.
    expect(setup().manager.sandboxed(NODE)).toBe(false);
  });

  it('counts as sandboxed from adoption till its page answers clean (#605 r1, SF3): before any commit, while the answer is on its way; closed, its state goes', async () => {
    const t = setup();
    const { guest, opened } = t.open({});
    const id = opened[0]!.id!;
    // Nothing committed yet (a 204, an error page, a download): pending, so it never sleeps.
    expect(t.manager.sandboxed(id)).toBe(true);
    // A commit, its answer not back yet (a commit just before an idle look): still pending.
    const ask = (guest as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld;
    let answer: (v: unknown) => void = () => undefined;
    ask.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    guest.emit('did-navigate', {}, 'https://news.example/a', 200);
    await settle();
    expect(t.manager.sandboxed(id)).toBe(true);
    answer(CLEAN);
    await settle();
    expect(t.manager.sandboxed(id)).toBe(false);
    // Closed: its node gone, nothing kept of it.
    t.close(id);
    expect(t.manager.sandboxed(id)).toBe(false);
  });

  it('asleep, its node stays marked (its next page is Chord’s frame: #601), though with no page it no longer counts as kept awake (#609 r1, S1); closed, nothing’s left', async () => {
    const t = setup();
    const { opened } = t.open({});
    const id = opened[0]!.id!;
    expect(t.manager.sandboxed(id)).toBe(true);
    t.manager.sleep(id);
    expect(t.made.find((n) => n.id === id)?.sandbox).toEqual({ state: 'pending' });
    expect(t.manager.sandboxed(id)).toBe(false);
    t.close(id);
    expect(t.made.find((n) => n.id === id)).toBeUndefined();
    expect(t.manager.sandboxed(id)).toBe(false);
  });

  it('a tab whose page closes itself (window.close(), or its opener’s w.close()) closes; Chord’s own closes and sleeps don’t close it again (#605 r1, Fable’s S4)', () => {
    // [what, how the page goes, a tab.close dispatched]
    const rows: [string, (t: ReturnType<typeof setup>, id: NodeId, page: FakeContents) => void, boolean][] = [
      // Electron's `close`, then the page goes.
      ['the page closes itself', (_t, _id, page) => (page.emit('close'), page.destroy()), true],
      // Chord's own close says `close` too (webContents.close()), once the page is off the tab.
      ['Chord closes the tab', (t, id, page) => (t.manager.destroy(id), page.emit('close')), false],
      ['Chord puts it to sleep', (t, id, page) => (t.manager.sleep(id), page.emit('close')), false],
      // Destroyed with no `close` (quitting, its window going): never a close of the tab.
      ['the page destroyed under it (quitting)', (_t, _id, page) => page.destroy(), false],
    ];
    for (const [what, go, closes] of rows) {
      const t = setup();
      const { guest, opened } = t.open({});
      const id = opened[0]!.id!;
      t.commands.length = 0;
      go(t, id, guest);
      expect(t.commands.filter((c) => c.t === 'tab.close'), what).toEqual(closes ? [{ t: 'tab.close', windowId: 'w1', nodeId: id }] : []);
    }
    // A tab never adopted (typed, a link of yours) too.
    const t = setup();
    t.commands.length = 0;
    const own = (t.manager.ensure(NODE) as unknown as FakeView).page;
    own.emit('close');
    own.destroy();
    expect(t.commands.filter((c) => c.t === 'tab.close')).toEqual([{ t: 'tab.close', windowId: 'w1', nodeId: NODE }]);
  });

  it('no answer while its page still loads leaves it pending, asked again once it stops; no answer once it’s stopped marks it (#605 r2, Fable’s B1)', async () => {
    // [what, the answers and whether the page was still loading as each came, marked after]
    const rows: [string, [() => Promise<unknown>, boolean][], boolean][] = [
      ['slow and clean', [[async () => Promise.reject(new Error('no answer yet')), true], [async () => CLEAN, false]], false],
      ['slow and sandboxed', [[async () => Promise.reject(new Error('no answer yet')), true], [async () => SANDBOXED, false]], true],
      ['no answer, loaded', [[async () => Promise.reject(new Error('no answer')), false]], true],
    ];
    for (const [what, answers, marked] of rows) {
      const t = setup();
      const { guest, opened } = t.open({});
      const ask = (guest as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld;
      let first = true;
      for (const [answer, loading] of answers) {
        ask.mockImplementationOnce(answer);
        (guest as unknown as { isLoading: () => boolean }).isLoading = () => loading;
        if (first) guest.emit('did-navigate', {}, 'https://news.example/a', 200);
        else guest.emit('did-stop-loading');
        first = false;
        await settle();
        // While it loads, it counts as sandboxed (it never sleeps meanwhile).
        if (loading) expect(t.manager.sandboxed(opened[0]!.id!), `${what}: while it loads`).toBe(true);
      }
      expect(t.manager.sandboxed(opened[0]!.id!), what).toBe(marked);
    }
  });

  it('a load that failed (Chromium’s error page, clean but not its page) leaves it pending; its own page’s answer settles it (#609 r2, Fable’s BL-1)', async () => {
    for (const [what, then, marked] of [
      ['then its page, sandboxed', SANDBOXED, true],
      ['then its page, clean', CLEAN, false],
    ] as const) {
      const t = setup();
      const { guest, opened } = t.open({});
      const ask = (guest as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld;
      (guest as unknown as { isLoading: () => boolean }).isLoading = () => false;
      // The error page: clean, and not http(s).
      ask.mockImplementationOnce(async () => ({ domain: CLEAN_MESSAGE, web: false }));
      guest.emit('did-navigate', {}, 'http://127.0.0.1:1/', 0);
      await settle();
      expect(t.manager.sandboxed(opened[0]!.id!), `${what}: after the error page`).toBe(true);
      ask.mockImplementationOnce(async () => then);
      guest.emit('did-navigate', {}, 'https://news.example/a', 200);
      await settle();
      expect(t.manager.sandboxed(opened[0]!.id!), what).toBe(marked);
    }
  });

  it('the preload’s report counts from the tab’s top frame only; a frame’s is never its page’s answer (#609 r2)', () => {
    const t = setup();
    const { guest, opened } = t.open({});
    const id = opened[0]!.id!;
    const top = {};
    Object.assign(guest, { mainFrame: top });
    // A frame in the page says it's clean: nothing.
    guest.ipc.emit('page:sandbox', { senderFrame: {} }, { domain: CLEAN_MESSAGE, opaque: false, web: true });
    expect(t.made.find((n) => n.id === id)?.sandbox).toEqual({ state: 'pending' });
    // The top frame's clean answer from a document that isn't the web's (Chromium's error page, data:): nothing, whether
    // it says so or leaves `web` out (#609 r3: never taken as the web's).
    guest.ipc.emit('page:sandbox', { senderFrame: top }, { domain: CLEAN_MESSAGE, opaque: false, web: false });
    expect(t.made.find((n) => n.id === id)?.sandbox).toEqual({ state: 'pending' });
    guest.ipc.emit('page:sandbox', { senderFrame: top }, { domain: CLEAN_MESSAGE, opaque: false });
    expect(t.made.find((n) => n.id === id)?.sandbox).toEqual({ state: 'pending' });
    // The top frame says so, from the web: clean.
    guest.ipc.emit('page:sandbox', { senderFrame: top }, { domain: CLEAN_MESSAGE, opaque: false, web: true });
    expect(t.made.find((n) => n.id === id)?.sandbox).toBeUndefined();
  });

  it('only the newest look’s lack of an answer marks it: a first look timed out after a second answered clean leaves it clean (#605 r3, Limit 1)', async () => {
    const t = setup();
    const { guest, opened } = t.open({});
    const ask = (guest as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld;
    (guest as unknown as { isLoading: () => boolean }).isLoading = () => false;
    let first: (e: Error) => void = () => undefined;
    let second: (v: unknown) => void = () => undefined;
    ask.mockImplementationOnce(() => new Promise((_resolve, reject) => (first = reject)));
    ask.mockImplementationOnce(() => new Promise((resolve) => (second = resolve)));
    // Committed, then stopped loading at once: two looks out.
    guest.emit('did-navigate', {}, 'https://news.example/a', 200);
    guest.emit('did-stop-loading');
    await settle();
    // The first times out (no answer, loading stopped), then the second answers clean.
    first(new Error('no answer'));
    await settle();
    second(CLEAN);
    await settle();
    expect(t.manager.sandboxed(opened[0]!.id!)).toBe(false);
  });

  it('no answer once its page stopped loading marks it, for good: a later clean answer doesn’t clear it (#605 r3)', async () => {
    const t = setup();
    const { guest, opened } = t.open({});
    const ask = (guest as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld;
    (guest as unknown as { isLoading: () => boolean }).isLoading = () => false;
    ask.mockImplementationOnce(async () => Promise.reject(new Error('no answer')));
    guest.emit('did-navigate', {}, 'https://news.example/a', 200);
    await settle();
    ask.mockImplementationOnce(async () => CLEAN);
    guest.emit('did-navigate', {}, 'https://news.example/b', 200);
    await settle();
    expect(t.manager.sandboxed(opened[0]!.id!)).toBe(true);
  });

  it('Peek’s Open as tab, then its page closes itself: the tab goes too (#605 r3; r2’s nit, in adopt())', () => {
    const t = setup();
    const view = t.manager.createFloating('peeked' as NodeId, { session: {} as Session, url: 'https://news.example/a', private: false }) as unknown as FakeView;
    expect(t.manager.adopt('peeked' as NodeId)).toBe(view as unknown as WebContentsView);
    t.commands.length = 0;
    view.page.emit('close');
    expect(t.commands.filter((c) => c.t === 'tab.close')).toEqual([{ t: 'tab.close', windowId: 'w1', nodeId: 'peeked' }]);
  });

  it('who opened whom is recorded as the tab is made, and holds when the page nulls its opener (#605 r2, SF1)', async () => {
    const { openedBy, relatedPages } = await import('../../src/main/tabs');
    const t = setup();
    const opener = (t.manager.ensure(NODE) as unknown as FakeView).page;
    const { guest } = t.open({}, { opener: true });
    expect(openedBy.get(guest as never)).toBe(opener);
    // `window.opener = null` in the page: Electron's live `opener` goes; the record doesn't.
    Object.assign(guest, { opener: null });
    expect(relatedPages(guest as never)).toContain(opener);
    // A `noopener` popup (every target=_blank link) has no record: no page of its opener's can reach it (#610 r1, S1).
    const { guest: apart } = t.open({});
    expect(openedBy.get(apart as never)).toBeUndefined();
    expect(relatedPages(apart as never)).not.toContain(opener);
  });

  it('a popup window (features) is recorded with its opener, its own popup window with it; a noopener window isn’t (#610 r2)', async () => {
    const { openedBy, relatedGroup } = await import('../../src/main/tabs');
    const t = setup();
    const opener = (t.manager.ensure(NODE) as unknown as FakeView).page;
    /** Electron's window for a popup with features: its page, which has an opener unless it was opened noopener. */
    const popupWindow = (hasOpener: boolean) => ({ removeMenu: vi.fn(), on: vi.fn(), webContents: Object.assign(new FakeContents(), { opener: hasOpener ? {} : null }) });
    const kept = popupWindow(true);
    opener.emit('did-create-window', kept, {});
    expect(openedBy.get(kept.webContents as never)).toBe(opener);
    const grandchild = popupWindow(true);
    kept.webContents.emit('did-create-window', grandchild, {});
    expect(openedBy.get(grandchild.webContents as never)).toBe(kept.webContents);
    const apart = popupWindow(false);
    opener.emit('did-create-window', apart, {});
    expect(openedBy.get(apart.webContents as never)).toBeUndefined();
    expect(relatedGroup(apart.webContents as never)).toEqual([]);
  });

  it('a popup window’s chain, noopener or not, counts against the page that began it (#632’s cap; #610’s merge verify, S1)', async () => {
    const { openerRoot } = await import('../../src/main/tabs');
    const t = setup();
    const opener = (t.manager.ensure(NODE) as unknown as FakeView).page;
    const popupWindow = (hasOpener: boolean) => ({ removeMenu: vi.fn(), on: vi.fn(), webContents: Object.assign(new FakeContents(), { opener: hasOpener ? {} : null }) });
    for (const hasOpener of [true, false]) {
      const child = popupWindow(hasOpener);
      opener.emit('did-create-window', child, {});
      expect(openerRoot(child.webContents as never), String(hasOpener)).toBe(opener);
      const grandchild = popupWindow(!hasOpener);
      child.webContents.emit('did-create-window', grandchild, {});
      expect(openerRoot(grandchild.webContents as never), String(hasOpener)).toBe(opener);
    }
  });

  it('a muted tab’s adopted page is muted, as a fresh page is (#601’s review, B4)', () => {
    expect(setup({ muted: true }).open({}).guest.setAudioMuted).toHaveBeenCalledWith(true);
    expect(setup().open({}).guest.setAudioMuted).not.toHaveBeenCalled();
  });

  it('its preferences are set, never the opener’s copy or the page’s own features (#605 r1, N1)', () => {
    expect(setup().open({ features: 'noopener,nodeIntegration=yes' }).response).toMatchObject({ overrideBrowserWindowOptions: { webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false } } });
  });

  it('#601: marked with the loosest the original showed: opaque only if every page was', async () => {
    const t = setup();
    const { guest, opened } = t.open({});
    const id = opened[0]!.id!;
    const ask = (guest as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld;
    for (const answer of [
      { domain: SANDBOXED_MESSAGE, opaque: true },
      { domain: SANDBOXED_MESSAGE, opaque: false },
      { domain: SANDBOXED_MESSAGE, opaque: true },
    ]) {
      ask.mockImplementationOnce(async () => answer);
      guest.emit('did-navigate', {}, 'https://news.example/a', 200);
      await settle();
    }
    expect(t.made.find((n) => n.id === id)!.sandbox).toEqual({ state: 'marked', opaque: false });
    // No answer at all, first: the strictest mark (opaque).
    const u = setup();
    const second = u.open({});
    (second.guest as unknown as { executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn> }).executeJavaScriptInIsolatedWorld.mockImplementationOnce(async () => Promise.reject(new Error('gone')));
    second.guest.emit('did-navigate', {}, 'https://news.example/a', 200);
    await settle();
    expect(u.made.find((n) => n.id === second.opened[0]!.id)!.sandbox).toEqual({ state: 'marked', opaque: true });
  });

  it('#601: a tab with a mark never gets a fresh page of its own (asleep, relaunched, a duplicate, another chord’s sign-ins): no view now; it’s made again sandboxed, or the frame (tabs-sandbox-remake.test.ts)', async () => {
    for (const sandbox of [{ state: 'pending' as const }, { state: 'marked' as const, opaque: true }]) {
      const t = setup();
      t.made.push({ kind: 'tab', id: 'kept' as NodeId, url: 'https://news.example/a', section: 'today', chordId: 'c1', sandbox } as TabNode);
      t.rebuild();
      expect(t.manager.ensure('kept' as NodeId), sandbox.state).toBeUndefined();
      // No page of its own yet: nothing a sleep would lose, so it's archived as any tab is (#609 r1, S1).
      expect(t.manager.sandboxed('kept' as NodeId), sandbox.state).toBe(false);
      // Asked again while its remake is on its way: still none, and one remake.
      expect(t.manager.ensure('kept' as NodeId)).toBeUndefined();
      await settle();
      expect(t.commands.filter((c) => c.t === 'tab.live' && c.live.loading === true)).toHaveLength(1);
      t.manager.destroy('kept' as NodeId);
    }
    // An adopted popup's own page is its view, as ever: the gate is for fresh pages only.
    const t = setup();
    const { guest, opened } = t.open({});
    expect((t.manager.ensure(opened[0]!.id!) as unknown as FakeView).page).toBe(guest);
  });
});

describe('#625: a popup whose flags come from a clean top gets no mark', () => {
  const CLEAN_TOP = { domain: CLEAN_MESSAGE, opaque: false, web: true, url: 'http://127.0.0.1/broken' };
  /** The opener page (its top frame an object of its own), its top's report given; then a popup asked for. */
  function from({ report = CLEAN_TOP as Record<string, unknown> | null, opener = false, top = {} as object | undefined, before }: { report?: Record<string, unknown> | null; opener?: boolean; top?: object | undefined; before?: (t: ReturnType<typeof setup>, page: FakeContents) => void } = {}) {
    const t = setup();
    const page = (t.manager.get(NODE) as unknown as FakeView).page;
    Object.assign(page, { mainFrame: top });
    if (report) page.ipc.emit('page:sandbox', { senderFrame: top }, report);
    before?.(t, page);
    const { guest, opened } = t.open({}, { opener });
    const id = opened[0]!.id!;
    const navigate = (event: Partial<{ isMainFrame: boolean; url: string; initiator: unknown }>) => guest.emit('did-start-navigation', { isMainFrame: true, url: 'https://news.example/a', initiator: top, ...event });
    const mark = () => t.made.find((n) => n.id === id)!.sandbox;
    return { t, guest, top, page, navigate, mark };
  }

  it('its first navigation, the one asked for, started by that top: no mark', () => {
    const f = from();
    expect(f.mark()).toEqual({ state: 'pending' });
    f.navigate({});
    expect(f.mark()).toBeUndefined();
  });

  it.each([
    ['started by a frame, not the top', { initiator: {} }],
    ['no initiator named', { initiator: undefined }],
    ['initiator null', { initiator: null }],
    ['another first address (about:blank, then moved)', { url: 'about:blank' }],
  ])('%s: pending, as ever', (_what, event) => {
    const f = from();
    f.navigate(event);
    expect(f.mark()).toEqual({ state: 'pending' });
    // Only the first main-frame navigation counts: a later one from the top changes nothing.
    f.navigate({});
    expect(f.mark()).toEqual({ state: 'pending' });
  });

  it('a frame’s navigation first (not the main frame’s) is no answer; the main frame’s first then counts', () => {
    const f = from();
    f.navigate({ isMainFrame: false, initiator: {} });
    f.navigate({});
    expect(f.mark()).toBeUndefined();
  });

  it.each([
    ['its top said it’s sandboxed', { domain: SANDBOXED_MESSAGE, opaque: true, web: true, url: 'http://127.0.0.1/broken' }],
    ['its top’s report is another document’s', { ...{ domain: CLEAN_MESSAGE, opaque: false, web: true }, url: 'http://127.0.0.1/before' }],
    ['its top hasn’t said', null],
  ])('%s at the handler: pending, whatever its first navigation', (_what, report) => {
    const f = from({ report });
    f.navigate({});
    expect(f.mark()).toEqual({ state: 'pending' });
  });

  it('an opener it keeps that isn’t that top (a frame’s window.open): pending', () => {
    const f = from({ opener: true });
    Object.assign(f.guest, { opener: {} });
    f.navigate({});
    expect(f.mark()).toEqual({ state: 'pending' });
    // Its opener the top itself: no mark.
    const g = from({ opener: true });
    Object.assign(g.guest, { opener: g.top });
    g.navigate({});
    expect(g.mark()).toBeUndefined();
  });

  it('a popup already marked (its page said it’s sandboxed first) stays marked: only a pending one is let go', () => {
    const f = from();
    f.guest.ipc.emit('page:sandbox', { senderFrame: undefined }, { domain: SANDBOXED_MESSAGE, opaque: true, web: true });
    expect(f.mark()).toEqual({ state: 'marked', opaque: true });
    f.navigate({});
    expect(f.mark()).toEqual({ state: 'marked', opaque: true });
  });

  it('its opener gone by its first navigation: pending', () => {
    const f = from();
    f.page.destroy();
    f.navigate({});
    expect(f.mark()).toEqual({ state: 'pending' });
  });

  it('an opener with no top frame to name (none named either): pending, never null === null', () => {
    const f = from({ top: null as unknown as object, report: null, before: (_t, page) => page.ipc.emit('page:sandbox', { senderFrame: null }, CLEAN_TOP) });
    f.navigate({ initiator: null });
    expect(f.mark()).toEqual({ state: 'pending' });
  });

  it('its opener gone at the handler: no clean top read, pending', () => {
    const f = from({ before: (_t, page) => Object.assign(page, { isDestroyed: () => true }) });
    Object.assign(f.page, { isDestroyed: () => false });
    f.navigate({});
    expect(f.mark()).toEqual({ state: 'pending' });
  });

  it('a sandboxed popup’s page as the opener (its tab marked), whatever its top said: pending (as the page menu’s rule)', () => {
    const f = from({ before: (t) => Object.assign(t.state.nodes, nodesFrom([{ ...(nodeOfTest(t, NODE) as object), sandbox: { state: 'marked', opaque: false } } as SidebarNode, ...t.made])) });
    f.navigate({});
    expect(f.mark()).toEqual({ state: 'pending' });
  });
});
