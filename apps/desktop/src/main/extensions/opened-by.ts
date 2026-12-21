/**
 * Pages an extension's document opened (#921 r5): a tab, a Peek or mini window, or a popup window, from its page, its
 * popup, its background page or one of its frames in a page. One of the extension's own documents is never kept at the
 * top of such a page: its first document was the extension's to change, and a document of the same origin that comes
 * after it would keep those changes. A navigation or redirect there is refused before it commits; `chrome.tabs.update`
 * (navigateTab) is refused with an error; and one Chord or you load there, or that comes any other way, is replaced by a
 * blank one, its entry taken from the page's history. */
import type { Session, WebContents, WebFrameMain } from 'electron';
import { isFrameReachable } from './links';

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

/**
 * The origin `frame` reaches an extension's page as (#954): its own; for an opaque (sandboxed) one, the origin its document
 * would otherwise have had, as Chromium's precursor: its address's, or for an about:blank or about:srcdoc subframe its
 * parent's (a cross-origin parent that sent a sandboxed grandchild inside an extension frame to about:blank leaves a blank
 * document that runs no script of the parent's; a top-level sandboxed about:blank popup has no parent and returns undefined,
 * failing closed). Undefined if that can't be told (a data: document, or one that can't be read).
 */
export function reachingOrigin(frame: Pick<WebFrameMain, 'origin' | 'url' | 'parent'> | null | undefined): string | undefined {
  let at: Pick<WebFrameMain, 'origin' | 'url' | 'parent'> | null | undefined = frame;
  for (let depth = 0; at && depth < 32; depth++) {
    try {
      const origin = at.origin;
      if (origin !== 'null') return origin;
      const url = at.url.replace(/^blob:/i, '');
      const extension = /^chrome-extension:\/\/[a-p]{32}(?=[/?#]|$)/i.exec(url);
      if (extension) return extension[0].toLowerCase();
      if (/^https?:/i.test(url)) return new URL(url).origin;
      if (!/^about:(blank|srcdoc)(?=[?#]|$)/i.test(url)) return undefined;
      at = at.parent;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export type ExtensionOpen = 'adopt' | 'own' | 'refuse';

/**
 * How a window that `frame` opens at an extension's page `url` goes (#954): nowhere (`refuse`) unless `frame` may reach that
 * page by the extension's `web_accessible_resources` (its own extension's documents always may), as Chrome. A sandboxed
 * frame's is the window Chromium made (`adopt`), keeping its flags (#946); any other's opens on its own, with no opener (`own`,
 * #921). A frame that can't be read, or none: refused.
 */
export function extensionOpenFrom(session: Pick<Session, 'extensions'>, url: string, frame: Pick<WebFrameMain, 'origin' | 'url' | 'parent'> | null | undefined): ExtensionOpen {
  let opaque: boolean;
  try {
    if (!frame) return 'refuse';
    opaque = frame.origin === 'null';
  } catch {
    return 'refuse';
  }
  if (!isFrameReachable(session, url, reachingOrigin(frame))) return 'refuse';
  return opaque ? 'adopt' : 'own';
}

/** The same, for a window Chromium made, by its opener; `initiator` for one with none (`noopener`, a link's target): its first navigation's initiator says. */
export function extensionOpenOf(contents: Pick<WebContents, 'opener' | 'session'>, url: string): ExtensionOpen | 'initiator' {
  let opener: WebContents['opener'];
  try {
    opener = contents.opener;
  } catch {
    return 'refuse';
  }
  return opener ? extensionOpenFrom(contents.session, url, opener) : 'initiator';
}

/**
 * Whether every frame of `contents` may reach an extension's page `url` at a window's top (`all`), none may (`none`), or some
 * may (`some`): Electron doesn't say which frame asked for a window (#954). `framesInSubtree` covers every frame in the page
 * (fenced frames are off in Electron); one that can't be read, or an empty frame list, counts as one that can't. A sandboxed
 * frame reaches as its precursor origin (`reachingOrigin`), matching `extensionOpenFrom`.
 */
export function framesReaching(contents: Pick<WebContents, 'mainFrame' | 'session'>, url: string): 'all' | 'none' | 'some' {
  let reach: boolean[];
  try {
    reach = contents.mainFrame.framesInSubtree.map((frame) => {
      try {
        return isFrameReachable(contents.session, url, reachingOrigin(frame));
      } catch {
        return false;
      }
    });
  } catch {
    return 'none';
  }
  if (reach.length === 0) return 'none';
  return reach.every(Boolean) ? 'all' : reach.some(Boolean) ? 'some' : 'none';
}

const fenced = new WeakSet<object>();

interface TopNavigation {
  isMainFrame: boolean;
  isSameDocument?: boolean;
  url: string;
  initiator?: WebFrameMain | null;
  preventDefault(): void;
}

const installedExtensionOrigin = (session: Session | undefined, url: string): string | undefined => {
  if (!isExtensionAddress(url)) return undefined;
  const match = /^(?:blob:|filesystem:)?(chrome-extension:\/\/([a-p]{32}))(?=[/?#]|$)/i.exec(url);
  if (!match) return 'chrome-extension://invalid';
  if (!session?.extensions) return undefined;
  try {
    return session.extensions.getExtension(match[2]!.toLowerCase()) ? match[1]!.toLowerCase() : undefined;
  } catch {
    return match[1]!.toLowerCase();
  }
};

const hopOriginOf = (url: string): string => {
  const plain = url.replace(/^(?:blob:|filesystem:)/i, '');
  const extension = /^chrome-extension:\/\/[a-p]{32}(?=[/?#]|$)/i.exec(plain);
  if (extension) return extension[0].toLowerCase();
  try {
    return new URL(plain).origin.toLowerCase();
  } catch {
    return 'invalid';
  }
};

const originAllowedForTop = (session: Session, url: string, targetOrigin: string, by: string | null | undefined): boolean => {
  if (!by) return false;
  if (by === targetOrigin) return true;
  return isFrameReachable(session, url, by);
};

const mayReachTop = (session: Session, url: string, targetOrigin: string, initiator: WebFrameMain): boolean =>
  originAllowedForTop(session, url, targetOrigin, reachingOrigin(initiator)?.toLowerCase());

/**
 * From the moment it's made (web-contents-created), before its first document can change:
 * - A page an extension's document opened never shows an extension's own document at the top (#921 r5).
 * - Any other page's top frame reaches an installed extension's document (directly or by a redirect) only when Chord loaded it
 *   there itself (`loadURL`, back/forward — which never emit `will-frame-navigate`) or its initiator and every redirect hop may
 *   reach it by `web_accessible_resources` (#954: Electron doesn't check `web_accessible_resources` on top-frame navigations or
 *   redirects, and a missing `will-frame-navigate` initiator means the initiating frame detached before the event fired).
 */
export function fenceIfOpenedByExtension(contents: WebContents): void {
  if (!openedByExtension(contents)) {
    const birthOpenerOrigin = (() => {
      try {
        return contents.opener ? reachingOrigin(contents.opener)?.toLowerCase() : undefined;
      } catch {
        return undefined;
      }
    })();
    let topCommitted = false;
    let lastTopUrl: string | undefined;
    // `undefined`: browser-initiated (no initiator frame); `null`: frame initiator whose origin couldn't be read; `string`: initiator origin.
    let startedBy: string | null | undefined;
    const topHops = new Set<string>();
    const clearTop = () => {
      lastTopUrl = undefined;
      startedBy = undefined;
      topHops.clear();
    };
    const initialOpenerOrigin = (): string | undefined => {
      if (topCommitted) return undefined;
      try {
        return (contents.opener ? reachingOrigin(contents.opener)?.toLowerCase() : undefined) ?? birthOpenerOrigin;
      } catch {
        return birthOpenerOrigin;
      }
    };
    contents.on('did-start-navigation', (details: { isMainFrame: boolean; isSameDocument?: boolean; url: string; initiator?: WebFrameMain | null }) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      lastTopUrl = details.url;
      startedBy = details.initiator ? (reachingOrigin(details.initiator)?.toLowerCase() ?? null) : initialOpenerOrigin();
      topHops.clear();
    });
    contents.on('will-frame-navigate', (details: TopNavigation) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      const target = installedExtensionOrigin(contents.session, details.url);
      if (target === undefined) return;
      // When the initiating frame detached before `will-frame-navigate` fired (e.g. an ExtensionPopup closing on blur during
      // `window.open`), `details.initiator` is null; fall back to `startedBy` recorded at `did-start-navigation` (or `contents.opener`),
      // failing closed whenever neither resolved an origin.
      const liveAllowed = details.initiator
        ? mayReachTop(contents.session, details.url, target, details.initiator)
        : typeof startedBy === 'string' && originAllowedForTop(contents.session, details.url, target, startedBy);
      const recordedAllowed = startedBy === undefined || originAllowedForTop(contents.session, details.url, target, startedBy);
      if (!liveAllowed || !recordedAllowed) details.preventDefault();
    });
    contents.on('will-redirect', (details: TopNavigation) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      if (lastTopUrl !== undefined) topHops.add(hopOriginOf(lastTopUrl));
      lastTopUrl = details.url;
      const target = installedExtensionOrigin(contents.session, details.url);
      if (target === undefined) return;
      const liveAllowed = !details.initiator || mayReachTop(contents.session, details.url, target, details.initiator);
      const recordedAllowed = startedBy === undefined || originAllowedForTop(contents.session, details.url, target, startedBy);
      const hopsAllowed = topHops.size > 0 && [...topHops].every((hop) => hop === target || isFrameReachable(contents.session, details.url, hop));
      if (!liveAllowed || !recordedAllowed || !hopsAllowed) details.preventDefault();
    });
    contents.on('did-navigate', () => {
      topCommitted = true;
      clearTop();
    });
    contents.on('did-fail-load', (_event: unknown, _code: number, _desc: string, _url: string, isMainFrame: boolean) => {
      if (isMainFrame) clearTop();
    });
    return;
  }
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
