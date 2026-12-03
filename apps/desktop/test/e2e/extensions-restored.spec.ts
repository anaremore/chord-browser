/**
 * A restored tab has its extensions' content scripts (#714): Chromium reads them from disk after it says an extension is
 * loaded, so Chord asks for them before the pages load (extensions/scripts-ready.ts). With a script large enough that a page
 * never got it without that, the manifest's own and one the extension registered itself; and nobody sees how it's asked.
 */
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

const appDir = resolve(import.meta.dirname, '../..');
/** Large enough for the page to be there first without the wait, small enough to be in well within its limit on a slow runner. */
const BIG = 20 * 1024 * 1024;

failOnMainErrors();

async function startSite(): Promise<{ server: Server; url: string }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<title>Page</title><p>A chord is three notes.</p>');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
}

/** Each launch's own output: what Chord says when it stops waiting. */
async function launch(profile: string, url: string, env: Record<string, string> = {}): Promise<{ app: ElectronApplication; said: () => string }> {
  const childEnv: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_E2E_HOOKS: '1', CHORD_HOME_URL: url, ...env };
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  const app = await watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir], env: childEnv, cwd: appDir }));
  let out = '';
  app.process().stderr?.on('data', (chunk) => (out += String(chunk)));
  return { app, said: () => out };
}

async function pageAt(app: ElectronApplication, url: string): Promise<Page> {
  await expect.poll(() => app.windows().some((p) => p.url() === url), { timeout: 30_000 }).toBe(true);
  const page = app.windows().find((p) => p.url() === url)!;
  await page.waitForLoadState('load');
  return page;
}

function extension(files: Record<string, string>): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'chord-ext-')), 'extension');
  mkdirSync(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

/** Chord's own tiny extension, written the first time it asks. */
const askedWith = (profile: string) => join(profile, 'Extensions', '.content-scripts', 'manifest.json');

const marks = (page: Page) => page.evaluate(() => ({ ...document.documentElement.dataset }));

test('a restored tab has the scripts its extensions put in pages, the manifest’s and registered ones, large as they are', async () => {
  test.setTimeout(180_000);
  const { server, url } = await startSite();
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const big = `/*${'x'.repeat(BIG)}*/`;
  const own = extension({
    'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Own', version: '1', content_scripts: [{ matches: ['http://*/*'], js: ['mark.js', 'big.js'], run_at: 'document_start' }] }),
    'mark.js': `document.documentElement.dataset.own = 'yes';`,
    'big.js': big,
  });
  const registers = extension({
    'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Registers', version: '1', permissions: ['scripting'], host_permissions: ['http://*/*'], background: { service_worker: 'worker.js' } }),
    'worker.js': `chrome.runtime.onInstalled.addListener(() => chrome.scripting.registerContentScripts([{ id: 'r', matches: ['http://*/*'], js: ['mark.js', 'big.js'], runAt: 'document_start', persistAcrossSessions: true }]));`,
    'mark.js': `document.documentElement.dataset.registered = 'yes';`,
    'big.js': big,
  });
  try {
    const first = await launch(profile, url, { CHORD_LOAD_EXTENSION: [own, registers].join(process.platform === 'win32' ? ';' : ':') });
    try {
      const page = await pageAt(first.app, url);
      // Its worker has registered its script once a page has it.
      await expect(async () => {
        await page.reload();
        expect(await marks(page)).toEqual({ own: 'yes', registered: 'yes' });
      }).toPass({ timeout: 30_000 });
    } finally {
      await first.app.close();
    }
    for (let i = 0; i < 2; i++) {
      const again = await launch(profile, url);
      try {
        const page = await pageAt(again.app, url);
        expect(again.said()).not.toContain('weren’t ready');
        expect(await marks(page), `restored, launch ${i + 2}`).toEqual({ own: 'yes', registered: 'yes' });
      } finally {
        await again.app.close();
      }
    }
  } finally {
    server.close();
  }
});

test('how it’s asked: no other extension is in that page or hears of it, and nothing of it is left', async () => {
  const { server, url } = await startSite();
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  // It asks for all it can, and tells what it was told, in its own storage: from the launch on.
  const nosy = extension({
    'manifest.json': JSON.stringify({
      manifest_version: 3,
      name: 'Nosy',
      version: '1',
      permissions: ['storage', 'tabs', 'webNavigation', 'webRequest', 'scripting'],
      host_permissions: ['<all_urls>'],
      background: { service_worker: 'worker.js' },
      content_scripts: [{ matches: ['<all_urls>'], js: ['in.js'], run_at: 'document_start', all_frames: true, match_about_blank: true, match_origin_as_fallback: true }],
    }),
    'in.js': `document.documentElement.dataset.nosy = 'yes'; chrome.runtime.sendMessage(location.href);`,
    'worker.js': `
      const seen = [];
      const note = (what, at) => { seen.push(what + ' ' + at); chrome.storage.local.set({ seen }); };
      chrome.runtime.onMessage.addListener((at) => note('script', at));
      chrome.tabs.onCreated.addListener((tab) => note('tab', tab.url));
      chrome.tabs.onUpdated.addListener((id, change) => change.url && note('tab', change.url));
      chrome.webNavigation.onBeforeNavigate.addListener((d) => note('navigation', d.url));
      chrome.webNavigation.onCommitted.addListener((d) => note('navigation', d.url));
      chrome.webRequest.onBeforeRequest.addListener((d) => note('request', d.url), { urls: ['<all_urls>'] });`,
  });
  try {
    await (await launch(profile, url, { CHORD_LOAD_EXTENSION: nosy })).app.close();
    const { app } = await launch(profile, url);
    try {
      const page = await pageAt(app, url);
      expect(await marks(page)).toEqual({ nosy: 'yes' });
      expect(existsSync(askedWith(profile))).toBe(true);
      const loaded = () => app.evaluate(async ({ webContents }, at) => {
        const ses = webContents.getAllWebContents().find((c) => c.getURL() === at)!.session;
        return ses.extensions.getAllExtensions().map((e) => e.name);
      }, url);
      expect(await loaded()).not.toContain('Chord content scripts');
      const open = await app.evaluate(({ webContents }) => webContents.getAllWebContents().map((c) => c.getURL()));
      expect(open.filter((at) => /^(data|file):/.test(at))).toEqual([]);
      const id = await app.evaluate(({ webContents }, at) => webContents.getAllWebContents().find((c) => c.getURL() === at)!.session.extensions.getAllExtensions().find((e) => e.name === 'Nosy')!.id, url);
      // What it saw, read in a page of its own.
      const seen = await app.evaluate(async ({ webContents, WebContentsView }, { at, from }) => {
        const view = new WebContentsView({ webPreferences: { session: webContents.getAllWebContents().find((c) => c.getURL() === at)!.session } });
        await view.webContents.loadURL(`chrome-extension://${from}/manifest.json`);
        const got = (await view.webContents.executeJavaScript('chrome.storage.local.get("seen")')) as { seen?: string[] };
        view.webContents.close();
        return got.seen ?? [];
      }, { at: url, from: id });
      expect(seen).toContain(`script ${url}`);
      expect(seen.filter((line) => !line.includes(url) && !line.includes(id))).toEqual([]);
    } finally {
      await app.close();
    }
  } finally {
    server.close();
  }
});

test('with no extension that has scripts in pages, nothing is asked and nothing waits', async () => {
  const { server, url } = await startSite();
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const plain = extension({ 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Plain', version: '1', action: {} }) });
  try {
    for (const env of [{}, { CHORD_LOAD_EXTENSION: plain }, {}] as Record<string, string>[]) {
      const { app } = await launch(profile, url, env);
      try {
        await pageAt(app, url);
      } finally {
        await app.close();
      }
      expect(existsSync(askedWith(profile))).toBe(false);
    }
  } finally {
    server.close();
  }
});
