/** The Markdown the assistant's panel shows (#812), whole and while it's being written. */
import { describe, expect, it } from 'vitest';
import { replyBlocks, type Block } from '../../src/renderer/shell/reply-blocks';

const text = (t: string): Block => ({ is: 'text', text: t });
const divider: Block = { is: 'divider' };

describe('a reply’s blocks', () => {
  it.each<[string, string, Block[]]>([
    ['text', 'One.\nStill one.\n\nTwo.', [text('One.\nStill one.'), text('Two.')]],
    ['a heading, a list and code', '## Head\n- a\n* b\n\n1. c\n2. d\n```ts\nx > 1 | 2\n---\n```\nend', [{ is: 'heading', text: 'Head' }, { is: 'list', ordered: false, items: ['a', 'b'] }, { is: 'list', ordered: true, items: ['c', 'd'] }, { is: 'code', text: 'x > 1 | 2\n---' }, text('end')]],
    ['code that never ends', '```\nx', [{ is: 'code', text: 'x' }]],

    ['a quotation', '> Hey.', [{ is: 'quote', blocks: [text('Hey.')] }]],
    ['one with several lines, an empty one, and a list', 'He wrote:\n> One\n>two\n>\n> - a\n> - b\nAfter.', [text('He wrote:'), { is: 'quote', blocks: [text('One\ntwo'), { is: 'list', ordered: false, items: ['a', 'b'] }] }, text('After.')]],
    ['one in another', '> a\n>> b', [{ is: 'quote', blocks: [text('a'), { is: 'quote', blocks: [text('b')] }] }]],
    ['one with nothing in it', '>\n> ', []],
    ['not one: more than, in a sentence', '5 > 3\na -> b', [text('5 > 3\na -> b')]],

    ['dividers', 'a\n---\n***\n_ _ _\n- - -\nb', [text('a'), divider, divider, divider, divider, text('b')]],
    ['one after a list', '- a\n---', [{ is: 'list', ordered: false, items: ['a'] }, divider]],
    ['not one', '--\n**\n-- -x\n***bold***', [text('--\n**\n-- -x\n***bold***')]],

    ['a table', 'Here:\n| A | B | C | D |\n|---|:-:|--:|:--|\n| 1 | 2 | 3 | 4 |\nAfter.', [text('Here:'), { is: 'table', align: ['start', 'center', 'end', 'start'], head: ['A', 'B', 'C', 'D'], rows: [['1', '2', '3', '4']] }, text('After.')]],
    ['one with no bars at its ends', 'A | B\n--- | ---\n1 | 2', [{ is: 'table', align: ['start', 'start'], head: ['A', 'B'], rows: [['1', '2']] }]],
    ['rows with too few cells and too many, and an empty cell', '| A | B |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |\n|  | 2 |', [{ is: 'table', align: ['start', 'start'], head: ['A', 'B'], rows: [['1'], ['1', '2'], ['', '2']] }]],
    ['bars that don’t end a cell', '| A | B |\n|---|---|\n| a \\| b | `x | y` |\n| [[t1:"one | two"]] | ` |', [{ is: 'table', align: ['start', 'start'], head: ['A', 'B'], rows: [['a | b', '`x | y`'], ['[[t1:"one | two"]]', '`']] }]],
    ['a new line in a cell, and any other tag as it was written', '| A | B |\n|---|---|\n| one<br>two <br/> three | <b>x</b><script>y</script> |', [{ is: 'table', align: ['start', 'start'], head: ['A', 'B'], rows: [['one\ntwo\nthree', '<b>x</b><script>y</script>']] }]],
    ['one in a quotation', '> | A |\n> |---|\n> | 1 |', [{ is: 'quote', blocks: [{ is: 'table', align: ['start'], head: ['A'], rows: [['1']] }] }]],
    ['not one: bars in a sentence, and nothing under them', 'Use a | b here.\nThen go on.\n| x | y |', [text('Use a | b here.\nThen go on.\n| x | y |')]],
  ])('%s', (_what, written, blocks) => {
    expect(replyBlocks(written)).toEqual(blocks);
  });

  it.each<[string, string, Block[]]>([
    ['a table’s head', 'Here:\n| A | B', [text('Here:'), { is: 'table', align: [], head: ['A', 'B'], rows: [] }]],
    ['and part of the line under it', '| A | B |\n|--', [{ is: 'table', align: ['start'], head: ['A', 'B'], rows: [] }]],
    ['and that line’s first bar', '| A | B |\n|', [{ is: 'table', align: [], head: ['A', 'B'], rows: [] }]],
    ['half a row', '| A | B |\n|---|---|\n| 1 | 2', [{ is: 'table', align: ['start', 'start'], head: ['A', 'B'], rows: [['1', '2']] }]],
    ['a row’s first bar', '| A | B |\n|---|---|\n|', [{ is: 'table', align: ['start', 'start'], head: ['A', 'B'], rows: [['']] }]],
    ['what begins a divider or a list', 'a\n--', [text('a')]],
    ['what begins a quotation', 'a\n>', [text('a')]],
    ['the same in a quotation', '> a\n> --', [{ is: 'quote', blocks: [text('a')] }]],
    ['a quotation', '> a b', [{ is: 'quote', blocks: [text('a b')] }]],
    ['words, also with bars', 'a | b', [text('a | b')]],
  ])('while it’s being written: %s', (_what, written, blocks) => {
    expect(replyBlocks(written, true)).toEqual(blocks);
  });

  it('never shows the marks of a quotation, a table or a divider as words, at any letter', () => {
    const whole = 'So:\n\n> One\n> two\n\n---\n\n| A | B |\n|:--|--:|\n| 1 | 2 |\n\nDone.';
    const words = (blocks: Block[]): string[] => blocks.flatMap((b) => (b.is === 'quote' ? words(b.blocks) : b.is === 'table' ? [...b.head, ...b.rows.flat()] : 'text' in b ? [b.text] : []));
    for (let n = 1; n <= whole.length; n++) for (const said of words(replyBlocks(whole.slice(0, n), true))) expect(said, whole.slice(0, n)).not.toMatch(/[>|]|--/);
  });

  // A reply can say anything, also what a page told the model to. It's at most 100,000 letters or so.
  it.each<[string, string]>([
    ['quotations in quotations', '>'.repeat(100_000)],
    ['the same with spaces', '> '.repeat(50_000)],
    ['bars', '|'.repeat(100_000)],
    ['a table as wide as it’s long', `${'|a'.repeat(500)}\n${'|-'.repeat(500)}\n${'|\n'.repeat(40_000)}`],
    ['dashes and spaces', `${'- '.repeat(50_000)}x`],
    ['spaces', `${' '.repeat(100_000)}x`],
    ['spaces in a cell', `|a${' '.repeat(100_000)}b|\n|-|`],
    ['ticks', '|`'.repeat(50_000)],
    ['half citations', '|[[t1:"'.repeat(15_000)],
    ['lines that might be a table’s head', '| a\n'.repeat(25_000)],
  ])('nothing written can make it deep or huge: %s', (_what, written) => {
    const size = (blocks: Block[], depth = 0): number => {
      expect(depth).toBeLessThanOrEqual(4);
      return blocks.reduce((n, b) => n + 1 + (b.is === 'quote' ? size(b.blocks, depth + 1) : b.is === 'table' ? b.head.length + b.rows.flat().length : b.is === 'list' ? b.items.length : 0), 0);
    };
    for (const writing of [false, true]) expect(size(replyBlocks(written, writing))).toBeLessThan(written.length + 10);
  });
});
