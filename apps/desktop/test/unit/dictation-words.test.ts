/** The engine page's token numbers to words, and what's visible of anyone's text (S21, main/dictation/words.ts). */
import { describe, expect, it } from 'vitest';
import { readTokens, toWords, visible } from '../../src/main/dictation/words';

describe('tokens as words', () => {
  it('reads the list by its numbers', () => {
    expect(readTokens('<unk> 0\n▁the 2\ns 1\n<blk> 3\n')).toEqual(['<unk>', 's', '▁the', '<blk>']);
  });

  it("joins bits into words, and never writes the model's own marks", () => {
    const tokens = ['<unk>', '▁The', '▁cat', 's', '<|en|>', '<', '>', '.'];
    expect(toWords([4, 1, 2, 3, 0, 7], tokens)).toBe(' The cats.');
    expect(toWords(Uint16Array.of(1, 5, 6), tokens)).toBe(' The<>');
    expect(toWords([], tokens)).toBe('');
    // The rest of a word, and a space with nothing after it yet.
    expect(toWords([3], tokens)).toBe('s');
    expect(toWords([3, 8], [...tokens, '▁'])).toBe('s ');
    expect(toWords([8], [...tokens, '▁'])).toBe(' ');
  });

  it('a number that isn’t in the list: no words at all', () => {
    expect(toWords([0, 9], ['▁a'])).toBeNull();
    expect(toWords([8193], ['▁a'])).toBeNull();
  });
});

describe('what can be seen of a text', () => {
  it.each([
    ['a tag character’s instructions', 'hello\u{E0069}\u{E0067}\u{E006E}', 'hello'],
    ['zero-width characters', 'pay\u200B\u200C\u200D\u2060\uFEFF me', 'pay me'],
    ['marks that turn the direction', '\u202Eevil\u2066 \u200Fok\u061C', 'evil ok'],
    ['control characters', 'a\u0000b\u001B[31mc\u007F\u0085d', 'ab[31mc d'],
    ['variation selectors, fillers, joiners', 'a\uFE0F\u{E0100}\u3164\u115F\u034F\u180E\u2800b', 'ab'],
    ['private and unassigned ones', 'a\uE000\u{10FFFF}\uD800b', 'ab'],
    ['lines and tabs', ' one\r\n\n two\tthree\u2028four\u00A0five ', 'one two three four five'],
    ['a space on each side of one', 'a \u200B b \u2060\u00A0\u2060 c', 'a b c'],
    ['accents, other scripts and signs', 'né, Ł, ž, Привет, ελλά, 10 €, «así»', 'né, Ł, ž, Привет, ελλά, 10 €, «así»'],
  ])('%s', (_what, text, seen) => expect(visible(text)).toBe(seen));
});
