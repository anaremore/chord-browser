/**
 * #836, a probe, never merged: Electron alone (no Chord, nothing attached). An extension whose worker waits 300 ms and then draws,
 * with others loaded in that gap. If Chromium runs its script under the lock that each load takes, it's stuck; without the
 * drawing, or without the others, it isn't. And what gets a stuck one going.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from '@playwright/test';
import { appDir } from './a11y-kit';

const MAIN = `
const { app, session, BrowserWindow } = require('electron');
const fs = require('node:fs');
const how = JSON.parse(process.env.HOW);
const t0 = Date.now();
const said = [];
const at = (w) => said.push((Date.now() - t0) + ' ' + w);
const out0 = {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms) => Promise.race([p.then(() => true, (e) => String(e).slice(0, 120)), wait(ms).then(() => false)]);
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const s = session.fromPartition(how.kept ? 'persist:kept' : 'persist:new');
  s.serviceWorkers.on('running-status-changed', (d) => at('worker ' + d.versionId + ' ' + d.runningStatus));
  s.serviceWorkers.on('registration-completed', (_e, d) => at('registered ' + d.scope.slice(19, 23)));
  s.serviceWorkers.on('console-message', (_e, d) => at('says ' + d.message.slice(0, 100)));
  const page = (id, file) => {
    const w = new BrowserWindow({ show: false, webPreferences: { session: s, sandbox: true } });
    return { w, loaded: w.loadURL('chrome-extension://' + id + '/' + file) };
  };
  for (const b of how.before) await s.extensions.loadExtension(b);
  at('before loaded');
  const a = await s.extensions.loadExtension(how.a);
  out0.after = how.before.length ? s.extensions.getAllExtensions().filter((e) => e.id > a.id).length : 0;
  at('A loaded');
  // The others, one every how.every ms, from now on: some fall into the gap.
  for (const b of how.others) { await wait(how.every); await s.extensions.loadExtension(b); }
  at('others loaded');
  await wait(Math.max(0, 1500 - (Date.now() - t0)));
  const p = page(a.id, 'page.html');
  const ok = await within(p.loaded, 6000);
  at('page ' + ok);
  const out = { ok, ...out0 };
  if (ok === false) {
    const pid = p.w.webContents.getOSProcessId();
    const cpu = () => app.getAppMetrics().find((m) => m.pid === pid)?.cpu.cumulativeCPUUsage ?? null;
    const before = cpu();
    await wait(1000);
    out.cpu = [before, cpu()];
    const blank = page(a.id, '_generated_background_page.html');
    out.blank = await within(blank.loaded, 2000);
    out.samePid = blank.w.webContents.getOSProcessId() === pid;
    const t = Date.now();
    if (how.remedy === 'start') out.start = await within(s.serviceWorkers.startWorkerForScope('chrome-extension://' + a.id + '/'), 6000);
    if (how.remedy === 'reload') { s.extensions.removeExtension(a.id); out.reload = await within(s.extensions.loadExtension(how.a), 6000); }
    if (how.remedy === 'kill' || how.remedy === 'kill-reload') {
      const gone = new Promise((r) => p.w.webContents.once('render-process-gone', (_e, d) => r(d.reason)));
      p.w.webContents.forcefullyCrashRenderer();
      out.gone = await Promise.race([gone, wait(3000).then(() => 'not said')]);
      at('process ended: ' + out.gone);
    }
    if (how.remedy === 'kill-reload') { s.extensions.removeExtension(a.id); out.reload = await within(s.extensions.loadExtension(how.a), 6000); }
    if (how.remedy === 'wait') await wait(80000);
    const again = page(a.id, 'page.html');
    out.again = await within(again.loaded, 6000);
    out.againMs = Date.now() - t;
    out.newPid = again.w.webContents.getOSProcessId() !== pid;
    // And its worker: does it answer a message from the page?
    if (out.again === true) out.worker = await Promise.race([again.w.webContents.executeJavaScript("chrome.runtime.sendMessage('hi').catch((e) => String(e))"), wait(10000).then(() => 'no answer')]).catch((e) => String(e).slice(0, 100));
    out.first = p.w.isDestroyed() ? 'closed' : await within(p.loaded, 1);
  }
  fs.writeFileSync(process.env.OUT, JSON.stringify({ ...out, said }));
  app.exit(0);
});
`;

interface Arm { name: string; draw: boolean; others: number; before?: number; heavy?: number; remedy?: 'start' | 'reload' | 'kill' | 'kill-reload' | 'wait'; rounds: number }
const ARMS: Arm[] = [
  { name: 'before 30 heavy', draw: true, others: 0, before: 30, heavy: 1500, rounds: 20 },
  { name: 'before 30 heavy, draws nothing', draw: false, others: 0, before: 30, heavy: 1500, rounds: 12 },
  { name: 'before 1 heavy', draw: true, others: 0, before: 1, heavy: 20000, rounds: 24 },
  { name: 'before 5 light', draw: true, others: 0, before: 5, heavy: 1, rounds: 24 },
  ...(['start', 'reload', 'kill', 'kill-reload', 'wait'] as const).map((remedy) => ({ name: `cure ${remedy}`, draw: true, others: 0, before: 30, heavy: 1500, remedy, rounds: remedy === 'wait' ? 8 : 14 })),
];

for (const arm of ARMS)
  test(`lock: ${arm.name}`, async () => {
    test.setTimeout(30 * 60_000);
    const root = mkdtempSync(join(tmpdir(), 'chord-lock-'));
    const exe = createRequire(join(appDir, 'package.json'))('electron') as unknown as string;
    const dir = (name: string, files: Record<string, string>) => {
      const d = join(root, name);
      mkdirSync(d);
      for (const [f, text] of Object.entries(files)) writeFileSync(join(d, f), text);
      return d;
    };
    const a = dir('a', {
      'manifest.json': JSON.stringify({ manifest_version: 3, name: 'A', version: '1.0', background: { service_worker: 'sw.js' } }),
      'page.html': '<title>A</title>',
      'sw.js': `const end = Date.now() + 300; while (Date.now() < end);\n${arm.draw ? "const g = new OffscreenCanvas(16, 16).getContext('2d'); g.fillRect(0, 0, 16, 16);" : ''}\nchrome.runtime.onMessage.addListener((m, s, reply) => void reply('hello'));`,
    });
    const others = Array.from({ length: arm.others }, (_, i) => dir(`b${i}`, { 'manifest.json': JSON.stringify({ manifest_version: 3, name: `B${i}`, version: '1.0' }) }));
    // Told of before A, each with a lot to read: a content script for many sites.
    const before = Array.from({ length: arm.before ?? 0 }, (_, i) => dir(`c${i}`, { 'c.js': '', 'manifest.json': JSON.stringify({ manifest_version: 3, name: `C${i}`, version: '1.0', content_scripts: [{ matches: Array.from({ length: arm.heavy ?? 1 }, (_, n) => `https://site${n}-${i}.example/*`), js: ['c.js'] }] }) }));
    const main = dir('app', { 'package.json': JSON.stringify({ name: 'lock', main: 'main.cjs' }), 'main.cjs': MAIN });
    const tally = { after: 0, ok: 0, stuck: 0, other: 0, again: 0, worker: 0, flat: 0, blankSilent: 0 };
    for (let i = 0; i < arm.rounds; i++) {
      const out = join(root, `out-${i}.json`);
      const data = mkdtempSync(join(tmpdir(), 'chord-lock-data-'));
      const child = spawn(exe, [main, `--user-data-dir=${data}`], { env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: undefined as unknown as string, OUT: out, HOW: JSON.stringify({ a, others, before, every: 60, remedy: arm.remedy ?? null }) }, stdio: 'ignore' });
      await Promise.race([new Promise((r) => child.once('exit', r)), new Promise((r) => setTimeout(r, 150_000))]);
      child.kill('SIGKILL');
      const got = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { ok: unknown; again?: unknown; worker?: unknown; blank?: unknown; cpu?: [number, number] }) : { ok: 'no answer' };
      tally[got.ok === true ? 'ok' : got.ok === false ? 'stuck' : 'other']++;
      if ((got as { after?: number }).after) tally.after++;
      if (got.again === true) tally.again++;
      if (got.worker === 'hello') tally.worker++;
      if (got.blank === false) tally.blankSilent++;
      if (got.cpu && got.cpu[1] - got.cpu[0] < 0.01) tally.flat++;
      if (i < 2 || got.ok !== true) console.log(`${arm.name} ${i}: ${JSON.stringify(got).slice(0, 1100)}`);
      rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    console.log(`TALLY ${arm.name} ${JSON.stringify(tally)}`);
    rmSync(root, { recursive: true, force: true });
  });
