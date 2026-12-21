/**
 * What an extension can ask for and hear is its own (packages/chrome-extensions): from each kind of page and worker there is,
 * with the raw IPC in its hands (a preload the test adds), so it's main that's tested, not the library's own side of it.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { windowsHaveKeys } from './a11y-kit';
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
    await windowsHaveKeys(app);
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

test('each kind of page and worker asks as itself alone, and hears its own alone', async () => {
  const opens = `chrome.storage.session.set({ secret: 'of-b' }); chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });`;
  await world(
    {
      Aa: { manifest: { permissions: ['storage', 'tabs'], background: { service_worker: 'sw.js' }, ...wide }, files: { 'sw.js': `chrome.storage.session.set({ mine: 'of-a' });`, 'frame.js': `raw.listen(new URLSearchParams(location.search).get('as')); raw.invoke('crx-msg', new URLSearchParams(location.search).get('as'), 'storage.session.get').then((r) => parent.postMessage({ r, own: location.origin }, '*')); setTimeout(() => parent.postMessage({ heard: raw.heard() }, '*'), 1500);`, 'frame.html': '<script src="frame.js"></script>' } },
      Bb: { manifest: { permissions: ['storage', 'cookies', 'contextMenus', 'webNavigation', 'nativeMessaging'], host_permissions: ['http://127.0.0.1/*', 'https://site.example/*'], background: { service_worker: 'sw.js' }, ...wide }, files: { 'sw.js': opens } },
    },
    async ({ app, origin, ids, inPage, cookie }) => {
      const [a, b] = [ids['Aa']!, ids['Bb']!];
      await cookie('https://site.example/', 'sid', 'secret');
      const asks = `const out = {}; for (const [n, ...args] of [['storage.session.get'], ['storage.session.set', { x: 1 }], ['storage.session.setAccessLevel', { accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }], ['cookies.getAll', {}], ['cookies.get', { url: 'https://site.example/', name: 'sid' }], ['webNavigation.getAllFrames', { tabId: 1 }], ['contextMenus.create', { id: 'x', title: 'x' }], ['browserAction.setPopup', { popup: '' }], ['runtime.sendNativeMessage', 'app.test', 1], ['runtime.connectNative', '11111111-1111-4111-8111-111111111111', 'app.test'], ['runtime.disconnectNative', '11111111-1111-4111-8111-111111111111'], ['tabs.query', {}]]) out[n] = await raw.invoke('crx-msg', ID, n, ...args); out.remote = await raw.invoke('crx-msg-remote', '_self', 'browserAction.getState'); raw.listen(ID); await new Promise((r) => setTimeout(r, 700)); out.heard = raw.heard(); return out;`;
      const as = (id: string) => asks.replaceAll('ID', JSON.stringify(id));
      // Something for it to hear, if it could: B's own storage, a cookie, a navigation.
      const stir = async () => {
        await inPage(`chrome-extension://${b}/page.html`, `await chrome.storage.session.set({ secret: 'of-b ' + Math.random() });`);
        await cookie('https://site.example/', 'other', String(Date.now()));
      };
      const during = async (asking: Promise<unknown>) => {
        let over = false;
        // Something happening for as long as it asks.
        const stirring = (async () => {
          while (!over) await stir();
        })();
        // Its own failure comes first; the stirring's is only the end of the app.
        const [result, stirred] = await Promise.allSettled([asking.finally(() => (over = true)), stirring]);
        if (result.status === 'rejected') throw result.reason;
        if (stirred.status === 'rejected') throw stirred.reason;
        return result.value as Record<string, { got?: unknown; refused?: string }> & { heard: unknown[] };
      };
      const nothing = (what: string, { heard, ...calls }: Awaited<ReturnType<typeof during>>) => {
        for (const [name, answer] of Object.entries(calls)) expect(answer, `${what}: ${name}`).toEqual({ refused: expect.any(String) });
        expect(Object.keys(calls).length).toBe(13);
        expect(heard, `${what}: heard`).toEqual([]);
      };

      nothing("A's page as B", await during(inPage(`chrome-extension://${a}/page.html`, as(b))));
      nothing("A's sandboxed page as B", await during(inPage(`chrome-extension://${a}/sandbox.html`, as(b))));
      nothing("A's sandboxed page as A", await during(inPage(`chrome-extension://${a}/sandbox.html`, as(a))));
      nothing('a website as B (and any content script there)', await during(inPage(`${origin}/`, as(b))));
      nothing('a website as A', await during(inPage(`${origin}/`, as(a))));
      nothing('a website with an opaque origin as B', await during(inPage(`${origin}/sandboxed`, as(b))));
      nothing("a website's worker as B", await during(inPage(`${origin}/`, `await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; const answer = new Promise((r) => navigator.serviceWorker.addEventListener('message', (e) => r(e.data))); (await navigator.serviceWorker.ready).active.postMessage(${JSON.stringify(`(async () => { ${as(b)} })()`)}); return await answer;`)));

      // A's service worker, with the raw IPC: loaded again, so the test's preload is in it.
      const fromWorker = await during(
        app.evaluate(async (_electron, [id, code]) => {
          const { testSession: s } = globalThis as unknown as { testSession: Electron.Session };
          const { path } = s.extensions.getExtension(id!)!;
          const { readFileSync: read, writeFileSync: write } = process.getBuiltinModule('node:fs');
          write(`${path}/sw.js`, `${read(`${path}/sw.js`, 'utf8')}\n(async () => { ${code} })().then((answer) => chrome.storage.local.set({ answer }));`);
          s.extensions.removeExtension(id!);
          await s.extensions.loadExtension(path);
          await new Promise((r) => setTimeout(r, 2500));
          return null;
        }, [a, as(b)]).then(() => inPage(`chrome-extension://${a}/page.html`, `return (await chrome.storage.local.get('answer')).answer;`)),
      );
      nothing("A's worker as B", fromWorker);

      // A's frame in B's own page, and in a website: itself, and never B.
      for (const [where, url] of [["B's page", `chrome-extension://${b}/page.html`], ['a website', `${origin}/`]] as const) {
        const framed = (id: string) => inPage(url, `const got = []; addEventListener('message', (e) => got.push(e.data)); ${embed(`chrome-extension://${a}/frame.html?as=${id}`, '')} await sleep(2000); return got;`, { frames: true });
        expect((await framed(b)) as unknown[], `A in ${where}, as B`).toEqual([{ r: { refused: expect.any(String) }, own: `chrome-extension://${a}` }, { heard: [] }]);
        expect(((await framed(a)) as unknown[])[0], `A in ${where}, as itself`).toEqual({ r: { got: expect.objectContaining({ mine: 'of-a' }) }, own: `chrome-extension://${a}` });
      }

      // B itself has all of it, so it wasn't refused for want of anything there.
      const own = await during(inPage(`chrome-extension://${b}/page.html`, as(b)));
      expect(own['cookies.get']).toEqual({ got: expect.objectContaining({ value: 'secret' }) });
      expect(own['storage.session.get']).toEqual({ got: expect.objectContaining({ secret: expect.stringContaining('of-b') }) });
      expect(own.heard.length).toBeGreaterThan(0);
    },
  );
});

test('an extension gets what its manifest asks for, and no more', async () => {
  await world(
    {
      None: { manifest: {} },
      Sites: { manifest: { permissions: ['cookies'], host_permissions: ['https://*.mine.example/*'] } },
      Scripts: { manifest: { permissions: ['cookies'], content_scripts: [{ matches: ['<all_urls>'], js: ['c.js'] }] }, files: { 'c.js': '' } },
      Other: { manifest: { permissions: ['storage'] } },
    },
    async ({ app, origin, ids, inPage, cookie }) => {
      await cookie('https://bank.example/', 'sid', 'secret');
      await cookie('https://mine.example/', 'ok', 'fine');
      const at = (name: string) => `chrome-extension://${ids[name]}/page.html`;
      // What isn't granted isn't there, as in Chrome.
      expect(await inPage(at('None'), `return ['cookies', 'contextMenus', 'notifications', 'webNavigation'].map((n) => typeof chrome[n]);`)).toEqual(['undefined', 'undefined', 'undefined', 'undefined']);
      // Nor anything of the library's own.
      expect(await inPage(at('None'), `return Object.getOwnPropertyNames(globalThis).filter((n) => /electron|bridge/i.test(n));`)).toEqual([]);
      const calls = (id: string) => `const out = {}; for (const [n, ...args] of [['cookies.getAll', {}], ['cookies.getAll', { url: 'https://bank.example/' }], ['cookies.get', { url: 'https://bank.example/', name: 'sid' }], ['cookies.get', { name: 'sid' }], ['cookies.get', { url: 'https://bank.example?.mine.example/', name: 'sid' }], ['cookies.set', { url: 'https://bank.example/', name: 'sid', value: 'mine' }], ['cookies.remove', { url: 'https://bank.example/', name: 'sid' }]]) (out[n] ??= []).push(await raw.invoke('crx-msg', ${JSON.stringify(id)}, n, ...args)); return out;`;
      const refused = { refused: expect.any(String) };
      expect(await inPage(at('None'), calls(ids['None']!))).toEqual({ 'cookies.getAll': [refused, refused], 'cookies.get': [refused, refused, refused], 'cookies.set': [refused], 'cookies.remove': [refused] });
      expect(await inPage(at('Sites'), calls(ids['Sites']!))).toEqual({ 'cookies.getAll': [{ got: [expect.objectContaining({ name: 'ok' })] }, { got: [] }], 'cookies.get': [refused, refused, refused], 'cookies.set': [refused], 'cookies.remove': [refused] });
      // Where its content scripts run is no access to a site.
      expect(await inPage(at('Scripts'), calls(ids['Scripts']!))).toEqual({ 'cookies.getAll': [{ got: [] }, { got: [] }], 'cookies.get': [refused, refused, refused], 'cookies.set': [refused], 'cookies.remove': [refused] });
      // The rest that needs one.
      expect(
        await inPage(
          at('None'),
          `const out = []; for (const [n, ...args] of [['webNavigation.getAllFrames', { tabId: 1 }], ['notifications.getAll'], ['contextMenus.create', { id: 'x', title: 'x' }], ['storage.session.get'], ['storage.session.remove', 'x'], ['runtime.sendNativeMessage', 'app.test', 1], ['browserAction.setPopup', { popup: 'chrome-extension://${ids['Other']}/page.html' }], ['tabs.create', { url: 'file:///etc/hosts' }]]) out.push(await raw.invoke('crx-msg', chrome.runtime.id, n, ...args)); return out;`,
        ),
      ).toEqual(Array.from({ length: 8 }, () => refused));
      // A page's source opens, as before.
      await inPage(at('None'), `await chrome.tabs.create({ url: ${JSON.stringify(`view-source:${origin}/x`)} });`);
      await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().map((c) => c.getURL()))).toContain(`view-source:${origin}/x`);
      // Cookies that change, heard by those that may.
      const hears = async (name: string) => {
        let over = false;
        const listening = inPage(at(name), `raw.listen(chrome.runtime.id); await new Promise((r) => setTimeout(r, 1200)); return raw.heard().filter(([e]) => e === 'cookies.onChanged').map(([, , c]) => c.cookie.name);`).finally(() => (over = true));
        // Changing for as long as it listens.
        const changing = (async () => {
          for (let i = 0; !over; i++) {
            await cookie('https://bank.example/', 'bank', String(i));
            await cookie('https://mine.example/', 'mine', String(i));
          }
        })();
        const [names] = await Promise.all([listening, changing]);
        return [...new Set(names as string[])];
      };
      expect(await hears('None')).toEqual([]);
      expect(await hears('Scripts')).toEqual([]);
      expect(await hears('Sites')).toEqual(['mine']);
    },
  );
});

test('storage.session in content scripts: closed until its extension opens it, and each hears its own', async () => {
  const content = `const say = (k, v) => { document.documentElement.dataset[k + NAME] = JSON.stringify(v); };
    const changes = []; chrome.storage.session.onChanged.addListener((c) => { changes.push(c.k?.newValue); say('changes', changes); });
    const look = () => chrome.storage.session.get('k').then((r) => say('got', r), (e) => say('got', e.message)); look(); setInterval(look, 150);
    say('again', [chrome.runtime.id, 'b'.repeat(32), undefined].map((id) => typeof globalThis.__chromeExtensionBridge.claim(id)));
    say('apis', ['cookies', 'contextMenus', 'commands', 'action', 'tabs'].filter((n) => chrome[n]));
    chrome.storage.session.get('k', (r) => say('callback', [r ?? null, chrome.runtime.lastError?.message ?? null]));`;
  const worker = `chrome.storage.session.set({ k: NAME + 0 }); chrome.storage.local.get('open').then(({ open }) => open && chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }));`;
  const one = (name: string) => ({
    manifest: { permissions: ['storage', 'cookies', 'contextMenus'], action: {}, background: { service_worker: 'sw.js' }, content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['c.js'] }] },
    files: { 'c.js': `const NAME = '${name}'; ${content}`, 'sw.js': `const NAME = '${name}'; ${worker}` },
  });
  await world({ One: one('One'), Two: one('Two') }, async ({ app, origin, ids, inPage }) => {
    const page = app.windows().find((p) => p.url() === `${origin}/`)!;
    await page.reload();
    const said = (key: string) => page.evaluate((k) => JSON.parse(document.documentElement.dataset[k] ?? 'null') as unknown, key);
    const closed = 'Access to storage is not allowed from this context.';
    await expect.poll(() => said('gotOne')).toBe(closed);
    expect(await said('callbackOne')).toEqual([null, closed]);
    expect(await said('apisOne')).toEqual([]);
    // What the library left in its world was used up before its own script ran.
    expect(await said('againOne')).toEqual(['undefined', 'undefined', 'undefined']);
    const set = (name: string, code: string) => inPage(`chrome-extension://${ids[name]}/page.html`, code);
    // Opened after the content script began to listen.
    await set('One', `await chrome.storage.session.set({ k: 'before' }); await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }); await chrome.storage.session.set({ k: 'after' });`);
    await expect.poll(() => said('gotOne')).toEqual({ k: 'after' });
    await expect.poll(() => said('changesOne')).toEqual(['after']);
    // Two is still closed, and then hears Two's alone.
    expect(await said('gotTwo')).toBe(closed);
    await set('Two', `await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }); await chrome.storage.session.set({ k: 'two' });`);
    await expect.poll(() => said('changesTwo')).toEqual(['two']);
    expect(await said('changesOne')).toEqual(['after']);
    // Loaded again (as for a proxy's change): closed, until its worker opens it again. Its content script is in only two turns
    // of Chromium's file queue after that, so the reload waits for them as Chord's pages do (extensions/scripts-ready.ts).
    const again = () =>
      app.evaluate(async (_electron, id) => {
        const { testSession: s } = globalThis as unknown as { testSession: Electron.Session };
        const { path } = s.extensions.getExtension(id!)!;
        s.extensions.removeExtension(id!);
        await s.extensions.loadExtension(path);
        for (let i = 0; i < 2; i++) await s.extensions.loadExtension(`${process.execPath}/nothing`).catch(() => undefined);
      }, ids['One']);
    await again();
    await page.reload();
    await expect.poll(() => said('gotOne')).toBe(closed);
    await set('One', `await chrome.storage.local.set({ open: true });`);
    await again();
    await page.reload();
    await expect.poll(() => said('gotOne')).toEqual({ k: 'One0' });
  });
});

test('a native host is its page’s or worker’s, and stops with it', async () => {
  test.skip(process.platform === 'win32', 'the host is a script');
  // Its worker listens for onInstalled: one that doesn't is recorded as installed 15 s after it loads, and Chord then puts back
  // what its record has and the session hasn't. This test takes it out behind Chord's back (#866); Remove takes its record too.
  await world(
    { Native: { manifest: { permissions: ['nativeMessaging', 'storage'], background: { service_worker: 'sw.js' } }, files: { 'sw.js': `chrome.runtime.onInstalled.addListener(() => undefined); const port = chrome.runtime.connectNative('test.echo'); port.onMessage.addListener((m) => chrome.storage.local.set({ worker: m })); port.postMessage('from-worker');` } }, Bare: { manifest: { permissions: ['storage'] } } },
    async ({ app, origin, ids, profile, inPage }) => {
      const id = ids['Native']!;
      const pids = join(profile, 'pids');
      const script = join(profile, 'echo.cjs');
      writeFileSync(script, `#!${process.execPath}\nconst fs = require('node:fs'); fs.appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n'); let b = Buffer.alloc(0); process.stdin.on('data', (d) => { b = Buffer.concat([b, d]); while (b.length >= 4 && b.length >= 4 + b.readUInt32LE(0)) { const n = b.readUInt32LE(0); const m = JSON.parse(b.subarray(4, 4 + n)); b = b.subarray(4 + n); const o = Buffer.from(JSON.stringify({ echo: m, from: process.argv[2] })); const h = Buffer.alloc(4); h.writeUInt32LE(o.length); process.stdout.write(Buffer.concat([h, o])); } }); setInterval(() => {}, 1000);`);
      chmodSync(script, 0o755);
      mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true });
      writeFileSync(join(profile, 'NativeMessagingHosts', 'test.echo.json'), JSON.stringify({ name: 'test.echo', description: '', path: script, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`] }));
      const running = () => (existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n').filter((pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } }).length : 0);
      const from = `chrome-extension://${id}/`;
      const at = `${from}page.html`;
      const dir = await app.evaluate((_electron, ext) => (globalThis as unknown as { testSession: Electron.Session }).testSession.extensions.getExtension(ext!)!.path, id);

      expect(await inPage(at, `return await chrome.runtime.sendNativeMessage('test.echo', { q: 1 });`)).toEqual({ echo: { q: 1 }, from });
      expect(await inPage(at, `return await new Promise((r) => chrome.runtime.sendNativeMessage('test.none', 1, (m) => r([m ?? null, chrome.runtime.lastError?.message])));`)).toEqual([null, 'Specified native messaging host not found.']);
      expect(await inPage(at, `const p = chrome.runtime.connectNative('test.none'); return await new Promise((r) => p.onDisconnect.addListener(() => r(chrome.runtime.lastError?.message)));`)).toBe('Specified native messaging host not found.');
      await expect.poll(running).toBe(0);

      // A page's: both ways, and gone as the page goes to a website, which hears nothing of it.
      const left = await app.evaluate(async ({ BrowserWindow }, [url, site]) => {
        const { testSession } = globalThis as unknown as { testSession: Electron.Session };
        const w = new BrowserWindow({ show: false, webPreferences: { session: testSession, sandbox: true, contextIsolation: true } });
        (globalThis as unknown as { testWindow: unknown }).testWindow = w;
        await w.loadURL(url!);
        return (await w.webContents.executeJavaScript(`(async () => { const p = chrome.runtime.connectNative('test.echo'); const m = new Promise((r) => p.onMessage.addListener(r)); p.postMessage('héllo'); const got = await m; setTimeout(() => { location.href = ${JSON.stringify(site)}; }, 300); return got; })()`)) as unknown;
      }, [at, `${origin}/`]);
      expect(left).toEqual({ echo: 'héllo', from });
      await expect.poll(running).toBe(0);
      await app.evaluate(() => (globalThis as unknown as { testWindow: Electron.BrowserWindow }).testWindow.destroy());

      // What's said last is heard, and one that only listens for a signal is stopped all the same.
      const heard = join(profile, 'heard');
      const host = (name: string, code: string) => {
        const path = join(profile, `${name}.cjs`);
        writeFileSync(path, `#!${process.execPath}\nconst fs = require('node:fs'); fs.appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n'); const say = (m) => { const o = Buffer.from(JSON.stringify(m)); const h = Buffer.alloc(4); h.writeUInt32LE(o.length); process.stdout.write(Buffer.concat([h, o])); }; ${code}`);
        chmodSync(path, 0o755);
        writeFileSync(join(profile, 'NativeMessagingHosts', `${name}.json`), JSON.stringify({ name, description: '', path, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`] }));
      };
      host('test.last', `process.on('SIGTERM', () => {}); say('up'); let b = Buffer.alloc(0); process.stdin.on('data', (d) => { b = Buffer.concat([b, d]); while (b.length >= 4 && b.length >= 4 + b.readUInt32LE(0)) { const n = b.readUInt32LE(0); fs.appendFileSync(${JSON.stringify(heard)}, b.subarray(4, 4 + n) + '\\n'); b = b.subarray(4 + n); } }); setInterval(() => {}, 1000);`);
      await inPage(at, `const p = chrome.runtime.connectNative('test.last'); await new Promise((r) => p.onMessage.addListener(r)); p.postMessage('bye'); p.disconnect(); await new Promise((r) => setTimeout(r, 400));`);
      expect(readFileSync(heard, 'utf8')).toBe('"bye"\n');
      await expect.poll(running, { timeout: 10_000 }).toBe(0);
      // One whose own process answers after it has exited itself.
      const child = `setTimeout(() => { const o = Buffer.from(JSON.stringify('late')); const h = Buffer.alloc(4); h.writeUInt32LE(o.length); process.stdout.write(Buffer.concat([h, o])); }, 200)`;
      host('test.wrapper', `const { spawn } = require('node:child_process'); spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: ['ignore', 'inherit', 'ignore'], detached: true }).unref(); setTimeout(() => process.exit(0), 20);`);
      expect(await inPage(at, `return await chrome.runtime.sendNativeMessage('test.wrapper', 1);`)).toBe('late');
      await expect.poll(running).toBe(0);

      // One that hears neither the end of its input nor Chord's: told as Chord quits (below).
      host('test.stays', `process.stdin.resume(); say('up'); setInterval(() => {}, 1000);`);
      // A worker's: up while it's open, and gone as the extension unloads.
      await app.evaluate(async (_electron, ext) => {
        const { testSession: s } = globalThis as unknown as { testSession: Electron.Session };
        const { path } = s.extensions.getExtension(ext!)!;
        s.extensions.removeExtension(ext!);
        await s.extensions.loadExtension(path);
      }, id);
      await expect.poll(() => inPage(at, `return (await chrome.storage.local.get('worker')).worker ?? null;`)).toEqual({ echo: 'from-worker', from });
      expect(running()).toBe(1);
      await app.evaluate((_electron, ext) => (globalThis as unknown as { testSession: Electron.Session }).testSession.extensions.removeExtension(ext!), id);
      await expect.poll(running).toBe(0);
      await app.evaluate(async ({ BrowserWindow }, [url, path]) => {
        const { testSession: s } = globalThis as unknown as { testSession: Electron.Session };
        await s.extensions.loadExtension(path!);
        const w = new BrowserWindow({ show: false, webPreferences: { session: s, sandbox: true, contextIsolation: true } });
        await w.loadURL(url!);
        await w.webContents.executeJavaScript(`new Promise((r) => { const p = globalThis.port = chrome.runtime.connectNative('test.stays'); p.onMessage.addListener(() => r(1)); })`);
      }, [at, dir]);
      expect(running()).toBeGreaterThan(0);
      await app.close();
      await expect.poll(running).toBe(0);
    },
  );
});

test('an offscreen document and a Manifest V2 background page are their own extension’s', async () => {
  const look = `const ask = () => raw.invoke('crx-msg', chrome.runtime.id, 'storage.session.get').then(async (own) => ({ own, other: await raw.invoke('crx-msg', OTHER, 'storage.session.get') }));`;
  await world(
    {
      Off: { manifest: { permissions: ['storage', 'offscreen'], background: { service_worker: 'sw.js' } }, files: { 'sw.js': `chrome.storage.session.set({ k: 'off' });`, 'off.html': '<script src="off.js"></script>', 'off.js': `chrome.runtime.onMessage.addListener((m, _s, reply) => { if (!m.other) return; const OTHER = m.other; ${look} ask().then(reply); return true; });` } },
      Old: { manifest: { manifest_version: 2, permissions: ['storage'], background: { scripts: ['bg.js'], persistent: true } }, files: { 'bg.js': `chrome.storage.session.set({ k: 'old' });` } },
    },
    async ({ app, ids, inPage }) => {
      const answer = await inPage(`chrome-extension://${ids['Off']}/page.html`, `await chrome.offscreen.createDocument({ url: 'off.html', reasons: ['DOM_PARSER'], justification: 'test' }); for (let i = 0; i < 40; i++) { const r = await chrome.runtime.sendMessage({ other: ${JSON.stringify(ids['Old'])} }).catch(() => null); if (r) return r; await new Promise((d) => setTimeout(d, 100)); } return null;`);
      expect(answer).toEqual({ own: { got: { k: 'off' } }, other: { refused: expect.any(String) } });
      const old = await app.evaluate(async ({ webContents }, [id, other]) => {
        const { testSession: s } = globalThis as unknown as { testSession: Electron.Session };
        const { path } = s.extensions.getExtension(id!)!;
        s.extensions.removeExtension(id!);
        await s.extensions.loadExtension(path);
        await new Promise((r) => setTimeout(r, 1500));
        const page = webContents.getAllWebContents().find((c) => c.getType() === 'backgroundPage' && c.getURL().includes(id!))!;
        return (await page.executeJavaScript(`raw.invoke('crx-msg', ${JSON.stringify(id)}, 'storage.session.get').then(async (own) => ({ own, other: await raw.invoke('crx-msg', ${JSON.stringify(other)}, 'storage.session.get'), api: await chrome.storage.session.get('k') }))`)) as unknown;
      }, [ids['Old']!, ids['Off']!]);
      expect(old).toEqual({ own: { got: { k: 'old' } }, other: { refused: expect.any(String) }, api: { k: 'old' } });
    },
  );
});

test('an extension’s own window opens websites, its own pages, and what another lists for it; never another’s private page', async () => {
  test.slow();
  await world(
    {
      Opener: { manifest: { permissions: ['tabs'], action: { default_popup: 'pop.html', default_title: 'Opener' } }, files: { 'pop.html': '<title>pop</title><body style="width:300px;height:200px">pop', 'mine.html': '<title>MINE</title>' } },
      Other: { manifest: { permissions: ['storage'], web_accessible_resources: [{ resources: ['public.html'], extension_ids: ['*'] }, { resources: ['site.html'], matches: ['<all_urls>'] }] }, files: { 'private.html': '<title>PRIVATE</title>', 'public.html': '<title>PUBLIC</title>', 'site.html': '<title>SITE</title>' } },
    },
    async ({ app, origin, ids }) => {
      const [own, other] = [`chrome-extension://${ids['Opener']}`, `chrome-extension://${ids['Other']}`];
      const shell = app.windows().find((p) => p.url().startsWith('chord://shell'))!;
      const titles = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().map((c) => c.getTitle()));
      /** The action's popup, opened from its button; and the small window `windows.create` makes. */
      const openers = {
        popup: async () => {
          const shown = () => app.windows().some((p) => p.url() === `${own}/pop.html`);
          // Twice at most: a popup that fails with its window in front isn't hidden by retries.
          for (let tries = 0; tries < 2 && !shown(); tries++) {
            // Its button pressed with Chord's window in front, as a hand's click puts it: Playwright's doesn't, and a popup asked
            // for while another window is in front (the extension's own) closes as it comes (#413).
            await expect
              .poll(() =>
                app.evaluate(({ BaseWindow }, url) => {
                  const at = BaseWindow.getAllWindows().find((w) => w.contentView.children.some((v) => (v as { webContents?: { getURL(): string } }).webContents?.getURL() === url));
                  if (at && !at.isFocused()) at.focus();
                  return at?.isFocused() ?? false;
                }, shell.url()),
              )
              .toBe(true);
            await shell.locator('[data-placement="sidebar"]').getByRole('button', { name: 'Opener' }).click({ timeout: 5_000 });
            await expect.poll(shown, { timeout: 3_000 }).toBe(true).catch(() => undefined);
          }
          expect(shown(), 'the popup, after two presses with the window in front').toBe(true);
          return app.windows().find((p) => p.url() === `${own}/pop.html`)!;
        },
        window: async (url = `${own}/page.html`) => {
          const before = app.windows().find((p) => p.url() === url);
          if (before) return before;
          const popup = await openers.popup();
          await popup.evaluate((u) => void (globalThis as unknown as { chrome: { windows: { create(o: object): Promise<unknown> } } }).chrome.windows.create({ url: u, type: 'popup', width: 420, height: 420 }), url).catch(() => undefined);
          await expect.poll(() => app.windows().some((p) => p.url() === url)).toBe(true);
          return app.windows().find((p) => p.url() === url)!;
        },
      };
      const link = (target: string) => `{ const a = document.createElement('a'); a.id = 'go'; a.textContent = 'go'; a.href = URL; ${target} a.style.cssText = 'position:fixed;left:0;top:0;width:120px;height:80px;display:block;z-index:9'; document.getElementById('go')?.remove(); document.body.append(a); }`;
      const ways: Record<string, { code: string; click?: 'left' | 'middle' }> = {
        'window.open': { code: `void window.open(URL)` },
        'window.open with no opener': { code: `void window.open(URL, '_blank', 'noopener')` },
        'window.open as a window': { code: `void window.open(URL, 'x', 'width=300,height=300')` },
        'a link to a new tab': { code: link(`a.target = '_blank';`), click: 'left' },
        'a link, with the middle button': { code: link(''), click: 'middle' },
        'a link': { code: link(''), click: 'left' },
        'its own address': { code: `setTimeout(() => { location.href = URL; }, 0)` },
        'tabs.create': { code: `chrome.tabs?.create({ url: URL }).catch(() => undefined)` },
        'tabs.update': { code: `chrome.tabs?.query({}).then((t) => chrome.tabs.update(t[0].id, { url: URL })).catch(() => undefined)` },
        'windows.create': { code: `chrome.windows?.create({ url: URL }).catch(() => undefined)` },
        'windows.create, a popup': { code: `chrome.windows?.create({ url: URL, type: 'popup' }).catch(() => undefined)` },
      };
      const go = async (opener: keyof typeof openers, way: string, url: string, at?: string) => {
        const page = await openers[opener](at as never);
        const { code, click } = ways[way]!;
        await page.evaluate(code.replaceAll('URL', JSON.stringify(url))).catch(() => undefined);
        if (click) await page.click('#go', { button: click, force: true, timeout: 5000 }).catch(() => undefined);
      };
      // The pages do load, when they're to: what's shown below as not opened isn't so for want of them.
      for (const opener of ['popup', 'window'] as const) {
        await go(opener, 'window.open', `${other}/public.html`);
        await expect.poll(titles, `${opener}: one the other lists`).toContain('PUBLIC');
        await go(opener, 'window.open', `${own}/mine.html`);
        await expect.poll(titles, `${opener}: its own`).toContain('MINE');
        await app.evaluate(({ webContents }) => { for (const c of webContents.getAllWebContents()) if (['PUBLIC', 'MINE'].includes(c.getTitle())) void c.loadURL('about:blank'); });
        await expect.poll(titles).not.toContain('MINE');
      }
      for (const opener of ['popup', 'window'] as const) {
        for (const way of Object.keys(ways)) {
          await go(opener, way, `${other}/private.html`);
          await shell.waitForTimeout(500);
          expect(await titles(), `${opener}: ${way}`).not.toContain('PRIVATE');
        }
      }
      // A website in that window is no extension: not its own maker's pages either.
      for (const url of [`${own}/mine.html`, `${other}/private.html`, `${other}/public.html`]) {
        await go('window', 'window.open', url, `${origin}/in-window`);
        await go('window', 'a link to a new tab', url, `${origin}/in-window`);
        await shell.waitForTimeout(500);
      }
      const now = await titles();
      for (const title of ['MINE', 'PRIVATE', 'PUBLIC']) expect(now, `a website: ${title}`).not.toContain(title);
    },
  );
});

/** Every way a script hears of a change, as `area key`, by `onChanged`, `local.onChanged` and `sync.onChanged`. */
const HEARS = `const heard = []; const hear = (by) => (c, area) => { const keys = Object.keys(c); heard.push(...(keys.length ? keys : ['nothing']).map((k) => by + (by === 'any' ? ' ' + area : '') + ' ' + k)); };
  chrome.storage.onChanged.addListener(hear('any')); chrome.storage.local.onChanged.addListener(hear('local')); chrome.storage.sync.onChanged.addListener(hear('sync'));
  const until = async (yes) => { while (!(await yes())) await new Promise((r) => setTimeout(r, 20)); }; const hasHeard = (k) => heard.includes('any local ' + k) && heard.includes('local ' + k);`;
interface StorageSaid {
  sync: string[];
  local: string[];
  keys: string[];
  values: Record<string, unknown>;
  heard: string[];
}
const SAYS = `const says = async () => ({ sync: Object.keys(await chrome.storage.sync.get()).sort(), local: Object.keys(await chrome.storage.local.get()).sort(), keys: (await chrome.storage.local.getKeys()).sort(), values: await chrome.storage.sync.get({ old: 0, both: 0, none: 'default' }), heard: [...heard] });`;

test('storage.sync is one store for an extension’s page, worker and content scripts, in frames too, and each hears each change once, as sync’s (#1017)', async () => {
  // Each writes once its page says, by `local`, that everyone listens; then the last of them again, right after another's.
  const content = `${HEARS} ${SAYS} const who = (location.protocol === 'about:' ? 'blank' : location.hostname) + (top === self ? '-top' : '-frame'); let wrote = false;
    if (location.search === '?before') chrome.storage.sync.set({ old: 'frame', both: 'frame' });
    const look = async () => {
      const { go } = await chrome.storage.local.get('go');
      if (go && !wrote && who !== 'blank-frame') { wrote = true; await chrome.storage.sync.set({ [who]: 1 }); }
      document.documentElement.dataset.said = JSON.stringify({ who, ...(await says()) });
    };
    look(); setInterval(look, 100);`;
  const worker = `${HEARS} ${SAYS} chrome.runtime.onMessage.addListener((m, _s, answer) => { (async () => { if (m === 'start') heard.length = 0; if (m === 'write') await chrome.storage.sync.set({ worker: 1 }); if (m === 'end') await until(() => hasHeard('end')); answer(await says()); })(); return true; });`;
  const manifest = {
    permissions: ['storage'],
    background: { service_worker: 'sw.js' },
    content_scripts: [{ matches: ['http://127.0.0.1/*', 'http://localhost/*'], js: ['c.js'], all_frames: true, match_about_blank: true }],
  };
  await world({ One: { manifest, files: { 'c.js': content, 'sw.js': worker } } }, async ({ app, origin, ids, inPage }) => {
    const own = `chrome-extension://${ids['One']}/page.html`;
    const elsewhere = origin.replace('127.0.0.1', 'localhost');
    // What a frame's script wrote before there was a view: with no preload there, it has Electron's own store.
    await app.evaluate(async ({ BrowserWindow }, url) => {
      const { testSession: session } = globalThis as unknown as { testSession: Electron.Session };
      const w = new BrowserWindow({ show: false, webPreferences: { session, sandbox: true, contextIsolation: true } });
      await w.loadURL(`data:text/html,<iframe src="${url}/x?before"></iframe>`);
      const frame = w.webContents.mainFrame.frames[0]!;
      for (let i = 0; i < 100 && !(await frame.executeJavaScript('document.documentElement.dataset.said ?? ""')); i++) await new Promise((r) => setTimeout(r, 50));
      w.destroy();
    }, elsewhere);
    await inPage(own, `await chrome.storage.local.set({ both: 'local' });`);
    const page = app.windows().find((p) => p.url() === `${origin}/`)!;
    await page.reload();
    await page.evaluate((urls) => {
      for (const src of urls) document.body.append(Object.assign(document.createElement('iframe'), { src }));
    }, [`${origin}/same`, `${elsewhere}/cross`, 'about:blank']);
    type Said = StorageSaid & { who: string };
    const said = async () => {
      const all = await Promise.all(page.frames().map((f) => f.evaluate(() => JSON.parse(document.documentElement.dataset['said'] ?? 'null') as Said | null)));
      return Object.fromEntries(all.filter((one) => one !== null).map((one) => [one.who, one]));
    };
    const frames = ['127.0.0.1-top', '127.0.0.1-frame', 'localhost-frame', 'blank-frame'];
    await expect.poll(async () => Object.keys(await said()).sort(), { timeout: 15_000 }).toEqual([...frames].sort());
    const wrote = ['127.0.0.1-frame', '127.0.0.1-top', 'localhost-frame', 'page', 'worker'];
    const first = (await inPage(
      own,
      `${HEARS} ${SAYS} await chrome.runtime.sendMessage('start'); await chrome.storage.sync.set({ page: 1 }); await chrome.runtime.sendMessage('write'); await chrome.storage.local.set({ go: 1 });
       await until(async () => (await chrome.storage.sync.getKeys()).length === 8);
       await chrome.storage.sync.set({ page: 1 }); await chrome.storage.local.set({ end: 1 }); await until(() => hasHeard('end'));
       return { page: await says(), worker: await chrome.runtime.sendMessage('end') };`,
    )) as Record<string, StorageSaid>;
    // Each hears of `end` after all that came before it.
    const ended = (one: Said) => one.local.includes('end') && one.heard.includes('any local end') && one.heard.includes('local end');
    await expect.poll(async () => Object.values(await said()).filter(ended).length, { timeout: 15_000 }).toBe(frames.length);
    const { 'blank-frame': blank, ...all } = { ...first, ...(await said()) };
    console.log(`storage.sync: ${JSON.stringify({ ...all, blank })}`);
    expect(Object.keys(all).sort()).toEqual(wrote);
    const each = (by: 'sync' | 'local', keys: string[]) => keys.flatMap((k) => [`any ${by} ${k}`, `${by} ${k}`]);
    for (const [who, has] of Object.entries(all)) {
      const kept = ['both', 'end', 'go', ...wrote].sort();
      expect.soft({ sync: has.sync, local: has.local, keys: has.keys, values: has.values }, who).toEqual({ sync: [...kept, 'old'].sort(), local: kept, keys: kept, values: { old: 'frame', both: 'local', none: 'default' } });
      expect.soft([...has.heard].sort(), `${who} hears each once`).toEqual([...each('sync', wrote), ...each('local', ['go', 'end'])].sort());
    }
    // A stated limit: a blank frame has no preload, so it has Electron's own `sync`, and `local` as it's kept.
    expect.soft({ sync: blank!.sync, marked: blank!.local.includes('__chord_sync__') && blank!.keys.includes('__chord_sync__') }).toEqual({ sync: ['both', 'old'], marked: true });
    expect.soft(blank!.heard.filter((h) => h.startsWith('any sync'))).toEqual([]);
    expect.soft(blank!.heard).toEqual(expect.arrayContaining(['any local page', 'any local __chord_sync__']));

    // Refused, emptied, what the answers are made of, and what isn't a call.
    const then = await inPage(
      own,
      `${HEARS} const { sync, local } = chrome.storage; const out = {};
       // All that's heard before a write of \`local\`'s own, and before that goes again.
       const now = async () => { const ends = () => heard.filter((h) => h.endsWith(' fence')); await local.set({ fence: 1 }); await local.remove('fence'); await until(() => ends().length === 4); return heard.splice(0).filter((h) => !h.endsWith(' fence')).sort(); };
       const big = { big: 'x'.repeat(11e6) };
       out.refused = [await sync.set(big).then(() => 'set', (e) => e.message), await new Promise((r) => sync.set(big, () => r(chrome.runtime.lastError?.message ?? 'set'))), await now()];
       void sync.set({ a: 1 }); void sync.remove('a'); void sync.set({ a: 2 }); out.inOrder = await sync.get(['a']); await now();
       await sync.remove(['a', 'old']); out.removed = [await now(), await sync.get(['a', 'old'])];
       await sync.set({ last: 1 }); await now(); await local.remove((await local.getKeys()).filter((k) => k !== 'last')); await now();
       await local.remove(await local.getKeys()); out.localRemoved = [await now(), await local.get(), await local.getKeys()];
       await sync.set({ last: 1 }); await now(); await local.clear(); out.localCleared = [await now(), await local.get()];
       await sync.set({ last: 1 }); await now(); await sync.clear(); out.syncCleared = [await now(), await sync.get(), await local.get()];
       const defaults = { list: [] }; (await sync.get(defaults)).list.push(1); out.defaults = [defaults, await sync.get({ none: undefined }), sync.QUOTA_BYTES === local.QUOTA_BYTES, sync.QUOTA_BYTES_PER_ITEM, 'MAX_ITEMS' in sync];
       out.notCalls = [() => local.get(null, 5), () => local.getKeys(5), () => sync.get(5), () => sync.clear(5)].map((f) => { try { f(); return 'taken'; } catch (e) { return e.name; } });
       return out;`,
    );
    expect(then).toEqual({
      refused: [expect.stringMatching(/quota/i), expect.stringMatching(/quota/i), []],
      inOrder: { a: 2 },
      removed: [each('sync', ['a']), {}],
      localRemoved: [each('local', ['last']), {}, []],
      localCleared: [each('local', ['last']), {}],
      syncCleared: [each('sync', ['last']), {}, {}],
      defaults: [{ list: [] }, {}, true, 8192, false],
      notCalls: ['TypeError', 'TypeError', 'TypeError', 'TypeError'],
    });
  });
});

test('storage.sync is the view from a content script’s first line, however the script comes (#1017)', async () => {
  // Electron's own is Chromium's code.
  const js = (name: string) => `document.documentElement.dataset.view${name} = String(!Function.prototype.toString.call(chrome.storage.sync.get).includes('[native code]')) + ' ' + document.readyState;`;
  const hosts = ['http://127.0.0.1/*'];
  const scripting = { permissions: ['storage', 'scripting', 'tabs'], host_permissions: hosts, background: { service_worker: 'sw.js' } };
  await world(
    {
      Start: { manifest: { permissions: ['storage'], content_scripts: [{ matches: hosts, js: ['c.js'], all_frames: true, run_at: 'document_start', match_origin_as_fallback: true }] }, files: { 'c.js': js('Start') } },
      Registered: { manifest: scripting, files: { 'c.js': js('Registered'), 'sw.js': `chrome.scripting.registerContentScripts([{ id: 'r', matches: ${JSON.stringify(hosts)}, js: ['c.js'], allFrames: true, runAt: 'document_start' }]);` } },
      Injected: {
        manifest: scripting,
        files: { 'c.js': js('Injected'), 'sw.js': `chrome.runtime.onMessage.addListener((_m, _s, answer) => { (async () => { for (const t of await chrome.tabs.query({})) await chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['c.js'] }).catch(() => {}); answer(true); })(); return true; });` },
      },
    },
    async ({ app, origin, ids, inPage }) => {
      const page = app.windows().find((p) => p.url() === `${origin}/`)!;
      const top = () => page.evaluate(() => ({ ...document.documentElement.dataset }));
      // Its worker registers its script as it starts.
      await expect.poll(async () => (await page.reload(), await top()), { timeout: 15_000 }).toMatchObject({ viewStart: 'true loading', viewRegistered: 'true loading' });
      await page.evaluate((src) => document.body.append(Object.assign(document.createElement('iframe'), { src, name: 'site' }), Object.assign(document.createElement('iframe'), { srcdoc: '<p>srcdoc', name: 'srcdoc' })), `${origin}/same`);
      const inFrame = (name: string) => page.frame({ name })?.evaluate(() => ({ ...document.documentElement.dataset }));
      await expect.poll(() => inFrame('site')).toHaveProperty('viewStart');
      await expect.poll(() => inFrame('srcdoc')).toHaveProperty('viewStart');
      await inPage(`chrome-extension://${ids['Injected']}/page.html`, `await chrome.runtime.sendMessage('go');`);
      expect(await top()).toEqual({ viewStart: 'true loading', viewRegistered: 'true loading', viewInjected: 'true complete' });
      expect(await inFrame('site')).toEqual({ viewStart: 'true loading', viewRegistered: 'true loading', viewInjected: 'true complete' });
      expect(await inFrame('srcdoc')).toMatchObject({ viewStart: 'true loading', viewInjected: 'true complete' });
    },
  );
});

test('storage.sync is the view for a script that uses only browser.storage, Chromium’s own `browser` (#1017)', async () => {
  // Never `chrome.storage`, until it's said what \`browser\` is there.
  const js = `(async () => {
    const out = { native: typeof browser, view: !Function.prototype.toString.call(browser.storage.sync.get).includes('[native code]') };
    await browser.storage.sync.set({ [top === self ? 'top' : 'frame']: 1 });
    out.sync = Object.keys(await browser.storage.sync.get()).sort(); out.marked = '__chord_sync__' in (await browser.storage.local.get());
    out.same = browser.storage === chrome.storage; document.documentElement.dataset.browser = JSON.stringify(out);
  })();`;
  await world({ One: { manifest: { permissions: ['storage'], content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['c.js'], all_frames: true }] }, files: { 'c.js': js } } }, async ({ app, origin }) => {
    const page = app.windows().find((p) => p.url() === `${origin}/`)!;
    const said = (at: number) => page.frames()[at]?.evaluate(() => JSON.parse(document.documentElement.dataset['browser'] ?? 'null') as unknown);
    await page.reload();
    await expect.poll(() => said(0), { timeout: 15_000 }).toEqual({ native: 'object', view: true, sync: ['top'], marked: false, same: true });
    await page.evaluate((src) => document.body.append(Object.assign(document.createElement('iframe'), { src })), `${origin}/same`);
    await expect.poll(() => said(1), { timeout: 15_000 }).toEqual({ native: 'object', view: true, sync: ['frame', 'top'], marked: false, same: true });
  });
});

test('storage closed to content scripts: a frame’s storage.sync says so as storage.local does, by a promise or a callback (#1017)', async () => {
  // Once it's open again, a whole answer from both stores comes after all of theirs before it.
  const js = `(async () => { const out = {}; const said = document.documentElement.dataset;
    for (const area of ['local', 'sync']) for (const method of ['get', 'getKeys']) {
      const calls = []; chrome.storage[area][method]((v) => calls.push([v === undefined, chrome.runtime.lastError?.message ?? 'no error']));
      const promise = await chrome.storage[area][method]().then(() => 'answered', (e) => e.message);
      out[area + ' ' + method] = [promise, calls];
    }
    said.asked = 'all'; while (!(await chrome.storage.sync.get().then(() => true, () => false))) await new Promise((r) => setTimeout(r, 20));
    said.closed = JSON.stringify(out); })();`;
  const manifest = { permissions: ['storage'], content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['c.js'], all_frames: true }] };
  await world({ One: { manifest, files: { 'c.js': js } } }, async ({ app, origin, ids, inPage }) => {
    const level = (accessLevel: string) => inPage(`chrome-extension://${ids['One']}/page.html`, `await chrome.storage.sync.setAccessLevel({ accessLevel: '${accessLevel}' });`);
    await level('TRUSTED_CONTEXTS');
    const page = app.windows().find((p) => p.url() === `${origin}/`)!;
    await page.reload();
    await page.evaluate((src) => document.body.append(Object.assign(document.createElement('iframe'), { src })), `${origin}/same`);
    const said = (at: number, what: string) => page.frames()[at]?.evaluate((name) => document.documentElement.dataset[name], what);
    for (const at of [0, 1]) await expect.poll(() => said(at, 'asked'), { timeout: 15_000 }).toBe('all');
    await level('TRUSTED_AND_UNTRUSTED_CONTEXTS');
    for (const at of [0, 1]) {
      await expect.poll(() => said(at, 'closed'), { timeout: 15_000 }).toBeTruthy();
      const closed = expect.stringMatching(/access to storage is not allowed/i);
      const refused = [closed, [[true, closed]]];
      expect(JSON.parse((await said(at, 'closed'))!)).toEqual({ 'local get': refused, 'local getKeys': refused, 'sync get': refused, 'sync getKeys': refused });
    }
  });
});
