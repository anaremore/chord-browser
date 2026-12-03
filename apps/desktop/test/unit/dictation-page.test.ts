/**
 * The speech engine's page (S21, main/dictation/page.ts), by its source: what keeps its walls its own, and what goes in the app.
 * That they hold is dictation-engine.spec.ts's.
 */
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
    }
  });

  it('is the only one with compiled code and isolation', () => {
    expect(having('wasm-unsafe-eval')).toEqual(['dictation/page.ts']);
    expect(having('cross-origin-opener-policy', 'cross-origin-embedder-policy')).toEqual(['dictation/page.ts']);
    expect(ENGINE_POLICY.split('; ')).toEqual(["default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]);
  });
});

describe('the gate', () => {
  it('a dictation is made in one place, which looks at the release switch; the engine’s page only by that and the builds’ check', () => {
    // Its constructor is private, so `Dictation.make` is the one way, whatever it's called by.
    expect(main.find(({ name }) => name === 'dictation/session.ts')!.text).toContain('private constructor(');
    expect(having('extends Dictation')).toEqual([]);
    expect(having('new Dictation(')).toEqual(['dictation/session.ts']);
    expect(having('dictationBuilt')).toEqual(['dictation/session.ts']);
    // Slice 4, which has the model's files, puts the engine behind the session, and then it's here by name.
    expect(having('startEnginePage(')).toEqual(['dictation/check-main.ts', 'dictation/page.ts']);
    expect(having('new DictationEngine(')).toEqual([]);
    // The microphone: slice 3, which has the box, opens it.
    expect(having('openMicrophone(')).toEqual(['dictation/microphone.ts']);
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

  it('ONNX Runtime’s CPU build alone, its two files as published', () => {
    const engine = files.get('engine.js') as string;
    for (const build of ['jsep.wasm', 'asyncify.wasm', 'jspi.wasm']) expect(engine).not.toContain(build);
    // Far under the build with its own glue inside, which would run this script again in each thread.
    expect(engine.length).toBeLessThan(120_000);
    expect(files.get('ort-wasm-simd-threaded.wasm')!.length).toBeLessThan(15_000_000);
  });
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
