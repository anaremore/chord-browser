/**
 * Chrome extensions end to end (ARCHITECTURE.md §12), with no network: an
 * unpacked test extension (test/fixtures/extension), and a stand-in Chrome
 * Web Store that serves packages signed with keys made on the spot.
 */
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { crx3, extensionIdOf, folderFiles, keyPair, sha256Hex, spki, zip } from '../fixtures/crx';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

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
  const packed = (version: string) => crx3(zip({ 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Only Rules', version, ...manifest }), ...files }), developer, [developer, publisher]);
  let version = '1.0';
  const packages = new Map([[id, packed(version)]]);
  const { server, origin } = await startSite(packages, () => version);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const start = () => launch({ CHORD_HOME_URL: `${origin}/`, CHORD_WEBSTORE_UPDATE_URL: `${origin}/update`, CHORD_WEBSTORE_PUBLISHER_KEY_HASH: sha256Hex(spki(publisher.publicKey)) }, profile);
  return {
    id,
    origin,
    profile,
    start,
    close: () => server.close(),
    release: (next: string) => {
      version = next;
      packages.set(id, packed(next));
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

test('an extension that’s only rules, with no service worker, blocks: as it’s added, after a relaunch, and one added before #686; what it turns off stays off', async () => {
  test.setTimeout(120_000);
  const store = await storeWith(
    { permissions: ['declarativeNetRequest'], declarative_net_request: { rule_resources: [{ id: 'on', enabled: true, path: 'on.json' }, { id: 'off', enabled: false, path: 'off.json' }] } },
    { 'on.json': blocks('enabled-rule'), 'off.json': blocks('disabled-rule') },
  );
  const { id, origin } = store;
  const turn = (app: ElectronApplication, how: string) => asExtension(app, origin, id, `await chrome.declarativeNetRequest.updateEnabledRulesets(${how}); return chrome.declarativeNetRequest.getEnabledRulesets();`);
  let app = await store.start();
  try {
    expect(await store.blocked(app, '/enabled-rule')).toBe(false);
    await store.add(app);
    await expect.poll(() => store.blocked(app, '/enabled-rule')).toBe(true);
    // Only what its manifest enables.
    expect(await store.blocked(app, '/disabled-rule')).toBe(false);
    expect(await store.blocked(app, '/other')).toBe(false);
    await app.close();
    app = await store.start();
    await expect.poll(() => store.blocked(app, '/enabled-rule')).toBe(true);

    // It turns its ruleset off: off it stays, after a relaunch, and after an update.
    expect(await turn(app, "{ disableRulesetIds: ['on'] }")).toEqual([]);
    await app.close();
    app = await store.start();
    const settings = await openSettings(app, await pageWhere(app, isShell));
    store.release('2.0');
    await settings.getByRole('button', { name: 'Check for updates' }).click();
    const version = () => app.evaluate(({ webContents }, home) => webContents.getAllWebContents().find((c) => c.getURL() === `${home}/`)!.session.extensions.getAllExtensions().find((e) => e.name === 'Only Rules')?.version, origin);
    await expect.poll(version, { timeout: 20_000 }).toBe('2.0');
    // As long as Chord would take to turn it on.
    await settings.waitForTimeout(3_000);
    expect(await asExtension(app, origin, id, 'return chrome.declarativeNetRequest.getEnabledRulesets();')).toEqual([]);
    expect(await store.blocked(app, '/enabled-rule')).toBe(false);
    await app.close();

    // As one added before #686 was left: done, its ruleset never on, and nothing of it remembered.
    const db = new DatabaseSync(join(store.profile, 'chord.db'));
    expect(db.prepare('UPDATE extension SET rulesets_on = NULL WHERE id = ? AND notified_version = version').run(id).changes).toBe(1);
    db.close();
    app = await store.start();
    await expect.poll(() => store.blocked(app, '/enabled-rule'), { timeout: 15_000 }).toBe(true);
    expect(await store.blocked(app, '/disabled-rule')).toBe(false);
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
