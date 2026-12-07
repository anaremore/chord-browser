/**
 * *Quit* ends Chord, whatever is open, with everything saved (#826; main/quit.ts). Before it, a page that kept its window
 * kept all of Chord: its database closed by then, and started again it looked as ever and saved nothing.
 *
 * Playwright answers a page's `beforeunload` itself unless a listener is there: every page here has one that does nothing.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { appDir, isSettings, isShell, launch, pageWhere, runAction, startSite, windowsHaveKeys, type ChordGlobal, type Site } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();
test.describe.configure({ timeout: 120_000 });

let site: Site;
test.beforeAll(async () => {
  site = await startSite({
    '/': '<title>Notes</title><h1>Notes</h1><button id=b onclick="pip()">Float</button><canvas id=c width=320 height=180 hidden></canvas><video id=v muted></video>' +
      '<script>const g = c.getContext("2d"); setInterval(() => { g.fillStyle = "hsl(" + (Date.now() / 20) % 360 + " 70% 50%)"; g.fillRect(0, 0, 320, 180); }, 50);' +
      'v.srcObject = c.captureStream(20); v.play(); function pip() { v.requestPictureInPicture().then(() => (document.title = "Floating"), (e) => (document.title = String(e))); }</script>',
    '/last': '<title>Last</title><h1>Last</h1>',
  });
});
test.afterAll(() => site.server.close());

/** Its own window, with unsaved changes once `unsaved` is set; and one that opens windows as long as it can. */
const FILES: Record<string, string> = {
  'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Keeper', version: '1.0', permissions: ['tabs'], action: { default_popup: 'popup.html', default_title: 'Keeper' }, background: { service_worker: 'worker.js' } }),
  'popup.html': '<!doctype html><title>Popup</title><body style="width:200px">Popup',
  'own.html': '<!doctype html><title>Own window</title><input id=i><script src="own.js"></script>',
  'own.js': 'addEventListener("beforeunload", (e) => { if (window.unsaved) { e.preventDefault(); e.returnValue = "x"; } });',
  'worker.js': 'chrome.runtime.onMessage.addListener((m) => { if (m === "open") setInterval(() => { for (const type of ["popup", "normal"]) chrome.windows.create({ url: "own.html", type }).catch(() => {}); }, 15); });',
};
const extension = () => {
  const dir = mkdtempSync(join(tmpdir(), 'chord-e2e-ext-'));
  for (const [file, body] of Object.entries(FILES)) writeFileSync(join(dir, file), body);
  return dir;
};
interface Chrome {
  chrome: { windows: { create(o: object): Promise<unknown> }; runtime: { sendMessage(m: unknown): Promise<unknown> } };
}

async function open(env: Record<string, string> = {}, profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'))) {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, ...env }, { profile });
  const leave = (page: Page) => void page.on('dialog', () => undefined);
  app.on('window', leave);
  for (const page of app.windows()) leave(page);
  const shell = await pageWhere(app, isShell);
  await windowsHaveKeys(app);
  const page = await pageWhere(app, (url) => url === `${site.origin}/`);
  await page.waitForLoadState();
  return { app, shell, page, profile };
}

/**
 * Its window in front, as a hand's click on the button puts it: Playwright's click doesn't, and a popup asked for while another of
 * Chord's windows is in front never shows (#413).
 */
const toFront = (app: ElectronApplication, shell: Page) =>
  expect
    .poll(() =>
      app.evaluate(({ BaseWindow }, url) => {
        const own = BaseWindow.getAllWindows().find((w) => w.contentView.children.some((v) => (v as { webContents?: { getURL(): string } }).webContents?.getURL() === url));
        // The window manager brings it a moment later (X11).
        if (own && !own.isFocused()) own.focus();
        return own?.isFocused() ?? false;
      }, shell.url()),
    )
    .toBe(true);
/** Its popup, from its button. */
async function popup(app: ElectronApplication, shell: Page): Promise<Page> {
  const shown = () => app.windows().some((p) => !p.isClosed() && p.url().endsWith('/popup.html'));
  // Pressed as something else took the keyboard, it closes as it comes (#413): pressed again then, as a hand would.
  await expect(async () => {
    if (!shown()) {
      await toFront(app, shell);
      await shell.locator('[data-placement="sidebar"]').getByRole('button', { name: 'Keeper' }).click({ timeout: 5_000 });
    }
    await expect.poll(shown, { timeout: 3_000 }).toBe(true);
  }).toPass({ timeout: 30_000 });
  const page = await pageWhere(app, (url) => url.endsWith('/popup.html'));
  await page.waitForLoadState();
  return page;
}
async function ownWindow(app: ElectronApplication, shell: Page): Promise<Page> {
  const came = () => app.windows().some((p) => !p.isClosed() && p.url().endsWith('/own.html'));
  // Asked from its popup, which closes as something else takes the focus (#413): it can go before it's asked, or as it is, and
  // nothing comes. Then asked again from a fresh one (#919). Its window taking the focus can close it before it answers, too.
  let said: unknown = null;
  await expect(async () => {
    if (came()) return;
    const from = await popup(app, shell);
    said = await from
      .evaluate(() => (globalThis as unknown as Chrome).chrome.windows.create({ url: 'own.html', type: 'popup', width: 420, height: 320 }).then(() => null))
      .catch((error: unknown) => error);
    await expect.poll(came, { timeout: 5_000, message: `its own window; windows.create said ${String(said)}` }).toBe(true);
  }).toPass({ timeout: 45_000 });
  const page = await pageWhere(app, (url) => url.endsWith('/own.html'));
  await page.waitForLoadState();
  // A page you haven't used keeps nothing.
  await page.click('#i');
  await page.keyboard.type('more');
  await page.evaluate(() => void ((window as unknown as { unsaved: boolean }).unsaved = true));
  return page;
}

/** How the process ends; `byLimit`: only by its last resort, as something held a window (quit.ts). */
function ending(app: ElectronApplication): Promise<{ code: number | null; byLimit: boolean }> {
  let said = '';
  app.process().stderr?.on('data', (chunk: Buffer) => (said += chunk.toString()));
  return new Promise((done) => app.process().once('close', (code) => done({ code, byLimit: said.includes('something still holds a window') })));
}
/** Longer than its last resort, by far: Chromium's own files are written as the process goes, and a busy disk has taken 20 s (measured). */
const ENDS_MS = 60_000;
const within = <T>(promise: Promise<T>, ms = ENDS_MS): Promise<T | 'still running'> => Promise.race([promise, new Promise<'still running'>((done) => setTimeout(() => done('still running'), ms))]);

test('an extension’s window with unsaved changes, developer tools in a window, a floating video and Settings: Quit ends Chord, in order', async () => {
  const { app, shell, page } = await open({ CHORD_LOAD_EXTENSION: extension() });
  await runAction(shell, 'app.devtools');
  await runAction(shell, 'app.devtoolsWindow');
  await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().some((c) => c.getURL().startsWith('devtools://')))).toBe(true);
  await page.click('#b');
  await expect(page).toHaveTitle('Floating');
  await runAction(shell, 'app.settings');
  await pageWhere(app, isSettings);
  await ownWindow(app, shell);
  const over = ending(app);
  await app.evaluate(({ app: a }) => void setTimeout(() => a.quit(), 0)).catch(() => undefined);
  // The extension's window asks, as any page does (#842).
  const leave = () => app.windows().map((p) => p.getByRole('alertdialog', { name: 'Leave this page?' }).getByRole('button', { name: 'Leave' }));
  const there = async () => (await Promise.all(leave().map((button) => button.isEnabled({ timeout: 100 }).catch(() => false)))).indexOf(true);
  await expect.poll(there, { timeout: 15_000 }).toBeGreaterThanOrEqual(0);
  await leave()[await there()]!.click();
  expect(await within(over)).toEqual({ code: 0, byLimit: false });
});

test('an extension that opens windows as fast as it can: none keeps Chord', async () => {
  const { app, shell } = await open({ CHORD_LOAD_EXTENSION: extension() });
  const from = await popup(app, shell);
  const over = ending(app);
  await from.evaluate(() => (globalThis as unknown as Chrome).chrome.runtime.sendMessage('open')).catch(() => undefined);
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), { timeout: 10_000 }).toBeGreaterThan(2);
  await app.evaluate(({ app: a }) => void setTimeout(() => a.quit(), 0)).catch(() => undefined);
  expect(await within(over)).toEqual({ code: 0, byLimit: false });
});

test('a window that nothing here knows how to close: Chord ends without it, once it’s saved', async () => {
  const { app } = await open();
  const over = ending(app);
  await app
    .evaluate(({ app: a, BaseWindow }) => {
      new BaseWindow({ width: 300, height: 200 }).on('close', (event) => event.preventDefault());
      setTimeout(() => a.quit(), 0);
    })
    .catch(() => undefined);
  expect(await within(over)).toEqual({ code: 0, byLimit: true });
});

test('New window, New private window and Settings pressed as it quits: none opens, and your windows are the same two next time', async () => {
  const { app, shell, profile } = await open();
  await runAction(shell, 'window.new');
  const windows = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length);
  await expect.poll(windows).toBe(2);
  const over = ending(app);
  await shell.evaluate(() => {
    const { action } = (window as unknown as ChordGlobal).chord;
    setInterval(() => { for (const a of ['window.new', 'window.newPrivate', 'app.settings']) action.run(a).catch(() => undefined); }, 5);
    // From the first moment of it: it's over before a test could press anything.
    void action.run('app.quit');
  });
  expect(await within(over)).toEqual({ code: 0, byLimit: false });
  const again = await launch({ CHORD_HOME_URL: `${site.origin}/` }, { profile });
  const shown = () => again.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length);
  await expect.poll(shown).toBe(2);
  await (await pageWhere(again, isShell)).waitForTimeout(1000);
  expect(await shown()).toBe(2);
  await again.close();
});

// As Electron tells each: a second start (with a link, or none) and, on a Mac, the Dock's click or Spotlight's.
for (const how of ['a second start, with a link', 'a second start', 'the Dock'] as const) test(`Chord started again as it quits (${how}): that one opens no window, and a new one does once it has gone`, async () => {
  const { app } = await open();
  const said = join(mkdtempSync(join(tmpdir(), 'chord-e2e-')), 'said.json');
  const over = ending(app);
  const links = how === 'a second start, with a link' ? [`${site.origin}/last`] : [];
  await app.evaluate(
    ({ app: a, BaseWindow }, { file, dock, urls }) => {
      const { writeFileSync: write } = process.getBuiltinModule('node:fs');
      const told = { opened: 0, relaunched: [] as unknown[] };
      const keep = () => write(file, JSON.stringify(told));
      // (The real thing is the next test's: here nothing is to be left running.)
      a.relaunch = (options) => (told.relaunched.push(options?.args?.filter((arg) => arg.startsWith('http'))), keep());
      setTimeout(() => {
        a.quit();
        const before = BaseWindow.getAllWindows().length;
        if (dock) a.emit('activate', {}, false);
        else a.emit('second-instance', {}, ['chord', ...urls], '/');
        told.opened = BaseWindow.getAllWindows().length - before;
        keep();
      }, 0);
    },
    { file: said, dock: how === 'the Dock', urls: links },
  ).catch(() => undefined);
  expect(await within(over)).toEqual({ code: 0, byLimit: false });
  expect(JSON.parse(readFileSync(said, 'utf8'))).toEqual({ opened: 0, relaunched: [links] });
});

test('and for real, with no Playwright: started again with a link as it quits, Chord ends, and one new Chord opens that link', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const log = join(mkdtempSync(join(tmpdir(), 'chord-e2e-')), 'quit.log');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CHORD_USER_DATA: profile,
    CHORD_IMPORT_ROOT: join(profile, 'no-browsers'),
    CHORD_HOME_URL: `${site.origin}/`,
    CHORD_AGAIN_URL: `${site.origin}/last`,
    CHORD_AGAIN_LOG: log,
  };
  delete env['ELECTRON_RUN_AS_NODE'];
  const electron = createRequire(import.meta.url)('electron') as unknown as string;
  const first = spawn(electron, ['-r', resolve(import.meta.dirname, '../fixtures/quit/started-again.cjs'), appDir, '--no-first-run'], { env, stdio: 'ignore' });
  const ended = new Promise<number | null>((done) => first.once('exit', done));
  expect(await within(ended)).toBe(0);
  const lines = () => readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { what: string; pid: number; urls?: string[] });
  await expect.poll(() => lines().length, { timeout: 60_000 }).toBe(2);
  // Another would have come by now, and said so.
  await new Promise((done) => setTimeout(done, 3000));
  const [one, next, ...more] = lines();
  expect([one!.what, one!.pid, next!.what, next!.urls, more]).toEqual(['the first', first.pid, 'the next', [`${site.origin}/last`], []]);
  expect(next!.pid).not.toBe(first.pid);
});
