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

const mod = process.platform === 'darwin' ? 'meta' : 'control';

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
    // Page-first keys go by the menu, reserved ones by Chord's own look at them: one pass over both.
    for (const [key, mods] of [
      ['d', [mod]],
      ['m', [mod]],
      ['f', [mod]],
      ['u', [mod]],
      ['p', [mod, 'shift']],
      ['t', [mod, 'shift']],
      ['F12', []],
      ['2', [mod, 'shift']],
      ['\\', [mod, 'shift']],
    ] as const) {
      await send(key, [...mods]);
      await shell.waitForTimeout(400);
    }
    // Presenting mode is the app's own: on, and off again.
    await send('p', [mod, 'shift']);
    await shell.waitForTimeout(600);
    expect(await tabs(shell)).toEqual(['/ today', '/two today']);
    expect(await windows(app)).toEqual(before);

    // Zoom is Settings' own.
    await send('=', [mod]);
    await expect.poll(() => zoomOf(app, 'chord://settings')).toBe(1.1);
    expect((await windows(app)).zooms).toEqual(before.zooms);
    await send('0', [mod]);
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
  const { app, shell } = await two();
  try {
    await app.evaluate(({ app: electronApp }, url) => void electronApp.emit('second-instance', { preventDefault() {} }, ['chord', '--single-argument', url], process.cwd(), {}), `${site.other}/other`);
    await pageWhere(app, isMini);
    const page = await pageWhere(app, (u) => u === `${site.other}/other`);
    await page.waitForLoadState();
    await shell.waitForTimeout(800);
    const before = await windows(app);
    const send = (key: string, mods: string[]) => pressReal(app, `${site.other}/other`, key, mods);
    for (const key of ['d', 'm', 'f']) {
      await send(key, [mod]);
      await shell.waitForTimeout(400);
    }
    await send('=', [mod]);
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
    await pressReal(app, url, '=', [mod]);
    await expect.poll(() => zoomOf(app, url)).toBe(1.1);
    for (const key of ['d', 'm']) {
      await pressReal(app, url, key, [mod]);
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
