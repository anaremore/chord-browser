/**
 * Settings at a large interface size (DESIGN.md §10, #737): the window grows with it, and on every page, whatever
 * room is left, no text is squeezed, nothing is cut off, and nothing scrolls sideways (layout-kit.ts).
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { dispatch, isSettings, isShell, launch, pageWhere, runAction, where } from './a11y-kit';
import { layoutFindings } from './layout-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

/** Each page of Settings, by its name in the list, with something it draws once it has what it shows. */
const PAGES: { name: string; ready(page: Page): ReturnType<Page['getByText']> }[] = [
  { name: 'General', ready: (p) => p.getByRole('heading', { name: 'Default browser' }) },
  { name: 'Appearance', ready: (p) => p.getByRole('radiogroup', { name: 'Interface size' }) },
  { name: 'Motion', ready: (p) => p.getByRole('switch', { name: 'Blend chord colors' }) },
  { name: 'Privacy', ready: (p) => p.getByRole('radiogroup', { name: 'Proxy for every chord' }) },
  { name: 'Passwords', ready: (p) => p.getByText('Passphrase', { exact: true }) },
  { name: 'Effects', ready: (p) => p.getByRole('radiogroup', { name: 'Effects on every site' }) },
  { name: 'Site permissions', ready: (p) => p.getByText('Sites you allow or block show up here.') },
  { name: 'Extensions', ready: (p) => p.getByText('No extensions yet.') },
  { name: 'Your data', ready: (p) => p.getByRole('heading', { name: 'From another browser' }) },
  { name: 'Assistant', ready: (p) => p.getByRole('heading', { name: 'On this computer' }) },
  { name: 'Agents', ready: (p) => p.getByRole('heading', { name: 'Set up' }) },
  { name: 'Keyboard shortcuts', ready: (p) => p.getByRole('searchbox', { name: 'Find a shortcut' }) },
  { name: 'About', ready: (p) => p.getByRole('button', { name: 'Report an issue' }) },
];

/** What a page opens into: its forms, which have layouts of their own. Each puts the page back. */
const WITHIN: Record<string, { name: string; open(page: Page): Promise<void>; close(page: Page): Promise<void> }[]> = {
  Appearance: [
    {
      name: 'the theme editor',
      open: async (p) => {
        await p.getByRole('button', { name: 'Create theme' }).dispatchEvent('click');
        await expect(p.getByRole('slider', { name: 'Color 1' })).toBeVisible();
      },
      close: (p) => p.getByRole('button', { name: 'Cancel' }).dispatchEvent('click'),
    },
    {
      name: 'importing a theme',
      open: async (p) => {
        await p.getByRole('main').getByRole('button', { name: 'Import', exact: true }).dispatchEvent('click');
        await expect(p.getByRole('textbox', { name: 'Theme code' })).toBeVisible();
      },
      close: (p) => p.getByRole('button', { name: 'Cancel' }).dispatchEvent('click'),
    },
  ],
  Privacy: [
    {
      name: 'a proxy’s fields, and a chord’s own',
      open: async (p) => {
        await p.getByRole('radiogroup', { name: 'Proxy for every chord' }).getByRole('radio', { name: /^A proxy server/ }).dispatchEvent('click');
        await p.getByRole('button', { name: /, proxy for Personal$/ }).dispatchEvent('click');
        await expect(p.getByRole('radiogroup', { name: 'Proxy for Personal' })).toBeVisible();
      },
      close: (p) => p.getByRole('button', { name: /, proxy for Personal$/ }).dispatchEvent('click'),
    },
  ],
  Passwords: [
    {
      name: 'adding a password',
      open: async (p) => {
        await p.getByRole('button', { name: 'Add a password…' }).dispatchEvent('click');
        await expect(p.getByRole('form', { name: 'Add a password' })).toBeVisible();
      },
      close: (p) => p.getByRole('form', { name: 'Add a password' }).getByRole('button', { name: 'Cancel' }).dispatchEvent('click'),
    },
  ],
  'Your data': [
    {
      name: 'exporting',
      open: async (p) => {
        await p.getByRole('button', { name: 'Export…' }).dispatchEvent('click');
        await expect(p.getByRole('group', { name: 'Export your data' })).toBeVisible();
      },
      close: (p) => p.getByRole('button', { name: 'Export…' }).dispatchEvent('click'),
    },
    {
      name: 'turning on sync',
      open: async (p) => {
        await p.getByRole('button', { name: 'Turn on sync…' }).dispatchEvent('click');
        await expect(p.getByRole('group', { name: 'Turn on sync' })).toBeVisible();
      },
      close: (p) => p.getByRole('button', { name: 'Turn on sync…' }).dispatchEvent('click'),
    },
  ],
  'Keyboard shortcuts': [
    {
      name: 'recording a key',
      open: async (p) => {
        await p.locator('[data-action="view.find"]').getByRole('button', { name: /^Add another key/ }).dispatchEvent('click');
        await expect(p.getByText('Press keys…')).toBeVisible();
      },
      close: (p) => p.keyboard.press('Escape'),
    },
  ],
};

const settingsWindow = (app: ElectronApplication) =>
  app.evaluate(({ BaseWindow, screen }) => {
    const window = BaseWindow.getAllWindows().find((w) => w.getTitle() === 'Chord Settings')!;
    const [width, height] = window.getSize() as [number, number];
    const [minWidth, minHeight] = window.getMinimumSize() as [number, number];
    return { width, height, minWidth, minHeight, screen: screen.getDisplayMatching(window.getBounds()).workAreaSize };
  });

/**
 * Resize the Settings window, and wait for its page (at `scale`) to have the new width, so nothing is measured at the
 * old one. `anySize` first lifts its smallest size, as on a screen too small for that.
 */
async function resizeSettings(app: ElectronApplication, settings: Page, scale: number, width: number, height: number, anySize = false): Promise<void> {
  await app.evaluate(
    ({ BaseWindow }, [w, h, any]) => {
      const window = BaseWindow.getAllWindows().find((x) => x.getTitle() === 'Chord Settings')!;
      if (any) window.setMinimumSize(1, 1);
      window.setSize(w as number, h as number);
    },
    [width, height, anySize] as const,
  );
  await expect.poll(() => settings.evaluate(() => innerWidth)).toBeLessThanOrEqual(Math.ceil(width / scale) + 2);
}

/** The window at `scale`: as big as at 100% times as much, and its smallest size too, up to the screen. */
async function expectWindow(app: ElectronApplication, scale: number): Promise<void> {
  // Soft, as the pages' are: a window that doesn't follow still has its pages measured.
  await expect.soft
    .poll(async () => {
      const w = await settingsWindow(app);
      const fit = (width: number, height: number) => [Math.min(Math.round(width * scale), w.screen.width), Math.min(Math.round(height * scale), w.screen.height)];
      const [size, min] = [fit(860, 620), fit(640, 440)];
      const near = Math.abs(w.width - size[0]!) <= 3 && Math.abs(w.height - size[1]!) <= 3;
      return near && w.minWidth === min[0] && w.minHeight === min[1] ? 'fits' : `${JSON.stringify(w)}, wanted ${size} and at least ${min}`;
    })
    .toBe('fits');
}

/** Every page of Settings, and what they open into, measured where the window is. */
async function expectEveryPageToFit(settings: Page, at: string): Promise<void> {
  const nav = settings.getByRole('navigation', { name: 'Settings sections' });
  const fits = async (what: string) => {
    await settings.evaluate(() => document.fonts.ready);
    // Soft: every page is measured, so one run lists all that doesn't fit.
    await expect.soft.poll(() => layoutFindings(settings), { message: `${what}, ${at}`, timeout: 3_000 }).toEqual([]);
  };
  for (const { name, ready } of PAGES) {
    // Clicked through the DOM: where the list doesn't fit, the measure says so, not a click that can't land.
    await nav.getByRole('button', { name, exact: true }).dispatchEvent('click');
    await expect(ready(settings)).toBeVisible();
    await fits(name);
    for (const within of WITHIN[name] ?? []) {
      await within.open(settings);
      await fits(`${name}, ${within.name}`);
      await within.close(settings);
    }
  }
}

test('at 150% Settings’ window grows to fit, and every page fits whatever room it gets', async () => {
  test.setTimeout(300_000);
  const app = await launch({ CHORD_HOME_URL: 'about:blank' });
  try {
    const shell = await pageWhere(app, isShell);
    // Made up, to fill the rows that name things: a chord with a long name.
    const { windowId } = await where(shell);
    await dispatch(shell, { t: 'chord.create', windowId, name: 'Weekend gardening plans', icon: 'W', theme: { stops: [{ l: 0.7, c: 0.1, h: 150 }], grain: 0.2, appearance: 'auto' } });

    await runAction(shell, 'app.settings');
    let settings = await pageWhere(app, isSettings);
    await expect(settings.getByRole('heading', { level: 1, name: 'General' })).toBeVisible();
    await expectWindow(app, 1);

    // Changed while it's open, the window follows.
    const set = (value: unknown) => settings.evaluate((s) => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set(s), value);
    await set({ uiScale: 1.5 });
    await expectWindow(app, 1.5);

    // And one opened at the size starts that way.
    await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().find((w) => w.getTitle() === 'Chord Settings')?.close());
    await expect.poll(() => app.windows().some((p) => isSettings(p.url()))).toBe(false);
    await runAction(shell, 'app.settings');
    settings = await pageWhere(app, isSettings);
    await expect(settings.getByRole('heading', { level: 1, name: 'General' })).toBeVisible();
    await expectWindow(app, 1.5);
    // Pages swap at once, so each is measured as it stays.
    await set({ motion: { commandBar: false, tabMoves: false } });

    await expectEveryPageToFit(settings, 'at its opening size');

    const { minWidth, minHeight } = await settingsWindow(app);
    await resizeSettings(app, settings, 1.5, minWidth, minHeight);
    await expectEveryPageToFit(settings, 'at its smallest');

    // A screen too small for that, or a window manager that doesn't ask: the layout still goes by the room there is.
    await resizeSettings(app, settings, 1.5, 800, 600, true);
    await expectEveryPageToFit(settings, 'on a screen of 800 × 600');
  } finally {
    await app.close();
  }
});
