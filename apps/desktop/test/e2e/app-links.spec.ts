/**
 * Links that open another program (#712, docs/decisions/S22-app-links): Chord's own card asks, names the site that really asked,
 * and only the person's yes opens the link, in a program of the test's own (test-program.ts). And an address like that is never
 * loaded in a page by Chord itself, which Electron would ask about in the name of the page that's there (main/load-gate.ts).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { clickLink, isOverlay, runAction } from './a11y-kit';
import { failOnMainErrors, watchForMainErrors } from './main-errors';
import { systemPointer, systemPointerAvailable, type SystemPointer } from './system-pointer';
import { installTestProgram, KIND as OPENS, type TestProgram } from './test-program';

const appDir = resolve(import.meta.dirname, '../..');
/** A kind no program has: were one asked for after all, nothing could open. */
const KIND = 'testnothing';

failOnMainErrors();

let server: Server;
let origin: string;
let other: string;
let program: TestProgram;
test.beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/to') return void res.writeHead(302, { location: url.searchParams.get('u')! }).end();
    const pages: Record<string, string> = {
      '/': `<title>Page</title><a id="own" href="${KIND}:own">open</a>`,
      '/join': `<title>Join</title><button id="more">Join again</button><script>let n = 0; const go = () => { location.href = '${OPENS}:meeting?n=' + ++n; }; go(); more.onclick = go;</script>`,
      '/links': `<title>Links</title><a id="link" href='${OPENS}:a b"c&d=$(e)'>open</a><a id="away" href="${other}/to?u=${OPENS}:sent">away</a><a id="none" href="${KIND}:x">none</a><a id="refused" href="ssh://example.com">ssh</a><a id="blank" target="_blank" rel="noreferrer" href="${OPENS}:blank">blank</a><button id="sized" onclick="window.open('${OPENS}:sized', 'n', 'width=200,height=200')">sized</button><a id="mail" href="mailto:a@example.com?subject=Hi,attachment=/etc/passwd&attach=/etc/passwd">mail</a><button id="where" onclick="navigator.geolocation.getCurrentPosition(() => {}, () => {})">where</button><button id="full" onclick="document.documentElement.requestFullscreen()">full</button>`,
      '/opens': `<title>Opens</title><button id="open" onclick="window.open('/join'); setTimeout(() => { location.href = '${OPENS}:opener'; }, 1500)">open</button>`,
      '/frames': `<title>Frames</title><iframe src="${other}/frame"></iframe>`,
      // The pinned tab tries the same click's ask a moment after its link opened Peek (#904, Neon's B1): it's Peek's page's.
      '/pin': `<title>Pin</title><a id="away" href="${other}/peek" style="display:block;padding:40px" onclick="setTimeout(() => { location.href = '${OPENS}:pin'; document.title = 'Asked'; }, 1000)">away</a>`,
      // Peek's page's links that want a new tab or a window (#904, Neon's verify S1): asked about over Peek, as a tab's are.
      '/pin-new': `<title>Pin new</title><a id="away" href="${other}/peek-new" style="display:block;padding:40px">away</a>`,
      '/peek-new': `<title>Peek new</title><p id="ready" style="padding:20px" onmousedown="document.title = 'Ready'">ready</p><a id="blank" target="_blank" rel="noreferrer" href="${OPENS}:peek-blank" style="display:block;padding:20px">blank</a><button id="win" style="padding:20px" onclick="window.open('${OPENS}:peek-window')">window</button>`,
      '/peek': `<title>Peek</title><button id="again">Join</button><script>const go = () => { location.href = '${OPENS}:peek'; }; go(); again.onclick = go;</script>`,
      // A mini window's page that asks, then asks something of its own before the card can come (#904, Neon's B3).
      '/mini-alert': `<title>Alert</title><script>location.href = '${OPENS}:alert'; alert('Wait for me');</script>`,
      // Another site's frame that asks by itself, in a mini window (#904): refused, as in a tab.
      '/mini-frame': `<title>Framed</title><iframe src="${other}/auto-frame"></iframe>`,
      '/auto-frame': `<script>location.href = '${OPENS}:framed';</script>`,
      '/frame': `<a id="own" href="${OPENS}:frame">own</a><br><a id="top" target="_top" href="${OPENS}:top">top</a><br><a id="blank" target="_blank" href="${OPENS}:blank">blank</a>`,
    };
    // A navigation that never commits, and one that never ends.
    if (url.pathname === '/nothing') return void res.writeHead(204).end();
    if (url.pathname === '/hang') return;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(pages[url.pathname] ?? '<title>Other</title>');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  other = `http://other.localhost:${(server.address() as AddressInfo).port}`;
  program = installTestProgram();
});
test.afterAll(() => {
  server.closeAllConnections();
  server.close();
  program.remove();
});

async function launch(profile: string, home = '/', more: string[] = []): Promise<ElectronApplication> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_E2E_HOOKS: '1', CHORD_HOME_URL: `${origin}${home}` };
  delete env['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, ...more], env, cwd: appDir }));
}

async function pageWhere(app: ElectronApplication, match: (url: string) => boolean): Promise<Page> {
  await expect.poll(() => app.windows().some((p) => match(p.url())), { timeout: 30_000 }).toBe(true);
  return app.windows().find((p) => match(p.url()))!;
}
const isShell = (url: string) => url.startsWith('chord://shell') || url.includes('/shell/index.html');

type State = object;
type Chord = { chord: { state: { snapshot(): Promise<{ state: State; windowId: string }>; dispatch(command: unknown): Promise<void> } } };
const dispatch = (shell: Page, command: object) => shell.evaluate(async (c) => {
  const { state } = (window as unknown as Chord).chord;
  const { windowId } = await state.snapshot();
  await state.dispatch({ ...c, windowId });
}, command);

test('an address for another program is never loaded by Chord itself: the page there is never said to have asked', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')));
  try {
    const tab = await pageWhere(app, (url) => url === `${origin}/`);
    await tab.waitForLoadState('load');
    // What Electron asks, in the tabs' session, in place of Chord's own answer (no, always).
    await app.evaluate(({ webContents }, at) => {
      const asked: string[] = ((globalThis as unknown as { asked712: string[] }).asked712 = []);
      webContents.getAllWebContents().find((c) => c.getURL() === at)!.session.setPermissionRequestHandler((_contents, permission, answer, details) => {
        asked.push(`${permission} ${(details as { externalURL?: string }).externalURL ?? ''}`);
        answer(false);
      });
    }, `${origin}/`);
    const asked = () => app.evaluate(() => (globalThis as unknown as { asked712: string[] }).asked712);

    // A load from anywhere in main, with Chord's own kind too (it isn't one in a page's session).
    const refused = await app.evaluate(
      async ({ webContents }, { at, kind }) => {
        const page = webContents.getAllWebContents().find((c) => c.getURL() === at)!;
        return await Promise.all([`${kind}:main`, 'chord://shell/index.html', `view-source:${kind}:x`, 'steam://a<b'].map((url) => page.loadURL(url).then(() => 'loaded', (error: Error) => error.message)));
      },
      { at: `${origin}/`, kind: KIND },
    );
    for (const message of refused) expect(message).toContain('Not loaded');

    // The page is still there, and its own link does ask: what's heard is heard.
    expect(tab.url()).toBe(`${origin}/`);
    await tab.locator('#own').click();
    await expect.poll(asked).toContain(`openExternal ${KIND}:own`);
    expect(await asked()).toEqual([`openExternal ${KIND}:own`]);
  } finally {
    await app.close();
  }
});

const isPopover = (url: string) => url.startsWith('chord://popover') || (url.includes('/popover/index.html') && !url.includes('#menu'));
const cardsIn = async (app: ElectronApplication) => (await pageWhere(app, (url) => isPopover(url) && !url.includes('#menu'))).getByRole('alertdialog');
/** A card's buttons do nothing for its first moment (asking.ts' DEAD_MS). */
const MEANT_MS = 700;
/** Long enough for a card that were to come. */
const NONE_MS = 600;

test('a join page: asked once by itself, then only for a click; the program gets the link on a yes, whole and safe', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/join');
  try {
    const tab = await pageWhere(app, (url) => url === `${origin}/join`);
    const card = await cardsIn(app);
    await expect(card).toContainText(`Open ${program.name}?`);
    await expect(card).toContainText(`${new URL(origin).host} wants to open this app.`);
    await card.page().waitForTimeout(MEANT_MS);
    // The system has an icon for it, on each (its own file's on Linux, where Chord finds it itself).
    await expect(card.locator('img')).toHaveAttribute('src', /^data:image/, { timeout: 15_000 });
    await card.page().screenshot({ path: 'test-results/captures/app-link-card.png' }).catch(() => undefined);
    const before = program.got().length;
    await card.getByRole('button', { name: `Open ${program.name}` }).click();
    await expect(card).toHaveCount(0);
    await expect.poll(() => program.got().slice(before), { timeout: 15_000 }).toEqual([`${OPENS}:meeting?n=1`]);
    // It reloads, and asks again: the person gave nothing for that.
    await tab.evaluate(() => void (document.title = 'Old'));
    await tab.evaluate(() => location.reload());
    // Not its load event: the page is on its way again by then.
    await expect(tab).toHaveTitle('Join');
    await tab.waitForTimeout(NONE_MS);
    await expect(card).toHaveCount(0);
    // A click does. Not now, and that program is quiet for the page, however often it's clicked.
    await tab.locator('#more').click();
    await expect(card).toBeVisible();
    await card.page().waitForTimeout(MEANT_MS);
    await card.getByRole('button', { name: 'Not now' }).click();
    await expect(card).toHaveCount(0);
    await tab.locator('#more').click();
    await tab.waitForTimeout(NONE_MS);
    await expect(card).toHaveCount(0);
    expect(program.got().length).toBe(before + 1);
    expect(tab.url()).toBe(`${origin}/join`);
  } finally {
    await app.close();
  }
});

test('whose link it is: a redirect’s own site; never another site’s frame, its page sent off, or a new tab; and what’s refused does nothing', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/links');
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${origin}/links`);
    await tab.waitForLoadState('load');
    const card = await cardsIn(app);
    const before = program.got().length;
    // The other site sent the person there: it's the one named.
    await tab.locator('#away').click();
    await expect(card).toContainText(`${new URL(other).host} wants to open this app.`);
    // A click right as the card comes isn't an answer to it.
    await card.page().waitForTimeout(MEANT_MS);
    await card.getByRole('button', { name: 'Not now' }).click();
    // The page's own, as the program gets it. Another document: that *Not now* was for this one, whichever site it's sent through.
    await tab.reload();
    await tab.locator('#link').click();
    await expect(card).toContainText(`${new URL(origin).host} wants to open this app.`);
    await card.page().waitForTimeout(MEANT_MS);
    await card.getByRole('button', { name: `Open ${program.name}` }).click();
    await expect.poll(() => program.got().slice(before), { timeout: 15_000 }).toEqual([`${OPENS}:a%20b%22c&d=$(e)`]);
    // A mail link, where the system's own way could take its words for a file to attach (main/app-links/open.ts).
    if (process.platform === 'linux') {
      await tab.locator('#mail').click();
      await expect(card).toContainText(`Open ${program.name}?`);
      await card.page().waitForTimeout(MEANT_MS);
      await card.getByRole('button', { name: `Open ${program.name}` }).click();
      await expect.poll(() => program.got().slice(before + 1), { timeout: 15_000 }).toEqual(['mailto:a@example.com?subject=Hi%2Cattachment=%2Fetc%2Fpasswd']);
    }
    const after = program.got().length;
    // A kind that's never opened: nothing at all.
    await tab.locator('#refused').click();
    await tab.waitForTimeout(NONE_MS);
    await expect(card).toHaveCount(0);

    const windowId = await shell.evaluate(async () => (await (window as unknown as Chord).chord.state.snapshot()).windowId);
    await shell.evaluate((c) => (window as unknown as Chord).chord.state.dispatch(c), { t: 'tab.open', windowId, url: `${origin}/frames` });
    const frames = await pageWhere(app, (url) => url === `${origin}/frames`);
    const frame = frames.frameLocator('iframe');
    for (const id of ['own', 'top', 'blank']) {
      await frame.locator(`#${id}`).click();
      await frames.waitForTimeout(NONE_MS);
      await expect(card, id).toHaveCount(0);
    }
    expect(program.got().length).toBe(after);
    expect(frames.url()).toBe(`${origin}/frames`);
  } finally {
    await app.close();
  }
});

/** From here on the cards' wait (Popover.tsx' SETTLE_MS) ends when the test says (`settle`), so what's clicked early is early on a slow computer too. */
const holdSettling = (popover: Page) => popover.evaluate(() => {
  const held = new Map<number, () => void>();
  const { setTimeout: later, clearTimeout: never } = window;
  let last = 0;
  Object.assign(window, {
    settle: () => [...held.values()].forEach((done) => done()),
    setTimeout: (done: () => void, ms?: number) => (ms === 500 ? (held.set(--last, done), last) : later(done, ms)),
    clearTimeout: (id: number) => void (held.delete(id) || never(id)),
  });
});
const settle = (popover: Page) => expect.poll(() => popover.evaluate(() => ((window as unknown as { settle(): void }).settle(), document.querySelectorAll('[data-settling]').length))).toBe(0);

test('a card a page brings, or takes away, under a click: nothing’s answered till it has been there a moment (#765)', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/links');
  try {
    const tab = await pageWhere(app, (url) => url === `${origin}/links`);
    await tab.waitForLoadState('load');
    const cards = await cardsIn(app);
    const popover = cards.page();
    await holdSettling(popover);
    const link = cards.filter({ hasText: `Open ${program.name}?` });
    const permission = cards.filter({ hasText: 'wants to' }).filter({ has: popover.getByRole('button', { name: 'Allow', exact: true }) });
    const button = (name: string) => popover.getByRole('button', { name, exact: true });
    const hit = async (name: string) => {
      const at = (await button(name).boundingBox())!;
      await popover.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    };
    const before = program.got().length;

    // The card comes as the person clicks, or presses Enter.
    await tab.locator('#link').focus();
    await tab.keyboard.press('Enter');
    await expect(link).toBeVisible();
    await hit(`Open ${program.name}`);
    await tab.keyboard.press('Enter');
    await popover.waitForTimeout(MEANT_MS);
    // Chord's own wait in main is over: it's the card that takes no click yet.
    await hit(`Open ${program.name}`);
    await popover.waitForTimeout(NONE_MS);
    await expect(link).toBeVisible();
    expect(program.got().length).toBe(before);
    await settle(popover);

    // The window's size changes, and the cards move with it: not where they were.
    await app.evaluate(({ BaseWindow }) => {
      const w = BaseWindow.getAllWindows().find((one) => one.isVisible())!;
      const [width, height] = w.getSize();
      w.setSize(width! - 80, height!);
    });
    await expect(popover.locator('[data-settling]')).toHaveCount(1);
    await settle(popover);

    // With it up, the page asks for something: *Allow* comes where it was.
    await tab.evaluate(() => document.getElementById('where')!.click());
    await expect(permission).toBeVisible();
    await hit('Allow');
    await popover.waitForTimeout(NONE_MS);
    await expect(permission).toBeVisible();
    await expect(link).toBeVisible();
    await settle(popover);

    // Both up, the page takes the permission's away with a navigation that never commits: *Open* is where *Allow* was.
    const allow = (await button('Allow').boundingBox())!;
    await tab.evaluate(() => { location.href = '/nothing'; });
    await expect(permission).toHaveCount(0);
    await expect(link).toBeVisible();
    await popover.mouse.click(allow.x + allow.width / 2, allow.y + allow.height / 2);
    await hit(`Open ${program.name}`);
    await popover.waitForTimeout(NONE_MS);
    expect(program.got().length).toBe(before);
    // And then it takes the person's.
    await settle(popover);
    await hit(`Open ${program.name}`);
    await expect.poll(() => program.got().slice(before), { timeout: 15_000 }).toEqual([`${OPENS}:a%20b%22c&d=$(e)`]);
  } finally {
    await app.close();
  }
});

test('a permission’s card under a page that fills the screen: no click is its own till a moment after it comes out from under it (#765)', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/links');
  try {
    const tab = await pageWhere(app, (url) => url === `${origin}/links`);
    await tab.waitForLoadState('load');
    const card = await cardsIn(app);
    const popover = card.page();
    await holdSettling(popover);
    await tab.locator('#full').click();
    await expect.poll(() => tab.evaluate(() => document.fullscreenElement !== null)).toBe(true);
    await tab.evaluate(() => document.getElementById('where')!.click());
    await expect(card).toContainText('wants to');
    // Long enough there, unseen.
    await settle(popover);
    await tab.evaluate(() => document.exitFullscreen());
    await expect(popover.locator('[data-settling]')).toHaveCount(1);
    const allow = (await card.getByRole('button', { name: 'Allow', exact: true }).boundingBox())!;
    await popover.mouse.click(allow.x + allow.width / 2, allow.y + allow.height / 2);
    await popover.waitForTimeout(NONE_MS);
    await expect(card).toBeVisible();
    await settle(popover);
    await card.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(card).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('a card waits for its window, goes as the person goes elsewhere, and a tab its page opened has no ask of its own', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/opens');
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${origin}/opens`);
    await tab.waitForLoadState('load');
    const card = await cardsIn(app);
    const active = () => shell.evaluate(async () => {
      const { state, windowId } = (await (window as unknown as Chord).chord.state.snapshot()) as unknown as { state: { windows: Record<string, { activeChordId: string; activeTab: Record<string, string> }> }; windowId: string };
      const w = state.windows[windowId]!;
      return w.activeTab[w.activeChordId]!;
    });
    const first = await active();
    // One click: a new tab, which asks by itself, and its opener, which asks after.
    await tab.locator('#open').click();
    await expect(card).toContainText(`Open ${program.name}?`);
    const second = await active();
    expect(second).not.toBe(first);
    await tab.waitForTimeout(2000);
    await dispatch(shell, { t: 'tab.activate', nodeId: first });
    await tab.waitForTimeout(NONE_MS);
    await expect(card).toHaveCount(0);
    await dispatch(shell, { t: 'tab.activate', nodeId: second });
    await expect(card).toBeVisible();

    // Headless Weston has no minimizing.
    if (!process.env['WAYLAND_DISPLAY']) {
      const window = (how: 'minimize' | 'restore') => app.evaluate(({ BaseWindow }, how) => {
        const all = BaseWindow.getAllWindows().filter((w) => w.isMinimized() || w.isVisible());
        for (const w of all) w[how]();
      }, how);
      await window('minimize');
      await expect(card).toHaveCount(0);
      await window('restore');
      await expect(card).toBeVisible();
    }

    // Another address, and Back: gone at once, though the page is still there.
    await dispatch(shell, { t: 'tab.navigate', nodeId: second, url: `${origin}/hang` });
    await expect(card).toHaveCount(0);
    expect(app.windows().some((p) => p.url() === `${origin}/join`)).toBe(true);
    await dispatch(shell, { t: 'tab.navigate', nodeId: first, url: `${origin}/second` });
    await dispatch(shell, { t: 'tab.activate', nodeId: first });
    await pageWhere(app, (url) => url === `${origin}/second`);
    await dispatch(shell, { t: 'tab.open', url: `${OPENS}:typed` });
    await expect(card).toContainText('You entered this address.');
    await shell.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(card).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('a link that wants a new tab or a window, as many mail links do: asked about the same, and neither is made', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/links');
  try {
    const tab = await pageWhere(app, (url) => url === `${origin}/links`);
    await tab.waitForLoadState('load');
    const card = await cardsIn(app);
    const before = program.got().length;
    const pages = () => app.evaluate(({ webContents, BaseWindow }) => [webContents.getAllWebContents().length, BaseWindow.getAllWindows().length]);
    const had = await pages();
    for (const [i, id] of ['blank', 'sized'].entries()) {
      await tab.locator(`#${id}`).click();
      await expect(card, id).toContainText(`${new URL(origin).host} wants to open this app.`);
      await expect.poll(pages, id).toEqual(had);
      await card.page().waitForTimeout(MEANT_MS);
      await card.getByRole('button', { name: `Open ${program.name}` }).click();
      await expect.poll(() => program.got().slice(before).at(i), { timeout: 15_000 }).toBe(`${OPENS}:${id}`);
    }
    // A loop, and a page that uses the one made for its link as a way to another: no window and no page is left, and one card.
    await tab.evaluate((url) => {
      const go = document.createElement('button');
      go.id = 'loop';
      go.textContent = 'loop';
      go.onclick = () => {
        for (let i = 0; i < 20; i++) {
          const made = window.open(`${url}:loop${i}`, '', i % 2 ? 'width=200' : '');
          try {
            made?.open('/second', '', 'width=200');
            made?.document.write('<script>open("/second", "", "width=200")</' + 'script>');
          } catch {
            // None was made, or it's gone.
          }
        }
      };
      document.body.append(go);
    }, OPENS);
    // Heard as it's made: one from the page that's closed goes with it, within 30 ms (measured), too soon to be found by looking.
    await app.evaluate(({ app }) => {
      const made = ((globalThis as unknown as { made779: number[] }).made779 = [0]);
      app.on('browser-window-created', () => void made[0]!++);
    });
    await tab.locator('#loop').click();
    await expect(card).toHaveCount(1);
    await tab.waitForTimeout(NONE_MS);
    expect(await app.evaluate(() => (globalThis as unknown as { made779: number[] }).made779)).toEqual([0]);
    expect(await pages()).toEqual(had);
    expect(tab.url()).toBe(`${origin}/links`);
  } finally {
    await app.close();
  }
});

for (const how of ['alert', 'print'] as const) test(`${how}() on the page made for such a link: no box of the system’s, and Chord and the page go on`, async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/links');
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${origin}/links`);
    await tab.waitForLoadState('load');
    const card = await cardsIn(app);
    // Playwright answers a page's dialog as it opens, box or not: what Electron would show is what's counted. Nothing answers a
    // real one, which on macOS would hold all of Chord. `print` goes no such way: for it, only that all goes on is checked.
    await app.evaluate(({ dialog }) => {
      const shown: string[] = ((globalThis as unknown as { shown779: string[] }).shown779 = []);
      dialog.showMessageBox = (async (...args: unknown[]) => (shown.push(JSON.stringify(args.at(-1))), { response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    });
    await tab.evaluate(([url, how]) => {
      const go = document.createElement('button');
      go.id = 'go';
      go.textContent = 'go';
      go.onclick = () => {
        const made = window.open(`${url}:${how}`)!;
        document.title = made ? 'made' : 'none';
        made[how as 'print']();
      };
      document.body.prepend(go);
    }, [OPENS, how] as const);
    await tab.locator('#go').click({ noWaitAfter: true });
    await expect(card).toBeVisible();
    await expect(tab).toHaveTitle('made');
    expect(await app.evaluate(() => (globalThis as unknown as { shown779: string[] }).shown779)).toEqual([]);
    await dispatch(shell, { t: 'tab.open', url: `${origin}/second` });
    await (await pageWhere(app, (url) => url === `${origin}/second`)).waitForLoadState('load');
    expect(await tab.evaluate(() => document.title)).toBe('made');
  } finally {
    await app.close();
  }
});

test('the page keeps the keyboard after a click on such a link, though another page is made and closed', async () => {
  test.skip(process.platform !== 'linux' || !systemPointerAvailable, 'needs a key a test can press: X11 with xdotool');
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/links');
  let pointer: SystemPointer | undefined;
  try {
    const tab = await pageWhere(app, (url) => url === `${origin}/links`);
    await tab.waitForLoadState('load');
    // Once there's a window to place it in.
    pointer = await systemPointer(app);
    const card = await cardsIn(app);
    await tab.evaluate(() => addEventListener('keydown', (e) => { document.title += e.key; }));
    const view = await app.evaluate(({ BaseWindow }, url) => {
      const pages = BaseWindow.getAllWindows().flatMap((w) => w.contentView.children) as Electron.WebContentsView[];
      return pages.find((v) => v.webContents?.getURL() === url)!.getBounds();
    }, `${origin}/links`);
    let title = 'Links';
    for (const id of ['link', 'blank', 'sized']) {
      const at = (await tab.locator(`#${id}`).boundingBox())!;
      await pointer.move(view.x + at.x + at.width / 2, view.y + at.y + at.height / 2);
      await pointer.down();
      await pointer.up();
      await expect(card, id).toBeVisible();
      execFileSync('xdotool', ['key', 'k']);
      title += 'k';
      await expect(tab, id).toHaveTitle(title);
      // Answered with no *Not now*, which would keep the next one quiet.
      await card.page().waitForTimeout(MEANT_MS);
      await card.getByRole('button', { name: `Open ${program.name}` }).click();
      await expect(card, id).toHaveCount(0);
    }
  } finally {
    pointer?.close();
    await app.close();
  }
});

test('a page that fills the screen has no card over it, which it could draw itself: the card comes as that ends', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/links');
  try {
    const tab = await pageWhere(app, (url) => url === `${origin}/links`);
    await tab.waitForLoadState('load');
    const card = await cardsIn(app);
    await tab.locator('#full').click();
    await expect.poll(() => tab.evaluate(() => document.fullscreenElement !== null)).toBe(true);
    await tab.waitForTimeout(500);
    await tab.locator('#link').click();
    await tab.waitForTimeout(NONE_MS);
    await expect(card).toHaveCount(0);
    await tab.evaluate(() => document.exitFullscreen());
    await expect(card).toContainText(`Open ${program.name}?`);
  } finally {
    await app.close();
  }
});

test('no app for a link; a card that goes with its page and waits for its tab; an address the person enters', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/links');
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${origin}/links`);
    await tab.waitForLoadState('load');
    const card = await cardsIn(app);
    const before = program.got().length;
    await tab.locator('#none').click();
    await expect(card).toContainText('No app opens this link');
    await expect(card).toContainText(`tried to open a “${KIND}” link`);
    await card.page().waitForTimeout(MEANT_MS);
    await card.page().screenshot({ path: 'test-results/captures/app-link-none.png' }).catch(() => undefined);
    await card.getByRole('button', { name: 'OK' }).click();
    await expect(card).toHaveCount(0);

    // Off with its tab, back with it, and gone with its page.
    await tab.locator('#link').click();
    await expect(card).toBeVisible();
    const open = (url: string) => dispatch(shell, { t: 'tab.open', url });
    const ids = () => shell.evaluate(async () => {
      const { state, windowId } = (await (window as unknown as Chord).chord.state.snapshot()) as unknown as { state: { windows: Record<string, { activeChordId: string; activeTab: Record<string, string> }> }; windowId: string };
      const w = state.windows[windowId]!;
      return { active: w.activeTab[w.activeChordId]!, windowId };
    });
    const first = (await ids()).active;
    await open(`${origin}/second`);
    await expect(card).toHaveCount(0);
    await dispatch(shell, { t: 'tab.activate', nodeId: first });
    await expect(card).toBeVisible();
    await tab.evaluate((url) => { location.href = url; }, `${origin}/elsewhere`);
    await expect(card).toHaveCount(0);

    // Typed for a new tab: asked over this one, and no tab is left with it.
    // Electron's own pages: Playwright's list (app.windows()) can take in one it had missed meanwhile (measured on Windows CI).
    const tabs = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => !c.isDestroyed()).length);
    /** Each of Chord's pages: its address, and the view that shows it, in which window, whether visible (for a failure). */
    const pages = () =>
      app.evaluate(({ BaseWindow, webContents }) => {
        const views = BaseWindow.getAllWindows().flatMap((w) => (w.contentView.children as Electron.WebContentsView[]).map((v) => ({ w: w.id, v })));
        return webContents
          .getAllWebContents()
          .map((c) => {
            const at = views.find(({ v }) => v.webContents === c);
            return `${c.id} ${c.getType()} ${c.getURL() || '(blank)'} ${at ? `in window ${at.w}, ${at.v.getVisible() ? 'visible' : 'hidden'} at ${JSON.stringify(at.v.getBounds())}` : 'in no window'}${c.isDestroyed() ? ', destroyed' : ''}`;
          })
          .join('\n');
      });
    const pagesBefore = await pages();
    const had = await tabs();
    await open(`${OPENS}:typed`);
    await expect(card).toContainText('You entered this address.');
    expect((await ids()).active).toBe(first);
    const now = await tabs();
    if (now !== had) expect(now, `Chord's pages before:\n${pagesBefore}\nand now:\n${await pages()}`).toBe(had);
    await card.page().waitForTimeout(MEANT_MS);
    await card.getByRole('button', { name: `Open ${program.name}` }).click();
    await expect.poll(() => program.got().slice(before), { timeout: 15_000 }).toEqual([`${OPENS}:typed`]);
  } finally {
    await app.close();
  }
});

test('Peek (#904): its page asks over Peek, sharing the click that opened it; a yes opens the app, and the tab under it has no card', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/pin');
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    const pinned = await pageWhere(app, (url) => url === `${origin}/pin`);
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Pin');
    // Your click: a pinned tab's link to another site opens in Peek, and that click is Peek's page's one ask.
    await clickLink(app, `${origin}/pin`, '#away');
    const peek = overlay.getByRole('dialog', { name: /^Peek/ });
    await expect(peek).toBeVisible();
    const card = await cardsIn(app);
    await expect(card).toContainText(`Open ${program.name}?`);
    await expect(card).toContainText(`${new URL(other).host} wants to open this app.`);
    await card.page().waitForTimeout(MEANT_MS);
    const before = program.got().length;
    await card.getByRole('button', { name: `Open ${program.name}` }).click();
    await expect.poll(() => program.got().slice(before), { timeout: 15_000 }).toEqual([`${OPENS}:peek`]);
    // The pinned tab asked with the same click: that click was Peek's page's one ask, so it has no card, under Peek or after.
    await expect(pinned).toHaveTitle('Asked');
    // Peek closed: nothing waits over the tab, and Peek's page asks nothing more by itself.
    await overlay.keyboard.press('Escape');
    await expect(peek).toBeHidden();
    await card.page().waitForTimeout(NONE_MS);
    await expect(card).toHaveCount(0);
    expect(program.got().length).toBe(before + 1);
  } finally {
    await app.close();
  }
});

test('Always (#899): ticked on the card, a later click opens the app with no card and says so; Stop always, and Settings’ Remove, bring the card back', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/join');
  try {
    const tab = await pageWhere(app, (url) => url === `${origin}/join`);
    const shell = await pageWhere(app, isShell);
    const host = new URL(origin).host;
    const card = await cardsIn(app);
    const box = card.getByRole('checkbox', { name: `Always open ${program.name} from ${host}` });
    // Off at first, and there once the app's path is known.
    await expect(box).toBeVisible({ timeout: 15_000 });
    await expect(box).not.toBeChecked();
    await card.page().screenshot({ path: 'test-results/captures/app-link-always-card.png' }).catch(() => undefined);
    await card.page().waitForTimeout(MEANT_MS);
    await box.check();
    const before = program.got().length;
    await card.getByRole('button', { name: `Open ${program.name}` }).click();
    await expect.poll(() => program.got().slice(before), { timeout: 15_000 }).toEqual([`${OPENS}:meeting?n=1`]);

    // The next click: no card, the app opens, and a toast says so.
    await tab.locator('#more').click();
    await expect.poll(() => program.got().slice(before), { timeout: 15_000 }).toEqual([`${OPENS}:meeting?n=1`, `${OPENS}:meeting?n=2`]);
    await tab.waitForTimeout(NONE_MS);
    await expect(card).toHaveCount(0);
    const opened = shell.getByRole('group', { name: `Opened ${program.name}` });
    await expect(opened).toBeVisible();
    await shell.screenshot({ path: 'test-results/captures/app-link-always-toast.png' }).catch(() => undefined);
    await opened.getByRole('button', { name: 'Stop always' }).click();
    const undo = shell.getByRole('group', { name: `${host} will ask before it opens ${program.name}` });
    await expect(undo).toBeVisible();
    await undo.getByRole('button', { name: 'Undo' }).click();

    // Undo put it back: no card again. Settings lists it, and Remove takes it back.
    await tab.locator('#more').click();
    await expect.poll(() => program.got().length - before, { timeout: 15_000 }).toBe(3);
    await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('app.settings'));
    const settings = await pageWhere(app, (url) => url.startsWith('chord://settings') || url.includes('/settings/index.html'));
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Site permissions' }).click();
    await expect(settings.getByText(`Always opens ${program.name}`)).toBeVisible();
    await settings.screenshot({ path: 'test-results/captures/app-link-always-settings.png' }).catch(() => undefined);
    await settings.getByRole('button', { name: `Remove: ${origin} always opens ${program.name}` }).click();
    await expect(settings.getByText(`Always opens ${program.name}`)).toHaveCount(0);
    await settings.close();
    await tab.locator('#more').click();
    await expect(card).toBeVisible();
    expect(program.got().length - before).toBe(3);
  } finally {
    await app.close();
  }
});

test('Peek (#904): its page’s links that want a new tab or a window ask over Peek too, one for each click', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/pin-new');
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    await pageWhere(app, (url) => url === `${origin}/pin-new`);
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Pin new');
    await clickLink(app, `${origin}/pin-new`, '#away');
    await expect(overlay.getByRole('dialog', { name: /^Peek/ })).toBeVisible();
    const page = await pageWhere(app, (url) => url === `${other}/peek-new`);
    // Peek's page goes into its card once the card has grown open (window.ts' openPeek: 200 ms; it isn't on screen before, so nobody
    // can click it): a click sent to it before then reaches no window. Clicked somewhere harmless until one lands.
    await expect
      .poll(async () => {
        await clickLink(app, `${other}/peek-new`, '#ready');
        return page.title();
      })
      .toBe('Ready');
    for (const [selector, address] of [['#blank', `${OPENS}:peek-blank`], ['#win', `${OPENS}:peek-window`]] as const) {
      await clickLink(app, `${other}/peek-new`, selector);
      const card = await cardsIn(app);
      await expect(card).toContainText(`Open ${program.name}?`);
      await expect(card).toContainText(`${new URL(other).host} wants to open this app.`);
      await card.page().waitForTimeout(MEANT_MS);
      const before = program.got().length;
      await card.getByRole('button', { name: `Open ${program.name}` }).click();
      await expect.poll(() => program.got().slice(before), { timeout: 15_000 }).toEqual([address]);
      await expect(card).toHaveCount(0);
    }
  } finally {
    await app.close();
  }
});

test('a mini window (#904): its page asks in the mini window’s own card, never in the main window’s; a yes opens the app', async () => {
  // A link another app handed Chord: it opens in a mini window, which has one ask to start with.
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/', ['--single-argument', `${other}/peek`]);
  try {
    const isCard = (url: string) => url.startsWith('chord://dialog') || url.includes('/dialog/index.html');
    const card = (await pageWhere(app, isCard)).getByRole('alertdialog');
    await expect(card).toContainText(`Open ${program.name}?`);
    await expect(card).toContainText(`${new URL(other).host} wants to open this app.`);
    // Not over the main window: no popover there has a card.
    const popovers = app.windows().filter((p) => !p.isClosed() && isPopover(p.url()));
    for (const popover of popovers) await expect(popover.getByRole('alertdialog')).toHaveCount(0);
    await card.page().waitForTimeout(MEANT_MS);
    const before = program.got().length;
    await card.getByRole('button', { name: `Open ${program.name}` }).click();
    await expect.poll(() => program.got().slice(before), { timeout: 15_000 }).toEqual([`${OPENS}:peek`]);
    // Answered: its card goes, view and all.
    await expect.poll(() => app.windows().filter((p) => !p.isClosed() && isCard(p.url())).length).toBe(0);

    // Your click asks again; with the card up (it has the keyboard), ⌘W / Ctrl+W closes the mini window, as in its page
    // (Neon's S1 on #911). The card goes with it, and nothing opens.
    await clickLink(app, `${other}/peek`, '#again');
    const again = await miniAppCard(app);
    await again.page().waitForTimeout(MEANT_MS);
    // To the card's own page, as the keyboard would: Chord's shortcuts are heard before a page gets the key.
    await app.evaluate(({ webContents }, mac) => {
      const cards = webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.getURL().startsWith('chord://dialog'));
      const card = cards.find((w) => w.isFocused()) ?? cards[0]!;
      card.sendInputEvent({ type: 'keyDown', keyCode: 'W', modifiers: [mac ? 'meta' : 'control'] });
    }, process.platform === 'darwin');
    await expect.poll(() => app.windows().some((p) => !p.isClosed() && p.url() === `${other}/peek`)).toBe(false);
    await noMiniAppCard(app);
    // Its card's page has gone: a plain timer, not that page's (Neon's N on #911 r2).
    await new Promise((done) => setTimeout(done, NONE_MS));
    expect(program.got().length).toBe(before + 1);
  } finally {
    await app.close();
  }
});

const isDialog = (url: string) => url.startsWith('chord://dialog') || url.includes('/dialog/index.html');
/** What every card over a mini window's page says now: its page's questions and its app-link card. */
const miniCards = async (app: ElectronApplication): Promise<string[]> => {
  const said: string[] = [];
  for (const p of app.windows()) {
    if (p.isClosed() || !isDialog(p.url())) continue;
    said.push(...(await p.getByRole('alertdialog').allTextContents().catch(() => [])));
  }
  return said;
};
/** The mini window's app-link card, once it's there. */
const miniAppCard = async (app: ElectronApplication) => {
  const asks = `Open ${program.name}?`;
  await expect.poll(async () => (await miniCards(app)).some((t) => t.includes(asks)), { timeout: 15_000 }).toBe(true);
  for (const p of app.windows()) {
    if (p.isClosed() || !isDialog(p.url())) continue;
    const card = p.getByRole('alertdialog').filter({ hasText: asks });
    if ((await card.count()) > 0) return card;
  }
  throw new Error('no app-link card');
};
const noMiniAppCard = async (app: ElectronApplication) => {
  await expect.poll(async () => (await miniCards(app)).some((t) => t.includes(`Open ${program.name}?`))).toBe(false);
};
/** The mini window's own OS window (the one without Chord's shell), minimized or restored. */
const miniWindow = (app: ElectronApplication, how: 'minimize' | 'restore') =>
  app.evaluate(({ BaseWindow, BrowserWindow }, how) => {
    const shells = new Set(BrowserWindow.getAllWindows().map((w) => w.id));
    for (const w of BaseWindow.getAllWindows()) if (!shells.has(w.id) && w.contentView.children.length > 1) w[how]();
  }, how);

test('a mini window (#904): a page’s own question and the app-link card never show together; the card follows the window, and its page’s full screen', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/', ['--single-argument', `${other}/mini-alert`]);
  try {
    // The page asked, then put up a question of its own: that's shown, and the app-link card waits under it.
    await expect.poll(async () => (await miniCards(app)).some((t) => t.includes('Wait for me')), { timeout: 30_000 }).toBe(true);
    await noMiniAppCard(app);
    const question = app.windows().find((p) => !p.isClosed() && isDialog(p.url()))!;
    await question.waitForTimeout(MEANT_MS);
    await question.getByRole('button', { name: 'OK' }).click();
    // Answered: the app-link card comes now (Neon's B3).
    let card = await miniAppCard(app);
    await expect(card).toContainText(`${new URL(other).host} wants to open this app.`);

    // Minimized, it goes; restored, it's back (Neon's B2). Headless Weston has no minimizing.
    if (!process.env['WAYLAND_DISPLAY']) {
      await miniWindow(app, 'minimize');
      await noMiniAppCard(app);
      await miniWindow(app, 'restore');
      card = await miniAppCard(app);
    }

    // Its page full screen: no card the page could draw over itself; back as that ends (A4). The page's own events, as Chromium
    // sends them: with a card's view over the page, requestFullscreen from a test never settles (Electron 45, X11), so what's
    // checked here is Chord's handling of them, not Chromium's.
    const fullScreen = (on: boolean) =>
      app.evaluate(({ webContents }, [url, on]) => {
        webContents.getAllWebContents().find((w) => w.getURL() === url)!.emit(on ? 'enter-html-full-screen' : 'leave-html-full-screen');
      }, [`${other}/mini-alert`, on] as const);
    await fullScreen(true);
    await noMiniAppCard(app);
    await fullScreen(false);
    card = await miniAppCard(app);

    // Not now, from its keys: Escape. The card goes, and nothing opens.
    const before = program.got().length;
    await card.page().waitForTimeout(MEANT_MS);
    // The card answers on the key's way down and goes: its key up may find it gone.
    await card.page().keyboard.press('Escape').catch(() => undefined);
    await noMiniAppCard(app);
    // Its card's page has gone: a plain timer, not that page's (Neon's N on #911 r2).
    await new Promise((done) => setTimeout(done, NONE_MS));
    expect(program.got().length).toBe(before);
  } finally {
    await app.close();
  }
});

test('a mini window (#904) moved to a chord while its card is up: the card comes over the tab, and a yes opens the app', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/', ['--single-argument', `${other}/peek`]);
  try {
    await miniAppCard(app);
    // Open in (⌘↵ / Ctrl+Enter, in its page).
    await app.evaluate(({ webContents }, [url, mac]) => {
      const page = webContents.getAllWebContents().find((w) => w.getURL() === url)!;
      page.sendInputEvent({ type: 'keyDown', keyCode: 'Return', modifiers: [mac ? 'meta' : 'control'] });
    }, [`${other}/peek`, process.platform === 'darwin'] as const);
    await noMiniAppCard(app);
    const card = await cardsIn(app);
    await expect(card).toContainText(`Open ${program.name}?`);
    await card.page().waitForTimeout(MEANT_MS);
    const before = program.got().length;
    await card.getByRole('button', { name: `Open ${program.name}` }).click();
    await expect.poll(() => program.got().slice(before), { timeout: 15_000 }).toEqual([`${OPENS}:peek`]);
  } finally {
    await app.close();
  }
});

test('a mini window (#904): another site’s frame in its page asks nobody, as in a tab', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')), '/', ['--single-argument', `${origin}/mini-frame`]);
  try {
    const page = await pageWhere(app, (url) => url === `${origin}/mini-frame`);
    await expect.poll(() => app.windows().some((p) => p.url() === `${other}/auto-frame`) || page.frames().some((f) => f.url().startsWith(`${other}/auto-frame`))).toBe(true);
    await page.waitForTimeout(1500);
    expect(await miniCards(app)).toEqual([]);
    const popovers = app.windows().filter((p) => !p.isClosed() && isPopover(p.url()));
    for (const popover of popovers) await expect(popover.getByRole('alertdialog')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('Always in a private window (#899): kept for that window alone, never in Settings, and gone as it closes', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')));
  try {
    const shell = await pageWhere(app, isShell);
    const host = new URL(origin).host;
    const run = (on: Page, action: string) => on.evaluate((a) => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run(a), action);
    const privately = async () => {
      const known = app.windows().filter((p) => isShell(p.url()));
      await run(shell, 'window.newPrivate');
      await expect.poll(() => app.windows().filter((p) => !p.isClosed() && isShell(p.url())).length, { timeout: 20_000 }).toBe(known.filter((p) => !p.isClosed()).length + 1);
      const own = app.windows().find((p) => !p.isClosed() && isShell(p.url()) && !known.includes(p))!;
      await own.evaluate(async (url) => {
        const { state } = (window as unknown as Chord).chord;
        const { windowId } = await state.snapshot();
        await state.dispatch({ t: 'tab.open', windowId, url });
      }, `${origin}/join`);
      return own;
    };
    const cards = () => app.windows().filter((p) => !p.isClosed() && isPopover(p.url())).map((p) => p.getByRole('alertdialog'));
    const cardSaying = async () => {
      let found: ReturnType<Page['getByRole']> | undefined;
      await expect.poll(async () => {
        for (const card of cards()) if ((await card.count()) > 0) return Boolean((found = card));
        return false;
      }, { timeout: 20_000 }).toBe(true);
      return found!;
    };
    const own = await privately();
    const card = await cardSaying();
    const box = card.getByRole('checkbox', { name: `Always open ${program.name} from ${host}` });
    await expect(box).toBeVisible({ timeout: 15_000 });
    await card.page().waitForTimeout(MEANT_MS);
    await box.check();
    const before = program.got().length;
    await card.getByRole('button', { name: `Open ${program.name}` }).click();
    await expect.poll(() => program.got().length - before, { timeout: 15_000 }).toBe(1);
    // A click there: no card, it opens, and says so in that window.
    const tab = app.windows().find((p) => !p.isClosed() && p.url() === `${origin}/join`)!;
    await tab.locator('#more').click();
    await expect.poll(() => program.got().length - before, { timeout: 15_000 }).toBe(2);
    await expect(own.getByRole('group', { name: `Opened ${program.name}` })).toBeVisible();
    // Never in Settings: those are the saved ones.
    await run(shell, 'app.settings');
    const settings = await pageWhere(app, (url) => url.startsWith('chord://settings') || url.includes('/settings/index.html'));
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Site permissions' }).click();
    await expect(settings.getByText(`Always opens ${program.name}`)).toHaveCount(0);
    await settings.close();
    // Closed, and a new private window asks again.
    await run(own, 'window.close').catch(() => undefined);
    await expect.poll(() => own.isClosed()).toBe(true);
    await privately();
    await expect(await cardSaying()).toContainText(`Open ${program.name}?`);
    expect(program.got().length - before).toBe(2);
  } finally {
    await app.close();
  }
});
