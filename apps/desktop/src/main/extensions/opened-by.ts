/**
 * Pages an extension's document opened (#921 r5): a tab, a Peek or mini window, or a popup window, from its page, its
 * popup, its background page or one of its frames in a page. One of the extension's own documents is never kept at the
 * top of such a page: its first document was the extension's to change, and a document of the same origin that comes
 * after it would keep those changes. A navigation or redirect there is refused before it commits; `chrome.tabs.update`
 * (navigateTab) is refused with an error; and one Chord or you load there, or that comes any other way, is replaced by a
 * blank one, its entry taken from the page's history. */
import type { WebContents } from 'electron';

/** An extension's own document's address: its page, or a blob: or filesystem: one it made. */
export const isExtensionAddress = (url: string): boolean => /^(blob:|filesystem:)?chrome-extension:/i.test(url);

/** Whether the frame that opened `contents` is an extension's document (by its origin), or might be: one whose origin can't be read counts. */
export function openedByExtension(contents: Pick<WebContents, 'opener'>): boolean {
  let opener: WebContents['opener'];
  try {
    opener = contents.opener;
  } catch {
    // Can't be told: held, as one of an extension's would be (#921 r6, Fable's N3).
    return true;
  }
  if (!opener) return false;
  try {
    return /^chrome-extension:\/\//i.test(opener.origin);
  } catch {
    return true;
  }
}

/**
 * Whether `contents` has any frame with an opaque origin (#946): a frame sandboxed by its attribute (or a manifest sandbox
 * page) opens windows that keep its sandbox flags only when Chromium makes the window itself, rather than Chord opening a
 * fresh tab in its place. One whose frames can't be read counts.
 */
export function hasOpaqueFrame(contents: Pick<WebContents, 'mainFrame'> | undefined): boolean {
  if (!contents) return false;
  try {
    return contents.mainFrame.framesInSubtree.some((frame) => {
      try {
        return frame.origin === 'null';
      } catch {
        return true;
      }
    });
  } catch {
    return true;
  }
}

/**
 * Whether a popup window (`wirePopup`) may load `url` at its top (#946): never a `blob:` or `filesystem:` document, and
 * never when opened by an unsandboxed extension page or website (only when its opener is opaque, or `noopener`).
 */
export function mayOpenExtensionTop(contents: Pick<WebContents, 'opener'>, url: string): boolean {
  if (!/^chrome-extension:/i.test(url) || openedByExtension(contents)) return false;
  try {
    const opener = contents.opener;
    return opener === null || opener === undefined || opener.origin === 'null';
  } catch {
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
    if (!isMainFrame || !isExtensionAddress(url) || contents.isDestroyed()) return;
    // Once the blank one is there, the extension's entry goes from its history, so Back never lands there again.
    // (Its own did-navigate comes first, as it commits: this waits for the blank one's.)
    const trim = (_event: unknown, to: string) => {
      if (to !== 'about:blank') return;
      contents.off('did-navigate', trim);
      const history = contents.navigationHistory;
      for (let i = history.length() - 1; i >= 0; i--) if (i !== history.getActiveIndex() && isExtensionAddress(history.getEntryAtIndex(i)?.url ?? '')) history.removeEntryAtIndex(i);
    };
    contents.on('did-navigate', trim);
    void contents.loadURL('about:blank').catch(() => undefined);
  });
}

/** Whether `url` may be loaded at the top of `contents`: not an extension's document in a page an extension opened. */
export const mayShow = (contents: object, url: string): boolean => !(fenced.has(contents) && isExtensionAddress(url));

/** What `chrome.tabs.update` says when it can't: the extension can open its page with `chrome.tabs.create` instead. */
export const NOT_HERE = "An extension's page can't be opened in a tab an extension opened. Use chrome.tabs.create.";
