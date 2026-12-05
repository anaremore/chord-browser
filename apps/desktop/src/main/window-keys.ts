/**
 * Where a window's keyboard belongs (#797): one pure function, from what's there, where the keyboard is, and where you
 * put it. As with the views' order (window-stack.ts), nothing else decides, and AppWindow.settleKeys alone acts on it.
 *
 * It stays where you type unless that has gone. It's never moved to what you can't see or what has something over it, and
 * never left on, or sent to, a page that's asking while a box of Chord's that takes a secret or a yes of yours is up: what
 * you were typing could end up there. Nor is it ever given to a box you left (a page could move your keys into it).
 */

/** The places in a window the keyboard can be. */
export type Place =
  /** The page you're on: Peek's, or the focused tab's. */
  | 'page'
  /** That page's own card, while it asks. */
  | 'card'
  /** The popover while it holds a box that takes a secret or a yes of yours. */
  | 'box'
  /** The popover otherwise: find, and what else asks nothing of the keyboard. */
  | 'find'
  | 'menu'
  /** An extension's popup. */
  | 'popup'
  /** The command bar, a list, or Peek's chrome. */
  | 'overlay'
  /** The sidebar, the toolbar and the assistant. */
  | 'shell'
  /** Anything else you see with nothing over it: another pane or its card, developer tools. */
  | 'other';

/** What a window has, as far as its keyboard goes. */
export interface There {
  /** The page you're on is there to type in: not an empty window, nor one behind Chord's error, nor Peek's before its card. */
  page: boolean;
  /** The page you're on is asking: it has a card. */
  asking: boolean;
  /** Something is over that card. */
  cardCovered: boolean;
  /** The popover shows. */
  popover: boolean;
  /** The keyboard may stay in the popover: on macOS, only once Chord or a press of yours put it there (#200). */
  popoverKeeps: boolean;
  /** It holds a box that takes a secret or a yes of yours. */
  box: boolean;
  /** And that box is yours: it asked for the keyboard and you haven't left it since, or you put it there. */
  boxYours: boolean;
  /** That page's card lies over the popover, even in part. */
  popoverCovered: boolean;
  /** Something is over the popover and the page: the command bar or a list, or a page filling the screen. */
  barOrFull: boolean;
  /** The page you're on fills the screen: of Chord's, only the command bar and its card are seen. */
  full: boolean;
  overlay: boolean;
  /** The shell can be typed in where you see it: not a sidebar that has just slid away. */
  shell: boolean;
  /** The keyboard may stay in the menu under a field. */
  menu: boolean;
  /** An extension's popup is on screen. */
  popup: boolean;
  /** The window has one, on screen or still loading off it. */
  popupKeeps: boolean;
}

/** Whether the keyboard may be moved there. */
export function usable(place: Place, w: There): boolean {
  switch (place) {
    case 'page':
      return w.page && !w.asking;
    case 'card':
      return w.asking && !w.cardCovered;
    case 'box':
      return w.popover && w.box && w.boxYours && !w.barOrFull;
    case 'find':
      return w.popover && !w.box && !w.popoverCovered && !w.barOrFull;
    case 'popup':
      return w.popup;
    case 'overlay':
      return w.overlay;
    case 'shell':
      return w.shell && !w.full;
    case 'other':
      return !w.full;
    // Only a click gives the menu the keyboard.
    case 'menu':
      return false;
  }
}

/**
 * Whether the keyboard, there already, may stay: what you type in is still there, though something may have come over it
 * (find under a page's card: it types nothing there). Never what a full screen hides: Space there could press a button
 * you can't see. Nor a page that asks, whatever is over its card.
 */
export function stays(place: Place, w: There): boolean {
  switch (place) {
    case 'page':
      return w.page && !w.asking;
    // A card that waits drops every key: under a box of yours, they're the box's.
    case 'card':
      return w.asking && !(w.cardCovered && w.box && w.boxYours);
    case 'box':
      return w.popover && w.popoverKeeps && w.box && !w.full;
    case 'find':
      return w.popover && w.popoverKeeps && !w.box && !w.full;
    case 'menu':
      return w.menu && !w.full;
    // Given the keyboard as it showed, it keeps it: taken from it, it would close itself (popup.ts). One still loading has none to keep.
    case 'popup':
      return w.popupKeeps;
    case 'overlay':
      return w.overlay;
    case 'shell':
      return w.shell && !w.full;
    case 'other':
      return !w.full;
  }
}

/**
 * Where `place` takes the keyboard, now: the page you're on is its card while it asks. `box`: or the box that covers
 * that, for keys that have to go somewhere; keys sent to the page don't go to a box instead.
 */
function landing(place: Place, w: There, box: boolean): Place | null {
  if (place === 'page' && w.asking) return usable('card', w) ? 'card' : box && usable('box', w) ? 'box' : null;
  return usable(place, w) ? place : null;
}

/** A place you put the keyboard; `choice` is the caller's own. */
export interface Put<Choice> {
  place: Place;
  choice: Choice;
}

/** Where the keyboard goes, and the choice that sends it there, if one does. */
export interface To<Choice> {
  place: Place;
  from?: Put<Choice>;
}

/**
 * Where the keyboard belongs; null: where it is. `now`: where it is, null when nobody you see has it. `wanted`: what asks
 * and has just come into sight, then where this change sends it. `chosen`: everywhere you put it, the latest first, for
 * when what has it can't keep it. With nowhere to go, it stays.
 */
export function keysTo<Choice>(now: Place | null, wanted: readonly Put<Choice>[], chosen: readonly Put<Choice>[], w: There): To<Choice> | null {
  for (const from of wanted) {
    const place = landing(from.place, w, false);
    if (place) return { place, from };
  }
  // A page that asks has its card for the keyboard.
  if (now === 'page' && usable('card', w)) return { place: 'card' };
  if (now && stays(now, w)) return null;
  for (const from of chosen) {
    const place = landing(from.place, w, true);
    if (place) return { place, from };
  }
  for (const otherwise of ['box', 'overlay', 'card', 'page', 'shell'] as const) {
    const place = landing(otherwise, w, true);
    if (place) return { place };
  }
  // Nowhere: it stays, but never with a page that's asking; and nobody having it, the shell, which is the window's own.
  return !now || (now === 'page' && w.asking) ? { place: 'shell' } : null;
}
