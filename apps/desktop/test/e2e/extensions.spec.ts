/**
 * Chrome extensions end to end (ARCHITECTURE.md §12), with no network: an
 * unpacked test extension (test/fixtures/extension), and a stand-in Chrome
 * Web Store that serves packages signed with keys made on the spot.
 */
import { mkdtempSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { crx3, extensionIdOf, folderFiles, keyPair, sha256Hex, spki, zip } from '../fixtures/crx';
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
const isPopup = (url: string) => url === `chrome-extension://${FIXTURE_ID}/popup.html`;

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
      await pageWhere(app, isPopup);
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
    /** The store has a newer version, and Chord takes it: resolves once it's loaded (or `until` is: the stand-in, say). */
    update: async (app: ElectronApplication, next: string, of: Record<string, unknown>, its: Record<string, string>, until = 'Only Rules') => {
      version = next;
      packages.set(id, packed(next, of, its));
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
    await expect.poll(async () => (await said()).runs ?? 0).toBeGreaterThan(0);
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

test('an extension removed as it loads itself again doesn’t come back (#776)', async () => {
  // Rules enough that it takes a moment to come in again.
  const rules = JSON.stringify(Array.from({ length: 25_000 }, (_, i) => ({ id: i + 1, priority: 1, action: { type: 'block' }, condition: { urlFilter: `rule-${i}-of-many`, resourceTypes: ['image'] } })));
  const manifest = { permissions: ['declarativeNetRequest'], background: { service_worker: 'sw.js' }, declarative_net_request: { rule_resources: [{ id: 'many', enabled: true, path: 'many.json' }] } };
  const store = await storeWith(manifest, { 'sw.js': '/* nothing */', 'many.json': rules });
  const app = await store.start();
  try {
    const settings = await store.add(app);
    // It's out for a few milliseconds only, so Settings' Remove is called in main the moment it goes.
    await app.evaluate(
      ({ ipcMain, webContents }, [home, id]) => {
        const all = webContents.getAllWebContents();
        const { extensions } = all.find((c) => c.getURL() === `${home}/`)!.session;
        const sender = all.find((c) => c.getURL().startsWith('chord://settings') || c.getURL().includes('/settings/index.html'))!;
        const remove = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: object, args: object) => Promise<unknown>> })._invokeHandlers.get('extensions:remove')!;
        const said: string[] = ((globalThis as unknown as { said: string[] }).said = []);
        extensions.once('extension-unloaded', () => {
          extensions.once('extension-loaded', () => void said.push('came in again'));
          // Inside the event itself it would end the browser.
          setImmediate(() => {
            said.push(extensions.getExtension(id!) ? 'in already' : 'removed while it was out');
            void remove({ sender, senderFrame: sender.mainFrame, type: 'frame', processId: sender.mainFrame.processId, frameId: sender.mainFrame.routingId }, { profileId: 'default', id }).catch((e: Error) => said.push(`not removed: ${e.message}`));
          });
        });
      },
      [store.origin, store.id] as const,
    );
    await asExtension(app, store.origin, store.id, 'setTimeout(() => chrome.runtime.reload(), 20); await new Promise((r) => setTimeout(r, 60));').catch(() => undefined);
    await expect(settings.getByText('No extensions yet.')).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect((await app.evaluate(() => (globalThis as unknown as { said: string[] }).said)).sort()).toEqual(['came in again', 'removed while it was out']);
    expect(await app.evaluate(({ webContents }, [home, id]) => webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session.extensions.getExtension(id!) !== null, [store.origin, store.id] as const)).toBe(false);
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
    await expect.poll(ownPage).toBe(1);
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
