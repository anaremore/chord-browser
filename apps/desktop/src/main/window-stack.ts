/**
 * The order of a Chord window's views, bottom to top (window.ts): the whole of it worked out from what the window shows,
 * by one pure function, and applied by moving only what's out of place. Whether anything covers a page's card, or a box
 * of Chord's, is then read from the order itself.
 */

/** What a window shows, as far as the order of its views goes. */
export interface Shown<V> {
  shell: V;
  /** The sidebar out over the pages, or a drag's drop zones: the shell is above the pages. */
  raised: boolean;
  /** The pages in the frame: panes, their docked developer tools, parked tabs. No two of them overlap. */
  pages: readonly V[];
  popover: V;
  /** The menu under a sign-in field, once it's made. */
  menu: V | null;
  preview: V;
  /** The command bar, and Peek's scrim and header. */
  overlay: V;
  /** An extension's popup. */
  popup: V | null;
  /** The card over an extension's popup, with what its page asks (#750): just above it. */
  popupCard?: V | null;
  /** Peek, while it's on screen: its page once that's in its card. */
  peek: { page: V | null } | null;
  /** The page filling the screen. */
  full: V | null;
  /** The cards of the pages that ask something (#240). */
  cards: readonly { page: V; card: V }[];
  /** The popover holds a box that takes a secret or a yes of yours: it goes over a page's card. */
  boxOver: boolean;
  /** The popover holds an extension's card that asks for more (#732): it goes over that extension's popup too, and what's over the popup. */
  askOver?: boolean;
}

/**
 * The window's views, bottom to top. A card is just above its page where something else is in front of that page (the
 * sidebar, Peek, a page filling the screen); Peek's page and a page filling the screen are themselves in front of the
 * sidebar. In front, a card is above Chord's small views, and under the command bar, an extension's popup (which is
 * yours: you open one, and what you type in it may be a secret) and any box that takes a secret or a yes of yours (#797).
 */
export function stackOrder<V>(s: Shown<V>): V[] {
  const peekPage = s.peek?.page ?? null;
  const cards = s.cards.filter((c) => c.page === peekPage || s.pages.includes(c.page));
  /** In front: nothing is between you and that page but Chord's small views. */
  const inFront = (page: V) => (s.peek ? page === peekPage : s.full ? page === s.full : !s.raised);
  const front = cards.filter((c) => inFront(c.page)).map((c) => c.card);
  /** A page, and its card on it where something is in front of both. */
  const withCard = (page: V | null): (V | null)[] => (page ? [page, ...cards.filter((c) => c.page === page && !inFront(page)).map((c) => c.card)] : []);
  const pages = s.pages.filter((p) => p !== s.full && p !== peekPage).flatMap(withCard);
  const bottom = s.raised ? [...pages, s.shell] : [s.shell, ...pages];
  // With a box over, the menu under a field stays under it.
  const small = s.boxOver ? [s.menu, s.popover, s.preview, s.popup] : [s.popover, s.menu, s.preview, s.popup];
  // The preview keeps its place above the popover: with a box over a card it's hidden (window.ts), never moved.
  const over = (v: V | null) => v === s.popup || (s.boxOver && (v === s.popover || v === s.preview));
  /** Chord's views with the cards in front among them. */
  const around = (views: (V | null)[]) => (front.length === 0 ? views : [...views.filter((v) => !over(v)), ...front, ...views.filter(over)]);
  const order = s.peek
    ? // Peek's page and what hangs from it are above its chrome, and everything else is below that.
      [...bottom, ...small.filter((v) => v !== s.popover), ...withCard(s.full), s.overlay, ...withCard(peekPage), ...around([s.popover])]
    : s.full
      ? // A page filling the screen is above Chord's views; only the command bar goes over it.
        [...bottom, ...small, ...withCard(s.full), ...front, s.overlay]
      : [...bottom, ...around(small), s.overlay];
  const popupCard = s.popup ? (s.popupCard ?? null) : null;
  const out = order.flatMap((v) => (v && v === s.popup && popupCard ? [v, popupCard] : [v])).filter((v): v is V => Boolean(v));
  // An extension's card that asks for more is never under what that extension draws: just over its popup, and the card over that.
  if (s.askOver && s.popup) {
    const at = out.indexOf(s.popover);
    const last = Math.max(out.indexOf(s.popup), popupCard ? out.indexOf(popupCard) : -1);
    if (at >= 0 && last > at) {
      out.splice(at, 1);
      out.splice(last, 0, s.popover);
    }
  }
  return out;
}

/** What a view's parent has to offer. */
export interface Stack<V> {
  readonly children: readonly V[];
  addChildView(view: V, index?: number): void;
  removeChildView(view: V): void;
}

/**
 * Make `root`'s children `order`. What's in order already isn't touched; where something is out of place, the lightest
 * move (`weight`: a view with the keyboard loses it by moving, a page repaints). `now`: the children, if just read.
 */
export function applyOrder<V>(root: Stack<V>, order: readonly V[], weight: (view: V) => number, now: readonly V[] = root.children): void {
  if (now.length === order.length && order.every((view, i) => now[i] === view)) return;
  for (const view of [...now]) if (!order.includes(view)) root.removeChildView(view);
  const stays = heaviestInOrder(order, root.children, weight);
  order.forEach((view, i) => {
    if (stays.has(view)) return;
    if (root.children.includes(view)) root.removeChildView(view);
    // Just above the one before it, which is in its place already.
    root.addChildView(view, i === 0 ? 0 : root.children.indexOf(order[i - 1]!) + 1);
  });
}

/** The heaviest set of `order`'s views that are among `children` in that order already. */
function heaviestInOrder<V>(order: readonly V[], children: readonly V[], weight: (view: V) => number): Set<V> {
  const there = order.filter((view) => children.includes(view));
  const at = there.map((view) => children.indexOf(view));
  const total: number[] = [];
  const before: number[] = [];
  let best = -1;
  there.forEach((view, i) => {
    let from = -1;
    for (let j = 0; j < i; j++) if (at[j]! < at[i]! && (from < 0 || total[j]! > total[from]!)) from = j;
    before[i] = from;
    total[i] = weight(view) + (from < 0 ? 0 : total[from]!);
    if (best < 0 || total[i]! > total[best]!) best = i;
  });
  const stays = new Set<V>();
  for (let i = best; i >= 0; i = before[i]!) stays.add(there[i]!);
  return stays;
}
