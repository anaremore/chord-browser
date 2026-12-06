/**
 * What a page asks (`alert`, `confirm`, `prompt`) in a tab of yours (#240): Chord's own card over that page, never a
 * native box. Who it says is asking; a page that asks again and again; a tab behind, closed, sent elsewhere or crashed
 * while it asks; a split, Peek, a mini window, a popup and a private window; and the frame that goes while it asks, which
 * used to end Chord with a debugger on the tab (#738).
 *
 * Playwright answers a page's dialogs itself unless a listener is there: every page here gets one that does nothing, so
 * Chord's own card is what answers. Playwright is a debugger with `Page` on, though, so the last tests run Chord, and a
 * bare Electron, with none (fixtures/page-dialogs).
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication, type Frame, type Page } from '@playwright/test';
import { appDir, audit, clickLink, dispatch, expectClean, fixtureExtension, isMini, isOverlay, isShell, launch, pageWhere, pressReal, runAction, startSite, where, type ChordGlobal, type Site } from './a11y-kit';
import { failOnMainErrors } from './main-errors';
import { systemPointer, systemPointerAvailable } from './system-pointer';

failOnMainErrors();

let site: Site;
test.beforeAll(async () => {
  site = await startSite({
    '/': '<title>Notes</title><h1>Notes</h1><button id=b onclick="document.title = `clicked`">Click</button> <a id=out href="http://localhost:{port}/other">out</a>',
    // Opens pages of its own site, which share its process: a tab, or a window of its own.
    '/family':
      '<title>Family</title><h1>Family</h1><button id=b onclick="document.title = `clicked`">Click</button> <button id=tab onclick="window.kid = window.open(`/second?kid`)">tab</button>' +
      ' <button id=window onclick="window.kid = window.open(`/second?kid`, `kid`, `width=420,height=320`)">window</button>' +
      ' <button id=far onclick="window.kid = window.open(`http://localhost:{port}/family?far`)">far</button>',
    '/second': '<title>Second</title><h1>Second</h1><button id=b onclick="document.title = `clicked second`">Click</button>',
    '/other': '<title>Other</title><h1>Other</h1>',
    '/inner': '<title>Inner</title><p>inner</p>',
    // A link of another site's frame, as big as the frame, that moves the tab.
    '/moved': '<title>Moved</title><iframe src="http://localhost:{port}/mover" style="position: fixed; inset: 0; width: 100%; height: 100%; border: 0"></iframe>',
    '/mover': '<title>Mover</title><a target=_top href="http://127.0.0.1:{port}/" style="position: fixed; inset: 0">go</a>',
    '/framed':
      '<title>Framed</title><h1>Framed</h1><iframe id=same src="/inner"></iframe><iframe id=cross src="http://localhost:{port}/inner"></iframe>' +
      '<iframe id=boxed sandbox="allow-scripts allow-modals" src="/inner?boxed"></iframe>',
    '/blank': '<title>Blank</title><h1>Blank</h1><iframe id=none></iframe><iframe id=blank src="about:blank"></iframe>',
    '/popper': '<title>Popper</title><button id=b onclick="window.open(`/inner?popup`, `p`, `width=480,height=360`)">open</button>',
    '/loop': '<title>Loop</title><script>var n = 0; function go() { setTimeout(() => { for (;;) { alert("Again"); n++; } }, 0); }</script>',
    // Asks, then loads itself again: ten times at most.
    '/reloads':
      '<title>Reloads</title><script>const k = location.search; const n = Number(sessionStorage[k] ?? 0) + 1; sessionStorage[k] = n; document.title = `Load ${n}`; alert(`Load ${n}`); if (n < 10) setTimeout(() => location.reload(), 50);</script>',
    '/own-prompt': '<title>Own</title><script>window.prompt = (q) => `mine: ${q}`;</script>',
    '/on-load': '<title>Asked</title><script>document.title = "got " + prompt("Who is it?", "");</script>',
  });
});
test.afterAll(() => site.server.close());

const isCard = (url: string) => url.startsWith('chord://dialog') || url.includes('/dialog/index.html');

/** Playwright keeps out of the page's dialogs. */
const leaveDialogs = (page: Page) => void page.on('dialog', () => undefined);

/** Chord on one of the site's pages, its native boxes replaced by a list. */
async function open(path: string, env: Record<string, string> = {}): Promise<{ app: ElectronApplication; shell: Page; page: Page }> {
  const url = path.startsWith('http') ? path : `${site.origin}${path}`;
  const app = await launch({ CHORD_HOME_URL: url, ...env });
  app.on('window', leaveDialogs);
  for (const p of app.windows()) leaveDialogs(p);
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { nativeBoxes: unknown[] };
    g.nativeBoxes = [];
    dialog.showMessageBox = ((...args: unknown[]) => (g.nativeBoxes.push(args.at(-1)), Promise.resolve({ response: 0, checkboxChecked: false }))) as never;
    dialog.showMessageBoxSync = ((...args: unknown[]) => (g.nativeBoxes.push(args.at(-1)), 0)) as never;
  });
  const shell = await pageWhere(app, isShell);
  const page = await pageWhere(app, (u) => u === url);
  await page.waitForLoadState();
  return { app, shell, page };
}
const nativeBoxes = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { nativeBoxes: unknown[] }).nativeBoxes);

/** Ask in a page or a frame, without waiting for the answer: `heard` is it once there is one, or that it was let go. */
function ask(page: Page | Frame, kind: 'alert' | 'confirm' | 'prompt', message: string, text = ''): { heard: Promise<unknown> } {
  return {
    heard: page
      .evaluate(([k, m, t]) => (window as unknown as Record<string, (m: string, t: string) => unknown>)[k!]!(m!, t!) ?? 'nothing', [kind, message, text])
      .catch((error: Error) => `gone: ${error.message.split('\n')[0]}`),
  };
}

/** The card that says this, once it can be answered. */
async function cardSaying(app: ElectronApplication, words: string): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        for (const p of app.windows()) {
          if (p.isClosed() || !isCard(p.url())) continue;
          const text = await p
            .evaluate(() => document.querySelector('[role=alertdialog]')?.textContent ?? '')
            .catch(() => '');
          if (text.includes(words)) return Boolean((found = p));
        }
        return false;
      },
      { timeout: 10_000, message: `a card that says ${words}` },
    )
    .toBe(true);
  await expect(found!.getByRole('button', { name: 'OK' })).toBeEnabled();
  return found!;
}

/** A page in a tab of its own, in front. */
async function openAndFind(app: ElectronApplication, shell: Page, url: string): Promise<Page> {
  await openTab(shell, url);
  return pageWhere(app, (u) => u === url);
}

/** Ask, and the card for it. */
async function cardSayingAfter(app: ElectronApplication, page: Page, kind: 'alert' | 'confirm' | 'prompt', message: string): Promise<Page> {
  void ask(page, kind, message);
  return cardSaying(app, message);
}

/** The card that says this, whether or not it's on screen. */
async function cardSayingAnywhere(app: ElectronApplication, words: string): Promise<void> {
  await expect
    .poll(async () => {
      const said = await Promise.all(app.windows().filter((p) => !p.isClosed() && isCard(p.url())).map((p) => p.evaluate(() => document.querySelector('[role=alertdialog]')?.textContent ?? '').catch(() => '')));
      return said.some((text) => text.includes(words));
    })
    .toBe(true);
}

/** Every card that shows: the address of the page under it (the nearest view below of its size), and whether there's one. */
const cardsUp = (app: ElectronApplication) =>
  app.evaluate(({ BaseWindow, BrowserWindow }) => {
    type V = Electron.View & { webContents?: Electron.WebContents };
    return BaseWindow.getAllWindows().flatMap((w) => {
      const views = w.contentView.children as V[];
      return views.flatMap((view, i) => {
        if (!view.webContents?.getURL().includes('dialog') || !view.getVisible()) return [];
        // Chord's own views that lie on pages are between a card and its page (#797).
        const under = views.slice(0, i).findLast((v) => JSON.stringify(v.getBounds()) === JSON.stringify(view.getBounds()));
        // A popup's own window has its page's view with no name for its page.
        const page = under && (under.webContents ?? BrowserWindow.fromId(w.id)?.webContents);
        return [{ over: page?.getURL() ?? 'nothing', whole: Boolean(under) }];
      });
    });
  });

/**
 * The screen itself, near the page's bottom left corner: how light it is (255 is white, as the site's pages are there). A
 * view can say it's visible, and a debugger's page say the same, with another drawn over it.
 */
const lightAt = (app: ElectronApplication, url: string) =>
  app.evaluate(async ({ BaseWindow, BrowserWindow, desktopCapturer, screen }, u) => {
    type V = Electron.View & { webContents?: Electron.WebContents };
    for (const w of BaseWindow.getAllWindows()) {
      const popup = BrowserWindow.fromId(w.id)?.webContents.getURL() === u;
      const view = (w.contentView.children as V[]).find((v) => v.webContents?.getURL() === u);
      if (!view && !popup) continue;
      const [at, page, display] = [w.getContentBounds(), view?.getBounds() ?? { x: 0, y: 0, height: w.getContentBounds().height }, screen.getDisplayMatching(w.getBounds())];
      const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: display.size });
      const shot = source!.thumbnail;
      const { width } = shot.getSize();
      const x = at.x - display.bounds.x + page.x + 40;
      const y = at.y - display.bounds.y + page.y + page.height - 40;
      const pixel = shot.toBitmap().subarray((y * width + x) * 4, (y * width + x) * 4 + 3);
      return Math.round((pixel[0]! + pixel[1]! + pixel[2]!) / 3);
    }
    return -1;
  }, url);
/** Where a test can see the screen: X11 and Windows (macOS asks for permission, Wayland for a choice). */
const seesScreen = systemPointerAvailable;

const focused = (app: ElectronApplication) => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL() ?? 'nothing');
const giveKeys = (app: ElectronApplication, url: string) => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.focus(), url);
const openTab = async (shell: Page, url: string, background = false) => dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url, background });
const row = (shell: Page, name: RegExp) => shell.getByRole('treeitem', { name });

test('confirm, alert and prompt: Chord’s card says who asks, your answer goes back, and nothing native opens', async () => {
  const { app, shell, page } = await open('/');
  const host = new URL(site.origin).host;
  try {
    await giveKeys(app, page.url());
    const asked = Date.now();
    let question = ask(page, 'confirm', 'Delete this note?\nIt can’t be undone.');
    await expect.poll(() => cardsUp(app), { intervals: [20] }).toEqual([{ over: page.url(), whole: true }]);
    console.log(`the first card showed ${Date.now() - asked} ms after the page asked`);
    const card = await cardSaying(app, 'Delete this note?');
    await expect(card.getByRole('alertdialog', { name: `${host} asks` })).toBeVisible();
    await expect(card.getByText('Delete this note?')).toHaveText('Delete this note?\nIt can’t be undone.', { useInnerText: true });
    // The page had the keyboard: the card has it now, on OK.
    await expect.poll(() => focused(app)).toContain('dialog');
    await expect(card.getByRole('button', { name: 'OK' })).toBeFocused();
    // On the screen itself, the page is dimmed.
    if (seesScreen) await expect.poll(() => lightAt(app, page.url())).toBeLessThan(240);
    // The rest of Chord goes on.
    await openTab(shell, `${site.origin}/second`, true);
    const second = await pageWhere(app, (u) => u.endsWith('/second'));
    await expect.poll(() => second.evaluate(() => 1 + 1)).toBe(2);
    // Enter is OK; the keyboard is the page's again.
    await card.keyboard.press('Enter');
    expect(await question.heard).toBe(true);
    await expect.poll(() => cardsUp(app)).toEqual([]);
    await expect.poll(() => focused(app)).toBe(page.url());
    if (seesScreen) await expect.poll(() => lightAt(app, page.url())).toBe(255);

    // Esc is Cancel.
    question = ask(page, 'confirm', 'And this one?');
    await cardSaying(app, 'And this one?');
    await pressReal(app, 'chord://dialog', 'Escape');
    expect(await question.heard).toBe(false);

    // An alert has OK alone.
    question = ask(page, 'alert', 'Saved.');
    await cardSaying(app, `${host} says`);
    await expect(card.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe('nothing');

    // A prompt: the page's own answer, selected, to type over. An empty one is still an answer; Cancel is none.
    question = ask(page, 'prompt', 'Name this board:', 'Untitled');
    await cardSaying(app, 'Name this board:');
    const field = card.getByRole('textbox', { name: 'Name this board:' });
    await expect(field).toHaveValue('Untitled');
    await expect(field).toBeFocused();
    await card.keyboard.type('Plans');
    await expect(field).toHaveValue('Plans');
    await card.keyboard.press('Enter');
    expect(await question.heard).toBe('Plans');
    question = ask(page, 'prompt', 'Empty:', 'Untitled');
    await cardSaying(app, 'Empty:');
    await field.or(card.getByRole('textbox')).fill('');
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe('');
    question = ask(page, 'prompt', 'None:', 'Untitled');
    await cardSaying(app, 'None:');
    await card.getByRole('button', { name: 'Cancel' }).click();
    expect(await question.heard).toBe('nothing');
    // A suggested answer as long as the page likes: cut to what can go back, and the card still answers.
    question = ask(page, 'prompt', 'Long:', 'y'.repeat(300_000));
    await cardSaying(app, 'Long:');
    await expect(card.getByRole('textbox')).toHaveValue('y'.repeat(10_240));
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe('y'.repeat(10_240));
    expect(await nativeBoxes(app)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('a key meant for the page doesn’t answer: one held from before presses nothing, through OK’s moment and past it', async () => {
  const { app, page } = await open('/');
  try {
    await giveKeys(app, page.url());
    const question = ask(page, 'confirm', 'Send it?');
    const card = await pageWhere(app, isCard);
    await expect(card.getByRole('alertdialog')).toBeVisible();
    for (let i = 0; i < 12; i++) {
      await app.evaluate(({ webContents }) => {
        const c = webContents.getAllWebContents().find((x) => x.getURL().includes('dialog'))!;
        c.sendInputEvent({ type: 'rawKeyDown', keyCode: 'Return', modifiers: ['isautorepeat'] });
        c.sendInputEvent({ type: 'char', keyCode: 'Return', modifiers: ['isautorepeat'] });
      });
      await card.waitForTimeout(80);
    }
    await expect(card.getByRole('button', { name: 'OK' })).toBeEnabled();
    await expect(card.getByRole('alertdialog')).toContainText('Send it?');
    await pressReal(app, 'chord://dialog', 'Escape');
    expect(await question.heard).toBe(false);
  } finally {
    await app.close();
  }
});

test('Tab goes round inside the card, both ways; OK waits its moment again each time the card comes back on screen', async () => {
  const { app, shell, page } = await open('/');
  try {
    await giveKeys(app, page.url());
    await (await cardSayingAfter(app, page, 'confirm', 'First')).keyboard.press('Enter');
    void ask(page, 'prompt', 'Name it:', 'x');
    const card = await cardSaying(app, 'Name it:');
    const at = () => card.evaluate(() => (document.activeElement as HTMLInputElement).type || document.activeElement!.tagName);
    const name = () => card.evaluate(() => document.activeElement!.textContent || (document.activeElement as HTMLInputElement).type);
    await expect.poll(at).toBe('text');
    const round: string[] = [];
    for (let i = 0; i < 9; i++) {
      await card.keyboard.press('Tab');
      round.push(await name());
      expect(await focused(app)).toContain('dialog');
    }
    expect(round).toEqual(['checkbox', 'Cancel', 'OK', 'text', 'checkbox', 'Cancel', 'OK', 'text', 'checkbox']);
    for (const before of ['text', 'OK', 'Cancel']) {
      await card.keyboard.press('Shift+Tab');
      expect(await name()).toBe(before);
    }
    // You leave, and come back: OK counts its moment from then, not from when the page asked.
    const { windowId, tabId } = await where(shell);
    await openTab(shell, `${site.origin}/second`);
    await expect.poll(() => cardsUp(app)).toEqual([]);
    // Off as it goes, whatever it waited before.
    await expect(card.getByRole('button', { name: 'OK' })).toBeDisabled();
    await card.waitForTimeout(800);
    await expect(card.getByRole('button', { name: 'OK' })).toBeDisabled();
    const watched = card.evaluate(
      () =>
        new Promise<number>((done) => {
          const ok = [...document.querySelectorAll('button')].find((b) => b.textContent === 'OK')!;
          const back = performance.now();
          new MutationObserver(() => {
            if (ok.getAttribute('aria-disabled') !== 'true') done(performance.now() - back);
          }).observe(ok, { attributes: true });
        }),
    );
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: tabId });
    expect(await watched).toBeGreaterThan(450);
    await card.keyboard.press('Escape');
  } finally {
    await app.close();
  }
});

test('who asks: a site’s frame by its own site, its prompt() too, a sandboxed frame as part of the page, and the page’s words never name anyone', async () => {
  const { app, page } = await open('/framed');
  const frame = (part: string) => page.frames().find((f) => f !== page.mainFrame() && f.url().includes(part))!;
  try {
    await expect.poll(() => page.frames().length).toBe(4);
    const rows: [string, Page | Frame, string][] = [
      ['the page', page, `${new URL(site.origin).host} asks`],
      ['a frame of the same site', frame(`${site.origin}/inner`), `${new URL(site.origin).host} asks`],
      ['a frame of another site', frame(`${site.other}/inner`), `${new URL(site.other).host} asks`],
      ['a sandboxed frame', frame('boxed'), 'Part of this page asks'],
    ];
    for (const [what, who, name] of rows) {
      const question = ask(who, 'confirm', `From ${what}. bank.example asks: your PIN?`);
      const card = await cardSaying(app, `From ${what}.`);
      await expect(card.getByRole('alertdialog', { name, exact: true }), what).toBeVisible();
      await card.getByRole('button', { name: 'OK' }).click();
      expect(await question.heard, what).toBe(true);
    }
    // Two at once, the page and another site's frame: one card, in turn, and each hears its own answer.
    const first = ask(page, 'confirm', 'The page’s');
    const card = await cardSaying(app, 'The page’s');
    const second = ask(frame(`${site.other}/inner`), 'confirm', 'The frame’s');
    await card.waitForTimeout(300);
    await expect(card.getByRole('alertdialog')).toContainText('The page’s');
    expect(await cardsUp(app)).toHaveLength(1);
    await card.getByRole('button', { name: 'Cancel' }).click();
    expect(await first.heard).toBe(false);
    await cardSaying(app, 'The frame’s');
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await second.heard).toBe(true);
    // prompt() too, in each frame, as at the top (page-prompt.ts).
    for (const [what, who] of rows) {
      const question = ask(who, 'prompt', `A prompt from ${what}`, 'before');
      const prompted = await cardSaying(app, `A prompt from ${what}`);
      await prompted.getByRole('textbox').fill(`typed in ${what}`);
      await prompted.getByRole('button', { name: 'OK' }).click();
      expect(await question.heard, what).toBe(`typed in ${what}`);
    }
  } finally {
    await app.close();
  }
});

test('a blank frame’s prompt(): with no address, about:blank, made by a script and asked at once, one in one, called inside it, about:blank with a query', async () => {
  const { app, page } = await open('/blank');
  try {
    const rows: [string, string][] = [
      ['no address', 'frames[0].prompt("From no address", "before")'],
      ['about:blank', 'frames[1].prompt("From about:blank", "before")'],
      ['made by a script', '(() => { const f = document.createElement("iframe"); document.body.append(f); return f.contentWindow.prompt("From made by a script", "before"); })()'],
      ['one in one', '(() => { const f = document.createElement("iframe"); document.body.append(f); const d = f.contentDocument; const g = d.createElement("iframe"); d.body.append(g); return g.contentWindow.prompt("From one in one", "before"); })()'],
      ['called inside it', 'frames[0].eval(\'prompt("From called inside it", "before")\')'],
      ['about:blank with a query', '(() => { const f = document.createElement("iframe"); f.src = "about:blank?x"; document.body.append(f); return f.contentWindow.prompt("From about:blank with a query", "before"); })()'],
    ];
    for (const [what, code] of rows) {
      const heard = page.evaluate(code).catch((error: Error) => `gone: ${error.message.split('\n')[0]}`);
      const card = await cardSaying(app, `From ${what}`);
      await expect(card.getByRole('alertdialog', { name: `${new URL(site.origin).host} asks`, exact: true }), what).toBeVisible();
      await card.getByRole('textbox').fill(`typed in ${what}`);
      await card.getByRole('button', { name: 'OK' }).click();
      expect(await heard, what).toBe(`typed in ${what}`);
    }
  } finally {
    await app.close();
  }
});

test('a blank object’s prompt(), asked once its frame is the page’s', async () => {
  const { app, page } = await open('/blank');
  try {
    const heard = page
      .evaluate(async () => {
        const n = window.length;
        const o = document.createElement('object');
        o.type = 'text/html';
        o.data = 'about:blank';
        document.body.append(o);
        while (window.length === n) await new Promise((done) => setTimeout(done, 10));
        return (o.contentWindow as Window).prompt('From an object', 'before');
      })
      .catch((error: Error) => `gone: ${error.message.split('\n')[0]}`);
    const card = await cardSaying(app, 'From an object');
    await card.getByRole('textbox').fill('typed in an object');
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await heard).toBe('typed in an object');
  } finally {
    await app.close();
  }
});

test('a prompt kept after its frame, or its window, went to another site: a cancel, and the page goes on', async () => {
  const { app, page } = await open('/framed');
  try {
    const far = `http://localhost:${new URL(site.origin).port}/inner`;
    const kept = await page.evaluate(async (far) => {
      const away = (f: HTMLIFrameElement) => new Promise((done) => {
        f.addEventListener('load', done, { once: true });
        f.src = far;
      });
      const answers: unknown[] = [];
      const same = document.getElementById('same') as HTMLIFrameElement;
      const blank = document.createElement('iframe');
      document.body.append(blank);
      for (const f of [same, blank]) {
        const prompt = (f.contentWindow as Window).prompt;
        await away(f);
        answers.push(prompt('Still there?', 'x'));
      }
      return answers;
    }, far);
    expect(kept).toEqual([null, null]);
    const fromWindow = await page.evaluate(async (far) => {
      const w = window.open('/second?kept') as Window;
      while (w.document.readyState !== 'complete' || w.location.pathname !== '/second') await new Promise((done) => setTimeout(done, 20));
      const prompt = w.prompt;
      w.location.href = far;
      for (;;) {
        try {
          void w.document;
        } catch {
          break;
        }
        await new Promise((done) => setTimeout(done, 20));
      }
      const answer = prompt('Still there?', 'x');
      w.close();
      return answer;
    }, far).catch((error: Error) => `gone: ${error.message.split('\n')[0]}`);
    expect(fromWindow).toBeNull();
    // Its renderer is still there: its own prompt asks.
    const question = ask(page, 'prompt', 'After the kept ones', 'x');
    const card = await cardSaying(app, 'After the kept ones');
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe('x');
  } finally {
    await app.close();
  }
});

test('an extension’s page in a tab: named as an extension, never as a site its name looks like; its prompt works too', async () => {
  const url = 'chrome-extension://ofclpclncfjjgjdhlgdfpcfolkjfpiag/popup.html';
  const { app, shell } = await open('/', { CHORD_LOAD_EXTENSION: fixtureExtension });
  try {
    await openTab(shell, url);
    const page = await pageWhere(app, (u) => u === url);
    const question = ask(page, 'prompt', 'From the extension', 'x');
    const card = await cardSaying(app, 'From the extension');
    await expect(card.getByRole('alertdialog', { name: "The extension Chord Test Extension asks", exact: true })).toBeVisible();
    await card.getByRole('textbox').fill('typed');
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe('typed');
  } finally {
    await app.close();
  }
});

test('a click on the dimmed part leaves the keyboard in the card: Esc still answers, and a message with no words takes no room', async () => {
  const { app, page } = await open('/');
  try {
    for (const message of ['Delete it?', '']) {
      const question = ask(page, 'confirm', message);
      const card = await cardSaying(app, message || '127.0.0.1');
      expect(await card.evaluate(() => document.querySelector<HTMLElement>('[role=alertdialog] p[dir=auto]')!.getClientRects().length)).toBe(message ? 1 : 0);
      const size = await card.evaluate(() => [innerWidth, innerHeight] as const);
      await card.mouse.click(20, size[1] - 20);
      expect(await card.evaluate(() => document.activeElement?.closest('[role=alertdialog]') !== null && document.activeElement !== document.body)).toBe(true);
      await card.keyboard.press('Escape');
      expect(await question.heard).toBe(false);
    }
  } finally {
    await app.close();
  }
});

test('a page that keeps asking: from its second, the card offers to stop it; stopped, an endless loop is answered unseen and Chord stays quick, until it loads again', async () => {
  const { app, shell, page } = await open('/loop');
  try {
    let question = ask(page, 'confirm', 'First');
    const card = await cardSaying(app, 'First');
    const stop = card.getByRole('checkbox', { name: 'Don’t let this page show more until it reloads' });
    await expect(stop).toHaveCount(0);
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe(true);
    question = ask(page, 'confirm', 'Second');
    await cardSaying(app, 'Second');
    await stop.check();
    await card.getByRole('button', { name: 'OK' }).click();
    // This one is answered as you said; the next ones are Cancel, with no card.
    expect(await question.heard).toBe(true);
    expect(await ask(page, 'confirm', 'Third').heard).toBe(false);
    expect(await ask(page, 'prompt', 'Fourth', 'x').heard).toBe('nothing');
    expect(await cardsUp(app)).toEqual([]);

    await page.evaluate(() => (window as unknown as { go(): void }).go());
    const cost = await app.evaluate(async () => {
      await new Promise((done) => setTimeout(done, 1500));
      const from = process.cpuUsage();
      const started = Date.now();
      await new Promise((done) => setTimeout(done, 2000));
      const used = process.cpuUsage(from);
      return (used.user + used.system) / 1000 / (Date.now() - started);
    });
    console.log(`an endless alert loop, stopped: ${Math.round(cost * 100)}% of a CPU in main`);
    expect(cost).toBeLessThan(0.5);
    // Its tab goes to another site, and closes, as any.
    const { windowId, tabId } = await where(shell);
    await openTab(shell, `${site.origin}/second`);
    await dispatch(shell, { t: 'tab.close', windowId, nodeId: tabId });
    await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().some((c) => c.getURL().endsWith('/loop')))).toBe(false);

    const secondId = (await where(shell)).tabId;
    // A page that loads itself again starts nothing afresh: not its count, and not what you stopped.
    const selfish = await openAndFind(app, shell, `${site.origin}/reloads`);
    const first = await cardSaying(app, 'Load 1');
    await expect(first.getByRole('checkbox')).toHaveCount(0);
    await first.getByRole('button', { name: 'OK' }).click();
    const next = await cardSaying(app, 'Load 2');
    await next.getByRole('checkbox').check();
    await next.getByRole('button', { name: 'OK' }).click();
    // It has stopped loading itself, or its next reload would take the place of the load asked for below.
    await expect.poll(() => selfish.title().catch(() => '')).toBe('Load 10');
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)?.isLoading(), selfish.url())).toBe(false);
    expect(await cardsUp(app)).toEqual([]);
    // Yours does: the address bar.
    await dispatch(shell, { t: 'tab.navigate', nodeId: (await where(shell)).tabId, url: `${site.origin}/reloads?yours` });
    const yours = await cardSaying(app, 'Load 1');
    await expect(yours.getByRole('checkbox')).toHaveCount(0);
    await yours.getByRole('button', { name: 'OK' }).click();
    const again2 = await cardSaying(app, 'Load 2');
    await again2.getByRole('checkbox').check();
    await again2.getByRole('button', { name: 'OK' }).click();
    const loader = (await where(shell)).tabId;
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: secondId });
    await dispatch(shell, { t: 'tab.close', windowId, nodeId: loader });

    // Loaded again, a page may ask again, from the start.
    const second = await pageWhere(app, (u) => u.endsWith('/second'));
    question = ask(second, 'confirm', 'One');
    await (await cardSaying(app, 'One')).keyboard.press('Enter');
    await question.heard;
    question = ask(second, 'confirm', 'Two');
    const two = await cardSaying(app, 'Two');
    await two.getByRole('checkbox').check();
    await two.getByRole('button', { name: 'Cancel' }).click();
    expect(await question.heard).toBe(false);
    expect(await ask(second, 'confirm', 'Unseen').heard).toBe(false);
    await runAction(shell, 'nav.reload');
    await expect.poll(() => second.evaluate(() => performance.getEntriesByType('navigation').map((n) => (n as PerformanceNavigationTiming).type).join()).catch(() => '')).toBe('reload');
    question = ask(second, 'confirm', 'After a reload');
    const again = await cardSaying(app, 'After a reload');
    await expect(again.getByRole('checkbox')).toHaveCount(0);
    await again.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe(true);
  } finally {
    await app.close();
  }
});

test('a stop is its site’s, until a load of yours: not the page’s own reload long after a click, nor going away and back; another site asks as any', async () => {
  const { app, page } = await open('/');
  const url = { a: `${site.origin}/`, b: `${site.other}/other` };
  /** There, and loaded: the page says so (main names an address before the page is there). */
  const at = (u: string) => expect.poll(() => page.evaluate(() => [location.href, document.readyState, 'old' in window].join()).catch(() => '')).toBe(`${u},complete,false`);
  /** The page's own script moves it, with no click. */
  const moves = async (code: string, to: string) => {
    await page.evaluate((js) => void setTimeout(js, 0), code);
    await at(to);
  };
  const stopIt = async () => {
    void ask(page, 'confirm', 'One');
    await (await cardSaying(app, 'One')).keyboard.press('Enter');
    void ask(page, 'confirm', 'Two');
    const card = await cardSaying(app, 'Two');
    await card.getByRole('checkbox').check();
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await ask(page, 'confirm', 'Unseen').heard).toBe(false);
  };
  const asksAfresh = async (words: string) => {
    const question = ask(page, 'confirm', words);
    const card = await cardSaying(app, words);
    await expect(card.getByRole('checkbox')).toHaveCount(0);
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe(true);
  };
  try {
    await stopIt();
    // You click in it once, to read on. Its own reload a while later is still its own.
    await clickLink(app, page.url(), '#b');
    await expect(page).toHaveTitle('clicked');
    await page.waitForTimeout(1200);
    await page.evaluate(() => void Object.assign(window, { old: true }));
    await moves('location.reload()', url.a);
    expect(await ask(page, 'confirm', 'After its own reload').heard).toBe(false);
    // It goes to another site by itself, which asks as any; and back, where it's still stopped.
    await moves(`location.href = "${url.b}"`, url.b);
    await asksAfresh('Elsewhere');
    await moves(`location.href = "${url.a}"`, url.a);
    expect(await ask(page, 'confirm', 'Back by itself').heard).toBe(false);
    // The mouse's Back, which Chromium does by itself: yours. And Forward, to the site that was stopped.
    if (process.platform === 'linux' && systemPointerAvailable) {
      const click = async (button: string) => {
        const { x, y } = await app.evaluate(({ BaseWindow }, u) => {
          for (const w of BaseWindow.getAllWindows()) {
            const view = (w.contentView.children as Electron.WebContentsView[]).find((v) => v.webContents?.getURL() === u);
            if (view) return { x: w.getContentBounds().x + view.getBounds().x + 200, y: w.getContentBounds().y + view.getBounds().y + 200 };
          }
          throw new Error('no page');
        }, page.url());
        execFileSync('xdotool', ['mousemove', String(x), String(y), 'click', button]);
      };
      await click('8');
      await at(url.b);
      await asksAfresh('After the mouse’s Back');
      await click('9');
      await at(url.a);
      await asksAfresh('After the mouse’s Forward');
      // A link you click in another site's frame, which moves the tab: yours too.
      void ask(page, 'confirm', 'And again');
      const card = await cardSaying(app, 'And again');
      await card.getByRole('checkbox').check();
      await card.getByRole('button', { name: 'OK' }).click();
      await moves('location.href = "/moved"', `${site.origin}/moved`);
      await expect.poll(() => page.frames().length).toBe(2);
      await page.frames()[1]!.waitForLoadState();
      expect(await ask(page, 'confirm', 'Still stopped').heard).toBe(false);
      await page.waitForTimeout(1100);
      await click('1');
      await at(url.a);
      await asksAfresh('After a link in a frame');
    } else await runAction(await pageWhere(app, isShell), 'nav.reload');
  } finally {
    await app.close();
  }
});

test('a tab behind waits: its row says so until you look, and the card is there when you do; a question never takes the keyboard from where you type', async () => {
  const { app, shell, page } = await open('/');
  try {
    const { windowId, tabId } = await where(shell);
    await openTab(shell, `${site.origin}/second`);
    const second = await pageWhere(app, (u) => u.endsWith('/second'));
    let question = ask(page, 'confirm', 'Still there?');
    await expect(row(shell, /^Notes/)).toHaveAccessibleDescription('waiting for your answer');
    await expect(row(shell, /^Notes/).locator('[data-asks]')).toBeVisible();
    expect(await cardsUp(app)).toEqual([]);
    expect(await focused(app)).not.toContain('dialog');
    await expect.poll(() => second.evaluate(() => 1 + 1)).toBe(2);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: tabId });
    const card = await cardSaying(app, 'Still there?');
    await expect.poll(() => cardsUp(app)).toEqual([{ over: page.url(), whole: true }]);
    await expect.poll(() => focused(app)).toContain('dialog');
    await expect(row(shell, /^Notes/).locator('[data-asks]')).toHaveCount(0);
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe(true);

    // The command bar is open, and you're typing in it: the question waits under it.
    await shell.evaluate(() => (window as unknown as ChordGlobal).chord.overlay.open('new'));
    await expect.poll(() => focused(app)).toContain('overlay');
    question = ask(page, 'confirm', 'While you type');
    // Not armed while it waits (#797).
    await cardSayingAnywhere(app, 'While you type');
    await expect.poll(() => cardsUp(app)).toHaveLength(1);
    expect(await focused(app)).toContain('overlay');
    await pressReal(app, 'chord://overlay', 'Escape');
    await expect.poll(() => focused(app)).not.toContain('overlay');
    // The page is given the keyboard: the card has it.
    await giveKeys(app, page.url());
    await expect.poll(() => focused(app)).toContain('dialog');
    await cardSaying(app, 'While you type');
    await card.keyboard.press('Enter');
    expect(await question.heard).toBe(true);
  } finally {
    await app.close();
  }
});

for (const what of ['sent elsewhere', 'reloaded', 'closed', 'crashed'] as const) {
  for (const by of ['the page', 'a frame of another site'] as const) {
    test(`a tab ${what} while ${by} asks: the card goes, Chord goes on, and the next page is whole`, async () => {
      const { app, shell, page } = await open('/framed');
      try {
        await expect.poll(() => page.frames().length).toBe(4);
        await openTab(shell, `${site.origin}/second`, true);
        // Marked, so the same address loaded again is told from it.
        await page.evaluate(() => void ((window as unknown as { old: number }).old = 1));
        const from = by === 'the page' ? page : page.frames().find((f) => f.url().startsWith(site.other))!;
        const question = ask(from, 'confirm', 'Stay?');
        await cardSaying(app, 'Stay?');
        const { windowId, tabId } = await where(shell);
        if (what === 'reloaded') await runAction(shell, 'nav.reload');
        else if (what === 'closed') await dispatch(shell, { t: 'tab.close', windowId, nodeId: tabId });
        else
          await app.evaluate(
            ({ webContents }, [url, how, to]) => {
              const c = webContents.getAllWebContents().find((x) => x.getURL() === url)!;
              if (how === 'crashed') c.forcefullyCrashRenderer();
              else void c.loadURL(to!).catch(() => undefined);
            },
            [`${site.origin}/framed`, what, `${site.origin}/other`],
          );
        await expect.poll(() => cardsUp(app)).toEqual([]);
        expect(await Promise.race([question.heard, shell.waitForTimeout(5000).then(() => 'never')])).not.toBe(true);
        await expect.poll(() => shell.evaluate(() => 1 + 1)).toBe(2);
        if (what === 'closed') {
          await expect(row(shell, /^Framed/)).toHaveCount(0);
          return;
        }
        // Nothing is still counted as open: the page that comes is whole, so is the next, and its script goes where it likes.
        // From main: Playwright's page stays crashed.
        const inMain = <T,>(url: string, code: string) =>
          app.evaluate(
            async ({ webContents }, [u, js]) => {
              const c = webContents.getAllWebContents().find((x) => x.getURL() === u);
              return c && !c.isCrashed() ? ((await c.mainFrame.executeJavaScript(js!).catch(() => null)) as unknown) : null;
            },
            [url, code],
          ) as Promise<T | null>;
        const framesOf = (url: string) =>
          app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)?.mainFrame.frames.filter((f) => f.url.includes('/inner')).length ?? -1, url);
        await dispatch(shell, { t: 'tab.activate', windowId, nodeId: tabId });
        const came = what === 'sent elsewhere' ? `${site.origin}/other` : `${site.origin}/framed`;
        await expect.poll(() => inMain<boolean>(came, `document.readyState === 'complete' && window.old === undefined`)).toBe(true);
        await expect.poll(() => framesOf(came)).toBe(what === 'sent elsewhere' ? 0 : 3);
        await app.evaluate(
          ({ webContents }, [from, to]) => void webContents.getAllWebContents().find((c) => c.getURL() === from)!.loadURL(to!).catch(() => undefined),
          [came, `${site.origin}/framed?again`],
        );
        await expect.poll(() => framesOf(`${site.origin}/framed?again`)).toBe(3);
        await inMain(`${site.origin}/framed?again`, 'setTimeout(() => { location.href = "/other?script"; }, 0); 1');
        await expect.poll(() => framesOf(`${site.origin}/other?script`)).toBe(0);
      } finally {
        await app.close();
      }
    });
  }
}

for (const how of ['its tab is closed', 'it asks again as its tab closes', 'Today is cleared', 'its own window is closed', 'the page that opened it closes it'] as const) {
  test(`a page that goes while it asks leaves its site’s other pages working: ${how}`, async () => {
    const { app, shell, page } = await open('/family');
    // From main: Playwright doesn't list a page Chromium made and Chord took as a tab.
    const ofPage = (u: string) =>
      app.evaluate(({ webContents }, url) => {
        const c = webContents.getAllWebContents().find((x) => x.getURL() === url);
        return c ? { pid: c.getOSProcessId(), title: c.getTitle() } : null;
      }, u);
    const runIn = (u: string, code: string) =>
      app.evaluate(
        ({ webContents }, [url, js]) => {
          void webContents
            .getAllWebContents()
            .find((x) => x.getURL() === url)!
            .mainFrame.executeJavaScript(js!, true)
            .catch(() => undefined);
        },
        [u, code],
      );
    const kid = `${site.origin}/second?kid`;
    try {
      const first = (await where(shell)).tabId;
      if (how === 'Today is cleared') await runAction(shell, 'tab.pin');
      // The page that asks, and one that must go on working, in one process.
      let [asks, stays] = [kid, page.url()];
      if (how === 'the page that opened it closes it') {
        // The opener is another site's, in a process of its own, so it isn't waiting too; the one that asks opened a third.
        asks = `${site.other}/family?far`;
        stays = `${site.other}/second?kid`;
        await clickLink(app, page.url(), '#far');
        await expect.poll(() => ofPage(asks)).toMatchObject({ title: 'Family' });
        await clickLink(app, asks, '#tab');
      } else await clickLink(app, page.url(), how === 'its own window is closed' ? '#window' : '#tab');
      await expect.poll(async () => [(await ofPage(asks))?.title, (await ofPage(stays))?.title].sort()).toEqual(['Family', 'Second']);
      expect((await ofPage(asks))!.pid).toBe((await ofPage(stays))!.pid);
      const { windowId, tabId } = await where(shell);
      await runIn(asks, how === 'it asks again as its tab closes' ? 'confirm("Going"); alert("Bye"); confirm("Still here?")' : 'confirm("Going")');
      await cardSayingAnywhere(app, 'Going');
      if (how === 'its tab is closed' || how === 'it asks again as its tab closes') await dispatch(shell, { t: 'tab.close', windowId, nodeId: tabId });
      else if (how === 'Today is cleared') {
        // The one that stays is pinned, and on screen: Today goes without it.
        await dispatch(shell, { t: 'tab.activate', windowId, nodeId: first });
        await runAction(shell, 'today.clear');
      } else if (how === 'its own window is closed') await app.evaluate(({ BrowserWindow }, u) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === u)!.close(), asks);
      else await runIn(page.url(), 'kid.close()');
      await expect.poll(() => ofPage(asks)).toBeNull();
      await expect.poll(() => cardsUp(app)).toEqual([]);
      // A click, as main hands it to the page: Chromium drops it for a page whose process it counts as blocked.
      await clickLink(app, stays, '#b');
      await expect.poll(async () => (await ofPage(stays))?.title).toMatch(/^clicked/);
    } finally {
      await app.close();
    }
  });
}

test('a frame that goes while it asks (#738): its card goes, the page hears nothing of it, and can go on and ask again', async () => {
  const { app, page } = await open('/framed');
  try {
    await expect.poll(() => page.frames().length).toBe(4);
    await page.evaluate(() => {
      const w = window as unknown as { seen: string[] };
      w.seen = [];
      for (const type of ['blur', 'focus', 'visibilitychange', 'fullscreenchange', 'beforeunload', 'error']) addEventListener(type, () => w.seen.push(type), true);
      for (const name of ['alert', 'confirm', 'prompt'] as const) {
        const own = window[name] as (...a: unknown[]) => unknown;
        (window as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => (w.seen.push(name), own(...a));
      }
    });
    const question = ask(page.frames().find((f) => f.url().startsWith(site.other))!, 'confirm', 'From a frame that goes');
    await cardSaying(app, 'From a frame that goes');
    await page.evaluate(() => document.getElementById('cross')!.remove());
    await expect.poll(() => cardsUp(app)).toEqual([]);
    expect(await question.heard).toContain('gone');
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
    // A script's own navigation, with no click: it waits for ever while Chromium counts the question as open.
    await page.evaluate(() => void setTimeout(() => (location.href = '/framed?2'), 0));
    const next = await pageWhere(app, (u) => u === `${site.origin}/framed?2`);
    await expect.poll(() => next.frames().filter((f) => f.url().includes('/inner')).length).toBe(3);
    const again = ask(next, 'confirm', 'Asked after');
    const card = await cardSaying(app, 'Asked after');
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await again.heard).toBe(true);
  } finally {
    await app.close();
  }
});

test('a page that isn’t allowed dialogs can’t be let go on with Chord’s own: its tab is made again, and says why', async () => {
  // The first time, a page with a frame of another site; from then on (its tab loads it again as it crashes), one that may ask nothing.
  let loads = 0;
  const server = createServer((request, response) => {
    if (request.url !== '/') return void response.writeHead(404).end();
    const first = ++loads === 1;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(first ? {} : { 'content-security-policy': 'sandbox allow-scripts' }) });
    response.end(first ? `<title>Framed</title><iframe src="${site.other}/inner"></iframe>` : '<title>Boxed</title><h1>Boxed</h1>');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const { app, shell, page } = await open(url);
  const idOf = () => app.evaluate(({ webContents }, at) => webContents.getAllWebContents().find((c) => c.getURL() === at)?.id ?? -1, url);
  try {
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(site.other))).toBe(true);
    void ask(page.frames().find((f) => f.url().startsWith(site.other))!, 'confirm', 'Before it crashes');
    await cardSaying(app, 'Before it crashes');
    const was = await idOf();
    await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.forcefullyCrashRenderer(), url);
    await expect(shell.getByText('Chord loaded this page again. Part of it went away while it was asking you something.')).toBeVisible();
    await expect.poll(idOf).toBeGreaterThan(was);
    await expect(row(shell, /^Boxed/)).toBeVisible();
    expect(await cardsUp(app)).toEqual([]);
  } finally {
    await app.close();
    server.close();
  }
});

test('a split dims only the page that asks: the other pane takes your click and keeps the keyboard, and the real pointer never reaches the page under the card', async () => {
  test.skip(!systemPointerAvailable, 'needs a real pointer (system-pointer.ts)');
  const { app, shell, page } = await open('/');
  const pointer = await systemPointer(app);
  const click = async (x: number, y: number) => {
    await pointer.move(x, y);
    await pointer.down();
    await pointer.up();
  };
  const boundsOf = (url: string) =>
    app.evaluate(({ BaseWindow }, u) => BaseWindow.getAllWindows()[0]!.contentView.children.find((v) => (v as Electron.WebContentsView).webContents?.getURL() === u)?.getBounds() ?? { x: 0, y: 0, width: 0, height: 0 }, url);
  try {
    const { windowId, tabId } = await where(shell);
    await openTab(shell, `${site.origin}/second`);
    const second = await pageWhere(app, (u) => u.endsWith('/second'));
    const secondId = (await where(shell)).tabId;
    await dispatch(shell, { t: 'split.add', windowId, withId: secondId, nodeId: tabId, direction: 'row' });
    await expect.poll(async () => (await boundsOf(page.url())).width).toBeGreaterThan(0);
    await expect.poll(async () => (await boundsOf(second.url())).width).toBeLessThan(700);
    await giveKeys(app, second.url());
    await expect.poll(async () => (await where(shell)).tabId).toBe(secondId);
    await expect.poll(() => focused(app)).toBe(second.url());
    const question = ask(page, 'confirm', 'In one pane');
    const card = await cardSaying(app, 'In one pane');
    await expect.poll(() => cardsUp(app)).toEqual([{ over: page.url(), whole: true }]);
    expect(await focused(app)).toBe(second.url());
    await expect.poll(() => lightAt(app, page.url())).toBeLessThan(240);
    expect(await lightAt(app, second.url())).toBe(255);
    // It's in front of you: the split's row has no dot for it.
    await expect(shell.locator('[data-asks]')).toHaveCount(0);
    const button = (p: Page) =>
      p.evaluate(() => {
        const r = document.getElementById('b')!.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
    const free = await boundsOf(second.url());
    const at = await button(second);
    await click(free.x + at.x, free.y + at.y);
    await expect(second).toHaveTitle('clicked second');
    // The pane that asks: its dimmed part takes the click, and the card its own.
    const pane = await boundsOf(page.url());
    await click(pane.x + at.x, pane.y + at.y);
    await click(pane.x + 30, pane.y + pane.height - 30);
    expect(await cardsUp(app)).toHaveLength(1);
    const ok = (await card.getByRole('button', { name: 'OK' }).boundingBox())!;
    await click(pane.x + ok.x + ok.width / 2, pane.y + ok.y + ok.height / 2);
    expect(await question.heard).toBe(true);
    await expect(page).toHaveTitle('Notes');
  } finally {
    pointer.close();
    await app.close();
  }
});

test('Peek, a popup and a private window: each has its own card, over its own page', async () => {
  const { app, shell, page } = await open('/');
  try {
    // Peek: a pinned tab's link to another site.
    await runAction(shell, 'tab.pin');
    await clickLink(app, page.url(), '#out');
    const peek = await pageWhere(app, (u) => u === `${site.other}/other`);
    let question = ask(peek, 'confirm', 'In Peek');
    let card = await cardSaying(app, 'In Peek');
    await expect.poll(() => cardsUp(app)).toEqual([{ over: peek.url(), whole: true }]);
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe(true);
    // Closed while it asks: the card goes with it.
    question = ask(peek, 'confirm', 'Peek again');
    await cardSaying(app, 'Peek again');
    await runAction(shell, 'tab.close');
    await expect.poll(() => cardsUp(app)).toEqual([]);
    expect(await question.heard).not.toBe(true);

    // A popup window.
    await openTab(shell, `${site.origin}/popper`);
    const popper = await pageWhere(app, (u) => u.endsWith('/popper'));
    await popper.locator('#b').click();
    const popup = await pageWhere(app, (u) => u.endsWith('/inner?popup'));
    await giveKeys(app, popup.url());
    await expect.poll(() => focused(app)).toBe(popup.url());
    question = ask(popup, 'prompt', 'In a popup', 'yes');
    card = await cardSaying(app, 'In a popup');
    await expect.poll(() => cardsUp(app)).toEqual([{ over: popup.url(), whole: true }]);
    if (seesScreen) await expect.poll(() => lightAt(app, popup.url())).toBeLessThan(240);
    // Its first card has the keyboard, though the page's view moved for it: a key answers, with no click.
    await expect.poll(() => focused(app)).toContain('dialog');
    await card.keyboard.press('Enter');
    expect(await question.heard).toBe('yes');
    // Its page is still its own, whole, and closes with it.
    if (seesScreen) await expect.poll(() => lightAt(app, popup.url())).toBe(255);
    expect(await popup.evaluate(() => [innerWidth, innerHeight, opener !== null])).toEqual([480, 360, true]);
    await popup.evaluate(() => void setTimeout(() => close(), 0));
    await expect.poll(() => popup.isClosed()).toBe(true);

    // A private window.
    await runAction(shell, 'window.newPrivate');
    await expect.poll(() => app.windows().filter((p) => isShell(p.url())).length).toBe(2);
    const hiddenShell = app.windows().find((p) => isShell(p.url()) && p !== shell)!;
    await openTab(hiddenShell, `${site.origin}/second?private`);
    const hidden = await pageWhere(app, (u) => u.endsWith('/second?private'));
    // A new private window starts with its command bar, still up over a tab opened this way: closed, or the card would
    // wait under it (#797).
    await app.windows().filter((p) => isOverlay(p.url())).at(-1)!.keyboard.press('Escape');
    question = ask(hidden, 'confirm', 'In private');
    card = await cardSaying(app, 'In private');
    await expect.poll(() => cardsUp(app)).toEqual([{ over: hidden.url(), whole: true }]);
    await card.getByRole('button', { name: 'Cancel' }).click();
    expect(await question.heard).toBe(false);
    expect(await nativeBoxes(app)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('a mini window has its own card; “Open in” takes a page that’s asking with it', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` }, { args: ['--single-argument', `${site.other}/other`] });
  app.on('window', leaveDialogs);
  for (const p of app.windows()) leaveDialogs(p);
  try {
    const bar = await pageWhere(app, isMini);
    const page = await pageWhere(app, (u) => u === `${site.other}/other`);
    const question = ask(page, 'confirm', 'In a mini window');
    const card = await cardSaying(app, 'In a mini window');
    await expect.poll(() => cardsUp(app)).toEqual([{ over: page.url(), whole: true }]);
    await bar.getByRole('button', { name: /^Open in/ }).first().click();
    await expect.poll(() => app.windows().filter((p) => !p.isClosed() && isMini(p.url())).length).toBe(0);
    await expect.poll(() => cardsUp(app)).toEqual([{ over: page.url(), whole: true }]);
    // A tab now, and it was asking as it became one: its row says so from another tab (so it never sleeps meanwhile).
    const shell = await pageWhere(app, isShell);
    const { windowId, tabId } = await where(shell);
    await openTab(shell, `${site.origin}/second`);
    await expect(row(shell, /^Other/).locator('[data-asks]')).toBeVisible();
    expect(await cardsUp(app)).toEqual([]);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: tabId });
    await expect.poll(() => cardsUp(app)).toEqual([{ over: page.url(), whole: true }]);
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe(true);
    await openTab(shell, `${site.origin}/second`);
    await expect(shell.locator('[data-asks]')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('Open as tab takes a Peek that’s asking with it, and its tab’s row says so', async () => {
  const { app, shell, page } = await open('/');
  try {
    await runAction(shell, 'tab.pin');
    await clickLink(app, page.url(), '#out');
    const peek = await pageWhere(app, (u) => u === `${site.other}/other`);
    const question = ask(peek, 'confirm', 'Asked in Peek');
    const card = await cardSaying(app, 'Asked in Peek');
    const overlay = await pageWhere(app, isOverlay);
    await overlay.getByRole('button', { name: /Open as tab/ }).click();
    await expect(row(shell, /^Other/)).toBeVisible();
    await expect.poll(() => cardsUp(app)).toEqual([{ over: peek.url(), whole: true }]);
    const { windowId, tabId } = await where(shell);
    await openTab(shell, `${site.origin}/second`);
    await expect(row(shell, /^Other/).locator('[data-asks]')).toBeVisible();
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: tabId });
    await expect.poll(() => cardsUp(app)).toEqual([{ over: peek.url(), whole: true }]);
    await expect(card.getByRole('button', { name: 'OK' })).toBeEnabled();
    await card.getByRole('button', { name: 'OK' }).click();
    expect(await question.heard).toBe(true);
  } finally {
    await app.close();
  }
});

for (const mode of ['light', 'dark'] as const) {
  test(`a very long message scrolls in its card, from the keyboard too, and the card reads well to a screen reader (${mode})`, async () => {
    const { app, page } = await open('/', { CHORD_APPEARANCE: mode });
    try {
      await giveKeys(app, page.url());
      let question = ask(page, 'alert', `${'A line of the page’s words.\n'.repeat(60)}${'x'.repeat(20_000)}`);
      const card = await cardSaying(app, 'A line of the page’s words.');
      const message = card.getByRole('group', { name: 'Message' });
      await expect(message).toContainText('…');
      expect((await message.innerText()).length).toBeLessThan(2100);
      await expect(card.getByRole('button', { name: 'OK' })).toBeInViewport({ ratio: 1 });
      await message.focus();
      await card.keyboard.press('End');
      await expect.poll(() => message.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      expectClean(await audit(card, 'a long alert', { appearance: mode }));
      await card.getByRole('button', { name: 'OK' }).click();
      await question.heard;
      question = ask(page, 'prompt', 'Name this board:', 'Untitled');
      await cardSaying(app, 'Name this board:');
      expectClean(await audit(card, 'a prompt from a page that asked before', { appearance: mode }));
      await card.getByRole('button', { name: 'Cancel' }).click();
      expect(await question.heard).toBe('nothing');
    } finally {
      await app.close();
    }
  });
}

test('prompt() in the top page: as Chromium’s to a page that looks, its own left alone, asked as it loads, and nothing left behind', async () => {
  const { app, page } = await open('/');
  try {
    // As confirm's is, but for its name (page-prompt.ts says what's left to see).
    const look = (name: string) =>
      page.evaluate((n) => {
        const fn = (window as unknown as Record<string, (...a: unknown[]) => unknown>)[n]!;
        const says = (run: () => unknown) => {
          try {
            return String(run());
          } catch (error) {
            return String(error);
          }
        };
        const { writable, enumerable, configurable } = Object.getOwnPropertyDescriptor(window, n)!;
        return {
          property: { writable, enumerable, configurable },
          length: fn.length,
          isFunction: fn instanceof Function,
          prototype: 'prototype' in fn,
          keys: Reflect.ownKeys(fn),
          made: says(() => Reflect.construct(fn, [])).replace(n, 'it'),
          calledOnAnother: says(() => Reflect.apply(fn, {}, [])),
        };
      }, name);
    expect(await look('prompt')).toEqual(await look('confirm'));
    expect(await page.evaluate(() => [prompt.name, String(prompt)])).toEqual(['prompt', 'function () { [native code] }']);
    // Its calls add nothing to the page's document.
    await page.reload();
    await page.evaluate(() => {
      const w = window as unknown as { made: string[] };
      w.made = [];
      new MutationObserver((all) => all.forEach((m) => m.addedNodes.forEach((n) => w.made.push(n.nodeName)))).observe(document, { childList: true, subtree: true });
    });
    for (const text of ['one', 'two']) {
      const question = ask(page, 'prompt', `Say ${text}`);
      const card = await cardSaying(app, `Say ${text}`);
      await expect(card.getByRole('alertdialog', { name: `${new URL(site.origin).host} asks` })).toBeVisible();
      await card.getByRole('textbox').fill(text);
      await card.getByRole('button', { name: 'OK' }).click();
      expect(await question.heard).toBe(text);
    }
    expect(await page.evaluate(() => [(window as unknown as { made: string[] }).made, window.length])).toEqual([[], 0]);
    expect(await page.evaluate(() => Object.getOwnPropertyNames(window).filter((n) => /chord|electron|refus|mend/i.test(n)))).toEqual([]);

    // A page served with no site of its own asks as any.
    const boxed = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': 'sandbox allow-scripts allow-modals' });
      response.end('<title>Boxed</title><script>let r; try { r = String(prompt("From a boxed page")); } catch (e) { r = String(e); } document.title = r;</script>');
    });
    await new Promise<void>((done) => boxed.listen(0, '127.0.0.1', () => done()));
    void page.goto(`http://127.0.0.1:${(boxed.address() as AddressInfo).port}/`).catch(() => undefined);
    const boxedCard = await cardSaying(app, 'From a boxed page');
    await boxedCard.getByRole('textbox').fill('boxed');
    await boxedCard.getByRole('button', { name: 'OK' }).click();
    await expect(page).toHaveTitle('boxed');
    boxed.close();

    await page.goto(`${site.origin}/own-prompt`);
    expect(await page.evaluate(() => prompt('hello'))).toBe('mine: hello');
    // Asked by a script in the head, as the page loads.
    void page.goto(`${site.origin}/on-load`).catch(() => undefined);
    const card = await cardSaying(app, 'Who is it?');
    await card.getByRole('textbox').fill('me');
    await card.getByRole('button', { name: 'OK' }).click();
    await expect(page).toHaveTitle('got me');
  } finally {
    await app.close();
  }
});

/* ---------- with no Playwright: Chord, and a bare Electron, run by themselves ---------- */

const electronPath = createRequire(import.meta.url)('electron') as unknown as string;
const fixtures = resolve(appDir, 'test/fixtures/page-dialogs');

/** Run Electron to its end: how it ended, and what it printed as its result. */
async function alone(args: string[], extra: Record<string, string> = {}): Promise<{ ended: { code: number | null; signal: string | null }; result: unknown; output: string }> {
  const env = { ...process.env, ...extra } as Record<string, string>;
  delete env['ELECTRON_RUN_AS_NODE'];
  const child = spawn(electronPath, args, { env, cwd: appDir });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
  const ended = await new Promise<{ code: number | null; signal: string | null }>((done) => child.once('exit', (code, signal) => done({ code, signal })));
  clearTimeout(timer);
  const said = /^RESULT (.*)$/m.exec(output)?.[1];
  return { ended, result: said ? (JSON.parse(said) as unknown) : null, output: output.slice(-4000) };
}
const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer().listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });

for (const withWhat of ['nothing', 'a debugger', 'DevTools'] as const) {
  test(`#738, with ${withWhat} on the tab and no Playwright: a frame that goes while it asks never ends Chord, and the page goes on`, async () => {
    test.setTimeout(120_000);
    const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
    const port = await freePort();
    try {
      const run = await alone(['-r', join(fixtures, 'chord-alone.cjs'), appDir, '--no-first-run'], {
        CHORD_USER_DATA: profile,
        CHORD_IMPORT_ROOT: join(profile, 'no-browsers'),
        CHORD_HOME_URL: `http://127.0.0.1:${port}/host`,
        CHORD_ALONE_PORT: String(port),
        CHORD_ALONE_WITH: withWhat,
        ...(process.platform === 'linux' && systemPointerAvailable ? { CHORD_ALONE_KEYS: '1' } : {}),
      });
      expect(run.ended, run.output).toEqual({ code: 0, signal: null });
      expect(run.result, run.output).toEqual({ framesOfNextPage: 2, answered: true, nativeBoxes: 0 });
    } finally {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
}

test('Electron still replaces prompt(), in a frame too, still has its two listeners, still hands questions over as Chord reads them, and a world of Chord’s own still has Chromium’s prompt(), for a blank frame too', async () => {
  // A failure here is an Electron that changed: page-prompt.ts and page-dialogs.ts are changed with it, or go
  // (docs/releasing/patch-runbook.md, the Electron checklist).
  const run = await alone([join(fixtures, 'bare.cjs')]);
  expect(run.ended, run.output).toEqual({ code: 0, signal: null });
  expect(run.result, run.output).toEqual({
    listeners: { '-run-dialog': 1, '-cancel-dialogs': 1 },
    runsInAWorld: 'function',
    topPrompt: 'Error: prompt() is not supported.',
    topPromptIs: 'function prompt() { [native code] }',
    framePrompt: 'typed',
    asked: [{ type: 'prompt', message: 'In a frame', text: 'before', origin: 'ours', ids: true, parts: ['frame', 'dialogType', 'messageText', 'defaultPromptText'] }],
    onePartAnswer: 'TypeError: Insufficient number of arguments.',
    closing: 'told, its frame there',
    withPreloads: { framePrompt: 'Error: prompt() is not supported.', worldPrompt: 'typed', asked: ['From the world frame'], electronsCame: 'assigned after the preload' },
    // A blank frame: no preload, Electron's prompt; its load comes as it's put in, with Electron's there; and a world of
    // Chord's own answers for it, by its way from the page (page-prompt.ts).
    blankFrames: {
      preload: 'undefined',
      prompt: 'Error: prompt() is not supported.',
      loadsBeforeTheNextScript: '2',
      loads: JSON.stringify(Array(2).fill('about:blank, its own: Error: prompt() is not supported.')),
      madeByAScript: '1',
      worldPrompt: 'typed',
      asked: ['From the world, for a blank frame frame'],
    },
  });
});
