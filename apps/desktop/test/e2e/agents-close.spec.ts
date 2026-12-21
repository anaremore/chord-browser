/**
 * #959: an agent's tab is closed as a held tab of yours is (#939, assistant.spec.ts' close rows): by the agent, by you,
 * or at quit, nothing its page sends as it goes reaches the site, from its own document or a frame of another site in
 * another process, and nothing asks whether to leave it. How the close ended (gracefully: every frame let go of by
 * main's own empty pages; or its processes ended) as the row expects. A request on the tab's session after it's gone
 * marks when to look. The agent clicks in the page first, so one that asks before it's left does ask (Chromium asks only
 * once a page was used). Linux container or CI.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { failOnMainErrors } from './main-errors';
import { isShell, pageWhere } from './a11y-kit';
import { CODEX, agents, allowing, launch, relay } from './agents-shared';

failOnMainErrors();

const KINDS: { name: string; graceful: boolean; busy?: true }[] = [
  { name: 'a frame of another site, and a page that asks before it’s left', graceful: true },
  { name: 'a page that keeps busy as it goes', graceful: false, busy: true },
];

for (const how of ['agent', 'you', 'quit'] as const) {
  for (const kind of KINDS) {
    test(`an agent’s tab closed by ${how === 'quit' ? 'quitting' : how === 'you' ? 'you' : 'the agent'} sends nothing from the page as it goes: ${kind.name} (#959)`, async () => {
      test.setTimeout(240_000);
      test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
      const arrived: string[] = [];
      let port = 0;
      // The tab's own site (localhost) and a frame of another (127.0.0.1), each its own process.
      const at = (site: 0 | 1) => (site === 0 ? `http://localhost:${port}` : `http://127.0.0.1:${port}`);
      const sends = (tag: string) =>
        `addEventListener('pagehide', () => { fetch('/sent?${tag}-pagehide', { method: 'POST', body: 'x', keepalive: true }).catch(() => {}); navigator.sendBeacon('/sent?${tag}-beacon', 'x'); });` +
        `addEventListener('visibilitychange', () => void navigator.sendBeacon('/sent?${tag}-hidden', 'x'));` +
        `addEventListener('unload', () => void navigator.sendBeacon('/sent?${tag}-unload', 'x'));`;
      const server = createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://x');
        if (req.method === 'POST') {
          arrived.push(`${url.pathname}${url.search}`);
          req.resume();
          res.writeHead(200, { 'access-control-allow-origin': '*' });
          return void res.end('ok');
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        if (url.pathname === '/frame') return void res.end(`<p>frame</p><script>${sends('frame')}</script>`);
        const goes = kind.busy
          ? `addEventListener('pagehide', () => { const end = performance.now() + 4000; while (performance.now() < end); });`
          : `addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = 'stay'; });`;
        res.end(`<title>Host</title><main><button>Plain</button></main><iframe src="${at(1)}/frame"></iframe><script>${sends('host')}; ${goes}</script>`);
      });
      await new Promise<void>((done) => server.listen(0, '0.0.0.0', done));
      port = (server.address() as AddressInfo).port;
      const O = at(0);
      const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
      const app = await launch(profile, { CHORD_AGENTS: '1' });
      let quit = false;
      try {
        await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
        const mcp = relay(profile);
        await mcp.request('initialize', CODEX);
        const allowed = await allowing(app, mcp);
        const opened = JSON.parse((await allowed('open_tab', { url: `${O}/host`, snapshot: true })).text) as { tab_id: string; content: string };
        // By its id once found: as it goes, its address changes (main's own blank page).
        const host = (what: 'alive' | 'loaded') =>
          app.evaluate(({ webContents }, [url, what]) => {
            const g = globalThis as Record<string, unknown>;
            const page = typeof g['hostId'] === 'number' ? webContents.fromId(g['hostId']) : webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === url);
            if (!page || page.isDestroyed()) return false;
            if (g['hostId'] === undefined) page.on('will-prevent-unload', () => void (g['asked'] = true));
            g['hostId'] = page.id;
            // Its session kept, for the request after it's gone.
            g['hostSession'] = page.session;
            return what === 'alive' || (!page.isLoading() && page.mainFrame.framesInSubtree.length > 1);
          }, [`${O}/host`, what] as const);
        await expect.poll(() => host('loaded'), { timeout: 20_000 }).toBe(true);
        const ref = /button "Plain" \[ref=(e\d+)\]/.exec(opened.content)?.[1];
        expect(ref, opened.content).toBeDefined();
        const clicked = await allowed('click', { tab_id: opened.tab_id, ref: ref! });
        expect(clicked.isError, clicked.text).toBeFalsy();
        if (how === 'quit') {
          const child = app.process();
          const ended = new Promise<void>((done) => child.once('exit', () => done()));
          await app.evaluate(({ app: electronApp }) => void setTimeout(() => electronApp.quit(), 0));
          await ended;
          quit = true;
          // What it left on its sockets read first: two requests of the test's own, one after the other.
          for (let i = 0; i < 2; i++) await (await fetch(`${O}/drain`)).text();
          expect(arrived).toEqual([]);
          return;
        }
        const shell = await pageWhere(app, isShell);
        if (how === 'agent') expect((await mcp.call('close_tab', { tab_id: opened.tab_id })).text).toBe('Closed.');
        else {
          const row = shell.getByRole('region', { name: 'Codex’s tabs' }).locator('[data-agent-tab]').first();
          await row.hover();
          await row.locator('button[aria-label^="Close"]').click();
        }
        await expect.poll(() => host('alive'), { timeout: 15_000 }).toBe(false);
        await app.evaluate(async (_e, url) => void (await ((globalThis as Record<string, unknown>)['hostSession'] as Electron.Session).fetch(url, { method: 'POST', body: 'x' })), `${O}/after`);
        await expect.poll(() => arrived.includes('/after'), { timeout: 10_000 }).toBe(true);
        expect(arrived).toEqual(['/after']);
        type Hooks = { leasedCloses(): { graceful: boolean; killed: number }[] };
        const ended = await app.evaluate(() => ((globalThis as Record<string, unknown>)['chordTestHooks'] as Hooks).leasedCloses().at(-1));
        expect(ended).toBeDefined();
        expect(ended!.graceful).toBe(kind.graceful);
        if (kind.graceful) expect(await app.evaluate(() => (globalThis as Record<string, unknown>)['asked'])).toBe(true);
        if (!kind.graceful) expect(ended!.killed).toBeGreaterThan(0);
        // No card asked whether to leave it.
        await expect(shell.getByRole('button', { name: 'Leave' })).toHaveCount(0);
        mcp.child.stdin!.end();
        await mcp.exited;
      } finally {
        if (!quit) await app.close();
        server.close();
        rmSync(profile, { recursive: true, force: true });
      }
    });
  }
}

/**
 * #959: what the close of an agent's tab armed again stands on (control/leased-close.ts' letGoOfFrames), of Chromium
 * itself: a frame running under a frame of another site is said to be there before its parent's Fetch, asked after its
 * auto-attach, answers. So once every frame's Fetch is on, none is running that main hasn't heard of. On a page of its
 * own, never shown, let go of and attached anew each time as a tab armed again is.
 */
test('a frame running under another is announced before its parent’s Fetch answers (#959)', async () => {
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
  let port = 0;
  // The page's site holds a frame of a second, which holds one of a third: each its own process.
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    const under = req.url === '/top' ? `http://127.0.0.1:${port}/a` : req.url === '/a' ? `http://s2.localhost:${port}/b` : null;
    res.end(`<p>${req.url}</p>${under ? `<iframe src="${under}"></iframe>` : ''}`);
  });
  await new Promise<void>((done) => server.listen(0, '0.0.0.0', done));
  port = (server.address() as AddressInfo).port;
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, {});
  try {
    const orders = await app.evaluate(async ({ WebContentsView }, url) => {
      const view = new WebContentsView({ webPreferences: { partition: 'attach-order' } });
      const contents = view.webContents;
      const seen: string[][] = [];
      try {
        await contents.loadURL(url);
        for (let i = 0; i < 5; i++) {
          const order: string[] = [];
          const debug = contents.debugger;
          const attaching = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'iframe' }] };
          debug.attach('1.3');
          const answered = new Promise<void>((done) => {
            debug.on('message', (_event, method, params: { sessionId: string; waitingForDebugger: boolean; targetInfo: { url: string } }) => {
              if (method !== 'Target.attachedToTarget') return;
              const frame = new URL(params.targetInfo.url).pathname;
              order.push(`${frame} ${params.waitingForDebugger ? 'held' : 'running'}`);
              if (frame !== '/a') return;
              // Both answered before it's let go of: the auto-attach may answer after Fetch, and a command left waiting is refused.
              const attached = debug.sendCommand('Target.setAutoAttach', attaching, params.sessionId);
              const fetching = debug.sendCommand('Fetch.enable', {}, params.sessionId).then(() => void order.push('/a Fetch on'));
              void Promise.allSettled([attached, fetching]).then(() => done());
            });
          });
          await debug.sendCommand('Target.setAutoAttach', attaching);
          await Promise.race([answered, new Promise((done) => setTimeout(done, 5000))]);
          debug.removeAllListeners('message');
          debug.detach();
          seen.push(order);
        }
      } finally {
        contents.close();
      }
      return seen;
    }, `http://localhost:${port}/top`);
    expect(orders).toEqual(Array.from({ length: 5 }, () => ['/a running', '/b running', '/a Fetch on']));
  } finally {
    await app.close();
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
