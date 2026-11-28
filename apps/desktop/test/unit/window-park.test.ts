/**
 * #361 (macOS merge tier, confirmed on macOS arm64, run 46180555412): a view taken out of a window is only detached,
 * and macOS still draws a detached view, throttled or not (an agent's tab let go at its cap ran on at about 45 fps).
 * So a view a window stops parking is hidden as well as taken out: its page is hidden and gets no frames, on every OS.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});

const { AppWindow } = await import('../../src/main/window');

/** A view with a page, whose visibility the test reads. */
const view = () => {
  const v = { visible: false, webContents: { isDestroyed: () => false, on: vi.fn() }, setVisible: vi.fn((on: boolean) => void (v.visible = on)) };
  return v;
};

function window() {
  const children: unknown[] = [];
  const self = Object.assign(Object.create(AppWindow.prototype) as object, {
    window: { isDestroyed: () => false, contentView: { children, addChildView: (v: unknown) => void children.push(v), removeChildView: (v: unknown) => void children.splice(children.indexOf(v), 1) } },
    parked: [] as unknown[],
    panes: [] as unknown[],
    peeking: false,
    lifted: false,
    watchedFocus: new WeakSet<object>(),
    keepFocusOffParked: () => {},
    layout: () => {},
    isParkedOnly: () => false,
    ownFocus: null,
  });
  const park = (views: unknown[]) => (AppWindow.prototype as unknown as { park(v: unknown[]): void }).park.call(self, views);
  return { children, park };
}

describe('a parked view let go (#361)', () => {
  it('parked: shown and in the window; let go: hidden as well as taken out', () => {
    const w = window();
    const v = view();
    w.park([v]);
    expect(w.children).toContain(v);
    expect(v.visible).toBe(true);
    w.park([]);
    expect(w.children).not.toContain(v);
    expect(v.visible).toBe(false);
  });
});
