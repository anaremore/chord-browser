/**
 * #598: a tab opened from a sandboxed frame, or from a page sandboxed by its CSP header, keeps that sandbox, as in Chrome:
 * Chord makes the popup Chromium made into the tab, rather than a fresh page loading its address. A frame with
 * `allow-popups-to-escape-sandbox` lets it out, as in Chrome. Each tab's page is asked with #68's probe (the top realm's
 * `document.domain` setter, refused either way): Chromium's message says whether it's sandboxed.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { isShell, launch, pageWhere, runAction } from './a11y-kit';

const SANDBOXED = "Failed to set the 'domain' property on 'Document': Assignment is forbidden for sandboxed iframes.";
const CLEAN = "Failed to set the 'domain' property on 'Document': '' is an empty domain.";

/** Each frame of the opener page: its `sandbox` attribute (null: none), and how it opens `/landed?<name>`. */
const FRAMES: Record<string, { sandbox: string | null; how: 'link' | 'open' }> = {
  opaque: { sandbox: 'allow-scripts allow-popups', how: 'link' },
  'opaque-open': { sandbox: 'allow-scripts allow-popups', how: 'open' },
  'same-origin': { sandbox: 'allow-scripts allow-popups allow-same-origin', how: 'link' },
  escape: { sandbox: 'allow-scripts allow-popups allow-popups-to-escape-sandbox', how: 'link' },
  plain: { sandbox: null, how: 'link' },
};
const opens = (name: string, how: 'link' | 'open') =>
  how === 'link' ? `<a id="go" href="/landed?${name}" target="_blank">Go</a>` : `<button id="go" onclick="window.open('/landed?${name}')">Go</button>`;
const LANDED =
  '<!doctype html><title>Landed</title><style>body{margin:0}</style><form><input id="u" autocomplete="username" style="width:300px;height:40px"><input id="p" type="password" style="width:300px;height:40px"></form>';

let server: Server;
let flakyServed = false;
let origin = '';
const hits: string[] = [];
test.beforeAll(async () => {
  server = createServer((req, res) => {
    const u = req.url ?? '/';
    hits.push(`${req.method} ${u}`);
    const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
    let body: string | null = null;
    if (u === '/opener') body = `<!doctype html><title>Opener</title>${Object.entries(FRAMES).map(([name, f]) => `<iframe name="${name}" ${f.sandbox === null ? '' : `sandbox="${f.sandbox}"`} src="/inner/${name}"></iframe>`).join('')}`;
    else if (u.startsWith('/inner/')) {
      const name = u.slice('/inner/'.length);
      body = `<!doctype html>${opens(name, FRAMES[name]!.how)}`;
    } else if (u === '/csp-top') {
      headers['content-security-policy'] = 'sandbox allow-scripts allow-popups';
      body = `<!doctype html><title>Sandboxed page</title>${opens('csp-top', 'link')}`;
    } else if (u === '/posts') {
      body = '<!doctype html><title>Posts</title><form id="f" method="post" action="/landed?posted" target="_blank"><input name="q" value="1"></form>';
    } else if (u.startsWith('/delay?')) {
      // #605 r2's B1: an image that holds the page's load event this long after its commit.
      const ms = Number(u.slice('/delay?'.length));
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'image/gif', 'cache-control': 'no-store' });
        res.end(Buffer.from('R0lGODlhAQABAAAAACw=', 'base64'));
      }, ms);
      return;
    } else if (u.startsWith('/slow?')) {
      body = `<!doctype html><title>Slow</title><p>slow</p><img src="/delay?${u.slice('/slow?'.length)}">`;
    } else if (u === '/hang') {
      // #609 r3: a page that hasn't come yet (its tab pending), till the test is long done.
      setTimeout(() => {
        res.writeHead(204);
        res.end();
      }, 30_000);
      return;
    } else if (u === '/slow-opener') {
      body =
        '<!doctype html><title>Slow opener</title>' +
        '<iframe name="plain" src="/inner-slow"></iframe>' +
        '<iframe name="boxed" sandbox="allow-scripts allow-popups" src="/inner-slow"></iframe>';
    } else if (u === '/inner-slow') {
      body = '<!doctype html><button id="three" onclick="window.open(\'/slow?3000\')">3</button><button id="ten" onclick="window.open(\'/slow?10000\')">10</button><button id="boxed" onclick="window.open(\'/slow?3001\')">boxed</button>';
    } else if (u === '/dead-opener') {
      // #609 r2, BL-1: a sandboxed frame's link to an address nothing answers (Chromium's error page comes instead).
      body = '<!doctype html><title>Dead</title><iframe sandbox="allow-scripts allow-popups" src="/inner-dead"></iframe>';
    } else if (u === '/via-top') {
      // #626 r1 (Opus's S): a sandboxed allow-same-origin frame opening through the top's window and through a function of
      // the top's. Pinned: the popup gets the top's flags (clean), and its first navigation names the top.
      body =
        '<!doctype html><title>Via top</title><script>window.openIt = (u) => window.open(u)</script>' +
        '<iframe name="so" sandbox="allow-scripts allow-popups allow-same-origin" src="/via-top-inner"></iframe>';
    } else if (u === '/via-top-inner') {
      body = '<!doctype html><p>inner</p>';
    } else if (u === '/opens-csp') {
      // #626 r1 (Fable's S): a clean top's link to a page that sandboxes itself (its own CSP header).
      body = '<!doctype html><title>Opens CSP</title><a id="go" href="/csp-self" target="_blank">CSP</a>';
    } else if (u === '/csp-self') {
      headers['content-security-policy'] = 'sandbox allow-scripts';
      body = '<!doctype html><title>Self-sandboxed</title><p>self</p>';
    } else if (u === '/xframe-host') {
      // #632 r1 (S2): a button in a frame of another site (its own process), as a "Sign in with Google" or payment one.
      const port = (server.address() as AddressInfo).port;
      body = `<!doctype html><title>Xframe</title><iframe name="x" src="http://localhost:${port}/xframe-button" style="width:300px;height:100px"></iframe>`;
    } else if (u === '/xframe-button') {
      body = '<!doctype html><button id="b" style="width:200px;height:60px" onclick="window.open(\'/landed?x\' + (window.n = (window.n || 0) + 1))">Sign in</button>';
    } else if (u === '/flood') {
      // #621: a page that opens windows on its own, and a link you can click.
      body = '<!doctype html><title>Flood</title><a id="go" href="/landed?clicked" target="_blank" style="display:block;padding:20px">Go</a>';
    } else if (u === '/plain-dead') {
      // #625: a clean top's own link to an address nothing answers (Chromium's error page comes instead).
      body = '<!doctype html><title>Plain dead</title><a id="go" href="http://127.0.0.1:1/dead" target="_blank">Dead</a>';
    } else if (u === '/inner-dead') {
      body = '<!doctype html><a id="go" href="http://127.0.0.1:1/dead" target="_blank">Dead</a>';
    } else if (u === '/csp-opener') {
      body = '<!doctype html><title>CSP opener</title><a id="go" href="/csp-strict" target="_blank">Strict</a>';
    } else if (u === '/csp-strict') {
      // #609 r1, B1: a page whose policy reports any inline script, or anything it blocks.
      headers['content-security-policy'] = "script-src 'none'; style-src 'self'; report-uri /csp-report";
      body = '<!doctype html><title>Strict</title><p>strict</p>';
    } else if (u === '/csp-report') {
      res.writeHead(204);
      return void res.end();
    } else if (u === '/flaky-opener') {
      body = '<!doctype html><title>Flaky</title><iframe sandbox="allow-scripts allow-popups" src="/inner-flaky"></iframe>';
    } else if (u === '/inner-flaky') {
      body = '<!doctype html><a id="go" href="/flaky" target="_blank">Go</a> <a id="dl" href="/file.bin" target="_blank">File</a>';
    } else if (u === '/flaky') {
      // #605 r1, Opus's SF3: nothing the first time (its popup never commits), a page with a script after.
      if (!flakyServed) {
        flakyServed = true;
        res.writeHead(204);
        return void res.end();
      }
      body = '<!doctype html><title>Flaky page</title><script>document.title = "scripts ran"</script>';
    } else if (u === '/plain-opener') {
      body = '<!doctype html><title>Plain</title><a id="file" href="/file.bin" target="_blank">File</a>';
    } else if (u === '/file.bin') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="file.bin"', 'cache-control': 'no-store' });
      return void res.end(Buffer.alloc(1024, 7));
    } else if (u.startsWith('/landed')) body = LANDED;
    res.writeHead(body === null ? 404 : 200, headers);
    res.end(body ?? 'not found');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => server.close());

type Api = { chord: { state: { snapshot(): Promise<{ windowId: string; state: { nodes: Record<string, Record<string, { id: string; kind: string; url?: string }>> } }>; dispatch(c: unknown): Promise<void> } } };

/** In the page at `url` (its frame whose address ends with `frame`, or its top), runs `code` with a user gesture, as a click. */
const clickIn = (app: ElectronApplication, url: string, frame: string | null, code: string) =>
  // Once the page and its frame are there (a frame loads after its page; a page between documents has none).
  expect(async () => {
    const done = await app.evaluate(
      async ({ webContents }, [u, f, c]) => {
        const page = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u && !w.isLoading());
        const target = !page ? undefined : f === null ? page.mainFrame : page.mainFrame.framesInSubtree.find((x) => x.url.endsWith(f));
        if (!target) return false;
        await target.executeJavaScript(c, true);
        return true;
      },
      [url, frame, code] as const,
    );
    expect(done).toBe(true);
  }).toPass({ timeout: 15_000 });

/** How many frames the page at `url` has (0 while there's none, or it's between documents). */
const framesOf = (app: ElectronApplication, url: string) =>
  app.evaluate(({ webContents }, u) => {
    try {
      return webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u)?.mainFrame.framesInSubtree.length ?? 0;
    } catch {
      return 0;
    }
  }, url);

/** The tab page at `url`: Chromium's answer to the probe, and whether it has an opener; null while there's none (or it's between documents). */
const probe = (app: ElectronApplication, url: string) =>
  app.evaluate(async ({ webContents }, u) => {
    const page = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u && !w.isLoading());
    if (!page) return null;
    // A page between documents (its frame swapped as it navigates) answers nothing yet: asked again.
    const answer = (await page
      .executeJavaScriptInIsolatedWorld(998, [{ code: `[(() => { try { document.domain = ''; return 'no throw'; } catch (e) { return String(e && e.message); } })(), window.opener !== null]` }])
      .catch(() => null)) as [string, boolean] | null;
    if (!answer) return null;
    const [domain, opener] = answer;
    return { domain, opener };
  }, url);

/** Chromium's answer from every page at `url` (each that's loaded), for a tab made again and its copies (#601 PR 2). */
const answersAt = (app: ElectronApplication, url: string) =>
  app.evaluate(async ({ webContents }, u) => {
    const pages = webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.getURL() === u && !w.isLoading());
    return Promise.all(pages.map((p) => p.executeJavaScriptInIsolatedWorld(998, [{ code: `(() => { try { document.domain = ''; return 'no throw'; } catch (e) { return String(e && e.message); } })()` }]).catch(() => null)));
  }, url);

const tabUrls = (app: ElectronApplication) =>
  pageWhere(app, isShell).then((shell) =>
    shell.evaluate(async () => {
      const { state } = await (window as unknown as Api).chord.state.snapshot();
      return Object.values(state.nodes).flatMap((b) => Object.values(b)).filter((n) => n.kind === 'tab').map((n) => n.url ?? '');
    }),
  );

test('a tab opened from a sandboxed frame or page keeps its sandbox; one that may escape, or from an unsandboxed frame, doesn’t (#598)', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/opener`, CHORD_E2E_HOOKS: '1' }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const opener = `${origin}/opener`;
    await pageWhere(app, (u) => u === opener);
    await expect.poll(() => framesOf(app, opener)).toBe(6);

    // [frame, how it opens, sandboxed, window.opener]
    const rows: [string, string, boolean, boolean][] = [
      ['opaque', 'a target=_blank link', true, false],
      ['opaque-open', 'window.open', true, true],
      ['same-origin', 'a target=_blank link', true, false],
      ['escape', 'a target=_blank link', false, false],
      ['plain', 'a target=_blank link', false, false],
    ];
    const page = await pageWhere(app, (u) => u === opener);
    for (const [name, how, sandboxed, hasOpener] of rows) {
      // Your click (#621: five popups a page opens on its own would be capped): the opener in front first.
      await shell.evaluate(async (u) => {
        const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
        const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
        await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
      }, opener);
      await page.frameLocator(`iframe[name="${name}"]`).locator('#go').click();
      await expect.poll(() => probe(app, `${origin}/landed?${name}`), { message: `${name}: ${how}` }).toEqual({ domain: sandboxed ? SANDBOXED : CLEAN, opener: hasOpener });
    }
    // Each is a tab, not a window.
    expect((await tabUrls(app)).filter((u) => u.includes('/landed?')).sort()).toEqual(rows.map(([name]) => `${origin}/landed?${name}`).sort());

    // A page sandboxed by its CSP header (#512): its link's tab is sandboxed too.
    await shell.evaluate(async (url) => {
      const { windowId } = await (window as unknown as Api).chord.state.snapshot();
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.open', windowId, url });
    }, `${origin}/csp-top`);
    await pageWhere(app, (u) => u === `${origin}/csp-top`);
    await clickIn(app, `${origin}/csp-top`, null, `document.getElementById('go').click()`);
    await expect.poll(() => probe(app, `${origin}/landed?csp-top`)).toEqual({ domain: SANDBOXED, opener: false });

    // Reloaded, it stays sandboxed (the flags are its browsing context's).
    await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.reload(), `${origin}/landed?same-origin`);
    await expect.poll(() => probe(app, `${origin}/landed?same-origin`)).toEqual({ domain: SANDBOXED, opener: false });

    // The opener's tab closed: the tabs it opened stay, sandboxed (they outlive it).
    await shell.evaluate(async (url) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === url)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.close', windowId, nodeId: id });
    }, opener);
    await expect.poll(async () => (await tabUrls(app)).includes(opener)).toBe(false);
    await new Promise((done) => setTimeout(done, 500));
    expect(await probe(app, `${origin}/landed?opaque`)).toEqual({ domain: SANDBOXED, opener: false });
    expect(await probe(app, `${origin}/landed?plain`)).toEqual({ domain: CLEAN, opener: false });
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** The tab nodes' addresses, by what they are now. */
const tabNodes = (app: ElectronApplication) =>
  pageWhere(app, isShell).then((shell) =>
    shell.evaluate(async () => {
      const { state } = await (window as unknown as Api).chord.state.snapshot();
      return Object.values(state.nodes).flatMap((b) => Object.values(b)).filter((n) => n.kind === 'tab') as { id: string; url?: string }[];
    }),
  );

test('a tab its opener can still reach shows about:blank till its page commits: open, stop, document.write never wears the address asked for (#598)', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/plain-opener` }, { profile });
  try {
    await pageWhere(app, (u) => u === `${origin}/plain-opener`);
    hits.length = 0;
    await clickIn(app, `${origin}/plain-opener`, null, `(() => { const w = window.open('/landed?bank'); w.stop(); w.document.write('<title>Your bank</title><p>Sign in</p>'); })()`);
    await expect.poll(async () => (await tabNodes(app)).length).toBe(2);
    await new Promise((done) => setTimeout(done, 1000));
    const urls = (await tabNodes(app)).map((n) => n.url);
    expect(urls).not.toContain(`${origin}/landed?bank`);
    expect(urls).toContain('about:blank');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#601: relaunched, a sandboxed popup’s tab never gets a fresh page: it’s made again sandboxed (PR 2), never the frame; a clean popup’s tab loads as ever', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const opener = `${origin}/opener`;
  let app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    await pageWhere(app, (u) => u === opener);
    await expect.poll(() => framesOf(app, opener)).toBe(6);
    // A clean one first, behind; then the sandboxed one, on screen.
    await clickIn(app, opener, '/inner/plain', `document.getElementById('go').click()`);
    await expect.poll(() => probe(app, `${origin}/landed?plain`)).toEqual({ domain: CLEAN, opener: false });
    const shell = await pageWhere(app, isShell);
    await shell.evaluate(async (u) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
    }, opener);
    await clickIn(app, opener, '/inner/opaque', `document.getElementById('go').click()`);
    await expect.poll(() => probe(app, `${origin}/landed?opaque`)).toEqual({ domain: SANDBOXED, opener: false });
    // Its mark, in the store (and chord.db): marked once its page answered.
    type Marked = { url?: string; sandbox?: { state: string } };
    const marks = async () =>
      (await pageWhere(app, isShell)).evaluate(async () => {
        const { state } = await (window as unknown as Api).chord.state.snapshot();
        return Object.values(state.nodes).flatMap((b) => Object.values(b) as Marked[]).filter((n) => n.url?.includes('/landed?')).map((n) => [n.url, n.sandbox?.state ?? null]);
      });
    await expect.poll(marks).toEqual(expect.arrayContaining([[`${origin}/landed?opaque`, 'marked'], [`${origin}/landed?plain`, null]]));
  } finally {
    await app.close();
  }
  hits.length = 0;
  app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    // The sandboxed one, on screen as before: its page made again, sandboxed, with no opener (PR 2); never the frame.
    await expect.poll(() => probe(app, `${origin}/landed?opaque`), { timeout: 15_000 }).toEqual({ domain: SANDBOXED, opener: false });
    await expect(shell.locator('[data-sandbox-blocked]')).toHaveCount(0);
    // The clean one loads when shown.
    await shell.evaluate(async (u) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
    }, `${origin}/landed?plain`);
    await expect.poll(() => probe(app, `${origin}/landed?plain`)).toEqual({ domain: CLEAN, opener: false });
    // Back on the sandboxed one: still its sandboxed page, asked for once since the relaunch.
    await shell.evaluate(async (u) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
    }, `${origin}/landed?opaque`);
    expect(await answersAt(app, `${origin}/landed?opaque`)).toEqual([SANDBOXED]);
    expect(hits.filter((h) => h.includes('/landed?opaque'))).toEqual(['GET /landed?opaque']);
    expect(hits.filter((h) => h.includes('/landed?plain'))).toEqual(['GET /landed?plain']);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('a sandboxed tab’s own window.open, a crash’s reload, and idle: still sandboxed, and it never sleeps; an unsandboxed one does (#598)', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/opener`, CHORD_IDLE_CHECK_MS: '500', CHORD_SLEEP_AFTER_MS: '4000' }, { profile });
  try {
    const opener = `${origin}/opener`;
    const shell = await pageWhere(app, isShell);
    /** The tab at `url` on screen (a sleeping one wakes). */
    const show = (url: string) =>
      shell.evaluate(async (u) => {
        const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
        const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
        await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
      }, url);
    await pageWhere(app, (u) => u === opener);
    await expect.poll(() => framesOf(app, opener)).toBe(6);
    await clickIn(app, opener, '/inner/opaque-open', `document.getElementById('go').click()`);
    await expect.poll(() => probe(app, `${origin}/landed?opaque-open`)).toEqual({ domain: SANDBOXED, opener: true });
    // An unsandboxed frame's tab, to sleep beside them.
    await show(opener);
    await clickIn(app, opener, '/inner/plain', `document.getElementById('go').click()`);
    await expect.poll(() => probe(app, `${origin}/landed?plain`)).toEqual({ domain: CLEAN, opener: false });
    // The sandboxed tab's own window.open: through openFrom again, and the new tab is sandboxed too.
    await show(`${origin}/landed?opaque-open`);
    await clickIn(app, `${origin}/landed?opaque-open`, null, `void window.open('/landed?second')`);
    await expect.poll(() => probe(app, `${origin}/landed?second`)).toEqual({ domain: SANDBOXED, opener: true });
    // A crash: reloaded by itself, still sandboxed.
    await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.forcefullyCrashRenderer(), `${origin}/landed?second`);
    await expect.poll(() => probe(app, `${origin}/landed?second`), { timeout: 20_000 }).toEqual({ domain: SANDBOXED, opener: true });
    // The opener on screen, the three others hidden: past the sleep time, the unsandboxed one sleeps; the sandboxed
    // ones never do.
    await show(opener);
    await expect.poll(() => probe(app, `${origin}/landed?plain`), { timeout: 20_000 }).toBeNull();
    await new Promise((done) => setTimeout(done, 2000));
    // Awake and sandboxed (their openers may have slept and woken as new pages, which ends `window.opener`).
    expect((await probe(app, `${origin}/landed?opaque-open`))?.domain).toBe(SANDBOXED);
    expect((await probe(app, `${origin}/landed?second`))?.domain).toBe(SANDBOXED);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

for (const [what, link, path] of [
  ['a 204', 'go', '/flaky'],
  // Fable's S1: a download the sandbox blocks (no allow-downloads) never commits either.
  ['a download its sandbox blocks', 'dl', '/file.bin'],
] as const) {
test(`a sandboxed frame’s tab whose first answer never commits (${what}) never sleeps, so it never wakes unsandboxed (#605 r1, SF3)`, async () => {
  test.setTimeout(60_000);
  flakyServed = false;
  hits.length = 0;
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/flaky-opener`, CHORD_IDLE_CHECK_MS: '500', CHORD_SLEEP_AFTER_MS: '2000' }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const opener = `${origin}/flaky-opener`;
    await pageWhere(app, (u) => u === opener);
    await clickIn(app, opener, '/inner-flaky', `document.getElementById('${link}').click()`);
    await expect.poll(() => hits.some((h) => h.endsWith(path))).toBe(true);
    // Its tab, behind the opener now, past the sleep time: still awake.
    const node = async () => (await tabNodes(app)).find((n) => n.url === `${origin}${path}`)?.id;
    await expect.poll(node).toBeDefined();
    const id = (await node())!;
    await shell.evaluate(async (u) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const opened = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: opened });
    }, opener);
    await new Promise((done) => setTimeout(done, 5000));
    const awake = () => shell.evaluate(async (nodeId) => Boolean(((await (window as unknown as Api).chord.state.snapshot()).state as unknown as { live: Record<string, unknown> }).live[nodeId]), id);
    expect(await awake()).toBe(true);
    // On screen again: nothing unsandboxed loads there.
    await shell.evaluate(async (nodeId) => {
      const { windowId } = await (window as unknown as Api).chord.state.snapshot();
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId });
    }, id);
    await new Promise((done) => setTimeout(done, 1500));
    expect((await probe(app, `${origin}${path}`))?.domain).not.toBe(CLEAN);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});
}

test('a sandboxed frame’s popup whose load fails (an address nothing answers): Chromium’s error page isn’t its page, so it stays pending and never sleeps (#609 r2, Fable’s BL-1)', async () => {
  test.setTimeout(60_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/dead-opener`, CHORD_IDLE_CHECK_MS: '500', CHORD_SLEEP_AFTER_MS: '2000' }, { profile });
  try {
    const opener = `${origin}/dead-opener`;
    const shell = await pageWhere(app, isShell);
    await pageWhere(app, (u) => u === opener);
    await clickIn(app, opener, '/inner-dead', `document.getElementById('go').click()`);
    const dead = 'http://127.0.0.1:1/dead';
    await expect.poll(async () => (await tabNodes(app)).some((n) => n.url === dead)).toBe(true);
    const page = () => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getURL() === u), dead);
    await expect.poll(page).toBe(true);
    // Behind the opener, past the sleep time: still awake (pending), so never a fresh page.
    await shell.evaluate(async (u) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
    }, opener);
    await new Promise((done) => setTimeout(done, 6000));
    expect(await page()).toBe(true);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('a tab whose page is closed by script (its opener’s w.close(), its own window.close()), popup or typed: the tab closes, never left on a page that’s gone (#605 r1, Fable’s S4)', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/plain-opener` }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const top = `${origin}/plain-opener`;
    await pageWhere(app, (u) => u === top);
    const urls = async () => (await tabNodes(app)).map((n) => n.url);
    // Its opener closes it.
    await clickIn(app, top, null, `window.w = window.open('/landed?closed-by-opener')`);
    await expect.poll(urls).toContain(`${origin}/landed?closed-by-opener`);
    await expect.poll(() => probe(app, `${origin}/landed?closed-by-opener`)).not.toBeNull();
    await shell.evaluate(async (u) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
    }, top);
    await clickIn(app, top, null, `window.w.close()`);
    await expect.poll(urls).not.toContain(`${origin}/landed?closed-by-opener`);
    // It closes itself.
    await clickIn(app, top, null, `void window.open('/landed?closes-itself')`);
    await expect.poll(() => probe(app, `${origin}/landed?closes-itself`)).not.toBeNull();
    await clickIn(app, `${origin}/landed?closes-itself`, null, `window.close()`);
    await expect.poll(urls).not.toContain(`${origin}/landed?closes-itself`);
    // A tab you opened yourself whose page calls window.close(): Chromium closes the page; the tab goes with it.
    await shell.evaluate(async (url) => {
      const { windowId } = await (window as unknown as Api).chord.state.snapshot();
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.open', windowId, url });
    }, `${origin}/landed?typed`);
    await expect.poll(() => probe(app, `${origin}/landed?typed`)).not.toBeNull();
    await clickIn(app, `${origin}/landed?typed`, null, `window.close()`);
    // Electron lets a tab's page close itself (Fable's probe G): its page goes, and the tab with it.
    await expect.poll(() => app.evaluate(({ webContents }, u) => !webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getURL() === u), `${origin}/landed?typed`)).toBe(true);
    await expect.poll(urls).not.toContain(`${origin}/landed?typed`);
    expect(await urls()).toContain(top);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('a slow page (its load 3 s or 10 s after its commit) from an unsandboxed frame ends clean and sleeps; a slow one from a sandboxed frame ends marked and never does (#605 r2, Fable’s B1)', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/slow-opener`, CHORD_IDLE_CHECK_MS: '500', CHORD_SLEEP_AFTER_MS: '2000' }, { profile });
  try {
    const opener = `${origin}/slow-opener`;
    const shell = await pageWhere(app, isShell);
    await pageWhere(app, (u) => u === opener);
    const show = (url: string) =>
      shell.evaluate(async (u) => {
        const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
        const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
        await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
      }, url);
    // The frames are by name: the unsandboxed one opens two slow pages, the sandboxed one a third.
    const inFrame = (name: string, code: string) =>
      expect(async () => {
        const done = await app.evaluate(
          async ({ webContents }, [u, n, c]) => {
            const page = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u && !w.isLoading());
            const frame = page?.mainFrame.frames.find((f) => f.name === n);
            if (!frame) return false;
            await frame.executeJavaScript(c, true);
            return true;
          },
          [opener, name, code] as const,
        );
        expect(done).toBe(true);
      }).toPass({ timeout: 15_000 });
    for (const [frame, button] of [['plain', 'three'], ['plain', 'ten'], ['boxed', 'boxed']] as const) {
      await show(opener);
      await inFrame(frame, `document.getElementById('${button}').click()`);
    }
    // All three are tabs, their pages there (still loading).
    const slow = [`${origin}/slow?3000`, `${origin}/slow?10000`, `${origin}/slow?3001`];
    const page = (url: string) => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getURL() === u), url);
    await expect.poll(async () => (await tabNodes(app)).filter((n) => slow.includes(n.url ?? '')).length).toBe(3);
    for (const url of slow) await expect.poll(() => page(url)).toBe(true);
    await show(opener);
    // Past the slow loads, the probe's look, and the sleep time: the two clean ones sleep (their tab stays, their page
    // goes); the sandboxed one never does.
    const asleep = async (url: string) => (await tabNodes(app)).some((n) => n.url === url) && !(await page(url));
    await expect.poll(() => asleep(`${origin}/slow?3000`), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => asleep(`${origin}/slow?10000`), { timeout: 40_000 }).toBe(true);
    expect(await page(`${origin}/slow?3001`)).toBe(true);
    expect((await probe(app, `${origin}/slow?3001`))?.domain).toBe(SANDBOXED);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#609 r2, BL-1: a sandboxed frame’s popup to an address nothing answers, then moved by its opener to a real page: still sandboxed; relaunched, made again sandboxed (#601 PR 2)', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const opener = `${origin}/dead-opener`;
  const revived = `${origin}/landed?revived`;
  let app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    await pageWhere(app, (u) => u === opener);
    // window.open from the sandboxed frame (it keeps its handle), to a dead address: Chromium's error page.
    await clickIn(app, opener, '/inner-dead', `window.w = window.open('http://127.0.0.1:1/dead')`);
    await new Promise((done) => setTimeout(done, 2000));
    // Then the frame moves it to a real page.
    await clickIn(app, opener, '/inner-dead', `window.w.location = ${JSON.stringify(revived)}`);
    await expect.poll(() => probe(app, revived)).toEqual({ domain: SANDBOXED, opener: true });
    const markOf = () =>
      pageWhere(app, isShell).then((shell) =>
        shell.evaluate(async (u) => {
          const { state } = await (window as unknown as Api).chord.state.snapshot();
          const node = Object.values(state.nodes).flatMap((b) => Object.values(b) as { url?: string; sandbox?: { state: string } }[]).find((n) => n.url === u);
          return node ? (node.sandbox?.state ?? 'none') : 'gone';
        }, revived),
      );
    await expect.poll(markOf).toBe('marked');
    // On screen at quit.
    const shell = await pageWhere(app, isShell);
    await shell.evaluate(async (u) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
    }, revived);
  } finally {
    await app.close();
  }
  hits.length = 0;
  app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    await expect.poll(() => probe(app, revived), { timeout: 15_000 }).toEqual({ domain: SANDBOXED, opener: false });
    await expect(shell.locator('[data-sandbox-blocked]')).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#609 r1, B1: a clean popup’s tab on a strict-CSP page: Chord’s look sends the site no report', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/csp-opener` }, { profile });
  try {
    await pageWhere(app, (u) => u === `${origin}/csp-opener`);
    hits.length = 0;
    await clickIn(app, `${origin}/csp-opener`, null, `document.getElementById('go').click()`);
    await expect.poll(() => probe(app, `${origin}/csp-strict`)).toEqual({ domain: CLEAN, opener: false });
    await new Promise((done) => setTimeout(done, 1500));
    expect(hits.filter((h) => h.includes('/csp-report'))).toEqual([]);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#609 r1, SF-4: a popup’s tab still loading at quit: answered at its start, so it comes back as its page; one whose page never came is made again with the strictest policy (#601 PR 2)', async () => {
  test.setTimeout(90_000);
  flakyServed = false;
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const opener = `${origin}/slow-opener`;
  let app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    await pageWhere(app, (u) => u === opener);
    // A slow page (its load 20 s off) from an unsandboxed frame: answered clean at its start, though still loading.
    await expect(async () => {
      const done = await app.evaluate(
        async ({ webContents }, [u]) => {
          const page = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u && !w.isLoading());
          const frame = page?.mainFrame.frames.find((f) => f.name === 'plain');
          if (!frame) return false;
          await frame.executeJavaScript(`void window.open('/slow?20000')`, true);
          return true;
        },
        [opener] as const,
      );
      expect(done).toBe(true);
    }).toPass({ timeout: 15_000 });
    type Marked = { url?: string; sandbox?: { state: string } };
    const markOf = (url: string) =>
      pageWhere(app, isShell).then((shell) =>
        shell.evaluate(async (u) => {
          const { state } = await (window as unknown as Api).chord.state.snapshot();
          const node = Object.values(state.nodes).flatMap((b) => Object.values(b) as Marked[]).find((n) => n.url === u);
          return node ? (node.sandbox?.state ?? 'none') : 'gone';
        }, url),
      );
    await expect.poll(() => markOf(`${origin}/slow?20000`), { timeout: 10_000 }).toBe('none');
    expect(await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.isLoading(), `${origin}/slow?20000`)).toBe(true);
    // And one whose page never comes (a 204), from a sandboxed frame's link (no opener, so its address shows): pending
    // at quit.
    await app.evaluate(async ({ webContents }, u) => {
      const page = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u)!;
      await page.mainFrame.frames.find((f) => f.name === 'boxed')!.executeJavaScript(`(() => { const a = document.createElement('a'); a.href = '/flaky'; a.target = '_blank'; document.body.append(a); a.click(); })()`, true);
    }, opener);
    await expect.poll(() => markOf(`${origin}/flaky`)).toBe('pending');
  } finally {
    await app.close();
  }
  app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const show = (url: string) =>
      shell.evaluate(async (u) => {
        const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
        const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
        await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
      }, url);
    // The slow one: its page, never the frame.
    await show(`${origin}/slow?20000`);
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getURL() === u), `${origin}/slow?20000`)).toBe(true);
    await expect(shell.locator('[data-sandbox-blocked]')).toHaveCount(0);
    // The pending one: made again with the strictest policy (opaque, scripts on, no forms), and marked so for good.
    await show(`${origin}/flaky`);
    await expect.poll(() => probe(app, `${origin}/flaky`), { timeout: 15_000 }).toEqual({ domain: SANDBOXED, opener: false });
    await expect(shell.locator('[data-sandbox-blocked]')).toHaveCount(0);
    const flaky = await shell.evaluate(async (u) => {
      const { state } = await (window as unknown as Api).chord.state.snapshot();
      return (Object.values(state.nodes).flatMap((b) => Object.values(b)) as { url?: string; sandbox?: unknown }[]).find((n) => n.url === u)?.sandbox;
    }, `${origin}/flaky`);
    expect(flaky).toEqual({ state: 'marked', opaque: true });
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#609 r1, #601 PR 2: a sandboxed popup’s tab: its Duplicate and its View source are marked too, and made sandboxed; held for a proxy, its sign-ins separated, or back from Chord’s own page, it’s made again sandboxed, never a fresh page', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const opener = `${origin}/opener`;
  const app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    await pageWhere(app, (u) => u === opener);
    await expect.poll(() => framesOf(app, opener)).toBe(6);
    await clickIn(app, opener, '/inner/opaque', `document.getElementById('go').click()`);
    const landed = `${origin}/landed?opaque`;
    await expect.poll(() => probe(app, landed)).toEqual({ domain: SANDBOXED, opener: false });
    type N = { id: string; kind: string; url?: string; sandbox?: { state: string } };
    const nodes = () => shell.evaluate(async () => Object.values((await (window as unknown as Api).chord.state.snapshot()).state.nodes).flatMap((b) => Object.values(b) as N[]).filter((n) => n.kind === 'tab'));
    await expect.poll(async () => (await nodes()).find((n) => n.url === landed)?.sandbox?.state).toBe('marked');
    const markedId = (await nodes()).find((n) => n.url === landed)!.id;
    const blocked = shell.locator('[data-sandbox-blocked]');
    /** Every page at the marked tab's address: sandboxed, `count` of them, and never the frame. */
    const allSandboxed = async (count: number) => {
      await expect.poll(() => answersAt(app, landed), { timeout: 15_000 }).toEqual(Array(count).fill(SANDBOXED));
      await expect(blocked).toHaveCount(0);
    };
    const show = (nodeId: string) =>
      shell.evaluate(async (id) => {
        const { windowId } = await (window as unknown as Api).chord.state.snapshot();
        await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
      }, nodeId);

    // Duplicate, from the tab's menu (main's wire, #609 r1): the copy is marked, and made sandboxed.
    await app.evaluate(({ Menu }) => {
      Menu.prototype.popup = function (this: Electron.Menu) {
        (globalThis as unknown as { lastMenu: Electron.Menu }).lastMenu = this;
      };
    });
    await shell.getByRole('tree', { name: 'Unpinned tabs' }).locator(`[data-row][data-id="${markedId}"]`).click({ button: 'right' });
    await app.evaluate(() => (globalThis as unknown as { lastMenu: Electron.Menu }).lastMenu.items.find((i) => i.label === 'Duplicate')!.click());
    await expect.poll(async () => (await nodes()).filter((n) => n.url === landed).length).toBe(2);
    // With the opener on screen: the marked tab's menu offers no Open in split (it never sits in a split); another
    // plain tab's does.
    const row = (id: string) => shell.getByRole('tree', { name: 'Unpinned tabs' }).locator(`[data-row][data-id="${id}"]`);
    /** Right-clicks a row and gives its menu's labels: the menu it pops, never the one before (it comes over IPC). */
    const menuOf = async (id: string) => {
      await app.evaluate(() => void ((globalThis as unknown as { lastMenu: Electron.Menu | null }).lastMenu = null));
      await row(id).click({ button: 'right' });
      await expect.poll(() => app.evaluate(() => (globalThis as unknown as { lastMenu: Electron.Menu | null }).lastMenu !== null)).toBe(true);
      return app.evaluate(() => (globalThis as unknown as { lastMenu: Electron.Menu }).lastMenu.items.map((i) => i.label));
    };
    const plainId = (await nodes()).find((n) => n.url === opener)!.id;
    await shell.evaluate(async (u) => {
      const { windowId } = await (window as unknown as Api).chord.state.snapshot();
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.open', windowId, url: u, background: true });
    }, `${origin}/plain-opener`);
    await expect.poll(async () => (await nodes()).some((n) => n.url === `${origin}/plain-opener`)).toBe(true);
    const otherId = (await nodes()).find((n) => n.url === `${origin}/plain-opener`)!.id;
    await show(plainId);
    expect(await menuOf(markedId)).not.toContain('Open in split');
    expect(await menuOf(otherId)).toContain('Open in split');
    // Dropped on the page to split (what a drag asks): refused, and a toast says why.
    await shell.evaluate(async ([w, a]) => {
      const { windowId } = await (window as unknown as Api).chord.state.snapshot();
      await (window as unknown as Api).chord.state.dispatch({ t: 'split.add', windowId, withId: w, nodeId: a });
    }, [plainId, markedId] as const);
    await expect(shell.getByText('This tab can’t go in a split: the site that opened it limited what it can do.')).toBeVisible();
    // One still pending (its page hasn't come): said so, as it may yet be a plain tab (#609 r3). Then closed.
    // From the sandboxed frame (#625: a clean top's own popup gets no mark at its first navigation).
    await clickIn(app, opener, '/inner/opaque', `void window.open('/hang', '_blank', 'noopener')`);
    await expect.poll(async () => (await nodes()).find((n) => n.url === `${origin}/hang`)?.sandbox?.state).toBe('pending');
    const hangId = (await nodes()).find((n) => n.url === `${origin}/hang`)!.id;
    await shell.evaluate(async ([w, a]) => {
      const { windowId } = await (window as unknown as Api).chord.state.snapshot();
      await (window as unknown as Api).chord.state.dispatch({ t: 'split.add', windowId, withId: w, nodeId: a });
    }, [plainId, hangId] as const);
    await expect(shell.getByText('This tab can’t go in a split until its page has loaded.')).toBeVisible();
    await shell.evaluate(async (id) => {
      const { windowId } = await (window as unknown as Api).chord.state.snapshot();
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.close', windowId, nodeId: id });
    }, hangId);
    await expect.poll(async () => (await nodes()).some((n) => n.url === `${origin}/hang`)).toBe(false);
    const splits = () => shell.evaluate(async () => Object.values((await (window as unknown as Api).chord.state.snapshot()).state.nodes).flatMap((b) => Object.values(b)).filter((n) => n.kind === 'split').length);
    expect(await splits()).toBe(0);
    const copy = (await nodes()).find((n) => n.url === landed && n.id !== markedId)!;
    expect(copy.sandbox?.state).toBe('marked');
    await show(copy.id);
    await allSandboxed(2);
    await shell.evaluate(async (id) => {
      const { windowId } = await (window as unknown as Api).chord.state.snapshot();
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.close', windowId, nodeId: id });
    }, copy.id);
    await allSandboxed(1);

    // View source (SF-1): the source tab is marked too, and never a fresh page.
    await show(markedId);
    await runAction(shell, 'page.viewSource');
    await expect.poll(async () => (await nodes()).find((n) => n.url === `view-source:${landed}`)?.sandbox?.state).toBe('marked');
    await expect.poll(() => answersAt(app, `view-source:${landed}`).then((a) => a.every((x) => x === SANDBOXED) || a.length === 0)).toBe(true);

    // A proxy for every chord that can't be set (Chromium refuses it): holdTabs closes the pages of the sessions it
    // holds, the marked tab's live page among them, to wait. Nothing at its address while held; once it's set back,
    // made again sandboxed.
    await show(markedId);
    await app.evaluate(({ session }) => {
      const proto = Object.getPrototypeOf(session.defaultSession) as { setProxy(config: { proxyRules?: string }): Promise<void> };
      const real = proto.setProxy;
      proto.setProxy = function (this: unknown, config: { proxyRules?: string }) {
        if (String(config?.proxyRules ?? '').includes(':9')) return Promise.reject(new Error('net::ERR_INVALID_ARGUMENT'));
        return real.call(this, config);
      };
    });
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, (u) => u.startsWith('chord://settings') || u.includes('/settings/index.html'));
    type SettingsApi = { chord: { settings: { set(patch: unknown): Promise<void> } } };
    await settings.evaluate(() => (window as unknown as SettingsApi).chord.settings.set({ proxy: { mode: 'server', server: { scheme: 'http', host: '127.0.0.1', port: 9, bypass: [] }, pac: null } }));
    // Its page closed by the hold.
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getURL() === u), landed)).toBe(false);
    await show(markedId);
    await shell.waitForTimeout(1000);
    expect(await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getURL() === u), landed)).toBe(false);
    await settings.evaluate(() => (window as unknown as SettingsApi).chord.settings.set({ proxy: { mode: 'system', server: null, pac: null } }));
    await show(markedId);
    await allSandboxed(1);

    // Its chord's sign-ins separated (its pages made again in other sign-ins): made again there, sandboxed.
    await show(markedId);
    await runAction(shell, 'chord.separateSignIns');
    await expect(shell.getByRole('img', { name: 'Keeps its own sign-ins' })).toBeVisible();
    await allSandboxed(1);

    // Chord's own page shows in it (N2); back on the web, made again sandboxed.
    await shell.evaluate(async (id) => (window as unknown as Api).chord.state.dispatch({ t: 'tab.navigate', nodeId: id, url: 'chord://archive/' }), markedId);
    // Its page is Chord's archive, there in the tab.
    await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && /archive/.test(w.getURL())))).toBe(true);
    await expect(blocked).toHaveCount(0);
    await shell.evaluate(async ([id, u]) => (window as unknown as Api).chord.state.dispatch({ t: 'tab.navigate', nodeId: id, url: u }), [markedId, landed] as const);
    await allSandboxed(1);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('behaviour only, the same either way (#605 r1, Fable’s N4): a link to a download in a new tab gives the download, and a tab at its address beside the page', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const downloads = mkdtempSync(join(tmpdir(), 'chord-downloads-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/plain-opener`, CHORD_DOWNLOADS_DIR: downloads }, { profile });
  try {
    await pageWhere(app, (u) => u === `${origin}/plain-opener`);
    hits.length = 0;
    await clickIn(app, `${origin}/plain-opener`, null, `document.getElementById('file').click()`);
    await expect.poll(() => hits.filter((h) => h.includes('/file.bin')).length).toBe(1);
    await new Promise((done) => setTimeout(done, 2000));
    // What the fresh tab of before left too (checked on the old path): its tab, at the file's address.
    expect((await tabNodes(app)).map((n) => n.url).sort()).toEqual([`${origin}/file.bin`, `${origin}/plain-opener`]);
    expect(hits.filter((h) => h.includes('/file.bin'))).toEqual(['GET /file.bin']);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    rmSync(downloads, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('a sandboxed frame’s tab with allow-same-origin gets no password agent; an unsandboxed frame’s does (#598, on #585)', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/opener`, CHORD_E2E_HOOKS: '1' }, { profile });
  try {
    const opener = `${origin}/opener`;
    await pageWhere(app, (u) => u === opener);
    await expect.poll(() => framesOf(app, opener)).toBe(6);
    const focusIn = async (url: string) => {
      await app.evaluate(() => (globalThis as unknown as { chordTestHooks: { clearPasswordEvents(): void } }).chordTestHooks.clearPasswordEvents());
      await app.evaluate(async ({ webContents }, u) => {
        const page = webContents.getAllWebContents().find((w) => w.getURL() === u)!;
        page.focus();
        const [x, y] = (await page.executeJavaScriptInIsolatedWorld(997, [{ code: `(() => { const r = document.querySelector('#p').getBoundingClientRect(); return [Math.round(r.x + 5), Math.round(r.y + 5)]; })()` }])) as [number, number];
        page.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        page.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      }, url);
      await new Promise((done) => setTimeout(done, 1500));
      return (await app.evaluate(() => (globalThis as unknown as { chordTestHooks: { passwordEvents(): Record<string, unknown>[] } }).chordTestHooks.passwordEvents())).map((e) => e['type']);
    };
    await clickIn(app, opener, '/inner/same-origin', `document.getElementById('go').click()`);
    await expect.poll(() => probe(app, `${origin}/landed?same-origin`)).toEqual({ domain: SANDBOXED, opener: false });
    expect(await focusIn(`${origin}/landed?same-origin`)).toEqual([]);
    // The canary: the same form, from an unsandboxed frame, is heard.
    await clickIn(app, opener, '/inner/plain', `document.getElementById('go').click()`);
    await expect.poll(() => probe(app, `${origin}/landed?plain`)).toEqual({ domain: CLEAN, opener: false });
    expect(await focusIn(`${origin}/landed?plain`)).toContain('focus');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('a form posted to a new tab sends its POST once, never a GET in its place (#598)', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/posts` }, { profile });
  try {
    await pageWhere(app, (u) => u === `${origin}/posts`);
    hits.length = 0;
    await clickIn(app, `${origin}/posts`, null, `document.getElementById('f').submit()`);
    await pageWhere(app, (u) => u === `${origin}/landed?posted`);
    await new Promise((done) => setTimeout(done, 500));
    expect(hits.filter((h) => h.includes('/landed?posted'))).toEqual(['POST /landed?posted']);
    // Reloaded: what Chord's Reload does (the toolbar's), the POST isn't sent again.
    const shell = await pageWhere(app, isShell);
    await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('nav.reload'));
    await new Promise((done) => setTimeout(done, 1500));
    expect(hits.filter((h) => h.startsWith('POST'))).toEqual(['POST /landed?posted']);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#625: a clean top’s own popup to an address nothing answers gets no mark (its first navigation is the top’s); relaunched, an ordinary tab, never the frame', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const opener = `${origin}/plain-dead`;
  const dead = 'http://127.0.0.1:1/dead';
  let app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    await pageWhere(app, (u) => u === opener);
    // clickIn waits for the page to have loaded: its top said it's clean at its document's start, before that.
    await clickIn(app, opener, null, `document.getElementById('go').click()`);
    const markOf = () =>
      pageWhere(app, isShell).then((shell) =>
        shell.evaluate(async (u) => {
          const { state } = await (window as unknown as Api).chord.state.snapshot();
          const node = Object.values(state.nodes).flatMap((b) => Object.values(b) as { url?: string; sandbox?: { state: string } }[]).find((n) => n.url === u);
          return node ? (node.sandbox?.state ?? 'none') : 'gone';
        }, dead),
      );
    await expect.poll(markOf, { timeout: 15_000 }).toBe('none');
    const shell = await pageWhere(app, isShell);
    await shell.evaluate(async (u) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
    }, dead);
  } finally {
    await app.close();
  }
  app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    // Its page, a fresh one as any tab's (Chromium's error page for an address nothing answers), never Chord's frame.
    await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && /chrome-error|127\.0\.0\.1:1/.test(w.getURL()))), { timeout: 15_000 }).toBe(true);
    await expect(shell.locator('[data-sandbox-blocked]')).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** The mark of the tab at `url` in the store: its state, 'none', or 'gone'. */
const markAt = (app: ElectronApplication, url: string) =>
  pageWhere(app, isShell).then((shell) =>
    shell.evaluate(async (u) => {
      const { state } = await (window as unknown as Api).chord.state.snapshot();
      const node = Object.values(state.nodes).flatMap((b) => Object.values(b) as { url?: string; sandbox?: { state: string } }[]).find((n) => n.url === u);
      return node ? (node.sandbox?.state ?? 'none') : 'gone';
    }, url),
  );

test('#626 r1 (pins Chromium): a sandboxed allow-same-origin frame opening through the top (top.open, or a function of the top’s) gives the top’s flags: no mark, and the popup answers clean', async () => {
  test.setTimeout(60_000);
  const opener = `${origin}/via-top`;
  const app = await launch({ CHORD_HOME_URL: opener });
  try {
    await pageWhere(app, (u) => u === opener);
    await expect.poll(() => framesOf(app, opener)).toBe(2);
    for (const [how, code] of [
      ['top.open', `top.open('/landed?via-top-open')`],
      ['a function of the top’s', `top.openIt('/landed?via-top-fn')`],
    ] as const) {
      const url = `${origin}/landed?${how === 'top.open' ? 'via-top-open' : 'via-top-fn'}`;
      await clickIn(app, opener, '/via-top-inner', code);
      await expect.poll(() => probe(app, url), { timeout: 15_000, message: how }).toMatchObject({ domain: CLEAN });
      await expect.poll(() => markAt(app, url), { timeout: 15_000, message: how }).toBe('none');
    }
  } finally {
    await app.close();
  }
});

test('#626 r1: a clean top’s popup to a page that sandboxes itself (its own CSP header): no mark, it answers sandboxed, and relaunched it sandboxes itself again', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const opener = `${origin}/opens-csp`;
  const url = `${origin}/csp-self`;
  let app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    await pageWhere(app, (u) => u === opener);
    await clickIn(app, opener, null, `document.getElementById('go').click()`);
    await expect.poll(() => probe(app, url), { timeout: 15_000 }).toMatchObject({ domain: SANDBOXED });
    await expect.poll(() => markAt(app, url), { timeout: 15_000 }).toBe('none');
    const shell = await pageWhere(app, isShell);
    await shell.evaluate(async (u) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
    }, url);
  } finally {
    await app.close();
  }
  app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    // A fresh page, as any tab's: its own header sandboxes it again.
    await expect.poll(() => probe(app, url), { timeout: 15_000 }).toMatchObject({ domain: SANDBOXED });
    await expect((await pageWhere(app, isShell)).locator('[data-sandbox-blocked]')).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#621: a page opening windows on its own gets the cap’s worth, refused past it and said once; your click still opens one', async () => {
  test.setTimeout(60_000);
  const opener = `${origin}/flood`;
  const app = await launch({ CHORD_HOME_URL: opener });
  try {
    const shell = await pageWhere(app, isShell);
    const page = await pageWhere(app, (u) => u === opener);
    // No input of yours: the page's own script, twenty in a row.
    await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(`for (let i = 0; i < 20; i++) window.open('/landed?flood' + i)`), opener);
    await expect.poll(async () => (await tabUrls(app)).filter((u) => u.includes('/landed?flood')).length).toBe(3);
    await expect(shell.getByText('Chord stopped this page from opening more tabs or windows on its own.')).toHaveCount(1);
    await page.waitForTimeout(500);
    expect((await tabUrls(app)).filter((u) => u.includes('/landed?flood'))).toHaveLength(3);
    expect(hits.filter((h) => h.includes('/landed?flood'))).toHaveLength(3);
    // Your click, right after: yours, never counted.
    await shell.evaluate(async (u) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
    }, opener);
    await page.locator('#go').click();
    await expect.poll(async () => (await tabUrls(app)).includes(`${origin}/landed?clicked`)).toBe(true);
  } finally {
    await app.close();
  }
});

test('#632 r1 (S2): your clicks on a button in a frame of another site are yours: four popups in a few seconds, none refused, nothing said', async () => {
  test.setTimeout(60_000);
  const opener = `${origin}/xframe-host`;
  const app = await launch({ CHORD_HOME_URL: opener });
  try {
    const shell = await pageWhere(app, isShell);
    const page = await pageWhere(app, (u) => u === opener);
    const port = new URL(origin).port;
    for (let i = 1; i <= 4; i++) {
      await shell.evaluate(async (u) => {
        const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
        const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
        await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
      }, opener);
      // Each popup opens in front, so the opener comes back for the next click. One made while it was still coming back
      // (60 ms after the last) reached the page but not the frame's button, and opened nothing (#677: 6 runs in 10 on main,
      // measured). The button counts the clicks it hears: a click it didn't hear is made again, so each of yours is heard
      // once, and opens once.
      const button = page.frameLocator('iframe[name="x"]').locator('#b');
      const heard = () => button.evaluate(() => (window as unknown as { n?: number }).n ?? 0);
      await expect(async () => {
        if ((await heard()) < i) await button.click();
        expect(await heard()).toBe(i);
      }).toPass({ intervals: [250, 500, 1000], timeout: 10_000 });
      await expect.poll(async () => (await tabUrls(app)).filter((u) => u.startsWith(`http://localhost:${port}/landed?x`)).length, { message: String(i) }).toBe(i);
    }
    await expect(shell.getByText('Chord stopped this page from opening more tabs or windows on its own.')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
