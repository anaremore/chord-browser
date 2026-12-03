/**
 * Frames of *Never read* sites in a picture of a page (#734). What's read as text leaves frames out, or closes these; a
 * picture has whatever the tab shows. Where a frame is on screen can't be told for sure (one inside another process's
 * frame, turned, clipped, under something else, moving), so nothing is blacked out: there's no picture of such a page.
 *
 * A page that has had such a frame has none either, until the tab goes to another document: one that has left can still
 * be in what was drawn last. So each tab's frames are remembered as they come (`followFrames`).
 *
 * Only frames. An image, a video or a background that the page itself shows from such a site is in the picture, and reader
 * view keeps a page's images. Decided, and said in Settings under *Never read* (#751): hiding them as it's taken would change the
 * page, and refusing would cost pictures of ordinary ones.
 */
import { isNeverReadable } from '@chord/core';
import type { WebContents } from 'electron';

/** The most sites remembered of one document: past it, what came isn't known, so there's no picture. */
const SITES_MAX = 200;

/** The sites whose frames came in the page's document, since it was the page's; `document`: which it is, by count. */
interface Came {
  document: number;
  sites: Set<string>;
  more: boolean;
}
const followed = new WeakMap<WebContents, Came>();

/** The site an address is of, as `isNeverReadable` takes it, or null when it has none of its own (`about:`, `data:`, an extension's). */
function siteAddress(address: string): string | null {
  // A blob's address carries the origin that made it.
  const url = address.trim().replace(/^blob:/i, '');
  if (!/^(https?|file):/i.test(url)) return null;
  try {
    const { protocol, host } = new URL(url);
    return `${protocol}//${host}/`;
  } catch {
    return null;
  }
}

/**
 * Remembers the sites of the frames that come in a tab's page, from its start (tabs.ts). One listener for the tab's life,
 * which does nothing for a page without frames but begin again with each document.
 */
export function followFrames(contents: WebContents): Came {
  let came = followed.get(contents);
  if (came) return came;
  const made: Came = { document: 0, sites: new Set(), more: false };
  came = made;
  followed.set(contents, made);
  contents.on('did-frame-navigate', (_event, url, _code, _status, isMainFrame) => {
    if (isMainFrame) {
      made.document++;
      made.more = false;
      if (made.sites.size > 0) made.sites.clear();
      return;
    }
    const site = siteAddress(url);
    if (site === null || made.sites.has(site)) return;
    if (made.sites.size >= SITES_MAX) made.more = true;
    else made.sites.add(site);
  });
  return came;
}

/**
 * Whether the page has, or has had in this document, a frame of a *Never read* site: at any depth, shown or not. The ones it
 * has are asked as well as remembered, by their address and by their origin (`srcdoc`, `about:blank`, a page from before
 * the tab was followed).
 */
export function hasNeverFrame(contents: WebContents, never: readonly string[]): boolean {
  if (never.length === 0 || contents.isDestroyed()) return false;
  const came = followFrames(contents);
  const listed = (address: string) => {
    const site = siteAddress(address);
    return site !== null && isNeverReadable(site, never);
  };
  if (came.more || [...came.sites].some(listed)) return true;
  const main = contents.mainFrame;
  return (main?.framesInSubtree ?? []).some((frame) => {
    if (frame === main) return false;
    try {
      return listed(frame.url) || listed(frame.origin);
    } catch {
      // It went as it was asked: it's remembered from when it came.
      return false;
    }
  });
}

/**
 * The picture `take` takes; `'never-frame'` if the page has or has had a *Never read* site's frame, also one that comes as
 * it's taken; null if the tab went to another document meanwhile. `never`: the list as it is at each look.
 */
export async function pictureWithoutNever<T>(contents: WebContents, never: () => readonly string[], take: () => Promise<T>): Promise<T | 'never-frame' | null> {
  if (hasNeverFrame(contents, never())) return 'never-frame';
  const came = followFrames(contents);
  const { document } = came;
  const taken = await take();
  // Another document's frames aren't this picture's, and this one's aren't remembered any more.
  if (came.document !== document) return null;
  return hasNeverFrame(contents, never()) ? 'never-frame' : taken;
}
