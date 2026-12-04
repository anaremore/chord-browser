/** #836, a probe, never merged: how often an extension is stuck at an ordinary launch (a profile that has it already) and at its first, in turn on one busy machine, nothing attached. */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from '@playwright/test';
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
  const t = Date.now();
  const loading = w.loadURL('chrome-extension://' + ext.id + '/popup.html').then(() => true, (e) => String(e));
  const ok = await Promise.race([loading, wait(25000).then(() => false)]);
  at('loaded ' + ok);
  if (ok !== false) return done({ ok, ms: Date.now() - t });
  fs.writeFileSync(process.env.PROBE_OUT + '.stuck', '1');
  const t2 = Date.now();
  const back = await Promise.race([loading, wait(120000).then(() => false)]);
  done({ ok, back, backAfterMs: back === false ? null : Date.now() - t2, running: home.session.serviceWorkers.getAllRunning() });
});
function done(r) {
  fs.writeFileSync(process.env.PROBE_OUT, JSON.stringify({ ...r, debugging: process.argv.concat(process.execArgv).some((a) => a.includes('remote-debugging')), said }));
  setTimeout(() => app.quit(), Number(process.env.PROBE_STAY || 50)); setTimeout(() => app.exit(0), Number(process.env.PROBE_STAY || 50) + 8000);
}
`;

const MINUTES = 45;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('kept and new', async () => {
  test.setTimeout(110 * 60_000);
  const exe = createRequire(join(appDir, 'package.json'))('electron') as unknown as string;
  const ARMS = [{ name: 'kept' }, { name: 'new' }];
  const site = await startAgentSite();
  const dir = mkdtempSync(join(tmpdir(), 'chord-probe-'));
  const probe = join(dir, 'probe.cjs');
  writeFileSync(probe, PROBE);
  let busy: ChildProcess[] = [];
  const load = () => void (busy.length === 0 && (busy = Array.from({ length: cpus().length * 2 }, () => spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' }))));
  const rest = () => busy.splice(0).forEach((b) => b.kill('SIGKILL'));
  // The kept profile: made by one quiet launch, long enough for the extension's first steps to be over.
  const kept = mkdtempSync(join(tmpdir(), 'chord-kept-'));
  const base = { ...(process.env as Record<string, string>), CHORD_HOME_URL: `${site.origin}/notes`, CHORD_AGENTS: '1' };
  delete (base as Record<string, string | undefined>)['ELECTRON_RUN_AS_NODE'];
  const first = spawn(exe, ['-r', probe, appDir], { env: { ...base, CHORD_USER_DATA: kept, CHORD_LOAD_EXTENSION: resolve(appDir, 'test/fixtures/extension'), PROBE_OUT: join(dir, 'first.json'), PROBE_STAY: '20000' }, cwd: appDir, stdio: 'ignore' });
  await Promise.race([new Promise((r) => first.once('exit', r)), sleep(90_000)]);
  first.kill('SIGKILL');
  console.log(`the kept profile: ${readFileSync(join(dir, 'first.json'), 'utf8').slice(0, 400)}`);
  const tally: Record<string, { n: number; stuck: number; forGood: number; other: number; ms: number[] }> = Object.fromEntries(ARMS.map((a) => [a.name, { n: 0, stuck: 0, forGood: 0, other: 0, ms: [] }]));
  const until = Date.now() + MINUTES * 60_000;
  try {
    for (let i = 0; Date.now() < until; i++)
      for (let k = 0; k < ARMS.length; k++) {
        const arm = ARMS[(i + k) % ARMS.length]!;
        load();
        const profile = arm.name === 'kept' ? kept : mkdtempSync(join(tmpdir(), 'chord-e2e-'));
        const out = join(dir, `${arm.name}-${i}.json`);
        // An ordinary launch loads it itself, as installed; a new profile is given it.
        const env: Record<string, string> = { ...base, CHORD_USER_DATA: profile, PROBE_OUT: out, ...(arm.name === 'new' ? { CHORD_LOAD_EXTENSION: resolve(appDir, 'test/fixtures/extension') } : {}) };
        const child = spawn(exe, ['-r', probe, appDir], { env, cwd: appDir, stdio: 'ignore' });
        let gone = false;
        child.once('exit', () => (gone = true));
        for (let t = 0; t < 2400 && !existsSync(out) && !gone; t++) {
          await sleep(100);
          if (existsSync(`${out}.stuck`)) rest();
        }
        await sleep(150);
        for (let q = 0; q < 100 && !gone; q++) await sleep(100);
        child.kill('SIGKILL');
        const got = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { ok: unknown; back?: unknown; ms?: number }) : { ok: 'no answer' };
        const t = tally[arm.name]!;
        t.n++;
        if (got.ok === true) t.ms.push((got as { ms: number }).ms);
        else if (got.ok === false) {
          t.stuck++;
          if (got.back !== true) t.forGood++;
        } else t.other++;
        if (got.ok !== true || i === 0) console.log(`${arm.name} ${i}: ${JSON.stringify(got).slice(0, 900)}`);
        if (arm.name === 'new') rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
  } finally {
    rest();
    site.server.close();
    const mid = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? null;
    console.log(`TALLY ${JSON.stringify(Object.fromEntries(Object.entries(tally).map(([k, v]) => [k, { n: v.n, stuck: v.stuck, forGood: v.forGood, other: v.other, medianMs: mid(v.ms), maxMs: v.ms.at(-1) ?? null }])))}`);
  }
});
