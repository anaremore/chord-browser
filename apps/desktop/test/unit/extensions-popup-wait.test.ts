/**
 * #277 (from #272's round 2): an extension's pop-out window (`windows.create({type: 'popup'})`) loads once its
 * profile's session is ready, as a tab's page does: asked again when a wait ends, since another may have begun (its
 * proxy set again), and never into a window closed meanwhile.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

class FakeWindow extends EventEmitter {
  static made: FakeWindow[] = [];
  destroyed = false;
  url = '';
  pageGone = false;
  private readonly page = {
    session: {},
    setWindowOpenHandler: vi.fn(),
    isDestroyed: () => this.pageGone,
    getURL: () => {
      if (this.pageGone) throw new TypeError('Object has been destroyed');
      return this.url;
    },
    // As Electron's, once its page has crashed or is gone.
    get mainFrame(): never {
      throw new Error('Render frame was disposed before WebFrameMain could be accessed');
    },
    close: vi.fn(),
  };
  /** The page, whatever has become of its window. */
  get made() {
    return this.page;
  }
  get webContents() {
    if (this.destroyed) throw new TypeError('Object has been destroyed');
    return this.page;
  }
  readonly loadURL = vi.fn(async () => undefined);
  readonly showInactive = vi.fn();
  constructor(readonly options: { show?: boolean } = {}) {
    super();
    FakeWindow.made.push(this);
  }
  isDestroyed() {
    return this.destroyed;
  }
}

// Electron as far as this module and what it imports touch it at load: anything else answers itself.
vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({ BrowserWindow: FakeWindow } as Record<string | symbol, unknown>, { get: (t, k) => (k in t ? t[k] : k === 'then' ? undefined : any), has: () => true });
});

// Its own tests: own-loads.test.ts.
vi.mock('../../src/main/own-loads', () => ({ onlyOwnLoads: () => {} }));

const { Extensions } = await import('../../src/main/extensions/index');

function held() {
  const wait = { over: false, promise: Promise.resolve(), resolve: () => {} };
  wait.promise = new Promise<void>((r) => (wait.resolve = () => ((wait.over = true), r())));
  return wait;
}
const tick = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** A pop-out opened while its session waits on `waits`, in order: proxyReady answers the first not over, else null. */
function popOut(waits: Array<ReturnType<typeof held>>) {
  FakeWindow.made.length = 0;
  const asked: object[] = [];
  const extensions = new Extensions({ ownWindowMade: () => undefined, profileSession: () => ({}), proxyReady: (session: object) => (asked.push(session), waits.find((w) => !w.over)?.promise ?? null) } as never);
  (extensions as unknown as { openPopupWindow(p: string, u: string, d: object): unknown }).openPopupWindow('default', 'chrome-extension://x/popup.html', {});
  const win = FakeWindow.made[0]!;
  // Asked about the window's own session, every time (round 1 of #282).
  expect(asked.length).toBeGreaterThan(0);
  for (const session of asked) expect(session).toBe(win.webContents.session);
  return win;
}

describe('an extension’s pop-out waits for its session (#277)', () => {
  it('ready: loads at once', () => {
    expect(popOut([]).loadURL).toHaveBeenCalledWith('chrome-extension://x/popup.html');
  });

  it('one wait, then another begun meanwhile: loads only after both', async () => {
    const rules = held();
    const proxy = held();
    const win = popOut([rules, proxy]);
    expect(win.loadURL).not.toHaveBeenCalled();
    rules.resolve();
    await tick();
    expect(win.loadURL).not.toHaveBeenCalled();
    proxy.resolve();
    await tick();
    expect(win.loadURL).toHaveBeenCalledOnce();
  });

  it('a wait that rejects (#299): over, it loads; the same rejected wait again doesn’t spin', async () => {
    FakeWindow.made.length = 0;
    const failed = Promise.reject(new Error('no'));
    failed.catch(() => {});
    const extensions = new Extensions({ ownWindowMade: () => undefined, profileSession: () => ({}), proxyReady: () => failed } as never);
    (extensions as unknown as { openPopupWindow(p: string, u: string, d: object): unknown }).openPopupWindow('default', 'chrome-extension://x/popup.html', {});
    await tick();
    expect(FakeWindow.made[0]!.loadURL).toHaveBeenCalledOnce();
  });

  it('closed during the wait: never loaded', async () => {
    const rules = held();
    const win = popOut([rules]);
    win.destroyed = true;
    rules.resolve();
    await tick();
    expect(win.loadURL).not.toHaveBeenCalled();
  });
});

/** #843: as an extension is removed, the windows that show its pages go. (extension-cards.spec.ts has the real thing.) */
it('an extension’s own windows close with it: its pages, or the first still to come; not a website’s, another’s, nor another profile’s', () => {
  FakeWindow.made.length = 0;
  const extensions = new Extensions({ ownWindowMade: () => undefined, profileSession: () => ({}) } as never) as unknown as {
    openPopupWindow(profileId: string, url: string, details: object): unknown;
    closeWindowsOf(profileId: string, id: string): void;
  };
  const rows: [string, string, string, boolean, ('its window is gone' | 'its page is gone')?][] = [
    // [profile, what it was opened with, what it shows, whether it closes]
    ['default', 'chrome-extension://x/own.html', 'chrome-extension://x/own.html', false, 'its window is gone'],
    ['default', 'chrome-extension://x/own.html', 'chrome-extension://x/own.html', false, 'its page is gone'],
    ['default', 'chrome-extension://x/own.html', 'chrome-extension://x/own.html', true],
    ['default', 'chrome-extension://x/own.html', '', true],
    ['default', 'https://example.com/', 'chrome-extension://x/back.html', true],
    ['default', 'chrome-extension://x/own.html', 'https://example.com/', false],
    ['default', 'https://example.com/', '', false],
    ['default', 'chrome-extension://xy/own.html', 'chrome-extension://xy/own.html', false],
    ['work', 'chrome-extension://x/own.html', 'chrome-extension://x/own.html', false],
  ];
  for (const [profileId, url] of rows) extensions.openPopupWindow(profileId, url, {});
  for (const [i, [, , shows]] of rows.entries()) FakeWindow.made[i]!.url = shows;
  // (Neither of the first two keeps the others, or the rest of the removal, from going on.)
  const all = [...FakeWindow.made];
  for (const [i, row] of rows.entries()) Object.assign(all[i]!, { destroyed: row[4] === 'its window is gone', pageGone: row[4] === 'its page is gone' });
  extensions.closeWindowsOf('default', 'x');
  expect(rows.map((_, i) => all[i]!.made.close.mock.calls.length === 1)).toEqual(rows.map((row) => row[3]));
});

it('an extension’s window that isn’t to have the keyboard is there all the same, as in Chrome: one nobody sees could wait for an answer for ever', () => {
  FakeWindow.made.length = 0;
  const extensions = new Extensions({ ownWindowMade: () => undefined, profileSession: () => ({}) } as never) as unknown as { openPopupWindow(p: string, u: string, d: object): unknown };
  for (const focused of [false, true, undefined]) extensions.openPopupWindow('default', 'chrome-extension://x/own.html', { focused });
  expect(FakeWindow.made.map((w) => [w.options.show, w.showInactive.mock.calls.length])).toEqual([[false, 1], [true, 0], [true, 0]]);
});
