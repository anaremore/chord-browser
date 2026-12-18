/**
 * Chrome extensions end to end (ARCHITECTURE.md §12), with no network: an
 * unpacked test extension (test/fixtures/extension), and a stand-in Chrome
 * Web Store that serves packages signed with keys made on the spot.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { crx3, extensionIdOf, folderFiles, keyPair, sha256Hex, spki, zip } from '../fixtures/crx';
import { audit, expectClean, windowsHaveKeys } from './a11y-kit';
import { CODEX, answer, agents, relay } from './agents-shared';
import { failOnMainErrors, kill, watchForMainErrors } from './main-errors';

const appDir = resolve(import.meta.dirname, '../..');
const FIXTURE = resolve(appDir, 'test/fixtures/extension');
/** The fixture's ID, from the public key in its manifest. */
const FIXTURE_ID = 'ofclpclncfjjgjdhlgdfpcfolkjfpiag';

/** Pages, plus a stand-in Web Store: /update answers like Google's update service, /crx/<id>.crx serves packages. */
function startSite(packages: Map<string, Buffer> = new Map(), version = () => '1.0'): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    if (url.pathname === '/update') {
      const apps = url.searchParams.getAll('x').map((x) => {
        const id = new URLSearchParams(x).get('id') ?? '';
        const crx = packages.get(id);
        return crx
          ? `<app appid="${id}" status="ok"><updatecheck status="ok" version="${version()}" codebase="${origin}/crx/${id}.crx" hash_sha256="${sha256Hex(crx)}"/></app>`
          : `<app appid="${id}" status="error-unknownApplication"><updatecheck status="noupdate"/></app>`;
      });
      res.writeHead(200, { 'content-type': 'text/xml' });
      res.end(`<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">${apps.join('')}</gupdate>`);
      return;
    }
    const crx = url.pathname.startsWith('/crx/') ? packages.get(url.pathname.slice(5, -4)) : undefined;
    if (crx) {
      res.writeHead(200, { 'content-type': 'application/x-chrome-extension' });
      res.end(crx);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(url.pathname === '/' ? '<title>First page</title><p>A chord is three notes.</p>' : '<title>Other</title>');
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

async function launch(env: Record<string, string>, profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'))): Promise<ElectronApplication> {
  const childEnv: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_E2E_HOOKS: '1', ...env };
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir], env: childEnv, cwd: appDir }));
}

failOnMainErrors();

async function pageWhere(app: ElectronApplication, match: (url: string) => boolean): Promise<Page> {
  await expect.poll(() => app.windows().some((p) => match(p.url())), { timeout: 20_000 }).toBe(true);
  return app.windows().find((p) => match(p.url()))!;
}

const isShell = (url: string) => url.startsWith('chord://shell') || url.includes('/shell/index.html');
const isOverlay = (url: string) => url.startsWith('chord://overlay') || url.includes('/overlay/index.html');
const isSettings = (url: string) => url.startsWith('chord://settings') || url.includes('/settings/index.html');
const isPopover = (url: string) => (url.startsWith('chord://popover') || url.includes('/popover/index.html')) && !url.endsWith('#menu');
const isPopup = (url: string) => url === `chrome-extension://${FIXTURE_ID}/popup.html`;

/** The card as you add an extension: what it says, and your yes. */
async function saysYes(app: ElectronApplication, name: string): Promise<string> {
  const card = (await pageWhere(app, isPopover)).getByRole('alertdialog', { name: new RegExp(`^Add ${name}`) });
  await expect(card).toBeVisible({ timeout: 20_000 });
  const said = (await card.textContent())!;
  await card.getByRole('button', { name: 'Add', exact: true }).click();
  return said;
}

async function openSettings(app: ElectronApplication, shell: Page): Promise<Page> {
  await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('app.settings'));
  const settings = await pageWhere(app, isSettings);
  await settings.getByRole('button', { name: 'Extensions', exact: true }).click();
  return settings;
}

test('an extension: told it was installed once, its scripts and rules run, and its button lives in the sidebar shelf', async () => {
  const { server, origin } = await startSite();
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  let app = await launch({ CHORD_HOME_URL: `${origin}/`, CHORD_LOAD_EXTENSION: FIXTURE }, profile);
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${origin}/`);
    const shelf = shell.locator('[data-placement="sidebar"]');
    // Pinned by default, in the shelf, with its badge; nothing extension-related in the header.
    await expect(shelf.getByRole('button', { name: 'Chord Test, 7' })).toBeVisible({ timeout: 20_000 });
    await expect(shell.locator('[data-placement="bar"]')).toHaveCount(0);
    // The icon its service worker drew (setIcon with imageData), not the puzzle piece buttons show without one.
    const icon = shelf.getByRole('button', { name: 'Chord Test, 7' }).locator('img');
    try {
      await expect(icon).toHaveAttribute('src', /^data:image\/png/, { timeout: 10_000 });
    } catch (error) {
      // #413: what the shell was given for the button (its icon, or none), and every button's name (a failed draw says so).
      const bar = await shell.evaluate(() => (window as unknown as { chord: { extensions: { state(): Promise<{ actions: { title: string; badgeText: string; icon: string | null }[] }> } } }).chord.extensions.state());
      console.log(`[#413] the bar's actions: ${JSON.stringify(bar.actions.map((a) => ({ title: a.title, badge: a.badgeText, icon: a.icon ? `${a.icon.slice(0, 22)}… (${a.icon.length})` : null })))}`);
      // And how far its worker got drawing it (the fixture keeps each step in storage.session), read in its popup.
      const steps = await (async () => {
        await shelf.getByRole('button', { name: 'Chord Test, 7' }).click({ timeout: 5_000 });
        const popup = await pageWhere(app, isPopup);
        return popup.evaluate(async () => (await (globalThis as unknown as { chrome: { storage: { session: { get(k: string): Promise<{ iconSteps?: string[] }> } } } }).chrome.storage.session.get('iconSteps')).iconSteps ?? 'none');
      })().catch((e: Error) => `unread: ${e.message.split('\n')[0]}`);
      console.log(`[#413] its worker's steps: ${JSON.stringify(steps)}`);
      throw error;
    }
    const middle = await icon.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const g = new OffscreenCanvas(img.naturalWidth, img.naturalHeight).getContext('2d')!;
      g.drawImage(img, 0, 0);
      return [...g.getImageData(img.naturalWidth >> 1, img.naturalHeight >> 1, 1, 1).data];
    });
    expect(middle).toEqual([30, 160, 90, 255]);

    // The content script ran, and the rule the manifest enables blocks (Chord's install step turns it on).
    await expect.poll(() => tab.evaluate(() => document.documentElement.dataset['chordTestExtension'])).toBe('injected');
    const fetchFrom = (path: string) => tab.evaluate((p) => fetch(p).then(() => 'loaded', () => 'blocked'), path);
    await expect.poll(() => fetchFrom('/blocked-by-extension'), { timeout: 20_000 }).toBe('blocked');
    expect(await fetchFrom('/other')).toBe('loaded');

    // Its context-menu item (made in runtime.onInstalled) joins a page's right-click menu.
    const tabId = await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((c) => c.getURL() === url)?.id, `${origin}/`);
    const menuLabels = () =>
      app.evaluate(
        (_electron, [id, page]) =>
          (globalThis as unknown as { chordTestHooks: { extensionMenuLabels(id: number, params: object): string[] } }).chordTestHooks.extensionMenuLabels(id as number, {
            selectionText: 'chord',
            pageURL: page,
            frameURL: '',
            linkURL: '',
            srcURL: '',
            mediaType: 'none',
            isEditable: false,
          }),
        [tabId, `${origin}/`] as const,
      );
    await expect.poll(menuLabels, { timeout: 20_000 }).toContain('Chord test: “chord”');

    // The popup opens from the button, sized to its page, and closes when the page closes it.
    await shelf.getByRole('button', { name: 'Chord Test, 7' }).click();
    const popup = await pageWhere(app, isPopup);
    await expect(popup.locator('#installs')).toHaveText('Installed 1 time(s), reason install');
    await expect(popup.locator('#tab')).toHaveText('Active tab: First page');
    // Sized to its page once the page reports its size; a page slow to report shows at full size first. Its page has a
    // <div id="__chordSizer"> (#499): the sizer's own state is a Symbol.for key, which the div can't stand in for.
    await expect.poll(() => popup.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(300);
    expect(await popup.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(260);
    await popup.locator('#close').click();
    await expect.poll(() => app.windows().some((p) => isPopup(p.url()))).toBe(false);
    // The keyboard moving elsewhere in Chord (here to the page) closes it too. Headless Weston
    // never activates a window, and the popup stays open while Chord isn't the active app.
    if (process.env['XDG_SESSION_TYPE'] !== 'wayland') {
      await shelf.getByRole('button', { name: 'Chord Test, 7' }).click();
      const second = await pageWhere(app, isPopup);
      // Once it's shown and has the keyboard itself: given away before that, there'd be nothing to see it leave (#413).
      await expect.poll(() => second.evaluate(() => document.hasFocus())).toBe(true);
      await app.evaluate(({ webContents }, id) => webContents.fromId(id!)?.focus(), tabId);
      try {
        await expect.poll(() => app.windows().some((p) => isPopup(p.url()))).toBe(false);
      } catch (error) {
        // #413: whether Chord's window had the keyboard, and Chord was the active app, as the tab took focus.
        const focus = await app.evaluate(({ BaseWindow, BrowserWindow }) => ({
          windows: BaseWindow.getAllWindows().map((w) => ({ focused: w.isFocused(), visible: w.isVisible() })),
          focusedWindow: Boolean(BrowserWindow.getFocusedWindow() ?? BaseWindow.getFocusedWindow?.()),
        }));
        console.log(`[#413] focus as the popup stayed open: ${JSON.stringify(focus)}`);
        throw error;
      }
    }

    // The puzzle piece lists every extension; unpinning takes the button off the shelf but not off the list.
    const overlay = await pageWhere(app, isOverlay);
    await shelf.getByRole('button', { name: 'Extensions', exact: true }).click();
    const list = overlay.getByRole('dialog', { name: 'Extensions' });
    await list.getByRole('button', { name: 'Unpin Chord Test' }).click();
    await expect(shelf.getByRole('button', { name: 'Chord Test, 7' })).toHaveCount(0);
    await expect(list.getByRole('button', { name: 'Pin Chord Test' })).toBeVisible();
    await expect(list.getByRole('button', { name: /^Chord Test/ })).toBeVisible();
    await list.getByRole('button', { name: 'Pin Chord Test' }).click();
    await overlay.keyboard.press('Escape');
    await expect(shelf.getByRole('button', { name: 'Chord Test, 7' })).toBeVisible();

    // Settings can move the buttons to the title bar.
    const settings = await openSettings(app, shell);
    await settings.getByRole('radio', { name: 'In the title bar' }).click();
    await expect(shell.locator('[data-placement="sidebar"]')).toHaveCount(0);
    await expect(shell.locator('[data-placement="bar"]').getByRole('button', { name: 'Chord Test, 7' })).toBeVisible();
    await settings.getByRole('radio', { name: 'In the sidebar' }).click();
    await expect(shelf.getByRole('button', { name: 'Chord Test, 7' })).toBeVisible();

    // Collapsed, with the buttons in the sidebar: the minimal bar keeps only the puzzle piece.
    await shell.getByRole('button', { name: 'Hide sidebar' }).click();
    const bar = shell.locator('[data-placement="bar"]');
    await expect(bar.getByRole('button', { name: 'Extensions', exact: true })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Chord Test, 7' })).toHaveCount(0);
    await shell.getByRole('button', { name: 'Show sidebar' }).click();
    // Shown in main's state, so the next launch has it: closed sooner, the click may not have arrived (#706).
    await expect(shell.getByRole('button', { name: 'Hide sidebar' })).toBeVisible();
  } finally {
    await app.close();
  }

  // Next launch: it loads from what was saved, and isn't told it was installed again.
  app = await launch({ CHORD_HOME_URL: `${origin}/` }, profile);
  try {
    const shell = await pageWhere(app, isShell);
    const shelf = shell.locator('[data-placement="sidebar"]');
    await shelf.getByRole('button', { name: 'Chord Test, 7' }).click({ timeout: 20_000 });
    const popup = await pageWhere(app, isPopup);
    await expect(popup.locator('#installs')).toHaveText('Installed 1 time(s), reason install');
  } finally {
    await app.close();
    server.close();
  }
});

test('the Web Store: a verified package installs, a tampered one is refused, and Remove takes it out', async () => {
  const developer = keyPair('rsa');
  const publisher = keyPair('ec');
  const id = extensionIdOf(developer.publicKey);
  const files = folderFiles(FIXTURE);
  const good = crx3(zip(files), developer, [developer, publisher]);
  const otherDeveloper = keyPair('rsa');
  const otherId = extensionIdOf(otherDeveloper.publicKey);
  const tampered = crx3(zip(files), otherDeveloper, [otherDeveloper, publisher]);
  tampered[tampered.length - 200]! ^= 0x01;
  const { server, origin } = await startSite(
    new Map([
      [id, good],
      [otherId, tampered],
    ]),
  );
  const app = await launch({
    CHORD_HOME_URL: `${origin}/`,
    CHORD_WEBSTORE_UPDATE_URL: `${origin}/update`,
    CHORD_WEBSTORE_PUBLISHER_KEY_HASH: sha256Hex(spki(publisher.publicKey)),
  });
  try {
    const shell = await pageWhere(app, isShell);
    // No extensions: no shelf.
    await expect(shell.locator('[data-placement="sidebar"]')).toHaveCount(0);
    const settings = await openSettings(app, shell);
    const field = settings.getByRole('textbox', { name: 'Chrome Web Store link or extension ID' });
    const status = settings.locator('#extension-add-status');

    await field.fill(`https://chromewebstore.google.com/detail/chord-test/${id}`);
    await settings.getByRole('button', { name: 'Add', exact: true }).click();
    await saysYes(app, 'Chord Test Extension');
    await expect(status).toHaveText('Added Chord Test Extension.', { timeout: 20_000 });
    await expect(settings.getByRole('listitem', { name: 'Chord Test Extension' })).toBeVisible();
    await expect(shell.locator('[data-placement="sidebar"]').getByRole('button', { name: /^Chord Test/ })).toBeVisible();
    // The ruleset its manifest enables is on by the time it says Added (#528: a worker that didn't start left it off);
    // polled briefly, as above, for the rule to reach the network service (round 1 of #541, N2).
    const tab = await pageWhere(app, (url) => url === `${origin}/`);
    const fetchFrom = (path: string) => tab.evaluate((p) => fetch(p).then(() => 'loaded', () => 'blocked'), path);
    await expect.poll(() => fetchFrom('/blocked-by-extension'), { timeout: 5_000 }).toBe('blocked');
    expect(await fetchFrom('/other')).toBe('loaded');

    await field.fill(otherId);
    await settings.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(status).toHaveText(/signature/, { timeout: 20_000 });
    await expect(settings.getByRole('listitem')).toHaveCount(1);

    // Remove asks a second time, in place.
    await settings.getByRole('button', { name: 'Remove Chord Test Extension', exact: true }).click();
    await settings.getByRole('button', { name: 'Remove Chord Test Extension for good' }).click();
    await expect(settings.getByText('No extensions yet.')).toBeVisible();
    await expect(shell.locator('[data-placement="sidebar"]')).toHaveCount(0);
  } finally {
    await app.close();
    server.close();
  }
});

/** You go to that window: the browser's, or Settings. */
const toWindow = (app: ElectronApplication, of: 'shell' | 'settings') =>
  app.evaluate(({ BaseWindow, webContents }, page) => {
    const its = webContents.getAllWebContents().find((c) => c.getURL().startsWith(`chord://${page}`) || c.getURL().includes(`/${page}/index.html`))!;
    BaseWindow.getAllWindows().find((w) => w.contentView.children.some((view) => (view as Electron.WebContentsView).webContents === its))!.focus();
  }, of);

/** A rule that blocks requests whose address has `word`. */
const blocks = (word: string) => JSON.stringify([{ id: 1, priority: 1, action: { type: 'block' }, condition: { urlFilter: word, resourceTypes: ['xmlhttprequest', 'other'] } }]);

/** `body` (an async function's) run as the extension, in a page of its own with its worker left out; its answer. */
const asExtension = (app: ElectronApplication, origin: string, id: string, body: string): Promise<unknown> =>
  app.evaluate(
    async ({ BrowserWindow, webContents }, [home, extension, code]) => {
      const session = webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session;
      const window = new BrowserWindow({ show: false, webPreferences: { session, sandbox: true, contextIsolation: true } });
      const contents = window.webContents;
      try {
        await contents.loadURL('about:blank');
        contents.debugger.attach('1.3');
        await contents.debugger.sendCommand('Network.enable');
        await contents.debugger.sendCommand('Network.setBypassServiceWorker', { bypass: true });
        await contents.loadURL(`chrome-extension://${extension}/_generated_background_page.html`);
        return (await contents.executeJavaScript(`(async () => { ${code} })()`)) as unknown;
      } finally {
        window.destroy();
      }
    },
    [origin, id, body] as const,
  );

/** A store with one extension in it (by version), Chord over a kept profile, and whether a page's request gets through. */
async function storeWith(manifest: Record<string, unknown>, files: Record<string, string>) {
  const developer = keyPair('rsa');
  const publisher = keyPair('ec');
  const id = extensionIdOf(developer.publicKey);
  /** The store's newest. */
  const offer = (next: string, of: Record<string, unknown>, its: Record<string, string>) => {
    version = next;
    packages.set(id, packed(next, of, its));
  };
  const packed = (version: string, of = manifest, its = files) => crx3(zip({ 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Only Rules', version, ...of }), ...its }), developer, [developer, publisher]);
  let version = '1.0';
  const packages = new Map([[id, packed(version)]]);
  const { server, origin } = await startSite(packages, () => version);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const start = (env: Record<string, string> = {}) => launch({ ...env, CHORD_HOME_URL: `${origin}/`, CHORD_WEBSTORE_UPDATE_URL: `${origin}/update`, CHORD_WEBSTORE_PUBLISHER_KEY_HASH: sha256Hex(spki(publisher.publicKey)) }, profile);
  return {
    id,
    origin,
    profile,
    start,
    close: () => server.close(),
    offer,
    /** The store has a newer version, and Chord takes it: resolves once it's loaded (or `until` is: the stand-in, say). */
    update: async (app: ElectronApplication, next: string, of: Record<string, unknown>, its: Record<string, string>, until = 'Only Rules') => {
      offer(next, of, its);
      const settings = await openSettings(app, await pageWhere(app, isShell));
      await settings.getByRole('button', { name: 'Check for updates' }).click();
      const loaded = () => app.evaluate(({ webContents }, home) => webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session.extensions.getAllExtensions().map((e) => `${e.name} ${e.version}`), origin);
      await expect.poll(loaded, { timeout: 20_000 }).toContain(`${until} ${next}`);
    },
    remove: async (app: ElectronApplication) => {
      const settings = await openSettings(app, await pageWhere(app, isShell));
      await settings.getByRole('button', { name: 'Remove Only Rules', exact: true }).click();
      await settings.getByRole('button', { name: 'Remove Only Rules for good' }).click();
      await expect(settings.getByText('No extensions yet.')).toBeVisible();
    },
    add: async (app: ElectronApplication) => {
      const settings = await openSettings(app, await pageWhere(app, isShell));
      await settings.getByRole('textbox', { name: 'Chrome Web Store link or extension ID' }).fill(id);
      await settings.getByRole('button', { name: 'Add', exact: true }).click();
      await saysYes(app, 'Only Rules');
      await expect(settings.locator('#extension-add-status')).toHaveText('Added Only Rules.', { timeout: 20_000 });
      return settings;
    },
    /** Whether a page's request for `path` is blocked, once it's settled there. */
    blocked: async (app: ElectronApplication, path: string) => {
      const tab = await pageWhere(app, (url) => url === `${origin}/`);
      await tab.waitForLoadState('load');
      return tab.evaluate((p) => fetch(p, { cache: 'no-store' }).then(() => false, () => true), path);
    },
  };
}

for (const worker of [false, true]) {
  test(`an extension’s rulesets, ${worker ? 'with' : 'with no'} service worker: its manifest’s as it’s added and at each new version, its rules changed too; its own choice within one (#686)`, async () => {
    test.setTimeout(150_000);
    const background = worker ? { background: { service_worker: 'sw.js' } } : {};
    const sw: Record<string, string> = worker ? { 'sw.js': '/* leaves it all to its manifest */' } : {};
    const manifest = (rulesets: Record<string, boolean>) => ({
      permissions: ['declarativeNetRequest'],
      ...background,
      declarative_net_request: { rule_resources: Object.entries(rulesets).map(([id, enabled]) => ({ id, enabled, path: `${id}.json` })) },
    });
    const store = await storeWith(manifest({ on: true, off: false }), { ...sw, 'on.json': blocks('old-rule'), 'off.json': blocks('disabled-rule') });
    const { id, origin } = store;
    const enabled = async (app: ElectronApplication) => ((await asExtension(app, origin, id, 'return chrome.declarativeNetRequest.getEnabledRulesets();')) as string[]).sort();
    let app = await store.start();
    const relaunch = async () => {
      await app.close();
      app = await store.start();
      await pageWhere(app, (url) => url === `${origin}/`);
    };
    /** Which of these are blocked, of everything a ruleset here has ever blocked. */
    const blocking = async () => {
      const out: string[] = [];
      for (const word of ['old-rule', 'new-rule', 'fresh-rule', 'disabled-rule', 'nothing']) if (await store.blocked(app, `/${word}`)) out.push(word);
      return out;
    };
    try {
      expect(await blocking()).toEqual([]);
      await store.add(app);
      await expect.poll(blocking).toEqual(['old-rule']);
      await relaunch();
      await expect.poll(blocking).toEqual(['old-rule']);

      // Its own choice, within a version: through a relaunch, and Remove then Undo.
      await asExtension(app, origin, id, "await chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ['off'], disableRulesetIds: ['on'] });");
      await relaunch();
      await expect.poll(blocking).toEqual(['disabled-rule']);
      await store.remove(app);
      await (await pageWhere(app, isShell)).evaluate((ext) => (window as unknown as { chord: { state: { dispatch(c: unknown): Promise<void> } } }).chord.state.dispatch({ t: 'extension.restore', profileId: 'default', id: ext }), id);
      await expect.poll(blocking).toEqual(['disabled-rule']);

      // A new version, its rules changed and a ruleset added: exactly its manifest's, and they last.
      const second = { ...sw, 'on.json': blocks('new-rule'), 'off.json': blocks('disabled-rule'), 'fresh.json': blocks('fresh-rule') };
      await store.update(app, '2.0', manifest({ on: true, off: false, fresh: true }), second);
      await expect.poll(blocking).toEqual(['new-rule', 'fresh-rule']);
      expect(await enabled(app)).toEqual(['fresh', 'on']);
      await relaunch();
      await expect.poll(blocking).toEqual(['new-rule', 'fresh-rule']);

      // Removed and added again, with Chord open throughout.
      await store.remove(app);
      await store.add(app);
      await expect.poll(blocking).toEqual(['new-rule', 'fresh-rule']);

      // As one updated before #686 was left: told, its rulesets off, and nothing of them remembered.
      await asExtension(app, origin, id, "await chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds: ['on', 'fresh'] });");
      await app.close();
      const db = new DatabaseSync(join(store.profile, 'chord.db'));
      expect(db.prepare('UPDATE extension SET rulesets = NULL, notified_version = version WHERE id = ?').run(id).changes).toBe(1);
      db.close();
      app = await store.start();
      await expect.poll(blocking, { timeout: 20_000 }).toEqual(['new-rule', 'fresh-rule']);
    } finally {
      await app.close();
      store.close();
    }
  });
}

test('Chord killed partway through an update, its rulesets set for the new version: the next launch has the old one, with exactly what it had on, and then updates (#686)', async () => {
  test.setTimeout(120_000);
  const manifest = { permissions: ['declarativeNetRequest'], declarative_net_request: { rule_resources: [{ id: 'on', enabled: true, path: 'on.json' }, { id: 'off', enabled: false, path: 'off.json' }] } };
  // `on` is as it was, so nothing but Chord turns it off again; `off` has changed.
  const second = [manifest, { 'on.json': blocks('old-rule'), 'off.json': blocks('new-off') }] as const;
  const store = await storeWith(manifest, { 'on.json': blocks('old-rule'), 'off.json': blocks('old-off') });
  let app = await store.start();
  try {
    await store.add(app);
    await expect.poll(() => store.blocked(app, '/old-rule')).toBe(true);
    await asExtension(app, store.origin, store.id, "await chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ['off'], disableRulesetIds: ['on'] });");
    await app.close();
    app = await store.start({ CHORD_E2E_RULES_HOLD_MS: '60000' });
    await store.update(app, '2.0', ...second, 'Rules');
    // Chromium writes its own settings every 10 s.
    await new Promise((resolve) => setTimeout(resolve, 13_000));
    const folders = () => readdirSync(join(store.profile, 'Extensions', 'default', store.id)).sort();
    expect(folders()).toEqual(['1.0_0', '2.0_0', '2.0_0_rules']);
    await kill(app);

    app = await store.start();
    await expect.poll(() => store.blocked(app, '/old-off'), { timeout: 20_000 }).toBe(true);
    expect(await store.blocked(app, '/old-rule')).toBe(false);
    // What the update left goes, its stand-in too.
    await expect.poll(folders).toEqual(['1.0_0']);
    await store.update(app, '2.0', ...second);
    await expect.poll(() => store.blocked(app, '/old-rule')).toBe(true);
    for (const word of ['old-off', 'new-off']) expect(await store.blocked(app, `/${word}`), word).toBe(false);
  } finally {
    await app.close().catch(() => undefined);
    store.close();
  }
});

test('a blocker that puts back the lists you chose as it starts keeps them through an update: its manifest’s are set before it runs (#686)', async () => {
  test.setTimeout(120_000);
  // As uBlock Origin Lite does: each start, what's on is made what was chosen; and its errors are kept.
  const sw = `
    const dnr = chrome.declarativeNetRequest;
    (async () => {
      const { chosen, version } = await chrome.storage.local.get(['chosen', 'version']);
      const on = await dnr.getEnabledRulesets();
      const want = chosen ?? on;
      const failed = await dnr.updateEnabledRulesets({ enableRulesetIds: want.filter((r) => !on.includes(r)), disableRulesetIds: on.filter((r) => !want.includes(r)) }).then(() => null, (e) => e.message);
      await chrome.storage.local.set({ version: chrome.runtime.getManifest().version, found: on, failed });
    })();`;
  const manifest = {
    permissions: ['declarativeNetRequest', 'storage'],
    background: { service_worker: 'sw.js' },
    declarative_net_request: { rule_resources: [{ id: 'ads', enabled: true, path: 'ads.json' }, { id: 'malware', enabled: true, path: 'malware.json' }, { id: 'cookies', enabled: false, path: 'cookies.json' }] },
  };
  const rules = (n: number) => ({ 'sw.js': sw, 'ads.json': blocks(`ads-${n}`), 'malware.json': blocks(`malware-${n}`), 'cookies.json': blocks(`cookies-${n}`) });
  const store = await storeWith(manifest, rules(1));
  const app = await store.start();
  try {
    await store.add(app);
    const own = (body: string) => asExtension(app, store.origin, store.id, body);
    await expect.poll(() => own("return (await chrome.storage.local.get('version')).version;")).toBe('1.0');
    // You turn one of its lists off, and another on.
    await own("await chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ['cookies'], disableRulesetIds: ['malware'] }); await chrome.storage.local.set({ chosen: ['ads', 'cookies'] });");
    await store.update(app, '2.0', manifest, rules(2));
    await expect.poll(() => own("return (await chrome.storage.local.get('version')).version;")).toBe('2.0');
    // It found its manifest's, as in Chrome, and what it then asked for was done.
    expect(await own("const { found, failed } = await chrome.storage.local.get(['found', 'failed']); return { found: found.sort(), failed, on: (await chrome.declarativeNetRequest.getEnabledRulesets()).sort() };")).toEqual({ found: ['ads', 'malware'], failed: null, on: ['ads', 'cookies'] });
    for (const [word, is] of [['ads-2', true], ['cookies-2', true], ['malware-2', false], ['ads-1', false]] as const) await expect.poll(() => store.blocked(app, `/${word}`), { message: word }).toBe(is);
  } finally {
    await app.close();
    store.close();
  }
});

test('an extension that loads itself again (chrome.runtime.reload): it’s back, its update wins over it, and removed it stays out (#776)', async () => {
  test.setTimeout(150_000);
  const manifest = { permissions: ['storage'], background: { service_worker: 'sw.js' } };
  // Each start of its worker, and its version.
  const files = { 'sw.js': "chrome.storage.local.get('runs').then(({ runs = 0 }) => chrome.storage.local.set({ runs: runs + 1, version: chrome.runtime.getManifest().version }));" };
  const store = await storeWith(manifest, files);
  const app = await store.start();
  try {
    await store.add(app);
    const said = (): Promise<{ runs?: number; version?: string }> => asExtension(app, store.origin, store.id, "return chrome.storage.local.get(['runs', 'version']);").catch(() => ({})) as Promise<{ runs?: number; version?: string }>;
    /** It asks to be loaded again, from a page of its own: which goes with it, so there's no answer to wait for. */
    const reloads = () => asExtension(app, store.origin, store.id, 'setTimeout(() => chrome.runtime.reload(), 20); await new Promise((r) => setTimeout(r, 60));').catch(() => undefined);
    const loaded = () => app.evaluate(({ webContents }, home) => webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session.extensions.getAllExtensions().map((e) => `${e.name} ${e.version}`).sort(), store.origin);
    await expect.poll(async () => (await said()).runs ?? 0, { timeout: 20_000 }).toBeGreaterThan(0);
    // Chord's own ad blocking is in the session too, and nothing here is to touch it.
    const others = (await loaded()).filter((e) => !e.startsWith('Only Rules'));
    for (let i = 0; i < 3; i++) {
      const before = (await said()).runs!;
      await reloads();
      await expect.poll(async () => (await said()).runs ?? 0, { timeout: 20_000 }).toBeGreaterThan(before);
      expect(await loaded()).toEqual([...others, 'Only Rules 1.0'].sort());
    }

    // Over and over, as its update goes in.
    let updating = true;
    const meanwhile = (async () => {
      while (updating) await reloads();
    })();
    await store.update(app, '2.0', manifest, files).finally(() => (updating = false));
    await meanwhile;
    await expect.poll(async () => (await said()).version, { timeout: 20_000 }).toBe('2.0');
    // Longer than one that went out has to come back by itself.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect(await loaded()).toEqual([...others, 'Only Rules 2.0'].sort());
    expect(readdirSync(join(store.profile, 'Extensions', 'default', store.id))).toEqual(['2.0_0']);

    await reloads();
    await store.remove(app);
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect(await loaded()).toEqual(others);
  } finally {
    await app.close();
    store.close();
  }
});

test('an extension that loads itself again and can’t, as its folder can’t be read for a moment: Chord loads it 3 s later (#776)', async () => {
  const manifest = { permissions: ['storage'], background: { service_worker: 'sw.js' } };
  const files = { 'sw.js': "chrome.storage.local.get('runs').then(({ runs = 0 }) => chrome.storage.local.set({ runs: runs + 1 }));" };
  const store = await storeWith(manifest, files);
  const app = await store.start();
  const folder = join(store.profile, 'Extensions', 'default', store.id, '1.0_0');
  try {
    await store.add(app);
    const runs = () => asExtension(app, store.origin, store.id, "return (await chrome.storage.local.get('runs')).runs ?? 0;").catch(() => 0) as Promise<number>;
    await expect.poll(runs).toBeGreaterThan(0);
    const before = await runs();
    await app.evaluate(({ webContents }, { home, id }) => {
      const { extensions } = webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session;
      const said: { what: string; at: number }[] = ((globalThis as unknown as { said: unknown }).said = []);
      for (const what of ['unloaded', 'loaded'] as const) extensions.on(`extension-${what}` as 'extension-loaded', (_event, ext) => void (ext.id === id && said.push({ what, at: Date.now() })));
    }, { home: store.origin, id: store.id });
    const said = () => app.evaluate(() => (globalThis as unknown as { said: { what: string; at: number }[] }).said);
    renameSync(folder, `${folder}-away`);
    await asExtension(app, store.origin, store.id, 'setTimeout(() => chrome.runtime.reload(), 20); await new Promise((r) => setTimeout(r, 60));').catch(() => undefined);
    await expect.poll(async () => (await said()).length).toBe(1);
    // Electron looks for it within a few ms, and not again.
    await new Promise((resolve) => setTimeout(resolve, 500));
    renameSync(`${folder}-away`, folder);
    await expect.poll(async () => (await said()).length, { timeout: 20_000 }).toBe(2);
    const [out, back] = await said();
    expect([out!.what, back!.what]).toEqual(['unloaded', 'loaded']);
    expect(back!.at - out!.at).toBeGreaterThan(2_900);
    await expect.poll(runs, { timeout: 20_000 }).toBeGreaterThan(before);
  } finally {
    await app.close();
    store.close();
  }
});

test('adding an extension asks first (#591): what it asks for, before any of it is loaded; the keyboard stays where it is; Cancel leaves nothing', async () => {
  const store = await storeWith(
    { name: '__MSG_title__', default_locale: 'en', permissions: ['storage', 'cookies'], host_permissions: ['<all_urls>'], content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['c.js'] }] },
    { 'c.js': "document.documentElement.dataset.helper = 'here';", '_locales/en/messages.json': JSON.stringify({ Title: { message: 'Page Helper' } }), '_locales/pt_BR/messages.json': JSON.stringify({ Title: { message: 'Ajudante' } }) },
  );
  // In Portuguese (as Linux is told), where its name is its English one all the same: the card's and the installed one's.
  const app = await store.start({ LANGUAGE: 'pt_BR', LC_ALL: 'pt_BR.UTF-8' });
  const installed = () => app.evaluate(({ webContents }, home) => webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session.extensions.getAllExtensions().map((e) => e.name), store.origin);
  const folders = () => (existsSync(join(store.profile, 'Extensions', 'default', store.id)) ? readdirSync(join(store.profile, 'Extensions', 'default', store.id)) : []);
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${store.origin}/`);
    const before = await installed();
    // The last of the window's own views to load, as Chord starts: each takes the keyboard as it does.
    await (await pageWhere(app, (url) => url.startsWith('chord://preview') || url.includes('/preview/index.html'))).waitForLoadState('load');
    /** As *Add to Chord* does, with the keyboard in the page. */
    const adds = async () => {
      await app.evaluate(({ webContents }, home) => webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.focus(), store.origin);
      await shell.evaluate((id) => void ((window as unknown as { added: unknown }).added = (window as unknown as { chord: { extensions: { install(id: string): Promise<unknown> } } }).chord.extensions.install(id)), store.id);
      const card = (await pageWhere(app, isPopover)).getByRole('alertdialog', { name: 'Add Page Helper to Personal?' });
      await expect(card).toBeVisible({ timeout: 20_000 });
      return card;
    };
    const answered = () => shell.evaluate(() => (window as unknown as { added: Promise<unknown> }).added);
    const filled = (card: Locator) => card.getByRole('button').evaluateAll((all) => all.filter((b) => /primary/.test(b.className)).map((b) => b.textContent));

    let card = await adds();
    await expect(card).toContainText('From the Chrome Web Store');
    await expect(card).toContainText('It will be able to:Read and change everything on every siteIncluding what you type thereUse your sign-insThe cookies that keep you signed in to sites');
    expect([await filled(card), await installed(), folders()]).toEqual([['Cancel'], before, ['1.0_0']]);
    // What you type still goes to the page.
    await tab.evaluate(() => void addEventListener('keydown', (e) => (document.title = `typed ${e.key}`)));
    await app.evaluate(({ webContents }) => {
      const focused = webContents.getFocusedWebContents()!;
      for (const type of ['keyDown', 'keyUp'] as const) focused.sendInputEvent({ type, keyCode: 'Return' });
    });
    await expect(tab).toHaveTitle('typed Enter');
    for (const appearance of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, to) => void (nativeTheme.themeSource = to), appearance);
      expectClean(await audit(await pageWhere(app, isPopover), `adding an extension, ${appearance}`, { appearance }));
    }
    await card.getByRole('button', { name: 'Cancel' }).click();
    expect(await answered()).toEqual({ ok: false, error: '', canceled: true });
    await expect(card).toHaveCount(0);
    expect([await installed(), folders()]).toEqual([before, []]);

    card = await adds();
    await card.getByRole('button', { name: 'Add', exact: true }).click();
    // By the name the card had.
    expect(await answered()).toEqual({ ok: true, name: 'Page Helper' });
    expect((await installed()).filter((name) => !before.includes(name))).toEqual(['Page Helper']);
    await tab.reload();
    expect(await tab.evaluate(() => document.documentElement.dataset['helper'])).toBe('here');
  } finally {
    await app.close();
    store.close();
  }
});

test('an update that asks for more waits for a yes (#591): the old one runs on, through a relaunch too; its card, from the toast and from Settings', async () => {
  test.skip(process.env['XDG_SESSION_TYPE'] === 'wayland', 'the toast waits until you’re in its window; headless Weston puts none in front');
  test.setTimeout(150_000);
  const files = { 'c.js': "document.documentElement.dataset.clipper = 'here';" };
  const asks = (...sites: string[]) => ({ permissions: ['storage'], host_permissions: sites, content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['c.js'] }] });
  const store = await storeWith({ permissions: ['storage'] }, files);
  let app = await store.start();
  const running = () => app.evaluate(({ webContents }, home) => webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session.extensions.getAllExtensions().find((e) => e.name === 'Only Rules')?.version, store.origin);
  const folders = () => readdirSync(join(store.profile, 'Extensions', 'default', store.id));
  const card = async () => (await pageWhere(app, isPopover)).getByRole('alertdialog', { name: 'Only Rules’s update asks for more' });
  const scripted = async () => {
    const tab = await pageWhere(app, (url) => url === `${store.origin}/`);
    await tab.reload();
    return tab.evaluate(() => document.documentElement.dataset['clipper'] ?? 'not here');
  };
  /** A key as it's pressed, or as it goes on while it's held. */
  const key = (keyCode: string, held = false) =>
    app.evaluate(({ webContents }, [code, repeats]) => {
      const cards = webContents.getAllWebContents().find((c) => c.getURL().includes('popover') && !c.getURL().endsWith('#menu'))!;
      for (const type of ['keyDown', 'char', 'keyUp'] as const) cards.sendInputEvent({ type, keyCode: code, modifiers: repeats ? ['isautorepeat'] : [] });
    }, [keyCode, held] as const);
  try {
    const settings = await store.add(app);
    // Its card was in the browser's window.
    await toWindow(app, 'settings');
    store.offer('2.0', asks('http://127.0.0.1/*', 'https://notes.example/*'), files);
    await settings.getByRole('button', { name: 'Check for updates' }).click();
    const toast = (await pageWhere(app, isShell)).getByRole('group', { name: 'Only Rules’s update asks for more' });
    await expect(settings.getByText('An update asks for more')).toBeVisible({ timeout: 20_000 });
    await expect(settings.getByText('No other updates.')).toBeVisible();
    // You're in Settings: the toast waits until you're in its window.
    await expect(toast).toHaveCount(0);
    await toWindow(app, 'shell');
    await expect(toast).toBeVisible();
    await expect(settings.getByText(/^Waiting since [A-Z][a-z]+ \d+\. It won’t get updates, including security fixes, until you allow this\.$/)).toBeVisible();
    expect([await running(), folders(), await scripted()]).toEqual(['1.0', ['1.0_0'], 'not here']);
    // No card by itself.
    await expect(await card()).toHaveCount(0);

    await toast.getByRole('button', { name: 'Review' }).click();
    const asked = await card();
    await expect(asked).toContainText('It keeps working as it is until you choose');
    await expect(asked).toContainText('It won’t get updates, including security fixes, until you allow this');
    await expect(asked.locator('ul')).toContainText('Read and change 127.0.0.1 (only over connections that aren’t secure) and notes.example');
    await expect(asked.getByRole('button', { name: 'Keep the old version' })).toBeFocused();
    // Still down from pressing *Review*: it answers nothing.
    await key('Return', true);
    await expect(asked).toBeVisible();
    await key('Return');
    await expect(asked).toHaveCount(0);
    expect([await running(), folders()]).toEqual(['1.0', ['1.0_0']]);

    await app.close();
    app = await store.start();
    await pageWhere(app, (url) => url === `${store.origin}/`);
    const again = await openSettings(app, await pageWhere(app, isShell));
    expect(await running()).toBe('1.0');
    await again.getByRole('button', { name: 'Review Only Rules’s update' }).click();
    await expect(await card()).toBeVisible();

    // The store has another by the time you say yes: that isn't what you said yes to.
    store.offer('3.0', { ...asks('http://127.0.0.1/*'), permissions: ['storage', 'cookies', ...Array.from({ length: 30 }, (_, i) => `somethingNew${i}`)] }, files);
    await (await card()).getByRole('button', { name: 'Update' }).click();
    await expect(await card()).toContainText('Use your sign-ins', { timeout: 20_000 });
    // However much it asks for, its buttons are in the smallest window (480 high).
    expect((await (await card()).boundingBox())!.height).toBeLessThan(420);
    for (const appearance of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, to) => void (nativeTheme.themeSource = to), appearance);
      expectClean(await audit(await pageWhere(app, isPopover), `held update, ${appearance}`, { appearance }));
    }
    expect([await running(), folders()]).toEqual(['1.0', ['1.0_0']]);
    await (await card()).getByRole('button', { name: 'Update' }).click();
    await expect((await pageWhere(app, isShell)).getByRole('group', { name: 'Updated Only Rules' })).toBeVisible({ timeout: 20_000 });
    await expect(again.getByText('An update asks for more')).toHaveCount(0);
    expect([await running(), folders(), await scripted()]).toEqual(['3.0', ['3.0_0'], 'here']);
  } finally {
    await app.close();
    store.close();
  }
});

test('the record of what you allowed an extension is lost: it runs on, and its next update asks about what it has too (#591)', async () => {
  const store = await storeWith({ permissions: ['storage', 'notifications'] }, {});
  let app = await store.start();
  try {
    await store.add(app);
    await app.close();
    const db = new DatabaseSync(join(store.profile, 'chord.db'));
    const { access } = db.prepare('SELECT access FROM extension WHERE id = ?').get(store.id) as { access: string };
    expect(JSON.parse(access)).toEqual({ v: 1, agreed: { sites: [], unread: [], permissions: ['notifications'], devtools: false } });
    db.prepare("UPDATE extension SET access = '{ not json' WHERE id = ?").run(store.id);
    db.close();

    app = await store.start();
    const settings = await openSettings(app, await pageWhere(app, isShell));
    await expect(settings.getByText('Didn’t load')).toHaveCount(0);
    store.offer('2.0', { permissions: ['storage', 'notifications', 'cookies'] }, {});
    await settings.getByRole('button', { name: 'Check for updates' }).click();
    await expect(settings.getByText('An update needs your OK')).toBeVisible({ timeout: 20_000 });
    await settings.getByRole('button', { name: 'Review Only Rules’s update' }).click();
    const card = (await pageWhere(app, isPopover)).getByRole('alertdialog', { name: 'Only Rules’s update needs your OK' });
    await expect(card).toContainText(/It can already:Show notifications.*It would also be able to:Use your sign-ins/);
    await card.getByRole('button', { name: 'Update' }).click();
    await expect((await pageWhere(app, isShell)).getByRole('group', { name: 'Updated Only Rules' })).toBeVisible({ timeout: 20_000 });
  } finally {
    await app.close();
    store.close();
  }
});

test('what’s given to an extension while it’s used is what Chromium gives it, through a relaunch and an update, until it’s taken back; what isn’t in its record never is (#732)', async () => {
  test.setTimeout(150_000);
  const asks = { permissions: ['storage', 'scripting'], optional_permissions: ['alarms', 'power'], optional_host_permissions: ['http://127.0.0.1/*', 'http://localhost/*'], background: { service_worker: 'sw.js' } };
  const files = { 'sw.js': "chrome.runtime.onInstalled.addListener(async ({ reason }) => { const { told = [] } = await chrome.storage.local.get('told'); await chrome.storage.local.set({ told: [...told, reason] }); });" };
  const store = await storeWith(asks, files);
  const other = store.origin.replace('127.0.0.1', 'localhost');
  const site = { sites: ['http://127.0.0.1/*'], permissions: [] as string[] };
  const both = { ...site, permissions: ['alarms'] };
  let app = await store.start();
  const hook = (name: 'extensionGive' | 'extensionTakeBack', what: typeof site) =>
    app.evaluate((_electron, [of, id, given]) => (globalThis as unknown as { chordTestHooks: Record<string, (id: string, given: unknown) => Promise<unknown>> }).chordTestHooks[of]!(id, given), [name, store.id, what] as const);
  /** What it can do, as the extension: read a page with your cookies, run a script in the tab, use an API. */
  const can = async () => {
    await (await pageWhere(app, (url) => url === `${store.origin}/`)).waitForLoadState('load');
    const tab = await app.evaluate(({ webContents }, home) => webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.id, store.origin);
    return asExtension(
      app,
      store.origin,
      store.id,
      `const reads = (url) => fetch(url, { credentials: 'include', cache: 'no-store' }).then((r) => r.ok, () => false);
       const runs = await chrome.scripting.executeScript({ target: { tabId: ${tab} }, func: () => document.title }).then(([r]) => r.result, () => null);
       return { reads: await reads('${store.origin}/page'), others: await reads('${other}/page'), runs, alarms: !!chrome.alarms, power: !!chrome.power, told: (await chrome.storage.local.get('told')).told };`,
    );
  };
  const NOTHING = { reads: false, others: false, runs: null, alarms: false, power: false, told: ['install'] };
  const BOTH = { ...NOTHING, reads: true, runs: 'First page', alarms: true };
  const file = (version = '1.0') => join(store.profile, 'Extensions', 'default', store.id, `${version}_0`, 'manifest.json');
  try {
    await store.add(app);
    await expect.poll(can, { timeout: 20_000 }).toEqual(NOTHING);
    expect(await hook('extensionGive', { sites: ['http://127.0.0.1/*', 'https://a.example/*'], permissions: [] })).toBe(false);
    const started = Date.now();
    expect(await hook('extensionGive', both)).toBe(true);
    console.log(`[#732] given in ${Date.now() - started} ms`);
    // Chord tells what a running one was given by the manifest Electron has of it (one that comes back by itself, say),
    // and the list it put in whole, which its own manifest doesn't have (#855 r1, N2).
    expect(await app.evaluate(({ webContents }, [home, id]) => (webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session.extensions.getExtension(id)!.manifest as Record<string, unknown>)['chord_given'], [store.origin, store.id] as const)).toEqual({ host_permissions: both.sites, permissions: both.permissions, unlisted: ['host_permissions'] });
    expect(await can()).toEqual(BOTH);
    await app.close();

    // As Chord killed right after its load would leave it: the file has more than was written down.
    const was = readFileSync(file(), 'utf8');
    const more = JSON.parse(was) as { permissions: string[]; host_permissions: string[]; chord_given: { permissions: string[]; host_permissions: string[] } };
    for (const lists of [more, more.chord_given]) {
      lists.permissions.push('power');
      lists.host_permissions.push('http://localhost/*');
    }
    writeFileSync(file(), JSON.stringify(more));
    app = await store.start();
    await expect.poll(can, { timeout: 20_000 }).toEqual(BOTH);
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual(JSON.parse(was));

    await store.update(app, '2.0', asks, files);
    await expect.poll(can, { timeout: 20_000 }).toEqual({ ...BOTH, told: ['install', 'update'] });
    await hook('extensionTakeBack', site);
    expect(await can()).toEqual({ ...NOTHING, alarms: true, told: ['install', 'update'] });
    await hook('extensionTakeBack', both);
    expect(await can()).toEqual({ ...NOTHING, told: ['install', 'update'] });
    expect(JSON.parse(readFileSync(file('2.0'), 'utf8'))).not.toHaveProperty('chord_given');
  } finally {
    await app.close();
    store.close();
  }
});

test('an extension’s open pages go on as it’s given more, and as it’s taken back: the same objects, what they listen for, and what it set (#732)', async () => {
  test.setTimeout(150_000);
  const asks = { permissions: ['storage', 'scripting', 'contextMenus', 'tabs'], optional_permissions: ['alarms', 'power', 'cookies', 'nativeMessaging'], optional_host_permissions: ['http://127.0.0.1/*'], background: { service_worker: 'sw.js' }, action: { default_popup: 'p.html?popup' } };
  const files = {
    'sw.js': `chrome.runtime.onConnect.addListener((port) => port.onMessage.addListener((m) => port.postMessage(m + ' from ' + port.sender.url)));
      chrome.runtime.onMessage.addListener((what, sender, answer) => {
        if (what === 'who') answer({ url: sender.url, frame: sender.frameId, alarms: !!chrome.alarms });
        if (what === 'call') chrome.runtime.sendMessage('called').catch(() => undefined);
      });
      chrome.permissions.onAdded.addListener((what) => chrome.storage.local.set({ workerHeard: what }));
      chrome.runtime.onInstalled.addListener(async () => {
        chrome.contextMenus.create({ id: 'kept', title: 'Kept item', contexts: ['all'] });
        await chrome.action.setBadgeText({ text: '7' });
        await chrome.storage.session.set({ kept: 'in session' });
        await chrome.storage.local.set({ ready: true });
      });`,
    'p.html': '<!doctype html><title>Its page</title><input id="note"><script src="p.js"></script>',
    'q.html': '<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src \'none\'"><title>No frames</title><script src="p.js"></script>',
    'p.js': `const kept = { chrome, tabs: chrome.tabs, runtime: chrome.runtime, storage: chrome.storage, onMessage: chrome.runtime.onMessage, scripting: chrome.scripting };
      const heard = [];
      globalThis.its = { kept, heard, typed: 'half a note', area: (changes) => heard.push('its area ' + Object.keys(changes)) };
      const twice = () => heard.push('removed, and called');
      chrome.runtime.onMessage.addListener(twice);
      chrome.runtime.onMessage.removeListener(twice);
      chrome.permissions.onAdded.addListener(twice);
      chrome.permissions.onAdded.removeListener(twice);
      chrome.runtime.onMessage.addListener((what) => void heard.push('message ' + what));
      chrome.storage.onChanged.addListener((changes, area) => { for (const name of Object.keys(changes)) heard.push(area + ' ' + name + '=' + changes[name].newValue); });
      chrome.permissions.onAdded.addListener((what) => heard.push('added ' + JSON.stringify(what)));
      chrome.permissions.onRemoved.addListener((what) => heard.push('removed ' + JSON.stringify(what)));`,
  };
  const store = await storeWith(asks, files);
  const app = await store.start();
  const hook = (name: 'extensionGive' | 'extensionTakeBack', what: { sites: string[]; permissions: string[] }) =>
    app.evaluate((_electron, [of, id, given]) => (globalThis as unknown as { chordTestHooks: Record<string, (id: string, given: unknown) => Promise<unknown>> }).chordTestHooks[of]!(id, given), [name, store.id, what] as const);
  const own = `chrome-extension://${store.id}`;
  /** `chrome`, as a page of its has it: whatever is asked of it. */
  type Api = ((...args: unknown[]) => Promise<never>) & { readonly lastError?: { message: string } } & { readonly [name in 'runtime' | 'storage' | 'tabs' | 'scripting' | 'permissions' | 'onMessage' | 'onDisconnect' | 'onChanged' | 'addListener' | 'removeListener' | 'sendMessage' | 'connect' | 'disconnect' | 'postMessage' | 'session' | 'local' | 'get' | 'set' | 'remove' | 'query' | 'executeScript' | 'request' | 'id' | 'alarms' | 'power' | 'cookies' | 'chrome' | 'onAlarm' | 'hasListeners' | 'setAccessLevel']: Api };
  type Its = { its: { kept: Api; heard: string[]; typed: string; area(): void }; chrome: Api };
  try {
    await store.add(app);
    const site = await app.evaluate(({ webContents }, home) => webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.id, store.origin);
    await asExtension(app, store.origin, store.id, "for (let i = 0; i < 100 && !(await chrome.storage.local.get('ready')).ready; i++) await new Promise((r) => setTimeout(r, 50)); await chrome.tabs.create({ url: chrome.runtime.getURL('p.html') }); await chrome.tabs.create({ url: chrome.runtime.getURL('q.html') });");
    const page = await pageWhere(app, (url) => url === `${own}/p.html`);
    const other = await pageWhere(app, (url) => url === `${own}/q.html`);
    await page.locator('#note').fill('half a note');
    const heard = () => page.evaluate(() => (globalThis as unknown as Its).its.heard.splice(0));
    /** What the page has, by the objects it kept from the start. */
    const look = (of = page) =>
      of.evaluate(
        async ({ tab, url }) => {
          const { its, chrome } = globalThis as unknown as Its;
          const { kept } = its;
          const now = (call: () => Promise<unknown>) => Promise.resolve().then(call).then((value) => value, (error: Error) => `fails: ${error.message}`);
          return {
            same: [kept.chrome === chrome, kept.tabs === chrome.tabs, kept.runtime === chrome.runtime, kept.storage === chrome.storage, kept.onMessage === chrome.runtime.onMessage, kept.scripting === chrome.scripting].every(Boolean),
            typed: [its.typed, (document.querySelector('#note') as HTMLInputElement | null)?.value],
            id: kept.runtime.id,
            worker: await now(() => kept.runtime.sendMessage('who')),
            session: await now(async () => ((await kept.storage.session.get('kept')) as { kept: string }).kept),
            runs: await now(async () => ((await kept.scripting.executeScript({ target: { tabId: tab }, func: () => document.title })) as { result: string }[])[0]!.result),
            reads: await now(async () => (await fetch(url)).ok),
            tabs: await now(async () => ((await kept.tabs.query({})) as unknown[]).length > 0),
            // As a page that still uses callbacks does, and one with a port.
            callback: await new Promise((done) => kept.runtime.sendMessage('who', (answer: { url: string } | undefined) => done([answer?.url, chrome.runtime.lastError?.message ?? 'no error']))),
            // Chromium's own call, and one of the library's.
            lastErrors: [await new Promise((done) => kept.scripting.executeScript({ target: { tabId: 987654 }, func: () => 1 }, () => done(chrome.runtime.lastError?.message))), await new Promise((done) => kept.storage.session.setAccessLevel({ accessLevel: 'nope' }, () => done(chrome.runtime.lastError?.message)))],
            lastErrorAfter: chrome.runtime.lastError === undefined,
            port: await new Promise((done) => {
              const port = kept.runtime.connect() as unknown as Api;
              port.onMessage.addListener((m: string) => (void port.disconnect(), done(m)));
              port.onDisconnect.addListener(() => done('no port'));
              port.postMessage('hello');
            }),
            apis: (['alarms', 'power', 'cookies'] as const).filter((name) => chrome[name] !== undefined),
            frames: document.querySelectorAll('iframe').length,
          };
        },
        { tab: site, url: `${store.origin}/page` },
      );
    const shell = await pageWhere(app, isShell);
    await shell.getByRole('button', { name: /^Only Rules/ }).first().click();
    const popup = await pageWhere(app, (url) => url === `${own}/p.html?popup`);
    await popup.locator('#note').fill('half a note');
    /** All that's on its `chrome`, two levels down. Once it's brought back, also what its objects' classes had. */
    const names = () =>
      page.evaluate(() => {
        const its = (o: unknown): string[] => (typeof o === 'object' && o !== null ? Object.getOwnPropertyNames(o) : []);
        const { chrome } = globalThis as unknown as { chrome: Record<string, unknown> };
        return its(chrome).flatMap((api) => [api, ...its(chrome[api]).map((name) => `${api}.${name}`)]).filter((name) => name !== 'runtime.lastError');
      });
    const atFirst = await names();
    expect(atFirst.length).toBeGreaterThan(50);
    const before = await look();
    const inPopup = (like: typeof before) => JSON.parse(JSON.stringify(like).replaceAll(`${own}/p.html`, `${own}/p.html?popup`)) as typeof before;
    expect(await look(popup)).toEqual(inPopup(before));
    console.log('[#732 pages] before', JSON.stringify(before));
    expect(before).toMatchObject({ same: true, callback: [`${own}/p.html`, 'no error'], lastErrors: ['No tab with id: 987654', 'Invalid access level'], lastErrorAfter: true, port: `hello from ${own}/p.html`, worker: { url: `${own}/p.html`, frame: 0, alarms: false }, session: 'in session', tabs: true, apis: [], frames: 0 });
    expect([String(before.runs).startsWith('fails'), String(before.reads).startsWith('fails')]).toEqual([true, true]);
    await heard();

    const started = Date.now();
    expect(await hook('extensionGive', { sites: ['http://127.0.0.1/*'], permissions: ['alarms', 'cookies'] })).toBe(true);
    console.log(`[#732 pages] given in ${Date.now() - started} ms`);
    const after = await look();
    console.log('[#732 pages] after', JSON.stringify(after), JSON.stringify(await page.evaluate(() => (globalThis as unknown as Its).its.heard)));
    expect(after).toEqual({ ...before, worker: { url: `${own}/p.html`, frame: 0, alarms: true }, runs: 'First page', reads: true, apis: ['alarms', 'cookies'], frames: 1 });
    // It never hears its own messages, though they're a frame's now. Its popup stays open, and goes on as well: those it hears.
    expect((await page.evaluate(() => (globalThis as unknown as Its).its.heard)).filter((h) => h === 'message who')).toEqual([]);
    expect(await look(popup)).toEqual(inPopup(after));
    expect((await page.evaluate(() => (globalThis as unknown as Its).its.heard)).filter((h) => h === 'message who')).toHaveLength(2);
    // Each is heard, once: from the worker, from storage of both kinds, and of what it was given.
    const calls = async () => {
      await page.evaluate(async () => {
        const { kept } = (globalThis as unknown as Its).its;
        await kept.storage.local.set({ there: 1 });
        await kept.storage.session.set({ here: 2 });
        await kept.storage.local.remove('there');
        await kept.storage.session.remove('here');
        await kept.runtime.sendMessage('call').catch(() => undefined);
      });
      await page.waitForTimeout(500);
      // Each page hears what another of them asks of the worker, as before.
      return (await heard()).filter((h) => h !== 'message who').sort();
    };
    const CALLS = ['local there=1', 'local there=undefined', 'message called', 'session here=2', 'session here=undefined'];
    expect(await calls()).toEqual([`added ${JSON.stringify({ origins: ['http://127.0.0.1/*'], permissions: ['alarms', 'cookies'] })}`, ...CALLS, 'local workerHeard=[object Object]'].sort());
    // What it had set is as it was.
    const bar = await (await pageWhere(app, isShell)).evaluate(() => (window as unknown as { chord: { extensions: { state(): Promise<{ actions: { badgeText: string }[] }> } } }).chord.extensions.state());
    expect(bar.actions.map((a) => a.badgeText)).toEqual(['7']);
    const menu = await app.evaluate((_electron, id) => (globalThis as unknown as { chordTestHooks: { extensionMenuLabels(id: number, params: object): string[] } }).chordTestHooks.extensionMenuLabels(id, { x: 1, y: 1, pageURL: '', frameURL: '', linkURL: '', srcURL: '', mediaType: 'none', selectionText: '', isEditable: false }), site);
    expect(menu).toContain('Kept item');

    // A second time, and the third takes it back: one frame, and each still heard once.
    /** Whether it can listen for an alarm, whether anything does by then, and whether it can ask for an app of yours (`nativeMessaging`). */
    const alarms = () =>
      page.evaluate(() => {
        const { alarms, runtime } = (globalThis as unknown as Its).chrome;
        if (!alarms) return [null, 'connectNative' in runtime];
        const before = alarms.onAlarm.hasListeners() as unknown;
        void alarms.onAlarm.addListener(() => undefined);
        return [before, alarms.onAlarm.hasListeners() as unknown, 'connectNative' in runtime];
      });
    expect(await alarms()).toEqual([false, true, false]);
    await page.evaluate(() => void (globalThis as unknown as Its).its.kept.storage.local.onChanged.addListener((globalThis as unknown as Its).its.area));
    expect(await hook('extensionGive', { sites: [], permissions: ['power', 'nativeMessaging'] })).toBe(true);
    expect(await alarms()).toEqual([true, true, true]);
    expect(await look()).toEqual({ ...after, apis: ['alarms', 'power', 'cookies'] });
    expect((await calls()).filter((h) => !/^added|workerHeard/.test(h))).toEqual([...CALLS, 'its area there', 'its area there'].sort());
    // What it's told not to listen for any more isn't back with the next one.
    await page.evaluate(() => void (globalThis as unknown as Its).its.kept.storage.local.onChanged.removeListener((globalThis as unknown as Its).its.area));
    await hook('extensionTakeBack', { sites: ['http://127.0.0.1/*'], permissions: ['alarms', 'nativeMessaging', 'power'] });
    const less = await look();
    console.log('[#732 pages] taken back', JSON.stringify(less));
    expect(less).toEqual({ ...after, worker: { url: `${own}/p.html`, frame: 0, alarms: false }, runs: less.runs, reads: less.reads, apis: ['cookies'] });
    expect([String(less.runs).startsWith('fails'), String(less.reads).startsWith('fails')]).toEqual([true, true]);
    expect(await calls()).toEqual([...CALLS, `removed ${JSON.stringify({ origins: ['http://127.0.0.1/*'], permissions: ['alarms', 'nativeMessaging', 'power'] })}`].sort());

    // So is a page whose own rules allow no frames: the extension's own isn't asked about.
    expect(await look(other)).toEqual({ ...(JSON.parse(JSON.stringify(less).replaceAll('p.html', 'q.html')) as typeof less), typed: ['half a note', undefined], worker: { url: `${own}/q.html`, frame: 0, alarms: false }, runs: expect.stringContaining('fails') as unknown });

    // It has all that it had at first, and nothing of what went.
    const now = await names();
    expect(atFirst.filter((name) => !now.includes(name))).toEqual([]);
    expect(now.filter((name) => /^(alarms|power)|native/i.test(name))).toEqual([]);

    // Given it again: as in a page that's just opened.
    expect(await alarms()).toEqual([null, false]);
    expect(await hook('extensionGive', { sites: [], permissions: ['alarms'] })).toBe(true);
    expect(await alarms()).toEqual([false, true, false]);
    expect(await heard()).not.toContain('removed, and called');

    // It restarts by itself, as at any other time: its page is cut off then, and main forgets what it listens for. Given something, all of that is back.
    const again = app.evaluate(({ webContents }, [home, id]) => new Promise<void>((resolve) => {
      const { extensions } = webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session;
      extensions.on('extension-loaded', (_event, extension) => void (extension.id === id && resolve()));
    }), [store.origin, store.id] as const);
    await asExtension(app, store.origin, store.id, 'setTimeout(() => chrome.runtime.reload(), 20); await new Promise((r) => setTimeout(r, 60));').catch(() => undefined);
    await again;
    await heard();
    await expect.poll(() => hook('extensionGive', { sites: [], permissions: ['power'] }), { timeout: 20_000 }).toBe(true);
    await expect.poll(async () => (await page.evaluate(() => (globalThis as unknown as Its).its.heard)).filter((h) => h.startsWith('added'))).toEqual([`added ${JSON.stringify({ origins: [], permissions: ['power'] })}`]);
    expect((await calls()).filter((h) => !/^added|workerHeard/.test(h))).toEqual(CALLS);
  } finally {
    await app.close();
    store.close();
  }
});

test('an extension’s open page, given `scripting` and having it taken back: an agent’s tab is as one that doesn’t exist, as on a page just opened (#867, #921)', async () => {
  test.setTimeout(150_000);
  const asks = { permissions: ['storage', 'tabs'], optional_permissions: ['scripting'], optional_host_permissions: ['http://127.0.0.1/*'], background: { service_worker: 'sw.js' } };
  const files = {
    'sw.js': "chrome.runtime.onInstalled.addListener(() => chrome.storage.local.set({ ready: true }));",
    'p.html': '<!doctype html><title>Its page</title><script src="p.js"></script>',
    // It keeps its chrome.tabs; and reaches each frame put in it at once, before the frame has loaded.
    'p.js': "globalThis.kept = { tabs: chrome.tabs }; new MutationObserver((changes) => { for (const c of changes) for (const n of c.addedNodes) if (n.localName === 'iframe') { void n.contentWindow.length; globalThis.framed = n; } }).observe(document, { childList: true, subtree: true });",
  };
  const store = await storeWith(asks, files);
  const app = await store.start({ CHORD_AGENTS: '1' });
  const own = `chrome-extension://${store.id}`;
  const hook = (name: 'extensionGive' | 'extensionTakeBack', what: { sites: string[]; permissions: string[] }) =>
    app.evaluate((_electron, [of, id, given]) => (globalThis as unknown as { chordTestHooks: Record<string, (id: string, given: unknown) => Promise<unknown>> }).chordTestHooks[of]!(id, given), [name, store.id, what] as const);
  try {
    await store.add(app);
    await asExtension(app, store.origin, store.id, "for (let i = 0; i < 100 && !(await chrome.storage.local.get('ready')).ready; i++) await new Promise((r) => setTimeout(r, 50)); await chrome.tabs.create({ url: chrome.runtime.getURL('p.html') });");
    const page = await pageWhere(app, (url) => url === `${own}/p.html`);
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const mcp = relay(store.profile);
    await mcp.request('initialize', CODEX);
    const opening = mcp.call('open_tab', { url: `${store.origin}/agents` });
    await answer(app, 'Codex', 'Allow once');
    expect((await opening).text, 'open_tab opened its tab').toMatch(/^\{/);
    const idOf = (url: string) => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.id, url);
    const [yours, theirs] = [await idOf(`${store.origin}/`), await idOf(`${store.origin}/agents`)];
    /** Each call by a tab's ID, as the page has it: what it answered. And what ran in the agent's page. */
    const tries = async (tabId: number) => {
      const said = await page.evaluate(async (tabId) => {
        type Call = (...args: unknown[]) => Promise<unknown>;
        const { chrome, kept, framed } = globalThis as unknown as { chrome: { scripting?: { executeScript: Call }; tabs: { executeScript: Call; getZoom: Call } }; kept: { tabs: { executeScript: Call; getZoom: Call } }; framed?: HTMLIFrameElement };
        const now = (call: () => unknown) => Promise.resolve().then(call).then(() => 'ran', (error: Error) => error.message);
        // A frame put in the page (the library's own, as it brings the page back), reached before it loaded.
        const inFrame = (framed?.contentWindow as unknown as { chrome?: { scripting?: { executeScript: Call } } } | null)?.chrome?.scripting;
        return {
          inFrame: inFrame ? await now(() => inFrame.executeScript({ target: { tabId }, func: () => (document.documentElement.dataset.ran = 'yes') })) : 'none',
          scripting: chrome.scripting ? await now(() => chrome.scripting!.executeScript({ target: { tabId }, func: () => (document.documentElement.dataset.ran = 'yes') })) : 'none',
          tabsExecuteScript: await now(() => kept.tabs.executeScript(tabId, { code: "document.documentElement.dataset.ran = 'yes'" })),
          getZoom: await now(() => kept.tabs.getZoom(tabId)),
        };
      }, tabId);
      const ran = await app.evaluate(({ webContents }, t) => webContents.fromId(t)!.executeJavaScript('document.documentElement.dataset.ran ?? null'), theirs);
      return { ...said, ran };
    };
    const missing = `No tab with id: ${theirs}`;
    // As on a page just opened (Manifest V3 has no tabs.executeScript of Electron's: its own error, whatever the tab).
    const none = await tries(theirs);
    expect(none, 'as it was opened').toMatchObject({ scripting: 'none', inFrame: 'none', ran: null });
    expect(none.getZoom).toMatch(/^No (such tab|tab with id)/);
    expect(await hook('extensionGive', { sites: ['http://127.0.0.1/*'], permissions: ['scripting'] })).toBe(true);
    // Given: it runs in your tab, so each no below is the agent's tab's.
    await expect.poll(() => page.evaluate(() => typeof (globalThis as unknown as { chrome: { scripting?: object } }).chrome.scripting)).toBe('object');
    expect((await tries(yours)).scripting).toBe('ran');
    expect(await tries(theirs), 'given scripting').toEqual({ ...none, scripting: missing, inFrame: missing });
    await hook('extensionTakeBack', { sites: ['http://127.0.0.1/*'], permissions: ['scripting'] });
    await expect.poll(() => page.evaluate(() => typeof (globalThis as unknown as { chrome: { scripting?: object } }).chrome.scripting)).toBe('undefined');
    const back = await tries(theirs);
    expect(back, 'taken back').toEqual({ ...none, inFrame: back.inFrame });
    expect(back.inFrame, 'taken back, through the frame').toMatch(/^(none|No tab with id: \d+)$/);
    // Gone, not only refused for the agent's tab: in your tab, where it ran while it had it, it doesn't either.
    const mine = await tries(yours);
    expect([mine.scripting, mine.inFrame], 'taken back, in your tab').toEqual(['none', 'none']);
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    await app.close();
    store.close();
  }
});

test('an extension asks for more as you use it (#732): only after a click in it; its card, Not now, then Allow, which gives it that', async () => {
  test.setTimeout(120_000);
  const store = await storeWith(
    { permissions: ['storage'], optional_host_permissions: ['http://127.0.0.1/*'], background: { service_worker: 'sw.js' }, action: { default_popup: 'p.html' } },
    {
      'sw.js': '',
      'p.html': '<!doctype html><title>Its popup</title><button id="ask">Ask</button><script src="p.js"></script>',
      'p.js': `const ask = () => chrome.permissions.request({ origins: ['http://127.0.0.1/*'] }).then((yes) => 'answer ' + yes, (error) => 'error ' + error.message).then((said) => (document.title = said));
        document.querySelector('#ask').addEventListener('click', ask);
        globalThis.askNow = ask;`,
    },
  );
  const app = await store.start();
  /** A card's buttons do nothing for its first moment (asking.ts' DEAD_MS). */
  const MEANT_MS = 700;
  const has = () => app.evaluate(({ webContents }, [home, id]) => webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session.extensions.getExtension(id)?.manifest.host_permissions ?? [], [store.origin, store.id] as const);
  try {
    const shell = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    await store.add(app);
    const button = shell.locator('[data-placement="sidebar"]').getByRole('button', { name: /^Only Rules/ });
    const opens = async () => {
      await button.click();
      return await pageWhere(app, (url) => url === `chrome-extension://${store.id}/p.html`);
    };
    const popup = await opens();
    const askNow = () => popup.evaluate(() => (globalThis as unknown as { askNow(): Promise<string> }).askNow());
    // Its button's click counts: its card.
    void askNow();
    const card = (await pageWhere(app, isPopover)).getByRole('alertdialog', { name: 'Only Rules asks for more' });
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText('You clicked something in it that needs this');
    await expect(card).toContainText('127.0.0.1');
    // One site: *Allow* is the highlighted one.
    expect(await card.getByRole('button').evaluateAll((all) => all.filter((b) => /primary/.test(b.className)).map((b) => b.textContent))).toEqual(['Allow']);
    // Its popup grows as large as it may, over the card: the card stays over it.
    await popup.evaluate(() => void document.body.setAttribute('style', 'margin:0;width:800px;height:600px'));
    const stacked = () =>
      app.evaluate(({ BaseWindow }, url) => {
        // In the window that holds the popup, bottom to top.
        for (const w of BaseWindow.getAllWindows()) {
          const urls = w.contentView.children.map((v) => (v as Electron.WebContentsView).webContents?.getURL() ?? '');
          const popup = urls.indexOf(url);
          if (popup >= 0) return { popup, popover: urls.findIndex((u) => (u.startsWith('chord://popover') || u.includes('/popover/index.html')) && !u.endsWith('#menu')) };
        }
        return { popup: -1, popover: -1 };
      }, `chrome-extension://${store.id}/p.html`);
    await expect.poll(async () => (await popup.evaluate(() => innerWidth)) >= 700, { timeout: 10_000 }).toBe(true);
    const order = await stacked();
    expect(order.popup).toBeGreaterThanOrEqual(0);
    expect(order.popover).toBeGreaterThan(order.popup);
    for (const appearance of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, to) => void (nativeTheme.themeSource = to), appearance);
      expectClean(await audit(await pageWhere(app, isPopover), `an extension asks for more, ${appearance}`, { appearance }));
    }
    await card.page().waitForTimeout(MEANT_MS);
    await card.getByRole('button', { name: 'Not now' }).click();
    await expect(card).toHaveCount(0);
    await expect(popup).toHaveTitle('answer false');
    expect(await has()).not.toContain('http://127.0.0.1/*');
    // Its popup stayed open while its card was up, and is still open. One click, one ask: Chrome's own error, and no card.
    expect(popup.isClosed()).toBe(false);
    expect(await askNow()).toBe('error This function must be called during a user gesture');
    await expect(card).toHaveCount(0);

    // A click right after an answer isn't another (asking.ts' DEAD_MS): a double click never asks again.
    await popup.waitForTimeout(MEANT_MS);
    // A click as the system gives one, through Chromium's input (main hears it there).
    const at = (await popup.locator('#ask').boundingBox())!;
    await app.evaluate(({ webContents }, [url, x, y]) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL() === url)!;
      for (const type of ['mouseDown', 'mouseUp'] as const) contents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
    }, [`chrome-extension://${store.id}/p.html`, Math.round(at.x + at.width / 2), Math.round(at.y + at.height / 2)] as const);
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.page().waitForTimeout(MEANT_MS);
    await card.getByRole('button', { name: 'Allow' }).click();
    await expect(card).toHaveCount(0);
    await expect.poll(has, { timeout: 20_000 }).toContain('http://127.0.0.1/*');
    // Its popup's own call answers yes: it goes on through its load again.
    await expect(popup).toHaveTitle('answer true', { timeout: 20_000 });
  } finally {
    await app.close();
    store.close();
  }
});

test('turning an extension’s rulesets on shows it nothing: its worker answers no request for the page, no script of its own runs, and no tab appears (#686)', async () => {
  const store = await storeWith(
    {
      permissions: ['declarativeNetRequest', 'tabs', 'webNavigation', 'storage'],
      host_permissions: ['http://127.0.0.1/*'],
      background: { service_worker: 'sw.js' },
      declarative_net_request: { rule_resources: [{ id: 'on', enabled: true, path: 'on.json' }] },
    },
    {
      'on.json': blocks('enabled-rule'),
      // Answers every request for a page of its own with a script of its own, and notes all it sees.
      'ran.js': "chrome.storage.local.set({ ran: location.href });",
      'sw.js': `
        const seen = [];
        // Each request it gets, and each tab or navigation once.
        const note = (what) => { if (what.startsWith('request') || !seen.includes(what)) { seen.push(what); chrome.storage.local.set({ seen }); } };
        note('started');
        self.addEventListener('install', () => self.skipWaiting());
        self.addEventListener('activate', (event) => event.waitUntil(clients.claim()));
        self.addEventListener('fetch', (event) => {
          note('request ' + event.request.url);
          event.respondWith(new Response('<script src="/ran.js"></scr' + 'ipt>', { headers: { 'content-type': 'text/html' } }));
        });
        chrome.tabs.onCreated.addListener((tab) => note('tab ' + tab.url));
        chrome.tabs.onUpdated.addListener((id, change, tab) => note('tab ' + tab.url));
        chrome.webNavigation.onCommitted.addListener((details) => note('navigation ' + details.url));
        setInterval(async () => { for (const tab of await chrome.tabs.query({})) note('tab ' + tab.url); }, 5);`,
    },
  );
  const app = await store.start();
  try {
    const tabs = async () =>
      (await pageWhere(app, isShell)).evaluate(async () => {
        const { state } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { nodes: Record<string, Record<string, { kind: string; url?: string }>> } }> } } }).chord.state.snapshot();
        return Object.values(state.nodes).flatMap((b) => Object.values(b)).filter((n) => n.kind === 'tab').map((n) => n.url);
      });
    await store.add(app);
    await expect.poll(() => store.blocked(app, '/enabled-rule')).toBe(true);
    // Once its worker is up it answers for every page of its own, as this one shows: what the hidden page must leave out. A
    // try made then (a refused ruleset's later one).
    const ownPage = () =>
      app.evaluate(
        async ({ BrowserWindow, webContents }, [home, extension]) => {
          const session = webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session;
          const window = new BrowserWindow({ show: false, webPreferences: { session, sandbox: true, contextIsolation: true } });
          try {
            await window.webContents.loadURL(`chrome-extension://${extension}/_generated_background_page.html`);
            return (await window.webContents.executeJavaScript('document.scripts.length')) as number;
          } finally {
            window.destroy();
          }
        },
        [store.origin, store.id] as const,
      );
    // Its worker installs, starts and takes the extension's pages in its own time: on a busy computer, longer than a poll's usual ten seconds (#900).
    await expect.poll(ownPage, { timeout: 30_000 }).toBe(1);
    await asExtension(app, store.origin, store.id, "await chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds: ['on'] }); await chrome.storage.local.remove('ran');");
    const noted = async () => (await asExtension(app, store.origin, store.id, "return chrome.storage.local.get(['seen', 'ran']);")) as { seen: string[]; ran?: string };
    const before = await noted();
    // It's listening: it noted the page's own tab, and that page of its own.
    expect(before.seen).toContain(`tab ${store.origin}/`);
    expect(before.seen).toContain(`request chrome-extension://${store.id}/_generated_background_page.html`);
    expect(await store.blocked(app, '/enabled-rule')).toBe(false);
    const turnedOn = await app.evaluate(
      (_electron, id) => (globalThis as unknown as { chordTestHooks: { extensionRulesets(id: string, rulesets: string[]): Promise<boolean> } }).chordTestHooks.extensionRulesets(id, ['on']),
      store.id,
    );
    expect(turnedOn).toBe(true);
    await expect.poll(() => store.blocked(app, '/enabled-rule')).toBe(true);
    // Nothing more: no request, script, tab or navigation of the hidden page's.
    const after = await noted();
    expect(after.seen.slice(before.seen.length).filter((what) => what.includes('chrome-extension://') || what.includes('about:blank'))).toEqual([]);
    expect(after.seen.filter((what) => /^(tab|navigation) (chrome-extension:|about:blank)/.test(what))).toEqual([]);
    expect(after.ran).toBeUndefined();
    expect((await tabs()).filter((url) => url?.startsWith('chrome-extension://'))).toEqual([]);
    // Closed as it answered: no page of the extension's is left.
    expect(await app.evaluate(({ webContents }) => webContents.getAllWebContents().map((c) => c.getURL()).filter((url) => url.startsWith('chrome-extension://') && url.includes('_generated_background_page')))).toEqual([]);
  } finally {
    await app.close();
    store.close();
  }
});

test('an extension across two windows: MAIN-world subframe capture, port permission check, currentWindow and URL queries, and focusing another window', async () => {
  test.setTimeout(120_000);
  const posted: unknown[] = [];
  const dataServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/capture') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        posted.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }
    if (url.pathname === '/payload') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"items":["alpha","beta"]}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (url.pathname === '/source') {
      res.end('<!doctype html><title>Source board</title><iframe src="/frame"></iframe>');
    } else if (url.pathname === '/frame') {
      res.end("<!doctype html><title>Child frame</title><script>fetch('/payload').then((r) => r.json());</script>");
    } else if (url.pathname === '/target') {
      res.end('<!doctype html><title>Target board</title><div id="out">waiting</div>');
    } else {
      res.end('<!doctype html><title>Decoy page</title><div id="out">decoy</div>');
    }
  });
  const dataOrigin = await new Promise<string>((done) =>
    dataServer.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(dataServer.address() as AddressInfo).port}`)),
  );
  const dataPort = new URL(dataOrigin).port;

  const store = await storeWith(
    {
      permissions: ['storage', 'scripting', 'tabs'],
      host_permissions: ['http://127.0.0.1/*'],
      background: { service_worker: 'sw.js' },
      action: { default_popup: 'p.html' },
      content_scripts: [
        {
          matches: ['http://127.0.0.1/source*', 'http://127.0.0.1/frame*'],
          js: ['hook.js'],
          run_at: 'document_start',
          all_frames: true,
          world: 'MAIN',
        },
        {
          matches: ['http://127.0.0.1/source*', 'http://127.0.0.1/frame*'],
          js: ['relay.js'],
          run_at: 'document_start',
          all_frames: true,
        },
        {
          matches: ['http://127.0.0.1/target*'],
          js: ['target.js'],
          run_at: 'document_idle',
        },
      ],
    },
    {
      'hook.js': `
        const origFetch = window.fetch;
        window.fetch = async function (...args) {
          const res = await origFetch.apply(this, args);
          if (String(args[0]).includes('/payload')) {
            res.clone().json().then((data) => {
              window.dispatchEvent(new CustomEvent('chord-test-data', { detail: data }));
            });
          }
          return res;
        };`,
      'relay.js': `
        window.addEventListener('chord-test-data', (e) => {
          chrome.runtime.sendMessage({ type: 'CAPTURED', payload: e.detail, origin: location.origin });
        });`,
      'target.js': `
        chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
          if (msg?.type === 'APPLY') {
            document.getElementById('out').textContent = msg.items.join(',') + ':' + (document.documentElement.dataset.prepared ?? '');
            sendResponse({ applied: true });
          }
        });`,
      'sw.js': `
        chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
          if (msg?.type === 'CAPTURED' && sender.tab?.id != null) {
            (async () => {
              await chrome.storage.session.set({ ['tab:' + sender.tab.id]: msg.payload });
              await fetch(msg.origin + '/capture', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(msg.payload),
              });
              sendResponse({ stored: true });
            })();
            return true;
          }
          if (msg?.type === 'SEND') {
            (async () => {
              const key = 'tab:' + msg.sourceTabId;
              const stored = (await chrome.storage.session.get(key))[key];
              const matches = await chrome.tabs.query({ url: ['http://127.0.0.1/target*'] });
              if (matches.length !== 1) {
                sendResponse({ ok: false, count: matches.length });
                return;
              }
              const dest = matches[0];
              await chrome.scripting.executeScript({
                target: { tabId: dest.id, frameIds: [0] },
                func: () => { document.documentElement.dataset.prepared = 'ready'; },
              });
              const reply = await chrome.tabs.sendMessage(dest.id, { type: 'APPLY', items: stored.items }, { frameId: 0 });
              await chrome.tabs.update(dest.id, { active: true });
              await chrome.windows.update(dest.windowId, { focused: true });
              sendResponse({ ok: true, reply, destWindowId: dest.windowId });
            })();
            return true;
          }
        });`,
      'p.html': '<!doctype html><title>Extension popup</title><button id="send">Send</button><script src="p.js"></script>',
      'p.js': `
        (async () => {
          const hasPort = await browser.permissions.contains({ origins: ['${dataOrigin}/*'] });
          const hasHttpsPort = await browser.permissions.contains({ origins: ['https://127.0.0.1:${dataPort}/*'] });
          const currentTabs = await chrome.tabs.query({ active: true, currentWindow: true });
          const key = currentTabs[0] ? 'tab:' + currentTabs[0].id : '';
          const captured = key ? (await chrome.storage.session.get(key))[key] : null;
          document.documentElement.dataset.checks = JSON.stringify({
            hasPort,
            hasHttpsPort,
            currentUrls: currentTabs.map((t) => t.url),
            items: captured?.items ?? null,
          });
          document.getElementById('send').addEventListener('click', () => {
            chrome.runtime.sendMessage({ type: 'SEND', sourceTabId: currentTabs[0].id });
          });
        })();`,
    },
  );

  const app = await store.start();
  try {
    const shell1 = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    await store.add(app);

    // Load the source page (with its child iframe) in Window 1 and wait for the MAIN-world capture to reach the service worker.
    const tab1 = await pageWhere(app, (url) => url === `${store.origin}/`);
    await tab1.goto(`${dataOrigin}/source`);
    await expect.poll(() => posted, { timeout: 20_000 }).toEqual([{ items: ['alpha', 'beta'] }]);

    // Open Window 2 with the target page (including query + hash) and an active decoy page whose query contains '/target'.
    await shell1.evaluate(() =>
      (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('window.new'),
    );
    await expect.poll(() => app.windows().filter((p) => isShell(p.url())).length, { timeout: 20_000 }).toBe(2);
    const shell2 = app.windows().find((p) => isShell(p.url()) && p !== shell1)!;
    const w2Id = await shell2.evaluate(async () => {
      const { windowId } = await (
        window as unknown as {
          chord: { state: { snapshot(): Promise<{ windowId: string }> } };
        }
      ).chord.state.snapshot();
      return windowId;
    });
    await shell2.evaluate(
      ([windowId, targetUrl, decoyUrl]) => {
        const dispatch = (c: unknown) =>
          (window as unknown as { chord: { state: { dispatch(cmd: unknown): Promise<void> } } }).chord.state.dispatch(c);
        return Promise.all([
          dispatch({ t: 'tab.open', windowId, url: targetUrl, background: true }),
          dispatch({ t: 'tab.open', windowId, url: decoyUrl, background: false }),
        ]);
      },
      [w2Id, `${dataOrigin}/target?view=1#top`, `${dataOrigin}/other?next=/target`] as const,
    );
    const targetPage = await pageWhere(app, (url) => url === `${dataOrigin}/target?view=1#top`);
    const decoyPage = await pageWhere(app, (url) => url === `${dataOrigin}/other?next=/target`);
    await targetPage.waitForLoadState('load');
    await decoyPage.waitForLoadState('load');

    // Bring Window 1 back to the front and open the extension's popup there.
    await app.evaluate(({ BaseWindow }, srcUrl) => {
      BaseWindow.getAllWindows()
        .find((w) => w.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL() === srcUrl))!
        .focus();
    }, `${dataOrigin}/source`);

    await shell1.locator('[data-placement="sidebar"]').getByRole('button', { name: /^Only Rules/ }).click();
    const popup = await pageWhere(app, (url) => url === `chrome-extension://${store.id}/p.html`);
    await expect
      .poll(() => popup.evaluate(() => document.documentElement.dataset['checks'] ?? ''), { timeout: 15_000 })
      .not.toBe('');
    const checks = JSON.parse(await popup.evaluate(() => document.documentElement.dataset['checks']!));
    expect(checks).toEqual({
      hasPort: true,
      hasHttpsPort: false,
      currentUrls: [`${dataOrigin}/source`],
      items: ['alpha', 'beta'],
    });

    // Send from Window 1's popup: injects into Window 2's target tab, activates it, focuses Window 2, and closes Window 1's popup.
    await popup.locator('#send').click();
    await expect(targetPage.locator('#out')).toHaveText('alpha,beta:ready', { timeout: 15_000 });
    await expect(decoyPage.locator('#out')).toHaveText('decoy');
    await expect.poll(() => popup.isClosed(), { timeout: 10_000 }).toBe(true);
    await expect
      .poll(
        () =>
          app.evaluate(({ BaseWindow }, dstUrl) => {
            const focused = BaseWindow.getFocusedWindow();
            return Boolean(
              focused?.contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL() === dstUrl),
            );
          }, `${dataOrigin}/target?view=1#top`),
        { timeout: 10_000 },
      )
      .toBe(true);
  } finally {
    await app.close();
    store.close();
    dataServer.close();
  }
});
