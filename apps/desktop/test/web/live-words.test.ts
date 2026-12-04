/** Words that come as you talk, until they go in the message box (S21, renderer/shell/live-words.ts). */
import { describe, expect, it } from 'vitest';
import { boxFor, caughtUp, inserted, listening, said, withWords } from '../../src/renderer/shell/live-words';

const box = (text: string) => {
  const [from, to] = [text.indexOf('['), text.indexOf(']') - 1];
  return listening('c', text.replace(/[[\]]/g, ''), from, to);
};

describe('live words', () => {
  it.each([
    ['[]', ['one', ' two'], 'one two', 'one two'],
    ['typed[]', ['one', ' tw', 'o'], ' one two', 'typed one two'],
    ['typed []', ['one'], 'one', 'typed one'],
    // In the middle, the space after them too.
    ['a[]b', ['one', ' two'], ' one two ', 'a one two b'],
    ['a []. b', ['one'], 'one', 'a one. b'],
    ['take [this one] out', ['that'], 'that', 'take that out'],
    ['“[]”', ['one'], 'one', '“one”'],
  ])('%s, and %j', (text, steps, put, all) => {
    const live = steps.reduce(said, box(text));
    expect([inserted(live), withWords(live)]).toEqual([put, all]);
  });

  it('nothing came yet: the box as it was, with what was selected', () => {
    const live = box('take [this] out');
    expect([inserted(live), withWords(live)]).toEqual(['', 'take this out']);
  });
});

describe('what you said before you left, in the box', () => {
  const late = [{ was: '', text: 'one', n: 3 }, { was: '', text: 'two', n: 5 }];
  const view = { chat: 'c1', draft: 'Typed one two', late };
  it.each([
    ['nothing new', { late: 5 }, null],
    ['one of them', { late: 3, text: 'Typed one!', yours: true }, 'Typed one! two'],
    ['both', { late: 0, text: 'Mine', yours: true }, 'Mine one two'],
    ['nothing of yours there: main’s text', { late: 0, text: '' }, 'Typed one two'],
    ['another chat’s box, still', { chat: 'c2', late: 0, text: 'Mine', yours: true }, null],
  ])('%s', (_what, box, text) => {
    const next = caughtUp({ ...boxFor(view), ...box }, view);
    expect(next && [next.text, next.late]).toEqual(text && [text, 5]);
  });
});
