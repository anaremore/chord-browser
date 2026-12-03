/**
 * A link's address as another program gets it (#712; S22's checklist, section D): made safe first, then judged, then kept as it
 * is. Electron reads it once more as it opens it, as any address (`/a/%2e%2e/b` becomes `/b`), and may refuse one it can't read.
 * A limit, as in Chromium: what could be an escape stays one (`%DATE%` keeps its first `%`).
 */
import { kindOf } from '../address-kind';
import { mayAsk } from './kinds';

/** Windows cuts or refuses longer ones; elsewhere, far more than any link needs. After escaping. */
const LONGEST: Partial<Record<NodeJS.Platform, number>> = { win32: 2048 };
const LONGEST_ELSEWHERE = 32_768;

export interface AppLink {
  /** Its scheme, in lower case, no colon. */
  kind: string;
  /** Whole, escaped: the one to open. */
  address: string;
}

const PLAIN = /[A-Za-z0-9;/?:@&=+$,!'()*\-._~#[\]]/;
const bytes = new TextEncoder();

/**
 * As Chromium escapes an address for another program (`EscapeExternalHandlerValue`): letters, digits and what an address is made
 * of stay, and so does what's escaped already. Electron's `shell.openExternal` does it on Windows and macOS, not on Linux
 * (measured), where a space or a quote would reach the program as it is. Twice is the same as once.
 */
export function escapeForProgram(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; ) {
    const char = String.fromCodePoint(text.codePointAt(i)!);
    i += char.length;
    if (PLAIN.test(char) || (char === '%' && /^[0-9a-f]{2}/i.test(text.slice(i, i + 2)))) out += char;
    else for (const byte of bytes.encode(char)) out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

/**
 * Whether a mail link's field may attach a file: some mail programs on Linux would put one of yours in the message. By its name
 * having `attach` in it, however it's written: Evolution takes `&amp;attach=` too (its handle_mailto skips `amp;`), and a program
 * may stop at a zero character, or read what's escaped more than once.
 */
function attaches(field: string): boolean {
  let name = field.split('=', 1)[0]!;
  for (let i = 0; i < 4 && name.includes('%'); i++) {
    try {
      name = decodeURIComponent(name);
    } catch {
      // Escaped so as not to be read: some program may read it all the same.
      return true;
    }
  }
  return name.toLowerCase().includes('attach');
}

function withoutAttachments(address: string): string {
  const at = address.indexOf('?');
  if (at < 0) return address;
  // Each with the mark before it: a question mark in a subject stays one. A program that takes it for a new field is thought of too.
  const fields = address.slice(at).match(/[&?][^&?]*/g)!.filter((field) => !attaches(field.slice(1)));
  return address.slice(0, at) + fields.join('').replace(/^&/, '?');
}

/** The link as it would be opened, or null for one that never is. `url`: a request's, or what was typed; its kind is read as load-gate.ts reads it. */
export function appLink(url: string, platform: NodeJS.Platform = process.platform): AppLink | null {
  const kind = kindOf(url);
  const longest = LONGEST[platform] ?? LONGEST_ELSEWHERE;
  // Before it's escaped, which only makes it longer: a page can send megabytes.
  if (!kind || !mayAsk(kind.name) || kind.rest.length > longest) return null;
  const escaped = escapeForProgram(`${kind.name}:${kind.rest}`);
  const address = kind.name === 'mailto' ? withoutAttachments(escaped) : escaped;
  return address.length > longest ? null : { kind: kind.name, address };
}
