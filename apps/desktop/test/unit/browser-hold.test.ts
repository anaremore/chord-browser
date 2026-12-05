/**
 * #331 (the owner's pick (a); Neon's B1-r2): when a session's proxy begins failing, every tab whose page is in it has
 * that page closed, wherever the tab is: on screen (loaded again at once, held by the gate), off screen, or in a window
 * that's closed but remembered, which the store's `tab.sleep` leaves alone. No path leaves a live page in the session.
 */
import { describe, expect, it, vi } from 'vitest';

const fromWebContents = vi.hoisted(() => vi.fn());
const fromFrame = vi.hoisted(() => vi.fn());
vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : k === 'BrowserWindow' ? { fromWebContents } : k === 'webContents' ? { fromFrame } : any), has: () => true });
});

const { Browser } = await import('../../src/main/browser');
const { Peeks } = await import('../../src/main/peek');

const failing = { id: 'failing' };
/** The sandbox mark of the page Peek shows in w1 (#606, SF1), when a row gives it one. */
let peekMark: object | undefined;
const other = { id: 'other' };

/** A Browser with these tabs' pages, the store's `tab.sleep` doing what the reducer does for each (`asleep` or not). */
function browser(
  pages: Record<string, { session: object; reducerSleeps: boolean }>,
  state: object = { windows: {}, nodes: {}, chords: {}, live: {} },
  peeking: Record<string, object> = {},
  minisHeld: { nodeId: string; chordId: string | null; url: string }[] = [],
  /** Windows whose Peek is growing into the frame (Open in Today), and its page's session: out of Peeks' open ones. */
  growing: Record<string, object> = {},
  /** reroutePages (#525) in place of holdPages, and the tabs whose page has a load waiting at the gate. */
  { reroute = false, waiting = [] as string[], capturing = [] as string[] } = {},
) {
  const live = new Set(Object.keys(pages));
  const tabs = {
    *entries() {
      for (const [id, page] of Object.entries(pages)) if (live.has(id)) yield [id, { id, isDestroyed: () => false, session: page.session }];
    },
    loadWaiting: (contents: { id: string }) => waiting.includes(contents.id),
    isPlaying: () => false,
    ensure: vi.fn((id: string) => void live.add(id)),
    get: (id: string) => (live.has(id) ? { webContents: {} } : undefined),
    sleep: vi.fn((id: string) => void live.delete(id)),
    closeFloatingIn: vi.fn(),
    floatingAddress: (id: string) => (id === 'peek-w1' ? 'https://peeked.test/' : undefined),
    floatingSandbox: (id: string) => (id === 'peek-w1' || id === 'm1' ? peekMark : undefined),
  };
  const dispatch = vi.fn((command: { t: string; nodeId?: string }) => {
    if (command.t === 'tab.sleep' && command.nodeId && pages[command.nodeId]?.reducerSleeps) live.delete(command.nodeId);
  });
  // Open windows, and the session of the page each one's Peek shows (if any).
  const windows = new Map([...Object.keys(peeking), ...Object.keys(growing)].map((id) => [id, { id }]));
  const peeks = {
    contents: (w: { id: string }) => (peeking[w.id] ? { isDestroyed: () => false, session: peeking[w.id], getURL: () => '' } : null),
    nodeOf: (w: { id: string }) => (peeking[w.id] ? `peek-${w.id}` : null),
    growingOf: (w: { id: string }) =>
      growing[w.id] ? { nodeId: `peek-${w.id}`, contents: { isDestroyed: () => false, session: growing[w.id], getURL: () => 'https://growing.test/' } } : null,
    close: vi.fn(),
  };
  const minis = { closeIn: vi.fn(() => minisHeld) };
  const self = Object.assign(Object.create(Browser.prototype) as object, {
    tabs,
    peeks,
    minis,
    store: { state, dispatch },
    windows,
    histories: { touch: vi.fn() },
    showPanes: vi.fn(),
    normalWindowForLinks: () => ({ id: 'w9' }),
    // Tabs using the camera or microphone (#650).
    options: { permissions: { isCapturing: (id: string) => capturing.includes(id) } },
  });
  const methods = Browser.prototype as unknown as { holdPages(s: object): void; reroutePages(s: object): void };
  (reroute ? methods.reroutePages : methods.holdPages).call(self, failing);
  return { live, tabs, dispatch, peeks, minis };
}

describe('holdPages (#331)', () => {
  it('a tab off screen: put to sleep through the store, as any tab', () => {
    const { live, dispatch, tabs } = browser({ n1: { session: failing, reducerSleeps: true } });
    expect(dispatch).toHaveBeenCalledWith({ t: 'tab.sleep', nodeId: 'n1' });
    expect(tabs.sleep).not.toHaveBeenCalled();
    expect(live.has('n1')).toBe(false);
  });

  it('a tab in a window closed but remembered (the store won’t put it to sleep): its page is closed all the same (Neon’s B1-r2)', () => {
    const { live, tabs } = browser({ n1: { session: failing, reducerSleeps: false } }, { windows: { w1: { id: 'w1' } }, nodes: {}, chords: {}, live: {} });
    expect(tabs.sleep).toHaveBeenCalledWith('n1');
    expect(live.has('n1')).toBe(false);
  });

  it('a page with no `live` entry yet: closed too', () => {
    const { live } = browser({ n1: { session: failing, reducerSleeps: false } });
    expect(live.has('n1')).toBe(false);
  });

  it('its floating pages close with what shows them: a Peek on that session closes, its mini windows close, then any page left (Neon’s SF1-r3)', () => {
    const { tabs, peeks, minis } = browser({}, undefined, { w1: failing, w2: other });
    expect(peeks.close).toHaveBeenCalledTimes(1);
    expect(peeks.close).toHaveBeenCalledWith({ id: 'w1' });
    expect(minis.closeIn).toHaveBeenCalledWith(failing);
    expect(tabs.closeFloatingIn).toHaveBeenCalledWith(failing);
  });

  it('a Peek on that session becomes a tab in its window, held like any (Carbon’s SF6): its address, never lost', () => {
    const { peeks, dispatch } = browser({}, undefined, { w1: failing, w2: other });
    expect(peeks.close).toHaveBeenCalledWith({ id: 'w1' });
    expect(dispatch).toHaveBeenCalledWith({ t: 'tab.open', windowId: 'w1', url: 'https://peeked.test/' });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('a popup’s page in Peek: its tab carries its mark, pending or marked, so it’s never a fresh page (#606, SF1; #613 r1)', () => {
    for (const mark of [{ state: 'pending' }, { state: 'marked', opaque: true }]) {
      peekMark = mark;
      try {
        const { dispatch } = browser({}, undefined, { w1: failing });
        expect(dispatch, JSON.stringify(mark)).toHaveBeenCalledWith({ t: 'tab.open', windowId: 'w1', url: 'https://peeked.test/', sandbox: mark });
      } finally {
        peekMark = undefined;
      }
    }
  });

  it('a mini window showing a popup’s page: its tab carries the mark too (#613 r1)', () => {
    peekMark = { state: 'marked', opaque: true };
    try {
      const state = { windows: { w2: { id: 'w2', activeChordId: 'c1', activeTab: {} } }, nodes: {}, chords: { c1: { id: 'c1' } }, live: {} };
      const { dispatch } = browser({}, state, {}, [{ nodeId: 'm1', chordId: 'c1', url: 'https://mini.test/' }]);
      expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ t: 'tab.open', url: 'https://mini.test/', sandbox: { state: 'marked', opaque: true } }));
    } finally {
      peekMark = undefined;
    }
  });

  it('a Peek growing into the frame (Open in Today) on that session: its address is held as a tab too, never lost (#461)', () => {
    const { peeks, dispatch, tabs } = browser({}, undefined, {}, [], { w1: failing, w2: other });
    // Its page closes with the session's floating pages; the growth ends without a tab of it (#455), so this is the one.
    expect(tabs.closeFloatingIn).toHaveBeenCalledWith(failing);
    expect(peeks.close).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ t: 'tab.open', windowId: 'w1', url: 'https://peeked.test/' });
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ t: 'tab.open', windowId: 'w2' }));
  });

  it('a mini window on that session: a tab in its chord’s window (Carbon’s SF6), opened after the tabs are held, so it isn’t put to sleep too', () => {
    const state = { windows: { w1: { id: 'w1', activeChordId: 'c2', activeTab: {} }, w2: { id: 'w2', activeChordId: 'c1', activeTab: {} } }, nodes: {}, chords: { c1: { id: 'c1' } }, live: {} };
    const { dispatch, tabs } = browser({ n1: { session: failing, reducerSleeps: true } }, state, { w1: other, w2: other }, [{ nodeId: 'm1', chordId: 'c1', url: 'https://mini.test/' }]);
    expect(dispatch).toHaveBeenLastCalledWith({ t: 'tab.open', windowId: 'w2', url: 'https://mini.test/' });
    expect(dispatch.mock.calls.findIndex(([c]) => c.t === 'tab.open')).toBeGreaterThan(dispatch.mock.calls.findIndex(([c]) => c.t === 'tab.sleep'));
    expect(tabs.sleep).not.toHaveBeenCalled();
  });

  it('a mini window whose chord no window shows: the window links open in shows that chord, then the tab', () => {
    const state = { windows: { w9: { id: 'w9', activeChordId: 'c2', activeTab: {} } }, nodes: {}, chords: { c1: { id: 'c1' } }, live: {} };
    const { dispatch } = browser({}, state, {}, [{ nodeId: 'm1', chordId: 'c1', url: 'https://mini.test/' }]);
    expect(dispatch.mock.calls.map(([c]) => c)).toEqual([
      { t: 'chord.activate', windowId: 'w9', chordId: 'c1' },
      { t: 'tab.open', windowId: 'w9', url: 'https://mini.test/' },
    ]);
  });

  it('another session’s tabs are left alone', () => {
    const { live } = browser({ n1: { session: failing, reducerSleeps: true }, n2: { session: other, reducerSleeps: true } });
    expect([...live]).toEqual(['n2']);
  });
});

describe('reroutePages (#525 r2)', () => {
  const reroute = { reroute: true };

  it('N3: a tab whose page has a load waiting at the gate keeps it: that load goes on the new route; the others close', () => {
    const { live, dispatch } = browser({ n1: { session: failing, reducerSleeps: true }, n2: { session: failing, reducerSleeps: true } }, undefined, {}, [], {}, { reroute: true, waiting: ['n1'] });
    expect([...live]).toEqual(['n1']);
    expect(dispatch).not.toHaveBeenCalledWith({ t: 'tab.sleep', nodeId: 'n1' });
    expect(dispatch).toHaveBeenCalledWith({ t: 'tab.sleep', nodeId: 'n2' });
  });

  it('SF2: a Peek on that session becomes a tab behind the one showing; nothing takes the focus', () => {
    const { dispatch } = browser({}, undefined, { w1: failing }, [], {}, reroute);
    expect(dispatch.mock.calls.map(([c]) => c)).toEqual([{ t: 'tab.open', windowId: 'w1', url: 'https://peeked.test/', background: true }]);
  });

  it('SF2: a mini window whose chord no window shows: a tab in its own chord, in the background; no window switches its chord', () => {
    const state = { windows: { w9: { id: 'w9', activeChordId: 'c2', activeTab: {} } }, nodes: {}, chords: { c1: { id: 'c1' } }, live: {} };
    const { dispatch } = browser({}, state, {}, [{ nodeId: 'm1', chordId: 'c1', url: 'https://mini.test/' }], {}, reroute);
    expect(dispatch.mock.calls.map(([c]) => c)).toEqual([{ t: 'tab.open', windowId: 'w9', url: 'https://mini.test/', background: true, chordId: 'c1' }]);
  });
});

describe('a tab kept awake on purpose, off screen (#525 r2, nit 3)', () => {
  // [what keeps it awake, its live entry]
  const table: [string, object][] = [
    ['playing sound', { audible: true }],
    ['an agent working there', { agent: { name: 'Codex', chordId: '', state: 'working' } }],
    ['picture in picture', { pip: true }],
    ['sharing its screen', { sharing: true }],
    ['shared', { shared: true }],
  ];
  for (const reroute of [false, true])
    for (const [what, entry] of table)
      it(`${reroute ? 'reroutePages' : 'holdPages'}: ${what}: its page is made again at once, never put to sleep`, () => {
        const state = { windows: {}, nodes: {}, chords: {}, live: { n1: entry } };
        const { live, dispatch, tabs } = browser({ n1: { session: failing, reducerSleeps: true } }, state, {}, [], {}, { reroute });
        expect(dispatch).not.toHaveBeenCalledWith({ t: 'tab.sleep', nodeId: 'n1' });
        expect(tabs.sleep).toHaveBeenCalledWith('n1');
        expect(tabs.ensure).toHaveBeenCalledWith('n1');
        expect(live.has('n1')).toBe(true);
        // The old page's sound, PiP and badge don't stay with the new page (#650): set back between the two, an agent's kept.
        const reset = { t: 'tab.live', nodeId: 'n1', live: { audible: false, pip: false, badge: null } };
        expect(dispatch).toHaveBeenCalledWith(reset);
        const order = (fn: { mock: { invocationCallOrder: number[] } }, at = 0) => fn.mock.invocationCallOrder[at]!;
        const resetAt = dispatch.mock.calls.findIndex(([c]) => c.t === 'tab.live');
        expect(order(tabs.sleep)).toBeLessThan(order(dispatch, resetAt));
        expect(order(dispatch, resetAt)).toBeLessThan(order(tabs.ensure));
      });

  for (const reroute of [false, true])
    it(`${reroute ? 'reroutePages' : 'holdPages'}: using the camera or microphone, as IdleKeeper counts it: made again at once (#650)`, () => {
      const state = { windows: {}, nodes: {}, chords: {}, live: { n1: { audible: false } } };
      const { dispatch, tabs } = browser({ n1: { session: failing, reducerSleeps: true } }, state, {}, [], {}, { reroute, capturing: ['n1'] });
      expect(dispatch).not.toHaveBeenCalledWith({ t: 'tab.sleep', nodeId: 'n1' });
      expect(tabs.ensure).toHaveBeenCalledWith('n1');
    });

  it('a tab with nothing keeping it awake still sleeps', () => {
    const state = { windows: {}, nodes: {}, chords: {}, live: { n1: { audible: false } } };
    const { dispatch, tabs } = browser({ n1: { session: failing, reducerSleeps: true } }, state);
    expect(dispatch).toHaveBeenCalledWith({ t: 'tab.sleep', nodeId: 'n1' });
    expect(tabs.ensure).not.toHaveBeenCalled();
  });
});

describe('MiniWindows.closeIn (Neon’s SF1-r3, Carbon’s SF6 on #331)', () => {
  it('a mini window whose first page hasn’t come yet (Carbon’s SF-R2-3): the address it’s going to, never an empty one', async () => {
    const { MiniWindows } = await import('../../src/main/mini-window');
    const mini = {
      nodeId: 'm1',
      target: 'c1',
      promoted: false,
      page: { webContents: { isDestroyed: () => false, session: failing, getURL: () => '' } },
      window: { close: vi.fn(), isDestroyed: () => false, contentView: { removeChildView: vi.fn() } },
      fadeAndClose: vi.fn(),
    };
    const self = Object.assign(Object.create(MiniWindows.prototype) as object, { open: new Map([['m1', mini]]), deps: { tabs: { floatingAddress: (id: string) => (id === 'm1' ? 'https://going.test/' : undefined) } } });
    const gone = (MiniWindows.prototype as unknown as { closeIn(s: object): unknown }).closeIn.call(self, failing);
    expect(gone).toEqual([{ nodeId: 'm1', chordId: 'c1', url: 'https://going.test/' }]);
  });

  it('each mini window whose page is in that session: its page out at once, the window fading away, and what it showed handed back; others stay', async () => {
    const { MiniWindows } = await import('../../src/main/mini-window');
    const mini = (nodeId: string, session: object) => ({
      nodeId,
      target: 'c1',
      promoted: false,
      page: { webContents: { isDestroyed: () => false, session, getURL: () => `https://${nodeId}.test/` } },
      window: { close: vi.fn(), isDestroyed: () => false, contentView: { removeChildView: vi.fn() } },
      fadeAndClose: vi.fn(),
    });
    const held = mini('m1', failing);
    const kept = mini('m2', other);
    const self = Object.assign(Object.create(MiniWindows.prototype) as object, { open: new Map([['m1', held], ['m2', kept]]), deps: { tabs: { floatingAddress: () => undefined } } });
    const gone = (MiniWindows.prototype as unknown as { closeIn(s: object): unknown }).closeIn.call(self, failing);
    expect(gone).toEqual([{ nodeId: 'm1', chordId: 'c1', url: 'https://m1.test/' }]);
    expect(held.window.contentView.removeChildView).toHaveBeenCalledWith(held.page);
    expect(held.fadeAndClose).toHaveBeenCalled();
    expect(kept.fadeAndClose).not.toHaveBeenCalled();
    expect(kept.window.close).not.toHaveBeenCalled();
  });
});

/**
 * #469 r1 (Fable's SF1, N1, N2): the real Peeks inside the real holdPages. A tab manager whose floating pages close as
 * closeFloatingIn says (gone from it at once; the page itself goes a moment later, as Electron's does).
 */
describe('holdPages with Peeks as they are (#461, #469)', () => {
  function world() {
    const page = (id: string, ses: object) => ({
      id,
      session: ses,
      isDestroyed: () => false,
      isLoading: () => false,
      getURL: () => `https://${id}.test/`,
      getTitle: () => id,
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    });
    const floating = new Map<string, { webContents: ReturnType<typeof page> }>();
    const tabs = {
      *entries() {},
      get: () => undefined,
      sleep: vi.fn(),
      floatingAddress: (id: string) => (floating.has(id) ? `https://${id}.test/` : undefined),
      floatingSandbox: () => undefined,
      getFloating: (id: string) => floating.get(id),
      adopt: vi.fn((id: string) => {
        const view = floating.get(id);
        floating.delete(id);
        return view;
      }),
      closeFloating: vi.fn((id: string) => void floating.delete(id)),
      closeFloatingIn: vi.fn((ses: object) => {
        for (const [id, view] of [...floating]) if (view.webContents.session === ses) floating.delete(id);
      }),
    };
    const dispatch = vi.fn();
    const peeks = new Peeks({ state: vi.fn(), dispatch, tabs, sessionFor: vi.fn(), animates: () => true, adopted: vi.fn(), changed: vi.fn() } as never);
    let end: () => void = () => undefined;
    const w = { id: 'w1', peekContents: null as unknown, closePeek: vi.fn(), growPeekToFrame: (_a: boolean, done: () => void) => void (end = done) };
    /** A Peek of `id`'s page in the window, open. */
    const openPeek = (id: string, ses: object) => {
      const view = { webContents: page(id, ses) };
      floating.set(id, view);
      (peeks as unknown as { open: Map<string, object> }).open.set('w1', { nodeId: id, chordId: 'c1' });
      w.peekContents = view.webContents;
    };
    const self = Object.assign(Object.create(Browser.prototype) as object, {
      tabs,
      peeks,
      minis: { closeIn: () => [] },
      store: { state: { windows: {}, nodes: {}, chords: {}, live: {} }, dispatch },
      windows: new Map([['w1', w]]),
      histories: { touch: vi.fn() },
      showPanes: vi.fn(),
      normalWindowForLinks: () => ({ id: 'w9' }),
    });
    const hold = (ses: object) => (Browser.prototype as unknown as { holdPages(s: object): void }).holdPages.call(self, ses);
    const opened = () => dispatch.mock.calls.map(([c]) => c as { t: string; url?: string }).filter((c) => c.t === 'tab.open');
    const adopted = () => dispatch.mock.calls.map(([c]) => c as { t: string }).filter((c) => c.t === 'tab.adopt');
    return { peeks, w, openPeek, hold, opened, adopted, end: () => end(), tabs };
  }

  it('SF1: the proxy fails while the page grows: one held tab at its address; the growth then ends with no tab of it', () => {
    const { peeks, w, openPeek, hold, opened, adopted, end } = world();
    openPeek('grow', failing);
    peeks.expand(w as never);
    hold(failing);
    expect(opened()).toEqual([{ t: 'tab.open', windowId: 'w1', url: 'https://grow.test/' }]);
    end();
    expect(adopted()).toEqual([]);
    expect(opened()).toHaveLength(1);
  });

  it('SF1, the other order: the growth ends first (a tab of it), then the proxy fails: nothing held twice', () => {
    const { peeks, w, openPeek, hold, opened, adopted, end } = world();
    openPeek('grow', failing);
    peeks.expand(w as never);
    end();
    expect(adopted()).toHaveLength(1);
    hold(failing);
    expect(opened()).toEqual([]);
  });

  it('N1: failing, taken, failing again within one growth: held once, never twice', () => {
    const { peeks, w, openPeek, hold, opened } = world();
    openPeek('grow', failing);
    peeks.expand(w as never);
    hold(failing);
    // Its page is out of the tab manager now, though the window still shows it until the growth ends.
    hold(failing);
    expect(opened()).toHaveLength(1);
  });

  it('N2: a Peek open while the last one still grows, both on the failing session: both addresses held', () => {
    const { peeks, w, openPeek, hold, opened } = world();
    openPeek('grow', failing);
    peeks.expand(w as never);
    openPeek('next', failing);
    hold(failing);
    expect(opened().map((c) => c.url).sort()).toEqual(['https://grow.test/', 'https://next.test/']);
  });
});


/** openFlaggedAsTab on a Browser with one Peek (w1) or one mini window showing the flagged page, marked `mark`. */
function flag(where: 'peek' | 'mini' | 'popup' | 'popup of a Peek' | 'popup of a mini window' | 'popup of a tab that’s gone' | 'none', mark?: object, order: string[] = []) {
  const dispatch = vi.fn();
  const page = { id: 'page' };
  const mini = { window: { close: () => void order.push('mini window closed') } };
  fromWebContents.mockReturnValue({ destroy: () => void order.push('its window destroyed'), close: () => void order.push('its window asked') });
  const self = Object.assign(Object.create(Browser.prototype) as object, {
    tabs: { floatingSandbox: (id: string) => (id === 'f1' ? mark : undefined), get: () => undefined },
    peeks: { windowOf: (id: string) => (/eek/.test(where) && id === 'f1' ? 'w1' : undefined), close: () => void order.push('Peek closed') },
    minis: { forContents: (c: object) => (where === 'mini' && c === page ? mini : undefined), has: () => where === 'popup of a mini window' },
    // A mini window's page goes whatever it says (#144): let go of before its window is asked to close.
    leaveGuard: { letGo: (c: object) => void order.push(c === page ? 'its page let go' : 'another let go') },
    windows: new Map([['w1', { id: 'w1', window: { focus: vi.fn() } }]]),
    store: { state: { windows: {}, nodes: {} }, dispatch },
    normalWindowForLinks: () => (order.push('a window for it'), { id: 'w1', window: { isMinimized: () => true, restore: () => void order.push('restored'), focus: () => void order.push('brought forward') } }),
    popupOpener: new Map(where.startsWith('popup') ? [[page, 'f1']] : []),
    windowShowing: () => (where === 'popup' ? 'w1' : undefined),
  });
  order.push(String((Browser.prototype as unknown as { openFlaggedAsTab(c: object, n: string, u: string): boolean }).openFlaggedAsTab.call(self, page, 'f1', 'https://flagged.test/')));
  return dispatch.mock.calls.map(([c]) => c);
}

const flagged = (where: 'peek' | 'mini' | 'popup' | 'popup of a Peek' | 'popup of a mini window' | 'popup of a tab that’s gone' | 'none', order: string[]) => flag(where, undefined, order).length;

describe('Safe Browsing flags a popup’s page in Peek or a mini window (#606, SF2; #613 r1)', () => {
  it.each(['peek', 'mini'] as const)('%s: its tab keeps the mark, pending or marked; none, none', (where) => {
    for (const mark of [{ state: 'pending' }, { state: 'marked', opaque: true }, undefined]) {
      expect(flag(where, mark), JSON.stringify(mark)).toEqual([{ t: 'tab.open', windowId: 'w1', url: 'https://flagged.test/', ...(mark ? { sandbox: mark } : {}) }]);
    }
  });
});

describe('a page that’s no tab’s, flagged: what closes with it', () => {
  const closes = (where: 'peek' | 'mini' | 'popup' | 'popup of a Peek' | 'popup of a mini window' | 'popup of a tab that’s gone' | 'none') => {
    const order: string[] = [];
    return { opened: flagged(where, order), order };
  };
  it('a popup: its window, whatever its page says; a mini window, once there’s a window to go to, which comes forward', () => {
    expect(closes('popup')).toEqual({ opened: 1, order: ['its window destroyed', 'true'] });
    // A Peek's: in its window, and the Peek isn't the one that's closed for it.
    expect(closes('popup of a Peek')).toEqual({ opened: 1, order: ['its window destroyed', 'true'] });
    // Its tab is gone, and it may be a private window's: never in another.
    expect(closes('popup of a tab that’s gone')).toEqual({ opened: 0, order: ['its window destroyed', 'true'] });
    expect(closes('popup of a mini window')).toEqual({ opened: 1, order: ['a window for it', 'its window destroyed', 'restored', 'brought forward', 'true'] });
    expect(closes('mini')).toEqual({ opened: 1, order: ['its page let go', 'a window for it', 'mini window closed', 'restored', 'brought forward', 'true'] });
  });
  it('none of those (a tab’s page on its way out, or Peek’s on its way to being one): never the window it was in', () => {
    expect(closes('none')).toEqual({ opened: 0, order: ['false'] });
  });
});

describe('what the warnings ask of Chord', () => {
  const self = Object.assign(Object.create(Browser.prototype) as object, {
    store: { state: { nodes: {}, chords: { c1: { id: 'c1', profileId: 'default' }, p1: { id: 'p1', profileId: 'private-1' } }, live: {} }, dispatch: vi.fn() },
    options: { profileSession: (id: string) => `session of ${id}` },
    tabs: { get: (id: string) => (id === 'n1' ? { webContents: 'its page' } : undefined) },
  });
  const ask = () => (Browser.prototype as unknown as { warnings(): { sessionOf(id: string): unknown; madeBy: unknown; pageOf(f: unknown): unknown; isTab(c: unknown, id: string): boolean } }).warnings.call(self);

  it('a tab’s session is its chord’s: a private window’s Visit anyway stays there', async () => {
    const { setNode } = await import('@chord/core');
    const { state } = (self as unknown as { store: { state: never } }).store;
    for (const [id, chordId] of [['n1', 'c1'], ['n2', 'p1']]) setNode(state, { kind: 'tab', id, chordId, section: 'today', parentId: null, rank: id, url: 'https://a.test/' } as never);
    expect(['n1', 'n2', 'n3'].map((id) => ask().sessionOf(id))).toEqual(['session of default', 'session of private-1', null]);
  });

  it('a tab’s page is the one it has', () => {
    expect([ask().isTab('its page', 'n1'), ask().isTab('another', 'n1'), ask().isTab('its page', 'n2')]).toEqual([true, false, false]);
  });

  it('whose page made one, and whose frame sent it somewhere', async () => {
    const { madeBy } = await import('../../src/main/tabs');
    fromFrame.mockImplementation((frame) => `page of ${frame}`);
    expect([ask().madeBy, ask().pageOf('a frame')]).toEqual([madeBy, 'page of a frame']);
  });

  it('Peek’s page, grown into a tab: a warning that came meanwhile is heard of', () => {
    const order: string[] = [];
    const peek = Object.assign(Object.create(Browser.prototype) as object, {
      extensions: { tabCreated: () => order.push('extensions') },
      readers: { detect: () => order.push('reader') },
      adoptedAsking: () => order.push('asking'),
      safeBrowsing: { adopted: (c: string) => order.push(`warning for ${c}`) },
    });
    (Browser.prototype as unknown as { pageAdopted(c: string, id: string): void }).pageAdopted.call(peek, 'page', 'n1');
    expect(order).toEqual(['extensions', 'reader', 'asking', 'warning for page']);
  });
});

describe('Safe Browsing’s warning in a tab', () => {
  const THREAT = { kind: 'phishing', url: 'https://bad.test/', frameUrl: null };
  const NAV = { entries: [{ url: 'https://older.test/', title: 'Older' }, { url: 'https://before.test/', title: 'Before' }], index: 1 };
  async function warned(nav: typeof NAV | null, { shown = true } = {}) {
    const { emptyState, setNode } = await import('@chord/core');
    const { Store } = await import('../../src/main/store');
    const state = emptyState();
    state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: shown ? 'n1' : 'n2' }, sidebar: 'docked', sidebarWidth: 248, bounds: null } as never;
    state.chords['c1'] = { id: 'c1', profileId: 'default', name: '', icon: '', rank: 'a0', createdAt: 0 } as never;
    for (const id of ['n1', 'n2']) setNode(state, { kind: 'tab', id, chordId: 'c1', section: 'today', parentId: null, rank: id, url: 'https://bad.test/', title: 'Bad', pinnedUrl: null, customTitle: null, favicon: 'data:,bad', lastActiveAt: 0, createdAt: 0 } as never);
    state.live['n1'] = { agent: { tone: 'working' }, loading: true, audible: true, crashed: true } as never;
    const store = new Store(state);
    const order: string[] = [];
    const page = { id: 'new', isDestroyed: () => false };
    const self = Object.assign(Object.create(Browser.prototype) as object, {
      store,
      tabs: { warned: vi.fn((id: string, n: unknown) => order.push(`closed ${id}, ${n === nav}, warned ${Boolean(store.state.live['n1']?.threat)}`)), get: () => ({ webContents: page }) },
      histories: { touch: vi.fn() },
      windows: new Map([['w1', { id: 'w1' }]]),
      showPanes: () => order.push('panes'),
      syncPopovers: () => undefined,
      syncParking: vi.fn(),
      safeBrowsing: { back: vi.fn(() => order.push('back')), proceed: vi.fn(() => order.push('proceed')) },
      userNavigates: vi.fn(),
      windowFor: () => ({ id: 'w1' }),
    });
    const call = (name: string, ...args: unknown[]) => (Browser.prototype as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!.call(self, ...args);
    call('warnOf', 'n1', THREAT, nav);
    const { nodeOf } = await import('@chord/core');
    return { self, store, order, call, page, node: () => nodeOf(store.state, 'n1') as { url: string; title: string; favicon: string | null } };
  }

  it('up before its page is closed; nothing else the tab said of that page stays; it goes by the page before it', async () => {
    const t = await warned(NAV);
    expect(t.order).toEqual(['closed n1, true, warned true', 'panes']);
    expect(t.store.state.live['n1']).toMatchObject({ threat: THREAT, loading: false, audible: false, crashed: false, canGoBack: true, canGoForward: false, agent: { tone: 'working' } });
    expect(t.node()).toMatchObject({ url: 'https://before.test/', title: 'Before', favicon: null });
    expect((t.self as unknown as { histories: { touch: unknown } }).histories.touch).toHaveBeenCalledWith('n1', true);
    expect((t.self as unknown as { syncParking: unknown }).syncParking).toHaveBeenCalledOnce();
  });

  it('with none before it, by its own address; off screen, nothing is drawn', async () => {
    const t = await warned(null, { shown: false });
    expect(t.order).toEqual(['closed n1, true, warned true']);
    expect(t.store.state.live['n1']).toMatchObject({ threat: THREAT, canGoBack: false });
    expect(t.node()).toMatchObject({ url: 'https://bad.test/', title: 'bad.test' });
  });

  it('Back, anywhere, is Back to safety if there’s a page before it', async () => {
    for (const nav of [NAV, null]) {
      const t = await warned(nav);
      t.order.length = 0;
      t.call('backToSafety', { id: 'w1' });
      expect(t.order).toEqual(nav ? ['back'] : []);
    }
  });

  it('Back’s keys and the app menu’s do it too; a page opened over it is drawn', async () => {
    const t = await warned(NAV);
    t.order.length = 0;
    Object.assign(t.self, { peeks: { contents: () => undefined }, pageIn: () => undefined, readers: { pageOf: () => undefined } });
    t.call('runAction', 'nav.back', { id: 'w1', activeTabContents: null, focusSource: () => 'page' });
    expect(t.order).toEqual(['back']);
    t.order.length = 0;
    (t.self as unknown as { tabs: object }).tabs = { openOver: (id: string, url: string) => t.order.push(`${id} ${url}`) };
    t.call('runEffects', [{ e: 'view.openOver', nodeId: 'n1', url: 'https://next.test/' }]);
    expect(t.order).toEqual(['n1 https://next.test/', 'panes']);
  });

  it('its buttons, only for a tab that window shows; the tab is yours from then, with its new page', async () => {
    const t = await warned(NAV);
    t.order.length = 0;
    t.call('safeBrowsingAction', {}, 'n2', 'back');
    expect(t.order).toEqual([]);
    t.call('safeBrowsingAction', {}, 'n1', 'proceed');
    expect(t.order).toEqual(['proceed']);
    expect((t.self as unknown as { userNavigates: unknown }).userNavigates).toHaveBeenCalledWith(t.page, { url: 'https://bad.test/' });
    t.call('safeBrowsingAction', {}, 'n1', 'back');
    expect((t.self as unknown as { userNavigates: unknown }).userNavigates).toHaveBeenLastCalledWith(t.page, 'stay');
  });

  it('woken: the warning goes and the tab is drawn again', async () => {
    const t = await warned(NAV);
    t.order.length = 0;
    t.call('wakeFromWarning', 'n1');
    expect(t.store.state.live['n1']).toMatchObject({ threat: null, loading: true });
    expect(t.order).toEqual(['panes']);
  });

  it('an address you open over it: the warning goes, and a page is made for it', async () => {
    const t = await warned(NAV);
    const effects: unknown[] = [];
    t.store.subscribe((change) => void effects.push(...change.effects));
    t.store.dispatch({ t: 'tab.navigate', nodeId: 'n1', url: 'https://next.test/' } as never);
    expect(t.store.state.live['n1']).toMatchObject({ threat: null, loading: true, canGoBack: false });
    expect(effects).toEqual([{ e: 'view.openOver', nodeId: 'n1', url: 'https://next.test/' }]);
  });
});

describe('reader view’s links in a sandboxed popup’s tab (#613 r1, Fable’s S2)', () => {
  /** followFromReader on a pinned tab (marked or not) whose reader view's link to another site is followed so. */
  async function follow(sandbox: object | undefined, target: 'here' | 'tab' | 'background') {
    const { emptyState, setNode } = await import('@chord/core');
    const state = emptyState();
    setNode(state, { kind: 'tab', id: 'pin', chordId: 'c1', section: 'pinned', parentId: null, rank: 'a0', url: 'https://a.test/', title: '', pinnedUrl: null, customTitle: null, favicon: null, lastActiveAt: 0, createdAt: 0, ...(sandbox ? { sandbox } : {}) } as never);
    const dispatch = vi.fn();
    const peeks = { show: vi.fn() };
    const self = Object.assign(Object.create(Browser.prototype) as object, {
      store: { state, dispatch },
      windows: new Map([['w1', { id: 'w1' }]]),
      windowShowing: () => 'w1',
      peeks,
      tabs: { get: () => undefined },
    });
    (Browser.prototype as unknown as { followFromReader(n: string, u: string, t: string): void }).followFromReader.call(self, 'pin', 'https://other.test/', target);
    return { commands: dispatch.mock.calls.map(([c]) => c), peeked: peeks.show.mock.calls.length };
  }

  it.each(['here', 'tab', 'background'] as const)('followed %s: in the tab itself, never a fresh Peek or tab', async (target) => {
    expect(await follow({ state: 'marked', opaque: true }, target)).toEqual({ commands: [{ t: 'tab.navigate', nodeId: 'pin', url: 'https://other.test/' }], peeked: 0 });
  });

  it('a tab with no mark: as before (Peek for a pinned tab’s link to another site; a tab behind when asked)', async () => {
    expect((await follow(undefined, 'here')).peeked).toBe(1);
    expect((await follow(undefined, 'background')).commands).toEqual([{ t: 'tab.open', windowId: 'w1', url: 'https://other.test/', background: true }]);
  });
});
