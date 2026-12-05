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


/** #413, a probe, never merged: the fixture's icon on macOS, each launch, and when it doesn't come, whether its extension is stuck (#836) or its draw failed. */
test('icon', async () => {
  const { server, origin } = await startSite();
  const tally = { n: 0, icon: 0, none: 0 };
  try {
    for (let i = 0; i < 12; i++) {
      const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
      const app = await launch({ CHORD_HOME_URL: `${origin}/`, CHORD_LOAD_EXTENSION: FIXTURE }, profile);
      try {
        const shell = await pageWhere(app, isShell);
        const shelf = shell.locator('[data-placement="sidebar"]');
        await expect(shelf.getByRole('button', { name: 'Chord Test, 7' })).toBeVisible({ timeout: 20_000 });
        const icon = shelf.getByRole('button', { name: 'Chord Test, 7' }).locator('img');
        tally.n++;
        const ok = await expect(icon).toHaveAttribute('src', /^data:image\/png/, { timeout: 15_000 }).then(() => true, () => false);
        if (ok) { tally.icon++; continue; }
        tally.none++;
        const looked = await app.evaluate(async ({ app: a, webContents, WebContentsView }, id) => {
          const tab = webContents.getAllWebContents().find((c) => c.getURL().startsWith('http'))!;
          const s = tab.session;
          const running = Object.values(s.serviceWorkers.getAllRunning()).filter((w) => w.scope.includes(id));
          const pids = running.map((w) => w.renderProcessId);
          const view = new WebContentsView({ webPreferences: { session: s, sandbox: true } });
          const t = Date.now();
          const answered = await Promise.race([view.webContents.loadURL(`chrome-extension://${id}/_generated_background_page.html`).then(() => 'answered', (e) => `refused ${String(e).slice(0, 60)}`), new Promise((r) => setTimeout(() => r('silent'), 4000))]);
          const cpu = () => a.getAppMetrics().find((m) => m.pid === view.webContents.getOSProcessId())?.cpu.cumulativeCPUUsage ?? null;
          const c1 = cpu();
          await new Promise((r) => setTimeout(r, 1500));
          const c2 = cpu();
          const started = await Promise.race([s.serviceWorkers.startWorkerForScope(`chrome-extension://${id}/`).then((w) => `started ${w.versionId}`, (e) => String(e).slice(0, 60)), new Promise((r) => setTimeout(() => r('start silent'), 4000))]);
          view.webContents.close();
          return { running: running.length, pids, answered, ms: Date.now() - t, cpu: c1 !== null && c2 !== null ? +(c2 - c1).toFixed(3) : null, started };
        }, FIXTURE_ID);
        console.log(`[#413] launch ${i}: no icon after 15 s; ${JSON.stringify(looked)}`);
      } finally {
        await app.close().catch(() => undefined);
      }
    }
  } finally {
    server.close();
    console.log(`TALLY ${JSON.stringify(tally)}`);
  }
});

void isPopup;
void openSettings;
void isOverlay;
