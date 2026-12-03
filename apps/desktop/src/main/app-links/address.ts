/**
 * A link's address as another program gets it (#712; S22's checklist, section D): made safe first, then judged, then kept as it
 * is. Electron reads it once more as it opens it, as any address (`/a/%2e%2e/b` becomes `/b`), and may refuse one it can't read.
 * A limit, as in Chromium: what could be an escape stays one (`%DATE%` keeps its first `%`).
 */
import { kindOf } from '../address-kind';
import { mayAsk } from './kinds';

/** Windows cuts or refuses longer ones; elsewhere, far more than any link needs. After escaping. */
const LONGEST: Partial<Record<NodeJS.Platform, number>> = { win32: 2048 };
export const LONGEST_ELSEWHERE = 32_768;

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

/** What a mail link may fill in (RFC 6068, and a reply's two). Any other field is left out: in some programs `attach`, `insert` and others put one of your files in the message. */
const MAIL_FIELDS = new Set(['to', 'cc', 'bcc', 'subject', 'body', 'in-reply-to', 'references']);
const PEOPLE = new Set(['to', 'cc', 'bcc']);

/**
 * A mail link with those fields alone, and nothing in them a mail program could take for another: some are started with
 * `to='…',subject=…`, where a quote or a comma ends one, and some read a second `?` as the first, or a `;` as `&`. Escaped, they
 * say the same. Xfce reads the people's escapes first (`xfce4-compose-mail`): a quote that would end there, before a comma or at
 * the end, is left out of them. No address has one.
 */
function mailAddress(address: string): string {
  const escape = (text: string) => text.replaceAll("'", '%27').replaceAll('?', '%3F').replaceAll(';', '%3B');
  const people = (text: string) => escape(text).replace(/(?:%27)+(?=,|%2C|$)/gi, '');
  const at = address.indexOf('?');
  if (at < 0) return people(address);
  const fields: string[] = [];
  for (const field of address.slice(at + 1).split('&')) {
    const name = field.split('=', 1)[0]!.toLowerCase();
    // The commas between people are the link's own.
    if (MAIL_FIELDS.has(name)) fields.push(PEOPLE.has(name) ? people(field) : escape(field).replaceAll(',', '%2C'));
  }
  return people(address.slice(0, at)) + (fields.length > 0 ? `?${fields.join('&')}` : '');
}

/** The link as it would be opened, or null for one that never is. `url`: a request's, or what was typed; its kind is read as load-gate.ts reads it. */
export function appLink(url: string, platform: NodeJS.Platform = process.platform): AppLink | null {
  const kind = kindOf(url);
  const longest = LONGEST[platform] ?? LONGEST_ELSEWHERE;
  // Before it's escaped, which only makes it longer: a page can send megabytes.
  if (!kind || !mayAsk(kind.name) || kind.name.length + kind.rest.length >= longest) return null;
  const escaped = escapeForProgram(`${kind.name}:${kind.rest}`);
  const address = kind.name === 'mailto' ? mailAddress(escaped) : escaped;
  return address.length > longest ? null : { kind: kind.name, address };
}
