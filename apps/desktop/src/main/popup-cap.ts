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
const POPUP_GESTURE_MS = 1500;
/** Popups one gesture of yours may open (#632 r1, the planner's call): Chrome allows one; a sign-in or payment flow, two. */
const POPUPS_PER_GESTURE = 2;
/** Popups one gesture may open on a site granted window-management (e.g. restoring a multi-window layout). */
export const WINDOW_MANAGEMENT_POPUPS_PER_GESTURE = 16;
/** Popups a page (with what it opened) may open on its own (no click of yours just before) in POPUP_WINDOW_MS. */
const POPUP_CAP = 3;
const POPUP_WINDOW_MS = 10_000;

const gestures = new WeakMap<WebContents, { at: number; used: number }>();
const counts = new WeakMap<object, number[]>();
/** A refusal said for this burst: cleared when the page next opens one (#632 r1, N1). */
const said = new WeakSet<object>();

/** Kinds of your input that are a gesture (as tabs.ts' guard takes them: #632 r1, S3). */
const GESTURES = new Set(['mouseDown', 'mouseUp', 'keyDown', 'rawKeyDown', 'touchStart']);

/**
 * Hears your clicks and keys in this page, in any of its frames (never the assistant's: control/input.ts).
 * `input-event` misses a click in a frame of another site (its own process: a "Sign in with Google" or a payment
 * button, #632 r1, S2); `before-mouse-event` hears it, as the window's input goes to that frame.
 */
export function watchGestures(contents: WebContents): void {
  const gesture = (type: string) => {
    if (GESTURES.has(type)) gestures.set(contents, { at: Date.now(), used: 0 });
  };
  contents.on('input-event', (_event, input) => {
    if (!isAgentInput(contents)) gesture(input.type);
  });
  contents.on('before-mouse-event', (_event, mouse) => {
    if (!isAgentInput(contents)) gesture(mouse.type);
  });
}

/** When you last clicked or pressed a key in this page: a click in any frame of it, a key in its own site's (never Chord's for the assistant). */
export const lastGestureIn = (contents: WebContents): number => gestures.get(contents)?.at ?? 0;

/**
 * Whether this page may open one more popup now: yours (a gesture just before, up to POPUPS_PER_GESTURE of them)
 * always; else while what it belongs to (`root`: the page that opened it, and so on up: #632 r1, B1, so popups that
 * open popups share one count) is under the cap. `refused` is called when it isn't, once a burst.
 */
export function mayOpenPopup(contents: WebContents, root: object, refused: () => void, now = Date.now(), perGesture = POPUPS_PER_GESTURE): boolean {
  const g = gestures.get(contents);
  if (g && now - g.at <= POPUP_GESTURE_MS && g.used < perGesture) {
    g.used++;
    said.delete(root);
    return true;
  }
  const recent = (counts.get(root) ?? []).filter((at) => now - at < POPUP_WINDOW_MS);
  if (recent.length >= POPUP_CAP) {
    counts.set(root, recent);
    if (!said.has(root)) {
      said.add(root);
      refused();
    }
    return false;
  }
  recent.push(now);
  counts.set(root, recent);
  said.delete(root);
  return true;
}
