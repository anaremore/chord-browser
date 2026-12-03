/** Writing as you talk (S21, #724): the steps the streaming model hears, what it remembers between them, and starting over in the middle. */
import { DICTATION_RATE, LIVE_FRAMES, LIVE_SHIFT } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { bands, MELS } from '../../src/renderer/dictation-engine/features';
import { writer, type LiveModel, type Step } from '../../src/renderer/dictation-engine/live';

const STEP = (LIVE_SHIFT * DICTATION_RATE) / 100;
const FIRST = 19_400;
let seed = 5;
const SOUND = Int16Array.from({ length: FIRST + 11 * STEP }, () => (((seed = (seed * 16807) % 2147483647) % 20_000) - 10_000));
const end = (n: number) => FIRST + n * STEP;
/** Step `n` of it, and the `back` steps before. */
const step = (n: number, back = 5, session = 1): Step => ({ session, piece: n, samples: SOUND.slice(n === 0 ? 0 : end(n - 1), end(n)), before: SOUND.slice(Math.max(0, n - back) * STEP, n === 0 ? 0 : end(n - 1)) });

/** A model that says one bit for each step, whose number is which step of the sound it was given, and keeps how many it has heard. */
function model({ fails = () => false, scores }: { fails?: (asked: number) => boolean; scores?: LiveModel<number, string>['score'] } = {}) {
  const heard: { at: number; memory: number | null }[] = [];
  let now = 0;
  const asked: string[] = [];
  let forgot = 0;
  const own: LiveModel<number, string> = {
    forget: () => void forgot++,
    hear(data, memory) {
      expect(data).toHaveLength(MELS * LIVE_FRAMES);
      // Which step it is: compared where no edge is, the frames' own middle.
      now = [...Array(12).keys()].find((n) => {
        const right = bands(SOUND, LIVE_FRAMES, n * STEP);
        for (let t = 2; t < LIVE_FRAMES; t += 7) if (Math.abs(right[60 * LIVE_FRAMES + t]! - data[60 * LIVE_FRAMES + t]!) > 1e-4) return false;
        return true;
      })!;
      heard.push({ at: now, memory });
      if (fails(heard.length)) return Promise.reject(new Error('no'));
      return Promise.resolve({ places: 2, memory: (memory ?? 0) + 1 });
    },
    expect: (token, state) => Promise.resolve(`${state ?? ''}${token} `),
    score:
      scores ??
      ((place, expected) => {
        asked.push(`${place} after ${expected}`);
        const said = expected.trim().split(' ').at(-1) === String(now);
        return Promise.resolve(Array.from({ length: 21 }, (_, i) => (i === (place === 1 && !said ? now : 20) ? 1 : 0)));
      }),
  };
  return { own, heard, asked, forgot: () => forgot, ...writer(own, 20) };
}

describe('writing as you talk', () => {
  it('what was heard goes as it’s forgotten, the model’s last of it too', async () => {
    const m = model();
    await m.write(step(0));
    expect(m.forgot()).toBe(0);
    m.forget();
    expect(m.forgot()).toBe(1);
    // And the next starts over.
    await m.write(step(1));
    expect(m.heard.map(({ memory }) => memory)).toEqual([null, null, 1]);
  });

  it('hears each step once, as soon as it’s there, with what it remembers', async () => {
    const m = model();
    for (let n = 0; n < 12; n++) expect(await m.write(step(n)), String(n)).toEqual([n]);
    expect(m.heard).toEqual(Array.from({ length: 12 }, (_, n) => ({ at: n, memory: n || null })));
    // Each bit is asked for after the ones before it, from every step so far.
    expect(m.asked.at(-1)).toBe('1 after 20 0 1 2 3 4 5 6 7 8 9 10 11 ');
  });

  it('started in the middle: it hears what came before first, and says nothing of it', async () => {
    const m = model();
    expect(await m.write(step(8))).toEqual([8]);
    expect(m.heard.map(({ at }) => at)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(await m.write(step(9))).toEqual([9]);
    expect(m.heard).toHaveLength(7);
    // Early on that’s all there was.
    const early = model();
    expect(await early.write(step(2))).toEqual([2]);
    expect(early.heard.map(({ at }) => at)).toEqual([0, 1, 2]);
  });

  it('another dictation, the same step again, or one that’s missing: it starts over', async () => {
    const m = model();
    await m.write(step(0));
    await m.write(step(1));
    m.heard.length = 0;
    for (const next of [step(2, 5, 2), step(0, 5, 2), step(0, 5, 2), step(3, 5, 2)]) {
      expect(await m.write(next)).toEqual([next.piece]);
      expect(m.heard[0]!.memory).toBeNull();
      m.heard.length = 0;
    }
  });

  it('one that failed: the next doesn’t go on from it', async () => {
    const m = model({ fails: (asked) => asked === 2 });
    await m.write(step(0));
    await expect(m.write(step(1))).rejects.toThrow('no');
    expect(await m.write(step(2))).toEqual([2]);
    expect(m.heard.slice(2).map(({ at, memory }) => [at, memory])).toEqual([[0, null], [1, 1], [2, 2]]);
  });

  it('what a step needs of the sound before it is kept, to the first sample', async () => {
    const heard: Float32Array[] = [];
    const { write } = writer<number, string>({ ...model().own, hear: (data) => (heard.push(data), Promise.resolve({ places: 0, memory: 0 })) }, 20);
    for (let n = 0; n < 3; n++) await write(step(n));
    heard.forEach((data, n) => {
      const right = bands(SOUND, LIVE_FRAMES, n * STEP);
      expect(data.every((value, i) => value === right[i]), String(n)).toBe(true);
    });
  });

  it('a model that won’t move on ends, at ten bits a place', async () => {
    const m = model({ scores: () => Promise.resolve([0, 1, 0]) });
    expect(await writer(m.own, 2).write(step(0))).toEqual(Array(20).fill(1));
  });

  it('sound too short for a step waits for the rest', async () => {
    const m = model();
    const { samples } = step(0);
    expect(await m.write({ session: 1, piece: 0, samples: samples.slice(0, -1), before: new Int16Array() })).toEqual([]);
    expect(await m.write({ session: 1, piece: 1, samples: samples.slice(-1), before: new Int16Array() })).toEqual([0]);
  });
});
