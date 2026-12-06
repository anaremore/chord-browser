/**
 * Links from everywhere (DESIGN.md §7.9, §8.5): links other apps hand Chord
 * open in a mini window, a pinned tab's links to other sites open in Peek, and
 * link routes send a site's links to its chord.
 *
 * Two hosts on one server stand for two sites: 127.0.0.1 and localhost.
 */
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { State } from '@chord/core';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { failOnMainErrors, watchForMainErrors } from './main-errors';
import { nodeList } from '@chord/core';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');

interface Site {
  server: Server;
  /** http://127.0.0.1:port */
  origin: string;
  /** The same server as another site: http://localhost:port */
  other: string;
}

function startSite(): Promise<Site> {
  let port = 0;
  const pages: Record<string, () => string> = {
    '/home': () => '<title>Home</title>',
    '/a': () => '<title>A</title><a id="next" href="/b">Next</a>',
    '/b': () => '<title>B</title><p>B</p>',
    '/c': () => '<title>C</title>',
    '/d': () => '<title>D</title>',
    '/pinned': () =>
      `<title>Pinned</title><p><a id="out" href="http://localhost:${port}/other">Elsewhere</a></p><p><a id="same" href="/b">Same site</a></p>` +
      `<p><a id="staff" href="http://localhost:${port}/staff">Staff only</a></p>`,
    '/private': () => `<title>Private</title><p><a id="out" href="http://localhost:${port}/secret">Secret</a></p>`,
    '/other': () => '<title>Other</title><a id="next" href="/other2">More</a>',
    '/other2': () => '<title>Other 2</title>',
    '/secret': () => '<title>Secret</title>',
  };
  const server = createServer((req, res) => {
    // HTTP Basic auth: me / secret.
    if (req.url === '/staff') {
      if (req.headers.authorization !== `Basic ${Buffer.from('me:secret').toString('base64')}`) {
        res.writeHead(401, { 'www-authenticate': 'Basic realm="Staff"', 'content-type': 'text/html; charset=utf-8' });
        res.end('<title>Unauthorized</title>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<title>Staff page</title>');
      return;
    }
    const page = pages[(req.url ?? '/').split('?')[0]!];
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page ? page() : 'not found');
  });
  // Every address, so both 127.0.0.1 and localhost (which may be ::1) reach it.
  return new Promise((done) =>
    server.listen(0, () => {
      port = (server.address() as AddressInfo).port;
      done({ server, origin: `http://127.0.0.1:${port}`, other: `http://localhost:${port}` });
    }),
  );
}

let site: Site;
test.beforeAll(async () => {
  site = await startSite();
});
test.afterAll(() => site.server.close());

async function launch(env: Record<string, string>, args: string[] = []): Promise<ElectronApplication> {
  const childEnv: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: mkdtempSync(join(tmpdir(), 'chord-e2e-')), ...env };
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  // A link from another app comes last, after --single-argument, as the OS hands it over.
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run', ...args], env: childEnv, cwd: appDir }));
}

async function pageWhere(app: ElectronApplication, match: (url: string) => boolean, timeout = 20_000): Promise<Page> {
  const open = () => app.windows().filter((p) => !p.isClosed());
  await expect.poll(() => open().some((p) => match(p.url())), { timeout }).toBe(true);
  return open().find((p) => match(p.url()))!;
}

const isShell = (url: string) => url.startsWith('chord://shell') || url.includes('/shell/index.html');
const isOverlay = (url: string) => url.startsWith('chord://overlay') || url.includes('/overlay/index.html');
const isSettings = (url: string) => url.startsWith('chord://settings') || url.includes('/settings/index.html');
const isMini = (url: string) => url.startsWith('chord://mini') || url.includes('/mini/index.html');

type ChordWindow = { chord: { action: { run(a: string): Promise<void> }; state: { snapshot(): Promise<{ windowId: string; state: State }>; dispatch(c: unknown): Promise<void> } } };

const runAction = (shell: Page, action: string) => shell.evaluate((a) => (window as unknown as ChordWindow).chord.action.run(a), action);
const snapshot = (shell: Page) => shell.evaluate(() => (window as unknown as ChordWindow).chord.state.snapshot());
const dispatch = (shell: Page, command: unknown) => shell.evaluate((c) => (window as unknown as ChordWindow).chord.state.dispatch(c), command);

/** Open an address from the command bar, the way a person does. */
async function visit(shell: Page, overlay: Page, url: string) {
  await shell.evaluate(() => (window as unknown as { chord: { overlay: { open(m: string): Promise<void> } } }).chord.overlay.open('new'));
  await expect(overlay.getByRole('dialog')).toBeVisible();
  await overlay.getByRole('combobox').fill(url);
  await overlay.keyboard.press('Enter');
}

/** A page's WebContents in main, by its address. */
const contentsId = (app: ElectronApplication, url: string) =>
  app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u)?.id ?? null, url);
const canGoBack = (app: ElectronApplication, id: number) =>
  app.evaluate(({ webContents }, i) => {
    const c = webContents.fromId(i);
    return c && !c.isDestroyed() ? c.navigationHistory.canGoBack() : null;
  }, id);

/** Another app hands Chord a link while it runs (the OS starts Chord again, which passes it on). */
const handOver = (app: ElectronApplication, url: string) =>
  app.evaluate(({ app: electronApp }, u) => {
    electronApp.emit('second-instance', { preventDefault() {} }, ['chord', '--single-argument', u], process.cwd(), {});
  }, url);

/**
 * Click a link in a page with the mouse, as a person does, from main. Peek
 * cancels the page's own navigation, which Playwright would otherwise keep
 * waiting for on that page.
 */
async function clickLink(app: ElectronApplication, url: string, selector: string): Promise<void> {
  await app.evaluate(
    async ({ webContents }, [u, sel]) => {
      const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u)!;
      const at = (await c.executeJavaScript(
        `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
      )) as { x: number; y: number };
      c.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 });
      c.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    },
    [url, selector] as const,
  );
}

/** Each of Chord's windows: its title, its kind by its views' pages, and how many main and mini windows there are (for a failure). */
async function chordWindows(app: ElectronApplication): Promise<string> {
  const all = await app.evaluate(({ BaseWindow }) =>
    BaseWindow.getAllWindows().map((w) => ({
      id: w.id,
      title: w.getTitle(),
      visible: w.isVisible(),
      focused: w.isFocused(),
      urls: (w.contentView.children as Electron.WebContentsView[]).map((v) => (v.webContents && !v.webContents.isDestroyed() ? v.webContents.getURL() : '(gone)')),
    })),
  );
  const kind = (urls: string[]) => (urls.some(isShell) ? 'main' : urls.some(isMini) ? 'mini' : 'other');
  const lines = all.map((w) => `${w.id} "${w.title}" ${kind(w.urls)}${w.visible ? '' : ', hidden'}${w.focused ? ', focused' : ''}: ${w.urls.join(', ')}`);
  const count = (k: string) => all.filter((w) => kind(w.urls) === k).length;
  return `${lines.join('\n')}\n${count('main')} main, ${count('mini')} mini`;
}

const tabWith = (state: State, url: string) => nodeList(state).find((n) => n.kind === 'tab' && n.url === url);

test('a link from another app opens in a mini window, and Open in moves it into a chord with its history', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/home` }, ['--single-argument', `${site.origin}/a`]);
  try {
    const bar = await pageWhere(app, isMini);
    const page = await pageWhere(app, (url) => url === `${site.origin}/a`);
    // Launched just to open a link: only its mini window, not every window Chord had.
    expect(app.windows().some((p) => isShell(p.url()))).toBe(false);
    await expect(bar.getByTestId('mini-host')).toHaveText('127.0.0.1');
    const promote = bar.getByRole('button', { name: /^Open in/ });
    await expect(promote).toContainText('Personal');

    // Follow a link inside it: that's history the tab should keep.
    await page.locator('#next').click();
    await expect.poll(() => page.url()).toBe(`${site.origin}/b`);
    const id = (await contentsId(app, `${site.origin}/b`))!;

    await promote.click();
    const shell = await pageWhere(app, isShell);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' }).getByRole('treeitem').first()).toContainText('B');
    // The same page moved into the window, so Back still goes to A.
    expect(await contentsId(app, `${site.origin}/b`)).toBe(id);
    await expect.poll(() => canGoBack(app, id)).toBe(true);
    await expect.poll(() => app.windows().some((p) => isMini(p.url()))).toBe(false);
    const { windowId, state } = await snapshot(shell);
    const tab = tabWith(state, `${site.origin}/b`);
    expect(tab).toMatchObject({ section: 'today', chordId: state.windows[windowId]!.activeChordId });
    expect(state.windows[windowId]!.activeTab[state.windows[windowId]!.activeChordId]).toBe(tab!.id);

    // Another link while Chord runs: a mini window of its own. Closing it closes its page.
    await handOver(app, `${site.origin}/c`);
    await pageWhere(app, isMini);
    await pageWhere(app, (url) => url === `${site.origin}/c`);
    await expect
      .poll(() => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().some((w) => w.getTitle() === 'C')))
      .toBe(true);
    // If Chord's process ends here (seen on Windows CI only), say how, and what windows it had (#805).
    const ended = new Promise<string>((done) => app.process().once('exit', (code, signal) => done(`ended: exit code ${code}, signal ${signal}`)));
    const windowsBefore = await chordWindows(app);
    try {
      await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().find((w) => w.getTitle() === 'C')?.close());
      await expect.poll(() => contentsId(app, `${site.origin}/c`)).toBeNull();
    } catch (error) {
      const how = await Promise.race([ended, new Promise<string>((done) => setTimeout(() => done('still running after 5 s'), 5_000))]);
      throw new Error(`${(error as Error).message}\nChord's process: ${how}\nIts windows just before closing C:\n${windowsBefore}`, { cause: error });
    }
    expect(tabWith((await snapshot(shell)).state, `${site.origin}/c`)).toBeUndefined();

    // Settings → General: links from other apps can open as tabs instead.
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.getByRole('radiogroup', { name: 'Links from other apps open in' }).getByRole('radio', { name: 'New tab' }).click();
    await expect.poll(async () => (await snapshot(shell)).state.settings.externalLinks).toBe('tab');
    await handOver(app, `${site.origin}/d`);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' }).getByRole('treeitem').first()).toContainText('D');
    expect(app.windows().some((p) => isMini(p.url()))).toBe(false);
  } finally {
    await app.close();
  }
});

test('a site in Peek that asks for a password gets the sign-in box over Peek', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/pinned`, CHORD_E2E_HOOKS: '1' });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    const popover = await pageWhere(app, (url) => url.startsWith('chord://popover') || url.includes('/popover/index.html'));
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Pinned');
    await clickLink(app, `${site.origin}/pinned`, '#staff');
    await expect(overlay.getByRole('dialog', { name: /^Peek/ })).toBeVisible();
    const box = popover.getByRole('alertdialog', { name: `Sign in to ${site.other}` });
    await expect(box.locator('q')).toHaveText('Staff');
    await box.getByLabel('Username').fill('me');
    await box.getByLabel('Password').fill('secret');
    await box.getByRole('button', { name: 'Sign in' }).click();
    const staff = await pageWhere(app, (url) => url === `${site.other}/staff`);
    await expect.poll(() => staff.title()).toBe('Staff page');
    await expect(box).toBeHidden();
  } finally {
    await app.close();
  }
});

test('Peek’s DevTools, closed and opened at once, then Open as tab: the tab’s own DevTools open at once, and stay; closed and opened at once, again (#923)', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/pinned`, CHORD_E2E_HOOKS: '1' });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Pinned');
    const peek = overlay.getByRole('dialog', { name: /^Peek/ });
    await clickLink(app, `${site.origin}/pinned`, '#out');
    await expect(peek).toBeVisible();
    const tools = () =>
      app.evaluate(({ webContents }, u) => {
        const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u);
        const t = c?.devToolsWebContents;
        return t && !t.isDestroyed() && t.getURL().startsWith('devtools:') ? t.id : null;
      }, `${site.other}/other`);
    await runAction(shell, 'app.devtools');
    await expect.poll(tools, { message: 'Peek’s DevTools' }).not.toBeNull();
    const first = await tools();
    // F12 to close them, and F12 at once: they open again, once the first are gone (#923 r4, N2).
    await Promise.all([runAction(shell, 'app.devtools'), runAction(shell, 'app.devtools')]);
    await expect.poll(async () => { const t = await tools(); return t !== null && t !== first; }, { message: 'Peek’s DevTools again' }).toBe(true);
    const peeks = await tools();
    // The window they're in.
    const peeksWindow = await app.evaluate(({ BaseWindow }, id) => BaseWindow.getAllWindows().find((w) => w.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.id === id))?.id ?? null, peeks!);
    expect(peeksWindow).not.toBeNull();
    await peek.getByRole('button', { name: /Open as tab/ }).click();
    await expect(peek).toBeHidden();
    // F12 on the tab it's now: Peek's DevTools window goes, and the tab's open once it has (Electron's are let go of only
    // then).
    await runAction(shell, 'app.devtools');
    await expect.poll(async () => { const t = await tools(); return t !== null && t !== peeks; }, { message: 'the tab’s DevTools' }).toBe(true);
    const tabs = await tools();
    // Nothing of the old window's closes them as it goes: its DevTools page, and its window, gone; theirs still there.
    await expect
      .poll(
        () =>
          app.evaluate(({ BaseWindow, webContents }, [id, windowId]) => {
            const old = webContents.fromId(id);
            const window = BaseWindow.fromId(windowId);
            return (!old || old.isDestroyed()) && (!window || window.isDestroyed());
          }, [peeks!, peeksWindow!] as const),
        { message: 'Peek’s DevTools window gone' },
      )
      .toBe(true);
    expect(await tools()).toBe(tabs);
    // F12 to close the tab's, and F12 at once: they open again, once those are gone (#923 r5, S1).
    await Promise.all([runAction(shell, 'app.devtools'), runAction(shell, 'app.devtools')]);
    await expect.poll(async () => { const t = await tools(); return t !== null && t !== tabs; }, { message: 'the tab’s DevTools again' }).toBe(true);
  } finally {
    await app.close();
  }
});

test('a pinned tab’s link to another site opens in Peek: Esc or a click outside closes it, Open as tab keeps it', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/pinned`, CHORD_E2E_HOOKS: '1' });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    const tab = await pageWhere(app, (url) => url === `${site.origin}/pinned`);
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Pinned');
    const peek = overlay.getByRole('dialog', { name: /^Peek/ });

    // A link to the same site goes on in place, as always.
    await tab.locator('#same').click();
    await expect.poll(() => tab.url()).toBe(`${site.origin}/b`);
    await expect(peek).toBeHidden();
    await tab.goBack();
    await expect.poll(() => tab.url()).toBe(`${site.origin}/pinned`);

    // Another site: Peek, over the pinned page, which stays where it was.
    await clickLink(app, `${site.origin}/pinned`, '#out');
    await expect(peek).toBeVisible();
    await expect(peek).toContainText('localhost');
    const peekPage = await pageWhere(app, (url) => url === `${site.other}/other`);
    expect(tab.url()).toBe(`${site.origin}/pinned`);

    // Esc, in Peek's page, closes it; its page goes, and nothing was added to the sidebar.
    await expect.poll(() => peekPage.evaluate(() => document.hasFocus())).toBe(true);
    await app.evaluate(({ webContents }, u) => {
      const c = webContents.getAllWebContents().find((w) => w.getURL() === u)!;
      c.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      c.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    }, `${site.other}/other`);
    await expect(peek).toBeHidden();
    await expect.poll(() => contentsId(app, `${site.other}/other`)).toBeNull();
    expect(tabWith((await snapshot(shell)).state, `${site.other}/other`)).toBeUndefined();

    // A click outside the card closes it too.
    await clickLink(app, `${site.origin}/pinned`, '#out');
    await expect(peek).toBeVisible();
    await overlay.getByTestId('peek-scrim').click({ position: { x: 4, y: 4 } });
    await expect(peek).toBeHidden();

    // Open in Today: the page, with its own back stack, becomes the top Today tab.
    await clickLink(app, `${site.origin}/pinned`, '#out');
    await expect(peek).toBeVisible();
    const again = await pageWhere(app, (url) => url === `${site.other}/other`);
    await again.locator('#next').click();
    await expect(peek).toContainText('Other 2');
    const id = (await contentsId(app, `${site.other}/other2`))!;
    await peek.getByRole('button', { name: /Open as tab/ }).click();
    await expect(peek).toBeHidden();
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' }).getByRole('treeitem').first()).toContainText('Other 2');
    expect(await contentsId(app, `${site.other}/other2`)).toBe(id);
    await expect.poll(() => canGoBack(app, id)).toBe(true);
    const { windowId, state } = await snapshot(shell);
    expect(state.windows[windowId]!.activeTab[state.windows[windowId]!.activeChordId]).toBe(tabWith(state, `${site.other}/other2`)!.id);
    expect(tabWith(state, `${site.origin}/pinned`)).toMatchObject({ section: 'pinned' });

    // In a split, Peek floats over the pinned tab's pane, not the whole frame.
    const pinnedId = tabWith(state, `${site.origin}/pinned`)!.id;
    await dispatch(shell, { t: 'split.add', windowId, withId: pinnedId, url: `${site.origin}/b` });
    await pageWhere(app, (url) => url === `${site.origin}/b`);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: pinnedId });
    await expect.poll(async () => (await snapshot(shell)).state.windows[windowId]!.activeTab[state.windows[windowId]!.activeChordId]).toBe(pinnedId);
    await clickLink(app, `${site.origin}/pinned`, '#out');
    await expect(peek).toBeVisible();
    const paneOf = (url: string) =>
      app.evaluate(({ BaseWindow }, u) => {
        for (const w of BaseWindow.getAllWindows()) {
          const view = w.contentView.children.find((v) => 'webContents' in v && (v as Electron.WebContentsView).webContents.getURL() === u);
          if (view) return view.getBounds();
        }
        return null;
      }, url);
    const pane = (await paneOf(`${site.origin}/pinned`))!;
    // Two panes side by side: Peek sized to the whole frame wouldn't fit in one.
    expect(await paneOf(`${site.origin}/b`)).not.toEqual(pane);
    const card = (await peek.boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(pane.x);
    expect(card.x + card.width).toBeLessThanOrEqual(pane.x + pane.width + 1);
    await overlay.getByTestId('peek-scrim').click({ position: { x: 4, y: 4 } });
    await expect(peek).toBeHidden();

    // A private window has no pinned tabs, but any link can open in Peek from its menu; nothing of it is kept.
    // The window's own command bar, found first: since it loads after the shell paints, a private window's can come before it.
    const mainOverlay = await pageWhere(app, isOverlay);
    await runAction(shell, 'window.newPrivate');
    await expect.poll(() => app.windows().filter((p) => isOverlay(p.url())).length).toBe(2);
    const privateOverlay = app.windows().find((p) => isOverlay(p.url()) && p !== mainOverlay)!;
    await expect(privateOverlay.getByRole('dialog')).toBeVisible();
    await privateOverlay.getByRole('combobox').fill(`${site.origin}/private`);
    await privateOverlay.keyboard.press('Enter');
    const privateTab = await pageWhere(app, (url) => url === `${site.origin}/private`);
    const privateId = (await contentsId(app, `${site.origin}/private`))!;
    await privateTab.locator('#out').click({ button: 'right' });
    type Hooks = { chordTestHooks: { contextMenu(id: number): string[] | null; chooseContextMenuItem(id: number, label: string): void } };
    await expect
      .poll(() => app.evaluate((_electron, i) => (globalThis as unknown as Hooks).chordTestHooks.contextMenu(i), privateId))
      .toContain('Open link in Peek');
    await app.evaluate((_electron, i) => (globalThis as unknown as Hooks).chordTestHooks.chooseContextMenuItem(i, 'Open link in Peek'), privateId);
    const privatePeek = privateOverlay.getByRole('dialog', { name: /^Peek/ });
    await expect(privatePeek).toBeVisible();
    await pageWhere(app, (url) => url === `${site.other}/secret`);
    await expect(privatePeek).toContainText('Secret');
    // A normal window's Peek is history like any page; a private window's never is.
    const history = async (q: string) =>
      (
        await overlay.evaluate(
          (text) => (window as unknown as { chord: { history: { search(q: string): Promise<{ history: { url: string }[] }> } } }).chord.history.search(text),
          q,
        )
      ).history.map((h) => h.url);
    await expect.poll(() => history('localhost')).toContain(`${site.other}/other`);
    expect(await history('secret')).not.toContain(`${site.other}/secret`);
  } finally {
    await app.close();
  }
});

/**
 * Motion on, whatever the OS says (as perf.spec.ts' setMotion): main's reduced-motion setting replaced and announced,
 * and the overlay's own `prefers-reduced-motion` too, for Motion's `reducedMotion="user"`.
 */
async function motionOn(app: ElectronApplication, overlay: Page): Promise<void> {
  await app.evaluate(({ nativeTheme, systemPreferences }) => {
    systemPreferences.getAnimationSettings = () => ({ shouldRenderRichAnimation: true, scrollAnimationsEnabledBySystem: true, prefersReducedMotion: false, prefersAnimatedImagesStartPaused: false });
    nativeTheme.emit('updated');
  });
  await overlay.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(() => overlay.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(false);
}

/** A page's view in main, by its address: where it's placed in its window, in window pixels. */
const viewBounds = (app: ElectronApplication, url: string) =>
  app.evaluate(({ BaseWindow }, u) => {
    for (const w of BaseWindow.getAllWindows()) {
      const view = w.contentView.children.find((v) => 'webContents' in v && (v as Electron.WebContentsView).webContents.getURL() === u);
      if (view) return view.getBounds();
    }
    return null;
  }, url);

test('Peek moves and resizes: dragged, resized, remembered for the next Peek, and back to the center', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/pinned`, CHORD_E2E_HOOKS: '1' });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Pinned');
    const peek = overlay.getByRole('dialog', { name: /^Peek/ });
    const box = async () => {
      const b = (await peek.boundingBox())!;
      return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
    };
    type Box = Awaited<ReturnType<typeof box>>;
    // Peek's page sits in the card below its 40 px header (the interface at 100%: CSS pixels are window pixels).
    const pageIn = (card: Box) => ({ x: card.x, y: card.y + 40, width: card.width, height: card.height - 40 });
    const expectPageIn = (card: Box) => expect.poll(() => viewBounds(app, `${site.other}/other`)).toEqual(pageIn(card));
    const empty = overlay.locator('[title="Drag to move"]');
    const centerOf = async (target: typeof empty) => {
      const b = (await target.boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const press = async (at: { x: number; y: number }, by: { x: number; y: number }, during?: () => Promise<void>) => {
      await overlay.mouse.move(at.x, at.y);
      await overlay.mouse.down();
      await overlay.mouse.move(at.x + by.x / 2, at.y + by.y / 2, { steps: 6 });
      await overlay.mouse.move(at.x + by.x, at.y + by.y, { steps: 6 });
      await during?.();
      await overlay.mouse.up();
    };

    await clickLink(app, `${site.origin}/pinned`, '#out');
    await expect(peek).toBeVisible();
    await pageWhere(app, (url) => url === `${site.other}/other`);
    // Grown in from the click, at home: its page goes in once the card has landed.
    await expect.poll(async () => (await viewBounds(app, `${site.other}/other`))?.width ?? 0).toBeGreaterThan(0);
    // Home is where the card lands: measured once its entrance (growing from 92% of its size) is over. Main puts the
    // page in after the entrance's length, but a busy machine starts the entrance late, and a card measured while it
    // still grows is smaller than the page in it (#197).
    await expect.poll(() => peek.evaluate((card) => getComputedStyle(card).transform)).toBe('none');
    const home = await box();
    await expectPageIn(home);

    // Resized from its bottom-right corner (just outside the card: the page covers the card itself).
    await press({ x: home.x + home.width + 2, y: home.y + home.height + 2 }, { x: -300, y: -200 });
    const resized = { ...home, width: home.width - 300, height: home.height - 200 };
    expect(await box()).toEqual(resized);
    await expectPageIn(resized);

    // Dragged by the header's empty part: it lifts while it moves, and its page follows.
    await press(await centerOf(empty), { x: 120, y: 60 }, () => expect(peek).toHaveAttribute('data-lifted'));
    await expect(peek).not.toHaveAttribute('data-lifted');
    const moved = { ...resized, x: resized.x + 120, y: resized.y + 60 };
    expect(await box()).toEqual(moved);
    await expectPageIn(moved);
    // The site's name doesn't move it.
    await press(await centerOf(peek.getByText('localhost', { exact: true })), { x: 80, y: 80 });
    expect(await box()).toEqual(moved);

    // Dragged far past the window's corner: it stops inside the page area.
    await press(await centerOf(empty), { x: -3000, y: -3000 });
    const cornered = await box();
    expect(cornered).toMatchObject({ width: resized.width, height: resized.height });
    expect(cornered.x).toBeGreaterThanOrEqual(0);
    expect(cornered.y).toBeGreaterThanOrEqual(0);
    expect(cornered.x).toBeLessThan(home.x);
    expect(cornered.y).toBeLessThan(home.y);
    await expectPageIn(cornered);

    // Closed by ×, which still clicks: the next Peek opens where this one was left.
    await peek.getByRole('button', { name: 'Close Peek' }).click();
    await expect(peek).toBeHidden();
    await clickLink(app, `${site.origin}/pinned`, '#out');
    await expect(peek).toBeVisible();
    await expect.poll(box).toEqual(cornered);
    await expectPageIn(cornered);

    // A double-click on the header's empty part: back home, at the default size.
    const center = await centerOf(empty);
    await overlay.mouse.dblclick(center.x, center.y);
    await expect.poll(box).toEqual(home);
    await expectPageIn(home);

    // Esc, in Peek's page, closes it as before.
    await app.evaluate(({ webContents }, u) => {
      const c = webContents.getAllWebContents().find((w) => w.getURL() === u)!;
      c.focus();
      c.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      c.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    }, `${site.other}/other`);
    await expect(peek).toBeHidden();

    /** Peek opened from the pinned tab's link, its page in, its entrance over. */
    const openPeek = async () => {
      await clickLink(app, `${site.origin}/pinned`, '#out');
      await expect(peek).toBeVisible();
      const page = await pageWhere(app, (url) => url === `${site.other}/other`);
      await expect.poll(async () => (await viewBounds(app, `${site.other}/other`))?.width ?? 0).toBeGreaterThan(0);
      await expect.poll(() => peek.evaluate((card) => getComputedStyle(card).transform)).toBe('none');
      return page;
    };
    const tabsAt = async (url: string) => nodeList((await snapshot(shell)).state).filter((n) => n.kind === 'tab' && n.url === url).length;

    // #80: the overlay's own keys, after the chrome has drawn again (a drag) and in a second Peek: Esc closes this one.
    await openPeek();
    await press(await centerOf(empty), { x: -40, y: -30 });
    await overlay.keyboard.press('Escape');
    await expect(peek).toBeHidden();
    await expect.poll(() => contentsId(app, `${site.other}/other`)).toBeNull();
    const second = await openPeek();
    await second.locator('#next').click();
    await expect(peek).toContainText('Other 2');
    await overlay.keyboard.press('Escape');
    await expect(peek).toBeHidden();
    await expect.poll(() => contentsId(app, `${site.other}/other2`)).toBeNull();

    // #80: ⌘↵ / Ctrl+Enter in Peek's page while the card glides home: main grows the page, and the card stops on its way.
    // Motion on whatever the runner's OS says (Windows CI reduces it: the card would jump home, nothing to stop).
    await motionOn(app, overlay);
    await openPeek();
    await press(await centerOf(empty), { x: -3000, y: -3000 });
    // The card's place every few ms, on a timer: never on requestAnimationFrame, which a throttled view may not run.
    await overlay.evaluate(() => {
      const seen: { t: number; x: number; y: number }[] = [];
      (window as unknown as { seen: typeof seen }).seen = seen;
      setInterval(() => {
        const card = document.querySelector('[role="dialog"][aria-label^="Peek"]');
        if (!card) return;
        const r = card.getBoundingClientRect();
        seen.push({ t: performance.timeOrigin + performance.now(), x: Math.round(r.x), y: Math.round(r.y) });
      }, 4);
    });
    const seenNow = () => overlay.evaluate(() => (window as unknown as { seen: { t: number; x: number; y: number }[] }).seen);
    const homeAt = await centerOf(empty);
    await overlay.mouse.dblclick(homeAt.x, homeAt.y);
    // On its way: the card has left the corner (polled from here).
    await expect
      .poll(async () => {
        const seen = await seenNow();
        return seen.length > 1 && (seen.at(-1)!.x !== seen[0]!.x || seen.at(-1)!.y !== seen[0]!.y);
      }, { message: 'the card never left the corner after the double-click (no glide home)' })
      .toBe(true);
    // ⌘↵ on macOS, Ctrl+Enter elsewhere (peek.ts), read where main runs.
    const keyAt = await app.evaluate(({ webContents }, u) => {
      const c = webContents.getAllWebContents().find((w) => w.getURL() === u)!;
      const command = process.platform === 'darwin' ? 'meta' : 'control';
      c.focus();
      c.sendInputEvent({ type: 'keyDown', keyCode: 'Enter', modifiers: [command] });
      c.sendInputEvent({ type: 'keyUp', keyCode: 'Enter', modifiers: [command] });
      return Date.now();
    }, `${site.other}/other`);
    await expect(peek).toBeHidden();
    expect(await tabsAt(`${site.other}/other`)).toBe(1);
    const seen = await seenNow();
    const atKey = seen.filter((s) => s.t <= keyAt).at(-1)!;
    // A glide (about 300 ms) can be over before a slow machine's key arrives: then there's nothing to stop.
    test.skip(atKey.x === home.x && atKey.y === home.y, 'the glide was home before the key came');
    const last = seen.at(-1)!;
    expect({ x: last.x, y: last.y }, 'the card went on home as the page grew').not.toEqual({ x: home.x, y: home.y });
    let still = seen.length - 1;
    while (still > 0 && seen[still - 1]!.x === last.x && seen[still - 1]!.y === last.y) still--;
    expect(seen[still]!.t - keyAt, 'the card stopped within a few frames of the key').toBeLessThan(100);

    // #80: ⌘↵ / Ctrl+Enter in the overlay keeps the page as a tab, once. The pinned tab first: the kept page is the window's tab now.
    const kept = await snapshot(shell);
    await dispatch(shell, { t: 'tab.activate', windowId: kept.windowId, nodeId: tabWith(kept.state, `${site.origin}/pinned`)!.id });
    await expect.poll(async () => (await viewBounds(app, `${site.origin}/pinned`))?.width ?? 0).toBeGreaterThan(0);
    await clickLink(app, `${site.origin}/pinned`, '#out');
    await expect(peek).toBeVisible();
    await expect.poll(() => peek.evaluate((card) => getComputedStyle(card).transform)).toBe('none');
    // One more tab of the page: the one kept above is a tab already, at the same address.
    await overlay.keyboard.press('ControlOrMeta+Enter');
    await expect(peek).toBeHidden();
    await expect.poll(() => tabsAt(`${site.other}/other`)).toBe(2);
    await shell.waitForTimeout(300);
    expect(await tabsAt(`${site.other}/other`)).toBe(2);
  } finally {
    await app.close();
  }
});

test('a link route sends a site’s links to its chord, from other apps and the command bar, and Chord offers one', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/a` });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('A');
    const theme = { stops: [{ l: 0.72, c: 0.1, h: 200 }], grain: 0.2, appearance: 'auto' as const };
    await dispatch(shell, { t: 'chord.create', windowId: 'w', name: 'Work', icon: 'W', theme });
    const chordNamed = (state: State, name: string) => Object.values(state.chords).find((c) => c.name === name)!.id;
    const first = await snapshot(shell);
    const work = chordNamed(first.state, 'Work');
    const personal = chordNamed(first.state, 'Personal');
    await dispatch(shell, { t: 'chord.activate', windowId: 'w', chordId: personal });

    // Moving a site's pages to the same chord twice: Chord asks, once, and only then makes a route.
    for (const path of ['/other', '/other2']) {
      await visit(shell, overlay, `${site.other}${path}`);
      await expect(shell.getByRole('tree', { name: 'Unpinned tabs' }).getByRole('treeitem').first()).toContainText(path === '/other' ? 'Other' : 'Other 2');
      const { state } = await snapshot(shell);
      await shell.evaluate(
        ([nodeId, chordId]) => (window as unknown as { chord: { sidebar: { moveToChord(n: string, c: string): Promise<void> } } }).chord.sidebar.moveToChord(nodeId!, chordId!),
        [tabWith(state, `${site.other}${path}`)!.id, work],
      );
    }
    expect((await snapshot(shell)).state.linkRoutes).toEqual({});
    // On the move's own toast: a second line, under "Moved to Work" and its Undo.
    const moved = shell.getByRole('group').filter({ hasText: 'Always open localhost here?' });
    await expect(moved).toContainText('Moved to Work');
    await moved.getByRole('button', { name: 'Always' }).click();
    await expect.poll(async () => (await snapshot(shell)).state.linkRoutes['localhost']?.chordId).toBe(work);
    // Answered, the question goes; the move's Undo stays.
    await expect(shell.getByText('Always open localhost here?')).toBeHidden();
    await expect(shell.getByRole('group').filter({ hasText: 'Moved to Work' }).first().getByRole('button', { name: 'Undo' })).toBeVisible();

    // From another app: straight to Work, as a tab (a route skips the mini window).
    await handOver(app, `${site.other}/c`);
    await expect.poll(async () => tabWith((await snapshot(shell)).state, `${site.other}/c`)?.chordId).toBe(work);
    expect(app.windows().some((p) => isMini(p.url()))).toBe(false);
    const windowId = (await snapshot(shell)).windowId;
    await expect.poll(async () => (await snapshot(shell)).state.windows[windowId]!.activeChordId).toBe(work);

    // From the command bar, typed in Personal: it opens in Work, and the window goes there.
    await dispatch(shell, { t: 'chord.activate', windowId, chordId: personal });
    await visit(shell, overlay, `${site.other}/d`);
    await expect.poll(async () => tabWith((await snapshot(shell)).state, `${site.other}/d`)?.chordId).toBe(work);
    await expect.poll(async () => (await snapshot(shell)).state.windows[windowId]!.activeChordId).toBe(work);

    // Settings → General → Link routes lists them, adds one, and removes one.
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await expect(settings.getByRole('combobox', { name: 'Chord for localhost' })).toHaveValue(work);
    // An address, as pasted: the site's route. With a path, a route for that part of the site.
    const add = async (site: string) => {
      await settings.getByRole('textbox', { name: 'Site for a new route' }).fill(site);
      await settings.getByRole('combobox', { name: 'Chord for the new route' }).selectOption(personal);
      await settings.getByRole('button', { name: 'Add route' }).click();
    };
    await add('https://www.example.org/');
    await expect(settings.getByRole('combobox', { name: 'Chord for example.org' })).toHaveValue(personal);
    await add('example.org/Team/*');
    await expect(settings.getByRole('combobox', { name: 'Chord for example.org/team' })).toHaveValue(personal);
    await settings.getByRole('button', { name: 'Remove the route for localhost' }).click();
    await expect.poll(async () => Object.keys((await snapshot(shell)).state.linkRoutes).sort()).toEqual(['example.org', 'example.org/team']);
  } finally {
    await app.close();
  }
});
