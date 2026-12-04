/**
 * What an extension can ask for and hear is its own (packages/chrome-extensions): from each kind of page and worker there is,
 * with the raw IPC in its hands (a preload the test adds), so it's main that's tested, not the library's own side of it.
 */
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cpus, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');

/** The raw IPC, in every page's and worker's own world: what's sent, and what's heard on the library's channels. */
const RAW = `const { contextBridge, ipcRenderer } = require('electron');
const heard = [];
const events = ['storage.session.onChanged', 'cookies.onChanged', 'tabs.onUpdated', 'webNavigation.onCommitted', 'contextMenus.onClicked'];
for (const e of events) ipcRenderer.on('crx-' + e, (_e, ...args) => heard.push([e, ...args]));
const raw = {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args).then((r) => ({ got: r ?? null }), (e) => ({ refused: String(e.message).replace(/^Error invoking remote method '[^']+': /, '') })),
  send: (channel, ...args) => ipcRenderer.send(channel, ...args),
  listen: (id) => { for (const e of events) ipcRenderer.send('crx-add-listener', id, e); },
  heard: () => JSON.parse(JSON.stringify(heard)),
};
if (process.contextIsolated === false) globalThis.raw = raw; else contextBridge.exposeInMainWorld('raw', raw);`;

type Files = Record<string, string>;
interface World {
  app: ElectronApplication;
  origin: string;
  ids: Record<string, string>;
  profile: string;
  /** Runs `code` in a page of the session's own: at `url`, its subframes with preloads if `frames`; `then` is how long it stays. */
  inPage(url: string, code: string, opts?: { frames?: boolean }): Promise<unknown>;
  /** The session's cookies, set. */
  cookie(url: string, name: string, value: string): Promise<void>;
}

async function world(extensions: Record<string, { manifest: object; files?: Files }>, run: (w: World) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'chord-ext-'));
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const rawPath = join(root, 'raw.cjs');
  writeFileSync(rawPath, RAW);
  const dirs = Object.entries(extensions).map(([name, { manifest, files }]) => {
    const dir = join(root, name);
    mkdirSync(dir);
    const all: Files = { 'page.html': `<title>${name}</title>`, 'frame.html': '<title>frame</title>', 'sandbox.html': '<title>sandbox</title>', ...files };
    for (const [file, text] of Object.entries(all)) writeFileSync(join(dir, file), text);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name, version: '1.0', ...manifest }));
    return dir;
  });
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/sw.js') return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(`self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', (e) => e.waitUntil(clients.claim())); self.addEventListener('message', async (e) => { e.source.postMessage(typeof self.raw === 'undefined' ? 'no raw' : await (0, eval)(e.data)); });`);
    res.writeHead(200, { 'content-type': 'text/html', ...(path === '/sandboxed' ? { 'content-security-policy': 'sandbox allow-scripts' } : {}) }).end(`<title>Page</title><p id="p">${path}`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_E2E_HOOKS: '1', CHORD_HOME_URL: `${origin}/`, CHORD_LOAD_EXTENSION: dirs.join(delimiter) };
  delete env['ELECTRON_RUN_AS_NODE'];
  const app = await watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir], env, cwd: appDir }));
  try {
    const home = `${origin}/`;
    await expect.poll(() => app.windows().some((p) => p.url() === home), { timeout: 30_000 }).toBe(true);
    const loaded = () => app.evaluate(({ webContents }, url) => Object.fromEntries(webContents.getAllWebContents().find((c) => c.getURL() === url)!.session.extensions.getAllExtensions().map((e) => [e.name, e.id])), home);
    let ids: Record<string, string> = {};
    const there = async () => {
      ids = await loaded();
      return Object.keys(extensions).every((name) => name in ids);
    };
    await expect.poll(there, { timeout: 20_000 }).toBe(true);
    await app.evaluate(
      ({ webContents }, [url, filePath]) => {
        const g = globalThis as unknown as { testSession: Electron.Session };
        g.testSession = webContents.getAllWebContents().find((c) => c.getURL() === url)!.session;
        g.testSession.registerPreloadScript({ type: 'frame', id: 'test-raw', filePath: filePath! });
        g.testSession.registerPreloadScript({ type: 'service-worker', id: 'test-raw-worker', filePath: filePath! });
      },
      [home, rawPath],
    );
    await run({
      app,
      origin,
      ids,
      profile,
      inPage: (url, code, { frames = false } = {}) =>
        app.evaluate(
          async ({ BrowserWindow }, [u, c, f]) => {
            const { testSession } = globalThis as unknown as { testSession: Electron.Session };
            const w = new BrowserWindow({ show: false, webPreferences: { session: testSession, sandbox: true, contextIsolation: true, nodeIntegrationInSubFrames: f as boolean } });
            try {
              await w.loadURL(u as string);
              return (await w.webContents.executeJavaScript(`(async () => { ${c as string} })()`)) as unknown;
            } finally {
              w.destroy();
            }
          },
          [url, code, frames] as const,
        ),
      cookie: (url, name, value) =>
        app.evaluate((_electron, [u, n, v]) => (globalThis as unknown as { testSession: Electron.Session }).testSession.cookies.set({ url: u!, name: n!, value: v!, httpOnly: true, secure: u!.startsWith('https') }), [url, name, value]),
    });
  } finally {
    await app.close();
    server.close();
  }
}

const sleep = `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));`;
const embed = (url: string, code: string) => `${sleep} const f = document.createElement('iframe'); f.src = ${JSON.stringify(url)}; await new Promise((r) => { f.onload = r; document.documentElement.append(f); }); await sleep(300); ${code}`;
const wide = { web_accessible_resources: [{ resources: ['frame.html', 'frame.js'], matches: ['<all_urls>'], extension_ids: ['*'] }], sandbox: { pages: ['sandbox.html'] }, content_security_policy: { sandbox: "sandbox allow-scripts; script-src 'self' 'unsafe-inline' 'unsafe-eval'" } };

/** #866, a probe, never merged: an extension whose worker opens a native host, taken out and loaded again over and over: how long its host outlives it, and which it was. */
const CYCLES = 15;
for (const busy of [false, true])
  test(`host: ${busy ? 'a busy machine' : 'as it is'}`, async () => {
    test.setTimeout(15 * 60_000);
    test.skip(process.platform === 'win32', 'the host is a script');
    const spinning = busy ? Array.from({ length: cpus().length * 2 }, () => spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' })) : [];
    try {
      await world(
        { Native: { manifest: { permissions: ['nativeMessaging', 'storage'], background: { service_worker: 'sw.js' } }, files: { 'sw.js': `const port = chrome.runtime.connectNative('test.echo'); port.onMessage.addListener((m) => chrome.storage.local.set({ worker: m })); port.postMessage('from-worker');` } } },
        async ({ app, ids, profile, inPage }) => {
          const id = ids['Native']!;
          const log = join(profile, 'hosts.log');
          const script = join(profile, 'echo.cjs');
          // As the test's own: it answers, and hears neither the end of its input nor anything else. It says what happens to it.
          writeFileSync(script, `#!${process.execPath}\nconst fs = require('node:fs'); const say = (w) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, ppid: process.ppid, t: Date.now(), w }) + '\\n'); say('starts'); process.stdin.on('end', () => say('input ended')); for (const s of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(s, () => say(s)); process.on('exit', () => say('exits')); let b = Buffer.alloc(0); process.stdin.on('data', (d) => { b = Buffer.concat([b, d]); while (b.length >= 4 && b.length >= 4 + b.readUInt32LE(0)) { const n = b.readUInt32LE(0); const m = JSON.parse(b.subarray(4, 4 + n)); b = b.subarray(4 + n); const o = Buffer.from(JSON.stringify({ echo: m, pid: process.pid })); const h = Buffer.alloc(4); h.writeUInt32LE(o.length); process.stdout.write(Buffer.concat([h, o])); } }); setInterval(() => {}, 1000);`);
          chmodSync(script, 0o755);
          mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true });
          writeFileSync(join(profile, 'NativeMessagingHosts', 'test.echo.json'), JSON.stringify({ name: 'test.echo', description: '', path: script, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`] }));
          const events = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { pid: number; ppid: number; t: number; w: string }) : []);
          const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
          const there = () => [...new Set(events().map((e) => e.pid))].filter(alive);
          const dir = await app.evaluate((_e, ext) => (globalThis as unknown as { testSession: Electron.Session }).testSession.extensions.getExtension(ext!)!.path, id);
          const at = `chrome-extension://${id}/page.html`;
          await app.evaluate((_e, ext) => (globalThis as unknown as { testSession: Electron.Session }).testSession.extensions.removeExtension(ext!), id);
          const times: number[] = [];
          let late = 0;
          for (let n = 0; n < CYCLES; n++) {
            const before = events().length;
            await app.evaluate(async (_e, path) => void (await (globalThis as unknown as { testSession: Electron.Session }).testSession.extensions.loadExtension(path!)), dir);
            // Its answer to its worker, this time's.
            await expect.poll(() => events().slice(before).some((e) => e.w === 'starts'), { timeout: 60_000 }).toBe(true);
            await expect.poll(() => inPage(at, `const { worker } = await chrome.storage.local.get('worker'); return worker?.pid ?? null;`).catch(() => null), { timeout: 60_000 }).toBe(events().slice(before).find((e) => e.w === 'starts')!.pid);
            const up = there();
            const out = Date.now();
            await app.evaluate((_e, ext) => (globalThis as unknown as { testSession: Electron.Session }).testSession.extensions.removeExtension(ext!), id);
            let gone = 0;
            while (Date.now() - out < 20_000) { if (there().length === 0) { gone = Date.now() - out; break; } await new Promise((r) => setTimeout(r, 50)); }
            times.push(gone || -1);
            if (!gone || gone > 5000 || up.length !== 1) {
              late++;
              const pids = there();
              const ps = pids.length ? execFileSync('ps', ['-o', 'pid,ppid,stat,etime,command', '-p', pids.join(',')], { encoding: 'utf8' }).slice(0, 900) : '(none)';
              console.log(`[host] cycle ${n}: up before ${JSON.stringify(up)}, gone after ${gone || 'NOT in 20 s'} ms; since then ${JSON.stringify(events().slice(before).map((e) => [e.pid, e.ppid, e.t - out, e.w]))}\n${ps}`);
              for (const p of pids) process.kill(p, 'SIGKILL');
            }
          }
          console.log(`TALLY ${busy ? 'busy' : 'as it is'} ${JSON.stringify({ cycles: CYCLES, late, times })}`);
        },
      );
    } finally {
      spinning.forEach((s) => s.kill('SIGKILL'));
    }
  });
