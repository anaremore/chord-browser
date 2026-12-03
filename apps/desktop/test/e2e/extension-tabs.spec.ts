/**
 * What extensions see of your tabs (#743): a tab's address, title and icon are for one with `tabs`, or with access to that
 * site, or with `activeTab` once you click it there. Small extensions side by side, asked the same things in the real app.
 * Chromium's own `chrome.tabs` is in a frame of an extension's page (Chord's library isn't there), and it's asked too: the two
 * have to agree.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

const appDir = resolve(import.meta.dirname, '../..');
failOnMainErrors();

const KINDS = {
  'Nothing Asked': {},
  'One Site': { host_permissions: ['http://*.have.test/*'], content_scripts: [{ matches: ['http://*/*'], js: ['empty.js'] }] },
  'All Tabs': { permissions: ['tabs'] },
  'Where Clicked': { permissions: ['activeTab'] },
} as const;
type Kind = keyof typeof KINDS;

/** What's used here of `chrome` in an extension's page, in the test's own words. */
interface Api {
  tabs: { query(info: object): Promise<Seen[]>; get(id: number): Promise<Seen> };
  windows: { getCurrent(): Promise<{ tabs?: Seen[] }>; getAll(options: object): Promise<{ tabs?: Seen[] }[]> };
  runtime: { sendMessage(message: string): Promise<unknown> };
}
declare const chrome: Api;

/** What an extension got of a tab. */
interface Seen {
  id: number;
  url?: string;
  title?: string;
  favIconUrl?: string;
  pendingUrl?: string;
}

function extension(name: Kind): string {
  const dir = mkdtempSync(join(tmpdir(), 'chord-e2e-ext-'));
  mkdirSync(dir, { recursive: true });
  const files = {
    'manifest.json': JSON.stringify({ manifest_version: 3, name, version: '1.0', action: { default_popup: 'popup.html' }, background: { service_worker: 'worker.js' }, ...KINDS[name] }),
    'popup.html': `<!doctype html><title>${name}</title><p>${name}</p><iframe src="frame.html" title="frame"></iframe>`,
    'frame.html': '<!doctype html><title>frame</title>',
    'empty.js': '',
    'worker.js': `
      const heard = [];
      chrome.tabs.onUpdated.addListener((id, change, tab) => heard.push({ id, change, tab }));
      chrome.runtime.onMessage.addListener((m, s, reply) => { reply(heard); });`,
  };
  for (const [file, body] of Object.entries(files)) writeFileSync(join(dir, file), body);
  return dir;
}

test('extensions: a tab’s address, title and icon are for those that may see that site', async () => {
  const slow: ServerResponse[] = [];
  const server = createServer((req, res) => {
    if (req.url === '/slow') return void slow.push(res);
    if (req.url?.startsWith('/icon')) return void res.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>');
    const host = (req.headers.host ?? '').split(':')[0]!;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>The title of ${host}</title><link rel="icon" href="/icon-${host}.svg"><a href="http://www.have.test:${port}/linked" target="_blank">open</a>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const other = `http://other.test:${port}/a/path?token=in-the-address`;
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CHORD_USER_DATA: mkdtempSync(join(tmpdir(), 'chord-e2e-')),
    CHORD_E2E_HOOKS: '1',
    CHORD_HOME_URL: other,
    CHORD_LOAD_EXTENSION: (Object.keys(KINDS) as Kind[]).map(extension).join(delimiter),
  };
  delete env['ELECTRON_RUN_AS_NODE'];
  const app = await watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--host-resolver-rules=MAP *.test 127.0.0.1'], env, cwd: appDir }));
  const pageAt = async (match: (url: string) => boolean): Promise<Page> => {
    await expect.poll(() => app.windows().some((p) => match(p.url())), { timeout: 20_000 }).toBe(true);
    return app.windows().find((p) => match(p.url()))!;
  };
  try {
    const shell = await pageAt((url) => url.startsWith('chord://shell') || url.includes('/shell/index.html'));
    const secret = await pageAt((url) => url === other);
    // One more tab, then the other site's in front of it again.
    await secret.getByRole('link', { name: 'open' }).click();
    await pageAt((url) => url.endsWith('/linked'));
    await shell.getByText('The title of other.test', { exact: true }).first().click();

    const ask = async (name: Kind, body: (popup: Page) => Promise<void>) => {
      await shell.locator('[data-placement="sidebar"]').getByRole('button', { name, exact: true }).click({ timeout: 20_000 });
      const popup = await pageAt((url) => url.startsWith('chrome-extension://') && url.endsWith('/popup.html'));
      await expect(popup.locator('p')).toHaveText(name);
      await body(popup);
      await popup.evaluate(() => void setTimeout(() => window.close(), 20));
      await expect.poll(() => app.windows().some((p) => p.url().endsWith('/popup.html'))).toBe(false);
    };
    const query = (popup: Page, info: object = {}) => popup.evaluate((i) => chrome.tabs.query(i), info);
    const addresses = (tabs: Seen[]) => tabs.map((t) => t.url ?? '-').sort();
    const linked = `http://www.have.test:${port}/linked`;

    await ask('All Tabs', async (popup) => {
      await expect.poll(async () => addresses(await query(popup))).toEqual([other, linked].sort());
      await expect.poll(async () => (await query(popup)).map((t) => t.favIconUrl).sort()).toEqual([`http://other.test:${port}/icon-other.test.svg`, `http://www.have.test:${port}/icon-www.have.test.svg`]);
    });
    await ask('Nothing Asked', async (popup) => {
      expect(addresses(await query(popup))).toEqual(['-', '-']);
      expect(await query(popup, { url: '<all_urls>' })).toEqual([]);
      expect(await query(popup, { title: '*' })).toEqual([]);
      const windows = await popup.evaluate(() => Promise.all([chrome.windows.getCurrent(), chrome.windows.getAll({ populate: true })]));
      expect(windows[0].tabs).toBeUndefined();
      expect(windows[1][0]!.tabs).toHaveLength(2);
      expect(JSON.stringify(windows)).not.toContain('.test');
    });
    await ask('One Site', async (popup) => {
      expect(addresses(await query(popup))).toEqual(['-', linked]);
      expect(addresses(await query(popup, { url: ['http://*.test/*', 'http://*/*'] }))).toEqual([linked]);
      expect((await query(popup, { url: linked }))[0]).toMatchObject({ title: 'The title of www.have.test' });
    });
    // Chromium's own answer for each tab, for those it can tell about: the same.
    for (const name of ['Nothing Asked', 'One Site', 'All Tabs'] as const) {
      await ask(name, async (popup) => {
        const both = await popup.evaluate(async () => {
          const own = (document.querySelector('iframe')!.contentWindow as unknown as { chrome: Api }).chrome;
          const part = (t: { url?: string; title?: string }) => ({ url: t.url ?? null, title: t.title ?? null });
          return await Promise.all((await chrome.tabs.query({})).map(async (t) => ({ chord: part(t), chromium: part(await own.tabs.get(t.id)) })));
        });
        expect(both).toHaveLength(2);
        for (const { chord, chromium } of both) expect(chord, name).toEqual(chromium);
      });
    }
    // Clicked on the other site's tab: that tab, and not the one behind it.
    await ask('Where Clicked', async (popup) => {
      expect(addresses(await query(popup))).toEqual(['-', other]);
      expect((await query(popup, { active: true }))[0]).toMatchObject({ url: other, title: 'The title of other.test' });
    });

    // A load that hasn't arrived, from a site one of them has to one it hasn't: the page that's there, and no word of the next.
    await secret.goto(`http://www.have.test:${port}/first`);
    await secret.evaluate((url) => void setTimeout(() => (location.href = url), 0), `http://other.test:${port}/slow`);
    await expect.poll(() => slow.length).toBe(1);
    await ask('One Site', async (popup) => {
      const [active] = await query(popup, { active: true });
      expect(active).toMatchObject({ url: `http://www.have.test:${port}/first`, title: 'The title of www.have.test' });
      expect(JSON.stringify(active)).not.toContain('other.test');
    });
    // `activeTab` went with the site, and doesn't come back with it.
    slow[0]!.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Slow at last</title>');
    await expect(secret).toHaveTitle('Slow at last');
    const worker = (popup: Page) => popup.evaluate(() => chrome.runtime.sendMessage('heard')) as Promise<{ id: number; change: Seen; tab: Seen }[]>;
    await ask('Nothing Asked', async (popup) => {
      const heard = await worker(popup);
      expect(heard.length).toBeGreaterThan(0);
      expect(JSON.stringify(heard)).not.toContain('.test');
      expect(JSON.stringify(heard)).not.toContain('Slow at last');
      expect(heard.every((e) => Object.keys(e.change).length > 0)).toBe(true);
    });
    await ask('One Site', async (popup) => {
      const heard = await worker(popup);
      expect(heard.some((e) => e.change.url === `http://www.have.test:${port}/first`)).toBe(true);
      expect(JSON.stringify(heard)).not.toContain('other.test');
      expect(JSON.stringify(heard)).not.toContain('Slow at last');
    });
    await ask('All Tabs', async (popup) => {
      await expect.poll(async () => (await worker(popup)).some((e) => e.change.title === 'Slow at last')).toBe(true);
      expect((await worker(popup)).some((e) => e.change.url === `http://other.test:${port}/slow`)).toBe(true);
    });
  } finally {
    await app.close();
    for (const res of slow) res.destroy();
    server.close();
  }
});
