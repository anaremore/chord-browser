/** The message box's side of dictation (S21): the shortcut's keys, and where the words go. */
import { describe, expect, it } from 'vitest';
import { DICTATION_TAP_MS, ended, heldKey, lateEdit, wordsAt, type HeldKey, type HeldKeyEvent } from '../src/dictation';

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

describe('words that come after their box has gone', () => {
  const put = (text: string, was: string, words: string, period = false) => {
    const edit = lateEdit(text, { was, text: words, period });
    return edit && text.slice(0, edit.from) + edit.text + text.slice(edit.to);
  };
  it.each([
    // All of them, at its end.
    ['', '', 'One two', false, 'One two'],
    ['Typed:', '', 'one two', true, 'Typed: one two.'],
    ['Typed\n', '', 'one', false, 'Typed\none'],
    // In the place of those that were there, wherever that is.
    ['Say one um two', 'one um two', 'one two three', true, 'Say one two three.'],
    ['Say one two to them', 'one two', 'one two three', true, 'Say one two three to them'],
    // The last time it says them.
    ['one, and one', 'one', 'one two', false, 'one, and one two'],
    // You've changed or sent it since: it's yours.
    ['Say none', 'one two', 'one two three', false, null],
    ['', 'one two', 'one two three', false, null],
  ])('%j, with %j in it, and %j comes: %s', (text, was, words, period, is) => expect(put(text, was, words, period)).toBe(is));
});
