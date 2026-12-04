/**
 * The steps of sound the engine that writes as you talk is given (S21, #724). Each is all the model needs for the next 1.12 s of words
 * (renderer/dictation-engine/live.ts), and no more, so its words come as soon as they can: the first 0.7 s after you start.
 *
 * - **Half a second of silence first,** or the first word is more often wrong (evidence.md).
 * - **What came before goes with each:** the five steps the model remembers. An engine that has just started, after a crash or for *Try
 *   again*, hears them first, and what it writes for them is nobody's: those words are in the box.
 * - **The last one is filled up with silence,** with enough of it for a last word to be over.
 */
import { DICTATION_RATE, LIVE_FRAMES, LIVE_SHIFT } from '@chord/core';

/** 10 ms. */
const FRAME = DICTATION_RATE / 100;
export const STEP = LIVE_SHIFT * FRAME;
/** What the first takes: its last frame looks 12.5 ms ahead. */
const FIRST = (LIVE_FRAMES - 1) * FRAME + DICTATION_RATE / 80;
export const LEAD = DICTATION_RATE / 2;
/** Silence after the last sound, at least. */
export const TAIL = DICTATION_RATE / 2;
/** How many steps the model remembers: 70 places of 80 ms. */
const REMEMBERS = 5;

/** Where step `n` ends in what's been heard (it starts where the last one ended). */
export const stepEnd = (n: number): number => FIRST - LEAD + n * STEP;

/** Whether step `n` of a dictation with `length` samples so far is all there. `over`: there will be no more, so it's filled up, until the silence after the last sound has been in one. */
export function stepCame(n: number, length: number, over: boolean): boolean {
  if (length === 0) return false;
  return over ? n === 0 || stepEnd(n - 1) < length + TAIL : stepEnd(n) <= length;
}

/** The sound of step `n`, and of the steps before it that the model remembers. Where there's none it's silent. */
export function stepSound(n: number, length: number, copy: (from: number, to: number) => Int16Array): { samples: Int16Array; before: Int16Array } {
  const sound = (start: number, end: number): Int16Array => {
    const all = new Int16Array(end - start);
    const from = Math.max(0, start);
    const to = Math.min(end, length);
    if (from < to) all.set(copy(from, to), from - start);
    return all;
  };
  const from = n === 0 ? -LEAD : stepEnd(n - 1);
  return { samples: sound(from, stepEnd(n)), before: sound(n === 0 ? from : Math.max(0, n - REMEMBERS) * STEP - LEAD, from) };
}
