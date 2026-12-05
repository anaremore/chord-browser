/**
 * What an extension's own pages ask (#750): its popup and its own window have Chord's card over them, as any page has
 * (#240, #144), and nothing of the system's opens. A popup is often smaller than the card, so it grows while it asks.
 *
 * Electron's own box named nobody, answered `prompt` by itself, and left an extension's window with unsaved changes with
 * no way to close it.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { capturesDir, closeSettings, dispatch, isSettings, isShell, launch, pageWhere, runAction, startSite, type Site } from './a11y-kit';
import { failOnMainErrors } from './main-errors';
import { systemPointer, systemPointerAvailable } from './system-pointer';

failOnMainErrors();
test.describe.configure({ timeout: 120_000 });

let site: Site;
test.beforeAll(async () => {
  site = await startSite({ '/': '<title>Notes</title><h1>Notes</h1>' });
});
test.afterAll(() => site.server.close());

const FILES: Record<string, string> = {
  'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Asker', version: '1.0', permissions: ['storage'], action: { default_popup: 'popup.html', default_title: 'Asker' } }),
  'popup.html': '<!doctype html><title>Popup</title><body style="width:180px;margin:12px;font:14px sans-serif"><h3 style="margin:0 0 8px">Asker</h3><input id=i style="width:150px"> <a id=again href="popup.html?clicked">again</a><script src="page.js"></script>',
  'own.html': '<!doctype html><title>Own window</title><body style="font:14px sans-serif"><h3>Own window</h3><input id=i><script src="page.js"></script>',
  // Unsaved changes, once you've typed. And one that asks as it loads, when it's told to.
  'page.js': `i.oninput = () => { window.unsaved = true; };
    addEventListener('beforeunload', (e) => { if (window.unsaved) e.preventDefault(); });
    if (localStorage.atOnce) { delete localStorage.atOnce; document.title = 'heard ' + confirm('As it loads'); }`,
};
const ID = /^chrome-extension:\/\/[a-p]{32}\//;
const isCard = (url: string) => url.startsWith('chord://dialog') || url.includes('/dialog/index.html');
const at = (app: ElectronApplication, name: string) => app.windows().find((p) => !p.isClosed() && ID.test(p.url()) && p.url().endsWith(name));
const gone = (app: ElectronApplication, name: string) => expect.poll(() => Boolean(at(app, name)), { message: `${name} is gone` }).toBe(false);

async function open(): Promise<{ app: ElectronApplication; shell: Page }> {
  const dir = mkdtempSync(join(tmpdir(), 'chord-e2e-ext-'));
  for (const [file, body] of Object.entries(FILES)) writeFileSync(join(dir, file), body);
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, CHORD_LOAD_EXTENSION: dir });
  // Playwright keeps out of the pages' dialogs.
  const leave = (page: Page) => void page.on('dialog', () => undefined);
  app.on('window', leave);
  for (const page of app.windows()) leave(page);
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { nativeBoxes: number };
    g.nativeBoxes = 0;
    dialog.showMessageBox = (() => (g.nativeBoxes++, Promise.resolve({ response: 0, checkboxChecked: false }))) as never;
    dialog.showMessageBoxSync = (() => (g.nativeBoxes++, 0)) as never;
  });
  const shell = await pageWhere(app, isShell);
  await (await pageWhere(app, (url) => url === `${site.origin}/`)).waitForLoadState();
  return { app, shell };
}
const nativeBoxes = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { nativeBoxes: number }).nativeBoxes);
/** Ends Chord with nothing asked, whatever a page still has. */
const end = async (app: ElectronApplication) => {
  const closed = app.waitForEvent('close');
  await app.evaluate(({ app: chord }) => void setTimeout(() => chord.exit(0), 0)).catch(() => undefined);
  await closed;
};

/**
 * Its window in front, as a hand's click on the button puts it: Playwright's click doesn't, and a popup asked for while another of
 * Chord's windows is in front never shows (#413).
 */
const toFront = (app: ElectronApplication, shell: Page) =>
  expect
    .poll(() =>
      app.evaluate(({ BaseWindow }, url) => {
        const own = BaseWindow.getAllWindows().find((w) => w.contentView.children.some((v) => (v as { webContents?: { getURL(): string } }).webContents?.getURL() === url));
        // The window manager brings it a moment later (X11).
        if (own && !own.isFocused()) own.focus();
        return own?.isFocused() ?? false;
      }, shell.url()),
    )
    .toBe(true);
const button = (shell: Page) => shell.locator('[data-placement="sidebar"]').getByRole('button', { name: 'Asker' });
async function popup(app: ElectronApplication, shell: Page): Promise<Page> {
  // (Pressed while it's open, or right after it closed for a click elsewhere, its button only closes it.)
  await expect(async () => {
    if (!at(app, '/popup.html')) {
      await toFront(app, shell);
      await button(shell).click({ timeout: 5000 });
    }
    await expect.poll(() => Boolean(at(app, '/popup.html')), { timeout: 3000 }).toBe(true);
  }).toPass({ timeout: 30_000 });
  const page = at(app, '/popup.html')!;
  await page.waitForLoadState();
  // In place, at its own size, with the keyboard.
  await expect.poll(async () => (await popupBox(app))?.x ?? -1).toBeGreaterThanOrEqual(0);
  return page;
}
async function ownWindow(app: ElectronApplication, shell: Page): Promise<Page> {
  const from = await popup(app, shell);
  await from.evaluate(() => void (globalThis as unknown as { chrome: { windows: { create(o: object): Promise<unknown> } } }).chrome.windows.create({ url: 'own.html', type: 'popup', width: 420, height: 400 })).catch(() => undefined);
  const page = await pageWhere(app, (url) => ID.test(url) && url.endsWith('/own.html'));
  await page.waitForLoadState();
  return page;
}
/** Type in it, as a hand does: Chromium and Chord ask only about a page that's been used. */
async function edit(page: Page): Promise<void> {
  await page.click('#i');
  await page.keyboard.type('more');
}

const ask = (page: Page, kind: 'alert' | 'confirm' | 'prompt', message: string, text = '') => ({
  heard: page
    .evaluate(([k, m, t]) => (window as unknown as Record<string, (m: string, t: string) => unknown>)[k!]!(m!, t!) ?? 'nothing', [kind, message, text])
    .catch((error: Error) => `gone: ${error.message.split('\n')[0]}`),
});
/** What the cards there are say. */
const cards = async (app: ElectronApplication) => {
  const all = app.windows().filter((p) => !p.isClosed() && isCard(p.url()));
  const said = await Promise.all(all.map((p) => p.evaluate(() => document.querySelector('[role=alertdialog]')?.textContent ?? '').catch(() => '')));
  return all.map((card, i) => ({ card, said: said[i]! })).filter((c) => c.said);
};
/** The one card there is, saying this, ready to be answered. */
async function cardSaying(app: ElectronApplication, words: string, yes = 'OK'): Promise<Page> {
  await expect.poll(async () => (await cards(app)).map((c) => c.said.includes(words)), { timeout: 10_000, message: `one card, that says ${words}` }).toEqual([true]);
  const { card } = (await cards(app))[0]!;
  await expect(card.getByRole('button', { name: yes })).toBeEnabled();
  return card;
}
/** The same, with another card up too. */
async function cardAmong(app: ElectronApplication, words: string): Promise<Page> {
  const found = async () => (await cards(app)).find((c) => c.said.includes(words))?.card;
  await expect.poll(async () => Boolean(await found()), { timeout: 10_000, message: `a card that says ${words}` }).toBe(true);
  return (await found())!;
}
const noCard = (app: ElectronApplication) => expect.poll(async () => (await cards(app)).length).toBe(0);

type Box = { x: number; y: number; width: number; height: number };
/** The popup's view, and the card just above it, in its window. */
const boxes = (app: ElectronApplication) =>
  app.evaluate(({ BaseWindow }) => {
    type V = Electron.View & { webContents?: Electron.WebContents };
    const views = BaseWindow.getAllWindows().flatMap((w) => w.contentView.children as V[]);
    const i = views.findIndex((v) => v.webContents?.getURL().endsWith('/popup.html'));
    const above = views[i + 1];
    const card = i >= 0 && above?.webContents?.getURL().includes('dialog') && above.getVisible() ? above.getBounds() : null;
    return { popup: i < 0 ? null : views[i]!.getBounds(), card };
  });
const popupBox = async (app: ElectronApplication): Promise<Box | null> => (await boxes(app)).popup;
const focused = (app: ElectronApplication) => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL() ?? 'nothing');
const inWindow = (app: ElectronApplication, box: Box) =>
  app.evaluate(({ BaseWindow }, b) => BaseWindow.getAllWindows().some((w) => b.x >= 0 && b.y >= 0 && b.x + b.width <= w.getContentBounds().width && b.y + b.height <= w.getContentBounds().height), box);

/** The window as it is on the screen (X11 and Windows). */
async function shot(app: ElectronApplication, name: string): Promise<void> {
  if (!systemPointerAvailable) return;
  const png = await app.evaluate(async ({ desktopCapturer, screen, BaseWindow }) => {
    const b = (BaseWindow.getFocusedWindow() ?? BaseWindow.getAllWindows()[0]!).getBounds();
    const { size } = screen.getDisplayMatching(b);
    const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const [x, y] = [Math.max(0, b.x), Math.max(0, b.y)];
    return source!.thumbnail.crop({ x, y, width: Math.min(b.width, size.width - x), height: Math.min(b.height, size.height - y) }).toPNG().toString('base64');
  });
  mkdirSync(capturesDir, { recursive: true });
  writeFileSync(join(capturesDir, name), Buffer.from(png, 'base64'));
}

test('its popup: the card says which extension asks, over the popup, which grows for it and is as it was after; each answer goes back', async () => {
  const { app, shell } = await open();
  try {
    const page = await popup(app, shell);
    const small = (await popupBox(app))!;
    expect([small.width < 340, small.height < 280]).toEqual([true, true]);
    for (const [kind, press, heard] of [['alert', 'OK', 'nothing'], ['confirm', 'OK', true], ['confirm', 'Cancel', false], ['prompt', 'OK', 'typed'], ['prompt', 'Cancel', 'nothing']] as const) {
      const words = `${kind}, then ${press}`;
      const question = ask(page, kind, words, 'suggested');
      const card = await cardSaying(app, words);
      await expect(card.getByRole('alertdialog', { name: /Asker/ })).toBeVisible();
      const asking = await boxes(app);
      expect(asking.popup).toMatchObject({ width: 340, height: 280 });
      expect(asking.card).toEqual(asking.popup);
      expect(await inWindow(app, asking.popup!)).toBe(true);
      // All of the card is there, whatever it offers.
      expect(await card.evaluate(() => { const r = document.querySelector('[role=alertdialog]')!.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; })).toBe(true);
      expect(isCard(await focused(app))).toBe(true);
      if (kind === 'prompt' && press === 'OK') await card.getByRole('textbox').fill('typed');
      await card.getByRole('button', { name: press }).click();
      expect(await question.heard).toBe(heard);
      await noCard(app);
      await expect.poll(() => popupBox(app)).toEqual(small);
      expect(await focused(app)).toBe(page.url());
    }
    // Esc in the card is Cancel; the popup stays, and its own Esc closes it.
    const question = ask(page, 'confirm', 'Then Esc');
    await (await cardSaying(app, 'Then Esc')).keyboard.press('Escape');
    expect(await question.heard).toBe(false);
    await noCard(app);
    await expect.poll(() => popupBox(app)).toEqual(small);
    expect(await nativeBoxes(app)).toBe(0);

    // At another interface size, its card is bigger, and so is the room for it.
    await runAction(shell, 'app.settings');
    await (await pageWhere(app, isSettings)).evaluate(() => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ uiScale: 1.5 }));
    await closeSettings(app);
    if (at(app, '/popup.html')) await button(shell).click();
    await gone(app, '/popup.html');
    void ask(await popup(app, shell), 'prompt', 'Bigger');
    await cardSaying(app, 'Bigger');
    expect(await popupBox(app)).toMatchObject({ width: 510, height: 420 });
  } finally {
    await end(app);
  }
});

test('its popup, as you look away while it asks, as its extension goes, as it goes elsewhere and as it closes by itself: no card is left, and it asks nothing about leaving', async () => {
  const { app, shell } = await open();
  try {
    let page = await popup(app, shell);
    if (systemPointerAvailable) {
      const question = ask(page, 'confirm', 'A click elsewhere');
      await cardSaying(app, 'A click elsewhere');
      const pointer = await systemPointer(app);
      const { width } = await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]!.getContentBounds());
      await pointer.move(width - 120, 200);
      await pointer.down();
      await pointer.up();
      pointer.close();
      await gone(app, '/popup.html');
      await noCard(app);
      expect(await question.heard).not.toBe(true);
      // Its process isn't left waiting: the next one opens, and asks.
      page = await popup(app, shell);
    }
    // It goes elsewhere by itself, with changes, then closes by itself, with more.
    await edit(page);
    await page.evaluate(() => void setTimeout(() => (location.href = 'popup.html?next'), 0));
    await expect.poll(() => at(app, '/popup.html?next')?.title().catch(() => '')).toBe('Popup');
    page = at(app, '/popup.html?next')!;
    await edit(page);
    expect(await cards(app)).toEqual([]);
    await page.evaluate(() => void setTimeout(() => window.close(), 0));
    await gone(app, '/popup.html?next');
    expect(await cards(app)).toEqual([]);

    // One that asks as it loads, before it could say its size: there for that, then at its own.
    page = await popup(app, shell);
    const own = (await popupBox(app))!;
    await page.evaluate(() => void (localStorage['atOnce'] = '1'));
    await button(shell).click();
    await gone(app, '/popup.html');
    await button(shell).click();
    const card = await cardSaying(app, 'As it loads');
    expect(await popupBox(app)).toMatchObject({ width: 340, height: 280 });
    await card.getByRole('button', { name: 'OK' }).click();
    await expect.poll(() => at(app, '/popup.html')?.title().catch(() => '')).toBe('heard true');
    await expect.poll(() => popupBox(app)).toEqual(own);

    // Its extension is taken out while it asks.
    void ask(at(app, '/popup.html')!, 'confirm', 'Removed');
    await cardSaying(app, 'Removed');
    await remove(app, shell);
    await gone(app, '/popup.html');
    await noCard(app);
    expect(await nativeBoxes(app)).toBe(0);
  } finally {
    await end(app);
  }
});

test('the tab behind its popup asks too: the keyboard stays in the popup, and in the card over it, and the tab’s card has it once the popup goes', async () => {
  test.skip(process.env['XDG_SESSION_TYPE'] === 'wayland', 'a card has the keyboard only in the window in front; headless Weston has none');
  const { app, shell } = await open();
  try {
    const tab = app.windows().find((p) => p.url() === `${site.origin}/`)!;
    /** What's said where the keyboard is, from main: to Playwright every page has focus. */
    const typingIn = () =>
      app.evaluate(({ webContents }) => {
        const now = webContents.getFocusedWebContents();
        // (A page that waits in its own question answers no script.)
        if (!now || !now.getURL().includes('dialog')) return now?.getURL() ?? 'nowhere';
        return now.mainFrame.executeJavaScript('document.querySelector("[role=alertdialog]")?.textContent ?? "an empty card"') as Promise<string>;
      });
    const press = (keyCode: string) => app.evaluate(({ webContents }, k) => { for (const type of ['rawKeyDown', ...(k === 'Return' ? (['char'] as const) : []), 'keyUp'] as const) webContents.getFocusedWebContents()?.sendInputEvent({ type, keyCode: k }); }, keyCode);
    /** Long enough for a card that looks every 80 ms. */
    const aMoment = () => shell.waitForTimeout(600);
    const keys = (text: string) =>
      app.evaluate(({ webContents }, t) => {
        for (const keyCode of t) for (const type of ['keyDown', 'char', 'keyUp'] as const) webContents.getFocusedWebContents()!.sendInputEvent({ type, keyCode });
      }, text);
    for (const first of ['the tab', 'the popup'] as const) {
      const page = await popup(app, shell);
      await page.evaluate(() => document.getElementById('i')!.focus());
      let ofPopup: ReturnType<typeof ask> | undefined;
      let ofTab: ReturnType<typeof ask>;
      if (first === 'the tab') {
        // It asks while the popup is open…
        ofTab = ask(tab, 'confirm', 'From the tab');
        await cardAmong(app, 'From the tab');
        await aMoment();
        expect(await focused(app)).toBe(page.url());
        await keys('mine');
        await expect(page.locator('#i')).toHaveValue('mine');
        ofPopup = ask(page, 'confirm', 'From the popup');
        await cardAmong(app, 'From the popup');
      } else {
        // …and while the popup's own card is up.
        ofPopup = ask(page, 'confirm', 'From the popup');
        await cardAmong(app, 'From the popup');
        ofTab = ask(tab, 'confirm', 'From the tab');
        await cardAmong(app, 'From the tab');
      }
      await aMoment();
      const card = await cardAmong(app, 'From the popup');
      expect(await typingIn()).toContain('From the popup');
      await expect(card.getByRole('button', { name: 'OK' })).toBeEnabled();
      await press('Return');
      expect(await ofPopup.heard).toBe(true);
      await aMoment();
      expect(await focused(app)).toBe(page.url());
      // The popup goes: the tab's card is next.
      await press('Escape');
      await gone(app, '/popup.html');
      await cardSaying(app, 'From the tab');
      await expect.poll(typingIn).toContain('From the tab');
      await press('Return');
      expect(await ofTab.heard).toBe(true);
      await noCard(app);
    }
  } finally {
    await end(app);
  }
});

test('its popup that keeps asking: stopped, it’s answered unseen, until a click of yours there loads it again', async () => {
  const { app, shell } = await open();
  try {
    let page = await popup(app, shell);
    const first = ask(page, 'confirm', 'One');
    await (await cardSaying(app, 'One')).getByRole('button', { name: 'OK' }).click();
    expect(await first.heard).toBe(true);
    await noCard(app);
    const second = ask(page, 'confirm', 'Two');
    const card = await cardSaying(app, 'Two');
    await card.getByRole('checkbox').check();
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await second.heard).toBe(true);
    await noCard(app);
    expect(await ask(page, 'confirm', 'Three').heard).toBe(false);
    // By itself it's still stopped.
    await page.waitForTimeout(1200);
    await page.evaluate(() => void setTimeout(() => (location.href = 'popup.html?itself'), 0));
    await expect.poll(() => at(app, '?itself')?.title().catch(() => '')).toBe('Popup');
    page = at(app, '?itself')!;
    expect(await ask(page, 'confirm', 'Four').heard).toBe(false);
    await page.click('#again');
    await expect.poll(() => at(app, '?clicked')?.title().catch(() => '')).toBe('Popup');
    page = at(app, '?clicked')!;
    const fifth = ask(page, 'confirm', 'Five');
    await (await cardSaying(app, 'Five')).getByRole('button', { name: 'OK' }).click();
    expect(await fifth.heard).toBe(true);
  } finally {
    await end(app);
  }
});

/** Take the extension out, as Settings does. */
async function remove(app: ElectronApplication, shell: Page): Promise<void> {
  await runAction(shell, 'app.settings');
  const id = new URL(app.windows().find((p) => ID.test(p.url()))!.url()).host;
  await (await pageWhere(app, isSettings)).evaluate((ext) => (window as unknown as { chord: { extensions: { remove(profileId: string, id: string): Promise<void> } } }).chord.extensions.remove('default', ext), id);
}

test('its own window: each question is Chord’s card; with changes, closing it, going elsewhere and Quit ask first, Stay keeps them, Leave does it', async () => {
  const { app, shell } = await open();
  let ended = false;
  app.on('close', () => (ended = true));
  const close = () => app.evaluate(({ BrowserWindow }) => void setTimeout(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/own.html'))!.close(), 0));
  const leaveCard = () => cardSaying(app, 'Leave this page?', 'Leave');
  try {
    let page = await ownWindow(app, shell);
    for (const [kind, heard] of [['alert', 'nothing'], ['confirm', true], ['prompt', 'suggested']] as const) {
      const question = ask(page, kind, `A window’s ${kind}`, 'suggested');
      const card = await cardSaying(app, `A window’s ${kind}`);
      await expect(card.getByRole('alertdialog', { name: /Asker/ })).toBeVisible();
      await card.getByRole('button', { name: 'OK' }).click();
      expect(await question.heard).toBe(heard);
      await noCard(app);
    }
    // Nothing of yours in it: it closes.
    await close();
    await gone(app, '/own.html');
    expect(await cards(app)).toEqual([]);

    page = await ownWindow(app, shell);
    await edit(page);
    const kept = async () => {
      await (await leaveCard()).getByRole('button', { name: 'Stay' }).click();
      await noCard(app);
      expect(await page.evaluate(() => (document.getElementById('i') as HTMLInputElement).value)).toBe('more');
    };
    await close();
    expect(await (await leaveCard()).getByRole('alertdialog').textContent()).toContain('What you changed in the extension Asker may not be saved.');
    await shot(app, 'extension-window-leave.png');
    await kept();
    // (After *Stay* it can't ask by itself again till you use it.)
    await page.click('#i');
    await page.evaluate(() => void setTimeout(() => (location.href = 'popup.html?elsewhere'), 0));
    await kept();
    expect(page.url()).toContain('/own.html');
    await app.evaluate(({ app: chord }) => void setTimeout(() => chord.quit(), 0));
    await kept();
    expect(ended).toBe(false);
    await close();
    await (await leaveCard()).getByRole('button', { name: 'Leave' }).click();
    await gone(app, '/own.html');
    await noCard(app);

    // An extension's own `windows.remove` is a close like yours.
    page = await ownWindow(app, shell);
    await edit(page);
    interface Windows {
      chrome: { windows: { getCurrent(): Promise<{ id: number }>; getAll(): Promise<{ id: number }[]>; remove(id: number): Promise<void> } };
    }
    const own = await page.evaluate(async () => (await (globalThis as unknown as Windows).chrome.windows.getCurrent()).id);
    // Kept, it's still there for its extension, which can ask again (#849).
    for (let i = 0; i < 2; i++) {
      await page.evaluate((id) => void (globalThis as unknown as Windows).chrome.windows.remove(id), own);
      await kept();
      expect(await page.evaluate(async () => (await (globalThis as unknown as Windows).chrome.windows.getAll()).map(({ id }) => id))).toContain(own);
    }

    // Quit, and Leave.
    await app.evaluate(({ app: chord }) => void setTimeout(() => chord.quit(), 0));
    await (await leaveCard()).getByRole('button', { name: 'Leave' }).click();
    await expect.poll(() => ended, { timeout: 60_000 }).toBe(true);
  } finally {
    if (!ended) await end(app);
  }
});

test('its own window that isn’t to have the keyboard is there to be answered, and closed by its ✕ while its alert is up it goes, with its process free', async () => {
  const { app, shell } = await open();
  try {
    const from = await popup(app, shell);
    await from.evaluate(() => void (globalThis as unknown as { chrome: { windows: { create(o: object): Promise<unknown> } } }).chrome.windows.create({ url: 'own.html', type: 'popup', width: 420, height: 400, focused: false }));
    const page = await pageWhere(app, (url) => ID.test(url) && url.endsWith('/own.html'));
    await page.waitForLoadState();
    const own = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().endsWith('/own.html')).map((w) => [w.isVisible(), w.isFocused()]));
    await expect.poll(own).toEqual([[true, false]]);
    void ask(page, 'alert', 'Seen by nobody');
    await cardSaying(app, 'Seen by nobody');
    await app.evaluate(({ BrowserWindow }) => void setTimeout(() => BrowserWindow.getAllWindows()[0]!.close(), 0));
    await gone(app, '/own.html');
    await noCard(app);
    // Pages of one extension wait for each other while one asks: the next one's question comes, and is answered.
    const again = await popup(app, shell);
    const question = ask(again, 'confirm', 'And then');
    await (await cardSaying(app, 'And then')).getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe(true);
  } finally {
    await end(app);
  }
});

test('its extension is taken out: its own windows go, with changes or a question up, and ask nothing; one on a website stays, and it works after Undo', async () => {
  const { app, shell } = await open();
  try {
    const asking = await ownWindow(app, shell);
    const id = new URL(asking.url()).host;
    const another = async (url: string): Promise<Page> => {
      await asking.evaluate((u) => void (globalThis as unknown as { chrome: { windows: { create(o: object): Promise<unknown> } } }).chrome.windows.create({ url: u, type: 'popup', width: 420, height: 400 }), url);
      return pageWhere(app, (u) => u.endsWith(url.split('/').at(-1)!));
    };
    const changed = await another('own.html?changed');
    await changed.waitForLoadState();
    await edit(changed);
    const site1 = await another(`${site.origin}/?site`);
    const went = await another('own.html?went');
    await went.waitForLoadState();
    await went.evaluate((u) => void (location.href = u), `${site.origin}/?went`);
    await pageWhere(app, (u) => u === `${site.origin}/?went`);
    const question = ask(asking, 'confirm', 'Removed');
    await cardSaying(app, 'Removed');

    await remove(app, shell);
    const left = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.webContents.getURL()).sort());
    await expect.poll(left).toEqual([`${site.origin}/?site`, `${site.origin}/?went`]);
    await noCard(app);
    expect(await question.heard).not.toBe(true);
    expect(await site1.title()).toBe('Notes');

    // Back again: its process isn't left waiting for an answer.
    await dispatch(shell, { t: 'extension.restore', profileId: 'default', id });
    await closeSettings(app);
    const page = await popup(app, shell);
    const again = ask(page, 'confirm', 'Here again');
    await (await cardSaying(app, 'Here again')).getByRole('button', { name: 'OK' }).click();
    expect(await again.heard).toBe(true);
    expect(await nativeBoxes(app)).toBe(0);
  } finally {
    await end(app);
  }
});

test('its own window has crashed: it goes too as its extension is taken out, and the extension is gone', async () => {
  const { app, shell } = await open();
  try {
    const page = await ownWindow(app, shell);
    const id = new URL(page.url()).host;
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer());
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.webContents.isCrashed()))).toEqual([true]);
    await runAction(shell, 'app.settings');
    await (await pageWhere(app, isSettings)).evaluate((ext) => (window as unknown as { chord: { extensions: { remove(profileId: string, id: string): Promise<void> } } }).chord.extensions.remove('default', ext), id);
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0);
    await closeSettings(app);
    await expect(button(shell)).toHaveCount(0);
  } finally {
    await end(app);
  }
});

for (const appearance of ['light', 'dark'] as const) {
  test(`how its popup looks before and while it asks (${appearance})`, async () => {
    test.skip(!systemPointerAvailable, 'the screen itself');
    const { app, shell } = await open();
    try {
      await app.evaluate(({ nativeTheme }, a) => void (nativeTheme.themeSource = a), appearance);
      const page = await popup(app, shell);
      await page.waitForTimeout(500);
      await shot(app, `extension-popup-${appearance}-before.png`);
      // The second question, with all a card can have.
      const first = ask(page, 'confirm', 'Delete “Groceries”?');
      await (await cardSaying(app, 'Groceries')).getByRole('button', { name: 'Cancel' }).click();
      await first.heard;
      void ask(page, 'prompt', 'What should this list be called?', 'Groceries');
      await cardSaying(app, 'called?');
      await page.waitForTimeout(500).catch(() => undefined);
      await shot(app, `extension-popup-${appearance}-asks.png`);
    } finally {
      await end(app);
    }
  });
}
