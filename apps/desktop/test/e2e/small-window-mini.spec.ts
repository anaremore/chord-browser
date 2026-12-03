/**
 * A mini window at a large interface size (DESIGN.md §10): its smallest width grows with it, and its bar keeps the
 * site's name, whole, however long the chord's is: you can always see which site you're on.
 */
import { expect, test, type ElectronApplication } from '@playwright/test';
import { closeSettings, dispatch, isMini, isSettings, isShell, launch, pageWhere, runAction, startSite, where, type Site } from './a11y-kit';
import { layoutFindings } from './layout-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

let site: Site;
test.beforeAll(async () => {
  site = await startSite({ '/': '<title>First page</title><p>One.</p>', '/other': '<title>Other</title><p>Another site.</p>' });
});
test.afterAll(() => site.server.close());

const miniWindow = (app: ElectronApplication) =>
  app.evaluate(({ BaseWindow, screen }) => {
    const window = BaseWindow.getAllWindows().find((w) => w.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL().includes('mini')))!;
    const [width] = window.getSize() as [number, number];
    const [minWidth] = window.getMinimumSize() as [number, number];
    return { width, minWidth, screen: screen.getDisplayMatching(window.getBounds()).workAreaSize.width };
  });

test('at 150% a mini window at its smallest still says which site you’re on', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const shell = await pageWhere(app, isShell);
    // Made up, to crowd the bar: Open in names the chord you're in.
    const { windowId } = await where(shell);
    await dispatch(shell, { t: 'chord.create', windowId, name: 'Weekend gardening plans', icon: 'W', theme: { stops: [{ l: 0.7, c: 0.1, h: 150 }], grain: 0.2, appearance: 'auto' } });

    // A link from another app, at 100%, with its window as small as it goes.
    await app.evaluate(({ app: electronApp }, url) => {
      electronApp.emit('second-instance', { preventDefault() {} }, ['chord', '--single-argument', url], process.cwd(), {});
    }, `${site.other}/other`);
    const bar = await pageWhere(app, isMini);
    const host = bar.getByTestId('mini-host');
    await expect(host).toHaveText('localhost');
    await expect.poll(async () => (await miniWindow(app)).minWidth).toBe(420);
    await app.evaluate(({ BaseWindow }) => {
      BaseWindow.getAllWindows()
        .find((w) => w.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL().includes('mini')))!
        .setSize(420, 320);
    });
    const whole = () => host.evaluate((el) => (el.scrollWidth <= el.clientWidth + 1 && el.clientWidth > 0 ? 'whole' : `${el.scrollWidth} in ${el.clientWidth}`));
    await expect.soft.poll(whole, { message: 'at 100%' }).toBe('whole');

    // The interface grows while it's that small, and the window with it.
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.evaluate(() => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ uiScale: 1.5 }));
    await closeSettings(app);
    await expect.soft
      .poll(async () => {
        const w = await miniWindow(app);
        const wide = Math.min(630, w.screen);
        return w.minWidth === wide && w.width >= wide - 3 ? 'fits' : JSON.stringify(w);
      })
      .toBe('fits');
    await expect.soft.poll(whole, { message: 'at 150%' }).toBe('whole');
    // Nothing in the bar is cut off; the chord's long name gives way with an ellipsis.
    await expect.soft.poll(async () => (await layoutFindings(bar)).filter((f) => f.kind !== 'squeezed')).toEqual([]);
  } finally {
    await app.close();
  }
});
