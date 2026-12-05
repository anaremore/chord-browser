/**
 * Which tab is in front, with an extension installed (#745): the one you chose. A tab opened behind stays there, whoever opened
 * it, and extensions are told of it as it is. One that asks for a tab to be shown still gets it.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { crx3, extensionIdOf, keyPair, sha256Hex, spki, zip } from '../fixtures/crx';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

const appDir = resolve(import.meta.dirname, '../..');
failOnMainErrors();

interface Tab {
  id: number;
  title?: string;
  active: boolean;
}
/** What's used here of `chrome` in an extension's page, in the test's own words. */
interface Api {
  tabs: { query(info: object): Promise<Tab[]>; create(options: object): Promise<Tab>; update(id: number, options: object): Promise<Tab> };
  runtime: { sendMessage(message: string): Promise<unknown> };
}
declare const chrome: Api;

const FILES = {
  'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Tab Keeper', version: '1.0', permissions: ['tabs'], action: { default_popup: 'popup.html' }, background: { service_worker: 'worker.js' } }),
  'popup.html': '<!doctype html><title>popup</title><p>Tab Keeper</p>',
  'worker.js': `
    const heard = [];
    chrome.tabs.onCreated.addListener((tab) => heard.push({ created: tab.id, active: tab.active }));
    chrome.tabs.onActivated.addListener(({ tabId }) => heard.push({ activated: tabId }));
    chrome.runtime.onMessage.addListener((m, s, reply) => { reply(heard.splice(0)); });`,
};

const pageAt = async (app: ElectronApplication, match: (url: string) => boolean): Promise<Page> => {
  await expect.poll(() => app.windows().some((p) => match(p.url())), { timeout: 20_000 }).toBe(true);
  return app.windows().find((p) => match(p.url()))!;
};
const isShell = (url: string) => url.startsWith('chord://shell') || url.includes('/shell/index.html');

/** The path of the page the window shows. */
const front = (app: ElectronApplication) =>
  app.evaluate(({ BaseWindow }) =>
    BaseWindow.getAllWindows()
      .flatMap((w) => w.contentView.children)
      .filter((v) => v.getVisible())
      .map((v) => (v as Electron.WebContentsView).webContents?.getURL() ?? '')
      .filter((url) => url.startsWith('http'))
      .map((url) => new URL(url).pathname),
  );
/** It's that page, and stays it: what brought another to the front did so within a moment of its opening. */
async function staysInFront(app: ElectronApplication, path: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    expect(await front(app)).toEqual([path]);
    await new Promise((done) => setTimeout(done, 200));
  }
}

async function start(packages: { id: string; crx: Buffer } | null, env: Record<string, string>) {
  const server = createServer((req, res) => {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    if (packages && req.url?.startsWith('/update')) {
      return void res.end(
        `<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="${packages.id}" status="ok"><updatecheck status="ok" version="1.0" codebase="${origin}/crx" hash_sha256="${sha256Hex(packages.crx)}"/></app></gupdate>`,
      );
    }
    if (packages && req.url === '/crx') return void res.end(packages.crx);
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>Page ${req.url}</title><a href="/second">second</a> <a href="/third">third</a>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const childEnv: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: mkdtempSync(join(tmpdir(), 'chord-e2e-')), CHORD_E2E_HOOKS: '1', CHORD_HOME_URL: `${origin}/first`, CHORD_WEBSTORE_UPDATE_URL: `${origin}/update`, ...env };
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  const app = await watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir], env: childEnv, cwd: appDir }));
  return { app, server, origin };
}

test('extensions: a tab opened behind stays there, and they hear which one is in front', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chord-e2e-ext-'));
  for (const [file, body] of Object.entries(FILES)) writeFileSync(join(dir, file), body);
  const { app, server, origin } = await start(null, { CHORD_LOAD_EXTENSION: dir });
  try {
    const shell = await pageAt(app, isShell);
    const first = await pageAt(app, (url) => url === `${origin}/first`);
    const ask = async <T>(body: (popup: Page) => Promise<T>): Promise<T> => {
      await shell.locator('[data-placement="sidebar"]').getByRole('button', { name: 'Tab Keeper', exact: true }).click({ timeout: 20_000 });
      const popup = await pageAt(app, (url) => url.endsWith('/popup.html'));
      await expect(popup.locator('p')).toHaveText('Tab Keeper');
      const answer = await body(popup);
      await popup.evaluate(() => void setTimeout(() => window.close(), 20)).catch(() => undefined);
      await expect.poll(() => app.windows().some((p) => p.url().endsWith('/popup.html'))).toBe(false);
      return answer;
    };
    const heard = (popup: Page) => popup.evaluate(() => chrome.runtime.sendMessage('heard')) as Promise<{ created?: number; active?: boolean; activated?: number }[]>;
    const active = (popup: Page) => popup.evaluate(async () => (await chrome.tabs.query({ active: true })).map((t) => t.title));
    const tabs = (popup: Page) => popup.evaluate(async () => Object.fromEntries((await chrome.tabs.query({})).map((t) => [t.title, t.id])));

    await ask(heard);
    // You, with Ctrl or ⌘ and a click.
    await first.getByRole('link', { name: 'second' }).click({ modifiers: ['ControlOrMeta'] });
    await pageAt(app, (url) => url === `${origin}/second`);
    await staysInFront(app, '/first');
    await ask(async (popup) => {
      expect(await active(popup)).toEqual(['Page /first']);
      const second = (await tabs(popup))['Page /second'];
      expect(await heard(popup)).toEqual([{ created: second, active: false }]);
    });
    // An extension that opens one behind.
    await ask(async (popup) => {
      const made = await popup.evaluate((url) => chrome.tabs.create({ url, active: false }), `${origin}/third`);
      expect(made.active).toBe(false);
      await pageAt(app, (url) => url === `${origin}/third`);
      await staysInFront(app, '/first');
      expect(await heard(popup)).toEqual([{ created: made.id, active: false }]);
    });
    // One it asks to be shown, and one it opens in front: shown, and said once each.
    const second = await ask(async (popup) => {
      const id = (await tabs(popup))['Page /second']!;
      await popup.evaluate((i) => void chrome.tabs.update(i, { active: true }), id);
      return id;
    });
    await expect.poll(() => front(app)).toEqual(['/second']);
    expect((await ask(heard)).filter((e) => e.activated)).toEqual([{ activated: second }]);
    await ask(async (popup) => void (await popup.evaluate((url) => void chrome.tabs.create({ url }), `${origin}/fourth`)));
    await expect.poll(() => front(app)).toEqual(['/fourth']);
    const fourth = await ask(async (popup) => (await tabs(popup))['Page /fourth']);
    expect((await ask(heard)).filter((e) => e.activated)).toEqual([{ activated: fourth }]);
    // And you, in the sidebar.
    await shell.getByText('Page /first', { exact: true }).first().click();
    await expect.poll(() => front(app)).toEqual(['/first']);
    expect(await ask(active)).toEqual(['Page /first']);
  } finally {
    await app.close();
    server.close();
  }
});

test('adding your first extension leaves the tab you’re on in front', async () => {
  const developer = keyPair('rsa');
  const publisher = keyPair('ec');
  const id = extensionIdOf(developer.publicKey);
  const crx = crx3(zip(FILES), developer, [developer, publisher]);
  const { app, server, origin } = await start({ id, crx }, { CHORD_WEBSTORE_PUBLISHER_KEY_HASH: sha256Hex(spki(publisher.publicKey)) });
  try {
    const shell = await pageAt(app, isShell);
    const first = await pageAt(app, (url) => url === `${origin}/first`);
    for (const name of ['second', 'third']) {
      await first.getByRole('link', { name }).click({ modifiers: ['ControlOrMeta'] });
      await pageAt(app, (url) => url === `${origin}/${name}`);
    }
    await staysInFront(app, '/first');
    await shell.evaluate((store) => void (window as unknown as { chord: { extensions: { install(id: string): Promise<unknown> } } }).chord.extensions.install(store), id);
    const card = (await pageAt(app, (url) => url.includes('popover') && !url.endsWith('#menu'))).getByRole('alertdialog', { name: /^Add Tab Keeper/ });
    await card.getByRole('button', { name: 'Add', exact: true }).click({ timeout: 20_000 });
    await expect(shell.locator('[data-placement="sidebar"]').getByRole('button', { name: 'Tab Keeper', exact: true })).toBeVisible({ timeout: 20_000 });
    await staysInFront(app, '/first');
  } finally {
    await app.close();
    server.close();
  }
});
