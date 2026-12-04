/**
 * #300 and #299 (Opus's round 1 of #292): the navigations that went around the session's gate, and a gate whose wait
 * rejects.
 * - #300: a mini window's Back, Forward and Reload go through the tab manager's (tabs.go, tabs.reload: a load waiting
 *   for its session is dropped first, and they wait for it).
 * - #299: a wait that rejects is over, never a page left blank; asked again, a source that keeps answering the same
 *   rejected wait doesn't spin.
 */
import { emptyState, setNode } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';

// Electron as far as these modules touch it at load: anything answers itself.
vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});

const { MiniWindows } = await import('../../src/main/mini-window');
const { Peeks } = await import('../../src/main/peek');
const { setFirstLoadPending } = await import('../../src/main/agents/pickers');

describe('a mini window’s Back, Forward and Reload (#300)', () => {
  it.each<[string, string, unknown[]]>([
    // Yours (GHSA-282j: a load you asked for, the one that may clear a tripped tab).
    ['nav.back', 'go', ['back', true]],
    ['nav.forward', 'go', ['forward', true]],
    ['nav.reload', 'reload', [{ yours: true }]],
    ['nav.hardReload', 'reload', [{ ignoreCache: true, yours: true }]],
  ])('%s through tabs.%s, never the page’s own', (action, method, args) => {
    const history = { canGoBack: () => true, canGoForward: () => true, goBack: vi.fn(), goForward: vi.fn() };
    const page = { isDestroyed: () => false, navigationHistory: history, reload: vi.fn(), reloadIgnoringCache: vi.fn() };
    const tabs = { go: vi.fn(), reload: vi.fn() };
    const self = Object.assign(Object.create(MiniWindows.prototype) as object, { forContents: () => ({ page: { webContents: page } }), deps: { tabs } });
    expect((MiniWindows.prototype as unknown as { run(a: string, c: unknown): boolean }).run.call(self, action, page)).toBe(true);
    expect((tabs as Record<string, ReturnType<typeof vi.fn>>)[method]).toHaveBeenCalledWith(page, ...args);
    expect(history.goBack).not.toHaveBeenCalled();
    expect(history.goForward).not.toHaveBeenCalled();
    expect(page.reload).not.toHaveBeenCalled();
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled();
  });
});

describe('a mini window fading out after Open in (Neon’s NN1 on #323)', () => {
  it('its keys no longer act on the page, which is a tab now', () => {
    const page = { isDestroyed: () => false, navigationHistory: {}, reload: vi.fn() };
    const tabs = { go: vi.fn(), reload: vi.fn() };
    const self = Object.assign(Object.create(MiniWindows.prototype) as object, { forContents: () => ({ promoted: true, page: { webContents: page }, window: { close: vi.fn() } }), deps: { tabs } });
    expect((MiniWindows.prototype as unknown as { run(a: string, c: unknown): boolean }).run.call(self, 'nav.back', page)).toBe(false);
    expect(tabs.go).not.toHaveBeenCalled();
  });
});

describe('Peek’s Open in Today when its page is gone by the end (#455)', () => {
  it('no tab is made; its floating page is let go, and the window hears of it', () => {
    const dispatch = vi.fn();
    const changed = vi.fn();
    const tabs = { adopt: vi.fn(() => undefined), floatingAddress: vi.fn(() => null), floatingSandbox: vi.fn(), closeFloating: vi.fn() };
    const peeks = new Peeks({ state: vi.fn(), dispatch, tabs, sessionFor: vi.fn(), animates: () => false, adopted: vi.fn(), changed } as never);
    (peeks as unknown as { open: Map<string, object> }).open.set('w1', { nodeId: 'p1', chordId: 'c1' });
    const closePeek = vi.fn();
    peeks.expand({ id: 'w1', growPeekToFrame: (_a: boolean, done: () => void) => done(), closePeek } as never);
    expect(closePeek).toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(tabs.closeFloating).toHaveBeenCalledWith('p1');
    expect(changed).toHaveBeenCalled();
  });
});

describe('Peek’s Open in Today when its window closes while the page grows (#456, Fable’s should-fix)', () => {
  it('its floating page is let go with the window, never left running', () => {
    const tabs = { adopt: vi.fn(), floatingAddress: vi.fn(), floatingSandbox: vi.fn(), closeFloating: vi.fn() };
    const peeks = new Peeks({ state: vi.fn(), dispatch: vi.fn(), tabs, sessionFor: vi.fn(), animates: () => true, adopted: vi.fn(), changed: vi.fn() } as never);
    (peeks as unknown as { open: Map<string, object> }).open.set('w1', { nodeId: 'p1', chordId: 'c1' });
    // The growth never ends: the window went first.
    peeks.expand({ id: 'w1', growPeekToFrame: () => undefined, closePeek: vi.fn() } as never);
    expect(tabs.closeFloating).not.toHaveBeenCalled();
    peeks.forget('w1');
    expect(tabs.closeFloating).toHaveBeenCalledWith('p1');
    // Once: forgetting it again closes nothing more.
    peeks.forget('w1');
    expect(tabs.closeFloating).toHaveBeenCalledTimes(1);
  });

  it('a growth that ends leaves nothing for the window to close', () => {
    const tabs = { adopt: vi.fn(() => undefined), floatingAddress: vi.fn(), floatingSandbox: vi.fn(), closeFloating: vi.fn() };
    const peeks = new Peeks({ state: vi.fn(), dispatch: vi.fn(), tabs, sessionFor: vi.fn(), animates: () => true, adopted: vi.fn(), changed: vi.fn() } as never);
    (peeks as unknown as { open: Map<string, object> }).open.set('w1', { nodeId: 'p1', chordId: 'c1' });
    peeks.expand({ id: 'w1', growPeekToFrame: (_a: boolean, done: () => void) => done(), closePeek: vi.fn() } as never);
    peeks.forget('w1');
    expect(tabs.closeFloating).toHaveBeenCalledTimes(1);
  });
});

describe('Peek’s page while Open in Today grows it (#461)', () => {
  it('growingOf answers its id and page until the growth ends, for holdPages; contents() and nodeOf() don’t (it isn’t open)', () => {
    const page = { id: 'page', isDestroyed: () => false };
    // The tab manager's floating page (its view), as long as it keeps it.
    const tabs = { adopt: vi.fn(() => undefined), floatingAddress: vi.fn(), floatingSandbox: vi.fn(), closeFloating: vi.fn(), getFloating: vi.fn(() => ({ webContents: page })) };
    const peeks = new Peeks({ state: vi.fn(), dispatch: vi.fn(), tabs, sessionFor: vi.fn(), animates: () => true, adopted: vi.fn(), changed: vi.fn() } as never);
    (peeks as unknown as { open: Map<string, object> }).open.set('w1', { nodeId: 'p1', chordId: 'c1' });
    let done: () => void = () => undefined;
    const w = { id: 'w1', peekContents: page, growPeekToFrame: (_a: boolean, end: () => void) => void (done = end), closePeek: vi.fn() };
    peeks.expand(w as never);
    expect(peeks.growingOf(w as never)).toEqual({ nodeId: 'p1', contents: page });
    expect(peeks.contents(w as never)).toBeNull();
    expect(peeks.nodeOf(w as never)).toBeNull();
    done();
    expect(peeks.growingOf(w as never)).toBeNull();
  });
});

describe('a link opened in Peek while Open in Today grows the last one (#460)', () => {
  /** A window that records what's done to its Peek, and a Peeks whose opener is a pinned tab in chord c1. */
  function setup() {
    const state = emptyState();
    state.chords = { c1: { id: 'c1', profileId: 'default', name: 'c1', icon: '✦', theme: { stops: [], grain: 0, appearance: 'auto' }, rank: 'a', createdAt: 0 } } as never;
    setNode(state, { kind: 'tab', id: 'pin', chordId: 'c1', section: 'pinned', parentId: null, rank: 'a0', url: 'https://a.test/', title: '', pinnedUrl: null, customTitle: null, favicon: null, lastActiveAt: 0, createdAt: 0 } as never);
    const shown: string[] = [];
    let done: (() => void) | null = null;
    const contents = () => ({ on: vi.fn(), getURL: () => '', getTitle: () => '', isDestroyed: () => false, isLoading: () => false, navigationHistory: { canGoBack: () => false, canGoForward: () => false } });
    const page = () => ({ webContents: contents(), getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }) });
    // The pinned tab's page: the window's front tab until a page is kept in its place.
    const pinned = page();
    const tabs = { adopt: vi.fn((): unknown => undefined), floatingAddress: vi.fn(), floatingSandbox: vi.fn(), closeFloating: vi.fn(), createFloating: vi.fn(page), get: vi.fn((id: string) => (id === 'pin' ? pinned : undefined)) };
    const dispatch = vi.fn((c: { t: string; url?: string; background?: boolean }) => shown.push(c.t === 'tab.open' ? `tab ${c.url}${c.background ? ' behind' : ''}` : c.t));
    const peeks = new Peeks({ state: () => state, dispatch, tabs, sessionFor: vi.fn(), animates: () => true, adopted: vi.fn(), changed: vi.fn() } as never);
    const w = {
      id: 'w1',
      activeTabContents: pinned.webContents as unknown,
      openPeek: vi.fn((_view: unknown, info: { url: string }) => shown.push(`open ${info.url}`)),
      closePeek: vi.fn(() => shown.push('close')),
      growPeekToFrame: (_animate: boolean, end: () => void) => void (done = end),
    };
    /** The growth's page is kept as a tab when it ends: the window's front tab from then. */
    const keeps = () => tabs.adopt.mockImplementation(() => {
      const kept = page();
      w.activeTabContents = kept.webContents;
      return kept;
    });
    return { peeks, w: w as never, rawW: w, shown, end: () => done?.(), tabs, keeps };
  }

  it('it opens once the growth ends: the card on screen is the new one, and the one Peeks has open (no ghost)', () => {
    const { peeks, w, shown, end } = setup();
    peeks.show(w, 'pin', 'https://first.test/', null);
    peeks.expand(w);
    // Mid-growth, another link: nothing opens over the page growing into the frame.
    peeks.show(w, 'pin', 'https://second.test/', null);
    expect(shown).toEqual(['open https://first.test/']);
    // The growth ends (its page let go: closed mid-growth, #455): the old card closes, then the new one opens.
    end();
    expect(shown).toEqual(['open https://first.test/', 'close', 'open https://second.test/']);
    expect(peeks.isOpen(w)).toBe(true);
  });

  it('the last of several links opened meanwhile is the one that opens; the window closing drops it', () => {
    const { peeks, w, shown, end } = setup();
    peeks.show(w, 'pin', 'https://first.test/', null);
    peeks.expand(w);
    peeks.show(w, 'pin', 'https://second.test/', null);
    peeks.show(w, 'pin', 'https://third.test/', null);
    end();
    expect(shown.at(-1)).toBe('open https://third.test/');
    expect(shown.filter((s) => s.startsWith('open'))).toHaveLength(2);

    const again = setup();
    again.peeks.show(again.w, 'pin', 'https://first.test/', null);
    again.peeks.expand(again.w);
    again.peeks.show(again.w, 'pin', 'https://second.test/', null);
    again.peeks.forget('w1');
    again.end();
    expect(again.shown.filter((s) => s.startsWith('open'))).toEqual(['open https://first.test/']);
  });

  it('the growth ends as it usually does, its page kept as the front tab: the link opens as a tab behind it, never a card over it (#470 r1, S1, N2)', () => {
    const { peeks, w, shown, end, keeps } = setup();
    keeps();
    peeks.show(w, 'pin', 'https://first.test/', null);
    peeks.expand(w);
    peeks.show(w, 'pin', 'https://second.test/', null);
    end();
    // The kept tab first, then the link behind it; no second card.
    expect(shown).toEqual(['open https://first.test/', 'close', 'tab.adopt', 'tab https://second.test/ behind']);
    expect(peeks.isOpen(w)).toBe(false);
  });

  it('let go with the pinned tab no longer in front (another tab chosen meanwhile): a tab behind, not a card', () => {
    const { peeks, w, rawW, shown, end } = setup();
    peeks.show(w, 'pin', 'https://first.test/', null);
    peeks.expand(w);
    peeks.show(w, 'pin', 'https://second.test/', null);
    rawW.activeTabContents = { other: true };
    end();
    expect(shown.at(-1)).toBe('tab https://second.test/ behind');
    expect(peeks.isOpen(w)).toBe(false);
  });

  it('a growth whose end throws: its waiting link is dropped, never opened at the end of the next Open in Today (#470 r1, N1)', () => {
    const { peeks, w, rawW, shown, end } = setup();
    peeks.show(w, 'pin', 'https://first.test/', null);
    peeks.expand(w);
    peeks.show(w, 'pin', 'https://second.test/', null);
    rawW.closePeek.mockImplementationOnce(() => {
      throw new Error('closing failed');
    });
    expect(() => end()).toThrow('closing failed');
    // The next Open in Today, with no link asked for meanwhile: nothing opens at its end.
    peeks.show(w, 'pin', 'https://third.test/', null);
    peeks.expand(w);
    end();
    expect(shown.filter((s) => s.includes('second'))).toEqual([]);
  });
});

describe('Peek’s Open in Today while its page waits for the session (Neon’s NSF2 on #323)', () => {
  it('the tab gets the address it’s on its way to, and shows loading', () => {
    const contents = { isDestroyed: () => false, isLoading: () => false, getURL: () => '', getTitle: () => '', navigationHistory: { canGoBack: () => false, canGoForward: () => false } };
    setFirstLoadPending(contents as never, true);
    const dispatch = vi.fn();
    const tabs = { adopt: vi.fn(() => ({ webContents: contents })), floatingAddress: vi.fn(() => 'https://peeked.test/'), floatingSandbox: vi.fn() };
    const peeks = new Peeks({ state: vi.fn(), dispatch, tabs, sessionFor: vi.fn(), animates: () => false, adopted: vi.fn(), changed: vi.fn() } as never);
    (peeks as unknown as { open: Map<string, object> }).open.set('w1', { nodeId: 'p1', chordId: 'c1' });
    peeks.expand({ id: 'w1', growPeekToFrame: (_a: boolean, done: () => void) => done(), closePeek: vi.fn() } as never);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ t: 'tab.adopt', nodeId: 'p1', url: 'https://peeked.test/', live: expect.objectContaining({ loading: true }) }));
  });
});

