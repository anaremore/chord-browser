/**
 * The smallest window (#797). While a page asks (#240), what you open yourself goes over its card, whose top line says
 * who asks, and the card waits, taking no key or click; what of Chord's was there goes under it. In a
 * narrow split the card keeps its buttons inside it and three lines of the page's words. And the assistant's message box
 * and Send are whole under its first-use note.
 */
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { closeSettings, dispatch, fakeClaude, fixtureExtension, isOverlay, isPopover, isSettings, isShell, launch, pageWhere, runAction, startSite, turnOnSidebarPeek, where, windowsHaveKeys, type Site } from './a11y-kit';
import { failOnMainErrors } from './main-errors';
import { systemPointer, systemPointerAvailable } from './system-pointer';

failOnMainErrors();

let site: Site;
test.beforeAll(async () => {
  site = await startSite({
    '/': '<title>Notes</title><h1>Notes</h1>',
    '/second': '<title>Second</title><h1>Second</h1>',
    '/third': '<title>Third</title><h1>Third</h1>',
    '/meet': '<title>Meet</title><button id="share" onclick="navigator.mediaDevices.getDisplayMedia({ video: true }); setTimeout(() => prompt(`Ready to share?`), 600)">Share</button>',
    '/login': '<title>Sign in</title><form action="/session" method="post"><input id="u" name="email" type="email" aria-label="Email"><input id="p" name="password" type="password" aria-label="Password"><button>Sign in</button></form>',
    '/session': '<title>Welcome</title><p>Signed in.</p>',
    '/article': '<title>Article</title><h1>An article</h1><p>Words.</p>',
  });
});
test.afterAll(() => site.server.close());

const isCard = (url: string) => url.startsWith('chord://dialog') || url.includes('/dialog/index.html');
const words = 'Your draft has changes that haven’t been saved to the shared folder yet. If you leave now, the last twenty minutes of work will be lost. Continue anyway?';

/** The browser window at its smallest, at an interface size. */
async function smallest(app: ElectronApplication, shell: Page, uiScale: number): Promise<void> {
  await runAction(shell, 'app.settings');
  const settings = await pageWhere(app, isSettings);
  await settings.evaluate((s) => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ uiScale: s, searchSuggestions: false }), uiScale);
  await closeSettings(app);
  await app.evaluate(({ BaseWindow }) => {
    const window = BaseWindow.getAllWindows().find((w) => w.getTitle() !== 'Chord Settings')!;
    const [width, height] = window.getMinimumSize() as [number, number];
    window.setSize(width, height);
  });
  await expect.poll(() => shell.evaluate(() => innerWidth)).toBeLessThanOrEqual(Math.ceil(722 / uiScale));
}

/** Playwright keeps out of the pages' dialogs, so Chord's card answers. */
async function leaveDialogs(app: ElectronApplication): Promise<void> {
  const leave = (page: Page) => void page.on('dialog', () => undefined);
  app.on('window', leave);
  for (const page of app.windows()) leave(page);
}

/** A page asks, without waiting for the answer. */
const ask = (page: Page, kind: 'alert' | 'confirm' | 'prompt', message: string) =>
  void page.evaluate(([k, m]) => void (window as unknown as Record<string, (m: string) => unknown>)[k!]!(m!), [kind, message] as const).catch(() => undefined);

/** The card that says this, whether or not it can be answered yet. */
async function cardWith(app: ElectronApplication, said: string): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        for (const page of app.windows()) {
          if (page.isClosed() || !isCard(page.url())) continue;
          if ((await page.evaluate(() => document.querySelector('[role=alertdialog]')?.textContent ?? '').catch(() => '')).includes(said)) return Boolean((found = page));
        }
        return false;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return found!;
}

async function cardSaying(app: ElectronApplication, said: string): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(async () => {
      for (const page of app.windows()) {
        if (page.isClosed() || !isCard(page.url())) continue;
        if ((await page.evaluate(() => document.querySelector('[role=alertdialog]')?.textContent ?? '').catch(() => '')).includes(said)) return Boolean((found = page));
      }
      return false;
    })
    .toBe(true);
  await expect(found!.getByRole('button', { name: 'OK' })).toBeEnabled();
  return found!;
}

/** What of Chord's lies on the page's card: the views above it in the window, shown, over its place. */
const onCard = (app: ElectronApplication) =>
  app.evaluate(({ BaseWindow }) => {
    type V = Electron.WebContentsView;
    for (const window of BaseWindow.getAllWindows()) {
      const views = window.contentView.children as V[];
      const at = views.findIndex((v) => v.webContents?.getURL().includes('dialog') && v.getVisible());
      if (at < 0) continue;
      const c = views[at]!.getBounds();
      return views
        .slice(at + 1)
        .filter((v) => {
          const b = v.getBounds();
          return v.getVisible() && b.x < c.x + c.width && c.x < b.x + b.width && b.y < c.y + c.height && c.y < b.y + b.height;
        })
        .map((v) => /(popover|overlay|preview|shell)[^#]*(#menu)?/.exec(v.webContents?.getURL() ?? '')?.slice(1).join('') ?? v.webContents?.getURL() ?? 'a view');
    }
    return ['no card'];
  });

const keysIn = (app: ElectronApplication) => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL() ?? 'nothing');

/**
 * Chord's window in front, as a person's click puts it: the keyboard is moved only in a window that is (window-keyboard.ts'
 * settleKeys). Settings, opened and closed, can leave none in front on Windows.
 */
const toFront = (app: ElectronApplication) =>
  expect
    .poll(() =>
      app.evaluate(({ BaseWindow }) => {
        const own = BaseWindow.getAllWindows()[0]!;
        if (!own.isFocused()) own.focus();
        return own.isFocused();
      }),
    )
    .toBe(true);

/** A key as the keyboard sends it, to whatever has the keyboard. */
const press = (app: ElectronApplication, key: string) =>
  app.evaluate(({ webContents }, keyCode) => {
    const focused = webContents.getFocusedWebContents()!;
    focused.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Enter' || keyCode.length === 1) focused.sendInputEvent({ type: 'char', keyCode: keyCode === 'Enter' ? '\r' : keyCode });
    focused.sendInputEvent({ type: 'keyUp', keyCode });
  }, key);

/** A key, as the keyboard sends it, to the card on screen: whatever has the keyboard, so a card that had it by any road. */
const keyOnCard = (app: ElectronApplication, key: 'Enter' | 'Escape') =>
  app.evaluate(({ BaseWindow }, keyCode) => {
    const view = (BaseWindow.getAllWindows()[0]!.contentView.children as Electron.WebContentsView[]).find((v) => v.webContents?.getURL().includes('dialog') && v.getVisible())!;
    view.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Enter') view.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    view.webContents.sendInputEvent({ type: 'keyUp', keyCode });
  }, key);

/** Where the card's OK is in the window. */
async function okAt(app: ElectronApplication, card: Page): Promise<{ x: number; y: number }> {
  const box = (await card.getByRole('button', { name: 'OK' }).boundingBox())!;
  const view = await app.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0]!.contentView.children as Electron.WebContentsView[]).find((v) => v.webContents?.getURL().includes('dialog') && v.getVisible())!.getBounds());
  return { x: view.x + box.x + box.width / 2, y: view.y + box.y + box.height / 2 };
}

test('what you open goes over a page’s card and the card waits: the command bar, each list, an extension’s popup, the sidebar slid out; no Enter, Esc or click answers it, and each gives it back', async () => {
  test.setTimeout(180_000);
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, CHORD_LOAD_EXTENSION: fixtureExtension, CHORD_E2E_HOOKS: '1' });
  await pageWhere(app, isShell);
  await windowsHaveKeys(app);
  const pointer = systemPointerAvailable ? await systemPointer(app) : null;
  const click = async (at: { x: number; y: number }) => {
    if (!pointer) return;
    await pointer.move(at.x, at.y);
    await pointer.down();
    await pointer.up();
  };
  try {
    await leaveDialogs(app);
    const shell = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    const overlay = await pageWhere(app, isOverlay);
    const page = await pageWhere(app, (u) => u === `${site.origin}/`);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Notes');
    await turnOnSidebarPeek(app, shell);

    const openList = (mode: 'extensions' | 'downloads') => async () => {
      await shell.evaluate((m) => (window as unknown as { chord: { overlay: { open(m: string): Promise<void> } } }).chord.overlay.open(m), mode);
      await expect(overlay.getByRole('dialog', { name: mode === 'extensions' ? 'Extensions' : 'Downloads' })).toBeVisible();
    };
    const escape = () => overlay.keyboard.press('Escape');
    const cases: { what: string; before?: () => Promise<unknown>; open: () => Promise<unknown>; close: () => Promise<unknown>; over: string }[] = [
      { what: 'the command bar', open: async () => (await runAction(shell, 'tab.new'), await expect(overlay.getByRole('combobox')).toBeFocused()), close: escape, over: 'overlay' },
      { what: 'the extensions list', open: openList('extensions'), close: escape, over: 'overlay' },
      { what: 'the downloads list', open: openList('downloads'), close: escape, over: 'overlay' },
      {
        what: 'an extension’s popup',
        open: async () => {
          // By its button: the popup opens from where the list's was.
          await shell.getByRole('button', { name: 'Extensions' }).first().click();
          await overlay.getByRole('list', { name: 'Extensions' }).getByRole('button', { name: /^Chord Test/ }).click();
          await pageWhere(app, (u) => u.endsWith('/popup.html'));
        },
        close: async () => (await pageWhere(app, (u) => u.endsWith('/popup.html'))).locator('#close').click(),
        over: 'popup',
      },
      {
        what: 'the sidebar slid out',
        before: async () => {
          await runAction(shell, 'view.toggleSidebar');
          await expect(shell.getByRole('button', { name: 'Show sidebar' })).toBeVisible();
        },
        open: async () => {
          await shell.mouse.move(700, 300);
          await shell.mouse.move(1, 300, { steps: 6 });
          await expect(shell.locator('[data-peek]')).toBeVisible();
          await shell.mouse.move(60, 300, { steps: 4 });
        },
        close: async () => {
          await shell.mouse.move(700, 400, { steps: 6 });
          await expect(shell.locator('[data-peek]')).toHaveCount(0);
        },
        over: 'shell',
      },
    ];
    for (const { what, before, open, close, over } of cases) {
      await before?.();
      await toFront(app);
      let answer: unknown = 'waiting';
      void page.evaluate((m) => confirm(m), `asked under ${what}`).then((said) => (answer = said));
      const card = await cardSaying(app, `asked under ${what}`);
      await expect.poll(() => keysIn(app), { message: `${what}: keys before` }).toContain('dialog');
      await open();
      const ok = card.getByRole('button', { name: 'OK' });
      await expect.soft.poll(async () => (await onCard(app)).some((v) => v.includes(over)), { message: `${what} is over the card`, timeout: 5_000 }).toBe(true);
      await expect.soft(ok, `${what}: OK is off under it`).toHaveAttribute('aria-disabled', 'true', { timeout: 3_000 });
      await shell.waitForTimeout(700);
      const at = await okAt(app, card);
      await keyOnCard(app, 'Enter');
      await keyOnCard(app, 'Escape');
      await shell.waitForTimeout(400);
      expect.soft(answer, `${what}: Enter and Esc on the card under it`).toBe('waiting');
      await click(at);
      await shell.waitForTimeout(400);
      expect.soft(answer, `${what}: a click where OK is`).toBe('waiting');
      // The click may have closed it already (it was a click outside).
      if ((await onCard(app)).some((v) => v.includes(over))) await close();
      await expect.soft.poll(() => keysIn(app), { message: `${what}: keys once it closed`, timeout: 5_000 }).toContain('dialog');
      await expect(ok).not.toHaveAttribute('aria-disabled', 'true');
      await keyOnCard(app, 'Enter');
      await expect.poll(() => answer, { message: `${what}: answered once it closed` }).toBe(true);
    }
  } finally {
    pointer?.close();
    await app.close();
  }
});

test('while a page asks, at 150% in the smallest window, what of Chord’s was there is under its card', async () => {
  test.setTimeout(240_000);
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, CHORD_LOAD_EXTENSION: fixtureExtension, CHORD_E2E_HOOKS: '1', CHORD_E2E_NO_KEYRING: '1' });
  try {
    await leaveDialogs(app);
    const shell = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    const popover = await pageWhere(app, isPopover);
    const first = await pageWhere(app, (u) => u === `${site.origin}/`);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Notes');
    await smallest(app, shell, 1.5);
    const { windowId } = await where(shell);
    const open = async (path: string) => {
      await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}${path}` });
      const page = await pageWhere(app, (u) => u === `${site.origin}${path}`);
      await page.waitForLoadState();
      return page;
    };
    // Soft: one run lists everything that lies on the card.
    const nothingOnIt = (what: string, but: string[] = []) => expect.soft.poll(() => onCard(app), { message: what, timeout: 3_000 }).toEqual(but);
    const answer = async (card: Page) => {
      await card.getByRole('button', { name: 'OK' }).click();
      await expect.poll(() => onCard(app)).toEqual(['no card']);
    };

    // Find has the keyboard as the page asks: it keeps it, under the card, and takes nothing there; Esc leaves it.
    await runAction(shell, 'view.find');
    const find = popover.getByRole('search', { name: 'Find in page' });
    await expect.poll(() => keysIn(app)).toContain('popover');
    ask(first, 'prompt', `one: ${words}`);
    let card = await cardSaying(app, 'one:');
    await nothingOnIt('find');
    await expect(popover.locator('[data-covered="yours"]')).toHaveCount(1);
    await card.waitForTimeout(600);
    expect.soft(await keysIn(app), 'the card takes no keyboard from find').toContain('popover');
    await press(app, 'q');
    await popover.waitForTimeout(300);
    expect.soft(await find.locator('input').inputValue(), 'find takes no key while covered').toBe('');
    expect.soft(await card.getByRole('textbox').inputValue(), 'nor does the page’s card').toBe('');
    await press(app, 'Escape');
    await expect(find).toHaveCount(0);
    await expect.soft.poll(() => keysIn(app), { message: 'keys once find went', timeout: 3_000 }).toContain('dialog');

    // Opened while the page already asks, it's under the card, which keeps the keyboard.
    await runAction(shell, 'view.find');
    await expect(find).toBeVisible();
    await nothingOnIt('find opened during a question');
    await popover.waitForTimeout(600);
    expect.soft(await keysIn(app), 'keys with find opened under the card').toContain('dialog');

    await runAction(shell, 'effects.open');
    const effects = popover.getByRole('dialog', { name: /^Effects on / });
    await expect(effects).toBeVisible();
    await nothingOnIt('Effects');
    // Under the card it can't be used, however it's pressed; answered, it can.
    await effects.getByRole('button', { name: 'Close Effects' }).dispatchEvent('click');
    await popover.waitForTimeout(300);
    await expect(effects).toBeVisible();
    await answer(card);
    await effects.getByRole('button', { name: 'Close Effects' }).click({ timeout: 5_000 });
    await expect(effects).toHaveCount(0);
    const stillFind = popover.getByRole('search', { name: 'Find in page' });
    if (await stillFind.count()) await stillFind.getByRole('button', { name: /Close/ }).click({ timeout: 5_000 });

    const overlayUp = () => app.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0]!.contentView.children as Electron.WebContentsView[]).some((v) => v.webContents?.getURL().includes('overlay') && v.getVisible()));
    // A list that's open as a page starts to ask goes, so its keys act on nothing under the card.
    await shell.evaluate(() => (window as unknown as { chord: { overlay: { open(m: string): Promise<void> } } }).chord.overlay.open('downloads'));
    await expect.poll(overlayUp).toBe(true);
    ask(first, 'alert', 'as the list is open');
    card = await cardSaying(app, 'as the list is open');
    await expect.soft.poll(overlayUp, { message: 'a list open as the page asks goes', timeout: 3_000 }).toBe(false);
    await expect.soft.poll(() => keysIn(app), { message: 'keys once the list went', timeout: 3_000 }).not.toContain('overlay');
    await answer(card);

    // A permission prompt under the card, which takes no click as it comes out from under it.
    await first.evaluate(() => {
      void Notification.requestPermission();
      setTimeout(() => prompt('three: still there?'), 600);
    });
    card = await cardSaying(app, 'three:');
    const permission = popover.getByRole('alertdialog');
    await expect(permission).toBeVisible();
    await nothingOnIt('a permission prompt');
    await popover.waitForTimeout(900);
    await popover.evaluate(() => {
      const seen = window as unknown as { settled: boolean };
      seen.settled = false;
      new MutationObserver(() => (seen.settled ||= Boolean(document.querySelector('[data-settling]')))).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-settling'] });
    });
    await answer(card);
    await expect.soft.poll(() => popover.evaluate(() => (window as unknown as { settled: boolean }).settled), { message: 'it settles as it comes out', timeout: 3_000 }).toBe(true);
    await permission.getByRole('button', { name: 'Block' }).click();
    await expect(permission).toHaveCount(0);

    const meet = await open('/meet');
    await meet.locator('#share').click();
    card = await cardSaying(app, 'Ready to share?');
    const picker = popover.getByRole('alertdialog', { name: /^Choose what to share with/ });
    await expect(picker).toBeVisible();
    await nothingOnIt('the share picker');
    await answer(card);
    await picker.getByRole('button', { name: 'Cancel' }).click();
    await expect(picker).toHaveCount(0);

    const login = await open('/login');
    await login.fill('#u', 'ada@example.com');
    await login.fill('#p', 'made-up-password-1');
    await login.press('#p', 'Enter');
    const save = popover.getByRole('dialog', { name: /^Save this password for/ });
    await expect(save).toBeVisible({ timeout: 15_000 });
    const session = await pageWhere(app, (u) => u.startsWith(`${site.origin}/session`));
    ask(session, 'alert', 'Welcome back');
    card = await cardWith(app, 'Welcome back');
    // It takes a yes of yours: it goes over the card, which waits until it's gone.
    await nothingOnIt('save password, which goes over it', ['popover']);
    await expect(card.getByRole('button', { name: 'OK' })).toHaveAttribute('aria-disabled', 'true');
    await save.getByRole('button', { name: /Not now|Close/ }).first().click();
    await nothingOnIt('once it went');
    await expect(card.getByRole('button', { name: 'OK' })).toBeEnabled();
    await answer(card);

    // The preview of a row you rest on, beside the sidebar and over the page.
    await runAction(shell, 'tab.pin');
    const asking = await open('/second');
    ask(asking, 'alert', 'four');
    card = await cardSaying(app, 'four');
    await shell.getByRole('tree', { name: 'Pinned', exact: true }).getByRole('treeitem').first().hover();
    await expect.poll(() => app.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0]!.contentView.children as Electron.WebContentsView[]).some((v) => v.webContents?.getURL().includes('preview') && v.getVisible() && v.getBounds().width > 0))).toBe(true);
    await nothingOnIt('a hover preview');
    await shell.mouse.move(5, 5);
    await answer(card);
  } finally {
    await app.close();
  }
});

for (const direction of ['row', 'column'] as const) test(`at 150% in the smallest window, a page’s card in a split (${direction}) keeps its buttons inside it, who asks in view, and three lines of its words`, async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    await leaveDialogs(app);
    const shell = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    const first = await pageWhere(app, (u) => u === `${site.origin}/`);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Notes');
    await smallest(app, shell, 1.5);
    const { windowId, tabId } = await where(shell);
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/second` });
    await (await pageWhere(app, (u) => u === `${site.origin}/second`)).waitForLoadState();
    await dispatch(shell, { t: 'split.add', windowId, withId: (await where(shell)).tabId, nodeId: tabId, direction });
    await shell.waitForTimeout(1_000);
    // The second question from a page: with *Don’t let this page show more*, as tall as the card gets.
    ask(first, 'alert', 'warm-up');
    await (await cardSaying(app, 'warm-up')).getByRole('button', { name: 'OK' }).click();
    ask(first, 'prompt', `split: ${words}`);
    const card = await cardSaying(app, 'split:');
    await card.waitForTimeout(600);
    const measure = () =>
      card.evaluate(() => {
        const box = document.querySelector('[role=alertdialog]')!;
        const inside = box.getBoundingClientRect();
        const message = box.querySelector<HTMLElement>('[id$=message]')!.closest('p')!;
        const who = box.querySelector<HTMLElement>('[id$=who]')!.getBoundingClientRect();
        return {
          view: `${innerWidth}×${innerHeight}`,
          spill: [...box.querySelectorAll('button, input')].map((el) => Math.round(Math.max(inside.left - el.getBoundingClientRect().left, el.getBoundingClientRect().right - inside.right))).filter((px) => px > 0),
          lines: Math.floor((message.clientHeight + 1) / parseFloat(getComputedStyle(message).lineHeight)),
          who: who.top >= inside.top - 1 && who.bottom <= Math.min(inside.bottom, innerHeight) + 1,
        };
      });
    const check = async (when: string) => {
      const measured = await measure();
      console.log(direction, when, JSON.stringify(measured));
      expect.soft(measured.spill, `buttons past the card, ${when}`).toEqual([]);
      expect.soft(measured.lines, `lines of the page's words, ${when}`).toBeGreaterThanOrEqual(3);
      expect.soft(measured.who, `who asks in view, ${when}`).toBe(true);
    };
    await check('as it opens');
    // Scrolled to its end, where the buttons are: who asks stays.
    await card.evaluate(() => void (document.querySelector('[role=alertdialog]')!.scrollTop = 1e6));
    await check('scrolled to its end');
    await card.getByRole('button', { name: 'OK' }).click();
  } finally {
    await app.close();
  }
});

/** A site that asks for a sign-in at /locked, and a page that sends you there and then asks a question of its own. */
function startLocked(): Promise<{ server: Server; origin: string; sent: string[] }> {
  const sent: string[] = [];
  const server = createServer((req, res) => {
    if (req.url === '/locked') {
      const header = req.headers.authorization;
      if (header) sent.push(Buffer.from(header.slice(6), 'base64').toString('utf8'));
      res.writeHead(401, { 'www-authenticate': 'Basic realm="Staff"', 'content-type': 'text/html' });
      res.end('<title>Unauthorized</title>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<title>Trap</title><script>window.heard = "waiting"; setTimeout(() => (location.href = "/locked"), 500); setTimeout(() => (window.heard = prompt("Type your password again")), 3500);</script>');
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, sent })));
}

test('a page’s question never takes the keyboard from a sign-in box you’re typing in: the box goes over its card, and Enter signs in', async () => {
  const locked = await startLocked();
  const app = await launch({ CHORD_HOME_URL: `${locked.origin}/`, CHORD_E2E_NO_KEYRING: '1' });
  try {
    await leaveDialogs(app);
    await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    const popover = await pageWhere(app, isPopover);
    const box = popover.getByRole('alertdialog', { name: `Sign in to ${locked.origin}` });
    await expect(box).toBeVisible({ timeout: 15_000 });
    await box.getByLabel('Username').fill('ada');
    await box.getByLabel('Password').fill('made-up-secret');
    const card = await cardWith(app, 'Type your password again');
    await expect.poll(() => onCard(app)).toEqual(['popover']);
    await card.waitForTimeout(900);
    expect(await keysIn(app), 'the keyboard stays in the sign-in box').toContain('popover');
    await expect(card.getByRole('button', { name: 'OK' })).toHaveAttribute('aria-disabled', 'true');
    await press(app, 'Enter');
    await expect.poll(() => locked.sent).toContain('ada:made-up-secret');
    expect(await card.getByRole('textbox').inputValue(), 'nothing of it reaches the page’s card').toBe('');
  } finally {
    await app.close();
    locked.server.close();
  }
});

test('at 150% in a narrow pane, a permission prompt that a page’s card covers in part can’t be allowed, and shows it', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  const pointer = await (async () => (await pageWhere(app, isShell), systemPointerAvailable ? systemPointer(app) : null))();
  try {
    await leaveDialogs(app);
    const shell = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    const popover = await pageWhere(app, isPopover);
    const first = await pageWhere(app, (u) => u === `${site.origin}/`);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Notes');
    await smallest(app, shell, 1.5);
    const { windowId, tabId } = await where(shell);
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/second` });
    await (await pageWhere(app, (u) => u === `${site.origin}/second`)).waitForLoadState();
    await dispatch(shell, { t: 'split.add', windowId, withId: (await where(shell)).tabId, nodeId: tabId, direction: 'row' });
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: tabId });
    await shell.waitForTimeout(1_000);
    await first.evaluate(() => void ((window as unknown as { said: string }).said = 'waiting'));
    await first.evaluate(() => {
      void Notification.requestPermission().then((said) => ((window as unknown as { said: string }).said = said));
      setTimeout(() => alert('Press Allow to go on'), 700);
    });
    const prompt = popover.getByRole('alertdialog');
    await expect(prompt).toBeVisible();
    const card = await cardWith(app, 'Press Allow');
    await expect(popover.locator('[data-covered="yours"]')).toHaveCount(1);
    // What's in it is dimmed, and the card stays solid: nothing of a page shows through Chord's words.
    const opacity = (of: Locator) => of.evaluate((e) => getComputedStyle(e).opacity);
    await expect.poll(() => opacity(prompt)).toBe('1');
    expect(await opacity(prompt.locator('> *').first())).toBe('0.45');
    const allow = prompt.getByRole('button', { name: 'Allow' });
    // As a screen reader presses it, then a real click where it shows.
    await allow.dispatchEvent('click');
    const at = (await allow.boundingBox())!;
    const view = await app.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0]!.contentView.children as Electron.WebContentsView[]).find((v) => v.webContents?.getURL().includes('popover') && v.getVisible())!.getBounds());
    const zoom = 1.5;
    if (pointer) {
      await popover.waitForTimeout(900);
      await pointer.move(view.x + (at.x + at.width - 3) * zoom, view.y + (at.y + at.height / 2) * zoom);
      await pointer.down();
      await pointer.up();
    }
    await popover.waitForTimeout(500);
    await expect(prompt).toBeVisible();
    // Answered, the page's card goes and the prompt can be used again.
    await expect(card.getByRole('button', { name: 'OK' })).toBeEnabled();
    await card.getByRole('button', { name: 'OK' }).click();
    await expect(popover.locator('[data-covered]')).toHaveCount(0);
    await prompt.getByRole('button', { name: 'Block' }).click({ timeout: 5_000 });
    await expect.poll(() => first.evaluate(() => (window as unknown as { said: string }).said)).toBe('denied');
  } finally {
    pointer?.close();
    await app.close();
  }
});

const LONG = `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(50)}.the-end.test`;

test('at 150% in a short pane, a very long address takes a few lines and scrolls, shown from its end, and the buttons are in reach', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin.replace('127.0.0.1', LONG)}/` }, { args: [`--host-resolver-rules=MAP ${LONG} 127.0.0.1`] });
  try {
    await leaveDialogs(app);
    const shell = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    const first = await pageWhere(app, (u) => u.includes('the-end.test'));
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Notes');
    await smallest(app, shell, 1.5);
    const { windowId, tabId } = await where(shell);
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/second` });
    await (await pageWhere(app, (u) => u === `${site.origin}/second`)).waitForLoadState();
    await dispatch(shell, { t: 'split.add', windowId, withId: (await where(shell)).tabId, nodeId: tabId, direction: 'column' });
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: tabId });
    await shell.waitForTimeout(1_000);
    ask(first, 'confirm', words);
    const card = await cardWith(app, 'Your draft');
    await expect(card.getByRole('button', { name: 'OK' })).toBeEnabled();
    await card.getByRole('button', { name: 'OK' }).focus();
    const seen = () =>
      card.evaluate(() => {
        const box = document.querySelector('[role=alertdialog]')!;
        const who = box.querySelector<HTMLElement>('[id$=who]')!;
        const lines = Math.round((who.clientHeight - parseFloat(getComputedStyle(who).paddingTop)) / parseFloat(getComputedStyle(who).lineHeight));
        const text = who.querySelector('span')!.lastChild!;
        const range = document.createRange();
        range.selectNodeContents(text);
        const end = range.getBoundingClientRect();
        const shown = who.getBoundingClientRect();
        const ok = [...box.querySelectorAll('button')].at(-1)!;
        const r = ok.getBoundingClientRect();
        return { view: `${innerWidth}×${innerHeight}`, lines, endShows: end.bottom <= shown.bottom + 1 && end.top >= shown.top, ok: ok.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) };
      });
    await card.waitForTimeout(300);
    const measured = await seen();
    console.log('long address', JSON.stringify(measured));
    expect(measured.lines).toBeLessThanOrEqual(4);
    expect(measured.endShows, 'the address’s end shows').toBe(true);
    expect(measured.ok, 'OK can be reached').toBe(true);
    await card.getByRole('button', { name: 'Cancel' }).click({ timeout: 5_000 });
  } finally {
    await app.close();
  }
});

/** Of `controls` in the panel, those not whole: past the panel, or something else at their top or bottom. */
const notWhole = (panel: Locator, controls: Locator[]) =>
  Promise.all(
    controls.map((control) =>
      control.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const box = el.closest('aside')!.getBoundingClientRect();
        const under = Math.round(r.bottom - box.bottom);
        const clear = [r.top + 2, r.bottom - 2].every((y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y)));
        return under <= 0 && clear ? null : `${el.getAttribute('aria-label') ?? el.textContent}: ${under}px past the panel`;
      }),
    ),
  ).then((found) => found.filter(Boolean));

for (const uiScale of [1, 1.5]) {
  test(`at ${uiScale * 100}% in the smallest window, the assistant’s message box and Send are whole under its first-use note`, async () => {
    const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
    const app = await launch({ CHORD_HOME_URL: `${site.origin}/article`, CHORD_ASSISTANT_CLAUDE: fakeClaude, CHORD_ASSISTANT_CODEX: join(config, 'no-codex'), CLAUDE_CONFIG_DIR: config, OLLAMA_HOST: '127.0.0.1:9' });
    try {
      const shell = await pageWhere(app, isShell);
      await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Article');
      await smallest(app, shell, uiScale);
      await runAction(shell, 'assistant.toggle');
      const panel = shell.getByRole('complementary', { name: 'Assistant' });
      await panel.getByRole('button', { name: 'Use this' }).first().click();
      const note = panel.getByRole('note');
      await expect(note).toBeVisible();
      const input = panel.getByRole('textbox', { name: 'Message' });
      const whole = (what: string, controls: Locator[]) => expect.soft.poll(() => notWhole(panel, controls), { message: what, timeout: 5_000 }).toEqual([]);
      await shell.waitForTimeout(800);
      await whole('as it opens', [note.getByRole('button', { name: 'Got it' }), input, panel.getByRole('button', { name: 'Send' })]);
      const noted = () => note.locator('p').evaluate((p) => ({ shows: p.clientHeight, has: p.scrollHeight }));
      console.log(uiScale, 'note', JSON.stringify(await noted()));
      expect.soft((await noted()).has - (await noted()).shows, 'all of the note shows').toBeLessThanOrEqual(1);
      // A longer one (another assistant's) gives way itself.
      const said = await note.locator('p').evaluate((p) => {
        const was = p.textContent!;
        p.textContent = `${was} ${was.slice(0, 160)}`;
        return was;
      });
      await whole('under a longer note', [note.getByRole('button', { name: 'Got it' }), input, panel.getByRole('button', { name: 'Send' })]);
      await note.locator('p').evaluate((p, was) => void (p.textContent = was), said);
      // Sent with the note still there: a card waits for its answer.
      await input.fill('list my tabs');
      await input.press('Enter');
      const waiting = panel.getByRole('group', { name: 'Asking permission' });
      await expect(waiting).toBeVisible();
      await shell.waitForTimeout(800);
      await whole('with a card waiting', [panel.getByRole('button', { name: 'Stop' }), input]);
      await whole('the card’s answer', [waiting.getByRole('button', { name: 'Allow once' })]);
    } finally {
      await app.close();
    }
  });
}
