/**
 * #606 (rows from #613 r2): what Browser does with a sandboxed popup's page outside a tab. A mini window's page moving
 * to a chord (promoteMini) carries its mark; the page menu's scriptless-frame open refuses in an agent's tab and in a
 * mini window, and in Peek keeps Peek when asked behind (said with Show); reader view's menu opens no fresh page.
 */
import { emptyState, setNode } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});

const { Browser } = await import('../../src/main/browser');

type Call = (this: object, ...args: unknown[]) => void;
const call = (self: object, name: string, ...args: unknown[]) => (Browser.prototype as unknown as Record<string, Call>)[name]!.call(self, ...args);

/** A state with one tab `t1` (marked or not) in chord c1. */
function stateWith(sandbox?: object) {
  const state = emptyState();
  state.chords = { c1: { id: 'c1', profileId: 'default', name: 'c1', icon: '✦', theme: { stops: [], grain: 0, appearance: 'auto' }, rank: 'a', createdAt: 0 } } as never;
  setNode(state, { kind: 'tab', id: 't1', chordId: 'c1', section: 'today', parentId: null, rank: 'a0', url: 'https://a.test/', title: '', pinnedUrl: null, customTitle: null, favicon: null, lastActiveAt: 0, createdAt: 0, ...(sandbox ? { sandbox } : {}) } as never);
  return state;
}

function browser({ sandbox, agent = false, mini = false, peek = false, mark, asking = false }: { sandbox?: object; agent?: boolean; mini?: boolean; peek?: boolean; mark?: object; asking?: boolean } = {}) {
  const state = stateWith(sandbox);
  const dispatch = vi.fn();
  const toasts: { message: string; action?: unknown }[] = [];
  const w1 = { id: 'w1', isPrivate: false, toast: (t: { message: string }) => void toasts.push(t), window: { isMinimized: () => false, restore: vi.fn(), focus: vi.fn() } };
  const peeks = { windowOf: () => (peek ? 'w1' : undefined), chordOf: () => (peek ? 'c1' : undefined), close: vi.fn() };
  const session = { id: 'default' };
  const self = Object.assign(Object.create(Browser.prototype) as object, {
    store: { state, dispatch },
    windows: new Map([['w1', w1]]),
    windowShowing: () => 'w1',
    lastNormalWindow: () => w1,
    normalWindowForLinks: () => w1,
    isAgentNode: () => agent,
    minis: { has: () => mini },
    peeks,
    options: { profileSession: () => session },
    pageDialogs: { current: () => (asking ? { id: 1 } : null) },
    askingTabs: new WeakMap(),
    tabs: { nodeFor: () => 'm1', floatingAddress: () => 'https://mini.test/', floatingSandbox: () => mark, adopt: vi.fn(() => ({})), closeFloating: vi.fn() },
    extensions: { tabCreated: vi.fn() },
    safeBrowsing: { adopted: vi.fn() },
      readers: { detect: vi.fn() },
    routeOffer: () => null,
  });
  return { self, dispatch, toasts, peeks, session, state };
}
const opened = (d: ReturnType<typeof vi.fn>) => d.mock.calls.map(([c]) => c as { t: string; sandbox?: unknown; background?: boolean }).filter((c) => c.t === 'tab.open' || c.t === 'tab.adopt');

describe('a mini window’s page moving to a chord carries its mark (promoteMini, #613 r2)', () => {
  it.each([
    ['same sign-ins (tab.adopt)', true],
    ['other sign-ins (loaded again)', false],
  ])('%s: its tab keeps the mark; none, none', (_what, same) => {
    for (const mark of [{ state: 'pending' }, { state: 'marked', opaque: true }, undefined]) {
      const b = browser({ mark });
      const page = { session: same ? b.session : { id: 'other' }, isDestroyed: () => false, getURL: () => 'https://mini.test/', getTitle: () => '', isLoading: () => false, navigationHistory: { canGoBack: () => false, canGoForward: () => false } };
      call(b.self, 'promoteMini', 'm1', 'c1', page);
      const [c] = opened(b.dispatch);
      expect(c?.sandbox, `${JSON.stringify(mark)} ${same}`).toEqual(mark);
      // A warning that came meanwhile shows in its tab (Safe Browsing).
      const { adopted } = (b.self as unknown as { safeBrowsing: { adopted: ReturnType<typeof vi.fn> } }).safeBrowsing;
      expect(adopted.mock.calls).toEqual(same ? [[page]] : []);
    }
  });
});

describe('a mini window’s page that’s asking something as it moves to a chord (#240)', () => {
  it.each([true, false])('asking: %s; its tab says so, or nothing is said', (asking) => {
    const b = browser({ asking });
    b.state.live = { m1: {} } as never;
    const page = { session: b.session, isDestroyed: () => false, getURL: () => 'https://mini.test/', getTitle: () => '', isLoading: () => false, navigationHistory: { canGoBack: () => false, canGoForward: () => false } };
    call(b.self, 'promoteMini', 'm1', 'c1', page);
    const said = b.dispatch.mock.calls.map(([c]) => c as { t: string }).filter((c) => c.t === 'tab.live');
    expect(said).toEqual(asking ? [{ t: 'tab.live', nodeId: 'm1', live: { asking: true } }] : []);
  });
});

describe('the page menu’s open of a scriptless frame’s link (openScriptless, #613 r2)', () => {
  it('a tab: a tab with the strictest mark, in front or behind as asked', () => {
    for (const background of [false, true]) {
      const b = browser();
      call(b.self, 'openScriptless', 't1', 'https://x.test/', background);
      expect(opened(b.dispatch)).toEqual([expect.objectContaining({ t: 'tab.open', windowId: 'w1', url: 'https://x.test/', background, chordId: 'c1', sandbox: { state: 'marked', opaque: true } })]);
    }
  });

  it('an agent’s tab: nothing opens, said as the agent’s (never dropped silently by its chord)', () => {
    const b = browser({ agent: true });
    call(b.self, 'openScriptless', 't1', 'https://x.test/', false);
    expect(opened(b.dispatch)).toEqual([]);
    expect(b.toasts.map((t) => t.message)).toEqual(['This link didn’t open: an agent is using this tab, and its links open nothing.']);
  });

  it('a mini window: nothing opens, and it’s said', () => {
    const b = browser({ mini: true });
    call(b.self, 'openScriptless', 'm1', 'https://x.test/', false);
    expect(opened(b.dispatch)).toEqual([]);
    expect(b.toasts.map((t) => t.message)).toEqual(['This link can’t open from a mini window: its frame runs no scripts. Open the page in a chord first.']);
  });

  it('Peek: behind keeps Peek and says so with Show (Fable’s N5); in front, Peek gives way', () => {
    const behind = browser({ peek: true });
    call(behind.self, 'openScriptless', 'p1', 'https://x.test/', true);
    expect(behind.peeks.close).not.toHaveBeenCalled();
    const [c] = opened(behind.dispatch) as { id?: string }[];
    expect(behind.toasts).toEqual([{ id: `opened-behind:${c!.id}`, message: 'Opened in a new tab', action: { label: 'Show', command: { t: 'tab.activate', windowId: 'w1', nodeId: c!.id } } }]);
    const front = browser({ peek: true });
    call(front.self, 'openScriptless', 'p1', 'https://x.test/', false);
    expect(front.peeks.close).toHaveBeenCalled();
    expect(front.toasts).toEqual([]);
  });
});

describe('reader view’s menu in a sandboxed popup’s tab (#613 r1, S2)', () => {
  it('no fresh page, and it’s said; a tab with no mark opens as before', () => {
    const marked = browser({ sandbox: { state: 'marked', opaque: true } });
    call(marked.self, 'readerOpenTab', 't1', 'https://x.test/', false);
    expect(opened(marked.dispatch)).toEqual([]);
    expect(marked.toasts).toHaveLength(1);
    const plain = browser();
    call(plain.self, 'readerOpenTab', 't1', 'https://x.test/', true);
    expect(opened(plain.dispatch)).toEqual([{ t: 'tab.open', windowId: 'w1', url: 'https://x.test/', background: true }]);
  });
});
