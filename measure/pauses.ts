// Throwaway (#724): for the long clips, each word of the live model with when it was said, and the pauses the speech detector hears. In Node.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LEAD, STEP, stepCame, stepSound } from '../apps/desktop/src/main/dictation/steps';
import { detectorFrom } from '../apps/desktop/src/renderer/dictation-engine/detector';
import { writer } from '../apps/desktop/src/renderer/dictation-engine/live';

const [model, clips, out, detectorFile] = process.argv.slice(2) as [string, string, string, string];
const ort = createRequire(process.cwd() + '/apps/desktop/package.json')('onnxruntime-web');
ort.env.wasm.numThreads = 4;
const O = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false };
const read = (name: string) => readFileSync(join(model, name));
const tokens: string[] = [];
for (const line of read('tokens.txt').toString('utf8').split('\n')) { const i = line.lastIndexOf(' '); if (i > 0) tokens[Number(line.slice(i + 1))] = line.slice(0, i); }
const BLANK = 1024;
const T = (type: string, data: unknown, dims: readonly number[]) => new ort.Tensor(type, data, dims);
const encoder = await ort.InferenceSession.create(read('encoder.onnx'), { ...O, externalData: [{ path: 'encoder.data', data: read('encoder.data') }], extra: { session: { disable_prepacking: '1' } } });
const decoder = await ort.InferenceSession.create(read('decoder.int8.onnx'), O);
const joiner = await ort.InferenceSession.create(read('joiner.int8.onnx'), O);
const detect = await detectorFrom(ort, readFileSync(detectorFile), O as never);
const all: object[] = [];
for (const m of (JSON.parse(readFileSync(join(clips, 'noise/list.json'), 'utf8')) as { file: string; set: string }[]).filter(({ set }) => set === 'long')) {
  const wav = readFileSync(join(clips, m.file));
  const sound = wav.subarray(wav.indexOf('data') + 8);
  const samples = new Int16Array(sound.buffer.slice(sound.byteOffset, sound.byteOffset + (sound.length & ~1)));
  let chunk = -1;
  let here = 0;
  let outputs: { dims: number[]; data: Float32Array };
  const said: { token: number; at: number }[] = [];
  type Said = { out: unknown; states: unknown[] };
  const { write } = writer<unknown[], Said>(
    {
      async hear(data, memory) {
        chunk++;
        const [channel, time, length] = memory ?? [T('float32', new Float32Array(24 * 70 * 1024), [1, 24, 70, 1024]), T('float32', new Float32Array(24 * 1024 * 8), [1, 24, 1024, 8]), T('int64', BigInt64Array.of(0n), [1])];
        const r = await encoder.run({ audio_signal: T('float32', data, [1, 128, 121]), length: T('int64', BigInt64Array.of(121n), [1]), cache_last_channel: channel, cache_last_time: time, cache_last_channel_len: length });
        outputs = r.outputs;
        return { places: Math.min(r.outputs.dims[2], Number(r.encoded_lengths.data[0])), memory: [r.cache_last_channel_next, r.cache_last_time_next, r.cache_last_channel_next_len] };
      },
      async expect(token, state) {
        // Each bit of a word, with the sound's time it was found at.
        if (state) said.push({ token, at: (chunk * STEP + here * 1280 - LEAD) / 16_000 });
        const [, , one, two] = decoder.inputNames;
        const zero = () => T('float32', new Float32Array(1280), [2, 1, 640]);
        const r = await decoder.run({ targets: T('int32', Int32Array.of(token), [1, 1]), target_length: T('int32', Int32Array.of(1), [1]), [one]: state?.states[0] ?? zero(), [two]: state?.states[1] ?? zero() });
        return { out: r[decoder.outputNames[0]], states: [r[decoder.outputNames[2]], r[decoder.outputNames[3]]] };
      },
      async score(place, state) {
        here = place;
        const [, width, steps] = outputs.dims as [number, number, number];
        const at = new Float32Array(width);
        for (let i = 0; i < width; i++) at[i] = outputs.data[i * steps + place]!;
        return (await joiner.run({ encoder_outputs: T('float32', at, [1, width, 1]), decoder_outputs: state.out })).outputs.data as Float32Array;
      },
    },
    BLANK,
  );
  for (let n = 0; stepCame(n, samples.length, true); n++) await write({ session: 1, piece: n, ...stepSound(n, samples.length, (from, to) => samples.slice(from, to)) });
  const words: { word: string; from: number; to: number }[] = [];
  for (const { token, at } of said) {
    const bit = tokens[token]!;
    if (bit.startsWith('▁') || words.length === 0) words.push({ word: bit.replace('▁', ''), from: at, to: at });
    else { words.at(-1)!.word += bit; words.at(-1)!.to = at; }
  }
  // The detector, 32 ms at a time, as speech.ts gives it.
  const likely: number[] = [];
  let memory: Float32Array = new Float32Array(256);
  let last = new Float32Array(64);
  for (let at = 0; at < samples.length; at += 512) {
    const frame = new Float32Array(576);
    frame.set(last);
    for (let i = 0; i < 512 && at + i < samples.length; i++) frame[64 + i] = samples[at + i]! / 32768;
    last = frame.slice(512);
    const r = await detect(frame, memory);
    memory = r.memory;
    likely.push(Math.round(r.likely * 1000) / 1000);
  }
  all.push({ ...m, words, likely });
  console.log(`RESULT ${m.file} ${words.map(({ word }) => word).join(' ').slice(0, 80)}`);
}
writeFileSync(out, JSON.stringify(all));
process.exit(0);
