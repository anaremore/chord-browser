/**
 * Makes words.json: what the real model answers at each step for a public-domain recording (the model's own English test file,
 * a line of an inaugural address), and the words the native engine writes for the same sound. By hand, when the model, the
 * features or the decoding changes; CI has no model.
 *
 *     node apps/desktop/test/fixtures/dictation/words.mjs <model folder> <en.wav> <folder with sherpa-onnx-node@2.0.3 installed>
 *
 * The model folder is scripts/speech-model's, with encoder.int8.onnx left in it for the native engine. Twice: as it was said,
 * and fast, since only fast speech has two tokens at one place. The same speed up each time, so the same file comes out.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { rolldown } from 'rolldown';

const [model, recording, native] = process.argv.slice(2).map((path) => resolve(path));
const engine = resolve(import.meta.dirname, '../../../src/renderer/dictation-engine');
const RATE = 16_000;
const BLANK = 8192;
const SPEEDS = (process.env['SPEEDS'] ?? '1,1.8').split(',').map(Number);

/** The app's own features and decoding. */
async function own(name) {
  const bundle = await rolldown({ input: join(engine, name), platform: 'node', logLevel: 'warn' });
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false });
  return import(`data:text/javascript,${encodeURIComponent(output[0].code)}`);
}
const { features, MELS } = await own('features.ts');
const { findTokens } = await own('words.ts');
const ort = createRequire(join(engine, 'worker.ts'))('onnxruntime-web/wasm');

/** The recording at 16 kHz and `speed` times as fast, with what's above half the new rate kept out. */
function sound(speed) {
  const file = readFileSync(recording);
  const data = file.subarray(file.indexOf('data') + 8);
  const from = new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + (data.length & ~1)));
  const step = (file.readUInt32LE(24) / RATE) * speed;
  const reach = 24 * step;
  return Int16Array.from({ length: Math.floor(from.length / step) }, (_, i) => {
    let sum = 0;
    for (let j = Math.max(0, Math.ceil(i * step - reach)); j <= Math.min(from.length - 1, i * step + reach); j++) {
      const d = (j - i * step) / step;
      sum += from[j] * (d === 0 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d)) * (0.5 + 0.5 * Math.cos((Math.PI * d) / 24));
    }
    return Math.round(sum / step);
  });
}

const options = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false };
const read = (name) => readFileSync(join(model, name));
const encoder = await ort.InferenceSession.create(read('encoder.onnx'), { ...options, externalData: [{ path: 'encoder.data', data: read('encoder.data') }], extra: { session: { disable_prepacking: '1' } } });
const decoder = await ort.InferenceSession.create(read('decoder.int8.onnx'), options);
const joiner = await ort.InferenceSession.create(read('joiner.int8.onnx'), options);
const list = readFileSync(join(model, 'tokens.txt'), 'utf8').trim().split('\n').map((line) => line.slice(0, line.lastIndexOf(' ')));
const { OfflineRecognizer } = createRequire(join(native, 'x.js'))('sherpa-onnx-node');
const recognizer = new OfflineRecognizer({
  featConfig: { sampleRate: RATE, featureDim: 80 },
  modelConfig: { transducer: { encoder: join(model, 'encoder.int8.onnx'), decoder: join(model, 'decoder.int8.onnx'), joiner: join(model, 'joiner.int8.onnx') }, tokens: join(model, 'tokens.txt'), numThreads: 2, provider: 'cpu', modelType: 'nemo_transducer', debug: 0 },
});

const tensor = (type, data, dims) => new ort.Tensor(type, data, dims);
const round = (value) => Math.round(value * 1000) / 1000;
const clips = [];
for (const speed of SPEEDS) {
  const samples = sound(speed);
  const heard = features(samples);
  const out = await encoder.run({ [encoder.inputNames[0]]: tensor('float32', heard.data, [1, MELS, heard.frames]), [encoder.inputNames[1]]: tensor('int64', BigInt64Array.of(BigInt(heard.used)), [1]) });
  const { dims, data } = out[encoder.outputNames[0]];
  const [, width, frames] = dims;
  const places = Math.min(frames, Number(out[encoder.outputNames[1]].data[0]));
  const steps = [];
  const said = await findTokens(
    {
      async expect(token, state) {
        const memory = state?.memory ?? decoder.inputNames.slice(2).map(() => tensor('float32', new Float32Array(1280), [2, 1, 640]));
        const next = await decoder.run({ [decoder.inputNames[0]]: tensor('int32', Int32Array.of(token), [1, 1]), [decoder.inputNames[1]]: tensor('int32', Int32Array.of(1), [1]), ...Object.fromEntries(decoder.inputNames.slice(2).map((name, i) => [name, memory[i]])) });
        return { expected: next[decoder.outputNames[0]], memory: decoder.outputNames.slice(2).map((name) => next[name]), after: (state?.after ?? -1) + 1 };
      },
      async score(place, state) {
        const at = Float32Array.from({ length: width }, (_, i) => data[i * frames + place]);
        const scores = (await joiner.run({ [joiner.inputNames[0]]: tensor('float32', at, [1, width, 1]), [joiner.inputNames[1]]: state.expected }))[joiner.outputNames[0]].data;
        const top = [...scores.subarray(0, BLANK + 1).entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
        steps.push({ place, after: state.after, top: top.map(([token, score]) => [token, round(score)]), jumps: [...scores.subarray(BLANK + 1)].map(round) });
        return scores;
      },
    },
    places,
    BLANK,
  );
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: RATE, samples: Float32Array.from(samples, (value) => value / 32768) });
  recognizer.decode(stream);
  const wrote = recognizer.getResult(stream).text.trim();
  const ours = said.map((token) => list[token]).join('').replaceAll('▁', ' ').trim();
  const twice = steps.filter((step, i) => i > 0 && step.place === steps[i - 1].place).length;
  console.log(`${speed}: ${places} places, ${steps.length} steps, ${twice} at the place before; ${ours === wrote ? 'the same' : 'NOT THE SAME'}\n  ${ours}\n  ${wrote}`);
  const used = [...new Set(steps.flatMap((step) => step.top.map(([token]) => token)))].sort((a, b) => a - b);
  clips.push({ speed, places, native: wrote, tokens: Object.fromEntries(used.map((token) => [token, list[token]])), steps });
}
if (!process.env['SPEEDS']) {
  const body = clips.map(({ steps, ...clip }) => `    ${JSON.stringify(clip).slice(0, -1)},"steps":[\n${steps.map((step) => `      ${JSON.stringify(step)}`).join(',\n')}\n    ]}`).join(',\n');
  writeFileSync(join(import.meta.dirname, 'words.json'), `{\n  "blank": ${BLANK},\n  "clips": [\n${body}\n  ]\n}\n`);
}
process.exit(0);
