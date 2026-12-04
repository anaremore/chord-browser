/**
 * What an answer is read with, on what a model could write to make it slow (#821): a line of tildes and spaces took ten
 * seconds. Every expression in reply-blocks.ts goes over 100,000 letters of one thing, and of things that almost make a
 * shape and never do; so does the whole of an answer.
 */
import { describe, expect, it } from 'vitest';
import { EXPRESSIONS, replyBlocks } from '../../src/renderer/shell/reply-blocks';

/** Each is a few milliseconds; one that goes back and forth over 100,000 letters takes seconds. */
const BUDGET_MS = 500;

/** 100,000 letters of one thing, and of things that almost make a shape and never do. */
const long = (unit: string) => unit.repeat(Math.ceil(100_000 / unit.length)).slice(0, 100_000);
const gap = ' '.repeat(100_000);
const HOSTILE: [string, string][] = [
  ...[' ', '\t', '~', '`', '*', '|', '[', ']', '-', '#', '_', ':', '1', '\\', '>', '.', ' '].map((c): [string, string] => [`all ${JSON.stringify(c)}`, long(c)]),
  ...['- ', ' -', '* ', '**', '***a', '***a*', '`a ', ' `a', 'a`', '`|', '|`', '\\|', '`\\|', '[[t1:"', '[[t1:"a"]', '[](http://', '[a](', 'http://.', '~~~ ', '``` ', '1.', '1. ', '<br', '<br ', ':-', 't1', 'tab '].map((unit): [string, string] => [`${JSON.stringify(unit)} again and again`, long(unit)]),
  ['tildes, spaces and two words', `~~~${gap}a b`],
  ['tildes, tabs and two words', `~~~${'\t'.repeat(100_000)}a b`],
  ['many tildes and two words', `${'~'.repeat(100_000)} a b`],
  ['tildes and a line’s separator', `${'~'.repeat(100_000)} `],
  ['ticks and words with a tick', `${'`'.repeat(100_000)} a \``],
  ['a heading’s spaces and a separator', `#${gap}a b`],
  ['stars, a word and spaces', `***a${gap}`],
  ['stars and a long word', `***${long('a')}**b`],
  ['a divider that isn’t', `-${gap}-${gap}x`],
  ['a point that isn’t', `${gap}-x`],
  ['a number and spaces', `1.${gap}`],
  ['a link that never closes', `[a](http://${long('a')}`],
  ['an address that’s only dots', `http://${long('.')}`],
  ['a tick, then spaces', `\`${gap}x`],
];
const timed = (run: () => void): number => {
  const from = performance.now();
  run();
  return performance.now() - from;
};

describe('reading an answer takes no longer than its length', () => {
  const worst = new Map<string, number>();

  it.each(HOSTILE)('%s', (_what, t) => {
    for (const [name, expression] of Object.entries(EXPRESSIONS)) {
      const ms = timed(() => void (expression.global ? [...t.matchAll(expression)] : expression.test(t)));
      worst.set(name, Math.max(worst.get(name) ?? 0, ms));
      expect(ms, name).toBeLessThan(BUDGET_MS);
    }
    for (const writing of [false, true]) expect(timed(() => void replyBlocks(t, writing))).toBeLessThan(BUDGET_MS);
  });

  it('and says what the slowest took', () => {
    console.log([...worst].map(([name, ms]) => `${name} ${ms.toFixed(1)} ms`).join(', '));
    expect(worst.size).toBe(Object.keys(EXPRESSIONS).length);
  });
});
