/**
 * Google's sign-in pages name Chord in their user agent, every other page has the plain Chromium one
 * (main/google-sign-in-agent.ts, decision S2): what reaches a server, and what a page sees, in a real Chord. No network:
 * a stand-in origin plays the sign-in pages (CHORD_TEST_GOOGLE_SIGNIN_ORIGIN, unpackaged builds only), and every host
 * here is this machine (--host-resolver-rules). Each case counts the requests too: nothing is sent again, and nothing
 * loses its method or body.
 */
import { mkdtempSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');
type Agent = 'named' | 'plain';
/** Electron's own agent names Electron; Chord's plain one doesn't (user-agent.ts). */
const agentOf = (ua: string | undefined): Agent => (ua?.includes(' Electron/') ? 'named' : 'plain');

interface Hit {
  host: string;
  path: string;
  method: string;
  agent: Agent;
  body: string;
}
let server: Server;
let port = 0;
const hits: Hit[] = [];
const hanging: ServerResponse[] = [];
const S = () => `http://signin.example:${port}`;
const A = () => `http://app.example:${port}`;

const PAGE = (name: string, slow = false) => `<!doctype html><meta charset="utf-8"><title>${name}</title>
<a id="in" href="${S()}/link">Sign in</a>
<a id="leave" href="${S()}/leave">Continue</a>
<form id="saml" method="POST" action="${S()}/acs"><input name="SAMLResponse" value="assertion-123"></form>
<form id="post307" method="POST" action="${A()}/post307"><input name="state" value="body-307"></form>
<a id="nocontent" href="${A()}/nocontent">204</a>
<a id="download" href="${A()}/download">download</a>${slow ? '\n<img src="/hang.png">' : ''}`;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      const host = (req.headers.host ?? '').replace(/:\d+$/, '');
      const url = new URL(req.url ?? '/', 'http://here');
      if (url.pathname === '/favicon.ico') return res.writeHead(404).end();
      if (url.pathname === '/hang.png') {
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
        hanging.push(res);
        return;
      }
      hits.push({ host, path: url.pathname + url.search, method: req.method ?? '', agent: agentOf(req.headers['user-agent']), body });
      const go = (status: number, location: string) => res.writeHead(status, { location, 'cache-control': 'no-store' }).end();
      switch (url.pathname) {
        case '/ping':
          return res.writeHead(204, { 'cache-control': 'no-store' }).end();
        case '/start':
          return go(302, `${S()}/auth?next=${encodeURIComponent(`${A()}/cb?code=one`)}`);
        case '/auth':
          return go(302, url.searchParams.get('next')!);
        case '/post307':
          return go(307, `${S()}/auth307`);
        case '/to-signin':
          return go(302, `${S()}/landing`);
        case '/leave':
          return go(302, `${A()}/cb?code=three`);
        case '/auth307':
          return go(303, `${A()}/cb?code=two`);
        case '/nocontent':
          return res.writeHead(204, { 'cache-control': 'no-store' }).end();
        case '/download':
          return res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename=chord-ua.bin' }).end('x');
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(PAGE(`${host}${url.pathname}`, url.pathname.startsWith('/slow')));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});
test.afterAll(() => {
  for (const r of hanging.splice(0)) r.destroy();
  server.close();
});

async function launch(): Promise<ElectronApplication> {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CHORD_USER_DATA: mkdtempSync(join(tmpdir(), 'chord-e2e-')),
    CHORD_HOME_URL: `${A()}/page`,
    CHORD_TEST_GOOGLE_SIGNIN_ORIGIN: S(),
    CHORD_E2E_HOOKS: '1',
  };
  delete env['ELECTRON_RUN_AS_NODE'];
  const rules = 'MAP app.example 127.0.0.1, MAP signin.example 127.0.0.1';
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, `--host-resolver-rules=${rules}`], env, cwd: appDir }));
}

/** The tab's page, by its id, through main: its address, and what runs in it. */
function tab(app: ElectronApplication, id: number) {
  const inMain = <T>(code: string): Promise<T> =>
    app.evaluate(({ webContents }, [page, js]) => eval(`(async (c) => { ${js} })`)(webContents.fromId(page as number)) as never, [id, code] as const) as Promise<T>;
  const url = () => inMain<string>('return c.getURL()');
  // With your gesture, as a click is: a page left without one is passed by Back (Chromium's history intervention).
  const run = <T>(js: string) => inMain<T>(`return c.executeJavaScript(${JSON.stringify(js)}, true)`);
  return {
    url,
    run,
    inMain,
    /** Done once it's at `at` and has stopped loading. */
    async settled(at: string) {
      await expect.poll(url, { timeout: 15_000 }).toBe(at);
      await expect.poll(() => inMain<boolean>('return c.isLoading()'), { timeout: 15_000 }).toBe(false);
    },
    /** What the page sees, and what its own request after that carries. */
    async agents(): Promise<{ page: Agent; request: Agent }> {
      const page = agentOf(await run<string>('navigator.userAgent'));
      const before = hits.length;
      await run(`fetch('/ping?after=' + Math.random(), { cache: 'no-store' }).then(() => 1)`);
      const ping = hits.slice(before).find((h) => h.path.startsWith('/ping'))!;
      return { page, request: ping.agent };
    },
  };
}

/** The requests since `from`, as host, method, path and agent (and a body, if any); the page's pings left out. */
const sent = (from: number) =>
  hits
    .slice(from)
    .filter((h) => !h.path.startsWith('/ping') && h.path !== '/hang.png')
    .map((h) => `${h.method} ${h.host}${h.path} ${h.agent}${h.body ? ` ${h.body}` : ''}`);

test("Google's sign-in pages name Chord, other pages don't, and nothing is sent again or loses its body", async () => {
  test.setTimeout(180_000);
  const app = await launch();
  try {
    await expect.poll(() => app.evaluate(({ webContents }, at) => webContents.getAllWebContents().some((c) => c.getURL() === at), `${A()}/page`), { timeout: 30_000 }).toBe(true);
    const id = await app.evaluate(({ webContents }, at) => webContents.getAllWebContents().find((c) => c.getURL() === at)!.id, `${A()}/page`);
    const page = tab(app, id);
    await page.settled(`${A()}/page`);
    expect(await page.agents()).toEqual({ page: 'plain', request: 'plain' });

    // 1. Chord's own load of a sign-in page (the address bar, a tab opened, a session restored): the agent from its first request.
    let from = hits.length;
    await page.inMain(`c.loadURL(${JSON.stringify(`${S()}/direct`)}).catch(() => {})`);
    await page.settled(`${S()}/direct`);
    expect(sent(from)).toEqual(['GET signin.example/direct named']);
    expect(await page.agents()).toEqual({ page: 'named', request: 'named' });

    // 5. Back and Forward, Chord's: each page with its own agent from its first request, and Back isn't held.
    from = hits.length;
    await page.inMain('c.navigationHistory.goBack()');
    await page.settled(`${A()}/page`);
    expect(await page.agents()).toEqual({ page: 'plain', request: 'plain' });
    await page.inMain('c.navigationHistory.goForward()');
    await page.settled(`${S()}/direct`);
    expect(await page.agents()).toEqual({ page: 'named', request: 'named' });
    expect(sent(from)).toEqual(['GET app.example/page plain', 'GET signin.example/direct named']);

    // 6. A 204 and a download out of the sign-in page: no page comes, and the sign-in page that stays keeps its agent.
    from = hits.length;
    await page.run(`document.getElementById('nocontent').click()`);
    await expect.poll(() => sent(from)).toEqual(['GET app.example/nocontent named']);
    await page.settled(`${S()}/direct`);
    expect(await page.agents()).toEqual({ page: 'named', request: 'named' });
    from = hits.length;
    await page.run(`document.getElementById('download').click()`);
    await expect.poll(() => sent(from)).toEqual(['GET app.example/download named']);
    await page.settled(`${S()}/direct`);
    expect(await page.agents()).toEqual({ page: 'named', request: 'named' });

    // 2. A page's link into the sign-in page: sent once, as the page sent it. Its first request was built before the
    // navigation started, with the plain agent (Chromium's, measured); the sign-in page has the agent from then on.
    await page.inMain(`c.loadURL(${JSON.stringify(`${A()}/page`)}).catch(() => {})`);
    await page.settled(`${A()}/page`);
    from = hits.length;
    await page.run(`document.getElementById('in').click()`);
    await page.settled(`${S()}/link`);
    expect(sent(from)).toEqual(['GET signin.example/link plain']);
    expect(await page.agents()).toEqual({ page: 'named', request: 'named' });
    // Back from it goes back.
    await page.inMain('c.navigationHistory.goBack()');
    await page.settled(`${A()}/page`);
    expect(await page.agents()).toEqual({ page: 'plain', request: 'plain' });

    // 3. A page's form POST into the sign-in page (a SAML response): its method and body arrive, once.
    from = hits.length;
    await page.run(`document.getElementById('saml').submit()`);
    await page.settled(`${S()}/acs`);
    expect(sent(from)).toEqual(['POST signin.example/acs plain SAMLResponse=assertion-123']);
    expect(await page.agents()).toEqual({ page: 'named', request: 'named' });

    // 4a. Through the sign-in pages and back by redirects: each hop once, the callback's code asked for once, nothing
    // reloaded, and the page that comes has the plain agent.
    await page.inMain(`c.loadURL(${JSON.stringify(`${A()}/page`)}).catch(() => {})`);
    await page.settled(`${A()}/page`);
    from = hits.length;
    await page.run(`location.href = ${JSON.stringify(`${A()}/start`)}`);
    await page.settled(`${A()}/cb?code=one`);
    expect(sent(from)).toEqual(['GET app.example/start plain', `GET signin.example/auth?next=${encodeURIComponent(`${A()}/cb?code=one`)} plain`, 'GET app.example/cb?code=one plain']);
    expect(await page.agents()).toEqual({ page: 'plain', request: 'plain' });

    // 4b. A POST redirected (307) into the sign-in pages keeps its method and body there, and its 303 back comes once.
    from = hits.length;
    await page.run(`document.getElementById('post307').submit()`);
    await page.settled(`${A()}/cb?code=two`);
    expect(sent(from)).toEqual(['POST app.example/post307 plain state=body-307', 'POST signin.example/auth307 plain state=body-307', 'GET app.example/cb?code=two plain']);
    expect(await page.agents()).toEqual({ page: 'plain', request: 'plain' });

    // 4c. A redirect into the sign-in page, where it stays: the hops keep the agent they started with (a redirect is never
    // touched: Chromium would reload the page), and the sign-in page has the agent once it has loaded.
    from = hits.length;
    await page.run(`location.href = ${JSON.stringify(`${A()}/to-signin`)}`);
    await page.settled(`${S()}/landing`);
    expect(sent(from)).toEqual(['GET app.example/to-signin plain', 'GET signin.example/landing plain']);
    expect(await page.agents()).toEqual({ page: 'named', request: 'named' });

    // 4d. And out of it by a redirect: the callback's code asked for once, and the page that comes has the plain agent
    // once it has loaded (its first request had the sign-in page's).
    from = hits.length;
    await page.run(`document.getElementById('leave').click()`);
    await page.settled(`${A()}/cb?code=three`);
    expect(sent(from)).toEqual(['GET signin.example/leave named', 'GET app.example/cb?code=three named']);
    expect(await page.agents()).toEqual({ page: 'plain', request: 'plain' });

    // 7a. Restoring history onto a fresh page's sign-in entry sets the agent ahead of its first request.
    from = hits.length;
    const restoredId = await app.evaluate(
      async ({ BaseWindow, WebContentsView, webContents }, { mainId, entries }) => {
        const c = webContents.fromId(mainId)!;
        const view = new WebContentsView({ webPreferences: { session: c.session, sandbox: true, contextIsolation: true } });
        BaseWindow.getAllWindows()[0]!.contentView.addChildView(view);
        view.setBounds({ x: 0, y: 0, width: 400, height: 300 });
        (globalThis as Record<string, unknown>)['__restoredView'] = view;
        await view.webContents.navigationHistory.restore({ entries, index: 1 });
        return view.webContents.id;
      },
      {
        mainId: id,
        entries: [
          { url: `${A()}/page`, title: 'a' },
          { url: `${S()}/restored`, title: 's' },
        ],
      },
    );
    const restored = tab(app, restoredId);
    await restored.settled(`${S()}/restored`);
    expect(sent(from)).toEqual(['GET signin.example/restored named']);
    expect(await restored.agents()).toEqual({ page: 'named', request: 'named' });
    await app.evaluate(({ BaseWindow }) => {
      const holder = globalThis as Record<string, unknown>;
      const view = holder['__restoredView'] as Electron.WebContentsView | undefined;
      delete holder['__restoredView'];
      if (view) {
        BaseWindow.getAllWindows()[0]?.contentView.removeChildView(view);
        view.webContents.close();
      }
    });

    // 7b. Acting while the current page is still loading (/hang.png open): loadURL, link click, and Back each send once with no reload of the page left behind.
    // WebContents.executeJavaScript waits for did-stop-loading; mainFrame.executeJavaScript runs while /hang.png is still open.
    const runWhileLoading = <T>(js: string) => page.inMain<T>(`return c.mainFrame.executeJavaScript(${JSON.stringify(js)}, true)`);
    const waitSlow = async (target: string, beforeHang: number) => {
      await expect.poll(page.url, { timeout: 15_000 }).toBe(target);
      await expect.poll(() => hanging.length, { timeout: 15_000 }).toBeGreaterThan(beforeHang);
      await expect.poll(() => runWhileLoading<boolean>(`Boolean(document.getElementById('in'))`), { timeout: 15_000 }).toBe(true);
      expect(await page.inMain<boolean>('return c.isLoading()')).toBe(true);
    };
    let h0 = hanging.length;
    await page.inMain(`c.loadURL(${JSON.stringify(`${A()}/slow-one`)}).catch(() => {})`);
    await waitSlow(`${A()}/slow-one`, h0);
    from = hits.length;
    await page.inMain(`c.loadURL(${JSON.stringify(`${S()}/while-loading`)}).catch(() => {})`);
    await page.settled(`${S()}/while-loading`);
    expect(sent(from)).toEqual(['GET signin.example/while-loading plain']);
    expect(await page.agents()).toEqual({ page: 'named', request: 'named' });

    h0 = hanging.length;
    await page.inMain(`c.loadURL(${JSON.stringify(`${A()}/slow-two`)}).catch(() => {})`);
    await waitSlow(`${A()}/slow-two`, h0);
    from = hits.length;
    await runWhileLoading(`document.getElementById('in').click()`);
    await page.settled(`${S()}/link`);
    expect(sent(from)).toEqual(['GET signin.example/link plain']);
    expect(await page.agents()).toEqual({ page: 'named', request: 'named' });

    h0 = hanging.length;
    await page.inMain(`c.loadURL(${JSON.stringify(`${S()}/slow-signin`)}).catch(() => {})`);
    await waitSlow(`${S()}/slow-signin`, h0);
    from = hits.length;
    await page.inMain('c.navigationHistory.goBack()');
    await page.settled(`${S()}/link`);
    expect(sent(from)).toEqual(['GET signin.example/link named']);
    await page.inMain(`c.loadURL(${JSON.stringify(`${A()}/page`)}).catch(() => {})`);
    await page.settled(`${A()}/page`);
    h0 = hanging.length;
    await page.inMain(`c.loadURL(${JSON.stringify(`${S()}/slow-back`)}).catch(() => {})`);
    await waitSlow(`${S()}/slow-back`, h0);
    from = hits.length;
    await page.inMain('c.navigationHistory.goBack()');
    await page.settled(`${A()}/page`);
    expect(sent(from)).toEqual(['GET app.example/page named']);
    expect(await page.agents()).toEqual({ page: 'plain', request: 'plain' });
  } finally {
    await app.close();
  }
});
