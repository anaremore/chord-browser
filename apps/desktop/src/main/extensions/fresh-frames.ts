/**
 * An extension's own document in a frame of its own document always starts in a window of its own, so the session's frame
 * preloads run for it. A frame of the same origin that has shown nothing yet would otherwise keep its blank first window
 * (and whatever its parent did to it) for the document that comes next. So such a navigation, when the extension's own
 * document asks for it, is held: the frame first shows a blank page of its own (replacing its entry), then goes on to the
 * same address (replacing that one too), or to where its extension sent it meanwhile. One anything else asks for is refused.
 * Its parent hears one load, its own document's, as for any other frame, and its parent's load waits for it (the extensions'
 * preload, packages/chrome-extensions/src/preload.ts, which hears from here which frames are held and which stay).
 */
import { webFrameMain, type Session, type WebContents, type WebFrameMain } from 'electron';
import { isSandboxPage } from './background-frames';
import { isExtensionAddress } from './opened-by';

/**
 * The blank page such a frame shows first. Its parent hears no load of it: the extensions' preload stops that one load,
 * before the page's own listeners (packages/chrome-extensions/src/preload.ts has the same address).
 */
export const FRESH_FRAME = 'about:blank?chord-fresh-frame';

/**
 * Set on a did-start-navigation's details that main stops (holds or refuses) as it starts, for the extensions' webNavigation
 * to report no start of it (packages/chrome-extensions/src/browser/api/web-navigation.ts has the same key). Its listeners
 * hear the same details, after this module's.
 */
export const STOPPED_START = Symbol.for('chord.stoppedStart');

/**
 * What a frame's element hears from here, for its parent's preload (packages/chrome-extensions/src/preload.ts has the same
 * names): it's held (its next load is its blank page's), or it stays where it is (its parent's load needn't wait for it).
 */
export const HELD_EVENT = 'chord-frame-held';
export const STAYS_EVENT = 'chord-frame-stays';
const tell = (name: string): string => `frameElement?.dispatchEvent(new Event(${JSON.stringify(name)}, { bubbles: true, composed: true }))`;

/** Past this many frames followed, the ones gone are let go of. */
const PRUNE_PAST = 64;

/** The extension's origin an address of its document is of, or undefined. */
const extensionOrigin = (url: string): string | undefined => /^(?:blob:|filesystem:)?(chrome-extension:\/\/[a-p]{32})(?=[/?#]|$)/i.exec(url)?.[1]?.toLowerCase();

/** Its parent's load needn't wait for it if the navigation it's about to start is stopped (by its parent's stop(), say). */
const staysIfStopped = `navigation?.addEventListener('navigateerror', () => ${tell(STAYS_EVENT)}, { once: true })`;

/** In the blank page, still there: on to `to`. */
const onward = (to: string): string => `(() => { if (location.href !== ${JSON.stringify(FRESH_FRAME)}) return; ${staysIfStopped}; location.replace(${JSON.stringify(to)}); })()`;

/**
 * Whether `id` is an extension the user has. Electron lists those, and not the ones Chromium loads itself (its PDF viewer;
 * measured in the container), from the moment Chromium has them.
 */
export type Installed = (session: Session, id: string) => boolean;
const listed: Installed = (session, id) => session.extensions.getAllExtensions().some((e) => e.id === id);

interface FrameNavigation {
  isMainFrame: boolean;
  isSameDocument: boolean;
  url: string;
  frame: WebFrameMain | null;
  initiator?: WebFrameMain | null;
  preventDefault(): void;
}

/** A frame's origin now, lowercase; undefined if it can't be read. */
const originOf = (frame: WebFrameMain | null | undefined): string | undefined => {
  try {
    return frame?.origin.toLowerCase();
  } catch {
    return undefined;
  }
};

/** From the moment it's made (web-contents-created). */
export function freshExtensionFrames(contents: Pick<WebContents, 'on' | 'session' | 'getType'>, installed: Installed = listed): void {
  let type: string | undefined;
  try {
    type = contents.getType();
  } catch {
    type = undefined;
  }
  // A background page never shows the extension's own pages in a frame (background-frames.ts refuses them): none is held.
  const background = type === 'backgroundPage';
  /** A document of an extension the user has, and no sandbox page of its manifest (Chromium gives those no extension APIs). */
  const looksAfter = (url: string): boolean => {
    const origin = isExtensionAddress(url) ? extensionOrigin(url) : undefined;
    try {
      return origin !== undefined && installed(contents.session, origin.slice('chrome-extension://'.length)) && !isSandboxPage(url, contents.session);
    } catch {
      return origin !== undefined; // Can't be told: looked after (held or refused).
    }
  };
  /** Whether the navigation of `frame` comes from a document of the extension `frame`'s window is of. */
  const fromItsExtension = (details: FrameNavigation, frame: WebFrameMain): boolean => {
    const own = originOf(frame);
    return own !== undefined && own.startsWith('chrome-extension://') && originOf(details.initiator) === own;
  };
  // Frames of an extension's origin (by their tree node, whose IDs are never reused) that have shown a document: what they
  // show next gets a window of its own. Other frames are never held, so they aren't kept here.
  const shown = new Set<number>();
  // Frames on their way through their blank page: the address they go on to.
  const owed = new Map<number, string>();
  // Frames sent on from their blank page, until that commits: the address.
  const sent = new Map<number, string>();
  // Where an unshown frame of an extension's origin was sent by its extension, until that commits or fails: a redirect goes
  // on from there.
  const began = new Map<number, string>();
  // The frames the above follow, so the ones gone can be let go of.
  const followed = new Map<number, WebFrameMain>();
  const follow = (id: number, frame: WebFrameMain): void => {
    followed.set(id, frame);
    if (followed.size <= PRUNE_PAST) return;
    for (const [known, f] of followed) {
      let gone: boolean;
      try {
        gone = f.detached;
      } catch {
        gone = true;
      }
      if (gone) for (const kept of [shown, owed, sent, began, followed]) kept.delete(known);
    }
  };
  /** Its parent's load needn't wait for `frame`: it stays where it is. */
  const stays = (frame: WebFrameMain): void => void frame.executeJavaScript(tell(STAYS_EVENT)).catch(() => undefined);
  const frameOf = (processId: number, routingId: number): WebFrameMain | undefined => {
    try {
      return webFrameMain.fromId(processId, routingId) ?? undefined;
    } catch {
      return undefined;
    }
  };
  contents.on('did-frame-navigate', (_event, _url, _code, _status, isMainFrame, processId, routingId) => {
    if (isMainFrame) return;
    const frame = frameOf(processId, routingId);
    if (!frame) return;
    began.delete(frame.frameTreeNodeId);
    sent.delete(frame.frameTreeNodeId);
    if (!originOf(frame)?.startsWith('chrome-extension://')) return;
    shown.add(frame.frameTreeNodeId);
    follow(frame.frameTreeNodeId, frame);
  });
  const failed = (_event: unknown, _code: number, _description: string, url: string, isMainFrame: boolean, processId: number, routingId: number) => {
    if (isMainFrame) return;
    const frame = frameOf(processId, routingId);
    if (!frame) return;
    const id = frame.frameTreeNodeId;
    began.delete(id);
    // Its blank page, or where it was sent on from there, didn't come (stopped, say): it stays where it is.
    const blankFailed = url === FRESH_FRAME && owed.has(id);
    const onwardFailed = sent.get(id) === url;
    if (blankFailed) owed.delete(id);
    if (onwardFailed) sent.delete(id);
    if (blankFailed || onwardFailed) stays(frame);
  };
  contents.on('did-fail-load', failed);
  contents.on('did-fail-provisional-load', failed);
  // Once the blank page has loaded: on to the address, unless it was sent elsewhere meanwhile.
  contents.on('did-frame-finish-load', (_event, isMainFrame, processId, routingId) => {
    if (isMainFrame || !owed.size) return;
    const frame = frameOf(processId, routingId);
    const to = frame && owed.get(frame.frameTreeNodeId);
    if (!frame || to === undefined) return;
    // A load that isn't its blank page's (one before it, finishing late): it's still owed.
    try {
      if (frame.url !== FRESH_FRAME) return;
    } catch {
      return;
    }
    owed.delete(frame.frameTreeNodeId);
    sent.set(frame.frameTreeNodeId, to);
    // Somewhere its parent's load doesn't wait for (not one of the extension's documents): it needn't wait now.
    void frame.executeJavaScript(onward(to) + (looksAfter(to) ? '' : `; ${tell(STAYS_EVENT)}`)).catch(() => undefined);
  });
  // Sent elsewhere by its extension as it's held: that's where it goes on to, whichever of its blank page and that
  // navigation wins. One sent there after it's shown a document goes there as any other.
  contents.on('did-start-navigation', (details: FrameNavigation) => {
    if (details.isMainFrame || details.isSameDocument || details.url === FRESH_FRAME) return;
    // One will-frame-navigate stops, below: no start of a navigation to the extension's.
    if (looksAfter(details.url) && (!details.frame || background || keeps(details.frame, details.url))) (details as unknown as Record<symbol, boolean>)[STOPPED_START] = true;
    if (!details.frame) return;
    try {
      const id = details.frame.frameTreeNodeId;
      if (shown.has(id) || !fromItsExtension(details, details.frame)) return;
      if (owed.has(id)) owed.set(id, details.url);
      began.set(id, details.url);
      follow(id, details.frame);
    } catch {
      // Gone meanwhile.
    }
  });
  /** Whether `frame`, to show `url`, would keep its first window: it has shown nothing, and that window is of the same extension. */
  const keeps = (frame: WebFrameMain, url: string): boolean | 'unknown' => {
    let id: number;
    try {
      id = frame.frameTreeNodeId;
    } catch {
      return 'unknown';
    }
    if (shown.has(id)) return false;
    const origin = originOf(frame);
    // A first window takes the origin of whoever made it: a sandboxed or another origin's one is never kept.
    return origin === undefined ? 'unknown' : origin === extensionOrigin(url);
  };
  /** Refused: if it isn't on its way already, it stays where it is. */
  const refuse = (frame: WebFrameMain, details: FrameNavigation): void => {
    details.preventDefault();
    try {
      if (owed.has(frame.frameTreeNodeId) || sent.has(frame.frameTreeNodeId)) return;
    } catch {
      return;
    }
    stays(frame);
  };
  const hold = (frame: WebFrameMain, to: string, details: FrameNavigation): void => {
    details.preventDefault();
    let id: number;
    try {
      id = frame.frameTreeNodeId;
    } catch {
      return; // Gone as it's asked: refused.
    }
    owed.set(id, to);
    follow(id, frame);
    void frame.executeJavaScript(`${tell(HELD_EVENT)}; ${staysIfStopped}; location.replace(${JSON.stringify(FRESH_FRAME)})`).catch(() => owed.delete(id));
  };
  contents.on('will-frame-navigate', (details: FrameNavigation) => {
    if (details.isMainFrame || details.isSameDocument || !looksAfter(details.url)) return;
    // Its frame can't be told: refused.
    if (!details.frame) return details.preventDefault();
    const keep = keeps(details.frame, details.url);
    if (!keep) return;
    // Its own document, or anything else, asks for it: held, or refused.
    if (background || keep === 'unknown' || !fromItsExtension(details, details.frame)) return refuse(details.frame, details);
    hold(details.frame, details.url, details);
  });
  // One that comes there by a redirect: held as well, and sent again to the address its extension first sent it to, so the
  // redirect, and Chromium's own checks of it (an address the extension doesn't make reachable stays refused), come again
  // from a frame that has shown a document.
  contents.on('will-redirect', (details: FrameNavigation) => {
    if (details.isMainFrame || !looksAfter(details.url)) return;
    if (!details.frame) return details.preventDefault();
    const keep = keeps(details.frame, details.url);
    if (!keep) return;
    let first: string | undefined;
    try {
      first = background ? undefined : began.get(details.frame.frameTreeNodeId);
    } catch {
      first = undefined;
    }
    // Where it began isn't known, or something else sent it: refused, and left blank.
    if (first === undefined || keep === 'unknown') return refuse(details.frame, details);
    hold(details.frame, first, details);
  });
}
