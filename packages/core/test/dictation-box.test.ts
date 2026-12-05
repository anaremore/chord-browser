/** The message box's side of dictation (S21): the shortcut's keys, and where the words go. */
import { describe, expect, it } from 'vitest';
import { DICTATION_TAP_MS, ended, heldKey, withLate, wordsAt, type HeldKey, type HeldKeyEvent } from '../src/dictation';

const IDLE: HeldKey = { letter: false, since: null };
type Key = Partial<HeldKeyEvent> & Pick<HeldKeyEvent, 'type' | 'code'>;
const COMBO = { ctrl: true, shift: true };

/** Plays keys, and lists what each said; a `!` is one the box doesn't see. It listens from a start until done or letting go. */
function play(...keys: Key[]): string[] {
  let held = IDLE;
  let on = false;
  return keys.map((key) => {
    const next = heldKey(held, { ctrl: false, shift: false, alt: false, meta: false, repeat: false, at: 0, ...key }, on);
    held = next.held;
    if (next.say) on = next.say === 'start';
    return (next.say ?? '-') + (next.swallow ? '!' : '');
  });
}
const down = (more: Partial<HeldKeyEvent> = {}): Key => ({ type: 'down', code: 'KeyD', ...COMBO, ...more });
const up = (code: string, at: number, more: Partial<HeldKeyEvent> = {}): Key => ({ type: 'up', code, at, ...more });
const LONG = DICTATION_TAP_MS + 1;

describe('the held shortcut', () => {
  it('held: letting go of any part of it is done, once', () => {
    for (const first of ['KeyD', 'ControlLeft', 'ShiftRight']) {
      expect(play(down(), down({ repeat: true, at: 100 }), up(first, LONG), up('KeyD', LONG + 1), up('ControlLeft', LONG + 2), up('ShiftRight', LONG + 3))).toEqual(['start!', '-!', 'letGo', '-', '-', '-']);
    }
  });
  it('tapped: it stays on, and the next tap is done', () => {
    expect(play(down(), up('KeyD', DICTATION_TAP_MS), up('ControlLeft', 900), down({ at: 5000 }), up('KeyD', 9000))).toEqual(['start!', '-', '-', 'done!', '-']);
  });
  it('the letter types nothing while it’s still down, and types again after', () => {
    const typed = { ctrl: false, shift: false };
    expect(play(down(), up('ControlLeft', LONG), down({ ...typed, repeat: true }), up('KeyD', LONG + 5), down(typed), down({ ...typed, repeat: true }))).toEqual(['start!', 'letGo', '-!', '-', '-', '-']);
  });
  it('nothing else starts it', () => {
    for (const more of [{ ctrl: false }, { shift: false }, { alt: true }, { meta: true }, { repeat: true }, { code: 'KeyS' }]) expect(play(down(more))).toEqual(['-']);
    expect(play(up('KeyD', LONG))).toEqual(['-']);
    // Another key let go of isn't part of it.
    expect(play(down(), up('KeyA', LONG), up('KeyD', LONG))).toEqual(['start!', '-', 'letGo']);
  });
});

it.each([
  ['', 'Hello.', '', 'Hello.'],
  ['Compare this with', 'the other one.', '', ' the other one.'],
  ['Compare this with ', 'the other one.', '', 'the other one.'],
  ['One\n', 'two', '', 'two'],
  ['(', 'two', ')', 'two'],
  ['a', 'b', 'c', ' b '],
  ['a ', 'b', ', c', 'b'],
  // A model's own spaces are enough.
  ['a', ' b ', 'c', ' b '],
  ['', 'b', ' c', 'b'],
  ['say “', 'b', '” now', 'b'],
  ['say "', 'b', '" now', 'b'],
  ['they said "yes"', 'b', '"no" too', ' b '],
  ['"', 'b', '"', 'b'],
  ['the dogs\'', 'b', '', ' b'],
])('words go at the cursor with the spaces that are missing: %j + %j + %j', (before, words, after, put) => {
  expect(wordsAt(before, words, after)).toBe(put);
});

it.each([
  ['', true, 'one.'],
  ['  ', true, 'one.'],
  [' and two', true, 'one'],
  ['\n\nBest, A.', true, 'one'],
  ['.', true, 'one'],
  ['', false, 'one'],
])('a period at their end, before %j: %s', (after, period, text) => expect(ended('one', period, after)).toBe(text));

it.each([
  ['', '', 'One two', 'One two'],
  ['Typed:', '', 'one two', 'Typed: one two'],
  // What's typed next at the old end is a word of its own.
  ['we sho', '', 'book it', 'we sho book it'],
  ['Also ', '', 'book it', 'Also  book it'],
  ['Hi,\n\n', '', 'book it', 'Hi,\n\n\nbook it'],
  // The first is a word that had come in part: it's made whole at the end, and is whole anywhere else.
  ['one two thr', 'thr', 'three four', 'one two three four'],
  ['thr', 'thr', 'three', 'three'],
  ['(thr', 'thr', 'three', '(three'],
  ['one two thr and more', 'thr', 'three four', 'one two thr and more three four'],
  ['', 'thr', 'three four', 'three four'],
  ['I can', 'an', 'another', 'I can another'],
  ['he isn’t', 't', 'two', 'he isn’t two'],
])('words that come after their box has gone are at the end: %j, with %j of them there, and then %j', (text, was, words, is) => expect(withLate(text, { was, text: words })).toBe(is));
