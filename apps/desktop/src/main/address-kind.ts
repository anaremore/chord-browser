/**
 * An address's kind (its scheme), as Chromium reads it, whatever comes after. Never by `URL`: Chromium takes the rest of some
 * kinds as it is (`steam:`, `android:`, `drivefs:`), so it opens `steam://a<b`, which `URL` says isn't an address (#749 r1,
 * Opus's B1).
 */
export function kindOf(address: string): { name: string; rest: string } | null {
  // What every browser drops first: controls and spaces around it, and tabs and line breaks anywhere.
  // eslint-disable-next-line no-control-regex
  const read = address.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '').replace(/[\t\n\r]/g, '');
  const found = /^([a-z][a-z0-9+.-]*):/i.exec(read);
  return found ? { name: found[1]!.toLowerCase(), rest: read.slice(found[0].length) } : null;
}
