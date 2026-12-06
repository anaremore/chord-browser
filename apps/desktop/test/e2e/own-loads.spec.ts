/**
 * A page that another extension never sends anywhere (main/own-loads.ts): an agent's tab, and an extension's popup and pop-out
 * window. An extension made here, with no permissions, tries. Nothing here reaches the network.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { isPopover, isShell, pageWhere } from './a11y-kit';
import { asked, CODEX, agents, answer, launch, reached, refOf, relay, siteCardOf, startAgentSite } from './agents-shared';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

function extension(name: string, pages: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'chord-ext-'));
  const manifest = { manifest_version: 3, name, version: '1.0', action: { default_popup: 'page.html' } };
  for (const [file, text] of Object.entries({ 'manifest.json': JSON.stringify(manifest), ...pages })) writeFileSync(join(dir, file), text);
  return dir;
}

/** The other extension's page, out of sight; what runs there has Electron's own chrome.tabs as `tabs`. */
async function mover(app: ElectronApplication): Promise<(code: string) => Promise<unknown>> {
  await app.evaluate(async ({ WebContentsView, webContents }) => {
    const session = webContents.getAllWebContents().find((c) => c.getURL().startsWith('http'))!.session;
    const id = session.extensions.getAllExtensions().find((e) => e.name === 'Mover')!.id;
    const view = new WebContentsView({ webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    (globalThis as unknown as { mover: Electron.WebContentsView }).mover = view;
    await view.webContents.loadURL(`chrome-extension://${id}/page.html`);
  });
  return (code) =>
    app.evaluate(
      (_electron, js) => (globalThis as unknown as { mover: Electron.WebContentsView }).mover.webContents.executeJavaScript(js),
      `((tabs) => ${code})(document.querySelector('iframe').contentWindow.chrome.tabs).then(() => 'answered', (e) => e.message)`,
    );
}

const main = <T>(app: ElectronApplication, id: number, code: string): Promise<T> => app.evaluate(({ webContents }, [page, js]) => eval(`(async (c) => { ${js} })`)(webContents.fromId(page as number)) as never, [id, code] as const) as Promise<T>;
/** Every page that came to a tab, its error pages too. */
async function follow(app: ElectronApplication, id: number) {
  await main(app, id, `globalThis.came${id} = []; c.on('did-navigate', (e, url) => came${id}.push(url)); c.on('did-fail-load', (e, code, d, url, top) => top && code !== -3 && came${id}.push('failed ' + url));`);
  return () => main<string[]>(app, id, `return came${id}.splice(0)`);
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Codex's tab at `url`, and what it calls. */
async function agentTab(app: ElectronApplication, profile: string, url: string) {
  await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
  const mcp = relay(profile);
  await mcp.request('initialize', CODEX);
  const opening = mcp.call('open_tab', { url });
  await answer(app, 'Codex', 'Allow once');
  expect((await opening).text).toMatch(/^\{/);
  const id = await app.evaluate(({ webContents }, at) => webContents.getAllWebContents().find((c) => c.getURL() === at)!.id, url);
  return { mcp, id };
}

const MOVER = () => extension('Mover', { 'page.html': '<title>Mover</title><iframe src="frame.html"></iframe>', 'frame.html': 'frame' });

test('an agent’s tab stays where it is, with a send waiting for your yes, and the agent hears of it, never where to', async () => {
  test.setTimeout(120_000);
  const site = await startAgentSite();
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1', CHORD_HOME_URL: `${site.origin}/notes`, CHORD_LOAD_EXTENSION: MOVER() });
  reached.length = 0;
  try {
    await pageWhere(app, isShell);
    await pageWhere(app, (u) => u === `${site.origin}/notes`);
    const { mcp, id } = await agentTab(app, profile, `${site.origin}/noise`);
    const came = await follow(app, id);
    const tabs = await mover(app);

    const snapshot = JSON.parse((await mcp.call('snapshot', { tab_id: 'a1' })).text) as { content: string };
    const click = mcp.call('click', { tab_id: 'a1', ref: refOf(snapshot.content, 'button "Like"') });
    const popover = await pageWhere(app, isPopover);
    const siteCard = siteCardOf(popover, 'Codex');
    await expect(siteCard).toBeVisible({ timeout: 15_000 });
    await popover.waitForTimeout(600);
    await siteCard.getByRole('button', { name: 'Allow for now', exact: true }).click();
    const send = popover.getByRole('alertdialog', { name: /^Send data to / });
    await expect(send).toBeVisible({ timeout: 15_000 });

    const own = await app.evaluate(() => (globalThis as unknown as { mover: Electron.WebContentsView }).mover.webContents.getURL().replace('page.html', 'frame.html'));
    for (const to of [`${site.origin.replace('127.0.0.1', 'localhost')}/notes?sent`, `${site.origin}/notes?sent`, own, 'http://127.0.0.1:1/', 'data:text/html,x', 'chrome://gpu'])
      expect(await tabs(`tabs.update(${id}, { url: ${JSON.stringify(to)} })`), to).toBe('answered');
    expect(await tabs(`tabs.reload(${id})`)).toBe('answered');
    await pause(1000);
    expect(await came()).toEqual([]);

    // What you were asked about is still what your yes sends.
    await send.getByRole('button', { name: /^(Allow|Send)/ }).first().click();
    const clicked = await click;
    expect(clicked.text).toContain('Clicked “Like”');
    expect(reached.filter((r) => r.startsWith('POST'))).toEqual(['POST /posts/1/like']);
    const heard = [...clicked.held, ...(await mcp.call('list_tabs')).held].join(' ');
    expect(heard).toMatch(/tried to load this tab again or send it elsewhere .*; Chord kept the page/);
    expect(heard).not.toMatch(/\?sent|gpu|data:/);

    // A blank page comes at once, and is left.
    expect(await tabs(`tabs.update(${id}, { url: 'about:blank' })`)).toBe('answered');
    const pages: string[] = [];
    await expect.poll(async () => (pages.push(...(await came())), pages)).toEqual(['about:blank', `${site.origin}/noise`]);
    await expect.poll(async () => (await mcp.call('list_tabs')).held.join(' ')).toMatch(/put a blank page in this tab .*; Chord went back/);

    // A page that stopped working still says so: what was refused loaded nothing.
    const shell = await pageWhere(app, isShell);
    const live = () =>
      shell.evaluate(async (url) => {
        const { state } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { nodes: Record<string, Record<string, { id: string; url?: string }>>; live: Record<string, { crashed?: boolean; loading?: boolean }> } }> } } }).chord.state.snapshot();
        const tab = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.url === url);
        return tab ? { crashed: state.live[tab.id]?.crashed, loading: state.live[tab.id]?.loading } : null;
      }, `${site.origin}/noise`);
    await main(app, id, 'c.forcefullyCrashRenderer()');
    await expect.poll(live).toEqual({ crashed: true, loading: false });
    expect(await tabs(`tabs.update(${id}, { url: ${JSON.stringify(`${site.origin}/notes?sent`)} })`)).toBe('answered');
    await pause(500);
    expect(await live()).toEqual({ crashed: true, loading: false });
    // Nor does its reload go, right after the page stops working or later: its requests are still paused.
    asked.length = 0;
    for (const wait of [0, 60, 1500]) {
      await main(app, id, 'c.forcefullyCrashRenderer()');
      await pause(wait);
      expect(await tabs(`tabs.reload(${id})`)).toBe('answered');
      await pause(800);
      expect(await live(), `after ${wait} ms`).toEqual({ crashed: true, loading: false });
      expect(asked.filter((r) => r.includes('/noise')), `after ${wait} ms`).toEqual([]);
    }
    // At a page's source, and at an address with a name and password in it: the same. Chord's own reload comes.
    for (const at of [`view-source:${site.origin}/notes`, `${site.origin.replace('//', '//me:pw@')}/notes`]) {
      await main(app, id, `await c.loadURL(${JSON.stringify(at)}).catch(() => 0);`);
      await came();
      expect(await tabs(`tabs.reload(${id})`), at).toBe('answered');
      await pause(500);
      expect(await came(), at).toEqual([]);
      await main(app, id, 'c.reload();');
      await expect.poll(came, at).toHaveLength(1);
    }
    mcp.child.stdin!.end();
  } finally {
    await app.close();
  }
});

test('Chord’s own loads of an agent’s tab, and the page’s, all come, and nothing an extension does meanwhile sends the tab elsewhere', async () => {
  test.setTimeout(240_000);
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const url = req.url ?? '';
    seen.push(`${req.method} ${url}`);
    if (url.startsWith('/none')) return void res.writeHead(204).end();
    if (url.startsWith('/file')) return void res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename=a.zip' }).end('x');
    const page = () => res.writeHead(200, { 'content-type': 'text/html' }).end(`<title>${url}</title><a id="a" href="/linked">a</a><form id="f" action="/posted" method="get"><input name="x" value="1"></form>`);
    if (url.startsWith('/slow')) setTimeout(page, 400);
    else page();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1', CHORD_HOME_URL: `${origin}/home`, CHORD_LOAD_EXTENSION: MOVER() });
  try {
    await pageWhere(app, (u) => u === `${origin}/home`);
    const { mcp, id } = await agentTab(app, profile, `${origin}/one`);
    const tabs = await mover(app);
    const came = await follow(app, id);
    const at = async () => (await main<string>(app, id, 'return c.getURL()')).replace(origin, '');
    const inPage = (code: string) => `await c.executeJavaScript(${JSON.stringify(`${code}; 1`)}, true)`;
    const ASKS = inPage('addEventListener("beforeunload", () => { const t = performance.now(); while (performance.now() - t < 400); })');
    const go = (url: string) => `void c.loadURL('${origin}${url}').catch(() => {})`;
    /** What's loaded, from where, and where the tab is in the end. */
    const rows: [string, string, string][] = [
      ['an address', go('/two'), '/two'],
      ['a slow one', go('/slow'), '/slow'],
      ['one the page is asked about first', `${ASKS}; ${go('/asked')}`, '/asked'],
      ['a reload', 'c.reload()', '/asked'],
      ['a reload the page is asked about first', `${ASKS}; c.reload()`, '/asked'],
      ['back', 'c.navigationHistory.goBack()', '/slow'],
      ['forward', 'c.navigationHistory.goForward()', '/asked'],
      ['an entry the page is asked about first', `${ASKS}; c.navigationHistory.goToIndex(c.navigationHistory.getActiveIndex() - 1)`, '/slow'],
      ['one with no page (204)', go('/none'), '/slow'],
      ['a download', go('/file'), '/slow'],
      ['the page’s link', inPage('document.getElementById("a").click()'), '/linked'],
      ['the page’s form', inPage('document.getElementById("f").submit()'), '/posted?x=1'],
      ['the page’s reload', inPage('location.reload()'), '/posted?x=1'],
      ['the page’s back', inPage('history.back()'), '/linked'],
    ];
    // With nothing in the way, each comes: none is taken for the extension's.
    for (const how of ['none', 'update', 'reload', 'blank'] as const) {
      await main(app, id, `c.navigationHistory.clear(); await c.loadURL('${origin}/one'); await c.loadURL('${origin}/one?b')`);
      for (const [what, load, end] of rows) {
        const before = await at();
        await came();
        seen.length = 0;
        await main(app, id, load);
        if (how !== 'none') await tabs(how === 'update' ? `tabs.update(${id}, { url: '${origin}/elsewhere' })` : how === 'reload' ? `tabs.reload(${id})` : `tabs.update(${id}, { url: 'about:blank' })`);
        // Slower than the slow page, and a page that's asked first.
        if (how === 'none') await expect.poll(at, { message: what }).toBe(end);
        await pause(how === 'none' ? 100 : 1100);
        // A busy machine can still be on its way back from the blank page.
        await expect.poll(at, { message: `${how} over ${what}`, timeout: 10_000 }).not.toBe('about:blank');
        const got = { at: await at(), came: (await came()).map((u) => u.replace(origin, '')), seen: [...seen] };
        // An extension can cut one off, and that's all: the page before it, or where it was going.
        expect.soft(how === 'none' ? [end] : [before, end], `${how} over ${what}`).toContain(got.at);
        expect.soft(seen.filter((s) => s.includes('elsewhere')), `${how} over ${what}`).toEqual([]);
        if (how === 'none') expect.soft(got.came.some((u) => u.includes('blank')), what).toBe(false);
        if (got.at !== end) await main(app, id, `await c.loadURL('${origin}${end}').catch(() => {})`);
      }
    }

    // Where the address has a part, the reload's request hasn't.
    await main(app, id, `await c.loadURL('${origin}/two#part')`);
    await came();
    seen.length = 0;
    expect(await tabs(`tabs.reload(${id})`)).toBe('answered');
    await pause(700);
    expect({ came: await came(), seen, at: await at() }).toEqual({ came: [], seen: [], at: '/two#part' });

    // A new tab's first page cut off: it's closed, the agent hears so, and it opens when asked for again.
    const opening = mcp.call('open_tab', { url: `${origin}/slow?first` });
    await expect.poll(() => seen.some((s) => s.includes('first'))).toBe(true);
    const first = await app.evaluate(({ webContents }) => Math.max(...webContents.getAllWebContents().map((c) => c.id)));
    expect(await tabs(`tabs.update(${first}, { url: '${origin}/elsewhere' })`)).toBe('answered');
    expect((await opening).text).toBe('That tab couldn’t be opened safely, so it was closed. Try again, or ask the user.');
    expect((await mcp.call('open_tab', { url: `${origin}/slow?again` })).text).toContain('/slow?again');
    expect(seen.filter((s) => s.includes('elsewhere'))).toEqual([]);
    mcp.child.stdin!.end();
  } finally {
    await app.close();
    server.close();
  }
});

test('an extension’s popup and its pop-out window stay on its own page, and go where that page goes', async () => {
  const site = await startAgentSite();
  const vault = extension('Vault', { 'page.html': '<title>Vault</title><p>Vault</p>' });
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), { CHORD_HOME_URL: `${site.origin}/notes`, CHORD_LOAD_EXTENSION: [MOVER(), vault].join(delimiter) });
  try {
    const shell = await pageWhere(app, isShell);
    await pageWhere(app, (u) => u === `${site.origin}/notes`);
    const tabs = await mover(app);
    const moverPage = await app.evaluate(() => (globalThis as unknown as { mover: Electron.WebContentsView }).mover.webContents.getURL());
    const vaultId = await app.evaluate(() => (globalThis as unknown as { mover: Electron.WebContentsView }).mover.webContents.session.extensions.getAllExtensions().find((e) => e.name === 'Vault')!.id);
    const open = () => app.evaluate(({ webContents }, id) => webContents.getAllWebContents().find((c) => c.getURL() === `chrome-extension://${id}/page.html` && !c.isLoading())?.id ?? null, vaultId);
    for (const kind of ['popup', 'pop-out'] as const) {
      if (kind === 'popup') await shell.locator('[data-placement="sidebar"]').getByRole('button', { name: 'Vault', exact: true }).click({ timeout: 20_000 });
      else
        await app.evaluate(async ({ WebContentsView }, id) => {
          const { session } = (globalThis as unknown as { mover: Electron.WebContentsView }).mover.webContents;
          const view = new WebContentsView({ webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false } });
          (globalThis as unknown as { vault: Electron.WebContentsView }).vault = view;
          await view.webContents.loadURL(`chrome-extension://${id}/page.html?opener`);
          await view.webContents.executeJavaScript(`chrome.windows.create({ type: 'popup', url: 'page.html' }).then(() => 1)`);
        }, vaultId);
      await expect.poll(open).toBeTruthy();
      const id = (await open())!;
      const came = await follow(app, id);
      for (const to of [moverPage, `${site.origin}/notes?sent`, 'http://127.0.0.1:1/']) expect(await tabs(`tabs.update(${id}, { url: ${JSON.stringify(to)} })`)).toBe('answered');
      await pause(800);
      expect(await came(), kind).toEqual([]);
      // Nor opened as a tab of yours, as a link in a popup is.
      expect(app.windows().filter((p) => p.url().includes('?sent'))).toEqual([]);
      await main(app, id, `void c.executeJavaScript("void (location.href = 'page.html?next')")`);
      await expect.poll(async () => (await came()).join(' ')).toMatch(/page\.html\?next$/);
      await main(app, id, 'c.close()');
    }
  } finally {
    await app.close();
  }
});
