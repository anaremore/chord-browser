/**
 * The engine page's answer, to words (S21, plan.md: *The engine page*). The page never sends text: only numbers from the
 * model's own list of bits of words, which main reads itself (slice 4 checks the file before it does). So it can only make
 * words out of that list.
 */

/** The model's list, `▁the 12` on a line. The last is `<blk>`: nothing said. */
export function readTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const line of text.split('\n')) {
    const at = line.lastIndexOf(' ');
    if (at > 0) tokens[Number(line.slice(at + 1))] = line.slice(0, at);
  }
  return tokens;
}

/** Characters that can't be seen: control and format characters, zero-width and tag ones, marks that turn the writing's direction. */
const UNSEEN = /[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** Lines, tabs and every kind of space. */
const SPACE = /[\t-\r\u0085\u2028\u2029\p{Zs}]/gu;

/** Text someone else wrote, as what can be seen of it, on one line: it goes in a message box. */
export const visible = (text: string): string => text.replace(SPACE, ' ').replace(UNSEEN, '').replace(/ +/g, ' ').trim();

/**
 * Token numbers as words. Null when one isn't in the list. The model's own marks (`<unk>`, `<|en|>`) aren't words, so they're never written.
 * A space at either end stays: words that come step by step may begin, or go on, in the middle of one.
 */
export function toWords(said: ArrayLike<number>, tokens: readonly string[]): string | null {
  let text = '';
  for (let i = 0; i < said.length; i++) {
    const bit = tokens[said[i]!];
    if (bit === undefined) return null;
    if (!/^<.+>$/.test(bit)) text += bit;
  }
  const words = text.replaceAll('▁', ' ');
  const seen = visible(words);
  if (!seen) return words && ' ';
  return `${words.startsWith(' ') ? ' ' : ''}${seen}${words.endsWith(' ') ? ' ' : ''}`;
}
