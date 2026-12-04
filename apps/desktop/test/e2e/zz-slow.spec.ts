/** #836, a probe, never merged: how often the check for a stuck extension (stuck.ts) would be wrong about a healthy one, on computers with far too much to do. */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from '@playwright/test';
import { appDir } from './a11y-kit';
import { startAgentSite } from './agents-shared';

const PROBE = `
const { app, webContents, WebContentsView } = require('electron');
const fs = require('node:fs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const worked = (pid) => app.getAppMetrics().find((m) => m.pid === pid)?.cpu.cumulativeCPUUsage ?? null;
const rows = [], held = [];
process.on('unhandledRejection', (e) => fs.appendFileSync(process.env.PROBE_OUT + '.error', String(e && e.stack) + '\\n'));
app.whenReady().then(async () => {
  let home;
  for (let i = 0; i < 1200; i++) {
    await wait(100);
    home = webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL() === process.env.CHORD_HOME_URL);
    if (home && home.session.extensions.getAllExtensions().filter((e) => e.name.startsWith('T')).length === 3) break;
  }
  await wait(5000);
  fs.writeFileSync(process.env.PROBE_OUT + '.up', '1');
  const until = Date.now() + Number(process.env.PROBE_MS);
  const exts = home.session.extensions.getAllExtensions().filter((e) => e.name.startsWith('T'));
  for (let n = 0; Date.now() < until; n++) {
    const e = exts[n % exts.length];
    // A new process every other time: the old one ended, and its page wanted at once.
    const view = new WebContentsView({ webPreferences: { session: home.session, sandbox: true } }); held.push(view); if (held.length > 3) held.shift();
    const page = view.webContents;
    const t = Date.now();
    let answered = null;
    const heard = () => (answered = Date.now() - t);
    page.loadURL('chrome-extension://' + e.id + '/_generated_background_page.html').then(heard, heard);
    await wait(500);
    const pid = page.getOSProcessId();
    const before = worked(pid);
    await wait(3500);
    const after = worked(pid);
    const at4 = answered;
    for (let i = 0; i < 300 && answered === null; i++) await wait(100);
    rows.push({ e: e.name, n, at4, answered, cpu: before === null || after === null ? null : after - before, wrong: at4 === null && answered !== null && pid === page.getOSProcessId() && before !== null && after !== null && after - before <= 0.02 });
    if (n % 2) { const gone = new Promise((r) => page.once('render-process-gone', r)); page.forcefullyCrashRenderer(); await Promise.race([gone, wait(5000)]); }
    page.close();
    fs.writeFileSync(process.env.PROBE_OUT, JSON.stringify(rows));
  }
  app.exit(0);
});
`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const times of [2, 8, 20])
  test(`healthy, and ${times} times too much to do`, async () => {
    test.setTimeout(20 * 60_000);
    const root = mkdtempSync(join(tmpdir(), 'chord-slow-'));
    const folder = (name: string, files: Record<string, string>) => {
      const d = join(root, name);
      mkdirSync(d);
      for (const [f, text] of Object.entries(files)) writeFileSync(join(d, f), text);
      return d;
    };
    const ext = (name: string, sw: string) => folder(name, { 'sw.js': `${sw}\nchrome.runtime.onInstalled.addListener(() => undefined);`, 'manifest.json': JSON.stringify({ manifest_version: 3, name, version: '1.0', background: { service_worker: 'sw.js' } }) });
    const big = Array.from({ length: 60_000 }, (_, i) => `function f${i}(a, b) { const x = a * ${i} + b; return x > 3 ? [x, 'text ${i}'] : { x, b }; }`).join('\n');
    const exts = [ext('T plain', ''), ext('T big', `${big}\nlet s = 0; ${Array.from({ length: 3000 }, (_, i) => `s += f${i}(1, 2).length | 0;`).join('')}`), ext('T sleeps', `const end = Date.now() + 3000; const a = new Int32Array(new SharedArrayBuffer(4)); try { Atomics.wait(a, 0, 0, 3000); } catch { while (Date.now() < end); }`)];
    const others = Array.from({ length: 30 }, (_, i) => folder(`c${i}`, { 'c.js': '', 'manifest.json': JSON.stringify({ manifest_version: 3, name: `C${i}`, version: '1.0', content_scripts: [{ matches: Array.from({ length: 1500 }, (_, k) => `https://site${k}-${i}.example/*`), js: ['c.js'] }] }) }));
    const probe = join(root, 'probe.cjs');
    writeFileSync(probe, PROBE);
    const site = await startAgentSite();
    const out = join(root, 'out.json');
    const env: Record<string, string | undefined> = { ...process.env, CHORD_USER_DATA: join(root, 'profile'), CHORD_HOME_URL: `${site.origin}/notes`, CHORD_LOAD_EXTENSION: [...others, ...exts].join(delimiter), PROBE_OUT: out, PROBE_MS: String(9 * 60_000) };
    delete env['ELECTRON_RUN_AS_NODE'];
    const exe = createRequire(join(appDir, 'package.json'))('electron') as unknown as string;
    const child = spawn(exe, ['-r', probe, appDir], { env, cwd: appDir, stdio: 'ignore' });
    let gone = false;
    child.once('exit', () => (gone = true));
    let busy: ChildProcess[] = [];
    for (let i = 0; i < 1800 && !existsSync(`${out}.up`); i++) await sleep(100);
    busy = Array.from({ length: cpus().length * times }, () => spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' }));
    for (let i = 0; i < 1100 && !gone; i++) await sleep(1000 * 0.9);
    child.kill('SIGKILL');
    busy.forEach((b) => b.kill('SIGKILL'));
    site.server.close();
    const rows = JSON.parse(readFileSync(out, 'utf8')) as { e: string; n: number; at4: number | null; answered: number | null; cpu: number | null; wrong: boolean }[];
    const late = rows.filter((r) => r.at4 === null);
    console.log(`TALLY load ${times} ${JSON.stringify({ n: rows.length, late: late.length, wrong: rows.filter((r) => r.wrong).length, never: rows.filter((r) => r.answered === null).length, slowest: Math.max(...rows.map((r) => r.answered ?? -1)), lateRows: late.slice(0, 12), error: existsSync(`${out}.error`) ? readFileSync(`${out}.error`, 'utf8').slice(0, 300) : null })}`);
  });
