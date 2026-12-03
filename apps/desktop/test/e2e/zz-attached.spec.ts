/** A probe, never merged: does an extension's worker get stuck only with a debugger (Playwright) attached? The same launches on a busy machine, with it and without it in turn. */
import { spawn, type ChildProcess } from 'node:child_process';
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
  const ok = await Promise.race([w.loadURL('chrome-extension://' + ext.id + '/popup.html').then(() => true, (e) => String(e)), wait(25000).then(() => false)]);
  at('loaded ' + ok);
  done({ ok });
});
function done(r) {
  fs.writeFileSync(process.env.PROBE_OUT, JSON.stringify({ ...r, debugging: process.argv.concat(process.execArgv).some((a) => a.includes('remote-debugging')), said }));
  setTimeout(() => app.exit(0), 50);
}
`;

const ROUNDS = 60;
test('attached and not', async () => {
  test.setTimeout(55 * 60_000);
  const site = await startAgentSite();
  const dir = mkdtempSync(join(tmpdir(), 'chord-probe-'));
  const probe = join(dir, 'probe.cjs');
  writeFileSync(probe, PROBE);
  const exe = createRequire(join(appDir, 'package.json'))('electron') as unknown as string;
  const busy: ChildProcess[] = [];
  for (let i = 0; i < cpus().length * 2; i++) busy.push(spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' }));
  const tally = { attached: { ok: 0, stuck: 0, other: 0 }, alone: { ok: 0, stuck: 0, other: 0 } };
  try {
    for (let i = 0; i < ROUNDS; i++)
      for (const how of i % 2 ? (['attached', 'alone'] as const) : (['alone', 'attached'] as const)) {
        const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
        const out = join(dir, `${how}-${i}.json`);
        const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_HOME_URL: `${site.origin}/notes`, CHORD_LOAD_EXTENSION: resolve(appDir, 'test/fixtures/extension'), CHORD_AGENTS: '1', PROBE_OUT: out };
        delete env['ELECTRON_RUN_AS_NODE'];
        if (how === 'attached') {
          const app = await electron.launch({ chromiumSandbox: true, args: ['-r', probe, appDir], env, cwd: appDir }).catch((e: unknown) => void console.log(`launch: ${String(e).slice(0, 200)}`));
          for (let t = 0; app && t < 900 && !existsSync(out); t++) await new Promise((r) => setTimeout(r, 100));
          await app?.close().catch(() => undefined);
        } else {
          const child = spawn(exe, ['-r', probe, appDir], { env, cwd: appDir, stdio: 'ignore' });
          await Promise.race([new Promise((r) => child.once('exit', r)), new Promise((r) => setTimeout(r, 90_000))]);
          child.kill('SIGKILL');
        }
        const got = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { ok: unknown; debugging: boolean; said: string[] }) : { ok: 'no answer', debugging: null, said: [] };
        const kind = got.ok === true ? 'ok' : got.ok === false ? 'stuck' : 'other';
        tally[how][kind]++;
        if (kind !== 'ok' || i === 0) console.log(`${how} ${i}: ${kind} ${JSON.stringify(got).slice(0, 1500)}`);
        rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
  } finally {
    busy.forEach((b) => b.kill('SIGKILL'));
    site.server.close();
    console.log(`TALLY ${JSON.stringify(tally)}`);
  }
});
