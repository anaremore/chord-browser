/**
 * #531: the preload's window listeners put back after the page rewrites itself (preload/keep-listening.ts). A rewrite
 * the observer sees, with this world's listeners gone (document.open()), puts them back and says so; one that left them
 * (the parser adding the page) changes nothing.
 */
import { describe, expect, it, vi } from 'vitest';
import { keepListening } from '../../src/preload/keep-listening';

function page() {
  let listeners = new Map<string, (() => void)[]>();
  let observed: (() => void) | null = null;
  const win = {
    addEventListener: (type: string, listener: () => void) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    dispatchEvent: (event: { type: string }) => {
      for (const l of listeners.get(event.type) ?? []) l();
      return true;
    },
    Event: class {
      constructor(readonly type: string) {}
    },
    MutationObserver: class {
      constructor(callback: () => void) {
        observed = callback;
      }
      observe() {}
    },
    crypto: { getRandomValues: (a: Uint8Array) => a.fill(7) },
  };
  return {
    win,
    /** document.open(): every listener on the window gone. */
    rewrite: () => (listeners = new Map()),
    /** The observer seeing the document's children change. */
    mutate: () => observed?.(),
    count: (type: string) => (listeners.get(type) ?? []).length,
  };
}

describe('the preload’s listeners after a rewrite (#531)', () => {
  it('rewritten (document.open()): put back, and said', () => {
    const p = page();
    const add = vi.fn(() => p.win.addEventListener('copy', () => undefined));
    const erased = vi.fn();
    keepListening(p.win, {}, add, erased);
    expect(add).toHaveBeenCalledTimes(1);
    expect(p.count('copy')).toBe(1);
    p.rewrite();
    expect(p.count('copy')).toBe(0);
    p.mutate();
    expect(add).toHaveBeenCalledTimes(2);
    expect(p.count('copy')).toBe(1);
    expect(erased).toHaveBeenCalledTimes(1);
    // A second rewrite, put back again.
    p.rewrite();
    p.mutate();
    expect(p.count('copy')).toBe(1);
    expect(erased).toHaveBeenCalledTimes(2);
  });

  it('the document’s children changing with the listeners still there (the parser, a page’s own edit): nothing', () => {
    const p = page();
    const add = vi.fn(() => p.win.addEventListener('copy', () => undefined));
    const erased = vi.fn();
    keepListening(p.win, {}, add, erased);
    p.mutate();
    p.mutate();
    expect(add).toHaveBeenCalledTimes(1);
    expect(erased).not.toHaveBeenCalled();
    expect(p.count('copy')).toBe(1);
  });
});
