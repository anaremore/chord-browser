/** The speech detector's model (speech.onnx) as `speech.ts` asks for it. The runtime is given, so the tests run the same file in Node. */
import type * as Ort from 'onnxruntime-web/wasm';
import { MEMORY, type Detect } from './speech';

export async function detectorFrom(ort: typeof Ort, file: Uint8Array, options: Ort.InferenceSession.SessionOptions): Promise<Detect> {
  const session = await ort.InferenceSession.create(file, options);
  const rate = new ort.Tensor('int64', BigInt64Array.of(16_000n), []);
  return async (frame, memory) => {
    const out = await session.run({ input: new ort.Tensor('float32', frame, [1, frame.length]), state: new ort.Tensor('float32', memory, MEMORY), sr: rate });
    return { likely: (out['output']!.data as Float32Array)[0]!, memory: out['stateN']!.data as Float32Array };
  };
}
