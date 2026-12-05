/**
 * GHSA-282j-2387-ch62: a frame of another site that leaves, while the assistant acts in your tab, in a way Chord can't follow. The action
 * stops, the chat says so in plain words, and the assistant can't act there again until you load the page anew. Ordinary pages never
 * set it off: a frame of ads moving on, the page itself leaving, a page that's still loading.
 * The assistant is played by fake-claude.mjs; Linux container or CI.
 *
 * The page (localhost) has a frame of another site (127.0.0.1) that runs what it's told; a third site is 127.0.0.2.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { GONE, dispatch, runAction, tabIdByTitle, where } from './a11y-kit';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');
const fake = resolve(import.meta.dirname, 'fake-claude.mjs');
let server: Server;
let O = '';

const HOST = `<title>Host</title><main>
<button onclick="go('leave')">Frame leave</button>
<button onclick="go('rotate')">Frame rotate</button>
<button onclick="go('adhop')">Frame adhop</button>
<button onclick="go('page')">Page leave</button>
<button onclick="go('plain')">Plain</button>
</main>
<script>
const third = location.origin.replace('localhost', '127.0.0.2');
const tell = (code) => document.getElementById('f').contentWindow.postMessage(code, '*');
const busy = (ms) => { const t = performance.now(); while (performance.now() - t < ms) {} };
const ops = {
  // The frame goes to a blank page while the page keeps its thread busy.
  leave: () => { setTimeout(() => { document.getElementById('f').src = 'about:blank'; busy(2500); }, 200); },
  // A frame of ads: moves on to another site's page every 300 ms.
  rotate: () => tell("location = '" + third + "/ad?n=0';"),
  // One hop to a third site.
  adhop: () => tell("location = '" + third + "/ad?n=6';"),
  // The page itself goes to another of its own pages.
  page: () => { setTimeout(() => { location = '/host?again'; }, 150); },
  plain: () => {},
};
const go = (c) => ops[c]();
</script>`;

const AD = (n: number) => `<title>Ad</title><p>ad ${n}</p>` + (n < 6 ? `<script>setTimeout(() => { location = '/ad?n=${n + 1}'; }, 300);</script>` : '');

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'POST') {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
      return void res.end('ok');
    }
    if (url.pathname === '/sw.js') {
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
      return void res.end(`self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim())); self.addEventListener('message', (e) => e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) => Promise.all(cs.map((c) => c.navigate('/host?sw'))))));`);
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    if (url.pathname === '/inner') return void res.end(`<title>Inner</title><p>inner</p><script>addEventListener('message', (e) => { (0, eval)(String(e.data)); });</script>`);
    if (url.pathname === '/hang') return;
    if (url.pathname === '/ad') return void res.end(AD(Number(url.searchParams.get('n') ?? 0)));
    // A page that never stops loading (an image that never comes): a lease begun there begins while it loads.
    // Its frame in its markup (executeJavaScript waits for a page to stop loading).
    res.end(url.searchParams.has('loading') ? `${HOST}<iframe id=f src="${O.replace('localhost', '127.0.0.1')}/inner"></iframe><img src="/hang">` : HOST);
  });
  await new Promise<void>((d) => server.listen(0, '0.0.0.0', d));
  O = `http://localhost:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => server.close());

const LEFT_NOTE = /moved on in a way Chord couldn’t follow, so Chord stopped acting in this tab/;
const LEFT_REFUSAL = 'moved on in a way Chord couldn’t follow, so Chord stopped acting here';

test('GHSA-282j: a frame leaving unfollowed while the assistant acts stops it, says so, and nothing more until you load the page; ordinary pages never do', async () => {
  test.setTimeout(1_200_000);
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  mkdirSync(join(profile, 'downloads'), { recursive: true });
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_HOME_URL: `${O}/host`, CHORD_ASSISTANT_CLAUDE: fake, CHORD_ASSISTANT_CODEX: join(config, 'no-codex'), CLAUDE_CONFIG_DIR: config, CHORD_DOWNLOADS_DIR: join(profile, 'downloads') };
  delete env['ELECTRON_RUN_AS_NODE'];
  const app = await watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run'], env, cwd: appDir }));
  try {
    const isShell = (p: Page) => p.url().startsWith('chord://shell');
    await expect.poll(() => app.windows().some(isShell), { timeout: 20000 }).toBe(true);
    const shell = app.windows().find(isShell)!;
    await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('assistant.toggle'));
    const panel = shell.getByRole('complementary', { name: 'Assistant' });
    await panel.getByRole('button', { name: 'Use this' }).first().click();
    await panel.getByRole('button', { name: 'Got it' }).click();
    const { windowId } = await where(shell);
    const js = (u: string, c: string) => app.evaluate(({ webContents }, [u, c]) => webContents.getAllWebContents().find((x) => x.getURL().startsWith(u))!.executeJavaScript(c, true), [u, c] as const);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: await tabIdByTitle(shell, 'Host') });
    const hostTab = await tabIdByTitle(shell, 'Host');
    const lines = (): { tool: string; result: string }[][] => {
      try {
        return readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    };
    const other = O.replace('localhost', '127.0.0.1');
    /** A fresh host with its frame of another site (`query`: `?loading`, a page that never stops loading). */
    const fresh = async (query = '') => {
      // Through the address bar (your load: the one that clears a tripped tab, GHSA-282j).
      await dispatch(shell, { t: 'tab.navigate', nodeId: hostTab, url: `${O}/host${query}` });
      await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((x) => x.getURL() === u && (x.isLoading() === false || u.includes('loading'))), `${O}/host${query}`)).toBe(true);
      await shell.waitForTimeout(600);
      if (!query.includes('loading')) await js(`${O}/host`, `{ const f = document.createElement('iframe'); f.id = 'f'; f.src = '${other}/inner'; document.body.prepend(f); } 1`);
      await shell.waitForTimeout(1500);
    };
    const notes = () => panel.getByText(LEFT_NOTE).count();
    /** One turn: a click on `name`; the site card allowed, every Send data card refused. */
    const act = async (name: string) => {
      const steps = [{ tool: 'snapshot', args: { find: name } }, { tool: 'click', name }, { sleep: 3500 }, { tool: 'snapshot', args: { find: 'Plain' } }];
      const start = lines().length;
      const notesBefore = await notes();
      const input = panel.getByRole('textbox', { name: 'Message' });
      await input.fill(`Act: ${JSON.stringify(steps)}`);
      await input.press('Enter');
      const t0 = Date.now();
      while (lines().length <= start && Date.now() - t0 < 90_000) {
        const site = panel.getByRole('group', { name: /^Let the assistant click and type on / }).last().getByRole('button', { name: 'Allow for this chat' });
        if (await site.isVisible().catch(() => false)) await site.click(GONE).catch(() => undefined);
        const send = panel.getByRole('group', { name: /^Send data to / }).last().getByRole('button', { name: 'Don’t', exact: true });
        if (await send.isVisible().catch(() => false)) await send.click(GONE).catch(() => undefined);
        await shell.waitForTimeout(150);
      }
      await shell.waitForTimeout(800);
      const results = lines()[start] ?? [];
      const said = (await notes()) > notesBefore;
      const refused = results.some((r) => r.result.includes(LEFT_REFUSAL));
      return { said, refused };
    };
    await fresh();
    const left = await act('Frame leave');
    expect(left.said, 'the chat says it').toBe(true);
    await shell.waitForTimeout(1500);
    expect((await act('Plain')).refused, 'nothing more until a page you load').toBe(true);

    // What lets it act there again: a page you load (Reload, Back, the address bar), never the page's own ways.
    const tabJs = (c: string) => js(`${O}/host`, c);
    const clears: [string, () => Promise<unknown>, boolean][] = [
      ['its service worker’s navigate()', () => tabJs("navigator.serviceWorker.controller ? (navigator.serviceWorker.controller.postMessage('go'), 'sent') : 'no worker'"), true],
      ['a crash’s reload', () => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((x) => x.getURL().startsWith(u))!.forcefullyCrashRenderer(), O), true],
      ['your Reload', () => runAction(shell, 'nav.reload'), false],
      // The frame's move is an entry of its own in the tab's history: the first Back is the frame's, the second the page's.
      ['your Back (the frame’s entry, then the page’s)', async () => {
        await runAction(shell, 'nav.back');
        await shell.waitForTimeout(1500);
        return runAction(shell, 'nav.back');
      }, false],
      ['the address bar', () => dispatch(shell, { t: 'tab.navigate', nodeId: hostTab, url: `${O}/host?typed` }), false],
    ];
    for (const [how, clear, stays] of clears) {
      await fresh('?prev');
      await fresh();
      if (how.includes('service worker’s')) {
        const reg = await tabJs("navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(() => new Promise((d) => { const t0 = Date.now(); const w = () => navigator.serviceWorker.controller || Date.now() - t0 > 5000 ? d(String(!!navigator.serviceWorker.controller)) : setTimeout(w, 50); w(); }))");
        expect(String(reg), 'the worker controls the page').toBe('true');
      }
      const r = await act('Frame leave');
      await shell.waitForTimeout(2000);
      await clear();
      await shell.waitForTimeout(3000);
      const next = await act('Plain');
      expect(r.said, `${how}: tripped`).toBe(true);
      expect(next.refused, how).toBe(stays);
    }
    // The worker gone, so it never answers a later row.
    await fresh();
    await tabJs('navigator.serviceWorker.getRegistrations().then((rs) => Promise.all(rs.map((x) => x.unregister()))).then(() => 1)');

    // Ordinary pages: a frame of ads moving on, over and over or once; the page leaving; one that's still loading as it's acted in.
    for (const [name, query] of [['Frame rotate', ''], ['Frame adhop', ''], ['Page leave', ''], ['Page leave', '?loading']] as const) {
      await fresh(query);
      const r = await act(name);
      expect(r.said || r.refused, `${name}${query}`).toBe(false);
    }
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});
