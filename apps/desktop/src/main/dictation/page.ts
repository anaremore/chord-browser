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
import { SPEECH_TOKENS } from '@chord/core/speech-model';
import type { SpeechModel } from '@chord/core/speech-models';
import { MessageChannelMain, webContents, WebContentsView, type Session, type WebContents } from 'electron';
import type { Proxies } from '../proxy';
import { CHORD_SCHEME } from '../urls';
import type { EngineRun } from './engine';
import { answer, headersWith, WALLED_PREFERENCES, WalledSession, wallIn, type Answers } from './walls';

export const ENGINE_ORIGIN = `${CHORD_SCHEME}://dictation-engine`;

const PAGE = '<!doctype html><title>Chord Dictation</title><script src="/start.js"></script>';

/** The engine's own files, in the app (dictation/build.ts makes them), and what each is. */
export const ENGINE_FILES: Readonly<Record<string, string>> = {
  'start.js': 'text/javascript',
  'engine.js': 'text/javascript',
  'ort-wasm-simd-threaded.mjs': 'text/javascript',
  'ort-wasm-simd-threaded.wasm': 'application/wasm',
  'speech.onnx': 'application/octet-stream',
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

/** Threads need the page to be cross-origin isolated; no other page of Chord's is. */
const HEADERS = headersWith(ENGINE_POLICY, { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' });

export interface EnginePageOptions {
  /** The folder with ENGINE_FILES. */
  app: string;
  /** The model, and the folder with its files; null for the check, which needs none. */
  model: { pinned: SpeechModel; folder: string } | null;
  threads: number;
  /** Only whether it starts, with a model of a few hundred bytes (the packaged builds' check). */
  check?: boolean;
  proxies: Proxies;
}

function answers({ app, model }: EnginePageOptions): Answers {
  const list: Answers = new Map([[`${ENGINE_ORIGIN}/`, () => Promise.resolve(answer(HEADERS, PAGE, 'text/html', PAGE.length))]]);
  for (const [name, type] of Object.entries(ENGINE_FILES)) {
    // Read whole, so Electron checks them against the app's archive.
    list.set(`${ENGINE_ORIGIN}/${name}`, () => readFile(join(app, name)).then((file) => answer(HEADERS, new Uint8Array(file), type, file.length)));
  }
  if (model === null) return list;
  for (const { name, size } of model.pinned.files) {
    // Main reads the list of words itself.
    if (name === SPEECH_TOKENS) continue;
    const path = join(model.folder, name);
    list.set(`${ENGINE_ORIGIN}/${name}`, async () => {
      if ((await stat(path)).size !== size) return new Response(null, { status: 404, headers: HEADERS });
      return answer(HEADERS, Readable.toWeb(createReadStream(path, { highWaterMark: 1024 * 1024 })) as ReadableStream<Uint8Array<ArrayBuffer>>, 'application/octet-stream', size);
    });
  }
  return list;
}

/** One for every engine: there's one at a time. */
const walled = new WalledSession('chord-dictation-engine');

/**
 * Ends the page's own process, with a kill and never a crash: a crash can leave a copy of the memory on disk where the system keeps
 * them, and your voice is in it. False when it has none (it never loaded), or shares one: then closing it has to do.
 */
function endProcess(contents: WebContents): boolean {
  if (contents.isDestroyed()) return false;
  const pid = contents.getOSProcessId();
  // Its session is its own, so nothing shares it; but a kill is final, so it's looked at.
  const shared = webContents.getAllWebContents().some((other) => other !== contents && !other.isDestroyed() && other.getOSProcessId() === pid);
  if (pid <= 0 || pid === process.pid || shared) return false;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Gone already: Electron is about to say so.
  }
  return true;
}

/**
 * Starts one. Everything its worker says goes to `said`, unchecked. `ended` is called once, when its process is gone,
 * whether it was told to end, crashed, or closed its port (which a worker does when something it didn't catch goes wrong).
 */
export function startEnginePage(options: EnginePageOptions, said: (message: unknown) => void, ended: () => void): EngineRun {
  const { port1: port, port2: theirs } = new MessageChannelMain();
  /**
   * Its page and session, kept from when they're made: a view whose page is destroyed has none (view-page.ts). And the view, which
   * nothing else holds: let go of, it's collected, and its page goes with it.
   */
  let page: { view: WebContentsView; contents: WebContents; ses: Session } | null = null;
  let ending = false;
  let over = false;

  const gone = () => {
    if (over) return;
    over = true;
    port.close();
    if (!page) return ended();
    if (!page.contents.isDestroyed()) page.contents.close();
    void page.ses.clearStorageData().catch(() => undefined).finally(ended);
  };
  /** Its process now, whichever it has: closing a page doesn't promise that it ends, and the next one waits for that. `render-process-gone` follows. */
  const close = () => {
    ending = true;
    // Over: its process is gone, and its number may be another program's by now.
    if (!over && !(page && endProcess(page.contents))) gone();
  };
  const end = () => {
    if (ending || over) return;
    ending = true;
    // No page yet: `open` sees that it's ending.
    if (page) close();
  };
  port.on('message', ({ data }) => {
    if (!ending) said(data);
  });
  port.on('close', end);

  const open = async () => {
    const ses = await walled.ready(options.proxies, answers(options));
    if (ending) return gone();
    const view = new WebContentsView({
      webPreferences: { ...WALLED_PREFERENCES, session: ses, preload: join(options.app, '../../preload/dictation-port.cjs') },
    });
    const contents = view.webContents;
    page = { view, contents, ses };
    wallIn(contents);
    contents.on('render-process-gone', gone);
    contents.on('destroyed', gone);
    await contents.loadURL(`${ENGINE_ORIGIN}/`);
    // Told to end while it loaded: the kill may have hit the process it was leaving for this one, and then nobody says it's gone.
    if (ending || over) return close();
    contents.postMessage('port', null, [theirs]);
    port.start();
    port.postMessage({ threads: options.threads, check: options.check ?? false, model: options.model?.pinned.id ?? '' });
  };
  open().catch(close);

  return { send: (piece) => port.postMessage(piece), forget: () => port.postMessage({ forget: true }), end };
}
