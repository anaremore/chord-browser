/**
 * An address's kind (its scheme), as Chromium reads it, whatever comes after. Never by `URL`: Chromium takes the rest of some
 * kinds as it is (`steam:`, `android:`, `drivefs:`), so it opens `steam://a<b`, which `URL` says isn't an address (#749 r1,
 * Opus's B1).
 */
export function kindOf(address: string): { name: string; rest: string } | null {
  // What every browser drops first: controls and spaces around it, and tabs and line breaks anywhere. Counted, never matched at
  // the end: a run of spaces inside (an extension's `data:` address has them as they are) took a pattern a second for 50,000.
  let from = 0;
  let to = address.length;
  while (from < to && address.charCodeAt(from) <= 0x20) from++;
  while (to > from && address.charCodeAt(to - 1) <= 0x20) to--;
  const read = address.slice(from, to).replace(/[\t\n\r]/g, '');
  const found = /^([a-z][a-z0-9+.-]*):/i.exec(read);
  return found ? { name: found[1]!.toLowerCase(), rest: read.slice(found[0].length) } : null;
}
