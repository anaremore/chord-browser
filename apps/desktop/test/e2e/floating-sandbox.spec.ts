/**
 * #606: what a sandboxed frame opens from Peek's routes keeps its sandbox. A pinned tab's sandboxed frame's link to
 * another site opens in Peek as the popup Chromium made (its flags kept), never a fresh page at its address; Open as tab
 * carries it, marked (#601). Each page is asked with #68's probe, as popup-sandbox.spec.ts does.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { clickLink, isMini, isOverlay, isShell, launch, pageWhere, runAction, type ChordGlobal } from './a11y-kit';

const SANDBOXED = "Failed to set the 'domain' property on 'Document': Assignment is forbidden for sandboxed iframes.";

let server: Server;
let origin = '';
/** The same server under another site's name: a pinned tab's link there leaves its site (Peek). */
let other = '';
const hits: string[] = [];
test.beforeAll(async () => {
  server = createServer((req, res) => {
    const u = req.url ?? '/';
    hits.push(`${req.method} ${u}`);
    const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
    let body = `<!doctype html><title>${u}</title><p>${u}</p>`;
    // A frame filling the page, its link filling the frame: a click in the page's middle is the frame's link's.
    if (u === '/pinned') body = '<!doctype html><title>Pinned</title><style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts allow-popups" src="/inner"></iframe>';
    else if (u === '/inner') body = `<!doctype html><style>body{margin:0}a{display:block;width:100vw;height:100vh}</style><a id="go" href="${other}/landed" target="_blank">Go</a>`;
    // A plain pinned page, its link to another site (Peek, a fresh page as always), whose page has a sandboxed frame.
    else if (u === '/host') body = `<!doctype html><title>Host</title><a id="out" href="${other}/framed">Out</a>`;
    else if (u === '/host-top') body = `<!doctype html><title>Host top</title><a id="out" href="${other}/top-links">Out</a>`;
    // #619: a page whose own top-document links open a new window: one plain, one a script turns into another window.open.
    else if (u === '/top-links')
      body =
        `<!doctype html><title>Top links</title><style>a{display:block;padding:20px}</style><a id="plain" href="${other}/fifth" target="_blank">Fifth</a>` +
        `<a id="scripted" href="${other}/fifth" target="_blank" onclick="event.preventDefault(); window.open('${other}/sixth-scripted')">Scripted</a>` +
        // #629 r1 (Opus's probes): a script's click on the plain link (A); a click cancelled while a sandboxed frame opens
        // the same address (B).
        `<button id="script-click" onclick="document.getElementById('plain').click()">Script</button>` +
        `<a id="handoff" href="${other}/fifth" target="_blank" onclick="event.preventDefault(); frames[0].postMessage('go', '*')">Handoff</a>` +
        `<iframe sandbox="allow-scripts allow-popups" src="/handoff-frame"></iframe>`;
    else if (u === '/handoff-frame') body = `<!doctype html><script>addEventListener('message', () => window.open('${other}/fifth'))</script>`;
    else if (u === '/framed') body = '<!doctype html><title>Framed</title><iframe sandbox="allow-scripts allow-popups" src="/inner-third"></iframe>';
    else if (u === '/inner-third') body = `<!doctype html><a id="go" href="${origin}/third" target="_blank">Third</a>`;
    // A sandboxed popup's page with a plain link to another site (#606, B1).
    else if (u === '/csp-pinned') {
      headers['content-security-policy'] = 'sandbox allow-scripts allow-popups';
      body = `<!doctype html><title>Boxed</title><style>a{display:block;padding:40px}</style><a id="out" href="${other}/elsewhere">Out</a>`;
    } else if (u === '/menu') {
      // #606, route 6: links in a sandboxed frame, one with no scripts, a plain frame, and the page's own.
      body =
        '<!doctype html><title>Menu</title><style>iframe{width:300px;height:80px}a{display:block;padding:20px}</style>' +
        `<a id="top" href="${other}/top-link">Top</a>` +
        '<iframe name="opaque" sandbox="allow-scripts allow-popups" src="/menu-inner?sixth"></iframe>' +
        '<iframe name="noscript" sandbox="allow-popups" src="/menu-inner?seventh"></iframe>' +
        '<iframe name="plain" src="/menu-inner?eighth"></iframe>';
    } else if (u.startsWith('/menu-inner?')) {
      body = `<!doctype html><style>a{display:block;padding:20px}</style><a id="go" href="${origin}/${u.slice('/menu-inner?'.length)}">Go</a>`;
    } else if (u === '/sixth') {
      // #613 r1, N6: the sandboxed frame's popup's own top link, for the menu from a marked top (Chord's world).
      body = `<!doctype html><title>Sixth</title><style>a{display:block;padding:20px}</style><a id="top" href="${origin}/ninth">Ninth</a>`;
    } else if (u === '/opens-boxed') {
      // From a sandboxed frame, so its tab is marked (#625: a clean top's own popup gets none; a CSP page sandboxes itself again).
      body = `<!doctype html><title>Opens</title><iframe sandbox="allow-scripts allow-popups" src="/opens-boxed-inner"></iframe>`;
    } else if (u === '/opens-boxed-inner') body = `<!doctype html><a id="go" href="/csp-pinned" target="_blank">Go</a>`;
    res.writeHead(200, headers);
    res.end(body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const port = (server.address() as AddressInfo).port;
  origin = `http://127.0.0.1:${port}`;
  other = `http://localhost:${port}`;
});
test.afterAll(() => server.close());

/** #68's probe in the page at `url`, from a world of its own. */
const probe = (app: ElectronApplication, url: string) =>
  app.evaluate(async ({ webContents }, u) => {
    for (let i = 0; i < 50; i++) {
      const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u && !w.isLoading());
      if (c) return c.executeJavaScriptInIsolatedWorld(996, [{ code: `(() => { try { document.domain = ''; return 'set'; } catch (e) { return e.message; } })()` }]);
      await new Promise((r) => setTimeout(r, 100));
    }
    return 'no page';
  }, url);
/** In the page at `url` (its frame whose address ends with `frame`, or its top), runs `code` with a user gesture, as a click. */
const clickIn = (app: ElectronApplication, url: string, frame: string | null, code: string) =>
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
  }).toPass({ timeout: 10_000 });
const contentsId = (app: ElectronApplication, url: string) =>
  app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u)?.id ?? null, url);

type Node = { id: string; kind: string; url?: string; section?: string; sandbox?: { state: string; opaque?: boolean } };
const nodes = async (shell: Page): Promise<{ windowId: string; all: Node[] }> => {
  const { windowId, state } = await shell.evaluate(() => (window as unknown as ChordGlobal).chord.state.snapshot());
  return { windowId, all: Object.values(state.nodes).flatMap((bucket) => Object.values(bucket)) as Node[] };
};
const activeTab = async (shell: Page): Promise<string | null> => {
  const { windowId, state } = await shell.evaluate(() => (window as unknown as ChordGlobal).chord.state.snapshot());
  const w = state.windows[windowId]!;
  return w.activeTab[w.activeChordId] ?? null;
};

test('#606 route 1: a pinned tab’s sandboxed frame’s link to another site opens in Peek, sandboxed; Open as tab keeps it, marked', async () => {
  test.setTimeout(60_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/pinned`, CHORD_E2E_HOOKS: '1' }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await pageWhere(app, (u) => u === `${origin}/pinned`);
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Pinned');
    // Let the frame load.
    await expect.poll(() => hits.includes('GET /inner')).toBe(true);
    hits.length = 0;
    await clickIn(app, `${origin}/pinned`, '/inner', `document.getElementById('go').click()`);
    const peek = overlay.getByRole('dialog', { name: /^Peek/ });
    await expect(peek).toBeVisible();
    await pageWhere(app, (u) => u === `${other}/landed`);
    // Its page is the frame's popup: sandboxed, loaded once.
    expect(await probe(app, `${other}/landed`)).toBe(SANDBOXED);
    expect(hits.filter((h) => h === 'GET /landed')).toHaveLength(1);
    const id = await contentsId(app, `${other}/landed`);

    await peek.getByRole('button', { name: /Open as tab/ }).click();
    await expect(peek).toBeHidden();
    // The same page, a tab now, still sandboxed and marked: never a fresh one.
    expect(await contentsId(app, `${other}/landed`)).toBe(id);
    expect(await probe(app, `${other}/landed`)).toBe(SANDBOXED);
    await expect
      .poll(async () => {
        const { state } = await shell.evaluate(() => (window as unknown as ChordGlobal).chord.state.snapshot());
        const all = Object.values(state.nodes).flatMap((bucket) => Object.values(bucket)) as { kind: string; url?: string; sandbox?: unknown }[];
        const tab = all.find((n) => n.kind === 'tab' && n.url === `${other}/landed`);
        return tab?.sandbox;
      })
      .toEqual({ state: 'marked', opaque: true, scripts: true });
    expect(hits.filter((h) => h === 'GET /landed')).toHaveLength(1);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#606 route 3: a sandboxed frame’s new-tab link inside Peek is a tab behind, sandboxed, and said; Peek’s page stays', async () => {
  test.setTimeout(60_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/host`, CHORD_E2E_HOOKS: '1' }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await pageWhere(app, (u) => u === `${origin}/host`);
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Host');
    // Your click (Peek opens only for real input).
    await clickLink(app, `${origin}/host`, '#out');
    const peek = overlay.getByRole('dialog', { name: /^Peek/ });
    await expect(peek).toBeVisible();
    await pageWhere(app, (u) => u === `${other}/framed`);
    hits.length = 0;
    await clickIn(app, `${other}/framed`, '/inner-third', `document.getElementById('go').click()`);
    // A tab behind, the frame's popup: sandboxed, loaded once.
    await pageWhere(app, (u) => u === `${origin}/third`);
    expect(await probe(app, `${origin}/third`)).toBe(SANDBOXED);
    expect(hits.filter((h) => h === 'GET /third')).toHaveLength(1);
    await expect.poll(async () => (await nodes(shell)).all.find((n) => n.kind === 'tab' && n.url === `${origin}/third`)?.sandbox).toEqual({ state: 'marked', opaque: true, scripts: true });
    // Peek's page didn't move (never its own top loaded at the link), and Peek stays open over it.
    expect(await contentsId(app, `${other}/framed`)).not.toBeNull();
    await expect(peek).toBeVisible();
    // Said, with a way to it.
    await expect(shell.getByText('Opened in a new tab')).toBeVisible();
    await shell.getByRole('button', { name: 'Show' }).click();
    const third = (await nodes(shell)).all.find((n) => n.url === `${origin}/third`)!.id;
    await expect.poll(() => activeTab(shell)).toBe(third);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#606 route 4 (#613 r1): a sandboxed frame’s new-tab link in a mini window is a mini window of its own, sandboxed; no tab, and the first mini window’s page stays', async () => {
  test.setTimeout(60_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/host`, CHORD_E2E_HOOKS: '1' }, { profile, args: ['--single-argument', `${other}/framed`] });
  try {
    await pageWhere(app, isMini);
    await pageWhere(app, (u) => u === `${other}/framed`);
    hits.length = 0;
    await clickIn(app, `${other}/framed`, '/inner-third', `document.getElementById('go').click()`);
    await pageWhere(app, (u) => u === `${origin}/third`);
    expect(await probe(app, `${origin}/third`)).toBe(SANDBOXED);
    expect(hits.filter((h) => h === 'GET /third')).toHaveLength(1);
    // The mini window's page is where it was, and the link's page is in a mini window of its own, where you're looking.
    expect(await contentsId(app, `${other}/framed`)).not.toBeNull();
    await expect.poll(() => app.windows().filter((p) => !p.isClosed() && isMini(p.url())).length).toBe(2);
    // Not a tab: no normal window made for it (Opus's S1: a page's script could open Chord windows with no gesture).
    expect(app.windows().some((p) => !p.isClosed() && isShell(p.url()))).toBe(false);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#606 B1: a sandboxed popup’s tab, pinned, follows its link to another site itself, never into Peek', async () => {
  test.setTimeout(60_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/opens-boxed`, CHORD_E2E_HOOKS: '1' }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await pageWhere(app, (u) => u === `${origin}/opens-boxed`);
    await clickIn(app, `${origin}/opens-boxed`, '/opens-boxed-inner', `document.getElementById('go').click()`);
    await pageWhere(app, (u) => u === `${origin}/csp-pinned`);
    const boxed = () => nodes(shell).then(({ all }) => all.find((n) => n.kind === 'tab' && n.url?.startsWith(`${origin}/csp-pinned`)));
    await expect.poll(async () => (await boxed())?.sandbox?.state).toBe('marked');
    const { windowId } = await nodes(shell);
    const id = (await boxed())!.id;
    await shell.evaluate(
      async ([w, n]) => {
        await (window as unknown as ChordGlobal).chord.state.dispatch({ t: 'tab.activate', windowId: w, nodeId: n });
        await (window as unknown as ChordGlobal).chord.state.dispatch({ t: 'tab.pin', nodeId: n });
      },
      [windowId, id] as const,
    );
    await expect.poll(async () => (await boxed())?.section).toBe('pinned');
    await expect.poll(() => activeTab(shell)).toBe(id);
    hits.length = 0;
    // Your click: what opens Peek from a pinned tab of another kind.
    await clickLink(app, `${origin}/csp-pinned`, '#out');
    // The tab itself goes there: no Peek, no fresh page beside it.
    await expect.poll(() => contentsId(app, `${other}/elsewhere`)).not.toBeNull();
    await expect(overlay.getByRole('dialog', { name: /^Peek/ })).toBeHidden();
    expect(await contentsId(app, `${origin}/csp-pinned`)).toBeNull();
    expect(hits.filter((h) => h === 'GET /elsewhere')).toHaveLength(1);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

type Hooks = { chordTestHooks: { contextMenu(id: number): string[] | null; chooseContextMenuItem(id: number, label: string): void } };

test('#606 route 6: the page menu’s Open link in new tab from a sandboxed frame keeps its limits; one with no scripts is a marked tab (#613 r1); from a marked top, Chord’s world (N6)', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/menu`, CHORD_E2E_HOOKS: '1' }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (u) => u === `${origin}/menu`);
    const id = (await contentsId(app, `${origin}/menu`))!;
    await expect.poll(() => hits.filter((h) => h.startsWith('GET /menu-inner')).length).toBe(3);
    const menuFor = async (where: () => Promise<void>) => {
      await where();
      await expect.poll(() => app.evaluate((_e, i) => (globalThis as unknown as Hooks).chordTestHooks.contextMenu(i), id)).toContain('Open link in new tab');
      return (await app.evaluate((_e, i) => (globalThis as unknown as Hooks).chordTestHooks.contextMenu(i), id))!;
    };
    const choose = (label: string) => app.evaluate((_e, [i, l]) => (globalThis as unknown as Hooks).chordTestHooks.chooseContextMenuItem(i, l), [id, label] as const);
    const node = async (url: string) => (await nodes(shell)).all.find((n) => n.kind === 'tab' && n.url === url);

    // A sandboxed frame's link: its own popup, a tab in front, sandboxed and marked; no Peek offered (B2).
    hits.length = 0;
    const opaque = await menuFor(() => tab.frameLocator('iframe[name="opaque"]').locator('#go').click({ button: 'right' }));
    expect(opaque).not.toContain('Open link in Peek');
    await choose('Open link in new tab');
    await pageWhere(app, (u) => u === `${origin}/sixth`);
    expect(await probe(app, `${origin}/sixth`)).toBe(SANDBOXED);
    await expect.poll(async () => (await node(`${origin}/sixth`))?.sandbox).toEqual({ state: 'marked', opaque: true, scripts: true });
    await expect.poll(() => activeTab(shell)).toBe((await node(`${origin}/sixth`))!.id);
    expect(hits.filter((h) => h === 'GET /sixth')).toHaveLength(1);

    // From the sandboxed popup's own top (a marked tab): the menu opens from Chord's world there; its popup keeps the
    // top's limits, marked; no Peek offered (N6).
    const sixth = await pageWhere(app, (u) => u === `${origin}/sixth`);
    const sixthId = (await contentsId(app, `${origin}/sixth`))!;
    await sixth.locator('#top').click({ button: 'right' });
    await expect.poll(() => app.evaluate((_e, i) => (globalThis as unknown as Hooks).chordTestHooks.contextMenu(i), sixthId)).toContain('Open link in new tab');
    expect(await app.evaluate((_e, i) => (globalThis as unknown as Hooks).chordTestHooks.contextMenu(i), sixthId)).not.toContain('Open link in Peek');
    await app.evaluate((_e, i) => (globalThis as unknown as Hooks).chordTestHooks.chooseContextMenuItem(i, 'Open link in background tab'), sixthId);
    await pageWhere(app, (u) => u === `${origin}/ninth`);
    expect(await probe(app, `${origin}/ninth`)).toBe(SANDBOXED);
    await expect.poll(async () => (await node(`${origin}/ninth`))?.sandbox).toEqual({ state: 'marked', opaque: true, scripts: true });

    // Back on the page: a frame with no scripts can't open it as its own: a tab with the strictest mark instead, never a
    // fresh page (#613 r1): made again (#601 PR 2) sandboxed, opaque, with JavaScript off.
    const { windowId } = await nodes(shell);
    const menuTab = (await node(`${origin}/menu`))!.id;
    await shell.evaluate(async ([w, n]) => (window as unknown as ChordGlobal).chord.state.dispatch({ t: 'tab.activate', windowId: w, nodeId: n }), [windowId, menuTab] as const);
    await menuFor(() => tab.frameLocator('iframe[name="noscript"]').locator('#go').click({ button: 'right' }));
    await choose('Open link in background tab');
    await expect.poll(async () => (await node(`${origin}/seventh`))?.sandbox).toEqual({ state: 'marked', opaque: true });
    expect(await activeTab(shell)).toBe(menuTab);
    await pageWhere(app, (u) => u === `${origin}/seventh`);
    expect(await probe(app, `${origin}/seventh`)).toBe(SANDBOXED);
    expect(hits.filter((h) => h === 'GET /seventh')).toHaveLength(1);

    // A plain frame's: its popup too, behind, and clean once its page says so.
    await menuFor(() => tab.frameLocator('iframe[name="plain"]').locator('#go').click({ button: 'right' }));
    await choose('Open link in background tab');
    await pageWhere(app, (u) => u === `${origin}/eighth`);
    expect(await probe(app, `${origin}/eighth`)).not.toBe(SANDBOXED);
    await expect.poll(async () => (await node(`${origin}/eighth`))?.sandbox ?? 'none').toBe('none');
    expect(await activeTab(shell)).toBe(menuTab);

    // The page's own link (a clean top): a fresh tab, as always, and Peek offered.
    const top = await menuFor(() => tab.locator('#top').click({ button: 'right' }));
    expect(top).toContain('Open link in Peek');
    await choose('Open link in background tab');
    await expect.poll(async () => Boolean(await node(`${other}/top-link`))).toBe(true);
    expect((await node(`${other}/top-link`))?.sandbox).toBeUndefined();
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#619: a link you click in Peek’s or a mini window’s own clean top loads right there; a script’s open from that click is a tab behind', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/host-top`, CHORD_E2E_HOOKS: '1' }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await pageWhere(app, (u) => u === `${origin}/host-top`);
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Host top');
    await clickLink(app, `${origin}/host-top`, '#out');
    await expect(overlay.getByRole('dialog', { name: /^Peek/ })).toBeVisible();
    const peekPage = await pageWhere(app, (u) => u === `${other}/top-links`);
    const peekId = (await contentsId(app, `${other}/top-links`))!;
    // Your click on its own link: Peek's page goes there; no tab.
    await peekPage.locator('#plain').click();
    await expect.poll(() => app.evaluate(({ webContents }, id) => webContents.fromId(id)?.getURL(), peekId)).toBe(`${other}/fifth`);
    expect((await nodes(shell)).all.some((n) => n.kind === 'tab' && n.url === `${other}/fifth`)).toBe(false);
    await expect(overlay.getByRole('dialog', { name: /^Peek/ })).toBeVisible();
    // Back on its page: a script that turns your click into another window.open: not your link's address, a tab behind.
    await app.evaluate(({ webContents }, id) => webContents.fromId(id)!.navigationHistory.goBack(), peekId);
    await expect.poll(() => app.evaluate(({ webContents }, id) => webContents.fromId(id)?.getURL(), peekId)).toBe(`${other}/top-links`);
    await (await pageWhere(app, (u) => u === `${other}/top-links`)).locator('#scripted').click();
    await expect.poll(async () => (await nodes(shell)).all.some((n) => n.kind === 'tab' && n.url === `${other}/sixth-scripted`)).toBe(true);
    expect(await app.evaluate(({ webContents }, id) => webContents.fromId(id)?.getURL(), peekId)).toBe(`${other}/top-links`);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#619: in a mini window, your click on its own link loads right there; no second mini window', async () => {
  test.setTimeout(60_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/host`, CHORD_E2E_HOOKS: '1' }, { profile, args: ['--single-argument', `${other}/top-links`] });
  try {
    await pageWhere(app, isMini);
    const page = await pageWhere(app, (u) => u === `${other}/top-links`);
    const id = (await contentsId(app, `${other}/top-links`))!;
    await page.locator('#plain').click();
    await expect.poll(() => app.evaluate(({ webContents }, i) => webContents.fromId(i)?.getURL(), id)).toBe(`${other}/fifth`);
    expect(app.windows().filter((p) => !p.isClosed() && isMini(p.url())).length).toBe(1);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('#629 r1 (Opus’s probes): a script’s click on Peek’s link, and a click cancelled while a sandboxed frame opens its address: never loaded in place', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch({ CHORD_HOME_URL: `${origin}/host-top`, CHORD_E2E_HOOKS: '1' }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await pageWhere(app, (u) => u === `${origin}/host-top`);
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Host top');
    await clickLink(app, `${origin}/host-top`, '#out');
    await expect(overlay.getByRole('dialog', { name: /^Peek/ })).toBeVisible();
    const peekPage = await pageWhere(app, (u) => u === `${other}/top-links`);
    const peekId = (await contentsId(app, `${other}/top-links`))!;
    await expect.poll(() => app.evaluate(({ webContents }, id) => webContents.fromId(id)?.mainFrame.frames.length ?? 0, peekId)).toBe(1);
    // A: your click on a button whose script clicks the link (that click isn't trusted): a tab behind.
    await peekPage.locator('#script-click').click();
    await expect.poll(async () => (await nodes(shell)).all.some((n) => n.kind === 'tab' && n.url === `${other}/fifth`)).toBe(true);
    expect(await app.evaluate(({ webContents }, id) => webContents.fromId(id)?.getURL(), peekId)).toBe(`${other}/top-links`);
    const before = (await nodes(shell)).all.filter((n) => n.kind === 'tab' && n.url === `${other}/fifth`).length;
    // B: your click, cancelled by the link, while the sandboxed frame opens the same address: a tab behind, sandboxed.
    await peekPage.locator('#handoff').click();
    await expect.poll(async () => (await nodes(shell)).all.filter((n) => n.kind === 'tab' && n.url === `${other}/fifth`).length).toBe(before + 1);
    expect(await app.evaluate(({ webContents }, id) => webContents.fromId(id)?.getURL(), peekId)).toBe(`${other}/top-links`);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});
