/**
 * A link's address as another program gets it (#712; S22's checklist, section D): made safe first, then judged, then kept as it
 * is. Nothing reads it again after, so what's opened is what was judged.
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

/** The name of one of a mail link's fields, however it's written. */
function fieldOf(part: string): string {
  const name = part.split('=', 1)[0]!;
  try {
    return decodeURIComponent(name).trim().toLowerCase();
  } catch {
    // Escaped so as not to be read: some program may read it all the same.
    return 'attach';
  }
}

const ATTACHES = new Set(['attach', 'attachment']);
/** A mail link without its attachments: some mail programs on Linux would put a file of yours in the message. */
function withoutAttachments(address: string): string {
  const at = address.indexOf('?');
  if (at < 0) return address;
  // Each with the mark before it: a question mark in a subject stays one. A program that takes it for a new field is thought of too.
  const fields = address.slice(at).match(/[&?][^&?]*/g)!.filter((field) => !ATTACHES.has(fieldOf(field.slice(1))));
  return address.slice(0, at) + fields.join('').replace(/^&/, '?');
}

/** The link as it would be opened, or null for one that never is. `url`: a request's, or what was typed; its kind is read as load-gate.ts reads it. */
export function appLink(url: string, platform: NodeJS.Platform = process.platform): AppLink | null {
  const kind = kindOf(url);
  if (!kind || !mayAsk(kind.name)) return null;
  const escaped = escapeForProgram(`${kind.name}:${kind.rest}`);
  const address = kind.name === 'mailto' ? withoutAttachments(escaped) : escaped;
  return address.length > (LONGEST[platform] ?? LONGEST_ELSEWHERE) ? null : { kind: kind.name, address };
}
