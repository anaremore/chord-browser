/**
 * #413, a probe, never merged: the look at load (docs/decisions/extensions-stuck-at-load.md), as it would be, on healthy extensions
 * at launch. Each launch, 6 s after each healthy extension's load, if its worker hasn't started: #887's look, without ending anything,
 * and whether it would have. None of these can be stuck by #836 (they draw nothing), so any "would end" is a false alarm.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { appDir } from './a11y-kit';

const PROBE = `
const { app, WebContentsView } = require('electron');
const fs = require('node:fs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = [];
const write = () => fs.writeFileSync(process.env.PROBE_OUT, JSON.stringify(rows));
const worked = (pid) => app.getAppMetrics().find((m) => m.pid === pid)?.cpu.cumulativeCPUUsage ?? null;
app.on('session-created', (s) => {
  s.extensions.on('extension-loaded', (_e, ext) => {
    if (!ext.name.startsWith('Healthy')) return;
    const at = Date.now();
    setTimeout(async () => {
      const own = 'chrome-extension://' + ext.id + '/';
      const running = Object.values(s.serviceWorkers.getAllRunning()).some((w) => w.scope === own);
      if (running) { rows.push({ name: ext.name, started: true }); return write(); }
      const view = new WebContentsView({ webPreferences: { session: s, sandbox: true } });
      let answered = false;
      view.webContents.loadURL(own + '_generated_background_page.html').then(() => (answered = true), () => (answered = true));
      await wait(500);
      const pid = view.webContents.getOSProcessId();
      const before = worked(pid);
      await wait(3500);
      const after = worked(pid);
      const later = Object.values(s.serviceWorkers.getAllRunning()).some((w) => w.scope === own);
      const wouldEnd = !answered && before !== null && after !== null && after - before <= 0.02;
      rows.push({ name: ext.name, started: false, answered, cpu: before === null || after === null ? null : +(after - before).toFixed(3), wouldEnd, startedBy: later, ms: Date.now() - at });
      view.webContents.close();
      write();
    }, 6000);
  });
});
`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const times of [2, 8])
  test(`healthy at launch, ${times} times too much to do`, async () => {
    test.setTimeout(30 * 60_000);
    const root = mkdtempSync(join(tmpdir(), 'chord-launch-'));
    const folder = (name: string, files: Record<string, string>) => {
      const d = join(root, name);
      mkdirSync(d);
      for (const [f, text] of Object.entries(files)) writeFileSync(join(d, f), text);
      return d;
    };
    const big = Array.from({ length: 40_000 }, (_, i) => `function f${i}(a) { return a * ${i}; }`).join('\n');
    const healthy = [
      folder('h-plain', { 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Healthy plain', version: '1.0', background: { service_worker: 'sw.js' }, action: {} }), 'sw.js': "chrome.action.setBadgeText({ text: '1' });" }),
      folder('h-big', { 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Healthy big', version: '1.0', background: { service_worker: 'sw.js' } }), 'sw.js': `${big}\nlet s = 0; for (let i = 0; i < 2000; i++) s += self['f' + i]?.(1) ?? 0;` }),
      folder('h-busy', { 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Healthy busy', version: '1.0', background: { service_worker: 'sw.js' } }), 'sw.js': 'const end = Date.now() + 1500; while (Date.now() < end);' }),
    ];
    const others = Array.from({ length: 30 }, (_, i) => folder(`c${i}`, { 'c.js': '', 'manifest.json': JSON.stringify({ manifest_version: 3, name: `C${i}`, version: '1.0', content_scripts: [{ matches: Array.from({ length: 1500 }, (_, k) => `https://site${k}-${i}.example/*`), js: ['c.js'] }] }) }));
    const probe = join(root, 'probe.cjs');
    writeFileSync(probe, PROBE);
    const exe = createRequire(join(appDir, 'package.json'))('electron') as unknown as string;
    const kept = join(root, 'kept');
    const tally = { launches: 0, looks: 0, started: 0, wouldEnd: 0 };
    let busy: ChildProcess[] = [];
    try {
      busy = Array.from({ length: cpus().length * times }, () => spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' }));
      for (let n = 0; n < 12; n++) {
        // Half with a new profile, half with one kept from launch to launch, its tabs restored.
        const profile = n % 2 ? kept : join(root, `new-${n}`);
        const out = join(root, `out-${n}.json`);
        const env: Record<string, string | undefined> = { ...process.env, CHORD_USER_DATA: profile, CHORD_HOME_URL: 'https://example.com/', CHORD_LOAD_EXTENSION: [...others, ...healthy].join(delimiter), PROBE_OUT: out };
        delete env['ELECTRON_RUN_AS_NODE'];
        const chord = spawn(exe, ['-r', probe, appDir, '--no-first-run'], { env, cwd: appDir, stdio: 'ignore' });
        const until = Date.now() + 90_000;
        while (Date.now() < until && !(existsSync(out) && (JSON.parse(readFileSync(out, 'utf8')) as unknown[]).length >= healthy.length)) await sleep(500);
        chord.kill('SIGTERM');
        await sleep(1500);
        chord.kill('SIGKILL');
        const rows = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { started: boolean; wouldEnd?: boolean }[]) : [];
        tally.launches++;
        for (const r of rows) {
          if (r.started) tally.started++;
          else tally.looks++;
          if (r.wouldEnd) tally.wouldEnd++;
          if (!r.started) console.log(`[look] ${times}x launch ${n}: ${JSON.stringify(r)}`);
        }
      }
    } finally {
      busy.forEach((b) => b.kill('SIGKILL'));
      console.log(`TALLY ${times}x ${JSON.stringify(tally)}`);
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    expect(tally.launches).toBe(12);
  });
