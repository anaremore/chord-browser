/**
 * The speech engine (S21; plan.md: *The engine page*): the model on ONNX Runtime's WebAssembly build, in the engine page's
 * worker. Main sends how to start, then one piece of sound at a time; this answers with the numbers of the words' bits.
 *
 * It says four things, and main ends it for anything else (main/dictation/engine.ts): it's ready, it couldn't start, a piece's
 * numbers, it couldn't do a piece. Nothing here says why: main wouldn't believe it.
 */
import { SPEECH_MODEL_PART } from '@chord/core/speech-model';
import { SPEECH_MODELS, type SpeechModel } from '@chord/core/speech-models';
import * as ort from 'onnxruntime-web/wasm';
import { LIVE_FRAMES } from '@chord/core';
import { features, MELS } from './features';
import { writer, type Step } from './live';
import { hasSpeech, speechIn, type Detect } from './speech';
import { detectorFrom } from './detector';
import { aVoice } from './voice';
import { findTokens, type WordModel } from './words';

interface Start {
  threads: number;
  check: boolean;
  /** Which model, by its id. */
  model: string;
}
/** What a model that writes piece by piece hears is each by itself. */
type Piece = Omit<Step, 'before'> & Partial<Step>;

/** How many numbers the model remembers of what's been said: two layers of 640. */
const MEMORY = [2, 1, 640] as const;

const sameBytes = (digest: ArrayBuffer, pinned: string): boolean => Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('') === pinned;

/** A file of the model: the very bytes that go to ONNX Runtime, each part checked against its pinned hash. Throws if any isn't it. */
async function modelFile({ files }: SpeechModel, name: string): Promise<Uint8Array> {
  const { size, parts } = files.find((file) => file.name === name)!;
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

interface Writes {
  write(piece: Piece): Promise<{ tokens: Uint16Array; speech: boolean }>;
  /** The dictation is over. */
  forget(): void;
}

/** The speech detector (speech.ts), a small model of its own, in the app. */
async function detector(): Promise<Detect> {
  const response = await fetch('/speech.onnx');
  if (!response.ok) throw new Error('speech.onnx');
  return detectorFrom(ort, new Uint8Array(await response.arrayBuffer()), OPTIONS);
}

/** What the decoder expects after what's been said, and what it remembers of it. */
interface Said {
  expected: ort.Tensor;
  memory: ort.Tensor[];
}

/** Loads the model. What comes back turns one piece of sound into tokens. */
async function load(pinned: SpeechModel): Promise<Writes> {
  // Without it all words count, as they did before there was one.
  const detect = await detector().catch(() => null);
  const encoder = await ort.InferenceSession.create(await modelFile(pinned, 'encoder.onnx'), {
    ...OPTIONS,
    externalData: [{ path: 'encoder.data', data: await modelFile(pinned, 'encoder.data') }],
    // Without it the weights are in memory twice, for good (webassembly.md).
    extra: { session: { disable_prepacking: '1' } },
  });
  const decoder = await ort.InferenceSession.create(await modelFile(pinned, 'decoder.int8.onnx'), OPTIONS);
  const joiner = await ort.InferenceSession.create(await modelFile(pinned, 'joiner.int8.onnx'), OPTIONS);
  const input = (session: ort.InferenceSession, i: number) => session.inputNames[i]!;
  const output = (session: ort.InferenceSession, i: number) => session.outputNames[i]!;
  // The decoder's inputs and outputs from the third on are what it remembers.
  const memoryIn = decoder.inputNames.slice(2);
  const memoryOut = decoder.outputNames.slice(2);
  const expect = async (token: number, state: Said | null): Promise<Said> => {
    const memory = state?.memory ?? memoryIn.map(() => new ort.Tensor('float32', new Float32Array(MEMORY[0] * MEMORY[2]), MEMORY));
    const out = await decoder.run({
      [input(decoder, 0)]: new ort.Tensor('int32', Int32Array.of(token), [1, 1]),
      [input(decoder, 1)]: new ort.Tensor('int32', Int32Array.of(1), [1]),
      ...Object.fromEntries(memoryIn.map((name, i) => [name, memory[i]!])),
    });
    return { expected: out[output(decoder, 0)]!, memory: memoryOut.map((name) => out[name]!) };
  };
  /** The joiner at one place of what the encoder made of the sound, [1, width, steps]. */
  const scoreIn = ({ dims, data }: ort.Tensor) => {
    const [, width, steps] = dims as readonly [number, number, number];
    const at = new Float32Array(width);
    return async (place: number, { expected }: Said): Promise<Float32Array> => {
      for (let i = 0; i < width; i++) at[i] = (data as Float32Array)[i * steps + place]!;
      const out = await joiner.run({ [input(joiner, 0)]: new ort.Tensor('float32', at, [1, width, 1]), [input(joiner, 1)]: expected });
      return out[output(joiner, 0)]!.data as Float32Array;
    };
  };
  const placesIn = (sound: ort.Tensor, lengths: ort.Tensor) => Math.min(sound.dims[2]!, Number((lengths.data as BigInt64Array)[0]));

  if (pinned.live) {
    let score: ReturnType<typeof scoreIn>;
    const own = writer<ort.Tensor[], Said>(
      {
        async hear(data, memory) {
          const [channel, time, length] = memory ?? [
            new ort.Tensor('float32', new Float32Array(24 * 70 * 1024), [1, 24, 70, 1024]),
            new ort.Tensor('float32', new Float32Array(24 * 1024 * 8), [1, 24, 1024, 8]),
            new ort.Tensor('int64', BigInt64Array.of(0n), [1]),
          ];
          const out = await encoder.run({
            audio_signal: new ort.Tensor('float32', data, [1, MELS, LIVE_FRAMES]),
            length: new ort.Tensor('int64', BigInt64Array.of(BigInt(LIVE_FRAMES)), [1]),
            cache_last_channel: channel!,
            cache_last_time: time!,
            cache_last_channel_len: length!,
          });
          score = scoreIn(out['outputs']!);
          return { places: placesIn(out['outputs']!, out['encoded_lengths']!), memory: [out['cache_last_channel_next']!, out['cache_last_time_next']!, out['cache_last_channel_next_len']!] };
        },
        expect,
        score: (place, said) => score(place, said),
      },
      pinned.blank,
    );
    return {
      write: async ({ session, piece, samples, before = new Int16Array() }) => ({ speech: await speechIn(samples, detect), tokens: Uint16Array.from(await own.write({ session, piece, samples, before })) }),
      forget: own.forget,
    };
  }

  const write: Writes['write'] = async ({ samples }) => {
    const speech = await speechIn(samples, detect);
    const heard = features(samples);
    if (!heard) return { tokens: new Uint16Array(), speech };
    const sound = await encoder.run({
      [input(encoder, 0)]: new ort.Tensor('float32', heard.data, [1, MELS, heard.frames]),
      [input(encoder, 1)]: new ort.Tensor('int64', BigInt64Array.of(BigInt(heard.used)), [1]),
    });
    const made = sound[output(encoder, 0)]!;
    const model: WordModel<Said> = { expect, score: scoreIn(made) };
    return { tokens: Uint16Array.from(await findTokens(model, placesIn(made, sound[output(encoder, 1)]!), pinned.blank)), speech };
  };
  return { write, forget: () => undefined };
}

/** The packaged builds' check: the engine starts with its threads and computes, with a model of a few hundred bytes, and the detector tells a voice from silence. */
async function check(): Promise<void> {
  const response = await fetch('/check.onnx');
  const tiny = await ort.InferenceSession.create(new Uint8Array(await response.arrayBuffer()), OPTIONS);
  const out = await tiny.run({ x: new ort.Tensor('float32', Float32Array.of(1, 2, 3, 4), [2, 2]) });
  if ((out['y']!.data as Float32Array).join() !== '7,10,15,22' ) throw new Error('wrong');
  const detect = await detector();
  if ((await hasSpeech(new Int16Array(8000), detect)) || !(await hasSpeech(aVoice(), detect))) throw new Error('wrong');
}

async function start(options: Start): Promise<Writes> {
  // Without it there are no threads, and ONNX Runtime would go on with one and say nothing.
  if (!crossOriginIsolated) throw new Error('not isolated');
  ort.env.wasm.numThreads = options.threads;
  ort.env.wasm.wasmPaths = { mjs: new URL('/ort-wasm-simd-threaded.mjs', location.href), wasm: new URL('/ort-wasm-simd-threaded.wasm', location.href) };
  if (!options.check) return load(SPEECH_MODELS.find(({ id }) => id === options.model)!);
  await check();
  return { write: () => Promise.reject(new Error('only checked')), forget: () => undefined };
}

// Something nobody caught: this worker can't be trusted to answer. Its port closes with it, and main takes that as a crash.
self.addEventListener('error', () => self.close());
self.addEventListener('unhandledrejection', () => self.close());

self.addEventListener(
  'message',
  (event: MessageEvent) => {
    const port = event.ports[0]!;
    let engine: Writes | undefined;
    port.onmessage = async ({ data }: MessageEvent<Start | Piece | { forget: true }>) => {
      if ('forget' in data) return engine?.forget();
      if ('threads' in data) {
        engine = await start(data).catch(() => undefined);
        port.postMessage({ says: engine ? 'ready' : 'cant' });
        return;
      }
      const { session, piece } = data;
      try {
        port.postMessage({ says: 'tokens', session, piece, ...(await engine!.write(data)) });
      } catch {
        port.postMessage({ says: 'failed', session, piece });
      }
    };
  },
  { once: true },
);
// Up: start.ts sends the port. (TypeScript takes a worker's `self` for a window's.)
(self as unknown as Worker).postMessage('up');
