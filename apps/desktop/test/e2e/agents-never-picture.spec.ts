/**
 * An agent's picture of a page with a frame from a *Never read* site in it (#734): refused, however the frame is there, and
 * said in plain words that don't name the site. In the assistant it's the same tool. Real frames, since whether Electron
 * lists each kind is what the check stands on.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { buildPdf } from '../fixtures/pdf';
import { closeSettings, isSettings, isShell, pageWhere, runAction } from './a11y-kit';
import { CODEX, agents, answer, launch, relay } from './agents-shared';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

let server: Server;
let port = 0;
const BANK = () => `http://bank.localhost:${port}`;
const frame = (src: string, more = '') => `<iframe title=f width=400 height=200 src="${src}" ${more}></iframe>`;
/** Each page at shop.localhost, by its path. */
const pages = (): Record<string, string> => ({
  '/plain': '<p>No frames</p>',
  '/widget': frame(`http://widget.localhost:${port}/words`),
  '/shown': frame(`${BANK()}/words`),
  '/subdomain': frame(`http://pay.bank.localhost:${port}/words`),
  '/deep': frame(`http://widget.localhost:${port}/wraps`),
  '/sandboxed': frame(`${BANK()}/words`, 'sandbox="allow-scripts"'),
  '/redirected': frame(`http://widget.localhost:${port}/to-bank`),
  '/object': `<object width=400 height=200 data="${BANK()}/words" type="text/html"></object>`,
  '/pdf': `<embed width=600 height=400 src="${BANK()}/statement.pdf" type="application/pdf">`,
  // Gone again as soon as it has loaded, with another frame left, and with none.
  '/gone': `${frame(`http://widget.localhost:${port}/words`)}${frame(`${BANK()}/words`, 'onload="this.remove()"')}`,
  '/gone-alone': frame(`${BANK()}/words`, 'onload="this.remove()"'),
  // There only once it's asked for.
  '/later': `<p>Waiting</p>${frame(`http://widget.localhost:${port}/words`)}<button onclick="const f = document.createElement('iframe'); f.src = '${BANK()}/words'; document.body.append(f)">Go</button>`,
});

test.beforeAll(async () => {
  const pdf = Buffer.from(buildPdf([['Balance: 1,234']]));
  server = createServer((req, res) => {
    const path = req.url!.split('?')[0]!;
    if (path === '/to-bank') return void res.writeHead(302, { location: `${BANK()}/words` }).end();
    if (path === '/statement.pdf') return void res.writeHead(200, { 'content-type': 'application/pdf' }).end(pdf);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (path === '/words') return void res.end('<title>Words</title><h1>Balance: 1,234</h1>');
    if (path === '/wraps') return void res.end(`<title>Wraps</title><p>A widget</p>${frame(`${BANK()}/words`)}`);
    res.end(`<title>Shop</title><h1>Shop</h1>${pages()[path] ?? ''}`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});
test.afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const REFUSED = 'No picture was taken: part of this page is from a site the user keeps private, and the picture would show it. Read the page as text instead, which leaves that part out.';

test('a picture never shows a Never read site’s frame: shown, deep in another, sandboxed, redirected to, an object, a PDF, gone again, or come later', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1' });
  try {
    const shell = await pageWhere(app, isShell);
    const neverRead = async (site: string, on: boolean) => {
      await runAction(shell, 'app.settings');
      const settings = await pageWhere(app, isSettings);
      await settings.evaluate(([name, put]) => (window as unknown as { chord: { settings: { neverSite(site: string, on: boolean): Promise<void> } } }).chord.settings.neverSite(name, put), [site, on] as const);
      await closeSettings(app);
    };
    await neverRead('bank.localhost', true);
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const opening = mcp.call('open_tab', { url: `http://shop.localhost:${port}/plain` });
    await answer(app, 'Codex', 'Allow once');
    const tab = (JSON.parse((await opening).text) as { data: { tab_id: string } }).data.tab_id;
    const picture = async () => {
      const result = (await mcp.request('tools/call', { name: 'tab_screenshot', arguments: { tab_id: tab } })).result as { content: { type: string; text?: string }[] };
      return { image: result.content.some((c) => c.type === 'image'), words: result.content.map((c) => c.text ?? '').join('') };
    };
    /** The page's frames as Electron has them, settled: every kind here is made or loaded after the page itself. */
    const go = async (path: string) => {
      const url = `http://shop.localhost:${port}${path}`;
      await app.evaluate(async ({ webContents }, to) => {
        const page = webContents.getAllWebContents().find((w) => w.getURL().includes('//shop.localhost'))!;
        await page.loadURL(to);
      }, url);
      await new Promise((r) => setTimeout(r, 700));
      // A frame that never loaded would prove nothing (Chord's ad blocker stops one called ads.…).
      const frames = await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getURL().includes('//shop.localhost'))!.mainFrame.framesInSubtree.map((f) => f.url));
      expect(frames.filter((u) => /^(chrome-error|about):/.test(u)), path).toEqual([]);
      return frames.length;
    };
    for (const path of ['/plain', '/widget']) {
      expect(await go(path), path).toBe(path === '/plain' ? 1 : 2);
      expect((await picture()).image, path).toBe(true);
    }
    for (const path of ['/shown', '/subdomain', '/deep', '/sandboxed', '/redirected', '/object', '/pdf', '/gone', '/gone-alone']) {
      await go(path);
      const got = await picture();
      expect(got.image, path).toBe(false);
      expect(got.words, path).toContain(REFUSED);
      expect(got.words, path).not.toContain('bank');
    }
    // The next page of the same tab has had none.
    await go('/widget');
    expect((await picture()).image).toBe(true);
    // One that comes later, in a page that was pictured before.
    await go('/later');
    expect((await picture()).image).toBe(true);
    await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getURL().includes('/later'))!.executeJavaScript('document.querySelector("button").click()').then(() => undefined));
    await expect.poll(async () => (await picture()).image).toBe(false);
    // Taken off the list, it's a page as any.
    await neverRead('bank.localhost', false);
    await go('/shown');
    expect((await picture()).image).toBe(true);
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
