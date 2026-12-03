/** A probe, never merged: does an extension's worker get stuck only with a debugger (Playwright) attached? The same launches on a busy machine, with it and without it in turn. */
import { execFileSync, execSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, test } from '@playwright/test';
import { appDir } from './a11y-kit';
import { startAgentSite } from './agents-shared';

const PROBE = `
const { app, webContents, BrowserWindow } = require('electron');
const fs = require('node:fs');
const t0 = Date.now();
const said = [];
const at = (w) => said.push((Date.now() - t0) + ' ' + w);
app.on('session-created', (s) => {
  s.serviceWorkers.on('registration-completed', (_e, d) => at('registered ' + d.scope));
  s.serviceWorkers.on('running-status-changed', (d) => at('worker ' + d.versionId + ' ' + d.runningStatus));
  s.serviceWorkers.on('console-message', (_e, d) => at('worker says ' + d.message.slice(0, 160)));
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  let home, ext;
  for (let i = 0; i < 600 && !ext; i++) {
    await wait(100);
    home = webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL() === process.env.CHORD_HOME_URL);
    ext = home && home.session.extensions.getAllExtensions().find((e) => e.name === 'Chord Test Extension');
  }
  if (!ext) return done({ ok: null });
  await wait(1500);
  const w = new BrowserWindow({ show: false, webPreferences: { session: home.session, sandbox: true } });
  at('load');
  const loading = w.loadURL('chrome-extension://' + ext.id + '/popup.html').then(() => true, (e) => String(e));
  let ok = await Promise.race([loading, wait(25000).then(() => false)]);
  at('loaded ' + ok);
  if (ok === false) {
    // Said at once, so the load is taken away; then whether it comes back.
    const state = () => ({ popup: w.webContents.getOSProcessId(), processes: app.getAppMetrics().map((m) => [m.pid, m.type, m.name || '']), running: home.session.serviceWorkers.getAllRunning() });
    fs.writeFileSync(process.env.PROBE_OUT + '.stuck', JSON.stringify({ ...state(), said }));
    const t = Date.now();
    const back = await Promise.race([loading, wait(360000).then(() => false)]);
    at('after the load was taken away: ' + back);
    return done({ ok: false, back, backAfterMs: back === false ? null : Date.now() - t });
  }
  done({ ok });
});
function done(r) {
  fs.writeFileSync(process.env.PROBE_OUT, JSON.stringify({ ...r, debugging: process.argv.concat(process.execArgv).some((a) => a.includes('remote-debugging')), said }));
  setTimeout(() => app.exit(0), 50);
}
`;

const ROUNDS = 60;
const DUMPS = 2;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FLAGS = ['--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling'];

/** The stacks of a process: gdb with Electron's own symbols on Linux, sample on a Mac. */
function stacks(pid: number, exe: string, what: string): void {
  try {
    if (process.platform === 'darwin') return void console.log(`STACKS ${what} ${pid}\n${execFileSync('sample', [String(pid), '2'], { encoding: 'utf8', timeout: 120_000, maxBuffer: 1 << 27 }).slice(0, 40_000)}\nSTACKS END`);
    const dist = join(exe, '..');
    if (!existsSync(join(dist, 'electron.debug'))) {
      const version = (createRequire(join(appDir, 'package.json'))('electron/package.json') as { version: string }).version;
      execSync(`sudo apt-get install -y -q gdb unzip >/dev/null 2>&1 || (sudo apt-get update -q >/dev/null && sudo apt-get install -y -q gdb unzip >/dev/null); cd ${tmpdir()} && curl -sL -o d.zip https://github.com/electron/electron/releases/download/v${version}/electron-v${version}-linux-x64-debug.zip && unzip -q -o d.zip -d dbg && rm d.zip && find dbg -type f | head -20 && cp "$(find dbg -name 'electron.debug' | head -1)" ${dist}/electron.debug`, { stdio: 'inherit', timeout: 600_000 });
    }
    const out = execSync(`sudo gdb -p ${pid} -batch -nx -ex "set pagination off" -ex "set print frame-arguments none" -ex "thread apply all bt 32" ${exe} 2>&1`, { encoding: 'utf8', timeout: 900_000, maxBuffer: 1 << 28 });
    console.log(`STACKS ${what} ${pid}\n${out.split('\n').filter((l) => /^(#|Thread)/.test(l)).map((l) => l.slice(0, 260)).join('\n').slice(0, 60_000)}\nSTACKS END`);
  } catch (e) {
    console.log(`no stacks of ${pid}: ${String(e).slice(0, 600)}`);
  }
}

for (const how of ['alone', 'flags', 'attached'] as const)
  test(`stuck ${how}:`, async () => {
    test.setTimeout(80 * 60_000);
    const site = await startAgentSite();
    const dir = mkdtempSync(join(tmpdir(), 'chord-probe-'));
    const probe = join(dir, 'probe.cjs');
    writeFileSync(probe, PROBE);
    const exe = createRequire(join(appDir, 'package.json'))('electron') as unknown as string;
    let busy: ChildProcess[] = [];
    const load = () => (busy = Array.from({ length: cpus().length * 2 }, () => spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' })));
    const rest = () => busy.splice(0).forEach((b) => b.kill('SIGKILL'));
    const tally = { ok: 0, stuck: 0, back: 0, other: 0 };
    let dumps = 0;
    try {
      for (let i = 0; i < ROUNDS && dumps < DUMPS; i++) {
        load();
        const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
        const out = join(dir, `${i}.json`);
        const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_HOME_URL: `${site.origin}/notes`, CHORD_LOAD_EXTENSION: resolve(appDir, 'test/fixtures/extension'), CHORD_AGENTS: '1', PROBE_OUT: out };
        delete env['ELECTRON_RUN_AS_NODE'];
        const app = how === 'attached' ? await electron.launch({ chromiumSandbox: true, args: ['-r', probe, appDir], env, cwd: appDir }).catch((e: unknown) => void console.log(`launch: ${String(e).slice(0, 200)}`)) : null;
        const child = how === 'attached' ? null : spawn(exe, ['-r', probe, ...(how === 'flags' ? FLAGS : []), appDir], { env, cwd: appDir, stdio: 'ignore' });
        let looked = false;
        for (let t = 0; t < 4600 && !existsSync(out); t++) {
          await sleep(100);
          if (t > 1200 && !looked) break;
          if (looked || !existsSync(`${out}.stuck`)) continue;
          looked = true;
          rest();
          const at = JSON.parse(readFileSync(`${out}.stuck`, 'utf8')) as { popup: number; processes: [number, string, string][] };
          console.log(`STUCK ${how} ${i}: ${JSON.stringify(at)}`);
          await sleep(20_000);
          // Still stuck with nothing else running: what it waits for.
          if (existsSync(out)) continue;
          dumps++;
          stacks(at.popup, exe, 'the extension’s process');
          const main = at.processes.find((p) => p[1] === 'Browser')?.[0];
          if (main) stacks(main, exe, 'Chord');
        }
        await sleep(150);
        const got = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { ok: unknown; back?: unknown; said: string[] }) : { ok: 'no answer', said: [] as string[] };
        tally[got.ok === true ? 'ok' : got.ok === false ? 'stuck' : 'other']++;
        if (got.ok === false && got.back === true) tally.back++;
        if (got.ok !== true || i === 0) console.log(`${how} ${i}: ${JSON.stringify(got).slice(0, 1800)}`);
        rest();
        await app?.close().catch(() => undefined);
        child?.kill('SIGKILL');
        rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    } finally {
      rest();
      site.server.close();
      console.log(`TALLY ${how} ${JSON.stringify(tally)}`);
    }
  });
