/**
 * Electron with only the speech engine's page in it (S21): the real session, page and main's side of it, without the rest of
 * Chord, so a test can put its own scripts in the page. dictation-engine.spec.ts bundles this and drives it by `globalThis.engine`.
 * `plain` opens the same page in a session with no walls: what a probe does there is its control.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, MessageChannelMain, session, webContents, WebContentsView } from 'electron';
import { DictationEngine } from '../../../src/main/dictation/engine';
import { startEnginePage } from '../../../src/main/dictation/page';
import { readTokens, toWords } from '../../../src/main/dictation/words';
import { registerSchemes } from '../../../src/main/protocol';
import { Proxies } from '../../../src/main/proxy';

app.enableSandbox();
registerSchemes();
app.on('window-all-closed', () => undefined);
app.setPath('userData', process.env['CHORD_USER_DATA']!);

const proxies = new Proxies();
app.on('session-created', (ses) => proxies.created(ses));
app.on('web-contents-created', (_event, contents) => proxies.contentsCreated(contents));

const ORIGIN = 'chord://dictation-engine';
interface Open {
  said: unknown[];
  ended: number;
  pid: number;
  send(message: unknown): void;
  end(): void;
}
const pages: Open[] = [];
const enginePage = () => webContents.getAllWebContents().find((c) => c.getURL().startsWith(ORIGIN) || c.getURL() === '');

/** The page in a session with no walls, but for the two headers that make it what the real one is. */
function plain(folder: string): Open {
  const ses = session.fromPartition(`plain-${pages.length}`, { cache: false });
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(true));
  ses.setPermissionCheckHandler(() => true);
  ses.protocol.handle('chord', async ({ url }) => {
    const { host, pathname } = new URL(url);
    const headers = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' };
    if (host !== 'dictation-engine') return new Response('another page', { headers: { ...headers, 'x-other': '1', 'cross-origin-resource-policy': 'cross-origin' } });
    if (pathname === '/') return new Response('<!doctype html><title>x</title><script src="/start.js"></script>', { headers: { ...headers, 'content-type': 'text/html' } });
    const file = join(folder, pathname);
    return existsSync(file) ? new Response(new Uint8Array(await readFile(file)), { headers: { ...headers, 'content-type': 'text/javascript' } }) : new Response('not on the list', { headers });
  });
  const { port1, port2 } = new MessageChannelMain();
  const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, preload: join(folder, '../../preload/dictation-engine.cjs') } });
  view.webContents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { show: false } }));
  const open: Open = { said: [], ended: 0, pid: 0, send: (m) => port1.postMessage(m), end: () => view.webContents.close() };
  port1.on('message', ({ data }) => open.said.push(data));
  void view.webContents.loadURL(`${ORIGIN}/`).then(() => {
    view.webContents.postMessage('port', null, [port2]);
    port1.start();
  });
  return open;
}

const api = {
  open(folder: string, options: { walls: boolean; threads?: number; check?: boolean; model?: string }): number {
    if (!options.walls) return pages.push(plain(folder)) - 1;
    const open: Open = { said: [], ended: 0, pid: 0, send: () => undefined, end: () => undefined };
    const run = startEnginePage(
      { app: folder, model: options.model ?? null, threads: options.threads ?? 2, check: options.check ?? false, proxies },
      (message) => open.said.push(message),
      () => open.ended++,
    );
    open.send = (message) => run.send(message as never);
    open.end = () => run.end();
    return pages.push(open) - 1;
  },
  state: (id: number) => ({ said: pages[id]!.said, ended: pages[id]!.ended }),
  send: (id: number, message: unknown) => pages[id]!.send(message),
  end: (id: number) => pages[id]!.end(),
  /** The engine page's renderer, while there is one. */
  pid: () => enginePage()?.getOSProcessId() ?? 0,
  kill: () => enginePage()?.forcefullyCrashRenderer(),
  alive: (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
  /** The proxy in use for the engine's session, and what its pages' WebRTC may do. */
  async walls() {
    const contents = enginePage();
    return contents ? { proxy: await contents.session.resolveProxy('https://example.test/'), loopback: await contents.session.resolveProxy('http://127.0.0.1/'), webrtc: contents.getWebRTCIPHandlingPolicy(), spelling: contents.session.isSpellCheckerEnabled() } : null;
  },
  /** Chord's own proxy settings: every chord behind one, or none. */
  proxy(on: boolean) {
    proxies.start({
      proxyFor: () => (on ? { mode: 'server', server: { scheme: 'http', host: '127.0.0.1', port: 1, bypass: [] }, pac: null } : { mode: 'none', server: null, pac: null }),
      contents: () => webContents.getAllWebContents(),
    } as never);
    proxies.sync();
  },
  /** The whole engine with the real model: what it writes for each WAV at 16 kHz, in pieces of `seconds` at most, and how long each took. */
  async write(folder: string, model: string, wavs: string[], { threads = 3, seconds = 10 } = {}) {
    const tokens = readTokens(await readFile(join(model, 'tokens.txt'), 'utf8'));
    const engine = new DictationEngine({
      start: (said, ended) => startEnginePage({ app: folder, model, threads, proxies }, said, ended),
      lowMemory: () => false,
      words: (said) => toWords(said, tokens),
    });
    const wrote: { words: string; times: number[] }[] = [];
    let problem: string | null = null;
    for (const [session, wav] of wavs.entries()) {
      const file = await readFile(wav);
      const sound = file.subarray(file.indexOf('data') + 8);
      const samples = new Int16Array(sound.buffer.slice(sound.byteOffset, sound.byteOffset + (sound.length & ~1)));
      const size = seconds * 16_000;
      const words: string[] = [];
      const times: number[] = [];
      for (let i = 0; i * size < samples.length && !problem; i++) {
        const from = performance.now();
        await engine.write({ session, piece: i, samples: samples.slice(i * size, (i + 1) * size) }).then(
          (text) => words.push(text),
          (error: unknown) => (problem = String((error as { problem?: string }).problem)),
        );
        times.push(Math.round(performance.now() - from));
      }
      wrote.push({ words: words.join(' '), times });
    }
    return { wrote, problem, stopped: await engine.stop() };
  },
};
(globalThis as unknown as { engine: typeof api }).engine = api;
export type EnginePageApi = typeof api;
