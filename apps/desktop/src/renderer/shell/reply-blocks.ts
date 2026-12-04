/**
 * A reply's blocks: the small Markdown subset the assistant's panel shows (DESIGN.md §7.8). Pure: Assistant.tsx draws each with
 * its own elements, so nothing a model writes is ever HTML. What's inside a line (bold, links, citations) is `INLINE`'s.
 *
 * Two rules hold for anything that's written. **Every word is there, once and in order:** what doesn't fit a shape is text, never
 * gone, and code and numbers are as they were written. **While it's being written, what isn't decided yet is text or nothing,**
 * never something else first.
 */

export type Align = 'start' | 'center' | 'end';
export type Block =
  | { is: 'text' | 'heading' | 'code'; text: string }
  | { is: 'list'; items: Point[] }
  | { is: 'quote'; blocks: Block[] }
  /** A row can have fewer cells than the head, never more. */
  | { is: 'table'; align: Align[]; head: string[]; rows: string[][] }
  | { is: 'divider' };
/** `mark`: a numbered one's, as it's written (`3.`, `07.`, `2)`); null for a bullet. A list has one kind. */
export interface Point {
  mark: string | null;
  blocks: Block[];
}

/** Quotations and lists in others, at most: deeper ones show as they were written, or at the last one's level. */
const DEEPEST = 4;

// Every expression here is read over whatever a model wrote, 100,000 letters of it or so: none may take longer than its
// length (reply-blocks.test.ts times each one).

/**
 * What's drawn inside a line, by its group: a citation (1, 2), code (3), bold (4), italics (5), a link with a name (6, 7) or
 * bare (8), a tab's handle (9, 10), the mark for Codex's button (11), and what begins with three stars (12): bold italics
 * (13) where three end it (14). Where one or two end what they began, it's all words as they are, so that half of it is
 * never bold first; where nothing does, only the three stars are, and what follows is read as ever.
 */
export const INLINE =
  /\[\[(t\d{1,4}):"([^"\]\n]{1,300})"\]\]|(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|!?\[([^\]\n]{0,200})\]\((https?:\/\/[^\s)]{1,2048})\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|(?<![\w./-])((?:[Tt]ab )?(t\d{1,3}))(?![\w-]|\.\w)|(\[\[make-image\]\])|(\*\*\*(?:(?=[^*\s])(?:([^*\n]*[^*\s])(\*\*\*)|(?:(?!:\/\/)[^*\n[`])*(?<![\s*])\*{1,2}(?![*\w])))?)/g;

/**
 * Three ticks or more, and a language (with another tick behind them, it's code in a sentence), or three tildes or more and
 * a language of one word at most: more than that is something somebody said.
 */
const FENCE = /^( *)(`{3,}(?=[^`]*$)|~{3,}(?!~)(?=(?:[ \t]*[^ \t]+)?[ \t]*$))/;
const HEADING = /^ {0,3}#{1,6}\s+([^]*)$/;
/** Five digits or more are a number that a line begins with, not a point's. */
const LIST = /^(\s*)(?:[-*]\s+|•\s*|(\d{1,4}[.)])\s+)/;
const QUOTE = /^ {0,3}> ?/;
const DIVIDER = /^ {0,3}([-*_])(?: *\1){2,} *$/;
/** All there is of a last line, when it may still become a divider, a point, a table's line, a heading or code, or just words. */
const UNDECIDED = /^(?:[-*_|: ]+|\d{1,4}[.)]|•|#{1,6}|`{1,2}|`{3,}[^`]*|~{1,2}|~{3,}[^]*)$/;
/** What the line under a table's head is made of. */
const UNDER_HEAD = /^[-|: ]*$/;
/**
 * A table's cell is ended by a bar, but not one that's escaped, or in code or a citation's words. A tick that's only a tick
 * (an inch, an apostrophe, a key) makes no code across a bar: code with a bar in it doesn't begin right after a letter or
 * a number, and neither begins nor ends with a space.
 */
const CELL_PART = /\\\||\[\[t\d{1,4}:"[^"\]\n]{1,300}"\]\]|`(?:\\\||[^`|])+`|(?<![\p{L}\p{N}])`(?!\s)[^`]+(?<!\s)`|\||[^\\|`[]+|[^]/gu;
/** A new line in a cell. */
const BREAK = /<br ?\/?>/gi;
/** A cell of the line under a table's head. */
const ALIGNS = /^:?-+:?$/;
const LINE_END = /\r\n?/g;

/** Every expression here, for the test that times them. */
export const EXPRESSIONS = { INLINE, FENCE, HEADING, LIST, QUOTE, DIVIDER, UNDECIDED, UNDER_HEAD, CELL_PART, BREAK, ALIGNS, LINE_END };

/** A table row's cells. */
function cellsOf(line: string): string[] {
  const cells = [''];
  for (const [part] of line.trim().matchAll(CELL_PART)) {
    if (part === '|') cells.push('');
    // A bar in a cell is written `\|`, in code too.
    else if (part.startsWith('`')) cells[cells.length - 1] += part.replaceAll('\\|', '|');
    // A citation is as written, its words and all: it's numbered by them.
    else if (part.startsWith('[[')) cells[cells.length - 1] += part;
    // A new line in a cell can only be written as `<br>`: it's a new line here, and no other tag is anything.
    else cells[cells.length - 1] += part === '\\|' ? '|' : part.replace(BREAK, '\n');
  }
  // The bars at a row's ends are its edges.
  if (cells.length > 1 && !cells[0]!.trim()) cells.shift();
  if (cells.length > 1 && !cells.at(-1)!.trim()) cells.pop();
  return cells.map((cell) =>
    cell
      .split('\n')
      .map((l) => l.trim())
      .join('\n'),
  );
}

/** The line under a table's head, as how its columns are aligned; null for any other line. */
function alignOf(line: string | undefined): Align[] | null {
  if (!line?.includes('|')) return null;
  const cells = cellsOf(line);
  if (!cells.every((cell) => ALIGNS.test(cell))) return null;
  return cells.map((cell) => (cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'end') : 'start'));
}

/** How wide what stands before words is, a tab going on to the next fourth column. */
const widthOf = (space: string): number => [...space].reduce((at, c) => at + (c === '\t' ? 4 - (at % 4) : 1), 0);
const indentOf = (line: string): number => widthOf(line.slice(0, line.length - line.trimStart().length));

/** A line with up to `columns` of what it stands in taken off; what's left of a tab that reaches further is spaces. */
function outdent(line: string, columns: number): string {
  let i = 0;
  let at = 0;
  for (; at < columns && (line[i] === ' ' || line[i] === '\t'); i++) at += line[i] === '\t' ? 4 - (at % 4) : 1;
  return ' '.repeat(Math.max(0, at - columns)) + line.slice(i);
}

/** Nothing but the mark a fence is made of. */
const isMark = (fence: RegExpExecArray, line: string): boolean => {
  const marks = line.trim();
  return marks.length > 0 && marks === fence[2]![0]!.repeat(marks.length);
};
const closes = (fence: RegExpExecArray, line: string): boolean => isMark(fence, line) && line.trim().length >= fence[2]!.length;

/** `writing`: the reply goes on, so its last line isn't finished. */
export function replyBlocks(text: string, writing = false, depth = 0): Block[] {
  const blocks: Block[] = [];
  // A line ends the same however it's written; what's in a quotation or a point has been through here.
  const lines = (depth === 0 ? text.replace(LINE_END, '\n') : text).split('\n');
  const last = lines.length - 1;
  const isQuote = (line: string) => depth < DEEPEST && QUOTE.test(line);
  const tableAt = (i: number): Align[] | null => (lines[i]!.includes('|') && !(writing && i + 1 === last) ? alignOf(lines[i + 1]) : null);
  /** Nothing is shown of it yet. A line that begins with a bar is a table's head if the next one says so. */
  const undecided = (i: number): boolean => {
    if (!writing || i < last - 1) return false;
    if (i === last && UNDECIDED.test(lines[i]!.trim())) return true;
    return lines[i]!.trimStart().startsWith('|') && (i === last || UNDER_HEAD.test(lines[last]!.trim()));
  };
  const begins = (line: string): boolean => FENCE.test(line) || HEADING.test(line) || DIVIDER.test(line) || LIST.test(line) || isQuote(line);
  /** What's in a quotation or a point that ended before line `i`: if that's the end, it isn't finished either. */
  const inner = (own: readonly string[], i: number): Block[] => {
    const between = i === last && !lines[last]!.trim();
    return replyBlocks(`${own.join('\n')}${between ? '\n' : ''}`, writing && (i > last || between), depth + 1);
  };

  let i = 0;
  while (i <= last) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (isQuote(line)) {
      const quoted: string[] = [];
      while (i <= last && isQuote(lines[i]!)) quoted.push(lines[i++]!.replace(QUOTE, ''));
      const said = inner(quoted, i);
      if (said.length > 0) blocks.push({ is: 'quote', blocks: said });
      continue;
    }
    if (undecided(i)) break;
    const fence = FENCE.exec(line);
    if (fence) {
      const code: string[] = [];
      for (i++; i <= last && !closes(fence, lines[i]!); i++) {
        // It may be what closes it.
        if (writing && i === last && isMark(fence, lines[i]!)) continue;
        code.push(outdent(lines[i]!, fence[1]!.length));
      }
      i++;
      blocks.push({ is: 'code', text: code.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ is: 'heading', text: heading[1]! });
      i++;
      continue;
    }
    // Before a list: "- - -" and "* * *" are dividers too.
    if (DIVIDER.test(line)) {
      blocks.push({ is: 'divider' });
      i++;
      continue;
    }
    const first = LIST.exec(line);
    if (first) {
      const items: Point[] = [];
      while (i <= last && !undecided(i) && !DIVIDER.test(lines[i]!)) {
        const point = LIST.exec(lines[i]!);
        if (!point || (point[2] === undefined) !== (first[2] === undefined)) break;
        const said = lines[i++]!.slice(point[0].length);
        if (depth >= DEEPEST) {
          items.push({ mark: point[2] ?? null, blocks: said ? [{ is: 'text', text: said }] : [] });
          continue;
        }
        // What stands further in is the point's own, also after empty lines, and so is its code till it's closed, however it stands.
        const own: string[] = [];
        let open = FENCE.exec(said);
        // How far in they stand is the first one's to say: what comes later never moves what's there.
        let by: number | null = null;
        while (i <= last) {
          if (open) {
            if (closes(open, lines[i]!)) open = null;
            own.push(lines[i++]!);
            continue;
          }
          let next = i;
          while (next <= last && !lines[next]!.trim()) next++;
          if (next > last || indentOf(lines[next]!) < widthOf(first[1]!) + 2) break;
          while (i <= next) own.push(lines[i++]!);
          by ??= indentOf(lines[next]!);
          // A fence is read where it stands in the point: tabs and all.
          open = FENCE.exec(outdent(lines[next]!, by));
        }
        const column = by ?? widthOf(point[0]);
        const held = inner([said, ...own.map((l) => outdent(l, column))], i);
        // Nothing of it can be shown yet: no mark for it either.
        if (held.length === 0 && writing && (i > last || (i === last && !lines[last]!.trim()))) break;
        items.push({ mark: point[2] ?? null, blocks: held });
      }
      if (items.length > 0) blocks.push({ is: 'list', items });
      continue;
    }
    const align = tableAt(i);
    if (align) {
      const head = cellsOf(line);
      const rows: string[][] = [];
      for (i += 2; i <= last; i++) {
        // Empty lines between rows: the table goes on where the next line begins with a bar and isn't another's head.
        let next = i;
        while (next < last && !lines[next]!.trim()) next++;
        if (next > i && !(lines[next]!.trimStart().startsWith('|') && !tableAt(next) && !undecided(next))) break;
        if (!lines[next]!.includes('|') || begins(lines[next]!) || (writing && next === last && UNDECIDED.test(lines[next]!.trim()))) break;
        i = next;
        const cells = cellsOf(lines[i]!);
        rows.push(cells.length > head.length ? [...cells.slice(0, head.length - 1), cells.slice(head.length - 1).join(' | ')] : cells);
      }
      blocks.push({ is: 'table', align, head, rows });
      continue;
    }
    const said = [line];
    for (i++; i <= last && lines[i]!.trim() && !begins(lines[i]!) && !tableAt(i) && !undecided(i); i++) said.push(lines[i]!);
    blocks.push({ is: 'text', text: said.join('\n') });
  }
  return blocks;
}
