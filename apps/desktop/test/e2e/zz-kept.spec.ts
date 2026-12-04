/** #836, a probe, never merged: how often an extension is stuck at an ordinary launch (a profile that has it already) and at its first, in turn on one busy machine, nothing attached. */
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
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
    ext = home && home.session.extensions.getAllExtensions().find((e) => e.name === 'C0');
  }
  if (!ext) return done({ ok: null });
  const x = home.session.extensions;
  if (process.env.PROBE_WAY === 'update') for (let i = 0; i < 200 && !(ext = x.getAllExtensions().find((e) => e.name === 'Chord Test Extension')); i++) await wait(100);
  await wait(3000);
  if (process.env.PROBE_WAY === 'update') x.removeExtension(ext.id);
  if (process.env.PROBE_WAY !== 'none') ext = await x.loadExtension(process.env.PROBE_NEXT);
  at(process.env.PROBE_WAY + ' ' + ext.version);
  if (process.env.PROBE_WAY !== 'none') home.session.serviceWorkers.startWorkerForScope('chrome-extension://' + ext.id + '/').then(() => at('started'), (e) => at(String(e).slice(0, 60)));
  await wait(1500);
  const w = new BrowserWindow({ show: false, webPreferences: { session: home.session, sandbox: true } });
  at('load');
  const t = Date.now();
  const loading = w.loadURL('chrome-extension://' + ext.id + '/popup.html').then(() => true, (e) => String(e));
  const ok = await Promise.race([loading, wait(15000).then(() => false)]);
  at('loaded ' + ok);
  if (ok !== false) return done({ ok, ms: Date.now() - t });
  fs.writeFileSync(process.env.PROBE_OUT + '.stuck', '1');
  const t2 = Date.now();
  const back = await Promise.race([loading, wait(15000).then(() => false)]);
  done({ ok, back, backAfterMs: back === false ? null : Date.now() - t2, running: home.session.serviceWorkers.getAllRunning() });
});
function done(r) {
  fs.writeFileSync(process.env.PROBE_OUT, JSON.stringify({ ...r, debugging: process.argv.concat(process.execArgv).some((a) => a.includes('remote-debugging')), said }));
  setTimeout(() => app.quit(), Number(process.env.PROBE_STAY || 50)); setTimeout(() => app.exit(0), Number(process.env.PROBE_STAY || 50) + 8000);
}
`;

const MINUTES = 45;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('updated and added', async () => {
  test.setTimeout(110 * 60_000);
  const exe = createRequire(join(appDir, 'package.json'))('electron') as unknown as string;
  const root = mkdtempSync(join(tmpdir(), 'chord-many-'));
  const folder = (name: string, files: Record<string, string>) => {
    const d = join(root, name);
    mkdirSync(d);
    for (const [f, text] of Object.entries(files)) writeFileSync(join(d, f), text);
    return d;
  };
  const others = (n: number, sites: number) => Array.from({ length: n }, (_, i) => folder(`c${n}-${i}`, { 'c.js': '', 'sw.js': 'chrome.runtime.onInstalled.addListener(() => undefined);', 'manifest.json': JSON.stringify({ manifest_version: 3, name: `C${i}`, version: '1.0', background: { service_worker: 'sw.js' }, content_scripts: [{ matches: Array.from({ length: sites }, (_, k) => `https://site${k}-${i}.example/*`), js: ['c.js'] }] }) }));
  const fixture = join(appDir, 'test/fixtures/extension');
  const next = join(root, 'next');
  cpSync(fixture, next, { recursive: true });
  writeFileSync(join(next, 'manifest.json'), readFileSync(join(fixture, 'manifest.json'), 'utf8').replace(/"version": "[^"]+"/, '"version": "9.0"'));
  const few = others(8, 100);
  const sets = { update: [...few, fixture], add: few };
  const ARMS = [{ name: 'update', set: 'update' as const, kept: true }, { name: 'add', set: 'add' as const, kept: true }];
  const site = await startAgentSite();
  const dir = mkdtempSync(join(tmpdir(), 'chord-probe-'));
  const probe = join(dir, 'probe.cjs');
  writeFileSync(probe, PROBE);
  let busy: ChildProcess[] = [];
  const load = () => void (busy.length === 0 && (busy = Array.from({ length: cpus().length * 2 }, () => spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' }))));
  const rest = () => busy.splice(0).forEach((b) => b.kill('SIGKILL'));
  // The kept profile: made by one quiet launch, long enough for the extension's first steps to be over.
  const base = { ...(process.env as Record<string, string>), CHORD_HOME_URL: `${site.origin}/notes`, CHORD_AGENTS: '1' };
  delete (base as Record<string, string | undefined>)['ELECTRON_RUN_AS_NODE'];
  const keptOf: Record<string, string> = {};
  for (const set of ['update', 'add'] as const) {
    keptOf[set] = mkdtempSync(join(tmpdir(), 'chord-kept-'));
    const first = spawn(exe, ['-r', probe, appDir], { env: { ...base, CHORD_USER_DATA: keptOf[set], CHORD_LOAD_EXTENSION: sets[set].join(delimiter), PROBE_OUT: join(dir, `first-${set}.json`), PROBE_STAY: '25000', PROBE_WAY: 'none' }, cwd: appDir, stdio: 'ignore' });
    await Promise.race([new Promise((r) => first.once('exit', r)), sleep(120_000)]);
    first.kill('SIGKILL');
    console.log(`the kept profile, ${set}: ${readFileSync(join(dir, `first-${set}.json`), 'utf8').slice(0, 300)}`);
  }
  const tally: Record<string, { n: number; stuck: number; forGood: number; other: number; ms: number[] }> = Object.fromEntries(ARMS.map((a) => [a.name, { n: 0, stuck: 0, forGood: 0, other: 0, ms: [] }]));
  const until = Date.now() + MINUTES * 60_000;
  try {
    for (let i = 0; Date.now() < until; i++)
      for (let k = 0; k < ARMS.length; k++) {
        const arm = ARMS[(i + k) % ARMS.length]!;
        load();
        // Its own copy each time: what's updated or added there isn't there the next.
        const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
        cpSync(keptOf[arm.set]!, profile, { recursive: true });
        const out = join(dir, `${arm.name.replace(' ', '-')}-${i}.json`);
        // An ordinary launch loads it itself, as installed; a new profile is given it.
        const env: Record<string, string> = { ...base, CHORD_USER_DATA: profile, PROBE_OUT: out, PROBE_WAY: arm.name, PROBE_NEXT: next, ...(!arm.kept ? { CHORD_LOAD_EXTENSION: sets[arm.set].join(delimiter) } : {}) };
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
        rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
  } finally {
    rest();
    site.server.close();
    const mid = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? null;
    console.log(`TALLY ${JSON.stringify(Object.fromEntries(Object.entries(tally).map(([k, v]) => [k, { n: v.n, stuck: v.stuck, forGood: v.forGood, other: v.other, medianMs: mid(v.ms), maxMs: v.ms.at(-1) ?? null }])))}`);
  }
});
