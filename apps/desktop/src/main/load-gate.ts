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

/** Kinds of address Chromium shows itself, in every session. Never `javascript:`: a script is no page. */
const SHOWN = new Set(['http:', 'https:', 'file:', 'about:', 'data:', 'blob:', 'filesystem:', 'chrome:', 'chrome-error:', 'chrome-extension:', 'devtools:']);
const SOURCE = 'view-source:';

/** Whether an address would be handed to another program in this session, not shown in a page. One that can't be read (none, or no kind) isn't: it fails by itself. */
export function handedOver(url: string, session: Pick<Session, 'protocol'>): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol: kind, href } = new URL(url);
  // A page's source, of a page that's shown. Once, as Chromium has it.
  if (kind === SOURCE) {
    const of = href.slice(SOURCE.length);
    return !URL.canParse(of) || new URL(of).protocol === SOURCE || handedOver(of, session);
  }
  // Chord's own kind only where it's registered: its own pages' session.
  return !SHOWN.has(kind) && !session.protocol.isProtocolHandled(kind.slice(0, -1));
}

/** From here on, this page loads only what's shown in it. Anything else is refused, as a load that failed. */
export function gateLoads(contents: WebContents): void {
  const load = contents.loadURL.bind(contents);
  contents.loadURL = (url, options) => (handedOver(url, contents.session) ? Promise.reject(new Error(`Not loaded: ${new URL(url).protocol} isn’t shown in a page`)) : load(url, options));
}
