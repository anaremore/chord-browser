/**
 * #601 PR 2: a sandboxed popup's tab, relaunched (or duplicated), gets its page made again with its limits put back, by
 * a hidden sandboxed opener (sandbox-remake.ts): sandboxed, opaque if the original was, its own origin if it had it,
 * scripts off if the original ran none. Fail closed: a host whose frame isn't sandboxed makes nothing, and the site
 * hears not one request; Chord's frame says so, and Try again makes it once that's put right.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { isShell, launch, pageWhere } from './a11y-kit';

const SANDBOXED = "Failed to set the 'domain' property on 'Document': Assignment is forbidden for sandboxed iframes.";

/** Each frame of the opener page: its `sandbox` attribute, all of them opening `/landed?<name>` by a link. */
const FRAMES: Record<string, string> = {
  opaque: 'allow-scripts allow-popups',
  'same-origin': 'allow-scripts allow-popups allow-same-origin allow-forms',
  noscript: 'allow-popups',
};
/** The page each popup lands on: its script, if it runs, says so in the title. */
const LANDED = '<!doctype html><title>Landed</title><script>document.title = "scripts ran"</script><p>landed</p><a id="child" href="/child" target="_blank" style="display:block;width:200px;height:40px">Child</a>';
/** A page under Trusted Types (#617 r1, B): its title says whether Chord's preload finished there (its bridge's chrome.app). */
const TT = "require-trusted-types-for 'script'; report-uri /csp-report";

let server: Server;
let origin = '';
const hits: string[] = [];
test.beforeAll(async () => {
  server = createServer((req, res) => {
    const u = req.url ?? '/';
    hits.push(`${req.method} ${u}`);
    const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
    let body: string | null = null;
    if (u === '/opener') body = `<!doctype html><title>Opener</title>${Object.entries(FRAMES).map(([name, flags]) => `<iframe name="${name}" sandbox="${flags}" src="/inner/${name}"></iframe>`).join('')}`;
    else if (u.startsWith('/inner/')) body = `<!doctype html><a id="go" href="/landed?${u.slice('/inner/'.length)}" target="_blank" style="display:block;width:200px;height:40px">Go</a>`;
    else if (u.startsWith('/landed')) body = LANDED;
    else if (u.startsWith('/child')) body = '<!doctype html><title>Child</title><script>document.title = "child scripts ran"</script>';
    else if (u === '/csp-report') {
      res.writeHead(204);
      return void res.end();
    } else if (u === '/tt-opener') {
      body = '<!doctype html><title>TT opener</title><a id="go" href="/tt-page?plain" target="_blank">Plain</a><iframe name="ns" sandbox="allow-popups" src="/tt-inner"></iframe>';
    } else if (u === '/tt-inner') body = '<!doctype html><a id="go" href="/tt-page?noscript" target="_blank" style="display:block;width:200px;height:40px">Go</a>';
    else if (u.startsWith('/tt-page')) {
      headers['content-security-policy'] = TT;
      body = '<!doctype html><title>TT</title><script>document.title = "preload " + typeof (window.chrome && window.chrome.app)</script>';
    }
    res.writeHead(body === null ? 404 : 200, headers);
    res.end(body ?? 'not found');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => server.close());

type N = { id: string; kind: string; url?: string; sandbox?: { state: string; opaque?: boolean; scripts?: boolean } };
type Api = { chord: { state: { snapshot(): Promise<{ windowId: string; state: { nodes: Record<string, Record<string, N>> } }>; dispatch(c: unknown): Promise<void> } } };

const nodes = async (app: ElectronApplication) =>
  (await pageWhere(app, isShell)).evaluate(async () => Object.values((await (window as unknown as Api).chord.state.snapshot()).state.nodes).flatMap((b) => Object.values(b)).filter((n) => n.kind === 'tab'));

const show = async (app: ElectronApplication, url: string) =>
  (await pageWhere(app, isShell)).evaluate(async (u) => {
    const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
    const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
    await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
  }, url);

/** The page at `url`, as Chromium answers from a world of the test's: sandboxed or not, its origin, its title, and whether it has an opener. */
const look = (app: ElectronApplication, url: string) =>
  app.evaluate(async ({ webContents }, u) => {
    const page = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u && !w.isLoading());
    if (!page) return null;
    const answer = (await page
      .executeJavaScriptInIsolatedWorld(997, [{ code: `({ domain: (() => { try { document.domain = ''; return 'no throw'; } catch (e) { return String(e && e.message); } })(), origin: self.origin, title: document.title, opener: window.opener !== null })` }])
      .catch(() => null)) as { domain: string; origin: string; title: string; opener: boolean } | null;
    return answer;
  }, url);

/** Opens each frame's popup as you would (a click), and waits for its tab's whole mark: whether its scripts ran comes after the rest, once main has asked the page. */
async function openAll(app: ElectronApplication) {
  const opener = `${origin}/opener`;
  const page = await pageWhere(app, (u) => u === opener);
  for (const name of Object.keys(FRAMES)) {
    await page.frameLocator(`iframe[name="${name}"]`).locator('#go').click();
    await expect.poll(async () => (await nodes(app)).find((n) => n.url === `${origin}/landed?${name}`)?.sandbox, { timeout: 15_000 }).toMatchObject({ state: 'marked', scripts: name !== 'noscript' });
    await (await pageWhere(app, isShell)).evaluate(async (u) => {
      const { windowId, state } = await (window as unknown as Api).chord.state.snapshot();
      const id = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
      await (window as unknown as Api).chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: id });
    }, opener);
  }
}

test('#601 PR 2: relaunched, a sandboxed popup’s tab is made again with its limits: opaque or its own origin as the original, no scripts if it ran none; never the frame', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const opener = `${origin}/opener`;
  let app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    await openAll(app);
    // What the originals showed, read script-free: the no-scripts one's script never ran.
    const marks = Object.fromEntries((await nodes(app)).filter((n) => n.url?.includes('/landed?')).map((n) => [n.url!.split('?')[1], n.sandbox]));
    expect(marks).toEqual({
      opaque: { state: 'marked', opaque: true, scripts: true },
      'same-origin': { state: 'marked', opaque: false, scripts: true },
      noscript: { state: 'marked', opaque: true, scripts: false },
    });
    expect((await look(app, `${origin}/landed?noscript`))?.title).toBe('Landed');
  } finally {
    await app.close();
  }
  app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const want = {
      opaque: { domain: SANDBOXED, origin: 'null', title: 'scripts ran', opener: false },
      'same-origin': { domain: SANDBOXED, origin, title: 'scripts ran', opener: false },
      noscript: { domain: SANDBOXED, origin: 'null', title: 'Landed', opener: false },
    };
    for (const [name, answer] of Object.entries(want)) {
      const url = `${origin}/landed?${name}`;
      await show(app, url);
      await expect.poll(() => look(app, url), { timeout: 15_000, message: name }).toEqual(answer);
      await expect(shell.locator('[data-sandbox-blocked]')).toHaveCount(0);
    }
    // Its mark is as it was: a remade page's answers never move it.
    const after = Object.fromEntries((await nodes(app)).filter((n) => n.url?.includes('/landed?')).map((n) => [n.url!.split('?')[1], n.sandbox]));
    expect(after['noscript']).toEqual({ state: 'marked', opaque: true, scripts: false });
    // No page of Chord's left over: the hidden hosts are closed.
    expect(await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.getURL().startsWith('data:')).length)).toBe(0);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#601 PR 2, B1: a host whose frame isn’t sandboxed makes nothing: the frame, and its address gets not one request; Try again, once put right, makes it sandboxed', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const opener = `${origin}/opener`;
  let app = await launch({ CHORD_HOME_URL: opener }, { profile });
  const url = `${origin}/landed?opaque`;
  try {
    const page = await pageWhere(app, (u) => u === opener);
    await page.frameLocator('iframe[name="opaque"]').locator('#go').click();
    await expect.poll(async () => (await nodes(app)).find((n) => n.url === url)?.sandbox, { timeout: 15_000 }).toEqual({ state: 'marked', opaque: true, scripts: true });
    // The opener in front at quit, so nothing is made for the marked tab till the test asks.
    await show(app, opener);
  } finally {
    await app.close();
  }
  app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    // Before its window shows it: every host page Chord loads has its frame's sandbox taken off.
    await app.evaluate(({ webContents }) => {
      const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0]!) as { loadURL(u: string, o?: unknown): Promise<void> };
      const real = proto.loadURL;
      (globalThis as unknown as { realLoadURL: typeof real }).realLoadURL = real;
      proto.loadURL = function (this: unknown, u: string, o?: unknown) {
        return real.call(this, u.startsWith('data:text/html') ? u.replace(/sandbox%3D%22[^%]*(%20[^%]*)*%22/, '') : u, o);
      };
    });
    hits.length = 0;
    await show(app, url);
    const blocked = shell.locator('[data-sandbox-blocked]');
    await expect(blocked).toContainText('Chord can’t reopen this page safely.', { timeout: 15_000 });
    await shell.waitForTimeout(1000);
    expect(hits.filter((h) => h.includes('/landed?'))).toEqual([]);
    // An address typed while it shows the frame (#609 r1, N1; Fable's N3): a new tab, the frame's tab as it was.
    const markedId = (await nodes(app)).find((n) => n.url === url)!.id;
    await shell.evaluate(async ([id, u]) => (window as unknown as Api).chord.state.dispatch({ t: 'tab.navigate', nodeId: id, url: u }), [markedId, `${origin}/typed`] as const);
    await expect.poll(async () => (await nodes(app)).some((n) => n.url === `${origin}/typed`)).toBe(true);
    expect((await nodes(app)).find((n) => n.id === markedId)!.url).toBe(url);
    await show(app, url);
    // Put right: Try again makes it, sandboxed.
    await app.evaluate(({ webContents }) => {
      const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0]!) as { loadURL: unknown };
      proto.loadURL = (globalThis as unknown as { realLoadURL: unknown }).realLoadURL;
    });
    await blocked.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => look(app, url), { timeout: 15_000 }).toEqual({ domain: SANDBOXED, origin: 'null', title: 'scripts ran', opener: false });
    await expect(blocked).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#617 r1, B1: a remade no-scripts page’s own popup runs no scripts either', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const opener = `${origin}/opener`;
  const url = `${origin}/landed?noscript`;
  let app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    const page = await pageWhere(app, (u) => u === opener);
    await page.frameLocator('iframe[name="noscript"]').locator('#go').click();
    await expect.poll(async () => (await nodes(app)).find((n) => n.url === url)?.sandbox, { timeout: 15_000 }).toEqual({ state: 'marked', opaque: true, scripts: false });
    await show(app, opener);
  } finally {
    await app.close();
  }
  app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    await pageWhere(app, isShell);
    await show(app, url);
    await expect.poll(() => look(app, url), { timeout: 15_000 }).toEqual({ domain: SANDBOXED, origin: 'null', title: 'Landed', opener: false });
    // Your click on its link: its popup is made with JavaScript off too.
    await (await pageWhere(app, (u) => u === url)).locator('#child').click();
    await expect.poll(() => look(app, `${origin}/child`), { timeout: 15_000 }).toMatchObject({ domain: SANDBOXED, title: 'Child' });
    // #617 r2 (Fable's B1): an address typed in that popup's tab runs nothing there either, and its mark stays no scripts.
    const childId = (await nodes(app)).find((n) => n.url === `${origin}/child`)!.id;
    const shell = await pageWhere(app, isShell);
    await shell.evaluate(async ([id, u]) => (window as unknown as Api).chord.state.dispatch({ t: 'tab.navigate', nodeId: id, url: u }), [childId, `${origin}/child?typed`] as const);
    await expect.poll(() => look(app, `${origin}/child?typed`), { timeout: 15_000 }).toMatchObject({ domain: SANDBOXED, title: 'Child' });
    await expect.poll(async () => (await nodes(app)).find((n) => n.id === childId)?.sandbox).toEqual({ state: 'marked', opaque: true, scripts: false });
    // A colour-scheme change (a preference recompute), then a reload of the remade page: still nothing runs.
    await app.evaluate(({ nativeTheme }) => void (nativeTheme.themeSource = 'dark'));
    await show(app, url);
    await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u)!.reload(), url);
    await new Promise((done) => setTimeout(done, 1000));
    await expect.poll(() => look(app, url), { timeout: 15_000 }).toEqual({ domain: SANDBOXED, origin: 'null', title: 'Landed', opener: false });
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#617 r1, B: under Trusted Types, Chord’s look writes nothing: no report, its preload finishes, a clean popup’s mark clears, and a no-scripts one reads scripts: false', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const opener = `${origin}/tt-opener`;
  const app = await launch({ CHORD_HOME_URL: opener }, { profile });
  try {
    const page = await pageWhere(app, (u) => u === opener);
    hits.length = 0;
    await page.locator('#go').click();
    // Its popup came in front: the opener in front again for the frame's link.
    await expect.poll(async () => (await nodes(app)).some((n) => n.url === `${origin}/tt-page?plain`)).toBe(true);
    await show(app, opener);
    await page.frameLocator('iframe[name="ns"]').locator('#go').click();
    const mark = async (u: string) => (await nodes(app)).find((n) => n.url === u)?.sandbox ?? 'none';
    // The plain one: clean, its mark gone, and Chord's preload finished there (its bridge is in the page).
    await expect.poll(() => mark(`${origin}/tt-page?plain`), { timeout: 15_000 }).toBe('none');
    await expect.poll(async () => (await look(app, `${origin}/tt-page?plain`))?.title).toBe('preload object');
    // The no-scripts frame's: marked, its scripts read as off.
    await expect.poll(() => mark(`${origin}/tt-page?noscript`), { timeout: 15_000 }).toEqual({ state: 'marked', opaque: true, scripts: false });
    await page.waitForTimeout(1000);
    expect(hits.filter((h) => h.includes('/csp-report'))).toEqual([]);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});
