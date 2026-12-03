/** The real speech detector (S21, renderer/dictation-engine/speech.onnx), in Node on the same runtime: what CI has of it without the speech model. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as ort from 'onnxruntime-web/wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import { detectorFrom } from '../../src/renderer/dictation-engine/detector';
import { hasSpeech, SPEECH, speechIn, type Detect } from '../../src/renderer/dictation-engine/speech';
import { aVoice } from '../../src/renderer/dictation-engine/voice';

describe('the real detector', () => {
  let detect: Detect;
  beforeAll(async () => {
    ort.env.wasm.numThreads = 1;
    detect = await detectorFrom(ort, new Uint8Array(readFileSync(resolve(import.meta.dirname, '../../src/renderer/dictation-engine/speech.onnx'))), { executionProviders: ['wasm'] });
  }, 60_000);
  /** The most it's sure of in a sound: it's asked about every frame. */
  const surest = async (samples: Int16Array) => {
    let most = 0;
    await hasSpeech(samples, async (frame, memory) => {
      const out = await detect(frame, memory);
      most = Math.max(most, out.likely);
      return { ...out, likely: 0 };
    });
    return most;
  };
  it('finds a voice, also 30 dB softer, and none in silence or hiss, with room on either side of the limit', async () => {
    const hiss = Int16Array.from({ length: 24_000 }, (_, i) => Math.round(300 * Math.sin(i * i * 0.37)));
    for (const voice of [aVoice(), aVoice(30)]) expect(await surest(voice)).toBeGreaterThan(0.5);
    for (const none of [new Int16Array(24_000), hiss]) expect(await surest(none)).toBeLessThan(0.1);
    expect([await speechIn(aVoice(30), detect), await speechIn(hiss, detect)]).toEqual([true, false]);
    expect(SPEECH).toBe(0.15);
  }, 30_000);
});
