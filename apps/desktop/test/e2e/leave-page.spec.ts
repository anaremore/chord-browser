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
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { appDir, audit, capturesDir, clickLink, dispatch, expectClean, isMini, isShell, launch, pageWhere, pressReal, runAction, tabIdByTitle, where, type ChordGlobal } from './a11y-kit';
import { failOnMainErrors } from './main-errors';
import { systemPointerAvailable } from './system-pointer';
import { installTestProgram, KIND } from './test-program';

failOnMainErrors();
declare const chrome: unknown;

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

/** Its changes, as EDIT's. */
const DIRTY = `<textarea id=t style="width: 300px; height: 60px"></textarea><script>
  let dirty = false;
  t.oninput = () => { dirty = true; document.title = 'Edited'; };
  addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });
</script>`;
/** Forms as sites have them: two buttons, all turned off as it's sent; its own \`formdata\`, and its own look at what's in it; names that hide a form's own functions; a search. */
const FORMS = `<title>Forms</title>${DIRTY}
<form id=two method=post action="/next?two"><input name=words value=hello><button name=go value=save>Save</button><button id=publish name=go value=publish formaction="/next?published">Publish</button></form>
<form id=names method=post action="/next?names"><input name=append value=a><input name=submit value=b><input name=action value=c><input name=remove value=d><input name=setAttribute value=e><button id=clash name=by value=it>go</button></form>
<form id=search action="/next"><input name=q value="two words"><button id=find>Find</button></form>
<script>
  window.heard = [];
  for (const form of document.forms) form.addEventListener('submit', () => {
    new FormData(form).append('mine', 'x');
    // Turned off so it isn't sent twice, as most sites do.
    setTimeout(() => { for (const e of form.querySelectorAll('input, button')) e.disabled = true; });
    setTimeout(() => { for (const e of form.querySelectorAll('input, button')) e.disabled = false; }, 400);
  });
  document.addEventListener('formdata', (e) => { heard.push('formdata ' + e.target.id); e.formData.append('token', String(heard.length)); });
  new MutationObserver((all) => { for (const m of all) for (const n of m.addedNodes) heard.push('added ' + n.nodeName); }).observe(document, { childList: true, subtree: true });
</script>`;
const LINKS = `<title>Links</title>${DIRTY}
<p><a id=plain href="http://localhost:{port}/next?plain">plain</a> <a id=quiet rel=noreferrer href="http://localhost:{port}/next?quiet">quiet</a>
<a id=whole referrerpolicy=unsafe-url href="http://localhost:{port}/next?whole">whole</a> <a id=same referrerpolicy=no-referrer href="/next?same">same</a>
<a id=program href="${KIND}:join">program</a></p>`;

let server: Server;
let origin: string;
let other: string;
/** What the site was sent, newest last: the method, the address, the body; and who sent it there. */
const asked: string[] = [];
const referers: string[] = [];
test.beforeAll(async () => {
  server = createServer((req, res) => {
    void body(req).then((sent) => {
      asked.push(`${req.method} ${req.url}${sent && ` ${sent}`}`);
      referers.push(`${req.url} from ${req.headers.referer ?? 'nowhere'}`);
      const path = req.url!.split('?')[0];
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (path === '/slow') setTimeout(() => res.end('<title>Slow</title>'), 3000);
      else if (path === '/edit') res.end(EDIT.replaceAll('{port}', String((server.address() as AddressInfo).port)));
      else if (path === '/forms') res.end(FORMS);
      else if (path === '/links') res.end(LINKS.replaceAll('{port}', String((server.address() as AddressInfo).port)));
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
/** The window as it is on the screen (X11 and Windows). */
async function shot(app: ElectronApplication, name: string): Promise<void> {
  if (!systemPointerAvailable) return;
  const png = await app.evaluate(async ({ desktopCapturer, screen, BaseWindow }) => {
    const b = BaseWindow.getAllWindows()[0]!.getBounds();
    const { size } = screen.getDisplayMatching(b);
    const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const x = Math.max(0, b.x);
    const y = Math.max(0, b.y);
    return source!.thumbnail.crop({ x, y, width: Math.min(b.width, size.width - x), height: Math.min(b.height, size.height - y) }).toPNG().toString('base64');
  });
  mkdirSync(capturesDir, { recursive: true });
  writeFileSync(join(capturesDir, name), Buffer.from(png, 'base64'));
}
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

test('a form is sent as it was when you pressed its button, whatever the page did since: its button, its fields, once', async () => {
  const { app, shell } = await open('/forms');
  const url = `${origin}/forms`;
  const { tabId } = await where(shell);
  try {
    const fields = (line: string) => [...new URLSearchParams(line.split(' ').slice(2).join(' '))].map(([k, v]) => `${k}=${v}`);
    const rows: [string, string, string[]][] = [
      ['#publish', 'POST /next?published', ['words=hello', 'go=publish']],
      ['#clash', 'POST /next?names', ['append=a', 'submit=b', 'action=c', 'remove=d', 'setAttribute=e', 'by=it']],
      ['#find', 'GET /next?q=two+words', []],
    ];
    for (const [button, to, sent] of rows) {
      await test.step(button, async () => {
        await dispatch(shell, { t: 'tab.navigate', nodeId: tabId, url });
        await arrived(app, url);
        await edit(app, url);
        const before = asked.length;
        await clickLink(app, url, button);
        const card = await leaveCard(app);
        // The page's own timers ran: what it turned off is off, or on again.
        expect(asked.slice(before)).toEqual([]);
        // What the page saw till then is all it sees.
        const heard = await inPage<string[]>(app, url, 'heard.length = 0; heard');
        expect(heard).toEqual([]);
        await inPage(app, url, 'addEventListener("pagehide", () => navigator.sendBeacon("/heard", JSON.stringify(heard))); 1');
        await leave(card);
        await expect.poll(() => asked.slice(before).filter((line) => line.startsWith(to)).length).toBe(1);
        const line = asked.slice(before).find((l) => l.startsWith(to))!;
        // The page adds its own token to what's sent, as it did then: once.
        expect(fields(line)).toEqual(sent.length > 0 ? [...sent, expect.stringMatching(/^token=/)] : []);
        await expect.poll(() => asked.slice(before).some((l) => l.startsWith('POST /heard'))).toBe(true);
        console.log(`SEEN ${button} ${asked.slice(before).find((l) => l.startsWith('POST /heard'))}`);
      });
    }
  } finally {
    await end(app);
  }
});

test('a link is followed as it was: who sent you is said or not, as the link has it', async () => {
  const { app, shell } = await open('/links');
  const url = `${origin}/links`;
  const { tabId } = await where(shell);
  try {
    for (const [link, to] of [['#plain', `${other}/next?plain`], ['#quiet', `${other}/next?quiet`], ['#whole', `${other}/next?whole`], ['#same', `${origin}/next?same`]] as const) {
      const from: string[] = [];
      for (const changed of [false, true]) {
        await dispatch(shell, { t: 'tab.navigate', nodeId: tabId, url });
        await arrived(app, url);
        if (changed) await edit(app, url);
        await clickLink(app, url, link);
        if (changed) await leave(await leaveCard(app));
        await arrived(app, to);
        from.push(referers.filter((line) => line.startsWith(`${new URL(to).pathname}${new URL(to).search} `)).at(-1)!);
      }
      expect(from[1], link).toBe(from[0]);
    }
  } finally {
    await end(app);
  }
});

test('in a pinned tab, a link to another site opens in Peek, with nothing to ask: the pinned page stays', async () => {
  const { app, shell } = await open('/links');
  const url = `${origin}/links`;
  try {
    await runAction(shell, 'tab.pin');
    await edit(app, url);
    await clickLink(app, url, '#plain');
    await arrived(app, `${other}/next?plain`);
    expect(await cards(app)).toEqual([]);
    expect(await typed(app, url)).toBe('hi');
  } finally {
    await end(app);
  }
});

test('a link to another program leaves no page: only its own card asks, both cards can be up, and what you typed stays', async () => {
  const program = installTestProgram();
  const { app, shell } = await open('/links');
  const url = `${origin}/links`;
  const isPopover = (u: string) => (u.startsWith('chord://popover') || u.includes('/popover/index.html')) && !u.includes('#menu');
  try {
    await edit(app, url);
    await clickLink(app, url, '#program');
    const popover = await pageWhere(app, isPopover);
    const asks = popover.getByRole('alertdialog').filter({ hasText: program.name });
    await expect(asks).toBeVisible();
    expect(await cards(app)).toEqual([]);
    expect(await typed(app, url)).toBe('hi');
    // You close the tab with it up: that's asked about, over the page, and the link's card is still yours to answer.
    await runAction(shell, 'tab.close');
    const card = await leaveCard(app);
    await card.waitForTimeout(700);
    await shot(app, 'leave-and-program.png');
    await card.keyboard.press('Enter');
    await noCard(app);
    await expect(asks).toBeVisible();
    await asks.getByRole('button', { name: /^Open/ }).click();
    await expect.poll(() => program.got()).toEqual([`${KIND}:join`]);
    expect(await typed(app, url)).toBe('hi');
  } finally {
    await end(app);
    program.remove();
  }
});

test('a key Chord takes, or a click let go there that began elsewhere, isn’t use', async () => {
  const { app, shell } = await open('/next');
  const url = `${origin}/edit`;
  try {
    await openTab(shell, url);
    await arrived(app, url);
    await inPage(app, url, 'dirty = true; 1');
    await app.evaluate(({ webContents }, u) => {
      const c = webContents.getAllWebContents().find((x) => !x.isDestroyed() && x.getURL() === u)!;
      c.sendInputEvent({ type: 'mouseUp', x: 5, y: 5, button: 'left', clickCount: 1 });
      c.sendInputEvent({ type: 'keyDown', keyCode: process.platform === 'darwin' ? 'Meta' : 'Control' });
    }, url);
    await pressReal(app, url, 'W', [process.platform === 'darwin' ? 'meta' : 'control']);
    await gone(app, url);
    expect(await cards(app)).toEqual([]);
  } finally {
    await end(app);
  }
});

test('a page gains nothing by being asked: no fullscreen of its own till you use it again', async () => {
  const { app, shell } = await open('/next');
  const url = `${origin}/edit`;
  try {
    await openTab(shell, url);
    await arrived(app, url);
    await edit(app, url);
    // As it's asked, and again till it's answered: each try on its own, as one may never end.
    await inPage(app, url, `window.got = {};
      addEventListener('beforeunload', () => setTimeout(() => { got.active = navigator.userActivation.isActive; document.documentElement.requestFullscreen().then(() => (got.full = 'yes'), (e) => (got.full = e.message)); navigator.clipboard.writeText('x').then(() => (got.copied = 'yes'), (e) => (got.copied = e.name)); }, 50)); 1`);
    const full = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().some((w) => w.isFullScreen()));
    // Any click of yours is over by now (5 s).
    await shell.waitForTimeout(6000);
    expect(await inPage(app, url, 'navigator.userActivation.isActive')).toBe(false);
    await runAction(shell, 'tab.close');
    const card = await leaveCard(app);
    await aMoment(shell);
    await card.keyboard.press('Enter');
    await noCard(app);
    await aMoment(shell);
    console.log(`GAINED ${JSON.stringify(await inPage(app, url, '({ ...got, element: Boolean(document.fullscreenElement) })'))} window ${await full()}`);
    expect(await full()).toBe(false);
    expect(await inPage(app, url, 'Boolean(document.fullscreenElement)')).toBe(false);
    // One that didn't try, and that you use again: as any page. (One that did can't till it loads again: Electron never tells
    // a page it was refused.)
    await inPage(app, url, 'dirty = false; 1');
    await openTab(shell, `${url}?2`);
    await arrived(app, `${url}?2`);
    await edit(app, `${url}?2`);
    await runAction(shell, 'tab.close');
    await (await leaveCard(app)).keyboard.press('Enter');
    await noCard(app);
    await inPage(app, `${url}?2`, 't.onclick = () => document.documentElement.requestFullscreen(); 1');
    await clickLink(app, `${url}?2`, '#t');
    await expect.poll(() => inPage(app, `${url}?2`, 'Boolean(document.fullscreenElement)')).toBe(true);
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

test('the same for a split, a folder, a chord, a move to other sign-ins, its own sign-ins, and a proxy', async () => {
  test.setTimeout(240_000);
  const { app, shell } = await open('/next');
  test.info().annotations.push({ type: 'measure', description: 'proxy log' });
  const dump = async () => {
    console.log(`[proxy-log]\n${await app.evaluate(() => ((globalThis as unknown as { __proxyLog?: string[] }).__proxyLog ?? []).join('\n')).catch((e: Error) => e.message)}`);
    const pages = await app
      .evaluate(async ({ webContents, BaseWindow }) =>
        Promise.all(
          webContents
            .getAllWebContents()
            .filter((c) => !c.isDestroyed() && c.mainFrame.url.includes('/edit'))
            .map(async (c) => {
              const holders = BaseWindow.getAllWindows().filter((w) => w.contentView.children.some((v) => (v as Electron.WebContentsView).webContents === c));
              const where = holders.map((w) => `win${w.id} visible=${w.isVisible()} kids=${w.contentView.children.length} bounds=${JSON.stringify(w.getBounds())}`).join(';') || 'in no window';
              const history = c.navigationHistory.getAllEntries().map((e) => e.url).join(' > ');
              const node = (globalThis as unknown as { __nodeFor?: (c: unknown) => unknown }).__nodeFor?.(c);
              return `${c.id} ${c.mainFrame.url} loading=${c.isLoading()} value=${await c.mainFrame.executeJavaScript('document.getElementById("t")?.value ?? "no field"').catch((e: Error) => `err ${e.message}`)} nav=${await c.mainFrame.executeJavaScript('performance.getEntriesByType("navigation")[0]?.type + " age=" + Math.round(performance.now()) + "ms title=" + document.title').catch((e: Error) => `err ${e.message}`)} | ${where} | node=${String(node)} | history ${history}`;
            }),
        ),
      )
      .catch((e: Error) => [e.message]);
    console.log(`[edit-pages]\n${pages.join('\n')}`);
  };
  const url = `${origin}/edit`;
  type Api = { chord: { sidebar: { deleteFolder(id: string): Promise<void>; moveToChord(id: string, chord: string): Promise<void> }; settings: { set(s: unknown): Promise<void>; chordProxy(id: string, proxy: unknown): Promise<void> } } };
  const model = () =>
    shell.evaluate(async () => {
      const { windowId, state } = await (window as unknown as ChordGlobal).chord.state.snapshot();
      const nodes = Object.values(state.nodes).flatMap((b) => Object.values(b)) as unknown as { id: string; kind: string; chordId: string; url?: string; parentId: string | null }[];
      return { windowId, chordId: state.windows[windowId]!.activeChordId, chords: Object.keys(state.chords), nodes };
    });
  const at = async (u: string) => (await model()).nodes.find((n) => n.url === u);
  const none = { mode: 'none', server: null, pac: null };
  try {
    const home = (await model()).chordId;
    await dispatch(shell, { t: 'chord.create', windowId: (await where(shell)).windowId, name: 'Work', icon: '💼', theme: { stops: [{ l: 0.7, c: 0.1, h: 120 }], grain: 0, appearance: 'auto' } });
    await expect.poll(async () => (await model()).chords.length).toBe(2);
    const work = (await model()).chords.find((id) => id !== home)!;
    await dispatch(shell, { t: 'chord.activate', windowId: (await where(shell)).windowId, chordId: work });
    await runAction(shell, 'chord.separateSignIns');
    await test.step('a mini window’s Open in, with other sign-ins', async () => {
      const mini = `${url}?mini`;
      await app.evaluate(({ app: chord }, u) => void chord.emit('second-instance', { preventDefault() {} }, ['chord', '--single-argument', u], process.cwd(), {}), mini);
      await arrived(app, mini);
      await edit(app, mini);
      // It has the sign-ins of the chord you're in: the other one's differ.
      await app.evaluate(({ Menu }) => {
        Menu.prototype.popup = function (this: Electron.Menu) {
          this.items.find((i) => !i.checked)!.click();
        };
      });
      const bar = await pageWhere(app, isMini);
      const choose = () => bar.getByRole('button', { name: 'Choose a chord' }).click();
      await choose();
      await (await leaveCard(app)).keyboard.press('Enter');
      await noCard(app);
      expect([await typed(app, mini), bar.isClosed()]).toEqual(['hi', false]);
      await choose();
      await leave(await leaveCard(app));
      await expect.poll(() => bar.isClosed()).toBe(true);
      // There afresh, in the other chord.
      await arrived(app, mini);
      await expect.poll(() => typed(app, mini)).toBe('');
      await dispatch(shell, { t: 'tab.close', windowId: (await where(shell)).windowId, nodeId: (await at(mini))!.id });
    });
    /** What's done, and what of the page is there after it: closed, or there afresh. */
    const rows: [string, (nodeId: string) => Promise<unknown>][] = [
      ['split', async (nodeId) => {
        if (!(await at(`${origin}/next?beside`))) {
          await dispatch(shell, { t: 'split.add', windowId: (await where(shell)).windowId, withId: nodeId, url: `${origin}/next?beside` });
          await arrived(app, `${origin}/next?beside`);
        }
        const split = (await at(url))!.parentId!;
        // Its menu's Close: both panes, or neither.
        await app.evaluate(({ Menu }) => {
          Menu.prototype.popup = function (this: Electron.Menu) {
            this.items.find((i) => i.label.startsWith('Close'))!.click();
          };
        });
        await shell.evaluate((id) => (window as unknown as { chord: { menu: { tab(id: string, at: unknown): Promise<void> } } }).chord.menu.tab(id, { x: 10, y: 10 }), split);
      }],
      ['folder', async () => {
        if (!(await at(url))!.parentId) await runAction(shell, 'folder.new');
        await expect.poll(async () => Boolean((await at(url))!.parentId)).toBe(true);
        await shell.evaluate((id) => (window as unknown as Api).chord.sidebar.deleteFolder(id), (await at(url))!.parentId!);
      }],
      ['move', (nodeId) => shell.evaluate(([id, chord]) => (window as unknown as Api).chord.sidebar.moveToChord(id!, chord!), [nodeId, work])],
      ['sign-ins', () => runAction(shell, 'chord.separateSignIns')],
      ['proxy', async () => {
        await runAction(shell, 'app.settings');
        const settings = await pageWhere(app, (u) => u.includes('settings'));
        void settings.evaluate((proxy) => (window as unknown as Api).chord.settings.set({ proxy }), none).catch(() => undefined);
      }],
      // Its own: for every chord there's none now.
      ['the chord’s own proxy', async () => {
        const settings = await pageWhere(app, (u) => u.includes('settings'));
        void settings.evaluate(([id, proxy]) => (window as unknown as Api).chord.settings.chordProxy(id as string, proxy), [home, { mode: 'system', server: null, pac: null }] as const).catch(() => undefined);
      }],
      ['chord', () => runAction(shell, 'chord.delete')],
    ];
    for (const [what, go] of rows) {
      await test.step(what, async () => {
        await dispatch(shell, { t: 'chord.activate', windowId: (await where(shell)).windowId, chordId: home });
        await openTab(shell, url);
        await arrived(app, url);
        await edit(app, url);
        const before = await model();
        const { id } = (await at(url))!;
        const ownContents = await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().filter((c) => !c.isDestroyed() && c.mainFrame.url === u).map((c) => c.id).join(','), url);
        console.log(`[step] ${what} node=${id} contents=${ownContents} t=${Date.now()}`);
        await go(id);
        await (await leaveCard(app)).keyboard.press('Enter');
        await noCard(app);
        expect(await typed(app, url)).toBe('hi');
        expect((await at(url))?.chordId, 'nothing was done').toBe(home);
        expect((await model()).chords).toEqual(before.chords);
        await go(id);
        await leave(await leaveCard(app));
        await noCard(app);
        console.log(`[step] ${what} left t=${Date.now()}`);
        // Its page went: closed with its tab, or loaded again in its place (asleep till you look, behind another).
        await expect.poll(async () => (await titleOf(app, url)) === null || (await typed(app, url).catch(() => null)) === '').toBe(true).catch(async (e: unknown) => {
          await dump();
          throw e;
        });
        if (what.includes('own proxy')) await dump();
        const left = await at(url);
        if (left) await dispatch(shell, { t: 'tab.close', windowId: (await where(shell)).windowId, nodeId: left.id });
        await gone(app, url);
      });
    }
  } finally {
    await end(app);
  }
});

test('with only a private window open, or another window on the same chord: the card comes where you can see it, and takes no one’s Peek', async () => {
  test.setTimeout(180_000);
  const { app, shell } = await open('/edit');
  const url = `${origin}/edit`;
  const shells = () => app.windows().filter((p) => !p.isClosed() && isShell(p.url()));
  let ended = false;
  app.on('close', () => (ended = true));
  try {
    // A changed Peek in the first window, and a changed tab behind, closed from the second.
    await runAction(shell, 'tab.pin');
    await openTab(shell, `${url}?behind`);
    await arrived(app, `${url}?behind`);
    await edit(app, `${url}?behind`);
    const behind = (await where(shell)).tabId!;
    await dispatch(shell, { t: 'tab.activate', windowId: (await where(shell)).windowId, nodeId: await tabIdByTitle(shell, 'Edit') });
    await clickLink(app, url, '#out');
    const peek = `${other}/edit?out`;
    await arrived(app, peek);
    await edit(app, peek);
    await runAction(shell, 'window.new');
    await expect.poll(() => shells().length).toBe(2);
    const second = shells().find((p) => p !== shell)!;
    await openTab(second, `${origin}/next?second`);
    await arrived(app, `${origin}/next?second`);
    await dispatch(second, { t: 'tab.close', windowId: (await where(second)).windowId, nodeId: behind });
    await (await leaveCard(app)).keyboard.press('Enter');
    await noCard(app);
    expect((await where(second)).tabId, 'asked in the window you were in').toBe(behind);
    expect([await typed(app, peek), await typed(app, `${url}?behind`)]).toEqual(['hi', 'hi']);
    // Both go, for the rest.
    await dispatch(second, { t: 'tab.close', windowId: (await where(second)).windowId, nodeId: behind });
    await leave(await leaveCard(app));
    await gone(app, `${url}?behind`);
    await runAction(shell, 'tab.close');
    await leave(await leaveCard(app, undefined, `on ${new URL(other).host}`));
    await gone(app, peek);

    // A changed tab, its window closed, with only a private one left.
    await edit(app, url);
    await runAction(shell, 'window.newPrivate');
    await expect.poll(() => shells().length).toBe(3);
    const hidden = shells().find((p) => p !== shell && p !== second)!;
    for (const p of [shell, second]) {
      await p.evaluate(() => void (window as unknown as ChordGlobal).chord.action.run('window.close')).catch(() => undefined);
      await expect.poll(() => p.isClosed()).toBe(true);
    }
    expect(hidden.isClosed()).toBe(false);
    const quit = () => app.evaluate(({ app: chord }) => void setTimeout(() => chord.quit(), 0));
    await quit();
    const card = await leaveCard(app);
    await expect.poll(() => card.evaluate(() => document.visibilityState)).toBe('visible');
    // A window came back for it.
    expect(shells()).toHaveLength(2);
    await card.keyboard.press('Enter');
    await noCard(app);
    expect(await typed(app, url)).toBe('hi');
    // The private window's own close is the same, where the last window is Chord's: the one that opened for the card goes too.
    if (process.platform === 'darwin') await quit();
    else {
      const came = shells().find((p) => p !== hidden)!;
      await came.evaluate(() => void (window as unknown as ChordGlobal).chord.action.run('window.close')).catch(() => undefined);
      await expect.poll(() => came.isClosed()).toBe(true);
      await hidden.evaluate(() => void (window as unknown as ChordGlobal).chord.action.run('window.close')).catch(() => undefined);
    }
    await leave(await leaveCard(app));
    await expect.poll(() => ended, { timeout: 30_000 }).toBe(true);
  } finally {
    if (!ended) await end(app);
  }
});

test('after “Don’t let this page show more”, a link you click still asks, and one to another program still opens its card', async () => {
  const program = installTestProgram();
  const { app } = await open('/links');
  const url = `${origin}/links`;
  try {
    await edit(app, url);
    const dialog = () => app.windows().find((p) => !p.isClosed() && isCard(p.url()));
    for (const n of [1, 2]) {
      await inPage(app, url, `setTimeout(() => confirm('Question ${n}'), 0); 1`);
      await expect.poll(async () => (await cards(app)).join()).toContain(`Question ${n}`);
      if (n === 2) await dialog()!.getByRole('checkbox').check();
      await expect(dialog()!.getByRole('button', { name: 'OK' })).toBeEnabled();
      await dialog()!.getByRole('button', { name: 'OK' }).click();
      await noCard(app);
    }
    await clickLink(app, url, '#program');
    await expect((await pageWhere(app, (u) => (u.startsWith('chord://popover') || u.includes('/popover/index.html')) && !u.includes('#menu'))).getByRole('alertdialog').filter({ hasText: program.name })).toBeVisible();
    await clickLink(app, url, '#same');
    await (await leaveCard(app)).keyboard.press('Enter');
    await noCard(app);
    // By itself, a while after your click, it brings nothing.
    await dialog()?.waitForTimeout(1200);
    await inPage(app, url, 'location.href = "/next?itself"; 1');
    await inPage(app, url, 'new Promise((done) => setTimeout(done, 900))');
    expect(await cards(app)).toEqual([]);
    expect(await typed(app, url)).toBe('hi');
  } finally {
    await end(app);
    program.remove();
  }
});

test('an extension’s tab in front of a Peek you’ve changed: it hears the tab once you leave, or that you stayed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chord-e2e-ext-'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Opener', version: '1.0' }));
  writeFileSync(join(dir, 'page.html'), '<!doctype html><title>Opener</title>');
  const { app, shell } = await open('/edit', { CHORD_LOAD_EXTENSION: dir });
  const url = `${origin}/edit`;
  try {
    const id = await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.session.extensions.getAllExtensions().find((e) => e.name === 'Opener')?.id, url);
    expect(id).toBeTruthy();
    await openTab(shell, `chrome-extension://${id}/page.html`, true);
    const opener = await pageWhere(app, (u) => u.endsWith('/page.html'));
    await runAction(shell, 'tab.pin');
    await clickLink(app, url, '#out');
    const peek = `${other}/edit?out`;
    await arrived(app, peek);
    await edit(app, peek);
    const create = () =>
      opener.evaluate(
        (u) => (chrome as unknown as { tabs: { create(o: object): Promise<{ id: number }> } }).tabs.create({ url: u, active: true }).then((tab) => typeof tab.id, (e: Error) => `refused: ${e.message}`),
        `${origin}/next?made`,
      );
    let made = create();
    await (await leaveCard(app, undefined, `on ${new URL(other).host}`)).keyboard.press('Enter');
    expect(await made).toContain('refused');
    expect([await typed(app, peek), await titleOf(app, `${origin}/next?made`)]).toEqual(['hi', null]);
    made = create();
    await leave(await leaveCard(app, undefined, `on ${new URL(other).host}`));
    expect(await made).toBe('number');
    await arrived(app, `${origin}/next?made`);
    await gone(app, peek);
  } finally {
    await end(app);
  }
});

test('⌘W while its next page loads, and Ctrl+Tab over a Peek: what’s there is still yours, and you land on the tab you meant', async () => {
  test.setTimeout(120_000);
  const { app, shell } = await open('/edit');
  const url = `${origin}/edit`;
  try {
    // A load of yours is on its way, and you've gone on typing: it's asked about as you close.
    await clickLink(app, url, '#t');
    await dispatch(shell, { t: 'tab.navigate', nodeId: (await where(shell)).tabId, url: `${origin}/slow` });
    await expect.poll(() => asked.some((line) => line === 'GET /slow')).toBe(true);
    await app.evaluate(({ webContents }, u) => {
      const c = webContents.getAllWebContents().find((x) => !x.isDestroyed() && x.mainFrame.url === u)!;
      c.focus();
      for (const keyCode of ['h', 'i']) for (const type of ['keyDown', 'char', 'keyUp'] as const) c.sendInputEvent({ type, keyCode });
    }, url);
    await expect.poll(() => inPage(app, url, 't.value')).toBe('hi');
    await runAction(shell, 'tab.close');
    await (await leaveCard(app)).keyboard.press('Enter');
    await noCard(app);
    // You stay: on the page that's there, with its address, and the load is off.
    await expect.poll(() => tabNow(shell)).toEqual({ url, loading: false });
    await shell.waitForTimeout(3500);
    expect(await typed(app, url)).toBe('hi');
    await inPage(app, url, 'dirty = false; 1');

    await dispatch(shell, { t: 'tab.navigate', nodeId: (await where(shell)).tabId, url });
    await arrived(app, url);
    for (const n of [1, 2]) {
      await openTab(shell, `${origin}/next?${n}`);
      await arrived(app, `${origin}/next?${n}`);
    }
    const second = (await where(shell)).tabId;
    await dispatch(shell, { t: 'tab.activate', windowId: (await where(shell)).windowId, nodeId: await tabIdByTitle(shell, 'Edit') });
    await runAction(shell, 'tab.pin');
    await clickLink(app, url, '#out');
    const peek = `${other}/edit?out`;
    await arrived(app, peek);
    await edit(app, peek);
    const ctrlUp = (at: string) => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL().startsWith(u))!.sendInputEvent({ type: 'keyUp', keyCode: 'Control' }), at);
    await runAction(shell, 'tab.recentNext');
    const over = await leaveCard(app, undefined, `on ${new URL(other).host}`);
    // You let Ctrl go with the card up, which has the keyboard.
    await ctrlUp('chord://dialog');
    await leave(over);
    await gone(app, peek);
    expect((await where(shell)).tabId).toBe(second);
    // The cycle is over: another Ctrl let go moves you nowhere.
    const first = await tabIdByTitle(shell, 'Edit');
    await dispatch(shell, { t: 'tab.activate', windowId: (await where(shell)).windowId, nodeId: first });
    await ctrlUp(url);
    await aMoment(shell);
    expect((await where(shell)).tabId).toBe(first);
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
    else await expect.poll(() => ended, { timeout: 60_000 }).toBe(true);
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
      await shot(app, `leave-one-${mode}.png`);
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
      await shot(app, `leave-many-${mode}.png`);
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
