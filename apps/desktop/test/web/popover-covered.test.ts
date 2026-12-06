/**
 * The menu under a sign-in field and a page's own card (#797): the menu is yours to click the moment it opens, and takes no
 * click for a moment as it comes out from under a card, as the popover's cards do.
 */
import type { PopoverState } from '@chord/ipc';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import type { createRoot as CreateRoot, Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dom = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
const globals = globalThis as unknown as Record<string, unknown>;

let Popover: (props: Record<string, unknown>) => unknown;
let createRoot: typeof CreateRoot;
beforeAll(async () => {
  (dom.document as unknown as { oninput: null }).oninput = null;
  for (const name of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLFormElement', 'HTMLButtonElement', 'Event', 'KeyboardEvent', 'MouseEvent', 'CustomEvent']) {
    if (!(name in globals) || name === 'window' || name === 'document') globals[name] = (dom as unknown as Record<string, unknown>)[name] ?? (dom.window as unknown as Record<string, unknown>)[name];
  }
  globals['IS_REACT_ACT_ENVIRONMENT'] = true;
  globals['ResizeObserver'] = class {
    observe() {}
    disconnect() {}
  };
  (dom.window as unknown as { chord: unknown }).chord = { popover: { size: vi.fn() }, passwords: { choose: vi.fn() } };
  (dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
  ({ createRoot } = await import('react-dom/client'));
  ({ Popover } = (await import('../../src/renderer/popover/Popover')) as unknown as { Popover: typeof Popover });
});

const STATE = {
  moves: 0,
  covered: null,
  theme: { stops: [{ l: 0.72, c: 0.12, h: 300 }], grain: 0.2, appearance: 'auto' },
  interface: { reducedMotion: 'system' },
  find: null,
  permission: null,
  appLink: null,
  share: null,
  auth: null,
  passkey: null,
  passwordsUnlock: null,
  passwordMenu: { id: 1, host: 'site.test', state: 'locked', index: -1, rows: [] },
  passwordSave: null,
  safeBrowsingOffer: false,
  drm: null,
  effects: null,
  agentCard: null,
} as unknown as PopoverState;

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  vi.useFakeTimers();
  (dom.window as unknown as { setTimeout: unknown; clearTimeout: unknown }).setTimeout = setTimeout;
  (dom.window as unknown as { setTimeout: unknown; clearTimeout: unknown }).clearTimeout = clearTimeout;
  globals['requestAnimationFrame'] = (run: () => void) => setTimeout(run, 16);
  globals['cancelAnimationFrame'] = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
  container = dom.document.getElementById('root') as unknown as HTMLElement;
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

/** The menu's page, and a way to send it a new state. */
function menu() {
  let state = STATE;
  const listeners = new Set<() => void>();
  const live = { get: () => state, subscribe: (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener)) };
  // The same object every time, as a live source gives it.
  const system = { platform: 'linux', accentColor: null, appearance: 'light', material: 'opaque' };
  const info = { get: () => system, subscribe: () => () => undefined };
  act(() => root.render(createElement(Popover as never, { info, state: live, menuOnly: true })));
  const settling = () => container.firstElementChild!.hasAttribute('data-settling');
  const covered = (next: PopoverState['covered']) =>
    act(() => {
      state = { ...state, covered: next };
      for (const listener of listeners) listener();
    });
  return { settling, covered };
}

describe('the menu under a field and a page’s card', () => {
  it('is yours as it opens; out from under a card, it waits a moment', () => {
    const m = menu();
    expect(m.settling()).toBe(false);
    m.covered('yours');
    expect(m.settling()).toBe(true);
    act(() => vi.advanceTimersByTime(5_000));
    expect(m.settling()).toBe(true);
    m.covered(null);
    expect(m.settling()).toBe(true);
    act(() => vi.advanceTimersByTime(400));
    expect(m.settling()).toBe(true);
    act(() => vi.advanceTimersByTime(200));
    expect(m.settling()).toBe(false);
  });

});
