/**
 * The speech engine's page (S21, main/dictation/page.ts), by its source: what keeps its walls its own, and what goes in the app.
 * That they hold is dictation-engine.spec.ts's.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DICTATION_RELEASED } from '@chord/core';
import { SPEECH_BLANK, SPEECH_MODEL, SPEECH_MODEL_PART, SPEECH_TOKENS } from '@chord/core/speech-model';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { engineFiles, microphoneFiles } from '../../src/main/dictation/build';
import { code } from './source-code';

vi.mock('electron', () => ({}));
const { ENGINE_FILES, ENGINE_POLICY } = await import('../../src/main/dictation/page');
const { MICROPHONE_FILES } = await import('../../src/main/dictation/microphone');

const src = resolve(import.meta.dirname, '../../src');
const main = readdirSync(join(src, 'main'), { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts'))
  .map((name) => ({ name: name.replaceAll('\\', '/'), text: code(readFileSync(join(src, 'main', name), 'utf8')) }));
const having = (...words: string[]) => main.filter(({ text }) => words.some((word) => text.includes(word))).map(({ name }) => name).sort();
const times = (text: string, word: string) => text.split(word).length - 1;

describe('the engine page’s session', () => {
  it('is made in one place, outside Chord’s proxies, and sealed before anything opens in it', () => {
    expect(having('chord-dictation-engine')).toEqual(['dictation/page.ts']);
    expect(having('chord-dictation-microphone')).toEqual(['dictation/microphone.ts']);
    expect(having('proxies.exempt')).toEqual(['dictation/walls.ts']);
    expect(having('{ seal, ', 'function seal')).toEqual(['dictation/walls.ts', 'proxy.ts']);
    expect(having('new WalledSession')).toEqual(['dictation/microphone.ts', 'dictation/page.ts']);
    expect(times(main.find(({ name }) => name === 'dictation/walls.ts')!.text, 'fromPartition')).toBe(1);
    for (const name of ['dictation/page.ts', 'dictation/microphone.ts']) {
      const page = main.find((file) => file.name === name)!.text;
      expect(page.indexOf('await walled.ready'), name).toBeGreaterThan(0);
      expect(page.indexOf('await walled.ready'), name).toBeLessThan(page.indexOf('new WebContentsView'));
      expect(times(page, 'new WebContentsView'), name).toBe(1);
      expect(page.indexOf('wallIn(contents)'), name).toBeGreaterThan(page.indexOf('new WebContentsView'));
      expect(page.indexOf('wallIn(contents)'), name).toBeLessThan(page.indexOf('loadURL'));
    }
  });

  it('is the only one with compiled code and isolation', () => {
    expect(having('wasm-unsafe-eval')).toEqual(['dictation/page.ts']);
    expect(having('cross-origin-opener-policy')).toEqual(['dictation/page.ts']);
    // #939: main's own empty page for a frame of a page it's closing says COEP too, so it embeds under a parent that
    // requires it (an empty document: no script, nothing isolated by it).
    expect(having('cross-origin-embedder-policy')).toEqual(['control/sends.ts', 'dictation/page.ts']);
    expect(ENGINE_POLICY.split('; ')).toEqual(["default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]);
  });
});

describe('the gate', () => {
  it('a dictation is made in one place, which looks at the release switch; the engine’s page only by that and the builds’ check', () => {
    // Its constructor is private, so `Dictation.make` is the one way, whatever it's called by.
    expect(main.find(({ name }) => name === 'dictation/session.ts')!.text).toContain('private constructor(');
    expect(having('extends Dictation')).toEqual([]);
    expect(having('new Dictation(')).toEqual(['dictation/session.ts']);
    // Chord's own start looks too, so a build without it loads nothing of it.
    expect(having('dictationBuilt')).toEqual(['dictation/session.ts', 'index.ts']);
    // The engine and the microphone are behind the session, in the one file that makes it.
    expect(having('startEnginePage(')).toEqual(['dictation/check-main.ts', 'dictation/page.ts', 'dictation/service.ts']);
    expect(having('new DictationEngine(')).toEqual(['dictation/service.ts']);
    expect(having('openMicrophone(')).toEqual(['dictation/microphone.ts', 'dictation/service.ts']);
    expect(having('Dictation.make(')).toEqual(['dictation/service.ts']);
  });
});

describe('what macOS says when it asks', () => {
  it('speaks of dictating messages once dictation is released, and not before', () => {
    const config = readFileSync(resolve(src, '../electron-builder.config.ts'), 'utf8');
    const sites = 'Sites you allow can use your microphone, for calls and voice notes.';
    expect(config).toContain(`NSMicrophoneUsageDescription: '${sites}${DICTATION_RELEASED ? ' So can you, to dictate messages.' : ''}'`);
  });
});

describe('what’s in the page', () => {
  it('its document has one script, which only starts the worker and passes the port on', () => {
    expect(times(main.find(({ name }) => name === 'dictation/page.ts')!.text, '<script')).toBe(1);
    const start = code(readFileSync(join(src, 'renderer/dictation-engine/start.ts'), 'utf8'));
    expect(start).not.toMatch(/\bimport\b|document|fetch|onnx/);
    expect(times(start, 'new Worker')).toBe(1);
  });

  let files: Map<string, string | Uint8Array>;
  beforeAll(async () => void (files = await engineFiles(join(src, 'renderer/dictation-engine'))), 60_000);

  it('the app has exactly the files it may ask for', () => {
    expect([...files.keys()].sort()).toEqual(Object.keys(ENGINE_FILES).sort());
  });

  it('the same for the microphone’s view, which has no request in it but its own script’s', async () => {
    const made = await microphoneFiles(join(src, 'renderer/dictation-microphone'));
    expect([...made.keys()].sort()).toEqual([...MICROPHONE_FILES].sort());
    for (const script of made.values()) expect(script).not.toMatch(/fetch|XMLHttp|WebSocket|RTC/);
  });

  it('the worklet: every sample once and in order, a tenth of a second at a time; done, 150 ms more, then the rest', async () => {
    type Worklet = { port: { onmessage: (() => void) | null; postMessage: (message: Int16Array | string) => void }; process(inputs: Float32Array[][]): boolean };
    const said: (Int16Array | string)[] = [];
    let Samples!: new () => Worklet;
    const script = (await microphoneFiles(join(src, 'renderer/dictation-microphone'))).get('worklet.js') as string;
    class AudioWorkletProcessor {
      port = { onmessage: null, postMessage: (message: Int16Array | string) => void said.push(message) };
    }
    new Function('registerProcessor', 'AudioWorkletProcessor', script)((_name: string, made: typeof Samples) => (Samples = made), AudioWorkletProcessor);
    const worklet = new Samples();
    let next = 0;
    const block = () => worklet.process([[Float32Array.from({ length: 128 }, () => (next++ % 30_000) / 32767 + 1e-5)]]);
    for (let i = 0; i < 100; i++) expect(block()).toBe(true);
    expect(said.map((message) => message.length)).toEqual(Array<number>(8).fill(1600));
    // Done, twice: it ends once. No sound for a moment: the time passes.
    worklet.port.onmessage!();
    expect(worklet.process([[]])).toBe(true);
    worklet.port.onmessage!();
    let more = 1;
    while (block()) more++;
    expect(more + 1).toBe(Math.ceil(2400 / 128));
    expect(said.at(-1)).toBe('finished');
    // Still called, with sound: it says no more.
    const count = said.length;
    expect(worklet.process([[new Float32Array(128).fill(0.5)]])).toBe(false);
    expect(said).toHaveLength(count);
    const heard = said.slice(0, -1) as Int16Array[];
    expect(heard.flatMap((samples) => [...samples])).toEqual(Array.from({ length: next }, (_, i) => i % 30_000));
    expect(heard.slice(0, -1).every((samples) => samples.length === 1600)).toBe(true);
    // Louder than there is: kept in range.
    const loud = new Samples();
    for (let i = 0; i < 13; i++) loud.process([[new Float32Array(128).fill(i % 2 ? 2 : -2)]]);
    expect(new Set(said.at(-1) as Int16Array)).toEqual(new Set([32767, -32767]));
  });

  it('ONNX Runtime’s CPU build alone, its two files as published', () => {
    const engine = files.get('engine.js') as string;
    for (const build of ['jsep.wasm', 'asyncify.wasm', 'jspi.wasm']) expect(engine).not.toContain(build);
    // Far under the build with its own glue inside, which would run this script again in each thread.
    expect(engine.length).toBeLessThan(120_000);
    expect(files.get('ort-wasm-simd-threaded.wasm')!.length).toBeLessThan(15_000_000);
  });
});

describe('a microphone that stops without a word (capture.ts)', () => {
  /** The built script, with a track whose count of delivered frames is ours. What it says, and when, in ms. */
  async function listen(delivered: (ms: number) => number | undefined, track: object = {}) {
    vi.useFakeTimers();
    const script = (await microphoneFiles(join(src, 'renderer/dictation-microphone'))).get('capture.js') as string;
    const started = performance.now();
    const said: [unknown, number][] = [];
    const port = { postMessage: (message: unknown) => void said.push([message, performance.now() - started]), onmessage: null };
    const theTrack = { label: 'Default - Yeti Nano', muted: false, readyState: 'live', ...track, get stats() { const frames = delivered(performance.now() - started); return frames === undefined ? undefined : { deliveredFrames: frames }; } };
    let begin!: (event: object) => void;
    const context = vi.fn(function () { return { audioWorklet: { addModule: () => Promise.resolve() }, createMediaStreamSource: () => ({ connect: () => undefined }) }; });
    new Function('window', 'navigator', 'AudioContext', 'AudioWorkletNode', script)(
      { addEventListener: (_name: string, listener: typeof begin) => (begin = listener) },
      { mediaDevices: { getUserMedia: () => Promise.resolve({ getAudioTracks: () => [theTrack] }) } },
      context,
      function () { return { port: {} }; },
    );
    begin({ ports: [port] });
    await vi.advanceTimersByTimeAsync(20_000);
    const timers = vi.getTimerCount();
    vi.useRealTimers();
    return { said, timers, context };
  }

  it.each<[string, (ms: number) => number | undefined, number | null]>([
    ['it goes on', (ms) => ms, null],
    ['nothing ever comes: five seconds, for a headset that’s switching, or a busy computer', () => 0, 5000],
    ['it comes late, and goes on', (ms) => Math.max(0, ms - 4500), null],
    ['it stops after three seconds: five more', (ms) => Math.min(ms, 3000), 8000],
    ['it’s late by four seconds in the middle, and goes on', (ms) => (ms < 3000 ? ms : Math.max(3000, ms - 4000)), null],
    ['a browser that doesn’t count: never', () => undefined, null],
  ])('%s', async (_what, delivered, gone) => {
    const { said, timers } = await listen(delivered);
    expect(said.map(([message]) => message)).toEqual([{ named: 'Default - Yeti Nano' }, 'open', ...(gone === null ? [] : ['gone'])]);
    if (gone !== null) {
      expect(said[2]![1]).toBeGreaterThanOrEqual(gone);
      expect(said[2]![1]).toBeLessThanOrEqual(gone + 250);
      expect(timers).toBe(0);
    }
  });

  it('muted or unplugged before it starts: gone at once. And no speakers are opened', async () => {
    for (const track of [{ muted: true }, { readyState: 'ended' }]) {
      const { said, context } = await listen((ms) => ms, track);
      expect(said.slice(1)).toEqual([['open', 0], ['gone', 0]]);
      expect(context.mock.calls).toEqual([[{ sampleRate: 16_000, sinkId: { type: 'none' } }]]);
    }
  });
});

it('the speech detector is the published one (Silero VAD v6.0, at fba061dc), with its license beside it', () => {
  const file = readFileSync(join(src, 'renderer/dictation-engine/speech.onnx'));
  expect([file.length, createHash('sha256').update(file).digest('hex')]).toEqual([1289603, '794ed8a51d4f37faf0555383aa34dbaeeb83e3031a1df1e0351c457e1142bd3e']);
  expect(readFileSync(resolve(src, '../../../LICENSES/MIT-silero-vad.txt'), 'utf8')).toContain('Copyright (c) 2020-present Silero Team');
});

describe('the pinned model', () => {
  it('each file has a hash for each 16 MB of it', () => {
    for (const { name, size, sha256, parts } of SPEECH_MODEL) {
      expect(parts, name).toHaveLength(Math.ceil(size / SPEECH_MODEL_PART));
      for (const hash of [sha256, ...parts]) expect(hash).toMatch(/^[0-9a-f]{64}$/);
      if (parts.length === 1) expect(parts[0]).toBe(sha256);
    }
    expect(SPEECH_MODEL.map(({ name }) => name)).toEqual(['encoder.onnx', 'encoder.data', 'decoder.int8.onnx', 'joiner.int8.onnx', SPEECH_TOKENS]);
    expect(SPEECH_BLANK).toBe(8192);
  });
});
