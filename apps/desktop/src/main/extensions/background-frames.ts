/**
 * A Manifest V2 background page (#923): Electron makes it, with none of the settings Chord gives its pages, so a frame in
 * it gets none of the session's frame preloads. It never shows an extension's own document in a frame: the extension's
 * page, or a blob: or filesystem: document of it, is refused before it commits. The extension's sandbox pages (its
 * manifest's `sandbox.pages`, an opaque origin with no APIs) still load.
 */
import type { Session, WebContents } from 'electron';
import { isExtensionAddress } from './opened-by';

/** The extension's ID and path in an address of its own page, its ID whole (`<id>.` isn't it); undefined for a blob: or filesystem: one, or any other. */
function ownPage(url: string): { id: string; path: string } | undefined {
  const m = /^chrome-extension:\/\/([a-p]{32})(?=[/?#]|$)(\/[^?#]*)?/i.exec(url);
  return m ? { id: m[1]!.toLowerCase(), path: m[2] ?? '/' } : undefined;
}

/** A sandbox page's pattern as Chromium reads it: a path from the extension's root, `*` for anything, matched to the address's path as it is, letter case too (Chromium's own may be looser: this fails closed). */
const matches = (pattern: string, path: string): boolean => {
  const glob = `/${pattern.replace(/^\/+/, '')}`;
  const re = new RegExp(`^${glob.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(path);
};

/**
 * A plain path: each part has a name, none is `.` or `..`, with no backslash and no escaped dot, slash or backslash in it.
 * Chromium may read any other (`//page.html`, say) as another path than the pattern saw, and serve it unsandboxed: so
 * none is a sandbox page here.
 */
const plain = (path: string): boolean => /^(?:\/[^/\\]+)+$|^\/$/.test(path) && !/(?:^|\/)\.{1,2}(?:\/|$)|%(?:2e|2f|5c)/i.test(path);

/** Whether `url` is a sandbox page of its own extension, by the manifest Electron loaded. */
export function isSandboxPage(url: string, session: Pick<Session, 'extensions'>): boolean {
  const page = ownPage(url);
  if (!page || !plain(page.path)) return false;
  let pages: unknown;
  try {
    pages = (session.extensions.getExtension(page.id)?.manifest as { sandbox?: { pages?: unknown } } | undefined)?.sandbox?.pages;
  } catch {
    return false;
  }
  // The address's own path, as Chromium matches it: escaped, never decoded.
  return Array.isArray(pages) && pages.some((p) => typeof p === 'string' && matches(p, page.path));
}

interface FrameNavigation {
  isMainFrame: boolean;
  url: string;
  preventDefault(): void;
}

/** From the moment it's made (web-contents-created): only a background page is held so. */
export function fenceBackgroundPage(contents: Pick<WebContents, 'getType' | 'session' | 'on'>): void {
  let type: string;
  try {
    type = contents.getType();
  } catch {
    return;
  }
  if (type !== 'backgroundPage') return;
  const refuse = (details: FrameNavigation) => {
    try {
      if (details.isMainFrame || !isExtensionAddress(details.url) || isSandboxPage(details.url, contents.session)) return;
    } catch {
      // One that can't be told is refused.
    }
    details.preventDefault();
  };
  contents.on('will-frame-navigate', refuse);
  contents.on('will-redirect', refuse);
}
