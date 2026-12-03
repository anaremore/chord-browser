/**
 * Chord's cards in a small window at a large interface size (DESIGN.md §10): in the browser window at its smallest, at
 * 150%, each card over the page, the command bar, the extensions list and Peek stay inside the window, with nothing cut
 * off (layout-kit.ts).
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { clickLink, closeSettings, dispatch, fixtureExtension, isOverlay, isPopover, isSettings, isShell, launch, pageWhere, runAction, startSite, where, type Site } from './a11y-kit';
import { layoutFindings } from './layout-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

let site: Site;
test.beforeAll(async () => {
  site = await startSite({
    '/': '<title>First page</title><p>A chord is three notes played together.</p>',
    '/second': '<title>A second page with a rather long title about gardening in spring</title><p>Two.</p>',
    '/pinned': '<title>Pinned</title><p><a id="out" href="http://localhost:{port}/other">Elsewhere</a></p>',
    '/other': '<title>Other</title><p>Another site.</p>',
    '/meet': '<title>Meet</title><button id="share">Share</button><script>document.getElementById("share").onclick = () => navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });</script>',
    '/login': '<title>Sign in</title><form action="/session" method="post"><input id="u" name="email" type="email" aria-label="Email"><input id="p" name="password" type="password" aria-label="Password"><button>Sign in</button></form>',
    '/session': '<title>Welcome</title><p>Signed in.</p>',
  });
});
test.afterAll(() => site.server.close());

/** The popover's view, where main put it: inside the browser window, or how far past. */
const popoverInWindow = (app: ElectronApplication) =>
  app.evaluate(({ BaseWindow }) => {
    for (const window of BaseWindow.getAllWindows()) {
      const { width, height } = window.getContentBounds();
      for (const view of window.contentView.children as Electron.WebContentsView[]) {
        if (!view.webContents?.getURL().includes('popover') || !view.getVisible()) continue;
        const b = view.getBounds();
        return b.x >= 0 && b.y >= 0 && b.x + b.width <= width && b.y + b.height <= height ? 'inside' : `${JSON.stringify(b)} in ${width} × ${height}`;
      }
    }
    return 'not shown';
  });

/** What doesn't fit in `within` of a page: only what's cut off or scrolls sideways (names cut short by an ellipsis are fine here). */
const cut = async (page: Page, within?: string) => (await layoutFindings(page, within)).filter((f) => f.kind !== 'squeezed');

test('at 150% in the smallest browser window, Chord’s cards, command bar, extensions list and Peek stay inside it', async () => {
  test.setTimeout(180_000);
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, CHORD_LOAD_EXTENSION: fixtureExtension, CHORD_E2E_HOOKS: '1', CHORD_E2E_NO_KEYRING: '1' });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    const popover = await pageWhere(app, isPopover);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('First page');
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.evaluate(() => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ uiScale: 1.5, searchSuggestions: false }));
    await closeSettings(app);
    await app.evaluate(({ BaseWindow }) => {
      const window = BaseWindow.getAllWindows().find((w) => w.getTitle() !== 'Chord Settings')!;
      const [width, height] = window.getMinimumSize() as [number, number];
      window.setSize(width, height);
    });
    await expect.poll(() => shell.evaluate(() => innerWidth)).toBeLessThanOrEqual(482);
    // Its full smallest height, 480 of Chord's: a screen too short for that (headless Weston's 640) gives it less.
    const tall = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize.height >= 720);

    const { windowId } = await where(shell);
    const open = async (path: string) => {
      await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}${path}` });
      const page = await pageWhere(app, (url) => url === `${site.origin}${path}`);
      await page.waitForLoadState();
      return page;
    };
    // Soft throughout: one run lists everything that doesn't fit.
    const cardFits = async (what: string) => {
      await expect.soft.poll(() => popoverInWindow(app), { message: what }).toBe('inside');
      await expect.soft.poll(() => cut(popover), { message: what }).toEqual([]);
    };

    await runAction(shell, 'view.find');
    await expect(popover.getByRole('search', { name: 'Find in page' })).toBeVisible();
    await cardFits('find');
    await popover.keyboard.press('Escape');

    const second = await open('/second');
    await second.evaluate(() => void Notification.requestPermission());
    const prompt = popover.getByRole('alertdialog');
    await expect(prompt).toBeVisible();
    await cardFits('permission prompt');
    await prompt.getByRole('button', { name: 'Block' }).dispatchEvent('click');
    await expect(prompt).toHaveCount(0);

    await runAction(shell, 'effects.open');
    const effects = popover.getByRole('dialog', { name: /^Effects on / });
    await expect(effects).toBeVisible();
    await cardFits('Effects');
    await effects.getByRole('button', { name: 'Close Effects' }).dispatchEvent('click');
    await expect(effects).toHaveCount(0);

    const meet = await open('/meet');
    await meet.locator('#share').click();
    const picker = popover.getByRole('alertdialog', { name: /^Choose what to share with/ });
    await expect(picker).toBeVisible();
    await cardFits('share picker');
    await picker.getByRole('button', { name: 'Cancel' }).dispatchEvent('click');
    await expect(picker).toHaveCount(0);

    const login = await open('/login');
    await login.fill('#u', 'ada@example.com');
    await login.fill('#p', 'made-up-password-1');
    await login.press('#p', 'Enter');
    const save = popover.getByRole('dialog', { name: /^Save this password for/ });
    await expect(save).toBeVisible({ timeout: 15_000 });
    await cardFits('save password');
    await save.getByRole('button', { name: /Not now|Close/ }).first().dispatchEvent('click');

    await runAction(shell, 'tab.new');
    await expect(overlay.getByRole('combobox')).toBeFocused();
    await overlay.keyboard.type('se');
    await expect(overlay.getByRole('option').first()).toBeVisible();
    const bar = overlay.getByRole('dialog', { name: 'New tab' });
    await expect.soft.poll(() => bar.evaluate((el) => (el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth + 1 ? 'between the sides' : JSON.stringify(el.getBoundingClientRect()))), { message: 'command bar' }).toBe('between the sides');
    // All of it where the window has its height: its list of results doesn't scroll, so a shorter one can't hold it.
    if (tall) await expect.soft.poll(() => cut(overlay), { message: 'command bar' }).toEqual([]);
    await overlay.keyboard.press('Escape');

    await shell.getByRole('button', { name: 'Extensions' }).first().click();
    const extensions = overlay.getByRole('dialog', { name: 'Extensions' });
    await expect(extensions).toBeVisible();
    await expect.soft.poll(() => cut(overlay), { message: 'extensions list' }).toEqual([]);
    await overlay.keyboard.press('Escape');
    await expect(extensions).toHaveCount(0);

    await open('/pinned');
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Pinned');
    await clickLink(app, `${site.origin}/pinned`, '#out');
    const peek = overlay.getByRole('dialog', { name: /^Peek/ });
    await expect(peek).toBeVisible();
    await expect.soft.poll(() => cut(overlay), { message: 'Peek' }).toEqual([]);
    // And its page stays under its bar, inside the window.
    await expect.soft
      .poll(() =>
        app.evaluate(({ BaseWindow }) => {
          for (const window of BaseWindow.getAllWindows()) {
            const { width, height } = window.getContentBounds();
            for (const view of window.contentView.children as Electron.WebContentsView[]) {
              if (!view.webContents?.getURL().endsWith('/other')) continue;
              const b = view.getBounds();
              return b.x >= 0 && b.x + b.width <= width && b.y + b.height <= height && b.width >= 500 ? 'inside' : `${JSON.stringify(b)} in ${width} × ${height}`;
            }
          }
          return 'not shown';
        }),
      )
      .toBe('inside');
    await peek.getByRole('button', { name: 'Close Peek' }).click({ timeout: 5_000 });
    await expect(peek).toBeHidden();
  } finally {
    await app.close();
  }
});
