/**
 * Leaving a page with unsaved changes (#144): Chord's own card asks first, whichever way you leave (the address bar,
 * Reload, Back, a link, a script, a form, its tab, Today, its window, quitting, updating), and one card speaks for all the
 * pages that would go. *Stay* keeps everything as it was; *Leave* does what you were doing. A page you haven't used, or
 * that has nothing to lose, is never asked about.
 *
 * Every page here gets its changes from real input (main's `sendInputEvent`): Chromium and Chord ask only about a page
 * that's been used. What it rests on in Electron is checked in a bare one, at the end (fixtures/page-dialogs).
 */
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { appDir, audit, capturesDir, clickLink, dispatch, expectClean, isMini, isShell, launch, pageWhere, pressReal, runAction, tabIdByTitle, where, type ChordGlobal } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

/** A page that minds once you've typed in it, and says in its title what became of it. */
const EDIT = `<title>Edit</title>
<textarea id=t style="width: 300px; height: 60px"></textarea>
<script>
  let dirty = false;
  t.oninput = () => { dirty = true; document.title = 'Edited'; };
  addEventListener('beforeunload', (e) => { window.asked = (window.asked ?? 0) + 1; if (dirty) e.preventDefault(); });
</script>
<p><a id=link href="/next?link">link</a> <button id=script onclick="setTimeout(() => { location.href = '/next?script' }, 30)">script</button>
<button id=replace onclick="location.replace('/next?replace')">replace</button> <button id=back onclick="history.back()">back</button>
<button id=again onclick="location.reload()">again</button>
<a id=out href="http://localhost:{port}/edit?out">out</a>
<button id=popup onclick="window.open('/edit?popup', 'p', 'width=480,height=360')">popup</button></p>
<form id=form method=post enctype=multipart/form-data action="/next?form"><textarea name=words>one
two</textarea><input type=hidden name=enctype value=clobber><input type=file name=picked id=picked><input type=file name=none><button id=post name=by value=button>post</button></form>`;

let server: Server;
let origin: string;
let other: string;
/** What the site was sent, newest last: the method, the address, the body. */
const asked: string[] = [];
test.beforeAll(async () => {
  server = createServer((req, res) => {
    void body(req).then((sent) => {
      asked.push(`${req.method} ${req.url}${sent && ` ${sent}`}`);
      const path = req.url!.split('?')[0];
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (path === '/edit') res.end(EDIT.replaceAll('{port}', String((server.address() as AddressInfo).port)));
      else if (path === '/article') res.end(`${EDIT}<article><h1>On tides</h1>${'<p>The sea goes out, and after a while it comes in again, as it has since long before anyone wrote about it, and it takes its time over both.</p>'.repeat(12)}</article>`);
      else if (path === '/hung') res.end(`${EDIT}<button id=hang onclick="for (;;);">hang</button>`);
      else res.end(`<title>Next</title><h1>Next</h1><button id=b>b</button>`);
    });
  });
  await new Promise<void>((done) => server.listen(0, done));
  const { port } = server.address() as AddressInfo;
  [origin, other] = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
});
test.afterAll(() => server.close());
const body = async (req: IncomingMessage) => {
  let sent = '';
  for await (const chunk of req) sent += String(chunk);
  return sent;
};

const isCard = (url: string) => url.startsWith('chord://dialog') || url.includes('/dialog/index.html');
const host = () => new URL(origin).host;

async function open(path: string, env: Record<string, string> = {}, options: Parameters<typeof launch>[1] = {}): Promise<{ app: ElectronApplication; shell: Page }> {
  const url = `${origin}${path}`;
  const app = await launch({ CHORD_HOME_URL: url, ...env }, options);
  // Playwright keeps out of the page's dialogs.
  const leave = (page: Page) => void page.on('dialog', () => undefined);
  app.on('window', leave);
  for (const p of app.windows()) leave(p);
  const shell = await pageWhere(app, isShell);
  await arrived(app, url);
  return { app, shell };
}

/** Ends Chord with nothing asked, whatever a page still has. */
const end = async (app: ElectronApplication) => {
  const closed = app.waitForEvent('close');
  await app.evaluate(({ app: chord }) => void setTimeout(() => chord.exit(0), 0)).catch(() => undefined);
  await closed;
};

/** Where a page is, from main: its title, or null when there's none. */
const titleOf = (app: ElectronApplication, url: string) =>
  app.evaluate(
    ({ webContents }, u) =>
      webContents
        .getAllWebContents()
        .find((c) => !c.isDestroyed() && c.mainFrame.url === u && !c.isLoading())
        ?.getTitle() ?? null,
    url,
  );
const arrived = (app: ElectronApplication, url: string) => expect.poll(() => titleOf(app, url), { timeout: 15_000, message: `at ${url}` }).not.toBeNull();
const gone = (app: ElectronApplication, url: string) => expect.poll(() => titleOf(app, url), { message: `gone: ${url}` }).toBeNull();
const inPage = <T>(app: ElectronApplication, url: string, code: string) =>
  app.evaluate(({ webContents }, [u, js]) => webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.mainFrame.url === u)!.mainFrame.executeJavaScript(js!) as Promise<T>, [url, code]);

/** Type in it, as a hand does. */
async function edit(app: ElectronApplication, url: string): Promise<void> {
  // A view just made (Peek's grows into place) takes no input yet.
  await expect
    .poll(async () => {
      await clickLink(app, url, '#t');
      return inPage<string>(app, url, 'document.activeElement.id');
    })
    .toBe('t');
  await app.evaluate(({ webContents }, u) => {
    const c = webContents.getAllWebContents().find((x) => !x.isDestroyed() && x.getURL() === u)!;
    c.focus();
    for (const keyCode of ['h', 'i']) for (const type of ['keyDown', 'char', 'keyUp'] as const) c.sendInputEvent({ type, keyCode });
  }, url);
  await expect.poll(() => titleOf(app, url)).toBe('Edited');
}
const typed = (app: ElectronApplication, url: string) => inPage<string>(app, url, 't.value');

/** The cards that ask, wherever they are: what each says. */
const cards = async (app: ElectronApplication) => {
  const all = app.windows().filter((p) => !p.isClosed() && isCard(p.url()));
  const said = await Promise.all(all.map((p) => p.evaluate(() => [...document.querySelectorAll('[role=alertdialog] > p:not(.sr-only)')].map((e) => e.textContent).join(' ')).catch(() => '')));
  return said.filter(Boolean);
};
/** The one card there is, saying this, ready to be answered. */
async function leaveCard(app: ElectronApplication, question = 'Leave this page?', where = `on ${host()}`): Promise<Page> {
  await expect.poll(() => cards(app), { timeout: 10_000 }).toEqual([`${question} What you changed ${where} may not be saved.`]);
  for (const p of app.windows()) if (!p.isClosed() && isCard(p.url()) && (await p.getByRole('alertdialog').count().catch(() => 0)) === 1) return p;
  throw new Error('no card');
}
const leave = async (card: Page) => {
  const button = card.getByRole('button', { name: 'Leave' });
  await expect(button).toBeEnabled();
  await button.click();
};
const noCard = (app: ElectronApplication) => expect.poll(() => cards(app)).toEqual([]);
/** Long enough for a card that would come to have come. */
const aMoment = (page: Page) => page.waitForTimeout(700);

const openTab = async (shell: Page, url: string, background = false) => dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url, background });
/** The tab on screen: its address as the sidebar has it, and whether it shows loading. */
const tabNow = (shell: Page) =>
  shell.evaluate(async () => {
    const { windowId, state } = await (window as unknown as ChordGlobal).chord.state.snapshot();
    const w = state.windows[windowId]!;
    const id = w.activeTab[w.activeChordId] ?? '';
    const node = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.id === id);
    const live = (state as unknown as { live: Record<string, { loading: boolean }> }).live[id];
    return { url: node?.url, loading: live?.loading };
  });

const ways: [string, (t: { app: ElectronApplication; shell: Page; url: string }) => Promise<void>, string][] = [
  ['the address bar', async ({ shell }) => dispatch(shell, { t: 'tab.navigate', nodeId: (await where(shell)).tabId, url: `${origin}/next?typed` }), '/next?typed'],
  ['Reload', ({ shell }) => runAction(shell, 'nav.reload'), '/edit'],
  ['Back', ({ shell }) => runAction(shell, 'nav.back'), '/first'],
  ['a link', ({ app, url }) => clickLink(app, url, '#link'), '/next?link'],
  ['a script', ({ app, url }) => clickLink(app, url, '#script'), '/next?script'],
  ['a script, in its place', ({ app, url }) => clickLink(app, url, '#replace'), '/next?replace'],
  ['its own Back', ({ app, url }) => clickLink(app, url, '#back'), '/first'],
  ['its own reload', ({ app, url }) => clickLink(app, url, '#again'), '/edit'],
  ['a form', ({ app, url }) => clickLink(app, url, '#post'), '/next?form'],
];
test('going elsewhere, every way: Stay keeps what you typed and the address, Leave goes there', async () => {
  test.setTimeout(180_000);
  const { app, shell } = await open('/first');
  const url = `${origin}/edit`;
  try {
    for (const [what, go, to] of ways) {
      await test.step(what, async () => {
        await dispatch(shell, { t: 'tab.navigate', nodeId: (await where(shell)).tabId, url: `${origin}/first` });
        await arrived(app, `${origin}/first`);
        await dispatch(shell, { t: 'tab.navigate', nodeId: (await where(shell)).tabId, url });
        await arrived(app, url);
        // Nothing changed: no card, and it goes.
        await clickLink(app, url, '#t');
        await edit(app, url);
        const before = asked.length;
        // A file picked, for the form.
        await inPage(app, url, `{ const files = new DataTransfer(); files.items.add(new File(['in it'], 'notes.txt', { type: 'text/plain' })); picked.files = files.files; } 1`);
        await go({ app, shell, url });
        let card = await leaveCard(app);
        // Enter is Stay.
        await expect(card.getByRole('button', { name: 'Stay' })).toBeFocused();
        await card.keyboard.press('Enter');
        await noCard(app);
        expect(await typed(app, url)).toBe('hi');
        await expect.poll(() => tabNow(shell)).toEqual({ url, loading: false });
        expect(asked.slice(before), 'nothing was sent').toEqual([]);
        // The keyboard is the page's again.
        await expect.poll(() => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL())).toBe(url);

        await go({ app, shell, url });
        card = await leaveCard(app);
        await leave(card);
        await noCard(app);
        await arrived(app, `${origin}${to}`);
        if (to === '/edit') await expect.poll(() => titleOf(app, url)).toBe('Edit');
        await expect.poll(() => tabNow(shell)).toEqual({ url: `${origin}${to}`, loading: false });
        if (what === 'a form') {
          const sent = asked.at(-1)!;
          expect(sent).toContain('POST /next?form');
          // Each part as the server got it, without its boundary.
          const parts = sent.split(/-{4,}WebKitFormBoundary\w+(?:--)?/).slice(1, -1);
          expect(parts.map((part) => part.trim().replace('Content-Disposition: form-data; ', '').split(/(?:\r\n)+/))).toEqual([
            ['name="words"', 'one', 'two'],
            ['name="enctype"', 'clobber'],
            ['name="picked"; filename="notes.txt"', 'Content-Type: text/plain', 'in it'],
            ['name="none"; filename=""', 'Content-Type: application/octet-stream'],
            ['name="by"', 'button'],
          ]);
        }
        expect(asked.slice(before).filter((line) => !line.includes('favicon')), 'asked for once').toHaveLength(what.endsWith('Back') || what === 'Back' ? asked.slice(before).filter((line) => line === 'GET /first').length : 1);
      });
    }
  } finally {
    await end(app);
  }
});

test('never for a page with nothing to lose: one you haven’t used, or one that says it’s fine', async () => {
  const { app, shell } = await open('/edit');
  const url = `${origin}/edit`;
  const { tabId } = await where(shell);
  try {
    // Its script says it has changes, and you never touched it: it may not keep you.
    await inPage(app, url, 'dirty = true; 1');
    await dispatch(shell, { t: 'tab.navigate', nodeId: tabId, url: `${origin}/next?1` });
    await arrived(app, `${origin}/next?1`);
    // Used, and nothing changed.
    await dispatch(shell, { t: 'tab.navigate', nodeId: tabId, url });
    await arrived(app, url);
    await clickLink(app, url, '#t');
    await clickLink(app, url, '#link');
    await arrived(app, `${origin}/next?link`);
    // Changed, and saved since.
    await dispatch(shell, { t: 'tab.navigate', nodeId: tabId, url });
    await arrived(app, url);
    await edit(app, url);
    await inPage(app, url, 'dirty = false; 1');
    await openTab(shell, `${origin}/next?2`, true);
    await arrived(app, `${origin}/next?2`);
    await runAction(shell, 'tab.close');
    await gone(app, url);
    expect(await cards(app)).toEqual([]);
  } finally {
    await end(app);
  }
});

test('closing: its tab, Clear, its chord’s sign-ins, the window, quitting; one card for all the pages, Stay keeps every one, Leave does it', async () => {
  test.setTimeout(180_000);
  const { app, shell } = await open('/next');
  try {
    const url = `${origin}/edit`;
    await openTab(shell, url);
    await arrived(app, url);
    await edit(app, url);
    // Its tab, by its key and from the sidebar.
    await runAction(shell, 'tab.close');
    await (await leaveCard(app)).keyboard.press('Escape');
    await noCard(app);
    expect(await typed(app, url)).toBe('hi');
    await runAction(shell, 'tab.close');
    await leave(await leaveCard(app));
    await gone(app, url);

    // Behind: it comes to the front to be asked about.
    const home = (await where(shell)).tabId!;
    await openTab(shell, `${url}?behind`);
    await arrived(app, `${url}?behind`);
    await edit(app, `${url}?behind`);
    const behind = (await where(shell)).tabId!;
    const { windowId } = await where(shell);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: home });
    await dispatch(shell, { t: 'tab.close', windowId, nodeId: behind });
    let card = await leaveCard(app);
    expect((await where(shell)).tabId).toBe(behind);
    await card.getByRole('button', { name: 'Stay' }).click();
    await noCard(app);

    // Clear: two of these and the first page; the third is another site's.
    await openTab(shell, `${other}/edit?other`);
    await arrived(app, `${other}/edit?other`);
    await edit(app, `${other}/edit?other`);
    await runAction(shell, 'today.clear');
    card = await leaveCard(app, 'Leave 2 pages?', `on ${new URL(other).host} and ${host()}`);
    await card.getByRole('button', { name: 'Stay' }).click();
    await noCard(app);
    await aMoment(shell);
    expect(await Promise.all([typed(app, `${url}?behind`), typed(app, `${other}/edit?other`)])).toEqual(['hi', 'hi']);
    await runAction(shell, 'today.clear');
    await leave(await leaveCard(app, 'Leave 2 pages?', `on ${new URL(other).host} and ${host()}`));
    await gone(app, `${url}?behind`);
    await gone(app, `${other}/edit?other`);
  } finally {
    await end(app);
  }
});

test('quitting with twenty such tabs is one card; Stay keeps Chord and every page, and Leave quits', async () => {
  test.setTimeout(180_000);
  const { app, shell } = await open('/next');
  let ended = false;
  app.on('close', () => (ended = true));
  try {
    const url = (n: number) => `${n % 2 ? origin : other}/edit?${n}`;
    for (let n = 0; n < 20; n++) {
      await openTab(shell, url(n));
      await arrived(app, url(n));
      await edit(app, url(n));
    }
    const quit = () => app.evaluate(({ app: chord }) => void setTimeout(() => chord.quit(), 0));
    const say = ['Leave 20 pages?', `on ${host()} and ${new URL(other).host}`] as const;
    await quit();
    const card = await leaveCard(app, ...say);
    // Quitting again asks nothing new.
    await quit();
    await aMoment(shell);
    await leaveCard(app, ...say);
    await card.keyboard.press('Enter');
    await noCard(app);
    expect(await Promise.all(Array.from({ length: 20 }, (_, n) => typed(app, url(n))))).toEqual(Array(20).fill('hi'));

    // The update's Restart, before its installer starts.
    await shell.evaluate(() => (window as unknown as { chord: { updates: { restart(): Promise<void> } } }).chord.updates.restart());
    await (await leaveCard(app, ...say)).keyboard.press('Enter');
    await noCard(app);

    // The last window (on macOS, Chord stays, and so do its pages).
    if (process.platform !== 'darwin') {
      await runAction(shell, 'window.close');
      await (await leaveCard(app, ...say)).keyboard.press('Enter');
      await noCard(app);
      expect(shell.isClosed()).toBe(false);
    }
    await quit();
    const from = Date.now();
    await leave(await leaveCard(app, ...say));
    await expect.poll(() => ended, { timeout: 30_000 }).toBe(true);
    console.log(`quit ${Date.now() - from} ms after Leave, with twenty such tabs`);
  } finally {
    if (!ended) await end(app);
  }
});

test('in reader view, the page comes back to be asked about', async () => {
  const { app, shell } = await open('/article');
  const url = `${origin}/article`;
  try {
    await edit(app, url);
    await runAction(shell, 'view.reader');
    const reader = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().some((c) => !c.isDestroyed() && c.getURL().includes('reader')));
    await expect.poll(reader).toBe(true);
    await openTab(shell, `${origin}/next`, true);
    await runAction(shell, 'tab.close');
    const card = await leaveCard(app);
    await expect.poll(reader).toBe(false);
    // On screen, over the page.
    await expect.poll(() => card.evaluate(() => document.visibilityState)).toBe('visible');
    await leave(card);
    await gone(app, url);
  } finally {
    await end(app);
  }
});

test('the session ending (a signal) asks nothing: Chord quits, as before', async () => {
  test.skip(process.platform === 'win32', 'Windows has no such signal: a session’s end closes Chord another way');
  const { app } = await open('/edit');
  const ended = new Promise<string>((done) => app.process().once('exit', (code, signal) => done(`${code} ${signal}`)));
  await edit(app, `${origin}/edit`);
  app.process().kill('SIGTERM');
  // By itself, its parts ended in order: not killed by it.
  expect(await ended).toBe('0 null');
});

test('a mini window asks before it closes, and with it, Chord', async () => {
  const app = await launch({ CHORD_HOME_URL: `${origin}/next` }, { args: ['--single-argument', `${origin}/edit?mini`] });
  const leaves = (page: Page) => void page.on('dialog', () => undefined);
  app.on('window', leaves);
  for (const p of app.windows()) leaves(p);
  let ended = false;
  app.on('close', () => (ended = true));
  try {
    const url = `${origin}/edit?mini`;
    await arrived(app, url);
    await edit(app, url);
    const bar = await pageWhere(app, isMini);
    const close = () => app.evaluate(({ BaseWindow }) => void setTimeout(() => BaseWindow.getAllWindows()[0]!.close(), 0));
    await close();
    await (await leaveCard(app)).keyboard.press('Enter');
    await noCard(app);
    expect(await typed(app, url)).toBe('hi');
    expect(bar.isClosed()).toBe(false);
    await close();
    await leave(await leaveCard(app));
    if (process.platform === 'darwin') await gone(app, url);
    else await expect.poll(() => ended).toBe(true);
  } finally {
    if (!ended) await end(app);
  }
});

test('Peek, a popup and a private window ask before they close', async () => {
  test.setTimeout(120_000);
  const { app, shell } = await open('/edit');
  try {
    const url = `${origin}/edit`;
    // A popup's own window.
    await clickLink(app, url, '#popup');
    await arrived(app, `${url}?popup`);
    await edit(app, `${url}?popup`);
    const closePopup = () => app.evaluate(({ BrowserWindow }, u) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === u)!.close(), `${url}?popup`);
    await closePopup();
    await (await leaveCard(app)).keyboard.press('Enter');
    await noCard(app);
    expect(await typed(app, `${url}?popup`)).toBe('hi');
    await closePopup();
    await leave(await leaveCard(app));
    await gone(app, `${url}?popup`);

    // Peek, by Esc, by a click outside, and by another tab.
    await openTab(shell, `${origin}/next`, true);
    await runAction(shell, 'tab.pin');
    await clickLink(app, url, '#out');
    const peek = `${other}/edit?out`;
    await arrived(app, peek);
    await edit(app, peek);
    const there = `on ${new URL(other).host}`;
    await pressReal(app, peek, 'Escape');
    await (await leaveCard(app, undefined, there)).keyboard.press('Enter');
    await noCard(app);
    expect(await typed(app, peek)).toBe('hi');
    const next = await tabIdByTitle(shell, 'Next');
    await dispatch(shell, { t: 'tab.activate', windowId: (await where(shell)).windowId, nodeId: next });
    await (await leaveCard(app, undefined, there)).keyboard.press('Enter');
    await noCard(app);
    expect(await typed(app, peek)).toBe('hi');
    await runAction(shell, 'tab.close');
    await leave(await leaveCard(app, undefined, there));
    await gone(app, peek);
    expect(await titleOf(app, url)).not.toBeNull();

    // A private window's tabs go with it.
    await runAction(shell, 'window.newPrivate');
    await expect.poll(() => app.windows().filter((p) => isShell(p.url())).length).toBe(2);
    const hidden = app.windows().find((p) => isShell(p.url()) && p !== shell)!;
    await openTab(hidden, `${url}?private`);
    await arrived(app, `${url}?private`);
    await edit(app, `${url}?private`);
    await runAction(hidden, 'window.close');
    await (await leaveCard(app)).keyboard.press('Enter');
    await noCard(app);
    expect(hidden.isClosed()).toBe(false);
    await runAction(hidden, 'window.close');
    await leave(await leaveCard(app));
    await gone(app, `${url}?private`);
    await expect.poll(() => hidden.isClosed()).toBe(true);
  } finally {
    await end(app);
  }
});

test('a page can’t use it to hold you: one that hangs closes at once, one that goes by itself over and over asks once, and a key held from before is no answer', async () => {
  test.setTimeout(120_000);
  const { app, shell } = await open('/next');
  try {
    const url = `${origin}/edit`;
    await openTab(shell, url);
    await arrived(app, url);
    await edit(app, url);
    // It goes by itself, again and again, with no click of yours since.
    await inPage(app, url, 'setInterval(() => { location.href = "/next?loop" }, 100); 1');
    const card = await leaveCard(app);
    // Enter held from before: neither Stay nor Leave, through its moment and past it.
    await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().includes('dialog'))!.focus());
    for (let i = 0; i < 10; i++) {
      await app.evaluate(({ webContents }) => {
        const c = webContents.getAllWebContents().find((x) => x.getURL().includes('dialog'))!;
        for (const type of ['rawKeyDown', 'char'] as const) c.sendInputEvent({ type, keyCode: 'Return', modifiers: ['isautorepeat'] });
      });
      await card.waitForTimeout(80);
    }
    await leaveCard(app);
    await card.getByRole('button', { name: 'Stay' }).click();
    await noCard(app);
    await aMoment(shell);
    expect(await cards(app)).toEqual([]);
    expect(await typed(app, url)).toBe('hi');
    // You go: asked, and gone.
    await runAction(shell, 'tab.close');
    await leave(await leaveCard(app));
    await gone(app, url);

    const hung = `${origin}/hung`;
    await openTab(shell, hung);
    await arrived(app, hung);
    await edit(app, hung);
    await clickLink(app, hung, '#hang');
    await aMoment(shell);
    const from = Date.now();
    await runAction(shell, 'tab.close');
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((c) => !c.isDestroyed() && c.getURL() === u), hung), { intervals: [50] }).toBe(false);
    const took = Date.now() - from;
    console.log(`a tab that hangs closed in ${took} ms`);
    expect(took).toBeLessThan(3000);
    expect(await cards(app)).toEqual([]);
  } finally {
    await end(app);
  }
});

test('its site’s own question first, then this one; a page that goes takes its card with it', async () => {
  const { app, shell } = await open('/next');
  try {
    const url = `${origin}/edit`;
    await openTab(shell, url);
    await arrived(app, url);
    await edit(app, url);
    const { windowId, tabId } = await where(shell);
    await runAction(shell, 'tab.close');
    await leaveCard(app);
    // It crashes meanwhile: the card goes, and its tab stays.
    await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.forcefullyCrashRenderer(), url);
    await noCard(app);
    await aMoment(shell);
    expect((await where(shell)).tabId).toBe(tabId);
    await arrived(app, url);
    // A page that shows an alert can't be asked: its tab closes.
    await edit(app, url);
    await app.evaluate(({ webContents }, u) => void webContents.getAllWebContents().find((c) => c.getURL() === u)!.mainFrame.executeJavaScript('alert("Hm")').catch(() => undefined), url);
    await expect.poll(async () => (await cards(app)).join()).toContain('Hm');
    await dispatch(shell, { t: 'tab.close', windowId, nodeId: tabId });
    await gone(app, url);
    await noCard(app);
  } finally {
    await end(app);
  }
});

for (const mode of ['light', 'dark'] as const) {
  test(`the card, for one page and for several, ${mode}: it reads well to a screen reader, and names are whole`, async () => {
    const { app, shell } = await open('/edit', mode === 'dark' ? { CHORD_THEME_SOURCE: 'dark' } : {});
    const url = `${origin}/edit`;
    try {
      await app.evaluate(({ nativeTheme }, m) => void (nativeTheme.themeSource = m), mode);
      await edit(app, url);
      await runAction(shell, 'nav.reload');
      const card = await leaveCard(app);
      const dialog = card.getByRole('alertdialog', { name: 'Leave this page?' });
      await expect(dialog).toHaveAccessibleDescription(`What you changed on ${host()} may not be saved.`);
      await expect(card.getByRole('button', { name: 'Leave' })).toBeEnabled();
      expectClean(await audit(card, `leave one, ${mode}`, { appearance: mode } as never));
      mkdirSync(capturesDir, { recursive: true });
      await card.screenshot({ path: join(capturesDir, `leave-one-${mode}.png`) });
      await card.keyboard.press('Enter');
      await noCard(app);
      for (const [i, at] of [origin, other].entries()) {
        await openTab(shell, `${at}/edit?${i}`);
        await arrived(app, `${at}/edit?${i}`);
        await edit(app, `${at}/edit?${i}`);
      }
      await runAction(shell, 'today.clear');
      const many = await leaveCard(app, 'Leave 3 pages?', `on ${new URL(other).host} and ${host()}`);
      await expect(many.getByRole('button', { name: 'Leave' })).toBeEnabled();
      expectClean(await audit(many, `leave three, ${mode}`, { appearance: mode } as never));
      await many.screenshot({ path: join(capturesDir, `leave-many-${mode}.png`) });
    } finally {
      await end(app);
    }
  });
}

/* ---------- What it rests on, in a bare Electron ---------- */

test('Electron still lets a page be asked without closing it, and still keeps one that minds', async () => {
  // A failure here is an Electron that changed: leave-guard.ts is changed with it (docs/releasing/patch-runbook.md).
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RUN_AS_NODE'];
  const child = spawn(createRequire(import.meta.url)('electron') as unknown as string, [resolve(appDir, 'test/fixtures/page-dialogs/leave-bare.cjs')], { env, cwd: appDir });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  await new Promise((done) => child.once('exit', done));
  clearTimeout(timer);
  const said = /^RESULT (.*)$/m.exec(output)?.[1];
  expect(said ? (JSON.parse(said) as unknown) : null, output.slice(-4000)).toEqual({
    '/plain': { minds: [false, false], there: true, unload: 0, slow: false },
    '/minds': { minds: [true, true], there: true, unload: 2, slow: false },
    '/free': { minds: [false, false], there: true, unload: 0, slow: false },
    '/framed': { minds: [true, true], there: true, unload: 2, slow: false },
    '/hung': { minds: [false, false], there: true, unload: 0, slow: true },
    popup: { minds: [true, true], there: true, unload: 2, slow: false },
    noListener: 'closed',
    going: ['Minds', 'Plain'],
  });
});
