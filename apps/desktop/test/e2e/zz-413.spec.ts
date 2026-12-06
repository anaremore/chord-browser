/**
 * #413, a spike, never merged: the look at load (docs/decisions/extensions-stuck-at-load.md, "The spike, before code"), on #879's code
 * with the look in. Each test is one setting: the look on, or off (the control), at 2 or 8 times the processors' load; 12 launches,
 * half with a new profile and half with one kept. Chord is started by itself (no Playwright attached); a script in its main says when
 * the first page loaded, when each worker first ran, what was ended, and at the end whether each worker answers.
 *
 * The "blocked" fixtures wait in a synchronous importScripts() from a local server that answers late: a service worker can't
 * Atomics.wait (Chromium: "cannot be called in this context"), and that wait is real (a line before, the time it took after), with
 * the worker not running and its process idle meanwhile, as measured on the Mac before this.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { appDir } from './a11y-kit';

const END_MS = 45_000;

const PROBE = `
const { app } = require('electron');
const fs = require('node:fs');
const t0 = Date.now();
const out = { firstPage: null, ran: {}, freed: [], answers: {}, names: {} };
const warn = console.warn;
console.warn = (...a) => { const m = String(a[0]); const id = /Extension (\\w+) was stuck/.exec(m)?.[1]; if (id) out.freed.push({ id, at: Date.now() - t0 }); warn(...a); };
app.on('web-contents-created', (_e, c) => c.on('did-finish-load', () => { if (out.firstPage === null && c.getURL().startsWith(process.env.CHORD_HOME_URL)) out.firstPage = Date.now() - t0; }));
const sessions = new Set();
app.on('session-created', (s) => {
  s.extensions.on('extension-loaded', (_e, ext) => { sessions.add(s); out.names[ext.id] = ext.name; });
  s.serviceWorkers.on('running-status-changed', ({ versionId, runningStatus }) => {
    if (runningStatus !== 'running') return;
    try { const scope = s.serviceWorkers.getInfoFromVersionID(versionId).scope; const id = /chrome-extension:\\/\\/(\\w+)\\//.exec(scope)?.[1]; if (id && !(id in out.ran)) out.ran[id] = Date.now() - t0; } catch {}
  });
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(async () => {
  // Whether each worker runs, or can be started now: what a stuck one can't (#836). Not a page of it: one out of a window isn't drawn on macOS.
  const asks = [];
  for (const s of sessions) for (const ext of s.extensions.getAllExtensions()) {
    const scope = 'chrome-extension://' + ext.id + '/';
    asks.push((async () => {
      if (Object.values(s.serviceWorkers.getAllRunning()).some((w) => w.scope === scope)) { out.answers[ext.id] = 'said running'; return; }
      out.answers[ext.id] = await Promise.race([s.serviceWorkers.startWorkerForScope(scope).then(() => 'said started', (e) => 'err ' + String(e)), wait(10000).then(() => 'silent')]);
    })());
  }
  await Promise.all(asks);
  fs.writeFileSync(process.env.PROBE_OUT, JSON.stringify(out));
  app.exit(0);
}, Number(process.env.END_MS));
`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What each fixture's worker does, before it listens. */
const FIXTURES: Record<string, (server: string) => string> = {
  'F plain': () => "chrome.action.setBadgeText({ text: '1' });",
  'F big': () => `${Array.from({ length: 40_000 }, (_, i) => `function f${i}(a) { return a * ${i}; }`).join('\n')}\nlet s = 0; for (let i = 0; i < 2000; i++) s += self['f' + i]?.(1) ?? 0;`,
  'F blocked short': (server) => `console.log('blocked: before'); const t = Date.now(); importScripts('${server}/slow.js?ms=8000'); console.log('blocked: waited', Date.now() - t);`,
  'F blocked long': (server) => `console.log('blocked: before'); const t = Date.now(); importScripts('${server}/slow.js?ms=30000'); console.log('blocked: waited', Date.now() - t);`,
  'F slow draws': () => "const end = Date.now() + 10000; while (Date.now() < end);\nnew OffscreenCanvas(16, 16).getContext('2d').fillRect(0, 0, 16, 16);",
  'F never starts': () => "throw new Error('never starts');",
  'F stuck': () => "const end = Date.now() + 300; while (Date.now() < end);\nnew OffscreenCanvas(16, 16).getContext('2d').fillRect(0, 0, 16, 16);",
};
/** Expected never to be ended (all but Blocked-long and Stuck). */
const HEALTHY = new Set(['F plain', 'F big', 'F blocked short', 'F slow draws', 'F never starts']);
const LISTEN = "\nchrome.runtime.onMessage.addListener((_m, _s, reply) => void reply('hello'));";
const PING = { 'ping.html': '<!doctype html><title>asking</title><script src="ping.js"></script>', 'ping.js': "chrome.runtime.sendMessage('hi').then((m) => { document.title = 'said ' + m; }, (e) => { document.title = 'err ' + e; });" };

interface Row { kind: string; id: string; name?: string; skip?: string | null; was?: boolean; readings?: Record<string, unknown>[] }

for (const mode of ['on', 'off'] as const)
  for (const times of [0, 2, 8])
    // `w`: the 30 others have workers of their own; `nw`: they don't (as #836's own setup, zz-pw).
    for (const own of ['w', 'nw'] as const)
    test(`413 ${mode} ${times}x ${own}`, async () => {
      test.setTimeout(35 * 60_000);
      const root = mkdtempSync(join(tmpdir(), 'chord-413-'));
      const server = createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://x');
        const ms = Number(url.searchParams.get('ms')) || 0;
        setTimeout(() => {
          res.writeHead(200, { 'content-type': url.pathname === '/home' ? 'text/html' : 'text/javascript' });
          res.end(url.pathname === '/home' ? '<!doctype html><title>Home</title>' : 'self.slowRan = true;');
        }, ms);
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const folder = (name: string, files: Record<string, string>) => {
        const d = join(root, name);
        mkdirSync(d);
        for (const [f, text] of Object.entries(files)) writeFileSync(join(d, f), text);
        return d;
      };
      const manifest = (name: string, more: object = {}) =>
        JSON.stringify({ manifest_version: 3, name, version: '1.0', background: { service_worker: 'sw.js' }, action: {}, content_security_policy: { extension_pages: `script-src 'self' ${origin}; object-src 'self'` }, ...more });
      const fixtures = Object.entries(FIXTURES).map(([name, sw], i) => folder(`f${i}`, { 'manifest.json': manifest(name), 'sw.js': sw(origin) + LISTEN, ...PING }));
      // 30 large ones beside them, each with a worker of its own, so looks can come several at once.
      const others = Array.from({ length: 30 }, (_, i) =>
        folder(`o${i}`, { 'c.js': '', 'sw.js': LISTEN, ...PING, 'manifest.json': manifest(`O ${i}`, { ...(own === 'nw' ? { background: undefined } : {}), content_scripts: [{ matches: Array.from({ length: 1500 }, (_, k) => `https://site${k}-${i}.example/*`), js: ['c.js'] }] }) }),
      );
      const probe = join(root, 'probe.cjs');
      writeFileSync(probe, PROBE);
      const exe = createRequire(join(appDir, 'package.json'))('electron') as unknown as string;
      const kept = join(root, 'kept');
      const launches: unknown[] = [];
      let busy: ChildProcess[] = [];
      try {
        busy = Array.from({ length: cpus().length * times }, () => spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' }));
        for (let n = 0; n < (Number(process.env["SPIKE_LAUNCHES"]) || 12); n++) {
          const profile = n % 2 ? kept : join(root, `new-${n}`);
          const out = join(root, `out-${n}.json`);
          const log = join(root, `log-${n}.jsonl`);
          const env: Record<string, string | undefined> = {
            ...process.env,
            CHORD_USER_DATA: profile,
            CHORD_HOME_URL: `${origin}/home`,
            CHORD_LOAD_EXTENSION: [...others, ...fixtures].join(delimiter),
            CHORD_SPIKE_413: mode,
            CHORD_SPIKE_413_LOG: log,
            PROBE_OUT: out,
            END_MS: String(END_MS),
          };
          delete env['ELECTRON_RUN_AS_NODE'];
          const chord = spawn(exe, ['-r', probe, appDir, '--no-first-run'], { env, cwd: appDir, stdio: 'ignore' });
          const exited = new Promise((r) => chord.once('exit', r));
          await Promise.race([exited, sleep(END_MS + 90_000)]);
          chord.kill('SIGKILL');
          await sleep(1000);
          const probed = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { firstPage: number | null; ran: Record<string, number>; freed: { id: string; at: number }[]; answers: Record<string, string>; names: Record<string, string> }) : null;
          const rows: Row[] = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row) : [];
          const named = (id: string) => probed?.names[id] ?? id;
          const looks = rows.filter((r) => r.kind === 'look');
          const summary = {
            n,
            kept: n % 2 === 1,
            firstPage: probed?.firstPage ?? null,
            atLoad: rows.filter((r) => r.kind === 'atLoad').map((r) => `${r.name}:${r.skip ?? 'look'}`),
            looks: looks.map((r) => ({ name: r.name, was: r.was, full: (r.readings ?? []).filter((x) => 'cpu' in x).length === 2, ...(r.name?.startsWith('F ') ? { readings: r.readings } : {}) })),
            freed: probed?.freed.map((f) => `${named(f.id)}@${f.at}`) ?? null,
            ran: probed ? Object.fromEntries(Object.entries(probed.ran).filter(([id]) => named(id).startsWith('F ')).map(([id, at]) => [named(id), at])) : null,
            silent: probed ? Object.entries(probed.answers).filter(([, a]) => !a.startsWith('said')).map(([id, a]) => `${named(id)}:${a}`) : null,
          };
          console.log(`[413 ${mode} ${times}x ${own}] ${JSON.stringify(summary)}`);
          launches.push(summary);
        }
      } finally {
        busy.forEach((b) => b.kill('SIGKILL'));
        server.close();
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
      type L = { firstPage: number | null; looks: { name?: string; was?: boolean; full: boolean }[]; freed: string[] | null; silent: string[] | null };
      const all = launches as L[];
      const pages = all.map((l) => l.firstPage).filter((x): x is number => x !== null).sort((a, b) => a - b);
      const tally = {
        launches: all.length,
        probed: all.filter((l) => l.freed !== null).length,
        firstPageMedian: pages[Math.floor(pages.length / 2)] ?? null,
        looks: all.reduce((s, l) => s + l.looks.length, 0),
        fullHealthyLooks: all.reduce((s, l) => s + l.looks.filter((k) => k.full && (HEALTHY.has(k.name ?? '') || k.name?.startsWith('O '))).length, 0),
        healthyEnded: all.flatMap((l) => (l.freed ?? []).filter((f) => HEALTHY.has(f.split('@')[0]!) || f.startsWith('O '))),
        blockedLongEnded: all.reduce((s, l) => s + (l.freed ?? []).filter((f) => f.startsWith('F blocked long@')).length, 0),
        stuckFreed: all.reduce((s, l) => s + (l.freed ?? []).filter((f) => f.startsWith('F stuck@')).length, 0),
        stuckSilentAtEnd: all.filter((l) => (l.silent ?? []).some((x) => x.startsWith('F stuck:'))).length,
        silentAtEnd: all.flatMap((l) => l.silent ?? []),
      };
      console.log(`TALLY 413 ${mode} ${times}x ${own} ${JSON.stringify(tally)}`);
      expect(tally.launches).toBe(Number(process.env["SPIKE_LAUNCHES"]) || 12);
    });
