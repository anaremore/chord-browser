/**
 * Tabs that come back have their extensions' content scripts (#714): Chromium reads them from disk after it says an
 * extension is loaded, so pages wait (extensions/scripts-ready.ts). With scripts large enough that a page never had them
 * without that: the manifest's own, and ones the extension registered itself.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

const appDir = resolve(import.meta.dirname, '../..');
const BIG = 20 * 1024 * 1024;

failOnMainErrors();

async function site(title: string): Promise<{ server: Server; port: number }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<title>${title}</title><p>A chord is three notes.</p>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { server, port: (server.address() as AddressInfo).port };
}

async function launch(profile: string, url: string, env: Record<string, string> = {}): Promise<ElectronApplication> {
  const childEnv: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_E2E_HOOKS: '1', CHORD_HOME_URL: url, ...env };
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--host-resolver-rules=MAP site.test 127.0.0.1'], env: childEnv, cwd: appDir }));
}

async function pageAt(app: ElectronApplication, match: (url: string) => boolean): Promise<Page> {
  await expect.poll(() => app.windows().some((p) => match(p.url())), { timeout: 30_000 }).toBe(true);
  const page = app.windows().find((p) => match(p.url()))!;
  await page.waitForLoadState('load');
  return page;
}

const marks = (page: Page) => page.evaluate(() => ({ ...document.documentElement.dataset }));
const BOTH = { own: 'yes', registered: 'yes' };

function extension(files: Record<string, string>): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'chord-ext-')), 'extension');
  mkdirSync(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

/** A profile with the page open, and two extensions whose large scripts are in it: from one's manifest, and registered by the other. */
async function prepared(url: string): Promise<string> {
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
  const app = await launch(profile, url, { CHORD_LOAD_EXTENSION: [own, registers].join(delimiter) });
  try {
    const page = await pageAt(app, (u) => u === url);
    // Its worker has registered its script once a page has it.
    await expect(async () => {
      await page.reload();
      expect(await marks(page)).toEqual(BOTH);
    }).toPass({ timeout: 60_000 });
  } finally {
    await app.close();
  }
  return profile;
}

test('a restored tab has the scripts its extensions put in pages, the manifest’s and registered ones, large as they are', async () => {
  test.slow();
  const { server, port } = await site('Page');
  const url = `http://site.test:${port}/`;
  try {
    const profile = await prepared(url);
    for (let i = 0; i < 2; i++) {
      const app = await launch(profile, url);
      try {
        expect(await marks(await pageAt(app, (u) => u === url)), `launch ${i + 2}`).toEqual(BOTH);
      } finally {
        await app.close();
      }
    }
  } finally {
    server.close();
  }
});

// #721 r1 (Opus's B2): the session's extensions are taken out and loaded again, as its pages close and come back.
test('so does a tab that comes back on a new proxy', async () => {
  test.slow();
  const [direct, a, b] = [await site('Direct'), await site('A'), await site('B')];
  const url = `http://site.test:${direct.port}/`;
  try {
    const app = await launch(await prepared(url), url);
    try {
      await pageAt(app, (u) => u === url);
      const shell = await pageAt(app, (u) => u.startsWith('chord://shell') || u.includes('/shell/index.html'));
      await shell.evaluate(() => (window as unknown as { chord: { action: { run(s: string): Promise<void> } } }).chord.action.run('app.settings'));
      const settings = await pageAt(app, (u) => u.startsWith('chord://settings') || u.includes('/settings/index.html'));
      for (const proxy of [a, b]) {
        const title = proxy === a ? 'A' : 'B';
        await settings.evaluate(
          (port) => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ proxy: { mode: 'server', server: { scheme: 'http', host: '127.0.0.1', port, bypass: [] }, pac: null } }),
          proxy.port,
        );
        const now = () => app.windows().find((p) => p.url() === url);
        await expect.poll(async () => await now()?.title().catch(() => ''), { timeout: 30_000 }).toBe(title);
        await now()!.waitForLoadState('load');
        expect(await marks(now()!), `on proxy ${title}`).toEqual(BOTH);
      }
    } finally {
      await app.close();
    }
  } finally {
    for (const { server } of [direct, a, b]) server.close();
  }
});
