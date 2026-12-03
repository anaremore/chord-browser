/**
 * Only an address Chord shows itself is ever loaded in a page (#712, S22's checklist, B3). Any other kind (`zoommtg:`,
 * `mailto:`, and `chord:` in a page's session) is a request to open another program, and Electron asks for it in the name of
 * the page that's there (measured), whoever had Chord load it: an extension, a saved tab, a bookmark, sync, what was typed.
 * Nothing of a page's own asked then. So it's stopped here, under every loader there is: `loadURL` itself is wrapped as each
 * page is made, and a saved history is asked about before it's restored.
 *
 * A page's own links never come this way: they're Chromium's navigations, refused in permissions.ts.
 */
import type { Session, WebContents } from 'electron';
import { kindOf } from './address-kind';

/** Kinds of address Chromium shows itself, in every session. Never `javascript`: a script is no page. */
const SHOWN = new Set(['http', 'https', 'file', 'about', 'data', 'blob', 'filesystem', 'chrome', 'chrome-error', 'chrome-extension', 'devtools']);
const SOURCE = 'view-source';

/**
 * Whether an address would be handed to another program in this session, not shown in a page. By its kind alone, never by
 * whether Node can read the rest (address-kind.ts). One with no kind isn't (it fails by itself), nor one of a page's that can't
 * be read, which shows its error.
 */
export function handedOver(url: string, session: Pick<Session, 'protocol'>, platform: NodeJS.Platform = process.platform): boolean {
  const kind = kindOf(url);
  if (!kind) return false;
  // A page's source, of a page that's shown. Once, as Chromium has it.
  if (kind.name === SOURCE) {
    const of = kindOf(kind.rest);
    return !of || of.name === SOURCE || handedOver(kind.rest, session, platform);
  }
  // `C:\page.html`: a file, as Chromium has it on Windows.
  if (platform === 'win32' && kind.name.length === 1) return false;
  // Chord's own kind only where it's registered: its own pages' session.
  return !SHOWN.has(kind.name) && !session.protocol.isProtocolHandled(kind.name);
}

/** From here on, this page loads only what's shown in it. Anything else is refused, as a load that failed. */
export function gateLoads(contents: WebContents): void {
  const load = contents.loadURL.bind(contents);
  contents.loadURL = (url, options) => {
    if (!handedOver(url, contents.session)) return load(url, options);
    const refused = Promise.reject<void>(new Error(`Not loaded: ${kindOf(url)!.name}: isn’t shown in a page`));
    // As Electron's own promise: one nobody listens to isn't an error of Chord's.
    refused.catch(() => undefined);
    return refused;
  };
}
