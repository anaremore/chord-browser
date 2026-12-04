/**
 * An extension that Chromium leaves waiting for itself for good (#836): its button gets it going again (main/extensions/stuck.ts).
 * It's stuck here nearly every time: its new process has a lot to be told of the others first, and its worker, which waits and
 * then draws, is there before that's over.
 *
 * Nothing is attached to Chord here: Playwright would keep the extension stuck. A script beside its main presses the button.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { appDir } from './a11y-kit';

/** Presses the extension's button once it's loaded, and says what came of it. */
const PRESS = `
const { app, webContents } = require('electron');
const fs = require('node:fs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = { freed: false, came: null, worker: null };
const warn = console.warn;
console.warn = (...a) => { if (String(a[0]).includes('was stuck')) out.freed = true; warn(...a); };
const all = () => webContents.getAllWebContents().filter((c) => !c.isDestroyed());
app.whenReady().then(async () => {
  let ext, shell;
  for (let i = 0; i < 600 && !(ext && shell); i++) {
    await wait(100);
    shell = all().find((c) => c.getURL().includes('shell') && !c.isLoading());
    ext = all().flatMap((c) => c.session.extensions.getAllExtensions()).find((e) => e.name === 'Draws as it starts');
  }
  await wait(3000);
  const url = 'chrome-extension://' + ext.id + '/popup.html';
  const t = Date.now();
  await shell.executeJavaScript('chord.extensions.activate(' + JSON.stringify(ext.id) + ', { x: 20, y: 80, width: 28, height: 28 })');
  let popup;
  for (; Date.now() - t < 25000 && !popup; await wait(50)) popup = all().find((c) => c.getURL() === url && !c.isLoading());
  if (popup) out.came = Date.now() - t;
  else out.pages = all().map((c) => c.getURL() + (c.isLoading() ? ' loading' : '') + (c.isCrashed() ? ' gone' : ''));
  if (popup) for (let i = 0; i < 100 && !String(out.worker).startsWith('hello'); i++, await wait(100)) out.worker = await Promise.race([popup.executeJavaScript("document.getElementById('said').textContent").catch(String), wait(2000).then(() => 'silent')]);
  fs.writeFileSync(process.env.PRESS_OUT, JSON.stringify(out));
  app.exit(0);
}).catch((e) => { fs.writeFileSync(process.env.PRESS_OUT, JSON.stringify({ ...out, error: String(e) })); app.exit(1); });
`;

const OTHERS = 30;

test('an extension that’s stuck opens from its button all the same, and its worker runs again', async () => {
  test.slow();
  // Its setup is made to get stuck, and that's shown on Linux only (#836): elsewhere it may not, and then it shows nothing.
  test.skip(process.platform !== 'linux', 'its setup is shown to get stuck on Linux only');
  const root = mkdtempSync(join(tmpdir(), 'chord-stuck-'));
  const folder = (name: string, files: Record<string, string>) => {
    const dir = join(root, name);
    mkdirSync(dir);
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
    return dir;
  };
  const others = Array.from({ length: OTHERS }, (_, i) =>
    folder(`other-${i}`, { 'c.js': '', 'manifest.json': JSON.stringify({ manifest_version: 3, name: `Other ${i}`, version: '1.0', content_scripts: [{ matches: Array.from({ length: 1500 }, (_, n) => `https://site${n}-${i}.example/*`), js: ['c.js'] }] }) }),
  );
  const stuck = folder('stuck', {
    'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Draws as it starts', version: '1.0', background: { service_worker: 'sw.js' }, action: { default_popup: 'popup.html' } }),
    'popup.html': '<!doctype html><title>Popup</title><p id="said">nothing yet</p><script src="popup.js"></script>',
    'popup.js': `chrome.runtime.sendMessage('hi').then((m) => { document.getElementById('said').textContent = m; }, (e) => { document.getElementById('said').textContent = String(e); });`,
    'sw.js': `const end = Date.now() + 300; while (Date.now() < end);\nnew OffscreenCanvas(16, 16).getContext('2d').fillRect(0, 0, 16, 16);\nchrome.runtime.onInstalled.addListener(() => undefined);\nchrome.runtime.onMessage.addListener((_m, _s, reply) => void reply('hello from its worker'));`,
  });
  const press = join(root, 'press.cjs');
  writeFileSync(press, PRESS);
  const electron = createRequire(join(appDir, 'package.json'))('electron') as unknown as string;
  /** One launch of its own, and what came of the press. */
  const launch = async (n: number) => {
    const out = join(root, `out-${n}.json`);
    const env: Record<string, string | undefined> = { ...process.env, CHORD_USER_DATA: join(root, `profile-${n}`), CHORD_HOME_URL: 'data:text/html,<title>Home</title>', CHORD_LOAD_EXTENSION: [...others, stuck].join(delimiter), PRESS_OUT: out };
    delete env['ELECTRON_RUN_AS_NODE'];
    const chord = spawn(electron, ['-r', press, appDir, '--no-first-run'], { env, cwd: appDir, stdio: 'ignore' });
    try {
      await expect.poll(() => existsSync(out), { timeout: 120_000 }).toBe(true);
      return JSON.parse(readFileSync(out, 'utf8')) as { freed: boolean; came: number | null; worker: string | null };
    } finally {
      chord.kill('SIGKILL');
    }
  };
  try {
    // Most launches it's stuck, but not all, and the ones that aren't can come in a row (five once in CI): another, then. Each that
    // isn't still has to open its popup and hear its worker.
    let freed = false;
    for (let n = 0; n < 10 && !freed; n++) {
      const said = await launch(n);
      console.log(`[#836] ${JSON.stringify(said)}`);
      expect(said).toMatchObject({ came: expect.any(Number), worker: 'hello from its worker' });
      ({ freed } = said);
    }
    // Never stuck here: nothing was shown of the remedy, which is no failure of Chord's. Said, as a skip, not passed in silence.
    test.skip(!freed, 'not stuck in ten launches, so the remedy wasn’t shown this time');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
