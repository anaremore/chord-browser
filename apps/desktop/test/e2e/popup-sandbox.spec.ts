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
import { isShell, launch, pageWhere } from './a11y-kit';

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
  app.evaluate(
    async ({ webContents }, [u, f, c]) => {
      const page = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u)!;
      const target = f === null ? page.mainFrame : page.mainFrame.framesInSubtree.find((x) => x.url.endsWith(f))!;
      await target.executeJavaScript(c, true);
    },
    [url, frame, code] as const,
  );

/** The tab page at `url`: Chromium's answer to the probe, and whether it has an opener; null while there's none. */
const probe = (app: ElectronApplication, url: string) =>
  app.evaluate(async ({ webContents }, u) => {
    const page = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u && !w.isLoading());
    if (!page) return null;
    const [domain, opener] = (await page.executeJavaScriptInIsolatedWorld(998, [
      { code: `[(() => { try { document.domain = ''; return 'no throw'; } catch (e) { return String(e && e.message); } })(), window.opener !== null]` },
    ])) as [string, boolean];
    return { domain, opener };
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
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)?.mainFrame.framesInSubtree.length ?? 0, opener)).toBe(6);

    // [frame, how it opens, sandboxed, window.opener]
    const rows: [string, string, boolean, boolean][] = [
      ['opaque', 'a target=_blank link', true, false],
      ['opaque-open', 'window.open', true, true],
      ['same-origin', 'a target=_blank link', true, false],
      ['escape', 'a target=_blank link', false, false],
      ['plain', 'a target=_blank link', false, false],
    ];
    for (const [name, how, sandboxed, hasOpener] of rows) {
      await clickIn(app, opener, `/inner/${name}`, `document.getElementById('go').click()`);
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

test('a sandboxed frame’s tab with allow-same-origin gets no password agent; an unsandboxed frame’s does (#598, on #585)', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/opener`, CHORD_E2E_HOOKS: '1' }, { profile });
  try {
    const opener = `${origin}/opener`;
    await pageWhere(app, (u) => u === opener);
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)?.mainFrame.framesInSubtree.length ?? 0, opener)).toBe(6);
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
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});
