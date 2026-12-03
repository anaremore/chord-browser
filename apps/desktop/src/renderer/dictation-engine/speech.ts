/**
 * Whether anyone speaks in a piece of sound (S21, plan.md: *Invented words*). The engine writes a word or two for some noise with nobody
 * talking (*Yeah.*, *Mm-hmm.*), and is as sure of them as of real ones. So this listens too, and the words of a piece with no speech in it aren't put in
 * the box. They're offered, since it may have been a whisper (main/dictation/session.ts).
 *
 * The detector is Silero VAD v6 (speech.onnx, MIT): for each 32 ms, how likely it is that someone speaks, from 0 to 1. **Once is enough,**
 * and the limit is low, since leaving out what someone said is the worse mistake. Measured: at 0.15 it left out all 15 of 252 noises the
 * engine wrote words for, and no words of 776 clips of speech, 324 of them made 20 or 30 dB softer. Some single whispered words are under it.
 */

/** Samples at a time, and those from before that go with them. */
const FRAME = 512;
const BEFORE = 64;
/** What it remembers from one frame to the next. */
export const MEMORY = [2, 1, 128] as const;

export const SPEECH = 0.15;

/** The longest the detector is waited for, in ms. A 10 s piece took at most 0.3 s. */
export const DETECT_MS = 10_000;

/** The detector on one frame, with the last one's memory: how likely speech is, and what it remembers now. */
export type Detect = (frame: Float32Array, memory: Float32Array) => Promise<{ likely: number; memory: Float32Array }>;

/** True at the first frame that may be speech. The end of the sound is made whole with silence. */
export async function hasSpeech(samples: Int16Array, detect: Detect): Promise<boolean> {
  const until = performance.now() + DETECT_MS;
  let memory: Float32Array = new Float32Array(MEMORY[0] * MEMORY[2]);
  // A frame of its own each time: the runtime may keep it.
  let last = new Float32Array(BEFORE);
  for (let at = 0; at < samples.length; at += FRAME) {
    const frame = new Float32Array(BEFORE + FRAME);
    frame.set(last);
    for (let i = 0; i < FRAME && at + i < samples.length; i++) frame[BEFORE + i] = samples[at + i]! / 32768;
    last = frame.slice(FRAME);
    const out = await detect(frame, memory);
    // Too slow. Looked at here: the runtime works on this very thread, and no timer runs between its frames.
    if (performance.now() > until) return true;
    // Neither a number nor one from 0 is an answer, and what isn't known to be noise is written down.
    if (!(out.likely >= 0 && out.likely < SPEECH)) return true;
    memory = out.memory;
  }
  return false;
}

/** Whether there's speech in a piece, as far as can be told. Only false when the detector is sure there's none: not when it isn't there (null), fails or never answers. */
export async function speechIn(samples: Int16Array, detect: Detect | null): Promise<boolean> {
  if (!detect) return true;
  let late: ReturnType<typeof setTimeout> | undefined;
  // One that never answers at all.
  const waited = new Promise<boolean>((resolve) => (late = setTimeout(() => resolve(true), DETECT_MS)));
  try {
    return await Promise.race([hasSpeech(samples, detect), waited]);
  } catch {
    return true;
  } finally {
    clearTimeout(late);
  }
}
