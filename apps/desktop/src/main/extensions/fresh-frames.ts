/**
 * An extension's own document in a frame of its own document always starts in a window of its own, so the session's frame
 * preloads run for it. A frame of the same origin that has shown nothing yet would otherwise keep its blank first window
 * (and whatever its parent did to it) for the document that comes next. So such a navigation is held: the frame first shows
 * a blank page of its own (replacing its entry), then goes on to the same address (replacing that one too). Its parent
 * hears one load, its own document's, as for any other frame.
 */
import { webFrameMain, type WebContents, type WebFrameMain } from 'electron';
import { isSandboxPage } from './background-frames';
import { isExtensionAddress } from './opened-by';

/** The extension's origin an address of its document is of, or undefined. */
/**
 * The blank page such a frame shows first. Its parent hears no load of it: the extensions' preload stops that one load,
 * before the page's own listeners (packages/chrome-extensions/src/preload.ts has the same address).
 */
export const FRESH_FRAME = 'about:blank?chord-fresh-frame';

const extensionOrigin = (url: string): string | undefined => /^(?:blob:|filesystem:)?(chrome-extension:\/\/[a-p]{32})(?=[/?#]|$)/i.exec(url)?.[1]?.toLowerCase();

/**
 * In the blank page: on to `to`, unless its page has sent it elsewhere since it was sent to `as` (its frame element, of its
 * parent's realm, names another address now).
 */
const onward = ({ to, as }: Owed): string =>
  `(() => { if (location.href !== ${JSON.stringify(FRESH_FRAME)}) return; const e = frameElement; if (e && /^i?frame$/i.test(e.localName) && e.src !== ${JSON.stringify(as)}) return; location.replace(${JSON.stringify(to)}); })()`;

/** Where a held frame goes on to, and the address its page sent it to (another, if it came there by a redirect). */
interface Owed {
  to: string;
  as: string;
}

interface FrameNavigation {
  isMainFrame: boolean;
  isSameDocument: boolean;
  url: string;
  frame: WebFrameMain | null;
  preventDefault(): void;
}

/** From the moment it's made (web-contents-created). */
export function freshExtensionFrames(contents: Pick<WebContents, 'on' | 'session'>): void {
  // Frames (by their tree node, whose IDs are never reused) that have shown a document of their own: what they show next gets a window of its own.
  const shown = new Set<number>();
  // Frames on their way through their blank page; and where each frame's navigation under way began.
  const owed = new Map<number, Owed>();
  const began = new Map<number, string>();
  const frameOf = (processId: number, routingId: number): WebFrameMain | undefined => {
    try {
      return webFrameMain.fromId(processId, routingId) ?? undefined;
    } catch {
      return undefined;
    }
  };
  contents.on('did-frame-navigate', (_event, _url, _code, _status, isMainFrame, processId, routingId) => {
    if (!isMainFrame) {
      const frame = frameOf(processId, routingId);
      if (frame) shown.add(frame.frameTreeNodeId);
    }
  });
  // Once the blank page has loaded (its page has heard so, and done what it does then): on to the address, unless it was sent elsewhere.
  contents.on('did-frame-finish-load', (_event, isMainFrame, processId, routingId) => {
    if (isMainFrame || !owed.size) return;
    const frame = frameOf(processId, routingId);
    const to = frame && owed.get(frame.frameTreeNodeId);
    if (!frame || !to) return;
    owed.delete(frame.frameTreeNodeId);
    // Still blank, and its frame element not given another address meanwhile (its page's own navigation, which main may hear only after this).
    void frame.executeJavaScript(onward(to)).catch(() => undefined);
  });
  // Sent elsewhere meanwhile (its page, after the blank one came, or as it came): that's where it goes, and nothing is owed.
  contents.on('did-start-navigation', (details: FrameNavigation) => {
    if (details.isMainFrame || details.isSameDocument || details.url === FRESH_FRAME) return;
    try {
      if (!details.frame) return;
      owed.delete(details.frame.frameTreeNodeId);
      began.set(details.frame.frameTreeNodeId, details.url);
    } catch {
      // Gone meanwhile.
    }
  });
  const hold = (details: FrameNavigation) => {
    // A sandbox page has an origin of its own (no window is kept for it).
    if (details.isMainFrame || details.isSameDocument || !isExtensionAddress(details.url) || isSandboxPage(details.url, contents.session)) return;
    const frame = details.frame;
    if (!frame) return;
    let id: number;
    try {
      id = frame.frameTreeNodeId;
    } catch {
      // Gone as it's asked: refused.
      return details.preventDefault();
    }
    if (shown.has(id)) return;
    // A blank frame takes its parent's origin: only then would its window be kept. One that can't be read is held.
    let parentOrigin: string | undefined;
    try {
      parentOrigin = frame.parent?.origin;
    } catch {
      parentOrigin = undefined;
    }
    if (parentOrigin !== undefined && parentOrigin.toLowerCase() !== extensionOrigin(details.url)) return;
    details.preventDefault();
    owed.set(id, { to: details.url, as: began.get(id) ?? details.url });
    void frame.executeJavaScript(`location.replace(${JSON.stringify(FRESH_FRAME)})`).catch(() => owed.delete(id));
  };
  contents.on('will-frame-navigate', hold);
  // One that comes there by a redirect (an extension's own, by webRequest) too.
  contents.on('will-redirect', hold);
}
