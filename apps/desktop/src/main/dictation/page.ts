/**
 * The speech engine's page (S21; plan.md: *The engine page*): a sandboxed page of its own, never shown, whose worker has
 * ONNX Runtime and the model. This makes it, with its walls, and is how main starts and ends one (`EngineDeps.start`).
 *
 * Its walls, each tried alone and together (webassembly.md, dictation-engine.spec.ts):
 * - a session of its own, in memory: no permission, no device, no download, no spelling, cleared at each close;
 * - no network: every request outside a fixed list cancelled, a proxy that isn't there, WebRTC kept to that proxy;
 * - a fixed list of files, by whole name, and a content policy on every one of them;
 * - nowhere to go: no navigation, no frame, no window;
 * - a worker, which has no document: a `dns-prefetch` link gets past all of the above, and a name can carry words.
 *
 * It has one port, and nothing of Chord's IPC. What it says there is checked in engine.ts and words.ts.
 */
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { SPEECH_MODEL, SPEECH_TOKENS } from '@chord/core/speech-model';
import { MessageChannelMain, session, WebContentsView, type Session } from 'electron';
import { seal, type Proxies } from '../proxy';
import { CHORD_SCHEME } from '../urls';
import type { EngineRun } from './engine';

export const ENGINE_ORIGIN = `${CHORD_SCHEME}://dictation-engine`;

const PAGE = '<!doctype html><title>Chord Dictation</title><script src="/start.js"></script>';

/** The engine's own files, in the app (dictation/build.ts makes them), and what each is. */
export const ENGINE_FILES: Readonly<Record<string, string>> = {
  'start.js': 'text/javascript',
  'engine.js': 'text/javascript',
  'ort-wasm-simd-threaded.mjs': 'text/javascript',
  'ort-wasm-simd-threaded.wasm': 'application/wasm',
  'check.onnx': 'application/octet-stream',
};

export const ENGINE_POLICY = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** On every answer, so the workers have them too. Threads need the page to be cross-origin isolated; no other page of Chord's is. */
const HEADERS = {
  'content-security-policy': ENGINE_POLICY,
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
};

export interface EnginePageOptions {
  /** The folder with ENGINE_FILES. */
  app: string;
  /** The folder with the model's files; null for the check, which needs none. */
  model: string | null;
  threads: number;
  /** Only whether it starts, with a model of a few hundred bytes (the packaged builds' check). */
  check?: boolean;
  proxies: Proxies;
}

/** What the page may ask for, by whole address, and how each is answered. */
function answers({ app, model }: EnginePageOptions): Map<string, () => Promise<Response>> {
  const answer = (body: ConstructorParameters<typeof Response>[0], type: string, size: number) => new Response(body, { headers: { ...HEADERS, 'content-type': type, 'content-length': String(size) } });
  const list = new Map([[`${ENGINE_ORIGIN}/`, () => Promise.resolve(answer(PAGE, 'text/html', PAGE.length))]]);
  for (const [name, type] of Object.entries(ENGINE_FILES)) {
    // Read whole, so Electron checks them against the app's archive.
    list.set(`${ENGINE_ORIGIN}/${name}`, () => readFile(join(app, name)).then((file) => answer(new Uint8Array(file), type, file.length)));
  }
  if (model === null) return list;
  for (const { name, size } of SPEECH_MODEL) {
    // Main reads the list of words itself.
    if (name === SPEECH_TOKENS) continue;
    const path = join(model, name);
    list.set(`${ENGINE_ORIGIN}/${name}`, async () => {
      if ((await stat(path)).size !== size) return new Response(null, { status: 404, headers: HEADERS });
      return answer(Readable.toWeb(createReadStream(path, { highWaterMark: 1024 * 1024 })) as ReadableStream<Uint8Array<ArrayBuffer>>, 'application/octet-stream', size);
    });
  }
  return list;
}

/** The session's walls. One session for every engine, so what it may ask for is set each time. */
let walled: Session | null = null;
let allowed = new Map<string, () => Promise<Response>>();

async function engineSession(options: EnginePageOptions): Promise<Session> {
  if (!walled) {
    const ses = options.proxies.exempt(() => session.fromPartition('chord-dictation-engine', { cache: false }));
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.setSpellCheckerEnabled(false);
    ses.on('will-download', (event) => event.preventDefault());
    ses.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !allowed.has(url) }));
    ses.protocol.handle(CHORD_SCHEME, ({ url }) => {
      const answer = allowed.get(url);
      return answer ? answer().catch(() => new Response(null, { status: 404, headers: HEADERS })) : new Response(null, { status: 404, headers: HEADERS });
    });
    walled = ses;
  }
  allowed = answers(options);
  // Again each time: cheap, and nothing opens before the session itself says so.
  await seal(walled);
  return walled;
}

/**
 * Starts one. Everything its worker says goes to `said`, unchecked. `ended` is called once, when its process is gone,
 * whether it was told to end, crashed, or closed its port (which a worker does when something it didn't catch goes wrong).
 */
export function startEnginePage(options: EnginePageOptions, said: (message: unknown) => void, ended: () => void): EngineRun {
  const { port1: port, port2: theirs } = new MessageChannelMain();
  let view: WebContentsView | null = null;
  let ending = false;
  let over = false;

  const gone = () => {
    if (over) return;
    over = true;
    port.close();
    const ses = view?.webContents.session;
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
    if (ses) void ses.clearStorageData().catch(() => undefined).finally(ended);
    else ended();
  };
  const end = () => {
    if (ending) return;
    ending = true;
    // Closing a page doesn't promise that its process ends, and the next one waits for that. `render-process-gone` follows.
    if (view && !view.webContents.isDestroyed() && view.webContents.getOSProcessId() > 0) view.webContents.forcefullyCrashRenderer();
    else if (view) gone();
  };
  port.on('message', ({ data }) => {
    if (!ending) said(data);
  });
  port.on('close', end);

  const open = async () => {
    const ses = await engineSession(options);
    if (ending) return gone();
    view = new WebContentsView({
      webPreferences: {
        session: ses,
        preload: join(options.app, '../../preload/dictation-engine.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        spellcheck: false,
        // It's always hidden, and someone is waiting for its words.
        backgroundThrottling: false,
      },
    });
    const contents = view.webContents;
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-frame-navigate', (event) => event.preventDefault());
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('render-process-gone', gone);
    contents.on('destroyed', gone);
    await contents.loadURL(`${ENGINE_ORIGIN}/`);
    if (ending || over) return;
    contents.postMessage('port', null, [theirs]);
    port.start();
    port.postMessage({ threads: options.threads, check: options.check ?? false });
  };
  open().catch(() => {
    if (view) end();
    else {
      ending = true;
      gone();
    }
  });

  return { send: (piece) => port.postMessage(piece), end };
}
