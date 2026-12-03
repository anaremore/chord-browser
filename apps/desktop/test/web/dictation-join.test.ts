/** Main's steps (main/dictation/steps.ts) given to the worker's writer (live.ts): together they're what one pass over the whole sound hears, bit for bit. From Fable's review of #810. */
import { LIVE_FRAMES } from '@chord/core';
import { expect, it } from 'vitest';
import { LEAD, STEP, stepCame, stepEnd, stepSound, TAIL } from '../../src/main/dictation/steps';
import { bands } from '../../src/renderer/dictation-engine/features';
import { writer, type LiveModel } from '../../src/renderer/dictation-engine/live';

let seed = 7;
const noise = (length: number) => Int16Array.from({ length }, () => ((seed = (seed * 16807) % 2147483647) % 20_000) - 10_000);
const same = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((value, i) => value === b[i]);

function ear() {
  const heard: { data: Float32Array; memory: number | null }[] = [];
  const own: LiveModel<number, string> = {
    hear: (data, memory) => (heard.push({ data, memory }), Promise.resolve({ places: 14, memory: (memory ?? 0) + 1 })),
    expect: (token, state) => Promise.resolve(`${state ?? ''}${token} `),
    forget: () => undefined, score: () => Promise.resolve([0, 1]),
  };
  return { heard, ...writer(own, 1) };
}

it.each([1, 1600, 3400, 3401, stepEnd(0), stepEnd(0) + 1, stepEnd(3) - TAIL, stepEnd(3) - TAIL + 1, 8 * 16_000 + 123])('%d samples: each step is heard once, as all of it', async (length) => {
  const sound = noise(length);
  const copy = (from: number, to: number) => sound.slice(from, to);
  let steps = 0;
  while (stepCame(steps, length, true)) steps++;
  const whole = new Int16Array(LEAD + stepEnd(steps - 1) + 400);
  whole.set(sound, LEAD);
  const e = ear();
  for (let n = 0; n < steps; n++) {
    await e.write({ session: 1, piece: n, ...stepSound(n, length, copy) });
    expect([e.heard.length, e.heard[n]!.memory]).toEqual([n + 1, n || null]);
    expect(same(e.heard[n]!.data, bands(whole, LIVE_FRAMES, n * STEP)), `step ${n}`).toBe(true);
  }
  expect(LEAD + stepEnd(steps - 1)).toBeGreaterThanOrEqual(LEAD + length + TAIL);
});

it.each([1, 3, 5, 6, 12])('a new engine at step %d hears the five before it, and that step as the first engine did', async (n) => {
  const length = 20 * 16_000;
  const sound = noise(length);
  const whole = new Int16Array(LEAD + length + 20_000);
  whole.set(sound, LEAD);
  const e = ear();
  await e.write({ session: 2, piece: n, ...stepSound(n, length, (from, to) => sound.slice(from, to)) });
  expect(e.heard).toHaveLength(Math.min(n, 5) + 1);
  expect(same(e.heard.at(-1)!.data, bands(whole, LIVE_FRAMES, n * STEP))).toBe(true);
});

it('what it remembers goes when it’s told that the dictation is over', async () => {
  const sound = noise(8 * 16_000);
  const step = (n: number) => ({ session: 1, piece: n, ...stepSound(n, sound.length, (from, to) => sound.slice(from, to)) });
  const e = ear();
  await e.write(step(0));
  e.forget();
  await e.write(step(1));
  expect(e.heard.map(({ memory }) => memory)).toEqual([null, null, 1]);
});
