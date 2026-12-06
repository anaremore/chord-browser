/**
 * Every box in the popover that asks waits its moment anew (#797): as it appears, and each time main counts the cards
 * as moved, which it does before it gives them the keyboard and as they come back into view. Enter, Space and clicks all
 * wait, by one gate at the popover's root (Popover.tsx), so a new box can't forget it. Cancel and Escape always work, and
 * so do find and the effects card, which ask nothing.
 */
import type { PopoverState } from '@chord/ipc';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import type { createRoot as CreateRoot, Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dom = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
const globals = globalThis as unknown as Record<string, unknown>;

const answered = vi.fn(async () => undefined);
const stepped = vi.fn(async () => undefined);
let Popover: (props: Record<string, unknown>) => unknown;
let createRoot: typeof CreateRoot;
beforeAll(async () => {
  (dom.document as unknown as { oninput: null }).oninput = null;
  for (const name of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLFormElement', 'HTMLButtonElement', 'Event', 'KeyboardEvent', 'MouseEvent', 'CustomEvent']) {
    if (!(name in globals) || name === 'window' || name === 'document') globals[name] = (dom as unknown as Record<string, unknown>)[name] ?? (dom.window as unknown as Record<string, unknown>)[name];
  }
  globals['IS_REACT_ACT_ENVIRONMENT'] = true;
  // Find selects its text as it opens; linkedom's fields can't.
  (dom.window as unknown as { HTMLInputElement: { prototype: { select(): void } } }).HTMLInputElement.prototype.select = () => undefined;
  globals['ResizeObserver'] = class {
    observe() {}
    disconnect() {}
  };
  (dom.window as unknown as { chord: unknown }).chord = {
    popover: { size: vi.fn(async () => undefined) },
    permission: { respond: answered },
    passkey: { respond: answered },
    auth: { respond: answered, unlock: answered },
    passwords: { unlock: answered, card: answered },
    safeBrowsing: { choose: answered },
    find: { query: stepped, close: answered },
    appLink: { respond: answered },
    share: { respond: answered },
    effects: { view: async () => EFFECTS, onState: () => () => undefined, act: answered },
  };
  (dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
  ({ createRoot } = await import('react-dom/client'));
  ({ Popover } = (await import('../../src/renderer/popover/Popover')) as unknown as { Popover: typeof Popover });
});

const NONE = {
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
  passwordMenu: null,
  passwordSave: null,
  safeBrowsingOffer: false,
  drm: null,
  effects: null,
  agentCard: null,
} as unknown as PopoverState;

/** Each box, what answers it, and what leaves it. */
const BOXES: [string, Partial<PopoverState>, string, string | null][] = [
  ['a permission card', { permission: { id: 1, host: 'site.test', permissions: ['location'] } } as never, 'Allow', null],
  ['a passkey choice', { passkey: { id: 2, site: 'site.test', accounts: [{ credentialId: 'a', name: 'ada', displayName: 'Ada' }] } }, 'Adaada', 'Cancel'],
  ['a sign-in box', { auth: { id: 3, origin: 'http://router.test', realm: '', proxy: false, insecure: true, retry: false, accounts: [], locked: false, remember: null, fill: false, embedded: null } }, 'Sign in', 'Cancel'],
  ['the passwords unlock', { passwordsUnlock: { id: 4, keep: false, canKeep: false, problem: null, busy: false } }, 'Unlock', 'Cancel'],
  ['the Safe Browsing offer', { safeBrowsingOffer: true }, 'Turn on', null],
];

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  vi.useFakeTimers();
  answered.mockClear();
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

/** The popover with these cards, and a way to send it a new state. */
function popover(cards: Partial<PopoverState>) {
  let state = { ...NONE, ...cards } as PopoverState;
  const listeners = new Set<() => void>();
  const live = { get: () => state, subscribe: (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener)) };
  const system = { platform: 'linux', accentColor: null, appearance: 'light', material: 'opaque' };
  const info = { get: () => system, subscribe: () => () => undefined };
  act(() => root.render(createElement(Popover as never, { info, state: live })));
  const send = (next: Partial<PopoverState>) =>
    act(() => {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    });
  const button = (name: string) => {
    const found = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name);
    expect(found, name).toBeDefined();
    return found!;
  };
  return { send, button, moved: () => send({ moves: state.moves + 1 }) };
}

/** One key event at `target`: whether its default runs (it submits, or presses the button). */
function key(target: Element, type: 'keydown' | 'keyup', name: string, repeat = false): boolean {
  const event = new dom.Event(type, { bubbles: true, cancelable: true }) as unknown as KeyboardEvent;
  Object.defineProperties(event, { key: { value: name }, repeat: { value: repeat }, ctrlKey: { value: false }, metaKey: { value: false }, altKey: { value: false } });
  let ran = true;
  act(() => void (ran = target.dispatchEvent(event)));
  return ran;
}
/** A click, however it comes (a screen reader's press too, which no `pointer-events` stops): whether it went through. */
function click(target: Element): boolean {
  const event = new dom.Event('click', { bubbles: true, cancelable: true }) as unknown as Event;
  let ran = true;
  act(() => void (ran = target.dispatchEvent(event)));
  return ran;
}
const press = (target: Element, name: string) => {
  const ran = key(target, 'keydown', name);
  key(target, 'keyup', name);
  return ran;
};
const wait = (ms = 600) => act(() => vi.advanceTimersByTime(ms));

describe('every box that asks waits its moment anew', () => {
  it.each(BOXES)('%s: as it appears, and again each time main counts it as moved', (_what, cards, answer) => {
    const p = popover(cards);
    for (const when of ['as it appears', 'moved']) {
      if (when === 'moved') p.moved();
      const target = p.button(answer);
      expect(press(target, 'Enter'), when).toBe(false);
      expect(key(target, 'keydown', ' '), when).toBe(false);
      expect(key(target, 'keyup', ' '), when).toBe(false);
      expect(click(target), when).toBe(false);
      wait(400);
      expect(press(target, 'Enter'), `${when}, not yet`).toBe(false);
      wait(200);
      expect(press(p.button(answer), 'Enter'), `${when}, after its moment`).toBe(true);
    }
  });

  it('a key held through the wait presses nothing, by its repeats or its release', () => {
    const p = popover(BOXES[0]![1]);
    wait();
    p.moved();
    const allow = p.button('Allow');
    expect(key(allow, 'keydown', 'Enter')).toBe(false);
    wait();
    expect(key(allow, 'keydown', 'Enter', true)).toBe(false);
    expect(key(allow, 'keyup', 'Enter')).toBe(false);
    expect(press(allow, 'Enter')).toBe(true);
  });

  it.each(BOXES.filter((b) => b[3]))('%s: Cancel works at once, by key and click, and Escape', (_what, cards, _answer, cancel) => {
    const p = popover(cards);
    p.moved();
    const button = p.button(cancel!);
    expect(press(button, 'Enter')).toBe(true);
    expect(click(button)).toBe(true);
    expect(answered).toHaveBeenCalled();
  });

  it.each(BOXES.filter((b) => b[3]))('%s: Escape cancels at once', (_what, cards, _answer, cancel) => {
    const p = popover(cards);
    p.moved();
    press(p.button(cancel!), 'Escape');
    expect(answered).toHaveBeenCalled();
  });

  it('Space typed in the passphrase only types', () => {
    popover(BOXES[3]![1]);
    expect(press(container.querySelector('input')!, ' ')).toBe(true);
  });

  it('find asks nothing: its keys and clicks never wait', () => {
    const p = popover({ find: { text: 'a', matches: 2, active: 1, focus: 1 } });
    p.moved();
    // Enter in find steps to the next match, by find's own keys.
    press(container.querySelector('[role="search"] input')!, 'Enter');
    expect(stepped).toHaveBeenCalledOnce();
    expect(click(container.querySelector('[role="search"] button')!)).toBe(true);
  });

  it('what a new kind of box would be: anything in the popover that isn’t find or the effects card waits', () => {
    const p = popover(BOXES[0]![1]);
    wait();
    p.moved();
    // Put in beside the cards, as a card not written yet would be.
    const added = dom.document.createElement('button') as unknown as HTMLButtonElement;
    container.firstElementChild!.appendChild(added);
    expect(press(added, 'Enter')).toBe(false);
    expect(click(added)).toBe(false);
    wait();
    expect(press(added, 'Enter')).toBe(true);
    added.remove();
  });
});

/** The cards whose buttons only leave them, or that you opened yourself: each with the card, and one such button's name. */
const AUTH = BOXES[2]![1];
const SHARE = { share: { id: 5, host: 'site.test', sources: [], loading: false, audio: false, systemAudio: false, systemPicker: false } } as never;
const LEAVES: [string, Partial<PopoverState>, string][] = [
  ['a permission card’s Not now', BOXES[0]![1], 'Not now'],
  ['a link no app opens', { appLink: { id: 6, program: null, kind: 'zoommtg', site: 'site.test', icon: null } } as never, 'OK'],
  ['a link’s Not now', { appLink: { id: 7, program: 'Zoom', kind: 'zoommtg', site: 'site.test', icon: null } } as never, 'Not now'],
  ['the share picker’s ×', SHARE, 'Don\'t share'],
  ['the share picker’s Cancel', SHARE, 'Cancel'],
  ['a save-password box’s ×', { passwordSave: { id: 8, kind: 'new', host: 'site.test', username: 'ada', length: 8, setup: false, busy: false, problem: null } } as never, 'Close'],
  ['a sign-in box’s ×', AUTH, 'Cancel'],
];
const EFFECTS = { host: 'site.test', wet: true, everywhere: false, css: '', cssOn: true, removed: [], hidden: [], presets: [], assistant: [], ask: { available: false, provider: null, busy: false, startedAt: null, error: null, note: null }, private: false };

describe('what leaves a card, and what you opened yourself, never waits', () => {
  it.each(LEAVES)('%s: at once, by key and click, though the card has just come', (_what, cards, name) => {
    const p = popover(cards);
    p.moved();
    const button = p.button(name);
    expect(press(button, 'Enter')).toBe(true);
    expect(click(button)).toBe(true);
  });

  it('a press while they settle takes the keyboard from nothing, but in find, where it’s yours', () => {
    const down = (target: Element) => {
      const event = new dom.Event('mousedown', { bubbles: true, cancelable: true }) as unknown as Event;
      let ran = true;
      act(() => void (ran = target.dispatchEvent(event)));
      return ran;
    };
    const p = popover({ ...BOXES[0]![1], find: { text: 'a', matches: 2, active: 1, focus: 1 } });
    p.moved();
    expect(down(p.button('Allow'))).toBe(false);
    expect(down(container.querySelector('[role="search"] input')!)).toBe(true);
  });

  it('a click lands on a × by its drawing too', () => {
    const p = popover(AUTH);
    p.moved();
    const drawn = p.button('Cancel').querySelector('svg')!;
    expect(click(drawn as unknown as Element)).toBe(true);
  });

  it('the effects card: its buttons work as it comes', async () => {
    const p = popover({ effects: { host: 'site.test', opened: 1 } });
    await act(async () => void (await Promise.resolve()));
    p.moved();
    const buttons = [...container.querySelectorAll('[data-yours] button')];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect(click(button), button.textContent ?? '').toBe(true);
  });

  it.each(BOXES.filter((b) => ['a sign-in box', 'a passkey choice', 'the passwords unlock'].includes(b[0])))('%s: an Esc still held from before cancels nothing; pressed for it, it does', (_what, cards, _answer, cancel) => {
    const p = popover(cards);
    p.moved();
    const at = p.button(cancel!);
    key(at, 'keydown', 'Escape', true);
    expect(answered).not.toHaveBeenCalled();
    key(at, 'keydown', 'Escape');
    expect(answered).toHaveBeenCalled();
  });
});
