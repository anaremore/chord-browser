/**
 * Sound to what the models' encoders read (S21, webassembly.md): how strong each of 128 pitch bands is, every hundredth of
 * a second. It's NVIDIA NeMo's own recipe for both models, step for step, so it isn't tuned to anything here. Parakeet's are levelled
 * over the whole clip (`features`); the one that writes as you talk takes them as they are (`bands`), since it never has a whole clip.
 * `features.py` beside its test makes the numbers it's held to, with other people's code.
 */
import { DICTATION_RATE } from '@chord/core';

export const MELS = 128;
/** Samples between two frames: 10 ms. */
export const HOP = 160;
/** Samples a frame looks at, 25 ms. */
const WINDOW = 400;
const FFT = 512;
const BINS = FFT / 2 + 1;

/** One clip's features: `data` is [MELS, frames], each band one row. Frames from `used` on are padding, and 0. */
export interface Features {
  data: Float32Array;
  frames: number;
  used: number;
}

/** The mel scale librosa and NeMo use (Slaney's): straight up to 1 kHz, logarithmic above. */
const toMel = (hz: number): number => (hz < 1000 ? (3 * hz) / 200 : 15 + (27 * Math.log(hz / 1000)) / Math.log(6.4));
const toHz = (mel: number): number => (mel < 15 ? (200 * mel) / 3 : 1000 * Math.exp(((mel - 15) * Math.log(6.4)) / 27));

/** For each band, the transform's bins that are in it and how much each counts, as first bin and weights. */
const BANDS = Array.from({ length: MELS }, (_, band) => {
  const edge = (i: number) => toHz((toMel(DICTATION_RATE / 2) * i) / (MELS + 1));
  const [low, middle, high] = [edge(band), edge(band + 1), edge(band + 2)];
  const weights = Array.from({ length: BINS }, (_, bin) => {
    const hz = (bin * DICTATION_RATE) / FFT;
    return (Math.max(0, Math.min((hz - low) / (middle - low), (high - hz) / (high - middle))) * 2) / (high - low);
  });
  const first = weights.findIndex((w) => w > 0);
  return { first, weights: Float64Array.from(weights.slice(first, weights.findLastIndex((w) => w > 0) + 1)) };
});

const HANN = Float64Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WINDOW - 1)));
const COS = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT));
const SIN = Float64Array.from({ length: FFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FFT));
/** Each index with its nine bits the other way round: the order the transform starts from. */
const SWAPPED = Uint16Array.from({ length: FFT }, (_, i) => {
  let out = 0;
  for (let bit = 0; bit < 9; bit++) out |= ((i >> bit) & 1) << (8 - bit);
  return out;
});

/** A Fourier transform of 512 values, in place. */
function transform(re: Float64Array, im: Float64Array): void {
  for (let i = 0; i < FFT; i++) {
    const j = SWAPPED[i]!;
    if (j > i) [re[i], re[j], im[i], im[j]] = [re[j]!, re[i]!, im[j]!, im[i]!];
  }
  for (let half = 1; half < FFT; half *= 2) {
    const step = FFT / (2 * half);
    for (let at = 0; at < FFT; at += 2 * half) {
      for (let k = 0; k < half; k++) {
        const [c, s, a, b] = [COS[k * step]!, SIN[k * step]!, at + k, at + k + half];
        const x = re[b]! * c - im[b]! * s;
        const y = re[b]! * s + im[b]! * c;
        re[b] = re[a]! - x;
        im[b] = im[a]! - y;
        re[a]! += x;
        im[a]! += y;
      }
    }
  }
}

/** Each band across the clip, moved to an average of 0 and a spread of 1, so how loud you are hardly matters. */
function level(data: Float32Array, frames: number, used: number): void {
  for (let band = 0; band < MELS; band++) {
    const row = data.subarray(band * frames, (band + 1) * frames);
    let sum = 0;
    for (let t = 0; t < used; t++) sum += row[t]!;
    const mean = sum / used;
    let spread = 0;
    for (let t = 0; t < used; t++) spread += (row[t]! - mean) ** 2;
    const deviation = Math.sqrt(spread / (used - 1)) + 1e-5;
    for (let t = 0; t < frames; t++) row[t] = t < used ? (row[t]! - mean) / deviation : 0;
  }
}

/** The samples before and after a frame's middle that it needs: half a window, and the one before. */
export const FRAME_BEFORE = WINDOW / 2 + 1;
export const FRAME_AFTER = WINDOW / 2;

/** `frames` frames, the first of them with its middle at sample `from` of the sound. */
export function bands(samples: Int16Array, frames: number, from = 0): Float32Array {
  const data = new Float32Array(MELS * frames);
  const re = new Float64Array(FFT);
  const im = new Float64Array(FFT);
  const power = new Float64Array(BINS);
  for (let t = 0; t < frames; t++) {
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < WINDOW; i++) {
      const at = from + t * HOP - WINDOW / 2 + i;
      // Higher pitches are made stronger (each sample less 0.97 of the one before). Outside the clip it's silent.
      if (at < 0 || at >= samples.length) continue;
      const value = at === 0 ? samples[0]! : samples[at]! - 0.97 * samples[at - 1]!;
      re[i] = (value / 32768) * HANN[i]!;
    }
    transform(re, im);
    for (let bin = 0; bin < BINS; bin++) power[bin] = re[bin]! ** 2 + im[bin]! ** 2;
    for (let band = 0; band < MELS; band++) {
      const { first, weights } = BANDS[band]!;
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += power[first + i]! * weights[i]!;
      data[band * frames + t] = Math.log(sum + 2 ** -24);
    }
  }
  return data;
}

/** A clip's features, or null for one too short to have two frames (20 ms): there's no word in that. */
export function features(samples: Int16Array): Features | null {
  const frames = Math.floor(samples.length / HOP) + 1;
  const used = frames - 1;
  if (used < 2) return null;
  const data = bands(samples, frames);
  level(data, frames, used);
  return { data, frames, used };
}
