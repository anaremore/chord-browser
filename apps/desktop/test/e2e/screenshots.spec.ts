/**
 * Screenshots (DESIGN.md §7.12), end to end: ⌘⇧2's capture mode over the
 * page, every kind (an element, picked by pointer and by ↑, an element
 * taller than the screen, a dragged area, what's on screen, the whole page),
 * the clipboard, the toast's Save, the recent list in the downloads panel,
 * Esc, and a private window's screenshots staying in memory. The page is
 * made of plain colored boxes, so each picture's size and color say it's the
 * right one.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { isOverlay, isSettings, isShell, launch, newPage, pageWhere, runAction, startSite, type Site } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

let site: Site;
test.beforeAll(async () => {
  site = await startSite({
    '/shot':
      '<title>Boxes</title><style>body { margin: 0 } #box { position: absolute; left: 100px; top: 80px; width: 200px; height: 120px; background: rgb(220, 40, 40) }' +
      ' #inner { margin: 20px; width: 100px; height: 40px; background: rgb(40, 40, 220) }' +
      ' #tall { position: absolute; left: 400px; top: 300px; width: 120px; height: 2000px; background: rgb(40, 160, 40) }</style>' +
      '<div id="box"><div id="inner"></div></div><div id="tall"></div>',
    // #499: a page with an element named after the picker's own state (Fable's round 1, B3).
    // #656: an app-like page: the document doesn't scroll; a list 3 screens long scrolls inside it, its last row red.
    '/panel':
      '<title>Panel</title><style>html, body { height: 100%; margin: 0; overflow: hidden } header { height: 60px; background: rgb(40, 160, 40) }' +
      // Its list sized by an inline !important style too (#657 r1, N3).
      '</style><header></header><div id="list" style="height: calc(100% - 60px) !important; overflow-y: auto !important">' +
      Array.from({ length: 30 }, (_, i) => `<div style="height: 80px; background: ${i === 29 ? 'rgb(220, 40, 40)' : i % 2 ? 'rgb(200, 200, 200)' : 'rgb(150, 150, 150)'}">Row ${i + 1}</div>`).join('') +
      '</div>',
    // #657 r1 (B1, B2): a strict style policy (no inline styles), a side nav scrolled beside the panel, and the page's own
    // count of what its policy refused.
    '/strict':
      `<meta http-equiv="Content-Security-Policy" content="style-src 'nonce-n657'; script-src 'unsafe-inline'"><title>Strict</title>` +
      '<style nonce="n657">html, body { height: 100%; margin: 0; overflow: hidden } header { height: 60px; background: rgb(40, 160, 40) }' +
      ' #row { display: flex; height: calc(100% - 60px) } #nav { width: 240px; overflow: auto } #list { flex: 1; overflow: auto }' +
      ' #nav div { height: 40px } #list div { height: 80px } .r0 { background: rgb(150, 150, 150) } .r1 { background: rgb(200, 200, 200) } .last { background: rgb(220, 40, 40) }</style>' +
      '<header></header><div id="row"><div id="nav">' + '<div class="r0">Nav</div>'.repeat(40) + '</div><div id="list">' +
      Array.from({ length: 30 }, (_, i) => `<div class="${i === 29 ? 'last' : i % 2 ? 'r1' : 'r0'}">Row ${i + 1}</div>`).join('') +
      '</div></div><script>window.refused = 0; document.addEventListener("securitypolicyviolation", () => window.refused++);</script>',
    // #657 r2 (B-1): an app shell that fades in once (`forwards`), and (S-2) a list whose height has a transition,
    // nothing scrolled.
    '/fade':
      '<title>Fade</title><style>html, body { height: 100%; margin: 0; overflow: hidden } #app { height: 100%; opacity: 0; animation: fin 0.2s forwards }' +
      ' @keyframes fin { to { opacity: 1 } } header { height: 60px; background: rgb(40, 160, 40) } #list { height: calc(100% - 60px); overflow: auto }</style>' +
      '<div id="app"><header></header><div id="list">' +
      Array.from({ length: 30 }, (_, i) => `<div style="height: 80px; background: ${i === 29 ? 'rgb(220, 40, 40)' : i % 2 ? 'rgb(200, 200, 200)' : 'rgb(150, 150, 150)'}">Row ${i + 1}</div>`).join('') +
      '</div></div>',
    // 25 rows, so its picture is told from the fade's by its height, with no clipboard cleared (Windows, #657 CI).
    '/settle':
      '<title>Settle</title><style>html, body { height: 100%; margin: 0; overflow: hidden } header { height: 60px; background: rgb(40, 160, 40) }' +
      ' #list { height: calc(100% - 60px); overflow: auto; transition: height 1s }</style><header></header><div id="list">' +
      Array.from({ length: 25 }, (_, i) => `<div style="height: 80px; background: ${i === 29 ? 'rgb(220, 40, 40)' : i % 2 ? 'rgb(200, 200, 200)' : 'rgb(150, 150, 150)'}">Row ${i + 1}</div>`).join('') +
      '</div>',
    '/named-shot': '<title>Named</title><style>body { margin: 0 } #box { position: absolute; left: 100px; top: 80px; width: 200px; height: 120px; background: rgb(220, 40, 40) }</style><div id="__chordShot" style="position: absolute; left: 400px; top: 300px; width: 60px; height: 40px; background: rgb(40, 160, 40)"></div><div id="box"></div>',
  });
});
test.afterAll(() => site.server.close());

/** The clipboard's picture: its size and its first pixel (RGB), read in main. */
const clipboardImage = (app: ElectronApplication) =>
  app.evaluate(async ({ clipboard, nativeImage }) => {
    const items = await clipboard.read();
    const item = items.find((i) => i.types.includes('image/png'));
    if (!item) return null;
    const blob = (await item.getType('image/png')) as Blob;
    const image = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
    const bitmap = image.toBitmap();
    const [b, g, r] = bitmap;
    // And its bottom row's middle pixel.
    const { width, height } = image.getSize();
    const at = ((height - 1) * width + Math.floor(width / 2)) * 4;
    return { ...image.getSize(), rgb: [r, g, b], bottom: [bitmap[at + 2], bitmap[at + 1], bitmap[at]] };
  });

/** Where the page is in the overlay (UI units), from capture mode's clear pane. */
const paneOf = (overlay: Page) =>
  overlay.evaluate(() => {
    const pane = document.querySelector('[role="dialog"][aria-label="Take a screenshot"] > div')!.getBoundingClientRect();
    return { x: pane.x, y: pane.y, width: pane.width, height: pane.height };
  });

async function startCapture(shell: Page, overlay: Page) {
  await runAction(shell, 'page.screenshot');
  const dialog = overlay.getByRole('dialog', { name: 'Take a screenshot' });
  await expect(dialog).toBeVisible();
  return { dialog, pane: await paneOf(overlay) };
}

test('⌘⇧2: an element by pointer or ↑, one taller than the screen, an area, what’s on screen, the whole page; the toast saves it, and the recent list copies and deletes', async () => {
  const downloads = mkdtempSync(join(tmpdir(), 'chord-downloads-'));
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/shot`, CHORD_DOWNLOADS_DIR: downloads });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Boxes');
    const toast = shell.getByRole('region', { name: 'Notifications' }).getByRole('group', { name: 'Screenshot copied' });

    // Hover picks the element under the pointer; ↑ goes to its parent; a click takes it.
    let { dialog, pane } = await startCapture(shell, overlay);
    await overlay.mouse.move(pane.x + 150, pane.y + 110);
    await expect(dialog).toContainText('div#inner · 100 × 40');
    await overlay.keyboard.press('ArrowUp');
    await expect(dialog).toContainText('div#box · 200 × 120');
    await overlay.mouse.click(pane.x + 150, pane.y + 110);
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => clipboardImage(app)).toMatchObject({ width: 200, height: 120, rgb: [220, 40, 40] });
    await expect(toast).toBeVisible();

    // The toast's Save puts it in Downloads, as a finished download.
    await toast.getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => readdirSync(downloads).filter((f) => /^Screenshot .+\.png$/.test(f)).length).toBe(1);
    const saved = readdirSync(downloads).find((f) => f.endsWith('.png'))!;
    expect(readFileSync(join(downloads, saved)).subarray(1, 4).toString()).toBe('PNG');

    // An element taller than the screen: the whole of it, past the bottom.
    ({ dialog, pane } = await startCapture(shell, overlay));
    await overlay.mouse.move(pane.x + 450, pane.y + 350);
    await expect(dialog).toContainText('div#tall · 120 × 2000');
    await overlay.mouse.click(pane.x + 450, pane.y + 350);
    await expect.poll(() => clipboardImage(app)).toMatchObject({ width: 120, height: 2000, rgb: [40, 160, 40] });

    // A dragged area: just that.
    ({ dialog, pane } = await startCapture(shell, overlay));
    await overlay.mouse.move(pane.x + 110, pane.y + 90);
    await overlay.mouse.down();
    await overlay.mouse.move(pane.x + 170, pane.y + 130, { steps: 4 });
    await overlay.mouse.up();
    await expect.poll(() => clipboardImage(app)).toMatchObject({ width: 60, height: 40, rgb: [220, 40, 40] });

    // V: what's on screen, the page's viewport without its scrollbar (as Screenboard takes it).
    const page = await pageWhere(app, (url) => url === `${site.origin}/shot`);
    const viewport = await page.evaluate(() => ({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }));
    ({ dialog, pane } = await startCapture(shell, overlay));
    await overlay.keyboard.press('v');
    await expect.poll(async () => (await clipboardImage(app))?.width).toBe(viewport.width);
    expect((await clipboardImage(app))?.height).toBe(viewport.height);

    // F: the whole page, down to the bottom of the tall box.
    ({ dialog, pane } = await startCapture(shell, overlay));
    await overlay.keyboard.press('f');
    await expect.poll(async () => (await clipboardImage(app))?.height).toBe(2300);

    // Esc: nothing taken.
    ({ dialog } = await startCapture(shell, overlay));
    await overlay.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // The recent list, newest first: copy one again, delete one, then clear them.
    await shell.getByRole('button', { name: /^Downloads/ }).click();
    const panel = overlay.getByRole('dialog', { name: 'Downloads' });
    const shots = panel.getByRole('region', { name: 'Screenshots' });
    await expect(shots.getByRole('listitem')).toHaveCount(5);
    await expect(shots.getByRole('listitem').first()).toContainText(/just now · \d+ × 2300/);
    await shots.getByRole('listitem').last().getByRole('button', { name: /^Copy screenshot/ }).click();
    await expect.poll(() => clipboardImage(app)).toMatchObject({ width: 200, height: 120 });
    await shots.getByRole('listitem').first().getByRole('button', { name: /^Delete screenshot/ }).click();
    await expect(shots.getByRole('listitem')).toHaveCount(4);
    await shots.getByRole('button', { name: 'Clear' }).click();
    await expect(shots).toHaveCount(0);
    await overlay.keyboard.press('Escape');

    // At 150% page zoom: the same element, under the pointer where it now is, at its zoomed size.
    await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL() === url)!.setZoomFactor(1.5), `${site.origin}/shot`);
    ({ dialog, pane } = await startCapture(shell, overlay));
    await overlay.mouse.move(pane.x + 250, pane.y + 180);
    await expect(dialog).toContainText('div#inner · 100 × 40');
    await overlay.mouse.click(pane.x + 250, pane.y + 180);
    await expect.poll(() => clipboardImage(app)).toMatchObject({ width: 150, height: 60, rgb: [40, 40, 220] });

    // "Keep recent screenshots" off: none is kept, and the list is gone.
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.evaluate(() => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ keepScreenshots: false }));
    await shell.getByRole('treeitem', { name: 'Boxes' }).click();
    ({ dialog } = await startCapture(shell, overlay));
    await overlay.keyboard.press('v');
    await expect(toast).toBeVisible();
    await shell.getByRole('button', { name: /^Downloads/ }).click();
    await expect(overlay.getByRole('dialog', { name: 'Downloads' })).toBeVisible();
    await expect(overlay.getByRole('region', { name: 'Screenshots' })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('Full page on a page that scrolls inside a panel: the whole list, down to its last row; the page left as it was (#656)', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/panel` });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Panel');
    const page = await pageWhere(app, (url) => url === `${site.origin}/panel`);
    // Scrolled partway, as you'd be: what the page is like now, to compare after.
    const state = () =>
      page.evaluate(() => {
        const list = document.getElementById('list')!;
        return { top: list.scrollTop, height: list.clientHeight, styles: [document.documentElement, document.body, list].map((e) => e.getAttribute('style')) };
      });
    await page.evaluate(() => void (document.getElementById('list')!.scrollTop = 500));
    const before = await state();
    expect(before.top).toBe(500);
    const screen = await page.evaluate(() => innerHeight);

    await startCapture(shell, overlay);
    await overlay.keyboard.press('f');
    // The header and the whole list (60 + 30 × 80): more than 3 screens, the last row at the bottom.
    await expect.poll(async () => (await clipboardImage(app))?.height).toBe(60 + 30 * 80);
    expect((await clipboardImage(app))?.height).toBeGreaterThan(3 * screen);
    expect(await clipboardImage(app)).toMatchObject({ rgb: [40, 160, 40], bottom: [220, 40, 40] });
    // Scrolled where it was, at its own size, no style left on anything.
    expect(await state()).toEqual(before);
  } finally {
    await app.close();
  }
});

test('Full page under a strict style policy, a side nav scrolled beside the panel: the whole panel, every scroll back, nothing refused (#657 r1)', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/strict` });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Strict');
    const page = await pageWhere(app, (url) => url === `${site.origin}/strict`);
    const state = () =>
      page.evaluate(() => {
        const [nav, list] = [document.getElementById('nav')!, document.getElementById('list')!];
        const all = [document.documentElement, document.body, ...document.querySelectorAll('body *')];
        return {
          scrolls: [nav.scrollTop, list.scrollTop],
          heights: [nav.clientHeight, list.clientHeight],
          // A style attribute, or a capture's own mark (`data-v` and a random word, #657 r2).
          touched: all.filter((e) => e.hasAttribute('style') || [...e.attributes].some((x) => /^data-v[0-9a-f]{12}$/.test(x.name))).length,
          refused: (window as unknown as { refused: number }).refused,
        };
      });
    await page.evaluate(() => {
      document.getElementById('nav')!.scrollTop = 300;
      document.getElementById('list')!.scrollTop = 500;
    });
    const before = await state();
    expect(before).toMatchObject({ scrolls: [300, 500], touched: 0, refused: 0 });

    await startCapture(shell, overlay);
    await overlay.keyboard.press('f');
    // The header and the whole panel, its last row at the bottom.
    await expect.poll(async () => (await clipboardImage(app))?.height).toBe(60 + 30 * 80);
    expect(await clipboardImage(app)).toMatchObject({ bottom: [220, 40, 40] });
    // Both scrolls back (the nav stretched with its row meanwhile), nothing left on any element, and nothing the
    // page's policy had to refuse (a report-uri would have sent it). On a miss, what's on each element says why.
    const details = () =>
      page.evaluate(() =>
        ['html', 'body', '#row', '#nav', '#list'].map((q) => {
          const e = document.querySelector(q)!;
          return `${q} ${[...e.attributes].map((x) => x.name).join(',')} h=${Math.round(e.getBoundingClientRect().height)} top=${e.scrollTop}`;
        }),
      );
    console.log('PROBE657 strict', JSON.stringify(await app.evaluate(() => (globalThis as Record<string, unknown>)['probeShotDiag'])));
    expect(await state(), JSON.stringify(await details())).toEqual(before);
  } finally {
    await app.close();
  }
});

test('Full page on a page that faded in, and on a list whose height animates: the page as it shows, and back at its size at once (#657 r2)', async () => {
  test.setTimeout(120_000);
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/fade` });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Fade');
    // Faded in: the picture shows it as it is (its header on top), never the fade's start, a blank page.
    const fade = await pageWhere(app, (url) => url === `${site.origin}/fade`);
    await expect.poll(() => fade.evaluate(() => getComputedStyle(document.getElementById('app')!).opacity)).toBe('1');
    await startCapture(shell, overlay);
    await overlay.keyboard.press('f');
    await expect.poll(async () => (await clipboardImage(app))?.height).toBe(60 + 30 * 80);
    expect(await clipboardImage(app)).toMatchObject({ rgb: [40, 160, 40], bottom: [220, 40, 40] });
    // Nor does the fade play again.
    expect(await fade.evaluate(() => getComputedStyle(document.getElementById('app')!).opacity)).toBe('1');

    // A list whose height animates, nothing scrolled: drawn whole (never mid-transition), and at its size right after.
    await fade.evaluate((url) => void (location.href = url), `${site.origin}/settle`);
    const settle = await pageWhere(app, (url) => url === `${site.origin}/settle`);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Settle');
    const height = () => settle.evaluate(() => document.getElementById('list')!.getBoundingClientRect().height);
    const before = await height();
    await startCapture(shell, overlay);
    await overlay.keyboard.press('f');
    await new Promise((r) => setTimeout(r, 4000));
    console.log('PROBE657 fade+settle at 4 s', JSON.stringify(await app.evaluate(() => (globalThis as Record<string, unknown>)['probeShotDiag'])));
    await new Promise((r) => setTimeout(r, 40_000));
    console.log('PROBE657 fade+settle at 44 s', JSON.stringify(await app.evaluate(() => (globalThis as Record<string, unknown>)['probeShotDiag'])));
    await expect.poll(async () => (await clipboardImage(app))?.height).toBe(60 + 25 * 80);
    expect(await height()).toBe(before);
  } finally {
    await app.close();
  }
});

test('↑ before any pick, with a page element named after the picker’s own state, outlines nothing (#499)', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/named-shot` });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Named');
    // The pointer outside the page pane as capture opens (over the sidebar), so no hover picks first (Fable's recipe).
    await app.evaluate(({ BaseWindow, screen }) => {
      const at = screen.getCursorScreenPoint();
      const win = BaseWindow.getAllWindows().find((w) => w.isVisible())!;
      const { width, height } = win.getBounds();
      win.setBounds({ x: at.x - 120, y: at.y - 200, width, height });
    });
    const { dialog, pane } = await startCapture(shell, overlay);
    // A hover outside the page pane: it returns before the hit, so nothing is picked yet.
    await overlay.mouse.move(Math.max(1, pane.x - 40), pane.y + 100);
    await overlay.waitForTimeout(300);
    await overlay.keyboard.press('ArrowUp');
    await overlay.waitForTimeout(800);
    await expect(dialog).not.toContainText('div#');
    await overlay.keyboard.press('Escape');
  } finally {
    await app.close();
  }
});

test('a private window’s screenshots stay in memory, listed only there, and none is written to the profile', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/shot` }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Boxes');
    await runAction(shell, 'window.newPrivate');
    const privateShell = await newPage(app, isShell, [shell]);
    const privateOverlay = await newPage(app, isOverlay, [overlay]);
    await expect(privateShell.getByText('This window is private.')).toBeVisible();
    await privateShell.evaluate(() => (window as unknown as { chord: { overlay: { open(m: string): Promise<void> } } }).chord.overlay.open('new'));
    await privateOverlay.keyboard.type(`${site.origin}/shot`);
    await privateOverlay.keyboard.press('Enter');
    await expect(privateShell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Boxes');

    await runAction(privateShell, 'page.screenshot');
    await expect(privateOverlay.getByRole('dialog', { name: 'Take a screenshot' })).toBeVisible();
    await privateOverlay.keyboard.press('v');
    await expect(privateShell.getByRole('region', { name: 'Notifications' }).getByRole('group', { name: 'Screenshot copied' })).toBeVisible();

    // Listed in the private window's panel, not the normal one's; nothing on disk.
    await privateShell.getByRole('button', { name: /^Downloads/ }).click();
    await expect(privateOverlay.getByRole('region', { name: 'Screenshots' }).getByRole('listitem')).toHaveCount(1);
    await shell.getByRole('button', { name: /^Downloads/ }).click();
    await expect(overlay.getByRole('dialog', { name: 'Downloads' })).toBeVisible();
    await expect(overlay.getByRole('region', { name: 'Screenshots' })).toHaveCount(0);
    const dir = join(profile, 'Screenshots');
    expect(existsSync(dir) ? readdirSync(dir).filter((f) => !f.startsWith('index')) : []).toEqual([]);
  } finally {
    await app.close();
  }
});
