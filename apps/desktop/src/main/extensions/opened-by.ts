/**
 * Pages an extension's document opened (#921 r5): a tab, a Peek or mini window, or a popup window, from its page, its
 * popup, its background page or one of its frames in a page. Such a page never shows an extension's own document at the
 * top: its first document was the extension's, and what the extension did to it there stays in a document of the same
 * origin that comes after it. Every way there is refused: the page's own navigation and redirects, `chrome.tabs.update`
 * (navigateTab), and, as a backstop for any other, a document of an extension's that commits there is replaced by a
 * blank one.
 */
import type { WebContents } from 'electron';

/** An extension's own document's address: its page, or a blob: or filesystem: one it made. */
export const isExtensionAddress = (url: string): boolean => /^(blob:|filesystem:)?chrome-extension:/i.test(url);

/** Whether the frame that opened `contents` is an extension's document (by its origin). */
export function openedByExtension(contents: Pick<WebContents, 'opener'>): boolean {
  try {
    return /^chrome-extension:\/\//i.test(contents.opener?.origin ?? '');
  } catch {
    // Its opener is gone, or can't be told: as one with none.
    return false;
  }
}

const fenced = new WeakSet<object>();

interface TopNavigation {
  isMainFrame: boolean;
  url: string;
  preventDefault(): void;
}

/** From the moment it's made (web-contents-created), before its first document can change. */
export function fenceIfOpenedByExtension(contents: WebContents): void {
  if (!openedByExtension(contents)) return;
  fenced.add(contents);
  const refuse = (details: TopNavigation) => {
    if (details.isMainFrame && isExtensionAddress(details.url)) details.preventDefault();
  };
  contents.on('will-frame-navigate', refuse);
  contents.on('will-redirect', refuse);
  contents.on('did-frame-navigate', (_event, url, _code, _status, isMainFrame) => {
    if (isMainFrame && isExtensionAddress(url) && !contents.isDestroyed()) void contents.loadURL('about:blank').catch(() => undefined);
  });
}

/** Whether `url` may be loaded at the top of `contents`: not an extension's document in a page an extension opened. */
export const mayShow = (contents: object, url: string): boolean => !(fenced.has(contents) && isExtensionAddress(url));
