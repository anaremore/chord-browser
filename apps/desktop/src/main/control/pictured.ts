/**
 * Frames of *Never read* sites in a picture of a page (#734). What's read as text leaves frames out, or closes these; a
 * picture has whatever the tab shows. Where a frame is on screen can't be told for sure (one inside another process's
 * frame, turned, clipped, under something else, moving), so nothing is blacked out: there's no picture of such a page.
 */
import { isNeverReadable } from '@chord/core';
import type { WebContents } from 'electron';

/**
 * A frame that left a moment ago can still be in what's on screen until the page is drawn again. Only a page that has frames
 * waits this, and only when there are *Never read* sites.
 */
const DRAWN_MS = 250;

/** A frame's site by its address, or by its origin when it has none of its own (`about:blank`, `srcdoc`, `blob:`). */
const onNever = (address: string, never: readonly string[]): boolean => /^(https?|file):/i.test(address) && isNeverReadable(address, never);

/** Whether a frame in the page, at any depth, shown or not, is a *Never read* site's. */
export function hasNeverFrame(contents: WebContents, never: readonly string[]): boolean {
  if (never.length === 0 || contents.isDestroyed()) return false;
  const main = contents.mainFrame;
  return (main?.framesInSubtree ?? []).some((frame) => {
    if (frame === main) return false;
    try {
      return onNever(frame.url, never) || onNever(frame.origin, never);
    } catch {
      // It went as it was asked: what it was is gone, and another that took its place is asked on its own.
      return false;
    }
  });
}

/**
 * The picture `take` takes, or `'never-frame'` if a *Never read* site's frame was in the page at any moment from a little
 * before it until after it: also one that came and went meanwhile. `never`: the list as it is at each look.
 */
export async function pictureWithoutNever<T>(contents: WebContents, never: () => readonly string[], take: () => Promise<T>): Promise<T | 'never-frame'> {
  let came = false;
  const onNavigate = (_event: unknown, url: string) => {
    if (onNever(url, never())) came = true;
  };
  contents.on('did-frame-navigate', onNavigate);
  try {
    if (hasNeverFrame(contents, never())) return 'never-frame';
    if (never().length > 0 && (contents.mainFrame?.framesInSubtree.length ?? 0) > 1) {
      await new Promise((r) => setTimeout(r, DRAWN_MS));
      if (came || hasNeverFrame(contents, never())) return 'never-frame';
    }
    const taken = await take();
    return came || hasNeverFrame(contents, never()) ? 'never-frame' : taken;
  } finally {
    if (!contents.isDestroyed()) contents.off('did-frame-navigate', onNavigate);
  }
}
