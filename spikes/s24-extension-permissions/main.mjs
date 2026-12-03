// S24's spike (#732): ways to give a loaded extension more than its manifest requires, on this Electron. It loads one small
// extension made here, against a server of its own, and each way starts from a new session. Never merged. Run it in the
// container: pnpm test:e2e:linux --share <dir> zz-spike-permissions.spec.ts (the results are written to <dir>).
// The same way in Chord itself, with a yes after 0.7 s in place of a card, is in host.ts and packages/chrome-extensions
// on this branch (look for SPIKE), behind CHORD_SPIKE_GRANT=1.
import { app, BaseWindow, BrowserWindow, WebContentsView, ipcMain, session } from 'electron';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const OUT = process.env.SPIKE_OUT;
const results = { versions: { electron: process.versions.electron, chromium: process.versions.chrome, platform: `${process.platform} ${process.arch}` } };
const note = (way, what, value) => {
  (results[way] ??= {})[what] = value;
  console.log(`[${way}] ${what}: ${JSON.stringify(value)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms = 5000) => Promise.race([p, sleep(ms).then(() => ({ timeout: ms }))]);

app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.test 127.0.0.1');
app.setPath('userData', join(OUT, 'user-data'));
app.enableSandbox();

/* ---------- Sites ---------- */

const requests = [];
const server = createServer((req, res) => {
  const host = req.headers.host.split(':')[0];
  requests.push({ host, path: req.url, method: req.method, origin: req.headers.origin ?? null, cookies: req.headers.cookie ?? '' });
  if (req.url === '/data') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return void res.end(JSON.stringify({ host, cookies: req.headers.cookie ?? '' }));
  }
  res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': ['lax=1; SameSite=Lax; Path=/', 'strict=1; SameSite=Strict; Path=/', 'httponly=1; HttpOnly; SameSite=Lax; Path=/'] });
  res.end(`<!doctype html><title>${host}</title><h1>${host}</h1>`);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const port = server.address().port;
const at = (host, path = '/') => `http://${host}.test:${port}${path}`;

/* ---------- The extension ---------- */

const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const spki = publicKey.export({ type: 'spki', format: 'der' });
const ID = [...createHash('sha256').update(spki).digest().subarray(0, 16)].map((b) => String.fromCharCode(97 + (b >> 4), 97 + (b & 15))).join('');

const MANIFEST = {
  manifest_version: 3,
  name: 'Page Helper',
  version: '1.0',
  key: spki.toString('base64'),
  permissions: ['scripting', 'storage', 'alarms', 'declarativeNetRequest'],
  host_permissions: ['http://have.test/*'],
  optional_host_permissions: ['http://*/*'],
  optional_permissions: ['tabs'],
  background: { service_worker: 'worker.js' },
  action: { default_popup: 'popup.html' },
  content_scripts: [{ matches: ['http://have.test/*'], js: ['content.js'] }],
};

const FILES = {
  'popup.html': '<!doctype html><title>Popup</title><input id="typed"><script src="popup.js"></script>',
  'popup.js': `globalThis.heard = []; chrome.runtime.onMessage.addListener((m) => { globalThis.heard.push(m); });`,
  'empty.js': '',
  'main.js': `globalThis.inThePagesOwnWorld = true; document.documentElement.dataset.main = 'ran';`,
  'mark.js': `document.documentElement.dataset.marked = (document.documentElement.dataset.marked ?? '') + 'own '; if (globalThis.chrome?.runtime?.id) chrome.runtime.sendMessage({ do: 'beat' }).then((a) => { document.documentElement.dataset.told = JSON.stringify(a).slice(0, 12); }, (e) => { document.documentElement.dataset.told = e.message; });`,
  'injected.js': `chrome.runtime.onMessage.addListener((m, s, reply) => { if (m === 'are you there') { reply('here, as ' + chrome.runtime.id); } }); document.title += ' [file]'; 'from the file'`,
  'content.js': `
    globalThis.beats = 0;
    document.documentElement.dataset.content = 'on';
    chrome.runtime.onMessage.addListener((m, s, reply) => { if (m === 'are you there') reply('the content script'); });
    globalThis.beat = async () => { try { return { answer: await chrome.runtime.sendMessage({ do: 'beat' }) }; } catch (e) { return { error: String(e) }; } };
    // So the test can ask from the page's own world.
    document.addEventListener('beat', async () => { document.documentElement.dataset.beat = JSON.stringify(await globalThis.beat()); });
    document.addEventListener('store', async () => { try { document.documentElement.dataset.store = JSON.stringify(await chrome.storage.local.get()); } catch (e) { document.documentElement.dataset.store = String(e); } });`,
  'worker.js': `
    const started = Date.now() + ':' + Math.random().toString(36).slice(2, 8);
    let memory = 0;
    chrome.runtime.onInstalled.addListener((d) => chrome.storage.local.get('installs').then(({ installs = [] }) => chrome.storage.local.set({ installs: [...installs, d] })));
    const tried = (f) => Promise.resolve().then(f).then((value) => ({ value }), (error) => ({ error: String(error?.message ?? error) }));
    const jobs = {
      beat: () => ({ started, memory: ++memory }),
      slow: () => new Promise((r) => setTimeout(() => r('the slow answer'), 3000)),
      fetch: ({ url }) => fetch(url, { credentials: 'include' }).then((r) => r.json()),
      execute: ({ tabId }) => chrome.scripting.executeScript({ target: { tabId }, func: () => document.title + ' as ' + chrome.runtime.id }).then((r) => r.map((x) => x.result)),
      file: ({ tabId }) => chrome.scripting.executeScript({ target: { tabId }, files: ['injected.js'] }).then((r) => r.map((x) => x.result)),
      send: ({ tabId }) => chrome.tabs.sendMessage(tabId, 'are you there'),
      tab: ({ tabId }) => chrome.tabs.get(tabId).then((t) => ({ url: t.url ?? null, title: t.title ?? null })),
      register: ({ url }) => chrome.scripting.registerContentScripts([{ id: 'later', matches: [url], js: ['injected.js'] }]).then(() => chrome.scripting.getRegisteredContentScripts()).then((r) => r.map((x) => x.id + ' ' + x.matches)),
      registerOn: ({ id, url, world }) => chrome.scripting.registerContentScripts([{ id, matches: [url], js: [world ? 'main.js' : 'mark.js'], runAt: 'document_end', ...(world ? { world } : {}) }]).then(() => 'registered'),
      db: ({ put }) => new Promise((done, fail) => { const q = indexedDB.open('db', 1); q.onupgradeneeded = () => q.result.createObjectStore('s'); q.onerror = () => fail(q.error); q.onsuccess = () => { const t = q.result.transaction('s', 'readwrite').objectStore('s'); const g = put ? t.put(put, 'k') : t.get('k'); g.onsuccess = () => { done(g.result ?? null); q.result.close(); }; }; }),
      registered: () => chrome.scripting.getRegisteredContentScripts().then((r) => r.map((x) => x.id + ' ' + x.matches)),
      tell: ({ what }) => chrome.runtime.sendMessage(what),
      alarm: () => chrome.alarms.create('daily', { periodInMinutes: 1440 }).then(() => chrome.alarms.getAll()),
      rules: () => chrome.declarativeNetRequest.updateDynamicRules({ addRules: [{ id: 1, action: { type: 'block' }, condition: { urlFilter: 'never-dynamic' } }] })
        .then(() => chrome.declarativeNetRequest.updateSessionRules({ addRules: [{ id: 2, action: { type: 'block' }, condition: { urlFilter: 'never-session' } }] })),
      rulesNow: () => Promise.all([chrome.declarativeNetRequest.getDynamicRules(), chrome.declarativeNetRequest.getSessionRules()]).then(([d, s]) => ({ dynamic: d.length, session: s.length })),
      alarms: () => chrome.alarms.getAll().then((a) => a.map((x) => x.name)),
    };
    chrome.runtime.onConnect.addListener((port) => port.postMessage('connected'));
    chrome.runtime.onMessage.addListener((m, s, reply) => { if (!jobs[m?.do]) return; tried(() => jobs[m.do](m)).then(reply); return true; });`,
};

/** The extension as a folder, with `more` required besides what its manifest requires. */
function writeExtension(name, more = {}) {
  const dir = join(OUT, name);
  mkdirSync(dir, { recursive: true });
  for (const [file, body] of Object.entries(FILES)) writeFileSync(join(dir, file), body);
  const m = structuredClone(MANIFEST);
  m.host_permissions.push(...(more.hosts ?? []));
  m.permissions.push(...(more.permissions ?? []));
  m.content_scripts.push(...(more.content_scripts ?? []));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m));
  return dir;
}

/* ---------- A session of its own for each way ---------- */

const win = new Promise((r) => app.whenReady().then(() => r(new BaseWindow({ show: false, width: 800, height: 600 }))));

async function world(way) {
  const ses = session.fromPartition(`persist:${way}`);
  ses.registerPreloadScript({ type: 'frame', filePath: join(import.meta.dirname, 'preload.cjs') });
  const window = await win;
  const open = async (url) => {
    const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    window.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 400, height: 400 });
    await view.webContents.loadURL(url);
    view.webContents.keep = view;
    return view.webContents;
  };
  /** A page of the extension's, as its popup. */
  const popup = () => open(`chrome-extension://${ID}/popup.html`);
  /** Run in a page's own world; an error is a result here. */
  const run = (contents, body, ms) => within(contents.executeJavaScript(`(async () => { try { return await (async () => { ${body} })(); } catch (e) { return { error: String(e?.message ?? e) }; } })()`, true), ms);
  const job = (page, message) => run(page, `return await chrome.runtime.sendMessage(${JSON.stringify(message)})`);
  return { ses, open, popup, run, job };
}

/** Everything that should change with a yes, for one site. */
async function ability(w, page, tab, url) {
  return {
    'executeScript, a function': await w.job(page, { do: 'execute', tabId: tab.id }),
    'executeScript, a file': await w.job(page, { do: 'file', tabId: tab.id }),
    'tabs.sendMessage to that file': await w.job(page, { do: 'send', tabId: tab.id }),
    'its tab, as tabs.get says': await w.job(page, { do: 'tab', tabId: tab.id }),
    'fetch from the worker, with cookies': await w.job(page, { do: 'fetch', url: new URL('/data', url).href }),
    'fetch from its page, with cookies': await w.run(page, `return await fetch(${JSON.stringify(new URL('/data', url).href)}, { credentials: 'include' }).then((r) => r.json())`),
  };
}

const ready = async (w, page) => {
  for (let i = 0; i < 50; i++) {
    const beat = await w.run(page, `return await chrome.runtime.sendMessage({ do: 'beat' })`, 1000);
    if (beat?.value) return beat.value;
    await sleep(50);
  }
  return null;
};

/* ---------- As it is ---------- */

async function asItIs() {
  const way = '0 nothing granted';
  const w = await world('w0');
  const ext = await w.ses.extensions.loadExtension(writeExtension('w0'));
  note(way, 'its ID is its key’s', ext.id === ID);
  const have = await w.open(at('have'));
  const asked = await w.open(at('asked'));
  const page = await w.popup();
  await ready(w, page);
  note(way, 'natively there', await w.run(page, `return { permissions: typeof chrome.permissions, 'permissions.request': typeof chrome.permissions?.request, sidePanel: typeof chrome.sidePanel, scripting: typeof chrome.scripting?.executeScript, registerContentScripts: typeof chrome.scripting?.registerContentScripts, tabsSend: typeof chrome.tabs?.sendMessage, storageSession: typeof chrome.storage?.session, webNavigation: typeof chrome.webNavigation }`));
  note(way, 'a site it has', await ability(w, page, have, at('have')));
  note(way, 'a site it may ask for', await ability(w, page, asked, at('asked')));
  // Chromium's own permissions API is in this Electron. What does it say, from a page in a window that's on screen, with a click?
  const shown = new BrowserWindow({ width: 500, height: 400, webPreferences: { session: w.ses, sandbox: true } });
  await shown.loadURL(`chrome-extension://${ID}/popup.html`);
  shown.focus();
  await sleep(300);
  const native = (call) => w.run(shown.webContents, `return await ${call}`);
  note(way, 'Chromium’s own permissions API', {
    'request a site, with a click': await native(`chrome.permissions.request({ origins: ['http://asked.test/*'] })`),
    'request an API, with a click': await native(`chrome.permissions.request({ permissions: ['tabs'] })`),
    'request what it has': await native(`chrome.permissions.request({ origins: ['http://have.test/*'] })`),
    'contains what it has': await native(`chrome.permissions.contains({ origins: ['http://have.test/*'] })`),
    'contains the site': await native(`chrome.permissions.contains({ origins: ['http://asked.test/*'] })`),
    'remove what’s required': await native(`chrome.permissions.remove({ origins: ['http://have.test/*'] })`),
  });
  shown.destroy();
}

/* ---------- Way 1: loaded again, what was allowed required ---------- */

async function loadedAgain(way, partition, load) {
  const w = await world(partition);
  const plain = writeExtension(`${partition}-plain`);
  await w.ses.extensions.loadExtension(plain);
  const have = await w.open(at('have'));
  const asked = await w.open(at('asked'));
  const other = await w.open(at('other'));
  const page = await w.popup();
  const before = await ready(w, page);
  await w.run(page, `document.getElementById('typed').value = 'typed before'; globalThis.kept = { still: 'here' }; await chrome.storage.local.set({ saved: 1 })`);
  await w.job(page, { do: 'alarm' });
  await w.job(page, { do: 'rules' });
  await w.run(page, `globalThis.port = chrome.runtime.connect(); globalThis.portSaid = []; port.onMessage.addListener((m) => { portSaid.push(m); }); port.onDisconnect.addListener(() => { portSaid.push('disconnected'); })`);
  await w.job(page, { do: 'register', url: 'http://have.test/*' });
  have.executeJavaScript(`document.dispatchEvent(new Event('beat'))`);
  await sleep(300);
  note(way, 'a content script’s message, before', await have.executeJavaScript('document.documentElement.dataset.beat'));

  // What's waiting as it's loaded again: main's answer (Chord's card), and an answer from its worker.
  let answer;
  ipcMain.removeHandler('ask');
  ipcMain.handle('ask', () => new Promise((r) => (answer = r)));
  await w.run(page, `globalThis.asked = window.ask().then((v) => { globalThis.answered = v; return v; }); globalThis.slow = chrome.runtime.sendMessage({ do: 'slow' }).then((v) => { globalThis.slowAnswer = v; }, (e) => { globalThis.slowAnswer = 'failed: ' + e.message; });`);
  await sleep(200);

  const t0 = performance.now();
  const ext = await load(w, plain);
  const loaded = performance.now() - t0;
  note(way, 'same ID', ext.id === ID);
  answer(true);
  await sleep(100);
  note(way, 'the popup, after', await w.run(page, `return { open: true, typed: document.getElementById('typed').value, kept: globalThis.kept, answered: globalThis.answered ?? 'not', runtimeId: chrome.runtime?.id ?? null, scripting: typeof chrome.scripting?.executeScript }`));
  note(way, 'the popup’s own calls, after', {
    'runtime.sendMessage': await w.run(page, `return await chrome.runtime.sendMessage({ do: 'beat' })`, 2000),
    'storage.local.get': await w.run(page, `return await chrome.storage.local.get('saved')`, 2000),
    'scripting.executeScript': await w.run(page, `return await chrome.scripting.executeScript({ target: { tabId: ${asked.id} }, func: () => document.title })`, 2000),
    'its open port to the worker': await w.run(page, `return portSaid`),
    'fetch the site': await w.run(page, `const out = []; const t0 = performance.now(); for (let i = 0; i < 12; i++) { out.push(Math.round(performance.now() - t0) + ' ms: ' + await fetch(${JSON.stringify(at('asked', '/data'))}, { credentials: 'include' }).then(() => 'yes', (e) => e.message)); if (out.at(-1).endsWith('yes')) break; await new Promise((r) => setTimeout(r, 50)); } return out`, 4000),
  });

  // A frame of the extension's own in the old popup: has it a living chrome, and can the popup use it?
  for (const [name, path] of [['a frame of its own page', 'popup.html'], ['a frame of the empty page', '_generated_background_page.html']]) {
    note(way, `through ${name} in the old popup`, await w.run(page, `
      const frame = document.createElement('iframe'); frame.hidden = true; frame.src = location.origin + '/${path}';
      await new Promise((r) => { frame.onload = r; setTimeout(r, 2000); document.body.append(frame); });
      const live = frame.contentWindow.chrome; const out = { id: live?.runtime?.id ?? null };
      const t = async (n, f) => { try { out[n] = await Promise.race([f(), new Promise((r) => setTimeout(() => r('no answer in 2 s'), 2000))]); } catch (e) { out[n] = 'failed: ' + e.message; } };
      await t('sendMessage', () => live.runtime.sendMessage({ do: 'beat' }));
      await t('executeScript', () => live.scripting.executeScript({ target: { tabId: ${asked.id} }, func: () => document.title }).then((r) => r[0].result));
      await t('storage', () => live.storage.local.get('saved'));
      const heard = []; try { live.runtime.onMessage.addListener((m) => { heard.push(m); }); } catch (e) { heard.push(e.message); }
      await t('tell', () => live.runtime.sendMessage({ do: 'tell', what: 'hello' })); out.heard = heard;
      const oldHeard = globalThis.heard; out.theOldListenerHeard = oldHeard;
      return out;`, 15000));
  }

  const fresh = await w.popup();
  const after = await ready(w, fresh);
  note(way, 'time', { 'load to loaded, ms': Math.round(loaded), 'load to its worker answering, ms': Math.round(performance.now() - t0) });
  note(way, 'its worker', { before, after, 'started again': before?.started !== after?.started });
  note(way, 'a site it was given', await ability(w, fresh, asked, at('asked')));
  note(way, 'one it wasn’t', await ability(w, fresh, other, at('other')));
  note(way, 'kept', {
    storage: await w.run(fresh, `return await chrome.storage.local.get()`),
    alarms: await w.job(fresh, { do: 'alarms' }),
    rules: await w.job(fresh, { do: 'rulesNow' }),
    'registered scripts': await w.job(fresh, { do: 'registered' }),
  });
  have.executeJavaScript(`delete document.documentElement.dataset.beat; document.dispatchEvent(new Event('beat')); document.dispatchEvent(new Event('store'))`);
  await sleep(500);
  note(way, 'a content script that was running, after', await have.executeJavaScript('({ message: document.documentElement.dataset.beat ?? null, storage: document.documentElement.dataset.store ?? null })'));
  note(way, 'the worker’s message to that tab', await w.job(fresh, { do: 'send', tabId: have.id }));
  // Its scripts run again there, as the extension could by itself.
  note(way, 'its content script run again there', await w.run(fresh, `return await chrome.scripting.executeScript({ target: { tabId: ${have.id} }, files: ['content.js'] }).then((r) => r.length)`));
  have.executeJavaScript(`delete document.documentElement.dataset.beat; document.dispatchEvent(new Event('beat'))`);
  await sleep(500);
  note(way, 'then its message', await have.executeJavaScript('document.documentElement.dataset.beat ?? null'));
  note(way, 'and the worker’s to it', await w.job(fresh, { do: 'send', tabId: have.id }));
  note(way, 'the slow answer that was on its way', await w.run(page, `return globalThis.slowAnswer ?? 'none yet'`));
  await page.loadURL(`chrome-extension://${ID}/popup.html`).catch(() => {});
  note(way, 'the old popup, reloaded', await ready(w, page));

  // Taken back.
  await w.ses.extensions.loadExtension(plain);
  const last = await w.popup();
  await ready(w, last);
  note(way, 'taken back: loaded again as it was', await ability(w, last, await w.open(at('asked')), at('asked')));
}

/* ---------- Way 2: in Chord, in the extension's own world ---------- */

async function inChord() {
  const way = '2 in Chord';
  const w = await world('w2');
  await w.ses.extensions.loadExtension(writeExtension('w2', { content_scripts: [{ matches: ['http://*/*'], js: ['empty.js'], run_at: 'document_start', all_frames: true }] }));
  const asked = await w.open(at('asked'));
  const page = await w.popup();
  await ready(w, page);
  note(way, 'Chromium’s own calls there, with an empty content script of Chord’s matching it', await ability(w, page, asked, at('asked')));
  const inWorld = (code) => within(new Promise((r) => { ipcMain.once('ran-in-world', (_e, v) => r(v)); asked.send('run-in-world', ID, code); }));
  note(way, 'code run in its world there', await inWorld(`document.title + ' as ' + chrome.runtime.id`));
  note(way, 'its file run there', await inWorld(FILES['injected.js']));
  note(way, 'the worker’s message to it', await w.job(page, { do: 'send', tabId: asked.id }));
  note(way, 'its message to the worker', await inWorld(`chrome.runtime.sendMessage({ do: 'beat' })`));
  note(way, 'a page with no such script', await (async () => {
    const w2 = await world('w2b');
    await w2.ses.extensions.loadExtension(writeExtension('w2b'));
    const plain = await w2.open(at('asked'));
    return await within(new Promise((r) => { ipcMain.once('ran-in-world', (_e, v) => r(v)); plain.send('run-in-world', ID, '1'); }));
  })());
  // fetch, let through by the answer's headers: an extension without that script, which by itself gives fetch (above).
  const bare = await world('w2d');
  await bare.ses.extensions.loadExtension(writeExtension('w2d'));
  await bare.open(at('asked'));
  const barePage = await bare.popup();
  await ready(bare, barePage);
  bare.ses.webRequest.onHeadersReceived({ urls: ['http://asked.test/*'] }, (details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, 'access-control-allow-origin': [`chrome-extension://${ID}`], 'access-control-allow-credentials': ['true'] } });
  });
  note(way, 'fetch from the worker, its answer’s CORS headers Chord’s', await bare.job(barePage, { do: 'fetch', url: at('asked', '/data') }));
  note(way, 'what a page load costs with the empty script', await (async () => {
    const time = async (world, n = 40) => {
      const view = await world.open(at('asked'));
      const t = [];
      for (let i = 0; i < n; i++) { const t0 = performance.now(); await view.loadURL(at('asked', `/?${i}`)); t.push(performance.now() - t0); }
      t.sort((a, b) => a - b);
      return Math.round(t[n >> 1] * 100) / 100;
    };
    const none = await world('w2c');
    return { 'median load without any extension, ms': await time(none), 'with the empty script, ms': await time(w) };
  })());
}

/* ---------- Way 3: Electron's internals ---------- */

async function internals() {
  const way = '3 internals';
  const ses = session.fromPartition('persist:w3');
  const methods = (o) => { const s = new Set(); for (let p = o; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) for (const k of Object.getOwnPropertyNames(p)) s.add(k); return [...s].sort(); };
  note(way, 'session.extensions', methods(ses.extensions).filter((m) => !/^_?(on|once|emit|off|add|remove|prepend|set|get|listener|raw|event|max)/.test(m) || /xtension/.test(m)));
  const bindings = ['electron_browser_extensions', 'electron_browser_session', 'electron_browser_web_contents', 'electron_browser_service_worker_main', 'electron_browser_web_frame_main'];
  for (const name of bindings) {
    try {
      const b = process._linkedBinding(name);
      note(way, name, Object.fromEntries(Object.entries(b).map(([k, v]) => [k, typeof v === 'function' && v.prototype ? methods(v.prototype).filter((m) => /extension|permission|grant|tab|inject|world/i.test(m)) : typeof v])));
    } catch (e) {
      note(way, name, String(e.message));
    }
  }
}

/* ---------- An API permission, the same way ---------- */

async function apiPermission() {
  const way = '5 an API permission, loaded again';
  const w = await world('w5');
  await w.ses.extensions.loadExtension(writeExtension('w5'));
  const asked = await w.open(at('asked'));
  let page = await w.popup();
  await ready(w, page);
  note(way, 'a tab’s address, before', await w.job(page, { do: 'tab', tabId: asked.id }));
  await w.ses.extensions.loadExtension(writeExtension('w5-granted', { permissions: ['tabs'] }));
  page = await w.popup();
  await ready(w, page);
  note(way, 'with tabs allowed', { tab: await w.job(page, { do: 'tab', tabId: asked.id }), execute: await w.job(page, { do: 'execute', tabId: asked.id }), manifest: await w.run(page, `const m = chrome.runtime.getManifest(); return { permissions: m.permissions, host_permissions: m.host_permissions, optional_permissions: m.optional_permissions }`) });
}

/* ---------- No key: its ID is its folder's ---------- */

async function noKey() {
  const way = '6 a folder with no key';
  const w = await world('w6');
  const dir = writeExtension('w6');
  const bare = { ...MANIFEST, key: undefined };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(bare));
  const first = await w.ses.extensions.loadExtension(dir);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...bare, host_permissions: [...bare.host_permissions, 'http://asked.test/*'] }));
  const again = await w.ses.extensions.loadExtension(dir);
  const other = writeExtension('w6-other');
  writeFileSync(join(other, 'manifest.json'), JSON.stringify(bare));
  const elsewhere = await w.ses.extensions.loadExtension(other);
  note(way, 'same ID', { 'its own folder, its manifest changed': first.id === again.id, 'another folder': first.id === elsewhere.id });
}

/* ---------- A script registered for a site that's taken back (S24's E3), and what's kept (H4a) ---------- */

async function takenBack() {
  const way = '7 a registered script, its site taken back';
  const w = await world('w7');
  const plain = writeExtension('w7-plain');
  const granted = writeExtension('w7-granted', { hosts: ['http://asked.test/*'] });
  const again = async (dir) => { if (w.ses.extensions.getExtension(ID)) w.ses.extensions.removeExtension(ID); await w.ses.extensions.loadExtension(dir); const page = await w.popup(); await ready(w, page); await sleep(500); return page; };
  const seen = async (host) => { const tab = await w.open(at(host, '/new')); await sleep(500); const got = await tab.executeJavaScript('({ ran: document.documentElement.dataset.marked ?? null, main: document.documentElement.dataset.main ?? null })'); tab.close(); return got; };
  let page = await again(plain);
  note(way, 'registered for a site it was never given: what it answers', [await w.job(page, { do: 'registerOn', id: 'early', url: 'http://asked.test/*' })]);
  note(way, 'and there', await seen('asked'));
  page = await again(granted);
  note(way, 'the site allowed: that one, registered before', await seen('asked'));
  await w.job(page, { do: 'registerOn', id: 'own', url: 'http://asked.test/*' });
  await w.job(page, { do: 'registerOn', id: 'main', url: 'http://asked.test/*', world: 'MAIN' });
  await w.job(page, { do: 'registerOn', id: 'wide', url: 'http://*/*' });
  await w.job(page, { do: 'alarm' });
  await w.job(page, { do: 'rules' });
  await w.run(page, `await chrome.storage.local.set({ saved: 1 })`);
  await w.job(page, { do: 'db', put: 'kept' });
  note(way, 'allowed, and three more registered', { asked: await seen('asked'), 'a site it never had': await seen('other'), 'a site it requires': await seen('have') });
  const open = await w.open(at('asked', '/open'));
  await sleep(500);
  for (const n of ['once', 'twice']) {
    page = await again(plain);
    note(way, `taken back (${n}): a new page of it`, { asked: await seen('asked'), 'a site it never had': await seen('other'), 'a site it requires': await seen('have') });
  }
  note(way, 'a page that was open, and reloaded', await (async () => { await open.reload(); await sleep(1000); return await open.executeJavaScript('({ ran: document.documentElement.dataset.marked ?? null, main: document.documentElement.dataset.main ?? null })'); })());
  note(way, 'what it says is registered', await w.job(page, { do: 'registered' }));
  note(way, 'kept after it was taken back', { storage: await w.run(page, 'return await chrome.storage.local.get()'), IndexedDB: await w.job(page, { do: 'db' }), alarms: await w.job(page, { do: 'alarms' }), rules: await w.job(page, { do: 'rulesNow' }) });
  page = await again(granted);
  note(way, 'allowed again: runs by itself', await seen('asked'));
}

/* ---------- activeTab ---------- */

async function activeTab() {
  const way = '4 activeTab';
  const w = await world('w4');
  await w.ses.extensions.loadExtension(writeExtension('w4', { permissions: ['activeTab'] }));
  const asked = await w.open(at('asked'));
  const page = await w.popup();
  await ready(w, page);
  note(way, 'with activeTab in its manifest', await ability(w, page, asked, at('asked')));
}

app.whenReady().then(async () => {
  const granted = (partition) => writeExtension(`${partition}-granted`, { hosts: ['http://asked.test/*'] });
  const steps = [
    asItIs,
    () => loadedAgain('1a removed, then loaded from another folder', 'w1a', async (w) => { w.ses.extensions.removeExtension(ID); return await w.ses.extensions.loadExtension(granted('w1a')); }),
    () => loadedAgain('1b loaded from another folder, not removed first', 'w1b', async (w) => await w.ses.extensions.loadExtension(granted('w1b'))),
    () => loadedAgain('1c its own folder’s manifest changed, loaded again', 'w1c', async (w, plain) => { writeFileSync(join(plain, 'manifest.json'), JSON.stringify({ ...MANIFEST, host_permissions: [...MANIFEST.host_permissions, 'http://asked.test/*'] })); return await w.ses.extensions.loadExtension(plain); }),
    inChord,
    internals,
    activeTab,
    apiPermission,
    noKey,
    takenBack,
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      console.error('STEP FAILED', error);
      (results.failed ??= []).push(String(error?.stack ?? error));
    }
  }
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  console.log('[spike] done');
  app.exit(0);
});
