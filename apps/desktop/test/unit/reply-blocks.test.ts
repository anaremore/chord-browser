/** The Markdown the assistant's panel shows (#812), whole and while it's being written. */
import { describe, expect, it } from 'vitest';
import { EXPRESSIONS, INLINE, replyBlocks, type Block, type Point } from '../../src/renderer/shell/reply-blocks';

const text = (t: string): Block => ({ is: 'text', text: t });
const code = (t: string): Block => ({ is: 'code', text: t });
const heading = (t: string): Block => ({ is: 'heading', text: t });
const quote = (...blocks: Block[]): Block => ({ is: 'quote', blocks });
const divider: Block = { is: 'divider' };
/** A bullet: its words, or its blocks. */
const point = (own: string | Block[], mark: string | null = null): Point => ({ mark, blocks: typeof own === 'string' ? [text(own)] : own });
const bullets = (...items: (string | Block[])[]): Block => ({ is: 'list', items: items.map((own) => point(own)) });
/** Numbered points: each with the mark it was written with. */
const numbers = (...items: [string, string | Block[]][]): Block => ({ is: 'list', items: items.map(([mark, own]) => point(own, mark)) });
const table = (head: string[], ...rows: string[][]): Block => ({ is: 'table', align: head.map(() => 'start'), head, rows });

describe('a reply’s blocks', () => {
  it.each<[string, string, Block[]]>([
    ['text', 'One.\nStill one.\n\nTwo.', [text('One.\nStill one.'), text('Two.')]],
    ['a heading, a list and code', '## Head\n- a\n* b\n\n1. c\n2. d\n```ts\nx > 1 | 2\n---\n```\nend', [heading('Head'), bullets('a', 'b'), numbers(['1.', 'c'], ['2.', 'd']), code('x > 1 | 2\n---'), text('end')]],
    ['a heading and code right after words', 'a\n## b\nc\n```\nd\n```', [text('a'), heading('b'), text('c'), code('d')]],

    ['code that never ends', '```\nx', [code('x')]],
    ['code that stands in, with a divider, a quotation and a list in it', '  ```js\n  a\n    b\n  ---\n  > x\n  - y\n  ```\nend', [code('a\n  b\n---\n> x\n- y'), text('end')]],
    ['code with ticks in it, closed by as many as it began with', '````md\n```\nx\n```\n````\nend', [code('```\nx\n```'), text('end')]],
    ['not where code ends: ticks with words behind them', '```\na\n``` b\n```', [code('a\n``` b')]],
    ['not code: ticks in a sentence', '```x``` is how\n> b', [text('```x``` is how'), quote(text('b'))]],

    ['bullets under numbered points, further in', '1. **A**\n   - x\n   - y\n2. B\n    * z', [numbers(['1.', [text('**A**'), bullets('x', 'y')]], ['2.', [text('B'), bullets('z')]])]],
    ['and not further in', '1. A\n- x\n2. B\n- y', [numbers(['1.', 'A']), bullets('x'), numbers(['2.', 'B']), bullets('y')]],
    ['numbered points with words or an empty line between them', '1. A\n\n2. B\nWords.\n3. C', [numbers(['1.', 'A']), numbers(['2.', 'B']), text('Words.'), numbers(['3.', 'C'])]],
    ['numbers that don’t count up, or begin with a nought, or have a bracket', '3. a\n2. b\n12. c\n07. d\n2025. e\n1) f', [numbers(['3.', 'a'], ['2.', 'b'], ['12.', 'c'], ['07.', 'd'], ['2025.', 'e'], ['1)', 'f'])]],
    ['not a point’s number: five digits, or a year in a sentence', '123456. is a lot\nIn 2025. Yes', [text('123456. is a lot\nIn 2025. Yes')]],
    ['round bullets, with a space or none', '• a\n•b\n  • c', [bullets('a', [text('b'), bullets('c')])]],
    ['a point’s own words and code, also after an empty line', '1. A\n   more\n\n   ```\n   x\n     y\n   ```\n2. B', [numbers(['1.', [text('A\nmore'), code('x\n  y')]], ['2.', 'B'])]],
    ['a point’s code with empty lines in it, and lines that stand further out', '- a\n  ```\n  x\n\n\n  y\n- z\n  ```\n- b', [bullets([text('a'), code('x\n\n\ny\n- z')], 'b')]],
    ['a point that is code, a quotation, or a list', '- ```js\n  x\n  ```\n- > q\n- - b', [bullets([code('x')], [quote(text('q'))], [bullets('b')])]],
    ['words after several empty lines, further in and not', '- a\n\n\n  b\n\n\nc', [bullets([text('a'), text('b')]), text('c')]],
    ['three deep, and back', '- a\n  - b\n    - c\n- d', [bullets([text('a'), bullets([text('b'), bullets('c')])], 'd')]],
    ['a point’s own lines, each a different way in', '- a\n      ## b\n  c', [bullets([text('a'), heading('b'), text('c')])]],
    ['all of it a little in', '  - a\n  - b', [bullets('a', 'b')]],

    ['a quotation', '> Hey.', [quote(text('Hey.'))]],
    ['one with several lines, an empty one, and a list', 'He wrote:\n> One\n>two\n>\n> - a\n> - b\nAfter.', [text('He wrote:'), quote(text('One\ntwo'), bullets('a', 'b')), text('After.')]],
    ['one in another', '> a\n>> b', [quote(text('a'), quote(text('b')))]],
    ['one with nothing in it', '>\n> ', []],
    ['one that stands in a little, and one too far', '   > a\n\n    > b', [quote(text('a')), text('    > b')]],
    ['not one: more than, in a sentence', '5 > 3\na -> b', [text('5 > 3\na -> b')]],

    ['dividers', 'a\n---\n***\n_ _ _\n- - -\nb', [text('a'), divider, divider, divider, divider, text('b')]],
    ['one after a list, and one between its points', '- a\n- - -\n- b\n---', [bullets('a'), divider, bullets('b'), divider]],
    ['one that stands in a little, and one too far', '   ---\n\n    ---', [divider, text('    ---')]],
    ['one under words with a bar in them', 'A | B\n---\nc', [text('A | B'), divider, text('c')]],
    ['not one', '--\n**\n-- -x\n***bold***', [text('--\n**\n-- -x\n***bold***')]],

    ['a table', 'Here:\n| A | B | C | D |\n|---|:-:|--:|:--|\n| 1 | 2 | 3 | 4 |\nAfter.', [text('Here:'), { is: 'table', align: ['start', 'center', 'end', 'start'], head: ['A', 'B', 'C', 'D'], rows: [['1', '2', '3', '4']] }, text('After.')]],
    ['one with no bars at its ends', 'A | B\n--- | ---\n1 | 2', [table(['A', 'B'], ['1', '2'])]],
    ['rows with too few cells and too many: the last one has the rest', '| A | B |\n|---|---|\n| 1 |\n| string | null | maybe |\n|  | 2 |', [table(['A', 'B'], ['1'], ['string', 'null | maybe'], ['', '2'])]],
    ['bars that don’t end a cell', '| A | B |\n|---|---|\n| a \\| b | `x | y` |\n| [[t1:"one | two"]] | ` |', [table(['A', 'B'], ['a | b', '`x | y`'], ['[[t1:"one | two"]]', '`'])]],
    ['code in a cell: its bars, and a tag it’s about', '| A | B |\n|---|---|\n| `cat x \\| grep y` | `<br>` and<br>`a<br/>b` |', [table(['A', 'B'], ['`cat x | grep y`', '`<br>` and\n`a<br/>b`'])]],
    ['a new line in a cell, and any other tag as it was written', '| A | B |\n|---|---|\n| one<br>two <br/> three | <b>x</b><script>y</script> |', [table(['A', 'B'], ['one\ntwo\nthree', '<b>x</b><script>y</script>'])]],
    ['one in a quotation', '> | A |\n> |---|\n> | 1 |', [quote(table(['A'], ['1']))]],
    ...([['a list', '- use a | b | c', bullets('use a | b | c')], ['a numbered one', '1. a | b | c', numbers(['1.', 'a | b | c'])], ['a heading', '## a | b', heading('a | b')], ['a quotation', '> a | b', quote(text('a | b'))], ['code', '```\na | b\n```', code('a | b')]] as [string, string, Block][]).map(
      ([what, after, block]): [string, string, Block[]] => [`${what} right after a table`, `| A | B |\n|---|---|\n| 1 | 2 |\n${after}`, [table(['A', 'B'], ['1', '2']), block]],
    ),
    ['not one: bars in a sentence, and nothing under them', 'Use a | b here.\nThen go on.\n| x | y |', [text('Use a | b here.\nThen go on.\n| x | y |')]],

    // #821
    ['headings of five and six marks, and not of seven', '##### a\n###### b\n####### c', [heading('a'), heading('b'), text('####### c')]],
    ['code fenced with tildes, with ticks in it', '~~~ js\na\n```\n~~\n~~~~\nend', [code('a\n```\n~~'), text('end')]],
    ['not code: tildes with more than a language behind them', '~~~ and so on ~~~\nb', [text('~~~ and so on ~~~\nb')]],
    ['code fenced with ticks, with tildes in it', '```\n~~~\n```\nend', [code('~~~'), text('end')]],
    ['not code: two tildes', '~~a~~\n~ b', [text('~~a~~\n~ b')]],
    ['lists in lists, further in by tabs', '- a\n\t- b\n\t\t- c\n- d', [bullets([text('a'), bullets([text('b'), bullets('c')])], 'd')]],
    ['a numbered point’s bullets and words, by tabs and by spaces', '1. A\n\t- x\n    - y\n\tmore', [numbers(['1.', [text('A'), bullets('x', 'y'), text('more')]])]],
    ['a point’s code by tabs: what’s further in stays so', '- a\n\t```\n\tx\n\t\ty\n\t```', [bullets([text('a'), code('x\n\ty')])]],
    ['code’s own tabs, where the fence stands at the edge', '```\n\tx\n```', [code('\tx')]],
    ['a table with empty lines between its rows, and under its head', '| A | B |\n|---|---|\n\n| 1 | 2 |\n\n\n| 3 | 4 |\n\nAfter | all.', [table(['A', 'B'], ['1', '2'], ['3', '4']), text('After | all.')]],
    ['two tables with an empty line between them', '| A |\n|---|\n| 1 |\n\n| B |\n|---|\n| 2 |', [table(['A'], ['1']), table(['B'], ['2'])]],
    ['ticks that are inches, apostrophes and keys: the bars between them end cells', '| A | B | C |\n|---|---|---|\n| 5` tall | 6` tall | x |\n| don`t | it`s | y |\n| ` | ` | z |\n| the ` key | the ` key | w |', [table(['A', 'B', 'C'], ['5` tall', '6` tall', 'x'], ['don`t', 'it`s', 'y'], ['`', '`', 'z'], ['the ` key', 'the ` key', 'w'])]],
    ['code with a bar in it, still one cell', '| A | B |\n|---|---|\n| `a | b` | (`|c`)s |', [table(['A', 'B'], ['`a | b`', '(`|c`)s'])]],
    ['a citation in a cell: its words as written, a tag and an escaped bar too', '| A |\n|---|\n| [[t1:"foo<br>bar \\| baz"]]<br>x |', [table(['A'], ['[[t1:"foo<br>bar \\| baz"]]\nx'])]],
    ['lines that end with a return too', 'a\r\n---\r\nb\r\n\r\n```\r\nx\r\n  y\r\n```\r\n', [text('a'), divider, text('b'), code('x\n  y')]],
    ['lines that end with only a return', 'a\r- b', [text('a'), bullets('b')]],
    ['a point’s code by tabs, with a line that stands further out', '- a\n\t```\nx\n\t```\n- b', [bullets([text('a'), code('x')], 'b')]],
    ['the same in tildes, a tab and spaces', '1. a\n\t  ~~~\nx\n- y\n\t  ~~~', [numbers(['1.', [text('a'), code('x\n- y')]])]],
  ])('%s', (_what, written, blocks) => {
    expect(replyBlocks(written)).toEqual(blocks);
  });

  it.each<[string, string, Block[]]>([
    ['what may be a table’s head', 'Here:\n| A | B', [text('Here:')]],
    ['the same, and the line’s end', 'Here:\n| A | B |\n', [text('Here:')]],
    ['and part of the line under it', '| A | B |\n|--', []],
    ['and all of that line, which can still go on', '| A | B |\n|---|---|', []],
    ['and its end', '| A | B |\n|---|---|\n', [table(['A', 'B'])]],
    ['words that begin with a bar, once the next line isn’t a table’s', '|x| is its size.\nS', [text('|x| is its size.\nS')]],
    ['words with a bar in them, and a line of dashes under them', 'A | B\n---', [text('A | B')]],
    ['and its end', 'A | B\n---\n', [text('A | B'), divider]],
    ['and a line that’s a table’s, which can still go on', 'A | B\n---|---', [text('A | B')]],
    ['half a row', '| A | B |\n|---|---|\n| 1 | 2', [table(['A', 'B'], ['1', '2'])]],
    ['a row’s first bar', '| A | B |\n|---|---|\n| 1 | 2 |\n|', [table(['A', 'B'], ['1', '2'])]],
    ['what may be a divider', 'a\n---', [text('a')]],
    ['or bold words', 'a\n***Important', [text('a\n***Important')]],
    ['what begins a divider or a list', 'a\n--', [text('a')]],
    ['what begins a quotation', 'a\n>', [text('a')]],
    ['what begins a point, or a divider', '- a\n- ', [bullets('a')]],
    ['what begins a point', '1. a\n2.', [numbers(['1.', 'a'])]],
    ['the same with a bracket', '1) a\n2)', [numbers(['1)', 'a'])]],
    ['what begins a point’s own list', '1. a\n   -', [numbers(['1.', 'a'])]],
    ['the same further in', '- a\n     - b\n     -', [bullets([text('a'), bullets('b')])]],
    ['what may be code, or code in a sentence', 'a\n```ts', [text('a')]],
    ['what may close it', '```\nx\n``', [code('x')]],
    ['anything else in code', '```\nx\n--', [code('x\n--')]],
    ['the same in a quotation', '> a\n> --', [quote(text('a'))]],
    ['a table’s head in a quotation, also once its line is there', '> | A |\n', []],
    ['a quotation', '> a b', [quote(text('a b'))]],
    ['words, also with bars', 'a | b', [text('a | b')]],
    ['what begins a heading of six', 'a\n######', [text('a')]],
    ['what may be code in tildes', 'a\n~~', [text('a')]],
    ['and its language', 'a\n~~~ js', [text('a')]],
    ['what may close it', '~~~\nx\n~~', [code('x')]],
    ['ticks in code in tildes are its own', '~~~\nx\n``', [code('x\n``')]],
    ['a row after an empty line, which may be another table’s head', '| A |\n|---|\n| 1 |\n\n| 2 |', [table(['A'], ['1'])]],
    ['and with the next line begun', '| A |\n|---|\n| 1 |\n\n| 2 |\n| 3 |', [table(['A'], ['1'], ['2'], ['3'])]],
    ['a point that may be code', '- a\n- ``', [bullets('a')]],
    ['one that may be a table’s head, and nothing before it', '- |a', []],
    ['the same with its line’s end', '- x\n- | a |\n', [bullets('x')]],
    ['a numbered one that may be a heading', '1. a\n2. ##', [numbers(['1.', 'a'])]],
    ['one in another', '- a\n  - ~~', [bullets('a')]],
    // What's before the last line is finished.
    ['a divider in a quotation, and the line’s end', '> a\n> ---\n', [quote(text('a'), divider)]],
    ['a divider in a quotation that’s over', '> a\n> ---\nb', [quote(text('a'), divider), text('b')]],
    ['the same, and what may begin something after it', '> a\n> ---\n-', [quote(text('a'), divider)]],
    ['a divider in a point that’s over', '- a\n  ---\n- b', [bullets([text('a'), divider], 'b')]],
    ['a point’s dashes that can’t become anything else', '- a\n  --\n- b', [bullets('a\n--', 'b')]],
  ])('while it’s being written: %s', (_what, written, blocks) => {
    expect(replyBlocks(written, true)).toEqual(blocks);
  });

  /** Everything that shows, in the order it shows, with the marks of numbered points. */
  const shown = (blocks: readonly Block[]): string[] =>
    blocks.flatMap((b) => (b.is === 'quote' ? shown(b.blocks) : b.is === 'list' ? b.items.flatMap((item) => [item.mark ?? '', ...shown(item.blocks)]) : b.is === 'table' ? [...b.head, ...b.rows.flat()] : b.is === 'divider' ? [] : [b.text]));
  /** Every block that isn't text, in the order it begins. */
  const kinds = (blocks: readonly Block[]): string[] => blocks.flatMap((b) => (b.is === 'text' ? [] : [b.is, ...(b.is === 'quote' ? kinds(b.blocks) : b.is === 'list' ? b.items.flatMap((item) => kinds(item.blocks)) : [])]));

  it('never shows the marks of a quotation, a table or a divider as words, at any letter', () => {
    const whole = 'So:\n\n> One\n> two\n\n---\n\n| A | B |\n|:--|--:|\n| 1 | 2 |\n\nDone.';
    for (let n = 1; n <= whole.length; n++) for (const said of shown(replyBlocks(whole.slice(0, n), true))) expect(said, whole.slice(0, n)).not.toMatch(/[>|]|--/);
  });

  // Documents out of every kind of line, some of them in the wrong place: w1, w2… are words, each once.
  const written = (seed: number): string => {
    let state = seed;
    const next = (n: number) => ((state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0), (state >>> 8) % n);
    let n = 0;
    const w = () => `w${++n}`;
    const lines = Array.from({ length: 3 + next(14) }, () => {
      const at = ' '.repeat([0, 0, 0, 0, 2, 3, 4, 6][next(8)]!);
      const said = [
        () => w(),
        () => `${w()} ${w()} | ${w()}`,
        () => `- ${w()}`,
        () => `* ${w()} | ${w()}`,
        () => `•${w()}`,
        () => `${next(2500)}. ${w()}`,
        () => `0${next(10)}) ${w()}`,
        () => `${10_000 + next(90_000)}. ${w()}`,
        () => `> ${w()}`,
        () => `>> - ${w()}`,
        () => `## ${w()}`,
        () => '```',
        () => '```js',
        () => `\`\`\`${w()}\`\`\` ${w()}`,
        () => '---',
        () => '- - -',
        () => '',
        () => '',
        () => `| ${w()} | ${w()} |`,
        () => `| ${w()} | \`${w()} \\| ${w()}\` | ${w()} <br> ${w()} |`,
        () => '|---|:-:|',
        () => '--- | ---',
        () => `***${w()}***`,
        () => `- \`\`\`\n  ${w()}\n\n\n  ${w()}\n  \`\`\``,
        () => `${w()} | \`<br>\` | ${w()}`,
        () => '~~~',
        () => '~~~js',
        () => `~~~ ${w()} ${w()}`,
        () => `\t- ${w()}`,
        () => `\t\t${w()}`,
        () => `##### ${w()}`,
        () => `| ${w()}\` ${w()} | ${w()}\` ${w()} |`,
        () => `***${w()}`,
      ][next(33)]!();
      return at + said;
    });
    return lines.join('\n');
  };
  /** The words, and the numbers a point began with. */
  const wordsOf = (t: string): string[] => t.match(/w\d+|(?<![\w`])\d+(?=[.)])|<br>(?=`)/g) ?? [];

  it('every word is there, once and in order, in whatever it’s written, with its numbers and its code', () => {
    for (let seed = 1; seed <= 4000; seed++) {
      const t = written(seed);
      expect(wordsOf(shown(replyBlocks(t)).join('\n')), t).toEqual(wordsOf(t));
    }
  });

  /** Every list's points, however deep. */
  const points = (blocks: readonly Block[]): Point[] => blocks.flatMap((b) => (b.is === 'quote' ? points(b.blocks) : b.is === 'list' ? b.items.flatMap((item) => [item, ...points(item.blocks)]) : []));

  it('while it’s written, no point shows with nothing in it', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const t = written(seed);
      for (let n = 1; n <= t.length; n++) for (const item of points(replyBlocks(t.slice(0, n), true))) expect(item.blocks.length, t.slice(0, n)).toBeGreaterThan(0);
    }
  });

  it('is the same however its lines end', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const t = written(seed);
      expect(replyBlocks(t.replaceAll('\n', '\r\n')), t).toEqual(replyBlocks(t));
    }
  });

  it('what’s shown while it’s written is never something else in the end: the same blocks, in the same order', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const t = written(seed);
      const end = kinds(replyBlocks(t));
      for (let n = 1; n <= t.length; n++) {
        const now = kinds(replyBlocks(t.slice(0, n), true));
        expect(end.slice(0, now.length), `${t.slice(0, n)}\n=====\n${t}`).toEqual(now);
      }
    }
  });

  /** A line's marks, as they're drawn: bold italics as `[words]`, and any other three stars as written. */
  const starred = (line: string) => [...line.matchAll(INLINE)].map((m) => (m[12] ? (m[14] === '***' ? `[${m[13]}]` : m[12]) : m[0]));
  it.each<[string, string[]]>([
    ['***a***', ['[a]']],
    ['x ***a b*** y **c** *d*', ['[a b]', '**c**', '*d*']],
    // While it's written: never bold or italics of half of it.
    ['***a', ['***']],
    ['***a*', ['***a*']],
    ['***a**', ['***a**']],
    ['***a** and **b**', ['***a**', '**b**']],
    // Not closed: only the stars are words, and what follows is read as ever.
    ['Rating: *** (see [[t1:"five stars"]])', ['***', '[[t1:"five stars"]]']],
    ['Rating: *** https://example.com', ['***', 'https://example.com']],
    ['foo *** bar **bold**', ['***', '**bold**']],
    ['***see [[t1:"x"]] now**', ['***', '[[t1:"x"]]']],
    ['***see https://example.com/a now', ['***', 'https://example.com/a']],
    ['*** a *** b', ['***', '***']],
  ])('three stars: %j', (line, marks) => {
    expect(starred(line)).toEqual(marks);
  });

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
  it.each(HOSTILE)('no expression takes longer than what it reads: %s', (_what, t) => {
    for (const [name, expression] of Object.entries(EXPRESSIONS)) {
      const from = performance.now();
      if (expression.global) for (const _ of t.matchAll(expression));
      else expression.test(t);
      // Each is a few milliseconds; one that goes back and forth over 100,000 letters takes seconds.
      expect(performance.now() - from, name).toBeLessThan(1_000);
    }
  });

  // A reply can say anything, also what a page told the model to. It's at most 100,000 letters or so.
  it.each<[string, string]>([
    ['quotations in quotations', '>'.repeat(100_000)],
    ['the same with spaces', '> '.repeat(50_000)],
    ['lists in lists', Array.from({ length: 400 }, (_, n) => `${'  '.repeat(n)}- a`).join('\n')],
    ['lists in lists, on one line', '- '.repeat(50_000) + 'a'],
    ['a point with more and more words', `- a\n${'  b\n'.repeat(50_000)}`],
    ['points and empty lines', '- a\n\n  b\n\n'.repeat(10_000)],
    ['a point and nothing but empty lines', `- a${'\n'.repeat(100_000)}b`],
    ['code in points, never closed', '- ```a\n'.repeat(15_000)],
    ['bars', '|'.repeat(100_000)],
    ['a table as wide as it’s long', `${'|a'.repeat(500)}\n${'|-'.repeat(500)}\n${'|\n'.repeat(40_000)}`],
    ['dashes and spaces', `${'- '.repeat(50_000)}x`],
    ['spaces', `${' '.repeat(100_000)}x`],
    ['spaces in a cell', `|a${' '.repeat(100_000)}b|\n|-|`],
    ['ticks', '|`'.repeat(50_000)],
    ['ticks in a row', '`'.repeat(100_000)],
    ['ticks that open code and never close it', `|${'a` '.repeat(30_000)}|\n|-|`],
    ['ticks after a space', `|${' `a'.repeat(30_000)}|\n|-|`],
    ['tildes', '~'.repeat(100_000)],
    ['tabs', `- a\n${'\t'.repeat(100_000)}b`],
    ['rows and empty lines', `|a|\n|-|\n${'\n|b|'.repeat(20_000)}`],
    ['half citations', '|[[t1:"'.repeat(15_000)],
    ['lines that might be a table’s head', '| a\n'.repeat(25_000)],
  ])('nothing written can make it deep or huge: %s', (_what, t) => {
    const size = (blocks: Block[], depth = 0): number => {
      if (blocks.length > 0) expect(depth).toBeLessThanOrEqual(5);
      return blocks.reduce((n, b) => n + 1 + (b.is === 'quote' ? size(b.blocks, depth + 1) : b.is === 'table' ? b.head.length + b.rows.flat().length : b.is === 'list' ? b.items.reduce((m, item) => m + 1 + size(item.blocks, depth + 1), 0) : 0), 0);
    };
    for (const writing of [false, true]) expect(size(replyBlocks(t, writing))).toBeLessThan(t.length + 10);
  });
});
