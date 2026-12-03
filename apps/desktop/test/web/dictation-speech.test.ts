/** Whether anyone speaks in a piece (S21, renderer/dictation-engine/speech.ts), with the detector faked. dictation-detector.test.ts has the real one. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DETECT_MS, hasSpeech, SPEECH, speechIn, type Detect } from '../../src/renderer/dictation-engine/speech';

/** Says `likely` for each frame in turn, and keeps what it's given. */
function detector(likely: number[]) {
  const given: { frame: Float32Array; memory: Float32Array }[] = [];
  const detect: Detect = (frame, memory) => {
    given.push({ frame, memory });
    return Promise.resolve({ likely: likely[given.length - 1] ?? 0, memory: new Float32Array(256).fill(given.length) });
  };
  return { given, detect };
}

it('every sample once, with the 64 before it, the last frame made whole with silence, and its memory passed on', async () => {
  const samples = Int16Array.from({ length: 1200 }, (_, i) => i + 1);
  const { given, detect } = detector([]);
  expect(await hasSpeech(samples, detect)).toBe(false);
  expect(given).toHaveLength(3);
  const sound = [...new Float32Array(64), ...Float32Array.from(samples, (v) => v / 32768), ...new Float32Array(3 * 512 - 1200)];
  given.forEach(({ frame }, i) => expect([...frame]).toEqual(sound.slice(i * 512, i * 512 + 576)));
  expect(given.map(({ memory }) => [memory.length, memory[0]])).toEqual([[256, 0], [256, 1], [256, 2]]);
});

it('once, at the limit, is enough, and nothing after it is looked at', async () => {
  const sound = new Int16Array(512 * 5);
  for (const [likely, speech, frames] of [[[0.1, SPEECH], true, 2], [[SPEECH - 0.001, 0.1, 0.1, 0.1, 0.1], false, 5], [[0, 0, 0, 0, 0.9], true, 5], [[0, Number.NaN], true, 2], [[0, 0, -1], true, 3]] as const) {
    const { given, detect } = detector([...likely]);
    expect([await hasSpeech(sound, detect), given.length]).toEqual([speech, frames]);
  }
});

describe('whether there’s speech, as far as can be told', () => {
  afterEach(() => void vi.useRealTimers());
  const sound = new Int16Array(1024);
  it('only a detector that’s sure says there’s none', async () => {
    expect(await speechIn(sound, detector([]).detect)).toBe(false);
    expect(await speechIn(sound, detector([0, 1]).detect)).toBe(true);
    expect(await speechIn(sound, null)).toBe(true);
    expect(await speechIn(sound, () => Promise.reject(new Error('no')))).toBe(true);
    expect(await speechIn(sound, () => { throw new Error('no'); })).toBe(true);
    // In the middle of it.
    let frames = 0;
    expect(await speechIn(sound, () => (++frames === 2 ? Promise.reject(new Error('no')) : Promise.resolve({ likely: 0, memory: new Float32Array(256) })))).toBe(true);
  });
  it('one that’s so slow that no timer runs meanwhile: it’s speech once the time is over', async () => {
    const now = vi.spyOn(performance, 'now');
    let clock = 0;
    now.mockImplementation(() => clock);
    let frames = 0;
    // Each frame takes a second of this very thread.
    const slow: Detect = () => ((clock += 1000), frames++, Promise.resolve({ likely: 0, memory: new Float32Array(256) }));
    expect([await speechIn(new Int16Array(512 * 30), slow), frames]).toEqual([true, DETECT_MS / 1000 + 1]);
    frames = 0;
    expect([await speechIn(new Int16Array(512 * 10), slow), frames]).toEqual([false, 10]);
    now.mockRestore();
  });
  it('one that never answers is waited for so long, and no longer', async () => {
    vi.useFakeTimers();
    let speech: boolean | null = null;
    void speechIn(sound, () => new Promise(() => undefined)).then((answer) => (speech = answer));
    await vi.advanceTimersByTimeAsync(DETECT_MS - 1);
    expect(speech).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(speech).toBe(true);
    // One that has answered leaves no timer.
    await speechIn(sound, detector([]).detect);
    expect(vi.getTimerCount()).toBe(0);
  });
});
