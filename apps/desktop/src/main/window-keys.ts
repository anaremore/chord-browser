/**
 * Who gets a window's keyboard when something goes (#797): one pure function, from what's there, where the keyboard is,
 * and where it was before what's going took it. As with the views' order (window-stack.ts), nothing else decides.
 *
 * It stays where you type unless that has gone. It's never moved to what you can't see or what has something over it, and
 * never left on, or sent to, a page that's asking while a box of Chord's that takes a secret or a yes of yours is up: what
 * you were typing could end up there.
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
  /** Anything else you see: another pane, its card, developer tools. */
  | 'other';

/** What a window has, as far as its keyboard goes. */
export interface There {
  /** The page you're on is asking: it has a card. */
  asking: boolean;
  /** Something is over that card. */
  cardCovered: boolean;
  /** The popover shows. */
  popover: boolean;
  /** It holds a box that takes a secret or a yes of yours. */
  box: boolean;
  /** That page's card lies over the popover, even in part. */
  popoverCovered: boolean;
  /** Something is over the popover and the page: the command bar or a list, or a page filling the screen. */
  barOrFull: boolean;
  overlay: boolean;
  /** The shell can be typed in where you see it. */
  shell: boolean;
  menu: boolean;
  popup: boolean;
}

/** Whether the keyboard may be moved there. */
export function usable(place: Place, w: There): boolean {
  switch (place) {
    case 'page':
      return !w.asking;
    case 'card':
      return w.asking && !w.cardCovered;
    case 'box':
      return w.popover && w.box && !w.barOrFull;
    case 'find':
      return w.popover && !w.box && !w.popoverCovered && !w.barOrFull;
    case 'popup':
      return w.popup;
    case 'overlay':
      return w.overlay;
    case 'shell':
      return w.shell;
    // Only a click gives the menu the keyboard; and the rest is nobody's to send it to.
    case 'menu':
    case 'other':
      return false;
  }
}

/**
 * Whether the keyboard, there already, may stay: what you type in is still there, though something may have come over it
 * (find under a page's card: it types nothing there).
 */
export function stays(place: Place, w: There): boolean {
  switch (place) {
    case 'page':
      return !(w.asking && w.box);
    // A card that waits drops every key: under a box, they're the box's.
    case 'card':
      return w.asking && !(w.cardCovered && w.box);
    case 'box':
      return w.popover && w.box;
    case 'find':
      return w.popover && !w.box;
    case 'menu':
      return w.menu;
    case 'popup':
      return w.popup;
    case 'overlay':
      return w.overlay;
    case 'shell':
      return w.shell;
    case 'other':
      return true;
  }
}

/**
 * Where the keyboard belongs. `now`: where it is, null when nobody you see has it. `was`: where it was before what's
 * going took it, the likeliest first. The page you're on is its card while it asks. With nowhere to go, it stays.
 */
export function keysTo(now: Place | null, was: readonly (Place | null)[], w: There): Place | null {
  // A page that asks has its card for the keyboard.
  if (now && stays(now, w)) return now === 'page' && usable('card', w) ? 'card' : now;
  for (const wanted of [...was, 'box', 'overlay', 'card', 'page', 'shell'] as const) {
    const place = wanted === 'page' && w.asking ? 'card' : wanted;
    if (place && usable(place, w)) return place;
  }
  // Nowhere: it stays, but never with a page that's asking while a box is up.
  return now === 'page' && w.asking && w.box ? 'shell' : now;
}
