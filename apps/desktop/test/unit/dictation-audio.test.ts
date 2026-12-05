/** The audio main holds for a dictation (S21, main/dictation/audio.ts): its limits, its pieces, and that it's wiped. */
import { DICTATION_MAX_SECONDS, DICTATION_PIECE_SECONDS, DICTATION_RATE, dictationBuilt, DICTATION_RELEASED, dictationThreads } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { HeldAudio } from '../../src/main/dictation/audio';

const RATE = DICTATION_RATE;
const PIECE = DICTATION_PIECE_SECONDS * RATE;
const MAX = DICTATION_MAX_SECONDS * RATE;

/** Speech-like noise with pauses: `loud` seconds of sound, then `quiet` of near silence, over and over. */
function speech(seconds: number, loud = 3, quiet = 0.4): Int16Array {
  let seed = 11;
  return Int16Array.from({ length: Math.round(seconds * RATE) }, (_, i) => {
    seed = (seed * 16807) % 2147483647;
    const on = (i / RATE) % (loud + quiet) < loud;
    return ((seed / 2147483647) * 2 - 1) * (on ? 12000 : 20);
  });
}

/** Held as the capture view sends it: messages of `size` samples. */
function held(samples: Int16Array, size = 1600): HeldAudio {
  const audio = new HeldAudio();
  for (let at = 0; at < samples.length; at += size) audio.append(samples.slice(at, at + size));
  return audio;
}

/** Every piece, as the session takes them: while it's growing, then at the end. */
function pieces(samples: Int16Array, size: number): [number, number][] {
  const audio = new HeldAudio();
  const out: [number, number][] = [];
  let from = 0;
  const take = (over: boolean) => {
    for (let end = audio.pieceEnd(from, over); end !== null; end = audio.pieceEnd(from, over)) {
      out.push([from, end]);
      from = end;
    }
  };
  for (let at = 0; at < samples.length; at += size) {
    audio.append(samples.slice(at, at + size));
    take(false);
  }
  take(true);
  return out;
}

describe('held audio', () => {
  it.each<[string, unknown, string]>([
    ['samples', new Int16Array(1600), 'ok'],
    ['one sample', new Int16Array(1), 'ok'],
    ['a second, the most', new Int16Array(RATE), 'ok'],
    ['more than a second', new Int16Array(RATE + 1), 'bad'],
    ['none', new Int16Array(0), 'bad'],
    ['bytes', new Uint8Array(3200), 'bad'],
    ['floats', new Float32Array(1600), 'bad'],
    ['an ArrayBuffer', new ArrayBuffer(3200), 'bad'],
    ['a list', Array.from({ length: 10 }, () => 1), 'bad'],
    ['something that says it has a length', { length: 10 }, 'bad'],
    ['words', 'hello', 'bad'],
    ['nothing', null, 'bad'],
  ])('%s', (_what, message, outcome) => {
    const audio = new HeldAudio();
    expect(audio.append(message)).toBe(outcome);
    expect(audio.length).toBe(outcome === 'ok' ? (message as Int16Array).length : 0);
  });

  it('two minutes and no more, to the sample', () => {
    const audio = new HeldAudio();
    const second = new Int16Array(RATE).fill(7);
    for (let i = 1; i < DICTATION_MAX_SECONDS; i++) expect(audio.append(second)).toBe('ok');
    expect(audio.append(new Int16Array(RATE - 10).fill(7))).toBe('ok');
    expect(audio.append(second)).toBe('full');
    expect(audio.length).toBe(MAX);
    expect(audio.append(second)).toBe('full');
    expect(audio.length).toBe(MAX);
    expect(audio.copy(MAX - 3, MAX + 100)).toEqual(Int16Array.of(7, 7, 7));
  });

  it('keeps what it was given as it grows, whatever the messages’ sizes', () => {
    const samples = speech(47);
    // As bytes: a minute of samples one by one took seconds on CI.
    const bytes = (s: Int16Array) => Buffer.from(s.buffer, s.byteOffset, s.byteLength);
    for (const size of [160, 4096, RATE]) expect(bytes(held(samples, size).copy(0, samples.length)).equals(bytes(samples)), String(size)).toBe(true);
  });

  it('hands out copies: an engine’s can’t change it, and wiping doesn’t reach one that’s out', () => {
    const audio = held(Int16Array.of(1, 2, 3));
    const copy = audio.copy(0, 3);
    copy[0] = 99;
    expect(audio.copy(0, 3)).toEqual(Int16Array.of(1, 2, 3));
    audio.wipe();
    expect(copy).toEqual(Int16Array.of(99, 2, 3));
  });

  it('wiped: overwritten, the arrays it outgrew too, and empty', () => {
    const real = Int16Array.prototype.set;
    const seen = new Set<ArrayBufferLike>();
    // Every array it ever kept samples in.
    Int16Array.prototype.set = function (this: Int16Array, ...args: Parameters<typeof real>) {
      seen.add(this.buffer);
      return real.apply(this, args);
    };
    let audio: HeldAudio;
    try {
      audio = held(new Int16Array(35 * RATE).fill(5));
    } finally {
      Int16Array.prototype.set = real;
    }
    expect(seen.size).toBeGreaterThan(1);
    audio.wipe();
    expect(audio.length).toBe(0);
    expect(audio.peak()).toBe(0);
    for (const buffer of seen) expect(new Int16Array(buffer).some((v) => v !== 0)).toBe(false);
  });

  it('the loudest sample, for "nothing heard"', () => {
    expect(new HeldAudio().peak()).toBe(0);
    expect(held(Int16Array.of(0, -16384, 100)).peak()).toBe(0.5);
    expect(held(Int16Array.of(-32768)).peak()).toBe(1);
  });
});

describe('pieces', () => {
  it.each([0.1, 5, 9.99, 10, 10.01, 20, 33, 60, 119.9, 120])('%s s: everything once, in order, none over 10 s, whatever the messages’ sizes', (seconds) => {
    const samples = speech(seconds);
    const all = [160, 1600, RATE].map((size) => pieces(samples, size));
    for (const list of all) {
      expect(list[0]![0]).toBe(0);
      expect(list.at(-1)![1]).toBe(samples.length);
      for (const [i, [from, end]] of list.entries()) {
        expect(end - from).toBeGreaterThan(0);
        expect(end - from).toBeLessThanOrEqual(PIECE);
        if (i > 0) expect(from).toBe(list[i - 1]![1]);
      }
      // How it arrived makes no difference.
      expect(list).toEqual(all[0]);
    }
  });

  it('cut in a pause, when there’s one to cut in', () => {
    const samples = speech(60);
    for (const [, end] of pieces(samples, 1600).slice(0, -1)) {
      const around = samples.subarray(end - RATE / 20, end + RATE / 20);
      expect(Math.max(...around.map(Math.abs)), `at ${(end / RATE).toFixed(2)} s`).toBeLessThan(50);
    }
  });

  it('waits while a piece may still grow', () => {
    const audio = held(speech(DICTATION_PIECE_SECONDS));
    expect(audio.pieceEnd(0, false)).toBeNull();
    expect(audio.pieceEnd(0, true)).toBe(PIECE);
    audio.append(new Int16Array(1));
    expect(audio.pieceEnd(0, false)).toBeGreaterThanOrEqual(PIECE / 2);
    expect(new HeldAudio().pieceEnd(0, true)).toBeNull();
  });

  it('no pauses at all, and pure silence: still at most 10 s', () => {
    for (const samples of [new Int16Array(50 * RATE).fill(9000), new Int16Array(50 * RATE)]) {
      for (const [from, end] of pieces(samples, 1600)) expect(end - from).toBeLessThanOrEqual(PIECE);
    }
  });
});

describe('the engine’s threads', () => {
  it.each([[1, 1], [2, 1], [3, 2], [4, 3], [8, 3], [128, 3], [0, 1], [NaN, 1]])('%s cores: %s', (cores, threads) => expect(dictationThreads(cores)).toBe(threads));
});

describe('the release switch', () => {
  it('off in packaged builds until it’s on; development builds have it', () => {
    expect(DICTATION_RELEASED).toBe(true);
    expect(dictationBuilt({ packaged: true })).toBe(true);
    expect(dictationBuilt({ packaged: true }, false)).toBe(false);
    expect(dictationBuilt({ packaged: false })).toBe(true);
    expect(dictationBuilt({ packaged: true }, true)).toBe(true);
  });
});
