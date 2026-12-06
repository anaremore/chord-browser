/**
 * #619: a link you clicked in a floating page's (Peek's, a mini window's) own top document loads right there again, as
 * it did before #606. Chord's page preload reports a trusted, plain click on a top-document link that opens a new
 * window (`target=_blank`), from its own world, before the page's handlers; main's window-open handler takes it once,
 * for that address, within a second, when the popup is the one such a link makes (a tab in front, no window features).
 * Everything else a floating page opens stays a tab behind or a mini window (#606): a frame's links (its clicks never
 * reach the top document), scripts' `window.open`, and anything without a matching click.
 */
import type { HandlerDetails, WebContents } from 'electron';
import { sameUrl } from './menu-open';

/** How long a click's open has to reach main's window-open handler. */
const LINK_CLICK_MS = 1000;

const clicks = new WeakMap<WebContents, { href: string; at: number }>();

/** Hears the page preload's `page:linkClick` reports for this page's top frame. */
export function hearLinkClicks(contents: WebContents): void {
  contents.ipc.on('page:linkClick', (event, raw: unknown) => {
    // The top frame's own preload only (#923 r1, N1): never a frame below it, nor one that's gone.
    if (!event.senderFrame || event.senderFrame.parent || event.senderFrame !== contents.mainFrame || typeof raw !== 'object' || raw === null) return;
    const href = (raw as { href?: unknown }).href;
    // The page cancelled the click after all (#629 r1, Opus's S1): it's taken back.
    if (href === null) return void clicks.delete(contents);
    if (typeof href !== 'string' || !/^https?:/i.test(href)) return;
    clicks.set(contents, { href, at: Date.now() });
  });
  // A new top document: a click on the last one's link is never the new one's.
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) clicks.delete(contents);
  });
}

/** Whether this popup is the one a link you just clicked in the page's top makes: taken once. */
export function takeLinkClick(contents: WebContents, { url, disposition, features }: Pick<HandlerDetails, 'url' | 'disposition' | 'features'>): boolean {
  const click = clicks.get(contents);
  if (!click || Date.now() - click.at > LINK_CLICK_MS || disposition !== 'foreground-tab' || features !== '' || !sameUrl(click.href, url)) return false;
  clicks.delete(contents);
  return true;
}
