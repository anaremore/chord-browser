/**
 * The web platform a daily browser needs (ARCHITECTURE.md §9): PDFs in a tab,
 * spelling suggestions, screen sharing through Chord's picker, sites that ask
 * for a password in the browser's own box, Settings → Site permissions, a
 * page's fullscreen, and page zoom remembered per site.
 */
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { windowsHaveKeys } from './a11y-kit';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');
const capturesDir = resolve(appDir, 'test-results', 'captures');

/** The smallest PDF Chromium's viewer opens: one blank page. */
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Size 4/Root 1 0 R>>\n%%EOF\n',
);

function startSite(): Promise<{ server: Server; origin: string }> {
  const pages: Record<string, string> = {
    '/': '<title>First page</title>',
    '/spell': '<title>Spell</title><textarea id="t" style="font: 32px monospace; width: 400px; height: 80px"></textarea>',
    '/share':
      '<title>Share</title><button id="share">Share</button><video id="v" autoplay muted></video>' +
      `<script>document.getElementById('share').onclick = () => navigator.mediaDevices.getDisplayMedia({ video: true }).then((s) => {` +
      `document.getElementById('v').srcObject = s;` +
      `s.getVideoTracks()[0].addEventListener('ended', () => { document.title = 'Share ended'; });` +
      `document.title = 'Sharing'; }, (e) => { document.title = 'Share refused: ' + e.name; });</script>`,
    '/fullscreen':
      '<title>Fullscreen</title><div id="stage">A video, say</div><button id="go">Go fullscreen</button>' +
      `<script>document.getElementById('go').onclick = () => document.getElementById('stage').requestFullscreen();</script>`,
    // #637: asks for fullscreen on its own, with no click; says what it got, and whether it ever had a gesture.
    '/fullscreen-unasked':
      '<title>Unasked</title><div id="stage">A fake browser, say</div>' +
      `<script>setTimeout(() => document.getElementById('stage').requestFullscreen().then(` +
      `() => { document.title = 'Entered ' + navigator.userActivation.hasBeenActive; }, (e) => { document.title = 'Refused ' + navigator.userActivation.hasBeenActive; }), 300);</script>`,
    '/window-management':
      '<title>Window management</title><button id="ask">Ask</button>' +
      `<script>document.getElementById('ask').onclick = () => window.getScreenDetails().then(` +
      `(d) => { document.title = 'Screens ' + d.screens.length; }, (e) => { document.title = 'Refused ' + e.name; });</script>`,
  };
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/doc.pdf' || path === '/dl.pdf') {
      res.writeHead(200, { 'content-type': 'application/pdf', ...(path === '/dl.pdf' ? { 'content-disposition': 'attachment; filename="dl.pdf"' } : {}) });
      res.end(PDF);
      return;
    }
    // HTTP Basic auth: me / secret, and ops / other for /staging. Chromium sends a sign-in that worked to the
    // rest of its folder unasked, so /staging needs credentials of its own to ask again.
    if (path === '/private' || path === '/staging') {
      const realm = path === '/private' ? 'Private area' : 'Staging';
      const expected = path === '/private' ? 'me:secret' : 'ops:other';
      if (req.headers.authorization !== `Basic ${Buffer.from(expected).toString('base64')}`) {
        res.writeHead(401, { 'www-authenticate': `Basic realm="${realm}"`, 'content-type': 'text/html; charset=utf-8' });
        res.end('<title>Unauthorized</title><p>No entry.</p>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<title>${realm} page</title>`);
      return;
    }
    if (path === '/zoom') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<title>Zoom</title><p>Zoom me</p>');
      return;
    }
    const body = pages[path];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

async function launch(env: Record<string, string>, profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'))): Promise<ElectronApplication> {
  // A fresh profile per launch unless a test reuses one: tests never touch a developer's real data.
  const childEnv: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, ...env };
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run'], env: childEnv, cwd: appDir }));
}

async function pageWhere(app: ElectronApplication, match: (url: string) => boolean): Promise<Page> {
  await expect.poll(() => app.windows().some((p) => match(p.url())), { timeout: 20_000 }).toBe(true);
  return app.windows().find((p) => match(p.url()))!;
}

const isShell = (url: string) => url.startsWith('chord://shell') || url.includes('/shell/index.html');
const isOverlay = (url: string) => url.startsWith('chord://overlay') || url.includes('/overlay/index.html');
const isPopover = (url: string) => url.startsWith('chord://popover') || url.includes('/popover/index.html');
const isSettings = (url: string) => url.startsWith('chord://settings') || url.includes('/settings/index.html');

const runAction = (shell: Page, action: string) =>
  shell.evaluate((a) => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run(a), action);

/** Open an address from the command bar, the way a person does. */
async function visit(shell: Page, overlay: Page, url: string) {
  await shell.evaluate(() => (window as unknown as { chord: { overlay: { open(m: string): Promise<void> } } }).chord.overlay.open('new'));
  await expect(overlay.getByRole('dialog')).toBeVisible();
  await overlay.getByRole('combobox').fill(url);
  await overlay.keyboard.press('Enter');
}

/** A page's WebContents in main, by its address. */
const contentsId = (app: ElectronApplication, url: string) =>
  app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)?.id ?? null, url);
const zoomOf = (app: ElectronApplication, url: string) =>
  app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)?.getZoomFactor() ?? null, url);

let site: { server: Server; origin: string };
test.beforeAll(async () => {
  site = await startSite();
});
test.afterAll(() => site.server.close());

test('a PDF opens in its tab with the PDF viewer, and one sent as an attachment downloads', async () => {
  const downloads = mkdtempSync(join(tmpdir(), 'chord-downloads-'));
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/doc.pdf`, CHORD_DOWNLOADS_DIR: downloads });
  try {
    const shell = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    const overlay = await pageWhere(app, isOverlay);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('doc.pdf');
    // Chromium's viewer shows it: its extension's page is part of the tab.
    const viewer = () =>
      app.evaluate(({ webContents }) =>
        webContents.getAllWebContents().some((w) => w.mainFrame.framesInSubtree.some((f) => f.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'))),
      );
    await expect.poll(viewer).toBe(true);
    expect(readdirSync(downloads)).toEqual([]);

    // A server that says "attachment" means download it.
    await visit(shell, overlay, `${site.origin}/dl.pdf`);
    await expect.poll(() => readdirSync(downloads)).toContain('dl.pdf');
  } finally {
    await app.close();
  }
});

test('a misspelled word offers suggestions and Add to dictionary at the top of the right-click menu', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/spell`, CHORD_E2E_HOOKS: '1' });
  try {
    await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${site.origin}/spell`);
    await tab.locator('#t').click();
    await tab.keyboard.type('teh ');
    const id = (await contentsId(app, `${site.origin}/spell`))!;
    const menu = () => app.evaluate((_electron, contents) => (globalThis as unknown as { chordTestHooks: { contextMenu(id: number): string[] | null } }).chordTestHooks.contextMenu(contents), id);
    // Spelling is checked as you type, once the dictionary has loaded: downloaded at launch, from this computer
    // (test/dictionaries.ts), never from Google's CDN.
    // Text typed before then isn't checked again: while the word isn't marked at all, type it again.
    await expect
      .poll(
        async () => {
          await tab.locator('#t').click({ button: 'right', position: { x: 24, y: 24 } });
          const labels = await menu();
          if (!labels?.includes('Add to dictionary')) {
            await tab.locator('#t').fill('');
            await tab.locator('#t').pressSequentially('teh ');
          }
          return labels;
        },
        { timeout: 30_000, intervals: [500, 1000] },
      )
      .toEqual(expect.arrayContaining(['the', 'Add to dictionary']))
      .catch(async (error: Error) => {
        const spelling = await app.evaluate(({ webContents }, contents) => {
          const ses = webContents.fromId(contents)!.session;
          return { enabled: ses.isSpellCheckerEnabled(), languages: ses.getSpellCheckerLanguages(), available: ses.availableSpellCheckerLanguages.length };
        }, id);
        const source = process.env['CHORD_E2E_SPELLCHECK_DICTIONARIES'] ?? "Google's CDN (test/dictionaries.ts didn't run)";
        throw new Error(`${error.message}\nSpelling in the tab's session: ${JSON.stringify(spelling)}, dictionaries from ${source}`);
      });
    const labels = (await menu())!;
    expect(labels.indexOf('Add to dictionary')).toBeLessThan(labels.indexOf('Inspect'));
  } finally {
    await app.close();
  }
});

test('screen sharing goes through Chord’s picker: presenting mode and the window’s tinted edge while it lasts, and Stop in the sidebar ends it', async () => {
  test.skip(process.platform === 'darwin', 'macOS 15+ picks screens in the system’s own picker, which a test can’t drive (sharing.spec.ts shares tabs everywhere)');
  test.skip(process.env['XDG_SESSION_TYPE'] === 'wayland', 'headless Weston has no screen to capture, nor a portal to pick one');
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/share` });
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${site.origin}/share`);
    const popover = await pageWhere(app, isPopover);
    const picker = popover.getByRole('alertdialog', { name: /^Choose what to share with/ });
    const screens = picker.getByRole('listbox', { name: 'Screens' }).getByRole('option');
    // Screens are named at once, pictured a moment later; say what the OS offered if none comes.
    const firstScreen = async () => {
      await picker.getByRole('tab', { name: 'Entire screen' }).click();
      await expect(screens.first())
        .toBeVisible({ timeout: 15_000 })
        .catch(async (error: Error) => {
          const offered = await app.evaluate(async ({ desktopCapturer }) => {
            const start = Date.now();
            const listed = desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } }).then(
              (sources) => `${sources.length} sources [${sources.map((s) => s.id).join(', ')}]`,
              (e: unknown) => `getSources failed: ${String(e)}`,
            );
            const late = new Promise<string>((resolve) => setTimeout(() => resolve('getSources still pending'), 5000));
            return `${await Promise.race([listed, late])} after ${Date.now() - start} ms`;
          });
          throw new Error(`${error.message}
The page's title: ${await tab.title()}
desktopCapturer: ${offered}`);
        });
    };

    // Refused: the page's request fails (Electron reports AbortError; Chrome says NotAllowedError).
    await tab.locator('#share').click();
    await expect(picker).toBeVisible();
    await firstScreen();
    await picker.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => tab.title()).toBe('Share refused: AbortError');
    await expect(picker).toBeHidden();

    // Shared: the first screen.
    await tab.locator('#share').click();
    await firstScreen();
    await screens.first().click();
    await picker.getByRole('button', { name: 'Share', exact: true }).click();
    await expect.poll(() => tab.title()).toBe('Sharing');
    const stop = shell.locator('[aria-label="Stop sharing"]');
    await expect(stop).toBeVisible();
    // Presenting mode is on while it lasts, and the window on the shared screen has the tinted edge.
    await expect(shell.getByRole('group', { name: 'Presenting mode' })).toBeVisible();
    await expect(shell.locator('[data-shared-window]')).toHaveCount(1);

    // Stop ends it the way the OS would: the page hears "ended".
    await stop.click();
    await expect.poll(() => tab.title()).toBe('Share ended');
    await expect(stop).toHaveCount(0);
    await expect(shell.getByRole('group', { name: 'Presenting mode' })).toBeHidden();
    await expect(shell.locator('[data-shared-window]')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('a site that asks for a password gets Chord’s own box: a wrong answer says so, a right one signs in, Cancel shows the site’s page', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/private` });
  try {
    const shell = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    const overlay = await pageWhere(app, isOverlay);
    const popover = await pageWhere(app, isPopover);
    const box = popover.getByRole('alertdialog', { name: `Sign in to ${site.origin}` });
    await expect(box).toBeVisible();
    // The realm is quoted (`<q>`, whose marks are drawn by CSS).
    await expect(box.locator('q')).toHaveText('Private area');
    // This computer's own server isn't warned about; the username field has the keyboard.
    await expect(box).not.toContainText('HTTPS');
    await expect(box.getByLabel('Username')).toBeFocused();
    // For design QA: the card and its shadow, which must end inside the popover's own view.
    mkdirSync(capturesDir, { recursive: true });
    await popover.screenshot({ path: join(capturesDir, 'sign-in-card.png'), omitBackground: true });

    await popover.keyboard.type('me');
    await popover.keyboard.press('Tab');
    await popover.keyboard.type('wrong');
    // Sign in waits a moment after the box appears (a page can't time it under a click or an Enter).
    await expect(box.getByRole('button', { name: 'Sign in' })).toBeEnabled();
    await expect(popover.locator('[data-settling]')).toHaveCount(0);
    await popover.keyboard.press('Enter');
    await expect(box).toContainText("That username and password didn't work.");
    await box.getByLabel('Username').fill('me');
    await box.getByLabel('Password').fill('secret');
    await box.getByRole('button', { name: 'Sign in' }).click();
    const tab = await pageWhere(app, (url) => url === `${site.origin}/private`);
    await expect.poll(() => tab.title()).toBe('Private area page');
    await expect(box).toBeHidden();

    // Cancel: the site's own "unauthorized" page.
    await visit(shell, overlay, `${site.origin}/staging`);
    const staging = popover.getByRole('alertdialog', { name: `Sign in to ${site.origin}` });
    await expect(staging.locator('q')).toHaveText('Staging');
    await popover.keyboard.press('Escape');
    await expect(staging).toBeHidden();
    const refused = await pageWhere(app, (url) => url === `${site.origin}/staging`);
    await expect.poll(() => refused.title()).toBe('Unauthorized');

    // A sign-in that worked holds until Chord quits: the private page loads without asking.
    await visit(shell, overlay, `${site.origin}/private`);
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().filter((w) => w.getURL() === u).length, `${site.origin}/private`)).toBe(2);
    await expect(box).toBeHidden();
  } finally {
    await app.close();
  }
});

test('a sign-in box comes back with its tab and has the keyboard again; once you’ve picked something in the command bar, it stays left (#797)', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/staging` });
  try {
    const shell = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    const overlay = await pageWhere(app, isOverlay);
    const popover = await pageWhere(app, isPopover);
    const box = popover.getByRole('alertdialog', { name: `Sign in to ${site.origin}` });
    const keys = () => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL() ?? 'nothing');
    const where = () =>
      shell.evaluate(async () => {
        const { state } = (await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { windows: Record<string, { activeChordId: string; activeTab: Record<string, string> }> } }> } } }).chord.state.snapshot());
        const [windowId, w] = Object.entries(state.windows)[0]!;
        return { windowId, tab: w.activeTab[w.activeChordId]! };
      });
    const dispatch = (command: unknown) => shell.evaluate((c) => (window as unknown as { chord: { state: { dispatch(c: unknown): Promise<void> } } }).chord.state.dispatch(c), command);
    /** Another tab over the box's, then back: no press or key of yours. */
    const awayAndBack = async () => {
      const asked = await where();
      await dispatch({ t: 'tab.open', windowId: asked.windowId, url: `${site.origin}/zoom` });
      await expect(box).toBeHidden();
      await dispatch({ t: 'tab.activate', windowId: asked.windowId, nodeId: asked.tab });
      await expect(box).toBeVisible();
    };
    await expect(box.getByLabel('Username')).toBeFocused();
    await awayAndBack();
    await expect.poll(keys).toContain('popover');

    await shell.evaluate(() => (window as unknown as { chord: { overlay: { open(m: string): Promise<void> } } }).chord.overlay.open('new'));
    await overlay.getByRole('combobox').fill('Zoom in');
    await overlay.getByRole('option', { name: /^Zoom in/ }).filter({ hasNotText: 'Search' }).click();
    await expect(overlay.getByRole('dialog')).toBeHidden();
    await expect.poll(keys).not.toContain('popover');
    await awayAndBack();
    // Given a moment to take it, had it been going to.
    await expect(popover.locator('[data-settling]')).toHaveCount(0);
    expect(await keys()).not.toContain('popover');
    expect(await keys()).not.toContain('overlay');

    // While its cards settle, the pointer still reaches Cancel, and nothing that answers.
    const reached = await box.evaluate((card) => {
      const root = card.parentElement!;
      root.setAttribute('data-settling', '');
      const hit = (name: string) => {
        const button = [...card.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!;
        const r = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      };
      const found = { cancel: hit('Cancel'), signIn: hit('Sign in') };
      root.removeAttribute('data-settling');
      return found;
    });
    expect(reached).toEqual({ cancel: true, signIn: false });
  } finally {
    await app.close();
  }
});

test('Settings → Site permissions: change an answer, ask again, or forget the site', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url.startsWith(site.origin));
    const popover = await pageWhere(app, isPopover);
    const prompt = popover.getByRole('alertdialog');
    // Settings shows a site as its origin, without "https://" (this one is plain http).
    const name = site.origin;
    const ask = () => tab.evaluate(() => Notification.requestPermission());
    const state = () => tab.evaluate(async () => (await navigator.permissions.query({ name: 'notifications' })).state);

    const first = ask();
    await prompt.getByRole('button', { name: 'Allow' }).click();
    expect(await first).toBe('granted');

    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.getByRole('button', { name: 'Site permissions' }).click();
    const siteGroup = settings.getByRole('region', { name });
    const answers = siteGroup.getByRole('radiogroup', { name: `Notifications for ${name}` });
    await expect(answers.getByRole('radio', { name: 'Allow' })).toHaveAttribute('aria-checked', 'true');

    // Block: the page is told no without being asked.
    await answers.getByRole('radio', { name: 'Block' }).click();
    await expect.poll(state).toBe('denied');
    expect(await ask()).toBe('denied');

    // Ask: the decision goes, and the next request prompts again.
    await answers.getByRole('radio', { name: 'Ask' }).click();
    await expect(siteGroup).toHaveCount(0);
    const again = ask();
    await prompt.getByRole('button', { name: 'Allow' }).click();
    expect(await again).toBe('granted');

    // Forget: everything about the site goes.
    await expect(siteGroup).toBeVisible();
    await siteGroup.getByRole('button', { name: 'Forget' }).click();
    await expect(siteGroup).toHaveCount(0);
    await expect(settings.getByText('Sites you allow or block show up here.')).toBeVisible();
    const third = ask();
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'Not now' }).click();
    await third;
  } finally {
    await app.close();
  }
});

test('window-management permission prompts, resolves getScreenDetails, and can be changed in Settings', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/window-management` });
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${site.origin}/window-management`);
    const popover = await pageWhere(app, isPopover);
    const prompt = popover.getByRole('alertdialog');
    const state = () => tab.evaluate(async () => (await navigator.permissions.query({ name: 'window-management' as PermissionName })).state);

    await tab.getByRole('button', { name: 'Ask' }).click();
    await expect(prompt).toContainText('Manage windows across your screens');
    await prompt.getByRole('button', { name: 'Allow' }).click();
    await expect.poll(() => tab.title()).toMatch(/^Screens [1-9]/);
    await expect.poll(state).toBe('granted');

    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.getByRole('button', { name: 'Site permissions' }).click();
    const siteGroup = settings.getByRole('region', { name: site.origin });
    const answers = siteGroup.getByRole('radiogroup', { name: `Window management for ${site.origin}` });
    await expect(answers.getByRole('radio', { name: 'Allow' })).toHaveAttribute('aria-checked', 'true');

    await answers.getByRole('radio', { name: 'Block' }).click();
    await expect.poll(state).toBe('denied');
    await tab.getByRole('button', { name: 'Ask' }).click();
    await expect.poll(() => tab.title()).toBe('Refused NotAllowedError');
  } finally {
    await app.close();
  }
});

test('Site permissions popover and page context menu pre-grant window-management before the site prompts', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/window-management`, CHORD_E2E_HOOKS: '1' });
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${site.origin}/window-management`);
    const popover = await pageWhere(app, isPopover);
    const state = () => tab.evaluate(async () => (await navigator.permissions.query({ name: 'window-management' as PermissionName })).state);

    // Before granting, Electron reports denied from permissions.query.
    await expect.poll(state).toBe('denied');

    // Pre-grant from the address bar's Site permissions popover.
    await shell.getByRole('button', { name: 'Site permissions' }).click();
    const card = popover.getByRole('dialog', { name: `Site permissions for ${new URL(site.origin).host}` });
    await expect(card).toBeVisible();
    await card.getByRole('radiogroup', { name: `Window management for ${new URL(site.origin).host}` }).getByRole('radio', { name: 'Allow' }).click();
    await expect.poll(state).toBe('granted');
    await card.getByRole('button', { name: 'Close' }).click();
    await expect(card).toHaveCount(0);

    // Clicking Ask now resolves getScreenDetails without prompting.
    await tab.getByRole('button', { name: 'Ask' }).click();
    await expect.poll(() => tab.title()).toMatch(/^Screens [1-9]/);

    // Right-click Site permissions submenu toggles it back off (Ask -> denied on query).
    type Hooks = { chordTestHooks: { contextMenu(id: number): string[] | null; chooseContextMenuItem(id: number, label: string): void } };
    const id = await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.id, `${site.origin}/window-management`);
    await tab.locator('body').click({ button: 'right', position: { x: 20, y: 80 } });
    await expect.poll(() => app.evaluate((_e, i) => (globalThis as unknown as Hooks).chordTestHooks.contextMenu(i), id)).toContain('Site permissions › Window management');
    await app.evaluate((_e, i) => (globalThis as unknown as Hooks).chordTestHooks.chooseContextMenuItem(i, 'Site permissions › Window management'), id);
    await expect.poll(state).toBe('denied');
  } finally {
    await app.close();
  }
});

test('a page in fullscreen covers the whole window, and leaving it brings Chord back', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/fullscreen` });
  try {
    await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${site.origin}/fullscreen`);
    const page = () =>
      app.evaluate(({ BaseWindow }, url) => {
        const w = BaseWindow.getAllWindows()[0]!;
        const children = w.contentView.children;
        const index = children.findIndex((v) => 'webContents' in v && (v as { webContents: { getURL(): string } }).webContents.getURL() === url);
        const { width, height } = w.getContentBounds();
        const b = children[index]!.getBounds();
        const covers = b.x === 0 && b.y === 0 && b.width === width && b.height === height;
        // On top: nothing that shows is above it (a view of Chord's that's hidden keeps its place in the order).
        return { covers, onTop: covers && children.slice(index + 1).every((v) => !v.getVisible()) };
      }, `${site.origin}/fullscreen`);
    expect(await page()).toEqual({ covers: false, onTop: false });
    // Esc and the page's own exit act on a window that's fullscreen: wait out the OS's transition (an
    // animation on macOS). Without a window manager to grant it (bare Xvfb), it never comes.
    const windowFullScreen = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]!.isFullScreen());
    // The page's own view of it: set once the browser has granted fullscreen and resized it.
    const documentFullScreen = () => tab.evaluate(() => document.fullscreenElement !== null);
    const fullScreened = () =>
      expect
        .poll(windowFullScreen, { timeout: 10_000 })
        .toBe(true)
        .catch((error: Error) => {
          throw new Error(`${error.message}\nThe window never went fullscreen; on X11 that takes a window manager to grant it.`);
        });

    await tab.locator('#go').click();
    await expect.poll(page).toEqual({ covers: true, onTop: true });
    await fullScreened();
    await expect.poll(documentFullScreen).toBe(true);

    // Esc leaves, as in Chrome. (Sent the way a real key arrives: Playwright's keys skip the browser's handling.)
    await app.evaluate(({ webContents }, url) => {
      const w = webContents.getAllWebContents().find((c) => c.getURL() === url)!;
      w.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      w.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    }, `${site.origin}/fullscreen`);
    await expect.poll(page).toEqual({ covers: false, onTop: false });
    // And the page knows: nothing of it stays fullscreen inside Chord's frame.
    await expect.poll(documentFullScreen).toBe(false);

    // So does the page itself.
    await expect.poll(windowFullScreen, { timeout: 10_000 }).toBe(false);
    await tab.locator('#go').click();
    await expect.poll(page).toEqual({ covers: true, onTop: true });
    await fullScreened();
    await expect.poll(documentFullScreen).toBe(true);
    // exitFullscreen can refuse while the window is still changing; ask until it goes.
    await expect
      .poll(() => tab.evaluate(() => (document.fullscreenElement ? document.exitFullscreen().then(() => true, () => false) : true)))
      .toBe(true);
    await expect.poll(page).toEqual({ covers: false, onTop: false });
  } finally {
    await app.close();
  }
});

test('a page can’t go fullscreen on its own, with no click of yours (#637)', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/fullscreen-unasked` });
  try {
    await pageWhere(app, isShell);
    // Read from the main process: Playwright's own reads of the page (its title, an evaluate) count as a gesture.
    const page = () =>
      app.evaluate(({ BaseWindow, webContents }, url) => {
        const w = webContents.getAllWebContents().find((c) => c.getURL() === url);
        return { title: w?.getTitle(), window: BaseWindow.getAllWindows()[0]!.isFullScreen() };
      }, `${site.origin}/fullscreen-unasked`);
    // Refused, never having had a gesture; nor is the window fullscreen.
    await expect.poll(page).toEqual({ title: 'Refused false', window: false });
  } finally {
    await app.close();
  }
});

test('page zoom is remembered for the site: in its other tabs, from the wheel, and after a relaunch', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  let app = await launch({ CHORD_HOME_URL: `${site.origin}/zoom?a` }, profile);
  const a = `${site.origin}/zoom?a`;
  const b = `${site.origin}/zoom?b`;
  let wheeled: number;
  try {
    const shell = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    const overlay = await pageWhere(app, isOverlay);
    await pageWhere(app, (url) => url === a);
    await runAction(shell, 'view.zoomIn');
    await runAction(shell, 'view.zoomIn');
    await expect.poll(() => zoomOf(app, a)).toBeCloseTo(1.25, 2);

    // Another tab on the same site opens at the same zoom.
    await visit(shell, overlay, b);
    await pageWhere(app, (url) => url === b);
    await expect.poll(() => zoomOf(app, b)).toBeCloseTo(1.25, 2);

    // Ctrl + wheel: Electron only reports it ("zoom-changed"), and Chord zooms. Chromium sends
    // that report for real wheels only, so the test sends Electron's report itself.
    await app.evaluate(({ webContents }, u) => {
      webContents.getAllWebContents().find((c) => c.getURL() === u)!.emit('zoom-changed', {}, 'out');
    }, b);
    await expect.poll(() => zoomOf(app, b)).toBeCloseTo(1.1, 2);
    wheeled = (await zoomOf(app, b))!;
  } finally {
    await app.close();
  }

  // Saved for the site: a relaunch opens its tabs at that zoom.
  app = await launch({}, profile);
  try {
    await pageWhere(app, isShell);
    await expect.poll(() => zoomOf(app, b), { timeout: 20_000 }).toBeCloseTo(wheeled, 2);
  } finally {
    await app.close();
  }
});

test('pages get what every Chromium browser has: chrome.app, and passkey autofill that never opens the system dialog by itself', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const shell = await pageWhere(app, isShell);
    const page = await pageWhere(app, (url) => url === `${site.origin}/`);
    const seen = await page.evaluate(async () => {
      const w = window as unknown as {
        chrome: { app: { isInstalled: boolean; getDetails(): unknown; getIsInstalled(): boolean; runningState(): string; installState(cb: (s: string) => void): void; InstallState: Record<string, string> } };
      };
      const app = w.chrome.app;
      const state = await new Promise<string>((done) => app.installState(done));
      const PKC = PublicKeyCredential as unknown as { isConditionalMediationAvailable(): Promise<boolean>; getClientCapabilities(): Promise<Record<string, boolean>> };
      // An autofill request a site makes anyway waits (no dialog), and aborting it ends it.
      const abort = new AbortController();
      const request = navigator.credentials.get({ mediation: 'conditional', signal: abort.signal, publicKey: { challenge: new Uint8Array(16) } }).then(
        () => 'resolved',
        (e: unknown) => (e as { name: string }).name,
      );
      const early = await Promise.race([request, new Promise((d) => setTimeout(() => d('waiting'), 300))]);
      abort.abort();
      return {
        app: [app.isInstalled, app.getDetails(), app.getIsInstalled(), app.runningState(), state, app.InstallState['NOT_INSTALLED']],
        native: [app.getDetails, PKC.isConditionalMediationAvailable, PKC.getClientCapabilities, navigator.credentials.get].map((f) => String(f).includes('[native code]')),
        conditional: await PKC.isConditionalMediationAvailable(),
        caps: await PKC.getClientCapabilities().then((c) => [c['conditionalGet'], c['conditionalCreate']]),
        early,
        after: await request,
      };
    });
    expect(seen).toEqual({
      app: [false, null, false, 'cannot_run', 'not_installed', 'not_installed'],
      native: [true, true, true, true],
      conditional: false,
      caps: [false, false],
      early: 'waiting',
      after: 'AbortError',
    });
    // Chord's own pages are left as they are.
    expect(await shell.evaluate(() => 'app' in ((window as unknown as { chrome?: object }).chrome ?? {}))).toBe(false);
  } finally {
    await app.close();
  }
});
