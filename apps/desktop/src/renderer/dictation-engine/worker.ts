/**
 * The speech engine (S21; plan.md: *The engine page*): the model on ONNX Runtime's WebAssembly build, in the engine page's
 * worker. Main sends how to start, then one piece of sound at a time; this answers with the numbers of the words' bits.
 *
 * It says four things, and main ends it for anything else (main/dictation/engine.ts): it's ready, it couldn't start, a piece's
 * numbers, it couldn't do a piece. Nothing here says why: main wouldn't believe it.
 */
import { SPEECH_BLANK, SPEECH_MODEL, SPEECH_MODEL_PART } from '@chord/core/speech-model';
import * as ort from 'onnxruntime-web/wasm';
import { features, MELS } from './features';
import { hasSpeech, MEMORY as SPEECH_MEMORY, type Detect } from './speech';
import { findTokens, type WordModel } from './words';

interface Start {
  threads: number;
  check: boolean;
}
interface Piece {
  session: number;
  piece: number;
  samples: Int16Array;
  /** Written down whether there's speech in it or not. */
  anyway: boolean;
}

/** How many numbers the model remembers of what's been said: two layers of 640. */
const MEMORY = [2, 1, 640] as const;

const sameBytes = (digest: ArrayBuffer, pinned: string): boolean => Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('') === pinned;

/** A file of the model: the very bytes that go to ONNX Runtime, each part checked against its pinned hash. Throws if any isn't it. */
async function modelFile(name: string): Promise<Uint8Array> {
  const { size, parts } = SPEECH_MODEL.find((file) => file.name === name)!;
  const response = await fetch(`/${name}`);
  if (!response.ok || !response.body) throw new Error(name);
  const bytes = new Uint8Array(size);
  const checks: Promise<boolean>[] = [];
  let have = 0;
  const reader = response.body.getReader();
  for (let { done, value } = await reader.read(); !done; { done, value } = await reader.read()) {
    // More than there should be throws, here.
    bytes.set(value!, have);
    have += value!.length;
    while (checks.length < parts.length && have >= Math.min((checks.length + 1) * SPEECH_MODEL_PART, size)) {
      const at = checks.length;
      const part = bytes.subarray(at * SPEECH_MODEL_PART, (at + 1) * SPEECH_MODEL_PART);
      checks.push(crypto.subtle.digest('SHA-256', part).then((digest) => sameBytes(digest, parts[at]!)));
    }
  }
  if (have !== size || checks.length !== parts.length || !(await Promise.all(checks)).every(Boolean)) throw new Error(name);
  return bytes;
}

const OPTIONS: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false };

type Write = (samples: Int16Array, anyway: boolean) => Promise<Uint16Array>;

/** The speech detector (speech.ts), a small model of its own, in the app. */
async function detector(): Promise<Detect> {
  const response = await fetch('/speech.onnx');
  if (!response.ok) throw new Error('speech.onnx');
  const session = await ort.InferenceSession.create(new Uint8Array(await response.arrayBuffer()), OPTIONS);
  const rate = new ort.Tensor('int64', BigInt64Array.of(16_000n), []);
  return async (frame, memory) => {
    const out = await session.run({ input: new ort.Tensor('float32', frame, [1, frame.length]), state: new ort.Tensor('float32', memory, SPEECH_MEMORY), sr: rate });
    return { likely: (out['output']!.data as Float32Array)[0]!, memory: out['stateN']!.data as Float32Array };
  };
}

/** Loads the model. What comes back turns one piece of sound into tokens. */
async function load(): Promise<Write> {
  // Without it everything goes to the engine, as it did before there was one.
  const detect = await detector().catch(() => null);
  const encoder = await ort.InferenceSession.create(await modelFile('encoder.onnx'), {
    ...OPTIONS,
    externalData: [{ path: 'encoder.data', data: await modelFile('encoder.data') }],
    // Without it the weights are in memory twice, for good (webassembly.md).
    extra: { session: { disable_prepacking: '1' } },
  });
  const decoder = await ort.InferenceSession.create(await modelFile('decoder.int8.onnx'), OPTIONS);
  const joiner = await ort.InferenceSession.create(await modelFile('joiner.int8.onnx'), OPTIONS);
  const input = (session: ort.InferenceSession, i: number) => session.inputNames[i]!;
  const output = (session: ort.InferenceSession, i: number) => session.outputNames[i]!;
  // The decoder's inputs and outputs from the third on are what it remembers.
  const memoryIn = decoder.inputNames.slice(2);
  const memoryOut = decoder.outputNames.slice(2);

  return async (samples, anyway) => {
    const heard = features(samples);
    if (!heard || (detect && !anyway && !(await hasSpeech(samples, detect).catch(() => true)))) return new Uint16Array();
    const sound = await encoder.run({
      [input(encoder, 0)]: new ort.Tensor('float32', heard.data, [1, MELS, heard.frames]),
      [input(encoder, 1)]: new ort.Tensor('int64', BigInt64Array.of(BigInt(heard.used)), [1]),
    });
    const { dims, data } = sound[output(encoder, 0)]!;
    const [, width, steps] = dims as readonly [number, number, number];
    const values = data as Float32Array;
    const places = Math.min(steps, Number((sound[output(encoder, 1)]!.data as BigInt64Array)[0]));
    const at = new Float32Array(width);
    const model: WordModel<{ expected: ort.Tensor; memory: ort.Tensor[] }> = {
      async expect(token, state) {
        const memory = state?.memory ?? memoryIn.map(() => new ort.Tensor('float32', new Float32Array(MEMORY[0] * MEMORY[2]), MEMORY));
        const out = await decoder.run({
          [input(decoder, 0)]: new ort.Tensor('int32', Int32Array.of(token), [1, 1]),
          [input(decoder, 1)]: new ort.Tensor('int32', Int32Array.of(1), [1]),
          ...Object.fromEntries(memoryIn.map((name, i) => [name, memory[i]!])),
        });
        return { expected: out[output(decoder, 0)]!, memory: memoryOut.map((name) => out[name]!) };
      },
      async score(place, { expected }) {
        for (let i = 0; i < width; i++) at[i] = values[i * steps + place]!;
        const out = await joiner.run({ [input(joiner, 0)]: new ort.Tensor('float32', at, [1, width, 1]), [input(joiner, 1)]: expected });
        return out[output(joiner, 0)]!.data as Float32Array;
      },
    };
    return Uint16Array.from(await findTokens(model, places, SPEECH_BLANK));
  };
}

/** The packaged builds' check: the engine starts with its threads and computes, with a model of a few hundred bytes, and the detector finds no speech in silence. */
async function check(): Promise<void> {
  const response = await fetch('/check.onnx');
  const tiny = await ort.InferenceSession.create(new Uint8Array(await response.arrayBuffer()), OPTIONS);
  const out = await tiny.run({ x: new ort.Tensor('float32', Float32Array.of(1, 2, 3, 4), [2, 2]) });
  if ((out['y']!.data as Float32Array).join() !== '7,10,15,22' || (await hasSpeech(new Int16Array(1024), await detector()))) throw new Error('wrong');
}

async function start(options: Start): Promise<Write> {
  // Without it there are no threads, and ONNX Runtime would go on with one and say nothing.
  if (!crossOriginIsolated) throw new Error('not isolated');
  ort.env.wasm.numThreads = options.threads;
  ort.env.wasm.wasmPaths = { mjs: new URL('/ort-wasm-simd-threaded.mjs', location.href), wasm: new URL('/ort-wasm-simd-threaded.wasm', location.href) };
  if (!options.check) return load();
  await check();
  return () => Promise.reject(new Error('only checked'));
}

// Something nobody caught: this worker can't be trusted to answer. Its port closes with it, and main takes that as a crash.
self.addEventListener('error', () => self.close());
self.addEventListener('unhandledrejection', () => self.close());

self.addEventListener(
  'message',
  (event: MessageEvent) => {
    const port = event.ports[0]!;
    let write: Write | undefined;
    port.onmessage = async ({ data }: MessageEvent<Start | Piece>) => {
      if ('threads' in data) {
        write = await start(data).catch(() => undefined);
        port.postMessage({ says: write ? 'ready' : 'cant' });
        return;
      }
      const { session, piece } = data;
      try {
        port.postMessage({ says: 'tokens', session, piece, tokens: await write!(data.samples, data.anyway) });
      } catch {
        port.postMessage({ says: 'failed', session, piece });
      }
    };
  },
  { once: true },
);
// Up: start.ts sends the port. (TypeScript takes a worker's `self` for a window's.)
(self as unknown as Worker).postMessage('up');
