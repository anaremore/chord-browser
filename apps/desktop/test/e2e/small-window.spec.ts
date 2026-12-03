/**
 * The browser window at a large interface size (DESIGN.md §10): its smallest height grows with it, so Chord's views
 * keep the height they have at 100%. At its smallest the sidebar still shows tabs, whole and uncovered, and the
 * assistant's question can be answered.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { closeSettings, dispatch, fakeClaude, fixtureExtension, isSettings, isShell, launch, leavePlaying, pageWhere, runAction, startSite, where, type Site } from './a11y-kit';
import { mediaPage } from '../fixtures/media';
import { layoutFindings } from './layout-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

let site: Site;
test.beforeAll(async () => {
  site = await startSite({
    '/': '<title>First page</title><p>One.</p>',
    '/second': '<title>Second page</title><p>Two.</p>',
    '/third': '<title>Third page</title><p>Three.</p>',
    '/song': mediaPage({ title: 'Song page', track: { title: 'Chord Song', artist: 'The Notes', album: 'Triads' } }),
  });
});
test.afterAll(() => site.server.close());

const browserWindow = (app: ElectronApplication) =>
  app.evaluate(({ BaseWindow, screen }) => {
    const window = BaseWindow.getAllWindows().find((w) => w.getTitle() !== 'Chord Settings')!;
    const [width, height] = window.getSize() as [number, number];
    const [minWidth, minHeight] = window.getMinimumSize() as [number, number];
    return { width, height, minWidth, minHeight, screen: screen.getDisplayMatching(window.getBounds()).workAreaSize };
  });

const resizeBrowser = (app: ElectronApplication, width: number, height: number) =>
  app.evaluate(
    ({ BaseWindow }, [w, h]) => BaseWindow.getAllWindows().find((x) => x.getTitle() !== 'Chord Settings')!.setSize(w!, h!),
    [width, height] as const,
  );

async function setInterfaceSize(app: ElectronApplication, shell: Page, uiScale: number): Promise<void> {
  await runAction(shell, 'app.settings');
  const settings = await pageWhere(app, isSettings);
  await settings.evaluate((s) => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ uiScale: s }), uiScale);
  await closeSettings(app);
}

/** On screen whole, with nothing over its middle: what a pointer there would reach. */
const reachable = (target: Locator) =>
  target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.left < 0 || r.bottom > innerHeight + 1 || r.right > innerWidth + 1) return 'outside the window';
    for (const y of [r.top + 2, r.top + r.height / 2, r.bottom - 2]) {
      const hit = document.elementFromPoint(r.left + r.width / 2, y);
      if (!hit || !el.contains(hit)) return `covered by ${hit?.textContent?.slice(0, 40) ?? 'nothing'}`;
    }
    return 'reachable';
  });

test('at 150% the smallest browser window still shows tabs, and the assistant’s question', async () => {
  test.setTimeout(120_000);
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch({
    CHORD_HOME_URL: `${site.origin}/`,
    CHORD_LOAD_EXTENSION: fixtureExtension,
    CHORD_ASSISTANT_CLAUDE: fakeClaude,
    CHORD_ASSISTANT_CODEX: resolve(config, 'no-codex'),
    CLAUDE_CONFIG_DIR: config,
  });
  try {
    const shell = await pageWhere(app, isShell);
    const unpinned = shell.getByRole('tree', { name: 'Unpinned tabs' });
    await expect(unpinned).toContainText('First page');
    const { windowId } = await where(shell);
    for (const path of ['/second', '/third']) await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}${path}` });
    await expect(unpinned.getByRole('treeitem')).toHaveCount(3);
    // Something left playing: the Now playing card, the tallest thing under the tabs.
    await leavePlaying(app, shell, `${site.origin}/song`);
    await expect(shell.getByRole('group', { name: 'Now playing' })).toContainText('Chord Song');

    // At 100%, the smallest it always was. Then the interface grows while it's that small, and the window with it.
    await expect.poll(async () => (await browserWindow(app)).minHeight).toBe(480);
    await resizeBrowser(app, 720, 480);
    await expect.poll(async () => (await browserWindow(app)).height).toBeLessThanOrEqual(483);
    await setInterfaceSize(app, shell, 1.5);
    const fits = async () => {
      const w = await browserWindow(app);
      const tall = Math.min(720, w.screen.height);
      return w.minWidth === 720 && w.minHeight === tall && w.height >= tall - 3 ? 'fits' : JSON.stringify(w);
    };
    // Soft from here: a window that doesn't grow still has its sidebar and assistant looked at.
    await expect.soft.poll(fits).toBe('fits');

    const { minWidth, minHeight } = await browserWindow(app);
    await resizeBrowser(app, minWidth, minHeight);
    await expect.poll(() => shell.evaluate(() => innerHeight)).toBeLessThanOrEqual(Math.ceil(minHeight / 1.5) + 2);
    await expect.soft.poll(() => reachable(shell.getByRole('button', { name: /^New tab/ }))).toBe('reachable');
    for (const row of [0, 1]) await expect.soft.poll(() => reachable(unpinned.getByRole('treeitem').nth(row))).toBe('reachable');
    await expect.soft.poll(() => layoutFindings(shell, 'nav[aria-label="Sidebar"]')).toEqual([]);

    await runAction(shell, 'assistant.toggle');
    const panel = shell.getByRole('complementary', { name: 'Assistant' });
    await panel.getByRole('button', { name: 'Use this' }).first().click();
    await panel.getByRole('button', { name: 'Got it' }).click();
    const input = panel.getByRole('textbox', { name: 'Message' });
    await input.fill('list my tabs');
    await input.press('Enter');
    const question = panel.getByRole('group', { name: 'Asking permission' });
    await expect(question).toBeVisible({ timeout: 15_000 });
    await expect.soft.poll(() => reachable(question.getByRole('button', { name: 'Allow once' }))).toBe('reachable');
  } finally {
    await app.close();
  }
});
