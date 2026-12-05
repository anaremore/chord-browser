/**
 * #287: the toolbar's extension popup (extensions/popup.ts) loads once its profile's session is ready, as a tab's page
 * and an extension's pop-out window do (#272, #282): asked again as each wait ends, and never into a popup closed
 * meanwhile.
 */
import { durations } from '@chord/tokens';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeContents, FakeView } from './fake-view';

vi.mock('electron', async () => ({ WebContentsView: (await import('./fake-view')).FakeView, webContents: { getFocusedWebContents: () => null }, BaseWindow: { getFocusedWindow: () => null } }));

const { ExtensionPopup } = await import('../../src/main/extensions/popup');

function held() {
  const wait = { over: false, promise: Promise.resolve(), resolve: () => {} };
  wait.promise = new Promise<void>((r) => (wait.resolve = () => ((wait.over = true), r())));
  return wait;
}
const tick = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** A popup opened while its session waits on `waits`, in order: proxyReady answers the first not over, else null. */
function open(waits: Array<ReturnType<typeof held>>) {
  const session = {};
  const asked: object[] = [];
  const host = { shell: undefined, showFloating: vi.fn(), hideFloating: vi.fn(), releaseFloating: vi.fn(), placeCards: vi.fn(), popupShown: vi.fn(), window: { isDestroyed: () => false, isFocused: () => true }, frameBounds: { x: 0, y: 0, width: 800, height: 600 } };
  const popup = new ExtensionPopup(host as never, {
    extensionId: 'x',
    session: session as never,
    url: 'chrome-extension://x/popup.html',
    anchor: null,
    openTab: vi.fn(),
    made: vi.fn(),
    cardHasKeys: () => false,
    onClosed: vi.fn(),
    freeIfStuck: async () => false,
    wasEnded: () => false,
    proxyReady: (s: object) => (asked.push(s), waits.find((w) => !w.over)?.promise ?? null),
  } as never);
  const page = (popup.view as unknown as FakeView).page as FakeContents;
  return { popup, page, asked, session };
}

describe('the toolbar’s extension popup waits for its session (#287)', () => {
  it('ready: loads at once, its own session asked', () => {
    const t = open([]);
    expect(t.page.loadURL).toHaveBeenCalledWith('chrome-extension://x/popup.html');
    expect(t.asked).toEqual([t.session]);
  });

  it('one wait, then another begun meanwhile: loads only after both', async () => {
    const rules = held();
    const proxy = held();
    const t = open([rules, proxy]);
    expect(t.page.loadURL).not.toHaveBeenCalled();
    rules.resolve();
    await tick();
    expect(t.page.loadURL).not.toHaveBeenCalled();
    proxy.resolve();
    await tick();
    expect(t.page.loadURL).toHaveBeenCalledOnce();
  });

  it('a wait that rejects (#299): over, it loads; the same rejected wait again doesn’t spin', async () => {
    const failed = Promise.reject(new Error('no'));
    failed.catch(() => {});
    const host = { shell: undefined, showFloating: vi.fn(), hideFloating: vi.fn(), releaseFloating: vi.fn(), placeCards: vi.fn(), popupShown: vi.fn(), window: { isDestroyed: () => false, isFocused: () => true }, frameBounds: { x: 0, y: 0, width: 800, height: 600 } };
    const popup = new ExtensionPopup(host as never, { extensionId: 'x', session: {} as never, url: 'chrome-extension://x/popup.html', anchor: null, openTab: vi.fn(), made: vi.fn(), cardHasKeys: () => false, onClosed: vi.fn(), freeIfStuck: async () => false, wasEnded: () => false, proxyReady: () => failed } as never);
    await tick();
    expect(((popup.view as unknown as FakeView).page as FakeContents).loadURL).toHaveBeenCalledOnce();
  });

  it('closed during the wait: never loaded', async () => {
    const rules = held();
    const t = open([rules]);
    t.popup.close();
    rules.resolve();
    await tick();
    expect(t.page.loadURL).not.toHaveBeenCalled();
  });
});

/**
 * What its page asks is a card over it (#750), which needs room. (extension-cards.spec.ts has the real thing; here is
 * what it can't time.)
 */
describe('the toolbar’s extension popup while its page asks', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => void vi.useRealTimers());
  /** You answered, and the moment after it is over. */
  const answered = (popup: InstanceType<typeof ExtensionPopup>) => {
    popup.asks(false);
    vi.advanceTimersByTime(durations.promptInputDelay);
  };
  function asker({ width = 1000, height = 700 } = {}) {
    const keys = { page: false, card: false, window: true };
    const made = vi.fn();
    const onClosed = vi.fn();
    // The window gives the keyboard to the popup it's shown with (window.ts' popupShown, #797).
    const host = { showFloating: vi.fn(), releaseFloating: vi.fn(), placeCards: vi.fn(), popupShown: (give: boolean) => void (give && popup.view.webContents.focus()), window: { isDestroyed: () => false, isFocused: () => keys.window }, frameBounds: { width, height, frameTop: 0 } };
    const popup = new ExtensionPopup(host as never, { extensionId: 'x', session: {} as never, url: 'chrome-extension://x/popup.html', anchor: null, openTab: vi.fn(), made, cardHasKeys: () => keys.card, onClosed, freeIfStuck: async () => false, wasEnded: () => false } as never);
    const view = popup.view as unknown as FakeView;
    const mainFrame = {};
    const page = Object.assign(view.page as FakeContents, { mainFrame });
    page.isFocused = () => keys.page;
    const says = (size: string) => page.emit('console-message', { level: 'debug', frame: mainFrame, message: `chord-popup-size:${size}` });
    const size = () => (({ width: w, height: h }) => [w, h])(view.setBounds.mock.lastCall![0] as { width: number; height: number });
    return { popup, page, host, keys, made, onClosed, says, size };
  }
  const turn = () => new Promise((done) => setImmediate(done));

  it('grows for it and is its own size after, though its page changes meanwhile', () => {
    const t = asker();
    expect(t.made).toHaveBeenCalledWith(t.page);
    t.says('200x80');
    expect(t.size()).toEqual([200, 80]);
    t.popup.asks(true);
    expect(t.size()).toEqual([340, 280]);
    t.says('220x90');
    expect(t.size()).toEqual([340, 280]);
    // Its room stays a moment, for a double click's second press. Asked again in it, it stays on.
    t.popup.asks(false);
    vi.advanceTimersByTime(durations.promptInputDelay - 1);
    expect(t.size()).toEqual([340, 280]);
    t.popup.asks(true);
    vi.advanceTimersByTime(durations.promptInputDelay * 2);
    expect(t.size()).toEqual([340, 280]);
    answered(t.popup);
    expect(t.size()).toEqual([220, 90]);
  });

  it('one with room stays as it is, and it’s never bigger than its window', () => {
    const big = asker();
    big.says('400x500');
    big.popup.asks(true);
    expect(big.size()).toEqual([400, 500]);
    const tight = asker({ width: 320, height: 240 });
    tight.says('100x100');
    tight.popup.asks(true);
    const [width, height] = tight.size();
    expect([width! < 320, height! < 240]).toEqual([true, true]);
  });

  it('one that asks before it said its size: shown for that, and then it waits for its size where it is', () => {
    const t = asker();
    t.popup.asks(true);
    expect(t.size()).toEqual([340, 280]);
    expect(t.page.focus).toHaveBeenCalled();
    answered(t.popup);
    expect(t.size()).toEqual([340, 280]);
    t.says('200x80');
    expect(t.size()).toEqual([200, 80]);
  });

  it('goes as the keyboard leaves its page and its card, whichever had it; stays while one has it, or you’re in another app', async () => {
    const t = asker();
    t.says('200x80');
    t.keys.card = true;
    t.page.emit('blur');
    await turn();
    expect(t.popup.isClosed).toBe(false);
    [t.keys.card, t.keys.window] = [false, false];
    t.popup.lostKeys();
    await turn();
    expect(t.popup.isClosed).toBe(false);
    t.keys.window = true;
    t.popup.lostKeys();
    await turn();
    expect(t.onClosed.mock.calls).toEqual([['blur']]);
    // Closed, its page is gone: its card's blur, and its last question's end, say nothing.
    t.popup.lostKeys();
    answered(t.popup);
    await turn();
    expect(t.onClosed).toHaveBeenCalledTimes(1);
  });

  it('Esc held since its card had it doesn’t close it too; pressed afresh, it does', () => {
    const t = asker();
    const event = { preventDefault: vi.fn() };
    t.page.emit('before-input-event', event, { type: 'keyDown', key: 'Escape', isAutoRepeat: true });
    expect([t.popup.isClosed, event.preventDefault.mock.calls.length]).toEqual([false, 1]);
    t.page.emit('before-input-event', event, { type: 'keyDown', key: 'Escape', isAutoRepeat: false });
    expect(t.popup.isClosed).toBe(true);
  });

  it('asks nothing about leaving', () => {
    const t = asker();
    const event = { preventDefault: vi.fn() };
    t.page.emit('will-prevent-unload', event);
    expect(event.preventDefault).toHaveBeenCalled();
  });
});
