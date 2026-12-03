/**
 * Whether anyone speaks in a piece of sound (S21, plan.md: *Invented words*). The engine writes a word or two for some noise with nobody
 * talking (*Yeah.*, *Mm-hmm.*), and is as sure of them as of real ones. So this listens first, and a piece with no speech isn't given to it.
 *
 * The detector is Silero VAD v6 (speech.onnx, MIT): for each 32 ms, how likely it is that someone speaks, from 0 to 1. **Once is enough,**
 * and the limit is low, since leaving out what someone said is the worse mistake. Measured: at 0.15 it left out all 15 of 252 noises the
 * engine wrote words for, and none of 776 pieces of speech, 324 of them made 20 or 30 dB softer. The least sure of those was 0.24.
 */

/** Samples at a time, and those from before that go with them. */
const FRAME = 512;
const BEFORE = 64;
/** What it remembers from one frame to the next. */
export const MEMORY = [2, 1, 128] as const;

export const SPEECH = 0.15;

/** The detector on one frame, with the last one's memory: how likely speech is, and what it remembers now. */
export type Detect = (frame: Float32Array, memory: Float32Array) => Promise<{ likely: number; memory: Float32Array }>;

/** True at the first frame that may be speech. The end of the sound is made whole with silence. */
export async function hasSpeech(samples: Int16Array, detect: Detect): Promise<boolean> {
  let memory: Float32Array = new Float32Array(MEMORY[0] * MEMORY[2]);
  // A frame of its own each time: the runtime may keep it.
  let last = new Float32Array(BEFORE);
  for (let at = 0; at < samples.length; at += FRAME) {
    const frame = new Float32Array(BEFORE + FRAME);
    frame.set(last);
    for (let i = 0; i < FRAME && at + i < samples.length; i++) frame[BEFORE + i] = samples[at + i]! / 32768;
    last = frame.slice(FRAME);
    const out = await detect(frame, memory);
    // Not a number is no answer, and what isn't known to be noise is written down.
    if (!(out.likely < SPEECH)) return true;
    memory = out.memory;
  }
  return false;
}
