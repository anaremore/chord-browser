/**
 * A reply's blocks: the small Markdown subset the assistant's panel shows (DESIGN.md §7.8). Pure: Assistant.tsx draws each with
 * its own elements, so nothing a model writes is ever HTML. What's inside a line (bold, links, citations) is Inline's.
 */

export type Align = 'start' | 'center' | 'end';
export type Block =
  | { is: 'text' | 'heading' | 'code'; text: string }
  /** `start`: its first number, as it's written: what's between two points can end a list, and the next one goes on. */
  | { is: 'list'; ordered: boolean; start: number; items: { text: string; within: Block[] }[] }
  | { is: 'quote'; blocks: Block[] }
  /** A row can have fewer cells than the head, never more. */
  | { is: 'table'; align: Align[]; head: string[]; rows: string[][] }
  | { is: 'divider' };

/** Quotations and lists in others, at most: deeper ones show as they were written, or at the last one's level. */
const DEEPEST = 4;

const FENCE = '```';
const HEADING = /^#{1,4}\s+(.*)$/;
const LIST = /^(\s*)(?:[-*]|(\d+)\.)\s+/;
const QUOTE = /^ {0,3}> ?/;
const DIVIDER = /^ {0,3}([-*_])(?: *\1){2,} *$/;
/** The last line while it's being written, when all there is of it is what a divider, a quotation, a list, a heading or code begins with. */
const BEGUN = /^ {0,3}(?:[-*_]{1,2}|\d{1,3}\.|>|#{1,4}|`{1,2}) *$/;
/** A table's cell is ended by a bar, but not one that's escaped, or in code or a citation's words. */
const CELL_PART = /\\\||\[\[t\d{1,4}:"[^"\]\n]{1,300}"\]\]|`[^`]+`|\||[^\\|`[]+|[^]/g;

/** A table row's cells. */
function cellsOf(line: string): string[] {
  const cells = [''];
  for (const [part] of line.trim().matchAll(CELL_PART)) {
    if (part === '|') cells.push('');
    else cells[cells.length - 1] += part === '\\|' ? '|' : part;
  }
  // The bars at a row's ends are its edges.
  if (cells.length > 1 && !cells[0]!.trim()) cells.shift();
  if (cells.length > 1 && !cells.at(-1)!.trim()) cells.pop();
  // A new line in a cell can only be written as `<br>`: it's a new line here, and no other tag is anything.
  return cells.map((cell) =>
    cell
      .split(/<br ?\/?>/i)
      .map((l) => l.trim())
      .join('\n'),
  );
}

/** The line under a table's head, as how its columns are aligned; null for any other line. */
function alignOf(line: string | undefined): Align[] | null {
  if (!line?.includes('|')) return null;
  const cells = cellsOf(line);
  if (!cells.every((cell) => /^:?-+:?$/.test(cell))) return null;
  return cells.map((cell) => (cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'end') : 'start'));
}

/** A table that begins here: its head, and the line under it. While it's being written, its head is enough, or a part of that line. */
function tableAt(lines: readonly string[], i: number, writing: boolean): { align: Align[]; head: string[] } | null {
  const line = lines[i]!;
  if (!line.includes('|')) return null;
  const align = alignOf(lines[i + 1]);
  if (align) return { align, head: cellsOf(line) };
  const under = lines[i + 1];
  const begun = writing && i + 2 >= lines.length && /^ {0,3}\|/.test(line) && (under === undefined || /^[\s|:-]*$/.test(under));
  return begun ? { align: [], head: cellsOf(line) } : null;
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** Lines that stand further in than a list's point, and so are its own, without what they all stand in by. */
function dedented(lines: readonly string[]): string {
  const by = lines.reduce((least, l) => (l.trim() ? Math.min(least, indentOf(l)) : least), Infinity);
  return lines.map((l) => l.slice(Math.min(by, indentOf(l)))).join('\n');
}

/** `writing`: the reply goes on, so its last line may be the beginning of something. */
export function replyBlocks(text: string, writing = false, depth = 0): Block[] {
  const blocks: Block[] = [];
  const lines = text.split('\n');
  if (writing && BEGUN.test(lines.at(-1)!)) lines.pop();
  const isQuote = (line: string) => depth < DEEPEST && QUOTE.test(line);
  /** Whether something other than text begins here. */
  const begins = (i: number) => {
    const line = lines[i]!;
    return line.startsWith(FENCE) || HEADING.test(line) || DIVIDER.test(line) || LIST.test(line) || isQuote(line) || tableAt(lines, i, writing) !== null;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith(FENCE)) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith(FENCE)) code.push(lines[i++]!);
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
    if (LIST.test(line)) {
      const [, indent, number] = LIST.exec(line)!;
      const list: Extract<Block, { is: 'list' }> = { is: 'list', ordered: number !== undefined, start: Math.min(Number(number ?? 1), 1_000_000), items: [] };
      while (i < lines.length && !DIVIDER.test(lines[i]!)) {
        const point = LIST.exec(lines[i]!);
        if (!point || (point[2] !== undefined) !== list.ordered) break;
        const text = lines[i++]!.slice(point[0].length);
        // What stands further in is the point's own: a list, or more words, also after an empty line.
        const own: string[] = [];
        while (depth < DEEPEST && i < lines.length) {
          const next = lines[i]!.trim() ? i : i + 1;
          if (!lines[next]?.trim() || indentOf(lines[next]!) < indent!.length + 2) break;
          while (i <= next) own.push(lines[i++]!);
        }
        list.items.push({ text, within: own.length > 0 ? replyBlocks(dedented(own), writing && i >= lines.length, depth + 1) : [] });
      }
      blocks.push(list);
      continue;
    }
    if (isQuote(line)) {
      const quoted: string[] = [];
      while (i < lines.length && isQuote(lines[i]!)) quoted.push(lines[i++]!.replace(QUOTE, ''));
      const inner = replyBlocks(quoted.join('\n'), writing && i >= lines.length, depth + 1);
      if (inner.length > 0) blocks.push({ is: 'quote', blocks: inner });
      continue;
    }
    const table = tableAt(lines, i, writing);
    if (table) {
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.includes('|') && !isQuote(lines[i]!)) rows.push(cellsOf(lines[i++]!).slice(0, table.head.length));
      blocks.push({ is: 'table', ...table, rows });
      continue;
    }
    const said = [lines[i++]!];
    while (i < lines.length && lines[i]!.trim() && !begins(i)) said.push(lines[i++]!);
    blocks.push({ is: 'text', text: said.join('\n') });
  }
  return blocks;
}
