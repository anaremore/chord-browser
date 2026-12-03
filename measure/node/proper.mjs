// The proper features and decoding around the model. `log` gets every answer, to record a fixture.
import { features, MELS } from '../proper/features.mjs';
import { findTokens, readTokens, toText } from '../proper/words.mjs';
export async function load(ort, { encoder, decoder, joiner, tokens: list }, more = {}) {
  const o = { executionProviders: [more.provider ?? 'wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false };
  delete more.provider;
  const enc = await ort.InferenceSession.create(encoder, { ...o, ...more });
  const dec = await ort.InferenceSession.create(decoder, o), join = await ort.InferenceSession.create(joiner, o);
  const tokens = readTokens(list), blank = tokens.length - 1;
  const T = (type, data, dims) => new ort.Tensor(type, data, dims);
  return { tokens, blank, async write(int16, log) {
    const f = features(int16);
    if (!f) return { text: '' };
    const r = await enc.run({ [enc.inputNames[0]]: T('float32', f.data, [1, MELS, f.frames]), [enc.inputNames[1]]: T('int64', BigInt64Array.of(BigInt(f.used)), [1]) });
    const e = r[enc.outputNames[0]], [, dim, steps] = e.dims, places = Math.min(steps, Number(r[enc.outputNames[1]].data[0]));
    const frame = new Float32Array(dim);
    const said = await findTokens({
      async expect(token, state) {
        const feeds = { [dec.inputNames[0]]: T('int32', Int32Array.of(token), [1, 1]), [dec.inputNames[1]]: T('int32', Int32Array.of(1), [1]) };
        dec.inputNames.slice(2).forEach((n, i) => (feeds[n] = state ? state.keep[i] : T('float32', new Float32Array(1280), [2, 1, 640])));
        const d = await dec.run(feeds);
        return { out: d[dec.outputNames[0]], keep: dec.outputNames.slice(2).map((n) => d[n]), n: (state?.n ?? -1) + 1 };
      },
      async score(place, s) {
        for (let d = 0; d < dim; d++) frame[d] = e.data[d * steps + place];
        const l = (await join.run({ [join.inputNames[0]]: T('float32', frame, [1, dim, 1]), [join.inputNames[1]]: s.out }))[join.outputNames[0]].data;
        log?.(place, s.n, l);
        return l;
      },
    }, places, blank);
    return { text: toText(said, tokens), said, places };
  } };
}
