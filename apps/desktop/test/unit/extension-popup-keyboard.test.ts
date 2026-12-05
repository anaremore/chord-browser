/**
 * An extension's popup that comes late (#413): it takes the keyboard as it's shown, and only if you're still waiting for it. It can
 * take seconds (a slow computer, a stuck extension got going), and what you type or click meanwhile is meant for something else.
 */
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeContents, FakeView } from './fake-view';

const focused = vi.hoisted(() => ({ now: null as unknown, window: null as unknown }));
vi.mock('electron', async () => ({ WebContentsView: (await import('./fake-view')).FakeView, webContents: { getFocusedWebContents: () => focused.now }, BaseWindow: { getFocusedWindow: () => focused.window } }));

const agents = vi.hoisted(() => ({ input: false }));
vi.mock('../../src/main/control/input', () => ({ isAgentInput: () => agents.input }));

const { ExtensionPopup } = await import('../../src/main/extensions/popup');

let shell: FakeView;
let page: FakeContents;
beforeEach(() => {
  agents.input = false;
  shell = new FakeView();
  page = new FakeContents();
});

/** A popup whose button was pressed in the sidebar, or by a shortcut in the page. */
function open(from: 'sidebar' | 'page' = 'sidebar', { windowFocused = true } = {}) {
  focused.now = from === 'sidebar' ? shell.page : page;
  const own = Object.assign(new EventEmitter(), { isDestroyed: () => false, isFocused: () => focused.window === own });
  focused.window = windowFocused ? own : null;
  const onClosed = vi.fn();
  // The window gives the keyboard to the popup it's shown with, once the change is over (window.ts' popupShown, #797).
  const host = { shell, showFloating: vi.fn(), releaseFloating: vi.fn(), window: own, frameBounds: { x: 0, y: 0, width: 800, height: 600, frameTop: 40 }, popupShown: (keys: boolean) => void (keys && contents.focus()) };
  const popup = new ExtensionPopup(host as never, { extensionId: 'x', session: {} as never, url: 'chrome-extension://x/popup.html', anchor: null, openTab: vi.fn(), onClosed, freeIfStuck: async () => false, wasEnded: () => false, stillStuck: vi.fn() });
  const contents = (popup.view as unknown as FakeView).page;
  /** Its page says its size, and it's shown. */
  const comes = () => (popup as unknown as { show(): void }).show();
  return { popup, contents, comes, onClosed, own };
}
const press = (c: FakeContents) => c.emit('before-mouse-event', {}, { type: 'mouseDown' });

describe('a popup that comes late', () => {
  it.each(['sidebar', 'page'] as const)('opened from the %s and waited for: it has the keyboard once it’s shown, and not before', (from) => {
    const t = open(from);
    expect((t.popup.view as unknown as FakeView).options?.webPreferences?.['focusOnNavigation']).toBe(false);
    expect(t.contents.focus).not.toHaveBeenCalled();
    t.comes();
    expect(t.contents.focus).toHaveBeenCalledOnce();
    expect(t.popup.isClosed).toBe(false);
  });

  it('the page was given the keyboard meanwhile: it never shows', () => {
    const t = open();
    focused.now = page;
    t.comes();
    expect(t.contents.focus).not.toHaveBeenCalled();
    expect(t.onClosed).toHaveBeenCalledWith('blur');
  });

  it.each([
    ['the sidebar', 'sidebar', () => shell.page],
    ['the page that had the keyboard all along', 'page', () => page],
  ] as const)('a press in %s meanwhile: closed at once', (_where, from, at) => {
    const t = open(from);
    press(at());
    expect(t.onClosed).toHaveBeenCalledWith('blur');
  });

  it('the assistant acting in that page isn’t you', () => {
    const t = open('page');
    agents.input = true;
    press(page);
    expect(t.popup.isClosed).toBe(false);
  });

  it('its window behind as it shows (asked for while it was: the window closes one that goes behind as it loads, window-asking.test.ts): shown, and the keyboard isn’t taken from the app in front', () => {
    const t = open('sidebar', { windowFocused: false });
    focused.now = null;
    t.comes();
    expect(t.popup.isClosed).toBe(false);
    expect(t.contents.focus).not.toHaveBeenCalled();
  });

  it('shown to a window that’s behind: you come back, and it has the keyboard then', () => {
    const t = open('sidebar', { windowFocused: false });
    focused.now = null;
    t.comes();
    expect(t.contents.focus).not.toHaveBeenCalled();
    focused.window = t.own;
    focused.now = shell.page;
    t.own.emit('focus');
    expect(t.contents.focus).toHaveBeenCalledOnce();
    expect(t.popup.isClosed).toBe(false);
    expect(t.own.listenerCount('focus')).toBe(0);
  });

  it('shown to a window that’s behind: a press in the sidebar or the page on the way back closes it', () => {
    const t = open('sidebar', { windowFocused: false });
    t.comes();
    press(shell.page);
    expect(t.onClosed).toHaveBeenCalledWith('blur');
    expect(t.own.listenerCount('focus')).toBe(0);
  });

  it('shown to a window that’s behind, and you come back to the page instead: closed, and nothing taken', () => {
    const t = open('sidebar', { windowFocused: false });
    t.comes();
    focused.window = t.own;
    focused.now = page;
    t.own.emit('focus');
    expect(t.onClosed).toHaveBeenCalledWith('blur');
    expect(t.contents.focus).not.toHaveBeenCalled();
  });

  it('another of Chord’s windows came in front meanwhile: it never shows, and takes nothing', () => {
    const t = open();
    focused.window = { isFocused: () => true };
    focused.now = new FakeContents();
    t.comes();
    expect(t.onClosed).toHaveBeenCalledWith('blur');
    expect(t.contents.focus).not.toHaveBeenCalled();
  });

  it('asked for by a shortcut in the page, and the sidebar given the keyboard meanwhile (F6): it never shows', () => {
    const t = open('page');
    focused.now = shell.page;
    t.comes();
    expect(t.onClosed).toHaveBeenCalledWith('blur');
    expect(t.contents.focus).not.toHaveBeenCalled();
  });

  it('hears no press once it’s shown or closed: its own losing the keyboard says it then', () => {
    const t = open();
    t.comes();
    expect(shell.page.listenerCount('before-mouse-event')).toBe(0);
    const other = open();
    other.popup.close();
    expect(shell.page.listenerCount('before-mouse-event')).toBe(0);
  });
});
