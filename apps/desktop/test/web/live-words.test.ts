/** Words that come as you talk, until they go in the message box (S21, renderer/shell/live-words.ts). */
import { describe, expect, it } from 'vitest';
import { ended, inserted, listening, said, withWords } from '../../src/renderer/shell/live-words';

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

  it.each([
    ['', 'one.'],
    [' \n', 'one.'],
    [' and two', 'one'],
    ['\n\nBest, A.', 'one'],
    ['.', 'one'],
  ])('a period only where nothing comes after: %j', (after, text) => {
    expect(ended('one', true, after)).toBe(text);
    expect(ended('one', false, after)).toBe('one');
  });

  it('nothing came yet: the box as it was, with what was selected', () => {
    const live = box('take [this] out');
    expect([inserted(live), withWords(live)]).toEqual(['', 'take this out']);
  });
});
