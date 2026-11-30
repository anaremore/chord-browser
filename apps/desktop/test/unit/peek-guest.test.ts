/**
 * #606 (rows from #613 r1): Peek showing the popup Chromium made. B4: one Peek can't take now (the last still growing
 * into the frame) is never held for later; the caller makes it a tab behind. SF8: its page closing (window.close, or
 * Chromium) closes Peek. A guest its opener can reach shows about:blank. SF1: Open in Today carries its mark.
 */
import { EventEmitter } from 'node:events';
import { emptyState, setNode } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});

const { Peeks } = await import('../../src/main/peek');

function setup({ mark }: { mark?: object } = {}) {
  const state = emptyState();
  state.chords = { c1: { id: 'c1', profileId: 'default', name: 'c1', icon: '✦', theme: { stops: [], grain: 0, appearance: 'auto' }, rank: 'a', createdAt: 0 } } as never;
  setNode(state, { kind: 'tab', id: 'pin', chordId: 'c1', section: 'pinned', parentId: null, rank: 'a0', url: 'https://a.test/', title: '', pinnedUrl: null, customTitle: null, favicon: null, lastActiveAt: 0, createdAt: 0 } as never);
  const shown: string[] = [];
  let grown: (() => void) | null = null;
  const contents = () => Object.assign(new EventEmitter(), { getURL: () => '', getTitle: () => '', isDestroyed: () => false, isLoading: () => false, navigationHistory: { canGoBack: () => false, canGoForward: () => false } });
  const pinned = { webContents: contents(), getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }) };
  /** The floating page each Peek is made with: the guest's own, when one is given. */
  const createFloating = vi.fn((_id: string, o: { guest?: object }) => ({ webContents: o.guest ?? contents(), getBounds: () => ({ x: 0, y: 0, width: 1, height: 1 }) }));
  const tabs = {
    createFloating,
    get: (id: string) => (id === 'pin' ? pinned : undefined),
    adopt: vi.fn(() => ({ webContents: contents() })),
    floatingAddress: vi.fn(() => 'https://peeked.test/'),
    floatingSandbox: vi.fn(() => mark),
    closeFloating: vi.fn(),
  };
  const dispatch = vi.fn();
  const peeks = new Peeks({ state: () => state, dispatch, tabs, sessionFor: vi.fn(), animates: () => true, adopted: vi.fn(), changed: vi.fn() } as never);
  const w = {
    id: 'w1',
    activeTabContents: pinned.webContents,
    openPeek: vi.fn((_v: unknown, info: { url: string }) => shown.push(`open ${info.url}`)),
    closePeek: vi.fn(() => shown.push('close')),
    growPeekToFrame: (_a: boolean, end: () => void) => void (grown = end),
  };
  const guest = (opener: object | null = null) => Object.assign(contents(), { opener });
  return { peeks, w: w as never, shown, tabs, dispatch, guest, grow: () => grown?.() };
}

describe('Peek and the popup Chromium made (#606)', () => {
  it('B4: while the last grows into the frame, a guest is refused at once (never queued); a plain link still waits its turn', () => {
    const t = setup();
    t.peeks.show(t.w, 'pin', 'https://first.test/', null);
    t.peeks.expand(t.w);
    expect(t.peeks.show(t.w, 'pin', 'https://popup.test/', null, t.guest() as never)).toBe(false);
    t.grow();
    // Nothing of the guest's opened when the growth ended.
    expect(t.shown.filter((s) => s.includes('popup'))).toEqual([]);
    expect(t.tabs.createFloating).toHaveBeenCalledTimes(1);
    expect(t.dispatch.mock.calls.map(([c]) => c as { t: string; url?: string }).filter((c) => c.url === 'https://popup.test/')).toEqual([]);
    // A plain link (no guest) waits, as #460 has it: at the growth's end, a tab behind the page kept.
    const u = setup();
    u.peeks.show(u.w, 'pin', 'https://first.test/', null);
    u.peeks.expand(u.w);
    expect(u.peeks.show(u.w, 'pin', 'https://second.test/', null)).toBe(true);
    u.grow();
    expect(u.dispatch).toHaveBeenCalledWith({ t: 'tab.open', windowId: 'w1', url: 'https://second.test/', background: true });
  });

  it('shows the guest itself; one its opener can reach shows about:blank till its first page commits', () => {
    for (const opener of [null, {}]) {
      const t = setup();
      const g = t.guest(opener);
      expect(t.peeks.show(t.w, 'pin', 'https://popup.test/', null, g as never)).toBe(true);
      expect(t.tabs.createFloating).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ guest: g }));
      expect(t.shown).toEqual([opener ? 'open about:blank' : 'open https://popup.test/']);
    }
  });

  it.each(['close', 'destroyed'])('SF8: its page’s %s closes Peek; a later page’s doesn’t close the next Peek', (event) => {
    const t = setup();
    const g = t.guest();
    t.peeks.show(t.w, 'pin', 'https://popup.test/', null, g as never);
    g.emit(event);
    expect(t.peeks.isOpen(t.w)).toBe(false);
    // Another Peek since: the first guest's late event leaves it be.
    const next = t.guest();
    t.peeks.show(t.w, 'pin', 'https://next.test/', null, next as never);
    g.emit(event);
    expect(t.peeks.isOpen(t.w)).toBe(true);
  });

  it('SF1: Open in Today carries its page’s mark, pending included, to the tab (tab.adopt’s sandbox); none, none', () => {
    for (const mark of [{ state: 'pending' }, { state: 'marked', opaque: false }, undefined]) {
      const t = setup(mark ? { mark } : {});
      t.peeks.show(t.w, 'pin', 'https://popup.test/', null, t.guest() as never);
      t.peeks.expand(t.w);
      t.grow();
      const adopt = t.dispatch.mock.calls.map(([c]) => c as { t: string; sandbox?: object }).find((c) => c.t === 'tab.adopt')!;
      expect(adopt.sandbox, JSON.stringify(mark)).toEqual(mark);
    }
  });
});
