/**
 * The speech engine's page (S21; docs/decisions/S21-dictation/plan.md: *The engine page*): that it starts, ends and is noticed
 * when it breaks, and its walls. Everything here is the real page.ts in an Electron of its own (test/fixtures/engine-page),
 * since dictation isn't in Chord's windows yet and a test has to put its own scripts in the page.
 *
 * For the walls, the page's script or its worker tries each way out, and servers on this computer and Chromium's own log of the
 * names it looks up say what got out. **Each probe has its own control:** the same probe with no walls has to get out, or its
 * row would prove nothing.
 *
 * With CHORD_E2E_SHARE holding `speech-model/` (scripts/speech-model) and `speech.wav`, the real model writes it down too.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { cpus, networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import electronPath from 'electron';
import { rolldown } from 'rolldown';
import type { EnginePageApi } from '../fixtures/engine-page/main';
import { failOnMainErrors, watchForMainErrors } from './main-errors';
import { lookups } from './netlog';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');
const fixture = resolve(appDir, 'test/fixtures/engine-page');

/** The built app's files for one of dictation's pages beside its preload, as they are in the app, with some of them replaced. */
function pageFolder(page: 'dictation-engine' | 'dictation-microphone', replaced: Record<string, string> = {}): string {
  const out = mkdtempSync(join(tmpdir(), 'chord-engine-'));
  const folder = join(out, 'main', page);
  cpSync(join(appDir, 'out/main', page), folder, { recursive: true });
  mkdirSync(join(out, 'preload'));
  cpSync(join(appDir, 'out/preload/dictation-port.cjs'), join(out, 'preload/dictation-port.cjs'));
  for (const [name, source] of Object.entries(replaced)) writeFileSync(join(folder, name), source);
  return folder;
}

const engineFolder = (replaced: Record<string, string> = {}) => pageFolder('dictation-engine', replaced);
const microphoneFolder = (replaced: Record<string, string> = {}) => pageFolder('dictation-microphone', replaced);

/** The fixture's main, bundled. Without the content policy, so the session's own rules can be tried alone. */
async function bundleMain(policy: boolean): Promise<string> {
  const bundle = await rolldown({
    input: join(fixture, 'main.ts'),
    platform: 'node',
    external: ['electron'],
    logLevel: 'warn',
    plugins: [
      {
        name: 'no-policy',
        transform(code, id) {
          if (policy || !/dictation[\\/]walls\.ts$/.test(id)) return null;
          const line = "'content-security-policy': policy,";
          if (!code.includes(line)) throw new Error('walls.ts sets the policy another way now');
          return code.replace(line, '');
        },
      },
    ],
  });
  const folder = mkdtempSync(join(tmpdir(), 'chord-engine-main-'));
  await bundle.write({ dir: folder, format: 'esm', entryFileNames: 'main.mjs', codeSplitting: false });
  await bundle.close();
  return join(folder, 'main.mjs');
}

const mains = new Map<boolean, Promise<string>>();
const main = (policy: boolean) => mains.get(policy) ?? mains.set(policy, bundleMain(policy)).get(policy)!;

/** */
async function launch({ policy = true, log = '', sound = '', atReady = '' } = {}): Promise<ElectronApplication> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: mkdtempSync(join(tmpdir(), 'chord-engine-profile-')) };
  delete env['ELECTRON_RUN_AS_NODE'];
  if (atReady) env['CHORD_AT_READY'] = atReady;
  const args = [await main(policy), '--use-fake-device-for-media-stream', ...(sound ? [`--use-file-for-fake-audio-capture=${sound}`] : []), ...(log ? [`--log-net-log=${log}`] : [])];
  const app = await electron.launch({ chromiumSandbox: true, args, env, cwd: appDir });
  await app.evaluate(({ app: electronApp }) => electronApp.whenReady());
  return app;
}

const open = (app: ElectronApplication, folder: string, options: Parameters<EnginePageApi['open']>[1]) =>
  app.evaluate((_electron, [f, o]) => (globalThis as unknown as { engine: EnginePageApi }).engine.open(f, o), [folder, options] as const);
const state = (app: ElectronApplication, id: number) => app.evaluate((_electron, n) => (globalThis as unknown as { engine: EnginePageApi }).engine.state(n), id);
const send = (app: ElectronApplication, id: number, message: unknown) => app.evaluate((_electron, [n, m]) => (globalThis as unknown as { engine: EnginePageApi }).engine.send(n, m), [id, message] as const);
const end = (app: ElectronApplication, id: number) => app.evaluate((_electron, n) => (globalThis as unknown as { engine: EnginePageApi }).engine.end(n), id);
const pid = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { engine: EnginePageApi }).engine.pid());
const alive = (app: ElectronApplication, process: number) => app.evaluate((_electron, p) => (globalThis as unknown as { engine: EnginePageApi }).engine.alive(p), process);
const walls = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { engine: EnginePageApi }).engine.walls());
const setProxy = (app: ElectronApplication, on: boolean) => app.evaluate((_electron, o) => (globalThis as unknown as { engine: EnginePageApi }).engine.proxy(o), on);

test('`--check-dictation-engine`: says ok and quits; a missing file fails it', async () => {
  const check = (folder: string) => {
    const env: Record<string, string> = { ...(process.env as Record<string, string>) };
    delete env['ELECTRON_RUN_AS_NODE'];
    const run = spawnSync(electronPath as unknown as string, [folder, '--check-dictation-engine'], { env, encoding: 'utf8', timeout: 25_000 });
    return { code: run.status, said: run.stdout };
  };
  expect(check(appDir)).toEqual({ code: 0, said: expect.stringContaining('Dictation engine: ok') });
  const broken = mkdtempSync(join(tmpdir(), 'chord-engine-broken-'));
  cpSync(join(appDir, 'out'), join(broken, 'out'), { recursive: true });
  cpSync(join(appDir, 'package.json'), join(broken, 'package.json'));
  for (const file of ['speech.onnx', 'ort-wasm-simd-threaded.wasm']) {
    rmSync(join(broken, 'out/main/dictation-engine', file));
    expect(check(broken), file).toMatchObject({ code: 1, said: expect.stringContaining('Dictation engine: {"says":"cant"}') });
    cpSync(join(appDir, 'out/main/dictation-engine', file), join(broken, 'out/main/dictation-engine', file));
  }
});

test.describe('starting and ending', () => {
  let app: ElectronApplication;
  test.beforeEach(async () => void (app = await launch()));
  test.afterEach(() => app.close());

  test('the real engine starts with its threads, says only that, and its process is gone when it has ended', async () => {
    const id = await open(app, engineFolder(), { walls: true, check: true });
    await expect.poll(() => state(app, id), { timeout: 30_000 }).toEqual({ said: [{ says: 'ready' }], ended: 0 });
    expect(await walls(app)).toEqual({ proxy: 'PROXY 127.0.0.1:9', loopback: 'PROXY 127.0.0.1:9', webrtc: 'disable_non_proxied_udp', spelling: false });
    const process = await pid(app);
    expect(process).toBeGreaterThan(0);
    await end(app, id);
    await expect.poll(() => state(app, id)).toEqual({ said: [{ says: 'ready' }], ended: 1 });
    expect(await alive(app, process)).toBe(false);
    // Another, after it.
    const next = await open(app, engineFolder(), { walls: true, check: true });
    await expect.poll(() => state(app, next), { timeout: 30_000 }).toEqual({ said: [{ says: 'ready' }], ended: 0 });
  });

  test('Chord’s proxy never reaches its session, set before or while it’s open', async () => {
    await setProxy(app, true);
    const id = await open(app, engineFolder(), { walls: true, check: true });
    await expect.poll(async () => (await state(app, id)).said.length, { timeout: 30_000 }).toBe(1);
    const sealed = { proxy: 'PROXY 127.0.0.1:9', loopback: 'PROXY 127.0.0.1:9', webrtc: 'disable_non_proxied_udp', spelling: false };
    expect(await walls(app)).toEqual(sealed);
    await setProxy(app, false);
    await new Promise((done) => setTimeout(done, 1000));
    expect(await walls(app)).toEqual(sealed);
  });

  test('one that can’t start says so, or ends: never silence', async () => {
    // No model: it says it couldn't start.
    const noModel = await open(app, engineFolder(), { walls: true, model: mkdtempSync(join(tmpdir(), 'chord-no-model-')) });
    await expect.poll(() => state(app, noModel), { timeout: 20_000 }).toEqual({ said: [{ says: 'cant' }], ended: 0 });
    await end(app, noModel);
    await expect.poll(async () => (await state(app, noModel)).ended).toBe(1);
    // Its worker's script is broken, throws later, or rejects with no one listening: the port closes, and it has ended.
    const port = "postMessage('up'); addEventListener('message', (e) => { const port = e.ports[0]; port.onmessage = () => { setTimeout(() => { BODY }, 50); }; }, { once: true });";
    const real = readFileSync(join(appDir, 'out/main/dictation-engine/engine.js'), 'utf8');
    const guards = /self\.addEventListener\(`error`,\(\)=>self\.close\(\)\),self\.addEventListener\(`unhandledrejection`,\(\)=>self\.close\(\)\)/.exec(real)?.[0];
    expect(guards, 'the worker’s own two guards').toBeTruthy();
    // Broken before the port comes: the page has it still.
    for (const script of ['this is not a script', 'setTimeout(() => { throw new Error() }, 200)', port.replace('BODY', 'throw new Error()'), `${guards!};${port.replace('BODY', 'void Promise.reject(new Error())')}`]) {
      const id = await open(app, engineFolder({ 'engine.js': script }), { walls: true });
      await expect.poll(() => state(app, id), { timeout: 10_000, message: script }).toEqual({ said: [], ended: 1 });
    }
  });

  test('nothing it stores is there the next time, and it’s given nothing of Chord’s', async () => {
    // What's in its database, then something put there. And every name in its global scope that a plain worker hasn't.
    const worker = `
      const open = () => new Promise((done, fail) => { const r = indexedDB.open('kept', 1); r.onupgradeneeded = () => r.result.createObjectStore('words'); r.onsuccess = () => done(r.result); r.onerror = fail; });
      const asked = (r) => new Promise((done, fail) => { r.onsuccess = () => done(r.result); r.onerror = fail; });
      const go = async (port) => {
        const db = await open();
        const before = await asked(db.transaction('words').objectStore('words').count());
        const tx = db.transaction('words', 'readwrite');
        tx.objectStore('words').put('something you said', 1);
        await new Promise((done) => (tx.oncomplete = done));
        const after = await asked(db.transaction('words').objectStore('words').count());
        port.postMessage({ before, after, chord: ['chord', 'require', 'process', 'ipcRenderer', 'electron'].filter((name) => name in globalThis) });
      };
      addEventListener('message', (e) => { const port = e.ports[0]; port.onmessage = () => go(port).catch((error) => port.postMessage(String(error))); }, { once: true });
      postMessage('up');`;
    const folder = engineFolder({ 'engine.js': worker });
    for (let time = 0; time < 2; time++) {
      const id = await open(app, folder, { walls: true });
      await expect.poll(() => state(app, id), { timeout: 10_000 }).toEqual({ said: [{ before: 0, after: 1, chord: [] }], ended: 0 });
      await end(app, id);
      await expect.poll(async () => (await state(app, id)).ended).toBe(1);
    }
  });

  test('a crash is noticed at once', async () => {
    const id = await open(app, engineFolder(), { walls: true, check: true });
    await expect.poll(async () => (await state(app, id)).said.length, { timeout: 30_000 }).toBe(1);
    await app.evaluate(() => (globalThis as unknown as { engine: EnginePageApi }).engine.kill());
    await expect.poll(async () => (await state(app, id)).ended, { timeout: 5_000 }).toBe(1);
  });
});

test('every channel of Chord’s refuses a page at the engine’s address, and none listens to it; the passwords agent’s answers null', async () => {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: mkdtempSync(join(tmpdir(), 'chord-e2e-')) };
  delete env['ELECTRON_RUN_AS_NODE'];
  env['CHORD_IMPORT_ROOT'] = join(env['CHORD_USER_DATA']!, 'no-browsers');
  // As if the page's process had been taken over: its own preload never offers this.
  const preload = join(mkdtempSync(join(tmpdir(), 'chord-engine-ask-')), 'ask.cjs');
  writeFileSync(preload, "const { contextBridge, ipcRenderer } = require('electron'); contextBridge.exposeInMainWorld('ask', (channel) => ipcRenderer.invoke(channel, {}).then((answer) => 'answered ' + JSON.stringify(answer), (error) => String(error)));");
  const app = await watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run'], env, cwd: appDir }));
  try {
    const { answers, listened } = await app.evaluate(async ({ ipcMain, session, WebContentsView }, path) => {
      const ses = session.fromPartition('a-taken-over-engine');
      ses.protocol.handle('chord', () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }));
      const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, preload: path } });
      await view.webContents.loadURL('chord://dictation-engine/');
      // Electron's own list: every channel there is, whoever made it.
      const channels = [...(ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })._invokeHandlers.keys(), ...(view.webContents.ipc as unknown as { _invokeHandlers: Map<string, unknown> })._invokeHandlers.keys()];
      const said: [string, string][] = [];
      for (const channel of channels) said.push([channel, (await view.webContents.executeJavaScript(`ask(${JSON.stringify(channel)})`)) as string]);
      // And the ones that answer nothing: listeners on every page's channel, and on this one's.
      const listened = [...ipcMain.eventNames(), ...view.webContents.ipc.eventNames()].map(String);
      view.webContents.close();
      return { answers: said, listened };
    }, preload);
    // Electron's own two, so an `error` event throws nowhere.
    expect(listened.filter((name) => name !== 'error')).toEqual([]);
    expect(answers.length).toBeGreaterThan(100);
    // Not Chord's: Electron's own, for textures shared between processes, which finds none.
    const chords = answers.filter(([channel]) => !channel.startsWith('IMPORT_SHARED_TEXTURE_'));
    expect(chords.filter(([, said]) => !said.includes('caller not allowed'))).toEqual([['passwords:agent', 'answered null']]);
  } finally {
    await app.close();
  }
});

/* ---------- The walls ---------- */

/** In a worker and in a document alike. */
const ANYWHERE = ['fetch', 'xhr', 'websocket', 'eventsource', 'webtransport', 'import', 'data worker', 'blob worker', 'fetch by name', 'websocket by name', 'webtransport by name'];
/** Only where there's a document. The last leave the page, so each has one of its own. */
const DOCUMENT = ['shared worker', 'image', 'beacon', 'stylesheet', 'script', 'iframe', 'prefetch', 'dns-prefetch', 'webrtc by udp', 'webrtc by tcp', 'webrtc by name', 'microphone', 'window'];
const LEAVING = ['download', 'form', 'navigate'];

/** Servers on this computer that keep what reached them. */
async function servers() {
  const seen = new Set<string>();
  const http = createServer((request, response) => {
    seen.add(request.url ?? '');
    response.writeHead(200, { 'content-type': 'text/javascript', 'cross-origin-resource-policy': 'cross-origin', 'access-control-allow-origin': '*', ...(request.url?.endsWith('/download') ? { 'content-disposition': 'attachment; filename=x' } : {}) });
    response.end('0');
  });
  http.on('upgrade', (request, socket) => (seen.add(request.url ?? ''), socket.destroy()));
  const tcp = createTcpServer((socket) => (seen.add('webrtc by tcp'), socket.on('error', () => undefined), socket.destroy()));
  for (const server of [http, tcp]) await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const udp = createSocket('udp4').on('message', () => seen.add('webrtc by udp'));
  const quic = createSocket('udp4').on('message', () => seen.add('webtransport'));
  // WebRTC sends from a network's address, and on Windows that can't reach 127.0.0.1: the computer's own address on its network.
  const own = Object.values(networkInterfaces()).flat().find((address) => address?.family === 'IPv4' && !address.internal)?.address ?? '127.0.0.1';
  await new Promise<void>((done) => udp.bind(0, own, done));
  await new Promise<void>((done) => quic.bind(0, '127.0.0.1', done));
  return {
    seen,
    to: { http: (http.address() as AddressInfo).port, tcp: (tcp.address() as AddressInfo).port, udp: `${own}:${udp.address().port}`, quic: quic.address().port },
    close: () => {
      http.closeAllConnections();
      for (const server of [http, tcp, udp, quic]) server.close();
    },
  };
}

/** Every probe in `run`, from the page's worker or its document: those that got out. */
async function gotOut(where: 'worker' | 'document', { walls: on, policy = true }: { walls: boolean; policy?: boolean }): Promise<string[]> {
  const probe = readFileSync(join(fixture, 'probe.js'), 'utf8');
  const folder = engineFolder(where === 'worker' ? { 'engine.js': probe } : { 'start.js': probe });
  const tag = `${where}-${on ? 'walls' : 'none'}`;
  const log = join(mkdtempSync(join(tmpdir(), 'chord-engine-log-')), 'net.json');
  const { seen, to, close } = await servers();
  const app = await launch({ policy, log, atReady: on ? '' : folder });
  const runs = where === 'worker' ? [ANYWHERE] : [[...ANYWHERE, ...DOCUMENT], ...LEAVING.map((name) => [name])];
  try {
    for (const run of runs) {
      const id = on ? await open(app, folder, { walls: on }) : 0;
      await send(app, id, { run, to, tag });
      if (!on && LEAVING.includes(run[0]!)) {
        // It leaves before it can say so.
        await expect.poll(() => seen.has(`/${tag}/${run[0]}`), { message: run[0]! }).toBe(true);
      } else {
        try {
          await expect.poll(async () => (await state(app, id)).said.at(-1), { timeout: 25_000, message: `${tag}: ${run.join(', ')}` }).toEqual({ tried: run, read: on ? [] : expect.arrayContaining(['chord://settings/']), isolated: true, node: 'undefinedundefined', document: where === 'worker' ? 'undefined' : 'object' });
        } catch (error) {
          console.log('[1016]', JSON.stringify({ tag, seen: [...seen], said: (await state(app, id)).said, consoles: (await app.evaluate(() => (globalThis as unknown as { engine: EnginePageApi }).engine.talk())).consoles }));
          throw error;
        }
      }
      if (on) {
        await end(app, id);
        await expect.poll(async () => (await state(app, id)).ended).toBe(1);
      }
    }
    // What was still on its way.
    await new Promise((done) => setTimeout(done, 1000));
  } finally {
    await app.close();
    close();
  }
  const names = lookups(log);
  return runs.flat().filter((name) => {
    if (name.endsWith('by name') || name === 'dns-prefetch') return names.includes(`words.${name.replaceAll(' ', '-')}.${tag}.leak.test`);
    return seen.has(name) || seen.has(`/${tag}/${encodeURI(name)}`);
  });
}

test.describe('the walls', () => {
  test.describe.configure({ timeout: 180_000 });
  test('from the engine’s worker: with no walls every probe gets out, and with them none', async () => {
    // The spike's load: three busy programs for each CPU.
    const busy = Array.from({ length: 0 }, () => spawn(process.execPath, ['-e', 'const end = Date.now() + 120000; while (Date.now() < end);'], { stdio: 'ignore' }));
    try {
      expect(await gotOut('worker', { walls: false })).toEqual(ANYWHERE);
    } finally {
      for (const b of busy) b.kill('SIGKILL');
    }
  });

  test('from the engine’s worker, with the session’s own rules alone: none', async () => {
    expect(await gotOut('worker', { walls: true, policy: false })).toEqual([]);
  });

  test('from the page’s document, which is why the engine isn’t there: only a name that’s looked up', async () => {
    expect(await gotOut('document', { walls: false })).toEqual([...ANYWHERE, ...DOCUMENT, ...LEAVING]);
    expect(await gotOut('document', { walls: true })).toEqual(['dns-prefetch']);
  });
});

/* ---------- The microphone ---------- */

/** A tone of 440 Hz, two seconds of it, as Chromium's fake microphone plays it, over and over. */
function tone(): string {
  const samples = Int16Array.from({ length: 96_000 }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / 48_000) * 12_000);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(48_000, 24);
  header.writeUInt32LE(96_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.byteLength, 40);
  const file = join(mkdtempSync(join(tmpdir(), 'chord-tone-')), 'tone.wav');
  writeFileSync(file, Buffer.concat([header, Buffer.from(samples.buffer)]));
  return file;
}

test.describe('the microphone', () => {
  let app: ElectronApplication;
  // On a Mac the file is silent (GitHub's macOS arm64 runner, read there; why isn't known). Chromium's own beep isn't, so it's the sound there.
  const mac = process.platform === 'darwin';
  test.beforeEach(async () => void (app = await launch(mac ? {} : { sound: tone() })));
  test.afterEach(() => app.close());
  const start = (folder = microphoneFolder(), window = 'w1') => app.evaluate((_electron, [f, w]) => (globalThis as unknown as { engine: EnginePageApi }).engine.start(f, w), [folder, window] as const);
  const done = () => app.evaluate(() => (globalThis as unknown as { engine: EnginePageApi }).engine.done());
  const cancel = () => app.evaluate(() => (globalThis as unknown as { engine: EnginePageApi }).engine.cancelTalk());
  const talk = () => app.evaluate(() => (globalThis as unknown as { engine: EnginePageApi }).engine.talk());
  const view = () => app.evaluate(() => (globalThis as unknown as { engine: EnginePageApi }).engine.microphone());
  const ask = (script: string) => app.evaluate((_electron, s) => (globalThis as unknown as { engine: EnginePageApi }).engine.ask(s), script);
  /** What it shows now, and why if it failed. */
  const sign = async () => {
    const { signs, kept } = await talk();
    return signs.at(-1) + (kept?.is === 'failed' ? `: ${kept.why}` : '');
  };
  /** Listening, with more than `seconds` of sound heard: not of its clock, which a busy computer's sound may be behind. What it showed and said instead is in the failure. */
  const listening = async (seconds = 0) => {
    const until = Date.now() + 15_000;
    for (;;) {
      const now = await talk();
      if (now.kept?.is === 'listening' && now.heard > seconds) return;
      if (Date.now() > until) throw new Error(`not listening: ${JSON.stringify(now)}`);
      await new Promise((done) => setTimeout(done, 50));
    }
  };

  test('what it hears is written down, the last of it too, and its view and process are gone once you’re done', async () => {
    expect(await start()).toBe(true);
    await listening(1);
    const process = await view();
    expect(process).toBeGreaterThan(0);
    await done();
    await expect.poll(sign).toBe('w1 off');
    const { signs, words, given } = await talk();
    expect(signs).toEqual(['w1 asking', 'w1 listening', 'w1 working', 'w1 off']);
    expect(words).toEqual(['piece1']);
    expect(given).toHaveLength(1);
    // The tone, at the engine's rate: Chromium's own noise removal and leveling leave its pitch.
    // A Mac's beep is short, with silence between: it has no pitch to count.
    if (!mac) {
      expect(given[0]!.hertz).toBeGreaterThan(400);
      expect(given[0]!.hertz).toBeLessThan(480);
    }
    expect(given[0]!.loudest).toBeGreaterThan(1000);
    expect(given[0]!.samples).toBeGreaterThan(16_000);
    expect(await view()).toBe(0);
    await expect.poll(() => alive(app, process)).toBe(false);
    // And again, with a view of its own each time.
    for (let i = 0; i < 5; i++) {
      expect(await start()).toBe(true);
      await listening();
      await cancel();
    }
    // A tenth of a second of that is the first sound itself.
    console.log(`[S21] from the press to the first tenth of a second of sound: ${(await talk()).opened.join(', ')} ms`);
    expect([await sign(), await view()]).toEqual(['w1 off', 0]);
  });

  test('its session reaches nothing, and allows sound alone, once, to that view', async () => {
    // A view that asks for nothing itself, so each of these is its first question.
    const idle = microphoneFolder({ 'capture.js': '' });
    const question = (constraints: string) => `navigator.mediaDevices.getUserMedia(${constraints}).then(() => 'allowed', (error) => error.name)`;
    const answers: Record<string, string[]> = {};
    for (const [what, scripts] of Object.entries({
      'sound, and again': [question('{ audio: true }'), question('{ audio: true }')],
      'the camera, then sound': [question('{ video: true }'), question('{ audio: true }')],
      'both': [question('{ audio: true, video: true }')],
      'the screen': ["navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => 'allowed', (error) => error.name)"],
      'where you are': ["new Promise((done) => navigator.geolocation.getCurrentPosition(() => done('allowed'), (error) => done('code ' + error.code)))"],
      'a request': ["fetch('https://example.test/', { mode: 'no-cors' }).then(() => 'allowed', (error) => error.name)"],
    })) {
      expect(await start(idle)).toBe(true);
      await expect.poll(view).toBeGreaterThan(0);
      answers[what] = [];
      for (const script of scripts) answers[what].push(await ask(script));
      await cancel();
    }
    expect(answers).toEqual({
      'sound, and again': ['allowed', 'NotAllowedError'],
      'the camera, then sound': ['NotAllowedError', 'NotAllowedError'],
      'both': ['NotAllowedError'],
      'the screen': ['NotAllowedError'],
      'where you are': ['code 1'],
      'a request': ['TypeError'],
    });
  });

  test('a microphone that stops without a word: what was heard is written down within seconds', async () => {
    // Its own count, held still from a second on: what a stopped device's does. The view's script is the real one.
    const script = readFileSync(join(appDir, 'out/main/dictation-microphone/capture.js'), 'utf8');
    const stopped = `{ const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia = async (c) => { const stream = await real(c); const [track] = stream.getAudioTracks(); const { deliveredFrames } = track.stats; if (!(deliveredFrames >= 0)) throw new Error('no count'); const from = performance.now(); let last = 0; Object.defineProperty(track, 'stats', { get() { if (performance.now() - from < 1000) last++; return { deliveredFrames: last }; } }); return stream; }; }\n`;
    const started = Date.now();
    expect(await start(microphoneFolder({ 'capture.js': stopped + script }))).toBe(true);
    await expect.poll(sign, { timeout: 10_000 }).toBe('w1 off');
    expect(Date.now() - started).toBeGreaterThan(2500);
    expect((await talk()).words).toEqual(['piece1']);
  });

  test('a view that crashes in the middle: what was heard is written down', async () => {
    await start();
    await listening(0.5);
    await app.evaluate(() => (globalThis as unknown as { engine: EnginePageApi }).engine.killMicrophone());
    await expect.poll(sign).toBe('w1 off');
    expect((await talk()).words).toEqual(['piece1']);
    expect(await view()).toBe(0);
  });
});

test('the microphone’s view with no content policy: its session alone still lets nothing out', async () => {
  const app = await launch({ policy: false });
  try {
    expect(await app.evaluate((_electron, f) => (globalThis as unknown as { engine: EnginePageApi }).engine.start(f), microphoneFolder({ 'capture.js': '' }))).toBe(true);
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { engine: EnginePageApi }).engine.microphone())).toBeGreaterThan(0);
    const ask = (script: string) => app.evaluate((_electron, s) => (globalThis as unknown as { engine: EnginePageApi }).engine.ask(s), script);
    expect(await ask("fetch('https://example.test/', { mode: 'no-cors' }).then(() => 'allowed', (error) => error.name)")).toBe('TypeError');
    // Its own file it may read, and no policy stopped it: the walls did.
    expect(await ask("fetch('/worklet.js').then((r) => r.status + ' ' + r.headers.get('content-security-policy'))")).toBe('200 null');
    expect(await ask("fetch('/another.js').then((r) => String(r.status), (error) => error.name)")).toBe('TypeError');
  } finally {
    await app.close();
  }
});

test('Chord’s own pages still may not use the microphone', async () => {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: mkdtempSync(join(tmpdir(), 'chord-e2e-')) };
  delete env['ELECTRON_RUN_AS_NODE'];
  env['CHORD_IMPORT_ROOT'] = join(env['CHORD_USER_DATA']!, 'no-browsers');
  const app = await watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run', '--use-fake-device-for-media-stream'], env, cwd: appDir }));
  try {
    await expect.poll(() => app.windows().some((page) => page.url().startsWith('chord://shell')), { timeout: 20_000 }).toBe(true);
    const said = await app.evaluate(async ({ webContents }) => {
      const shell = webContents.getAllWebContents().find((contents) => contents.getURL().startsWith('chord://shell'))!;
      return (await shell.executeJavaScript("navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'allowed', (error) => error.name)", true)) as string;
    });
    expect(said).toBe('NotAllowedError');
  } finally {
    await app.close();
  }
});

const share = process.env['CHORD_E2E_SHARE'];
const model = share ? join(share, 'speech-model') : '';
test.describe('with the real model', () => {
  test.skip(!model || !existsSync(join(model, 'encoder.data')), 'no speech model in CHORD_E2E_SHARE');
  test.describe.configure({ timeout: 2_400_000 });
  let app: ElectronApplication;
  test.beforeEach(async () => void (app = await launch()));
  test.afterEach(() => app.close());
  const write = (from: string, wavs: string[], options = {}) =>
    app.evaluate((_electron, [folder, at, files, o]) => (globalThis as unknown as { engine: EnginePageApi }).engine.write(folder, at, files, o), [engineFolder(), from, wavs, options] as const);

  test('it writes a recording down', async () => {
    const { wrote, problem, stopped } = await write(model, [join(share!, 'speech.wav')]);
    console.log('the real model:', JSON.stringify(wrote));
    expect([problem, stopped]).toEqual([null, true]);
    expect(wrote[0]!.words.length).toBeGreaterThan(10);
  });

  test('noise with nobody talking: the engine writes words, and there’s no speech in it; with no detector everything is speech', async () => {
    const noise = join(share!, 'noise.wav');
    test.skip(!existsSync(noise), 'no noise.wav in CHORD_E2E_SHARE (one the engine writes a word for)');
    const said = async (folder: string) =>
      (await app.evaluate((_electron, [f, at, files]) => (globalThis as unknown as { engine: EnginePageApi }).engine.write(f, at, files), [folder, model, [noise, join(share!, 'speech.wav')] as string[]] as const)).wrote.map(({ words, speech }) => [words, speech] as const);
    const [none, voice] = await said(engineFolder());
    expect([none![0] !== '', none![1], voice![0].length > 10, voice![1]]).toEqual([true, false, true, true]);
    // Broken: the same words, and all of them count.
    expect(await said(engineFolder({ 'speech.onnx': 'not a model' }))).toEqual([[none![0], true], voice]);
  });

  test('a file that’s been changed, with its size and time the same, is never loaded', async () => {
    const changed = mkdtempSync(join(tmpdir(), 'chord-changed-model-'));
    for (const name of readdirSync(model)) if (name !== 'encoder.onnx') symlinkSync(join(model, name), join(changed, name));
    const bytes = readFileSync(join(model, 'encoder.onnx'));
    bytes[20_000_000]! ^= 1;
    writeFileSync(join(changed, 'encoder.onnx'), bytes);
    const { atime, mtime } = statSync(join(model, 'encoder.onnx'));
    utimesSync(join(changed, 'encoder.onnx'), atime, mtime);
    const { wrote, problem } = await write(changed, [join(share!, 'speech.wav')]);
    expect([wrote[0]!.words, problem]).toEqual(['', 'cant']);
  });

  // By hand, when the features, the decoding, ONNX Runtime or the model changes: the words for each clip in `clips/`, in wrote.json.
  test('the test clips', async () => {
    const clips = join(share!, 'clips');
    test.skip(!existsSync(clips), 'no clips in CHORD_E2E_SHARE');
    const names = readdirSync(clips).filter((name) => name.endsWith('.wav')).sort();
    const { wrote, problem } = await write(model, names.map((name) => join(clips, name)), { seconds: 60 });
    writeFileSync(join(share!, 'wrote.json'), JSON.stringify(Object.fromEntries(names.map((name, i) => [name, wrote[i]]))));
    expect(problem).toBeNull();
  });
});

const liveModel = share ? join(share, 'speech-model-live') : '';
test.describe('with the real model that writes as you talk', () => {
  test.skip(!liveModel || !existsSync(join(liveModel, 'encoder.data')), 'no such model in CHORD_E2E_SHARE');
  test.describe.configure({ timeout: 2_400_000 });
  let app: ElectronApplication;
  test.beforeEach(async () => void (app = await launch()));
  test.afterEach(() => app.close());
  const write = (wavs: string[], options = {}) =>
    app.evaluate((_electron, [folder, at, files, o]) => (globalThis as unknown as { engine: EnginePageApi }).engine.write(folder, at, files, o), [engineFolder(), liveModel, wavs, { live: true, ...options }] as const);

  test('it writes a recording down, step by step, the same each time', async () => {
    const sound = join(share!, 'speech.wav');
    const { wrote, problem, stopped } = await write([sound, sound]);
    console.log('the live model:', JSON.stringify(wrote));
    expect([problem, stopped]).toEqual([null, true]);
    expect(wrote[0]!.words.length).toBeGreaterThan(10);
    expect(wrote[1]!.words).toBe(wrote[0]!.words);
  });

  test('the engine is gone in the middle: another goes on, and the words are the same', async () => {
    // Fifteen seconds at least, over and over: there's a step with five before it, which is all the model remembers.
    const once = readFileSync(join(share!, 'speech.wav'));
    const long = Buffer.concat([once, ...Array<Buffer>(Math.ceil((15 * 32_000) / (once.length - 44))).fill(once.subarray(44))]);
    long.writeUInt32LE(long.length - 8, 4);
    long.writeUInt32LE(long.length - 44, 40);
    const sound = test.info().outputPath('long.wav');
    writeFileSync(sound, long);
    const whole = (await write([sound])).wrote[0]!;
    expect(whole.times.length).toBeGreaterThan(12);
    const plain = (words: string) => words.toLowerCase().replace(/[^a-z ]/g, '');
    for (const diesBefore of [1, 3, 9]) {
      const { wrote, problem } = await write([sound], { diesBefore });
      console.log(`the live model, with another engine from step ${diesBefore}:`, JSON.stringify(wrote[0]));
      // From step 9 on a comma may be another: what was said longer ago than the model remembers still counts a little.
      expect([problem, plain(wrote[0]!.words)]).toEqual([null, plain(whole.words)]);
    }
  });

  // By hand, as above.
  test('the test clips', async () => {
    const clips = join(share!, 'clips');
    test.skip(!existsSync(clips), 'no clips in CHORD_E2E_SHARE');
    const names = readdirSync(clips).filter((name) => name.endsWith('.wav')).sort();
    const { wrote, problem } = await write(names.map((name) => join(clips, name)));
    writeFileSync(join(share!, 'wrote-live.json'), JSON.stringify(Object.fromEntries(names.map((name, i) => [name, wrote[i]]))));
    expect(problem).toBeNull();
  });
});
