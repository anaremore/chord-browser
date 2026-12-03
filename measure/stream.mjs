// The streaming model in WebAssembly (ONNX Runtime's web build, as Chord's engine): what each 0.56 s of sound costs, and whether it writes the right words.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import os from 'node:os'; import { split } from '../scripts/speech-model/split.mjs';
const ort = createRequire(process.cwd() + '/apps/desktop/package.json')('onnxruntime-web');
const N_FFT = 512, WIN = 400, HOP = 160, MELS = 128, RATE = 16000;

/** Slaney's mel filters, as NeMo uses (librosa's default). */
function filters() {
  const toMel = (f) => (f < 1000 ? (3 * f) / 200 : 15 + (27 * Math.log(f / 1000)) / Math.log(6.4));
  const toHz = (m) => (m < 15 ? (200 * m) / 3 : 1000 * Math.exp((Math.log(6.4) * (m - 15)) / 27));
  const top = toMel(RATE / 2);
  const hz = Array.from({ length: MELS + 2 }, (_, i) => toHz((top * i) / (MELS + 1)));
  return Array.from({ length: MELS }, (_, m) => {
    const w = [];
    for (let k = 0; k <= N_FFT / 2; k++) {
      const f = (k * RATE) / N_FFT;
      const v = Math.max(0, Math.min((f - hz[m]) / (hz[m + 1] - hz[m]), (hz[m + 2] - f) / (hz[m + 2] - hz[m + 1])));
      if (v > 0) w.push([k, (v * 2) / (hz[m + 2] - hz[m])]);
    }
    return w;
  });
}

const FILTERS = filters();
const WINDOW = Float64Array.from({ length: WIN }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1)));
const COS = Float64Array.from({ length: N_FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / N_FFT));
const SIN = Float64Array.from({ length: N_FFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / N_FFT));
const REVERSED = Uint16Array.from({ length: N_FFT }, (_, i) => parseInt(i.toString(2).padStart(9, '0').split('').reverse().join(''), 2));

function fft(re, im) {
  for (let i = 0; i < N_FFT; i++) if (REVERSED[i] > i) [re[i], re[REVERSED[i]]] = [re[REVERSED[i]], re[i]];
  for (let size = 2; size <= N_FFT; size *= 2) {
    const half = size / 2, step = N_FFT / size;
    for (let at = 0; at < N_FFT; at += size)
      for (let k = 0; k < half; k++) {
        const c = COS[k * step], s = SIN[k * step], a = at + k, b = a + half;
        const x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
      }
  }
}


/** Log-mel features, not normalized: this model wants them as they are. */
function features(x) {
  const frames = Math.floor(x.length / HOP), out = new Float32Array(MELS * frames), re = new Float64Array(N_FFT), im = new Float64Array(N_FFT), power = new Float64Array(N_FFT / 2 + 1);
  const pre = (i) => (i < 0 || i >= x.length ? 0 : i === 0 ? x[0] : x[i] - 0.97 * x[i - 1]);
  for (let t = 0; t < frames; t++) {
    re.fill(0); im.fill(0);
    for (let i = 0; i < WIN; i++) re[(N_FFT - WIN) / 2 + i] = pre(t * HOP - WIN / 2 + i) * WINDOW[i];
    fft(re, im);
    for (let k = 0; k <= N_FFT / 2; k++) power[k] = re[k] * re[k] + im[k] * im[k];
    for (let m = 0; m < MELS; m++) { let sum = 0; for (const [k, w] of FILTERS[m]) sum += power[k] * w; out[m * frames + t] = Math.log(sum + 2 ** -24); }
  }
  return { out, frames };
}
const dir = process.argv[2], [WINDOW_FRAMES, SHIFT] = dir.includes('1120') ? [121, 112] : [65, 56], read = (f) => fs.readFileSync(`${dir}/${f}`);
fs.mkdirSync('split', { recursive: true }); const t0 = performance.now(); split(`${dir}/encoder.int8.onnx`, 'split/encoder.onnx', 'split/encoder.data'); console.log('split ms', Math.round(performance.now() - t0));
const b = fs.readFileSync(process.argv[3]), rate = b.readUInt32LE(24), pcm = b.subarray(b.indexOf('data') + 8), n = pcm.length >> 1, at = (i) => (i < n ? pcm.readInt16LE(i * 2) : 0) / 32768;
const one = Float32Array.from({ length: Math.floor((n * 16000) / rate) }, (_, i) => { const p = (i * rate) / 16000, k = Math.floor(p); return at(k) * (1 - p + k) + at(k + 1) * (p - k); });
const x = new Float32Array(one.length + 16000 * 1.5); x.set(one, 8000);
const vocab = []; for (const line of read('tokens.txt').toString('utf8').split('\n')) { const i = line.lastIndexOf(' '); if (i > 0) vocab[Number(line.slice(i + 1))] = line.slice(0, i); }
const blank = vocab.length - 1, T = (type, data, dims) => new ort.Tensor(type, data, dims), mid = (v) => [...v].sort((p, q) => p - q)[v.length >> 1];
const threads = Number(process.argv[4]); ort.env.wasm.numThreads = threads;
const options = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false }; const l0 = performance.now();
const enc = await ort.InferenceSession.create(fs.readFileSync('split/encoder.onnx'), { ...options, externalData: [{ path: 'encoder.data', data: fs.readFileSync('split/encoder.data') }], extra: { session: { disable_prepacking: '1' } } });
const dec = await ort.InferenceSession.create(read('decoder.int8.onnx'), options), join = await ort.InferenceSession.create(read('joiner.int8.onnx'), options); const load = Math.round(performance.now() - l0);
console.log('blank', blank, vocab[blank], enc.inputNames.join(), dec.inputNames.join(), dec.outputNames.join(), join.inputNames.join()); const PAST = enc.inputNames.includes('prompt_index') ? 56 : 70;
const decode = async (token, states) => { const [, , one, two] = dec.inputNames; const r = await dec.run({ targets: T('int32', Int32Array.of(token), [1, 1]), target_length: T('int32', Int32Array.of(1), [1]), [one]: states[0], [two]: states[1] }); return { out: r[dec.outputNames[0]], states: [r[dec.outputNames[2]], r[dec.outputNames[3]]] }; };
const { out, frames } = features(x); const times = [], decoding = [], cpu = [], said = [];
let channel = T('float32', new Float32Array(24 * PAST * 1024), [1, 24, PAST, 1024]), time = T('float32', new Float32Array(24 * 1024 * 8), [1, 24, 1024, 8]), len = T('int64', BigInt64Array.of(0n), [1]);
const zero = () => T('float32', new Float32Array(2 * 640), [2, 1, 640]); let state = await decode(blank, [zero(), zero()]);
for (let round = 0; round < 3; round++) for (let f = 0; f + WINDOW_FRAMES <= frames; f += SHIFT) {
  const chunk = new Float32Array(MELS * WINDOW_FRAMES); for (let m = 0; m < MELS; m++) chunk.set(out.subarray(m * frames + f, m * frames + f + WINDOW_FRAMES), m * WINDOW_FRAMES);
  const c = process.cpuUsage(), s = performance.now();
  const r = await enc.run({ audio_signal: T('float32', chunk, [1, MELS, WINDOW_FRAMES]), length: T('int64', BigInt64Array.of(BigInt(WINDOW_FRAMES)), [1]), cache_last_channel: channel, cache_last_time: time, cache_last_channel_len: len, ...(PAST === 56 ? { prompt_index: T('int64', BigInt64Array.of(0n), [1]) } : {}) });
  const e = performance.now(); channel = r.cache_last_channel_next; time = r.cache_last_time_next; len = r.cache_last_channel_next_len;
  const [, dim, steps] = r.outputs.dims, places = Math.min(steps, Number(r.encoded_lengths.data[0])), frame = new Float32Array(dim);
  for (let p = 0; p < places; p++) { for (let d = 0; d < dim; d++) frame[d] = r.outputs.data[d * steps + p];
    for (let k = 0; k < 10; k++) { const logits = (await join.run({ encoder_outputs: T('float32', frame, [1, dim, 1]), decoder_outputs: state.out })).outputs.data; let best = 0; for (let i = 1; i < logits.length; i++) if (logits[i] > logits[best]) best = i; if (best === blank) break; if (round === 0) said.push(best); state = await decode(best, state.states); } }
  const u = process.cpuUsage(c); times.push(e - s); decoding.push(performance.now() - e); cpu.push((u.user + u.system) / 1000);
}
console.log(JSON.stringify({ os: process.platform, arch: process.arch, cpu: os.cpus()[0].model, cores: os.cpus().length, threads, load, chunkMs: Math.round(mid(times)), worst: Math.round(Math.max(...times)), decodeMs: Math.round(mid(decoding)), cpuMsPerChunk: Math.round(mid(cpu)), percentOfRealTime: Math.round((100 * (mid(times) + mid(decoding))) / 560), rssMB: Math.round(process.memoryUsage().rss / 1e6), text: said.map((i) => vocab[i]).join('').replaceAll('▁', ' ').trim() })); process.exit(0);
