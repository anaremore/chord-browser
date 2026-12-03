/**
 * Silero VAD v6 on every clip of a list: the highest it says for each, and how many are under 0.15 (evidence.md, *The speech detector*).
 *
 *   node listen.mjs <speech.onnx> <list.json: [{ file, set }]> <the folder the files are in>
 *
 * 16 kHz, 16 bits, one channel. Run it in the repository, for onnxruntime-web. noise.py and whisper.py make clips and their lists.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const [model, list, folder] = process.argv.slice(2);
const ort = createRequire(resolve('apps/desktop/package.json'))('onnxruntime-web');
ort.env.wasm.numThreads = 1;
const session = await ort.InferenceSession.create(readFileSync(model), { executionProviders: ['wasm'] });
const sets = new Map();
for (const { file, set } of JSON.parse(readFileSync(list, 'utf8'))) {
  const wav = readFileSync(join(folder, file));
  const at = wav.indexOf('data') + 8;
  const samples = Math.floor((wav.length - at) / 2);
  let state = new ort.Tensor('float32', new Float32Array(256), [2, 1, 128]);
  let before = new Float32Array(64);
  let highest = 0;
  for (let i = 0; i < samples; i += 512) {
    const frame = new Float32Array(576);
    frame.set(before);
    for (let k = 0; k < 512 && i + k < samples; k++) frame[64 + k] = wav.readInt16LE(at + (i + k) * 2) / 32768;
    before = frame.slice(512);
    const out = await session.run({ input: new ort.Tensor('float32', frame, [1, 576]), state, sr: new ort.Tensor('int64', BigInt64Array.of(16000n), []) });
    state = out.stateN;
    highest = Math.max(highest, out.output.data[0]);
  }
  sets.set(set, [...(sets.get(set) ?? []), highest]);
}
for (const [set, all] of sets) console.log(set, all.length, 'clips;', all.filter((p) => p < 0.15).length, 'under 0.15; lowest', Math.min(...all).toFixed(3), 'highest', Math.max(...all).toFixed(3));
process.exit(0);
