/**
 * Electron with only dictation's own pages in it (S21), the speech engine's and the microphone's: the real sessions, pages and main's
 * side of them, without the rest of Chord, so a test can put its own scripts in the page. dictation-engine.spec.ts bundles this and drives it by `globalThis.engine`.
 * `plain` opens the same page in a session with no walls: what a probe does there is its control.
 */
import type { DictationSign } from '@chord/core';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NEMOTRON, PARAKEET } from '@chord/core/speech-models';
import { app, MessageChannelMain, session, webContents, WebContentsView } from 'electron';
import { DictationEngine } from '../../../src/main/dictation/engine';
import { openMicrophone } from '../../../src/main/dictation/microphone';
import { startEnginePage } from '../../../src/main/dictation/page';
import { Dictation } from '../../../src/main/dictation/session';
import { readTokens, toWords } from '../../../src/main/dictation/words';
import { stepCame, stepSound } from '../../../src/main/dictation/steps';
import { registerSchemes } from '../../../src/main/schemes';
import { Proxies } from '../../../src/main/proxy';

app.enableSandbox();
registerSchemes();
app.on('window-all-closed', () => undefined);
app.setPath('userData', process.env['CHORD_USER_DATA']!);

const proxies = new Proxies();
app.on('session-created', (ses) => proxies.created(ses));
/** What dictation's pages say on their consoles: for a test that fails. */
const consoles: string[] = [];
app.on('web-contents-created', (_event, contents) => {
  proxies.contentsCreated(contents);
  contents.on('console-message', ({ message }) => void consoles.push(message));
});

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
    consoles.push(`asked ${url}`);
    const headers = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' };
    if (host !== 'dictation-engine') return new Response('another page', { headers: { ...headers, 'x-other': '1', 'cross-origin-resource-policy': 'cross-origin' } });
    if (pathname === '/') return new Response('<!doctype html><title>x</title><script src="/start.js"></script>', { headers: { ...headers, 'content-type': 'text/html' } });
    const file = join(folder, pathname);
    return existsSync(file) ? new Response(new Uint8Array(await readFile(file)), { headers: { ...headers, 'content-type': 'text/javascript' } }) : new Response('not on the list', { headers });
  });
  const t0 = Date.now();
  const log = (what: string) => void consoles.push(`${Date.now() - t0} ${what}`);
  const { port1, port2 } = new MessageChannelMain();
  const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, preload: join(folder, '../../preload/dictation-port.cjs') } });
  view.webContents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { show: false } }));
  const open: Open = { said: [], ended: 0, pid: 0, send: (m) => port1.postMessage(m), end: () => view.webContents.close() };
  port1.on('message', ({ data }) => open.said.push(data));
  for (const e of ['did-start-loading', 'did-start-navigation', 'did-navigate', 'dom-ready', 'did-finish-load', 'did-fail-load', 'did-stop-loading', 'render-process-gone', 'unresponsive', 'destroyed'] as const) view.webContents.on(e as 'dom-ready', () => log(e));
  port1.on('close', () => log('port closed'));
  log('load');
  void view.webContents.loadURL(`${ORIGIN}/`).then(() => {
    log('port sent');
    view.webContents.postMessage('port', null, [port2]);
    port1.start();
  });
  return open;
}

/** Dictation with the real microphone's view, and a writer that only looks at what it's given. */
/** `heard`: seconds of sound that came from the view in this dictation. The clock it shows may be ahead of that on a busy computer (session.ts). */
const talk = { signs: [] as string[], words: [] as string[], given: [] as { samples: number; hertz: number; loudest: number }[], kept: null as DictationSign | null, pressed: 0, opened: [] as number[], heard: 0 };
let dictation: Dictation | null = null;
const microphonePage = () => webContents.getAllWebContents().find((contents) => contents.getURL() === 'chord://dictation/');

const api = {
  /** Starts one in a window, with the view's scripts from `folder`. */
  start(folder: string, window = 'w1') {
    dictation ??= Dictation.make({
      may: () => true,
      capture: (heard) =>
        openMicrophone(
          { app: folder, proxies, allows: () => Promise.resolve(true) },
          {
            ...heard,
            samples: (data) => {
              if (data instanceof Int16Array) {
                talk.heard += data.length / 16_000;
                // The first sound.
                if (talk.pressed) {
                  talk.opened.push(Math.round(performance.now() - talk.pressed));
                  talk.pressed = 0;
                }
              }
              heard.samples(data);
            },
          },
        ),
      writer: () => ({
        takes: 'pieces',
        ready: true,
        warm: () => undefined,
        finish: () => undefined,
        cancel: () => undefined,
        write: ({ samples }) => {
          let crossings = 0;
          let loudest = 0;
          for (let i = 1; i < samples.length; i++) {
            if (samples[i - 1]! < 0 !== samples[i]! < 0) crossings++;
            loudest = Math.max(loudest, Math.abs(samples[i]!));
          }
          talk.given.push({ samples: samples.length, hertz: Math.round((crossings / 2) * (16_000 / samples.length)), loudest });
          return Promise.resolve({ text: `piece${talk.given.length}`, speech: true, took: 0 });
        },
      }),
      show: (place, sign) => {
        if (sign.is === 'asking') [talk.pressed, talk.heard] = [performance.now(), 0];
        talk.kept = sign;
        if (talk.signs.at(-1) !== `${place.window} ${sign.is}`) talk.signs.push(`${place.window} ${sign.is}`);
      },
      put: (_place, text) => void talk.words.push(text),
      coming: () => false,
      takeBack: () => undefined,
      keep: () => undefined,
      lost: () => undefined,
      rested: () => undefined,
      tidies: () => false,
      saysSlow: () => true,
    }, { packaged: false })!;
    return dictation.start({ window, chat: 'c1' }) === 'started';
  },
  done: (window = 'w1') => dictation!.done(window),
  cancelTalk: (window = 'w1') => dictation!.cancel(window),
  talk: () => ({ ...talk, consoles }),
  /** The microphone's view, while there is one: its process. */
  microphone: () => microphonePage()?.getOSProcessId() ?? 0,
  killMicrophone: () => microphonePage()?.forcefullyCrashRenderer(),
  /** What the microphone's page is told when it asks for something. */
  ask: (script: string) => microphonePage()!.executeJavaScript(script, true) as Promise<string>,
  open(folder: string, options: { walls: boolean; threads?: number; check?: boolean; model?: string }): number {
    if (!options.walls) return pages.push(plain(folder)) - 1;
    const open: Open = { said: [], ended: 0, pid: 0, send: () => undefined, end: () => undefined };
    const run = startEnginePage(
      { app: folder, model: options.model ? { pinned: PARAKEET, folder: options.model } : null, threads: options.threads ?? 2, check: options.check ?? false, proxies },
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
  async write(folder: string, model: string, wavs: string[], { threads = 3, seconds = 10, live = false, diesBefore = 0 } = {}) {
    const pinned = live ? NEMOTRON : PARAKEET;
    const tokens = readTokens(await readFile(join(model, 'tokens.txt'), 'utf8'));
    const engine = new DictationEngine({
      start: (said, ended) => startEnginePage({ app: folder, model: { pinned, folder: model }, threads, proxies }, said, ended),
      lowMemory: () => false,
      cant: () => undefined,
      words: (said) => toWords(said, tokens),
    });
    const wrote: { words: string; speech: boolean; times: number[] }[] = [];
    let problem: string | null = null;
    for (const [session, wav] of wavs.entries()) {
      const file = await readFile(wav);
      const sound = file.subarray(file.indexOf('data') + 8);
      const samples = new Int16Array(sound.buffer.slice(sound.byteOffset, sound.byteOffset + (sound.length & ~1)));
      if (live) {
        const copy = (from: number, to: number) => samples.slice(from, to);
        engine.warm(session);
        let text = '';
        let heard = false;
        const took: number[] = [];
        for (let n = 0; stepCame(n, samples.length, true) && !problem; n++) {
          // Another engine goes on from here.
          if (n > 0 && n === diesBefore) enginePage()!.forcefullyCrashRenderer();
          const from = performance.now();
          await engine.write({ session, piece: n, ...stepSound(n, samples.length, copy) }).then(
            (written) => void ((text += written.text), (heard ||= written.speech)),
            (error: unknown) => (problem = String((error as { problem?: string }).problem)),
          );
          took.push(Math.round(performance.now() - from));
        }
        engine.finish(session);
        wrote.push({ words: text.trim(), speech: heard, times: took });
        continue;
      }
      const size = seconds * 16_000;
      const words: string[] = [];
      let speech = false;
      const times: number[] = [];
      for (let i = 0; i * size < samples.length && !problem; i++) {
        const from = performance.now();
        await engine.write({ session, piece: i, samples: samples.slice(i * size, (i + 1) * size) }).then(
          (written) => void (words.push(written.text), (speech ||= written.speech)),
          (error: unknown) => (problem = String((error as { problem?: string }).problem)),
        );
        times.push(Math.round(performance.now() - from));
      }
      wrote.push({ words: words.join(' '), speech, times });
    }
    return { wrote, problem, stopped: await engine.stop() };
  },
};
(globalThis as unknown as { engine: typeof api }).engine = api;
export type EnginePageApi = typeof api;

// The spike: the page opened the moment the app is ready.
const atReady = process.env['CHORD_AT_READY'];
if (atReady) app.prependOnceListener('ready', () => void api.open(atReady, { walls: false }));
