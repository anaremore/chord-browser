/**
 * Chord's shortcuts in a window of its own that isn't a browser window (#840): in Settings, a mini window and an
 * extension's window, nothing acts on the tab behind; *Close tab* closes that window, zoom is its own, and the app's own
 * (New tab) still works. Keys go to the window as the keyboard sends them.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { dispatch, fixtureExtension, isMini, isOverlay, isSettings, isShell, launch, pageWhere, pressReal, runAction, startSite, where, type Site } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

let site: Site;
test.beforeAll(async () => {
  site = await startSite({ '/': '<title>One</title><h1>One</h1>', '/two': '<title>Two</title><h1>Two</h1>', '/other': '<title>Other</title><h1>Other</h1>' });
});
test.afterAll(() => site.server.close());

const mac = process.platform === 'darwin';
const mod = mac ? 'meta' : 'control';
/** Mute is ⌃M on macOS too: ⌘M minimizes there. View source and developer tools are macOS' own keys there. */
const mute = ['m', ['control']] as const;
const viewSource = ['u', mac ? ['meta', 'alt'] : ['control']] as const;
const developerTools = mac ? (['i', ['meta', 'alt']] as const) : (['F12', []] as const);

const presenting = (shell: Page) =>
  shell.evaluate(async () => (await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { presenting: unknown } }> } } }).chord.state.snapshot()).state.presenting !== null);

/** The hosts whose zoom is saved. */
const zoomsSaved = (shell: Page) =>
  shell.evaluate(async () => Object.keys((await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { siteZoom: Record<string, number> } }> } } }).chord.state.snapshot()).state.siteZoom));

/**
 * The app menu's item, clicked as the menu itself would with this window in front: a mini window, the window of the page
 * at `…`, or none of Chord's (macOS with every window minimized, or a folder or print dialog in front).
 */
const clickMenu = (app: ElectronApplication, label: RegExp, front: string) =>
  app.evaluate(
    ({ Menu, BaseWindow, BrowserWindow }, [source, front]) => {
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
        for (const item of items) {
          if (new RegExp(source!, 'i').test(item.label)) return item;
          const inside = item.submenu && find(item.submenu.items);
          if (inside) return inside;
        }
        return undefined;
      };
      const item = find(Menu.getApplicationMenu()!.items);
      if (!item) throw new Error(`no menu item ${source}`);
      const window =
        front === 'mini'
          ? BaseWindow.getAllWindows().find((w) => !/^(Chord|Settings)/.test(w.getTitle()) && w.isVisible())
          : front === 'none'
            ? undefined
            : (() => {
                // The one window whose page (or a view's) is at `front`: exactly one, never whichever came first.
                const shows = (w: Electron.BaseWindow) =>
                  (w instanceof BrowserWindow && w.webContents.getURL().startsWith(front!)) ||
                  w.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL().startsWith(front!));
                const matches = BaseWindow.getAllWindows().filter(shows);
                if (matches.length > 1) throw new Error(`${matches.length} windows at ${front}`);
                return matches[0];
              })();
      if (front !== 'none' && !window) throw new Error(`no window ${front}`);
      const real = BaseWindow.getFocusedWindow;
      if (front === 'none') BaseWindow.getFocusedWindow = () => null;
      try {
        (item.click as (event: object, window?: Electron.BaseWindow) => void)({}, window);
      } finally {
        BaseWindow.getFocusedWindow = real;
      }
    },
    [label.source, front] as const,
  );

/** The tabs of every chord, each with where it is and whether it's muted. */
const tabs = (shell: Page) =>
  shell.evaluate(async () => {
    type Node = { kind: string; url: string; section: string; muted?: boolean };
    const { state } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { nodes: Record<string, Record<string, Node>> } }> } } }).chord.state.snapshot();
    return Object.values(state.nodes)
      .flatMap((bucket) => Object.values(bucket))
      .filter((n) => n.kind === 'tab')
      .map((n) => `${new URL(n.url).pathname} ${n.section}${n.muted ? ' muted' : ''}`)
      .sort();
  });

/** What the windows are doing: how many, whether the browser's fills the screen, its pages' zoom, any developer tools. */
const windows = (app: ElectronApplication) =>
  app.evaluate(({ BaseWindow, BrowserWindow, webContents }) => {
    const all = BaseWindow.getAllWindows();
    const browser = all.find((w) => w.getTitle() === 'Chord')!;
    const shown = (browser.contentView.children as Electron.WebContentsView[]).filter((v) => v.getVisible()).map((v) => v.webContents?.getURL() ?? '');
    return {
      count: all.length,
      popups: BrowserWindow.getAllWindows().length,
      full: browser.isFullScreen(),
      over: shown.filter((url) => /chord:\/\/(overlay|popover)/.test(url)).length,
      zooms: webContents
        .getAllWebContents()
        .filter((c) => /^http:\/\/127\.0\.0\.1:\d+\/(two)?$/.test(c.getURL()))
        .map((c) => Number(c.getZoomFactor().toFixed(2))),
      devtools: webContents.getAllWebContents().filter((c) => c.getURL().startsWith('devtools:')).length,
    };
  });

/**
 * A page-first key (one that goes by the menu), pressed in the window at `front`. Synthetic keys (sendInputEvent) never
 * reach macOS' app menu, as real keys do, so there its item is clicked as the key would, with that window in front;
 * elsewhere it's the key. Reserved keys are Chord's own look at the key, on every platform: pressReal.
 */
const menuKey = (app: ElectronApplication, at: string, front: string, key: string, mods: readonly string[], label: RegExp) =>
  mac ? clickMenu(app, label, front) : pressReal(app, at, key, [...mods]);

const zoomOf = (app: ElectronApplication, start: string) => app.evaluate(({ webContents }, url) => Number(webContents.getAllWebContents().find((c) => c.getURL().startsWith(url))!.getZoomFactor().toFixed(2)), start);

/** A browser window with two tabs, the second in front. */
async function two(env: Record<string, string> = {}) {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, ...env });
  const shell = await pageWhere(app, isShell);
  const { windowId } = await where(shell);
  await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/two` });
  await (await pageWhere(app, (u) => u.endsWith('/two'))).waitForLoadState();
  await expect.poll(() => tabs(shell)).toEqual(['/ today', '/two today']);
  return { app, shell };
}

test('in Settings, Close tab closes Settings; nothing pressed there touches the tab behind', async () => {
  test.skip(process.env['XDG_SESSION_TYPE'] === 'wayland', 'menu accelerators need an active window; headless Weston has none');
  const { app, shell } = await two();
  try {
    const settings = async () => {
      await runAction(shell, 'app.settings');
      const page = await pageWhere(app, isSettings);
      await page.waitForLoadState();
      await shell.waitForTimeout(600);
      return page;
    };
    await settings();
    const before = await windows(app);
    const send = (key: string, mods: string[]) => pressReal(app, 'chord://settings', key, mods);
    const menu = (key: string, mods: readonly string[], label: RegExp) => menuKey(app, 'chord://settings', 'chord://settings', key, mods, label);
    // Page-first keys go by the menu, reserved ones by Chord's own look at them: one pass over both.
    for (const [key, mods, label] of [
      ['d', [mod], /^pin or unpin tab$/],
      [...mute, /^mute or unmute tab$/],
      ['f', [mod], /^find…$/],
      [...viewSource, /^view page source$/],
      ['t', [mod, 'shift']],
      developerTools,
      ['2', [mod, 'shift']],
      ['\\', [mod, 'shift']],
    ] as const) {
      await (label ? menu(key, mods, label) : send(key, [...mods]));
      await shell.waitForTimeout(400);
    }
    // Presenting mode is the app's own: on, and off again.
    await menu('p', [mod, 'shift'], /^presenting mode$/);
    await expect.poll(() => presenting(shell)).toBe(true);
    await menu('p', [mod, 'shift'], /^presenting mode$/);
    await expect.poll(() => presenting(shell)).toBe(false);
    expect(await tabs(shell)).toEqual(['/ today', '/two today']);
    expect(await windows(app)).toEqual(before);

    // Zoom is Settings' own.
    await menu('=', [mod], /^zoom in$/);
    await expect.poll(() => zoomOf(app, 'chord://settings')).toBe(1.1);
    expect((await windows(app)).zooms).toEqual(before.zooms);
    await menu('0', [mod], /^actual size$/);
    await expect.poll(() => zoomOf(app, 'chord://settings')).toBe(1);

    for (const [key, mods] of [
      ['w', [mod]],
      ['w', [mod, 'shift']],
    ] as const) {
      await settings();
      await send(key, [...mods]);
      await expect.poll(async () => app.windows().filter((p) => !p.isClosed() && isSettings(p.url())).length).toBe(0);
      await shell.waitForTimeout(500);
      expect(await tabs(shell)).toEqual(['/ today', '/two today']);
    }

    // New tab is the app's: in the browser window.
    await settings();
    await send('t', [mod]);
    const overlay = await pageWhere(app, isOverlay);
    await expect(overlay.getByRole('combobox')).toBeVisible();
  } finally {
    await app.close();
  }
});

test('in a mini window, its keys act on its page and never on the tab behind', async () => {
  test.skip(process.env['XDG_SESSION_TYPE'] === 'wayland', 'menu accelerators need an active window; headless Weston has none');
  const { app, shell } = await two();
  try {
    await app.evaluate(({ app: electronApp }, url) => void electronApp.emit('second-instance', { preventDefault() {} }, ['chord', '--single-argument', url], process.cwd(), {}), `${site.other}/other`);
    await pageWhere(app, isMini);
    const page = await pageWhere(app, (u) => u === `${site.other}/other`);
    await page.waitForLoadState();
    await shell.waitForTimeout(800);
    const before = await windows(app);
    const send = (key: string, mods: string[]) => pressReal(app, `${site.other}/other`, key, mods);
    const menu = (key: string, mods: readonly string[], label: RegExp) => menuKey(app, `${site.other}/other`, 'mini', key, mods, label);
    for (const [key, mods, label] of [
      ['d', [mod], /^pin or unpin tab$/],
      [...mute, /^mute or unmute tab$/],
      ['f', [mod], /^find…$/],
    ] as const) {
      await menu(key, mods, label);
      await shell.waitForTimeout(400);
    }
    await menu('=', [mod], /^zoom in$/);
    await expect.poll(() => zoomOf(app, `${site.other}/other`)).toBe(1.1);
    expect(await tabs(shell)).toEqual(['/ today', '/two today']);
    expect(await windows(app)).toEqual(before);
    await send('w', [mod]);
    await expect.poll(async () => (await windows(app)).count).toBe(before.count - 1);
    expect(await tabs(shell)).toEqual(['/ today', '/two today']);
  } finally {
    await app.close();
  }
});

test('in an extension’s own window, Close tab closes that window', async () => {
  test.skip(process.env['XDG_SESSION_TYPE'] === 'wayland', 'menu accelerators need an active window; headless Weston has none');
  const { app, shell } = await two({ CHORD_LOAD_EXTENSION: fixtureExtension });
  try {
    await shell.getByRole('button', { name: 'Extensions' }).first().click();
    const overlay = await pageWhere(app, isOverlay);
    await overlay.getByRole('list', { name: 'Extensions' }).getByRole('button', { name: /^Chord Test/ }).click();
    const popup = await pageWhere(app, (u) => u.endsWith('/popup.html'));
    await popup.waitForLoadState();
    await popup.evaluate(() => {
      const { chrome } = globalThis as unknown as { chrome: { runtime: { getURL(path: string): string }; windows: { create(options: object): Promise<unknown> } } };
      void chrome.windows.create({ url: chrome.runtime.getURL('popup.html?own'), type: 'popup', width: 420, height: 420 });
    });
    const own = await pageWhere(app, (u) => u.endsWith('popup.html?own'));
    await own.waitForLoadState();
    await shell.waitForTimeout(800);
    const before = await windows(app);
    const url = own.url();
    // Keys are the window's in front: a window the desktop opened behind is brought there first.
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }, at) => {
          const window = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === at)!;
          if (!window.isFocused()) window.focus();
          return window.isFocused();
        }, url),
      )
      .toBe(true);
    await menuKey(app, url, url, '=', [mod], /^zoom in$/);
    await expect.poll(() => zoomOf(app, url)).toBe(1.1);
    for (const [key, mods, label] of [
      ['d', [mod], /^pin or unpin tab$/],
      [...mute, /^mute or unmute tab$/],
    ] as const) {
      await menuKey(app, url, url, key, mods, label);
      await shell.waitForTimeout(400);
    }
    expect(await tabs(shell)).toEqual(['/ today', '/two today']);
    await pressReal(app, url, 'w', [mod]);
    await expect.poll(async () => (await windows(app)).popups).toBe(before.popups - 1);
    expect(await tabs(shell)).toEqual(['/ today', '/two today']);
  } finally {
    await app.close();
  }
});

test('with no window of Chord’s in front, only the app’s own: no tab that isn’t in front is touched', async () => {
  const { app, shell } = await two();
  try {
    await clickMenu(app, /^pin or unpin tab$/, 'none');
    await shell.waitForTimeout(600);
    expect(await tabs(shell)).toEqual(['/ today', '/two today']);
    await clickMenu(app, /^new tab$/, 'none');
    await expect((await pageWhere(app, isOverlay)).getByRole('combobox')).toBeVisible();
  } finally {
    await app.close();
  }
});

test('a menu’s key goes by the window it came from, whatever page still has the keyboard', async () => {
  const { app, shell } = await two();
  try {
    await app.evaluate(({ app: electronApp }, url) => void electronApp.emit('second-instance', { preventDefault() {} }, ['chord', '--single-argument', url], process.cwd(), {}), `${site.other}/other`);
    await pageWhere(app, isMini);
    await (await pageWhere(app, (u) => u === `${site.other}/other`)).waitForLoadState();
    await runAction(shell, 'app.settings');
    await (await pageWhere(app, isSettings)).waitForLoadState();
    await shell.waitForTimeout(800);
    const before = await windows(app);
    await clickMenu(app, /^close (tab|window)$/, 'mini');
    await expect.poll(async () => (await windows(app)).count).toBe(before.count - 1);
    // Its pages are told a moment after the window goes.
    await expect.poll(() => app.windows().filter((p) => !p.isClosed() && isMini(p.url())).length).toBe(0);
    expect(app.windows().filter((p) => !p.isClosed() && isSettings(p.url()))).toHaveLength(1);
    expect(await tabs(shell)).toEqual(['/ today', '/two today']);
  } finally {
    await app.close();
  }
});

test('with only a private window, New tab from Settings opens a normal one', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const shell = await pageWhere(app, isShell);
    await runAction(shell, 'window.newPrivate');
    await expect.poll(() => app.windows().filter((p) => !p.isClosed() && isShell(p.url())).length).toBe(2);
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.waitForLoadState();
    const browsers = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().map((w) => w.getTitle()).filter((t) => /^Chord( \(private window\))?$/.test(t)).sort());
    await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().find((w) => w.getTitle() === 'Chord')!.close());
    await expect.poll(browsers).toEqual(['Chord (private window)']);
    await pressReal(app, 'chord://settings', 't', [mod]);
    await expect.poll(browsers).toEqual(['Chord', 'Chord (private window)']);
  } finally {
    await app.close();
  }
});

test('a private page’s own window: zoomed, its site isn’t written down; Close tab closes it', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const shell = await pageWhere(app, isShell);
    await runAction(shell, 'window.newPrivate');
    await expect.poll(() => app.windows().filter((p) => !p.isClosed() && isShell(p.url())).length).toBe(2);
    const mine = app.windows().find((p) => p !== shell && !p.isClosed() && isShell(p.url()))!;
    const { windowId } = await where(mine);
    await dispatch(mine, { t: 'tab.open', windowId, url: `${site.other}/other` });
    const page = await pageWhere(app, (u) => u === `${site.other}/other`);
    await page.waitForLoadState();
    // A click is yours, so the page may open a window of its own.
    await page.evaluate(() => addEventListener('click', () => window.open('/other?own', 'own', 'width=420,height=420')));
    await page.mouse.click(40, 40);
    const own = await pageWhere(app, (u) => u.endsWith('/other?own'));
    await own.waitForLoadState();
    await shell.waitForTimeout(600);
    const before = await windows(app);
    const url = own.url();
    // By the menu, as ⌘= does on macOS: on Windows and Linux such a window has none, and no key for it.
    await clickMenu(app, /^zoom in$/, url);
    await expect.poll(() => zoomOf(app, url)).toBeGreaterThan(1);
    await shell.waitForTimeout(500);
    expect(await zoomsSaved(shell)).toEqual([]);
    await pressReal(app, url, 'w', [mod]);
    await expect.poll(async () => (await windows(app)).popups).toBe(before.popups - 1);
  } finally {
    await app.close();
  }
});
