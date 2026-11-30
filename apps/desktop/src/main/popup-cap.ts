/**
 * #621: a page can't open windows without end. Chord's window-open handler decides every popup (Chromium's popup
 * blocker isn't in play), so a page's script could open any number of tabs, popup windows or mini windows with no
 * click. A popup asked for within a moment of your own click or key in that page is yours, and never counted; any other
 * counts, and past POPUP_CAP of those in POPUP_WINDOW_MS a page's popups are refused, before any page is made, and
 * said once a burst. The page menu's opens are yours too, and never counted (the caller checks).
 */
import type { WebContents } from 'electron';
import { isAgentInput } from './control/input';

/** How soon after your click or key a popup still counts as yours (as a link's gesture, tabs.ts' LINK_GESTURE_MS). */
export const POPUP_GESTURE_MS = 1500;
/** Popups a page may open on its own (no click of yours just before) in POPUP_WINDOW_MS. */
export const POPUP_CAP = 3;
export const POPUP_WINDOW_MS = 10_000;

const gestures = new WeakMap<WebContents, number>();
const counts = new WeakMap<WebContents, number[]>();
const said = new WeakMap<WebContents, number>();

/** Hears your clicks and keys in this page (never the assistant's: control/input.ts). */
export function watchGestures(contents: WebContents): void {
  contents.on('input-event', (_event, input) => {
    if (isAgentInput(contents)) return;
    if (input.type === 'mouseDown' || input.type === 'mouseUp' || input.type === 'keyDown') gestures.set(contents, Date.now());
  });
}

/**
 * Whether this page may open one more popup now: yours (a gesture just before) always, else while it's under the cap.
 * `refused` is called when it isn't, once a burst (the first refusal after the page last opened one, or a window ago).
 */
export function mayOpenPopup(contents: WebContents, refused: () => void, now = Date.now()): boolean {
  if (now - (gestures.get(contents) ?? -Infinity) <= POPUP_GESTURE_MS) return true;
  const recent = (counts.get(contents) ?? []).filter((at) => now - at < POPUP_WINDOW_MS);
  if (recent.length >= POPUP_CAP) {
    counts.set(contents, recent);
    const last = said.get(contents);
    if (last === undefined || now - last >= POPUP_WINDOW_MS) {
      said.set(contents, now);
      refused();
    }
    return false;
  }
  recent.push(now);
  counts.set(contents, recent);
  return true;
}
