/**
 * The order of a window's views (window-stack.ts, #797): a table of states and their orders, every state there is against
 * every rule, so that no two rules ever ask for different things, and the moves that make an order so.
 */
import { describe, expect, it } from 'vitest';
import { applyOrder, stackOrder, type Shown } from '../../src/main/window-stack';

const base: Shown<string> = {
  shell: 'shell',
  raised: false,
  pages: ['tab', 'beside'],
  popover: 'popover',
  menu: 'menu',
  preview: 'preview',
  overlay: 'overlay',
  popup: null,
  peek: null,
  full: null,
  cards: [],
  boxOver: false,
};
const asks = (...pages: string[]) => pages.map((page) => ({ page, card: `${page}?` }));
const peek = { page: 'peek' };

describe('a window’s views, bottom to top', () => {
  it.each<[string, Partial<Shown<string>>, string]>([
    ['at rest', {}, 'shell tab beside popover menu preview overlay'],
    ['a page asks: its card is over Chord’s small views, and under an extension’s popup', { popup: 'popup', cards: asks('tab') }, 'shell tab beside popover menu preview tab? popup overlay'],
    ['a box that takes a secret: it’s over the card, and the menu stays under', { boxOver: true, cards: asks('tab') }, 'shell tab beside menu tab? popover preview overlay'],
    ['the same with a popup', { popup: 'popup', boxOver: true, cards: asks('beside') }, 'shell tab beside menu beside? popover preview popup overlay'],
    ['a box and no card', { boxOver: true }, 'shell tab beside menu popover preview overlay'],
    ['the sidebar out over the pages: every card is under it', { raised: true, cards: asks('tab', 'beside') }, 'tab tab? beside beside? shell popover menu preview overlay'],
    ['Peek, before its page is in its card', { peek: { page: null }, cards: asks('tab') }, 'shell tab tab? beside menu preview overlay popover'],
    ['Peek, asking: find stays under its card', { peek, cards: asks('tab', 'peek') }, 'shell tab tab? beside menu preview overlay peek popover peek?'],
    ['Peek, asking, with a box over', { peek, boxOver: true, cards: asks('peek') }, 'shell tab beside menu preview overlay peek peek? popover'],
    ['Peek over the sidebar out: Peek’s page is over the sidebar, and so is its card, over find', { raised: true, peek, cards: asks('tab', 'peek') }, 'tab tab? beside shell menu preview overlay peek popover peek?'],
    ['a page filling the screen: only the command bar goes over it', { full: 'tab', popup: 'popup', boxOver: true, cards: asks('tab', 'beside') }, 'shell beside beside? menu popover preview popup tab tab? overlay'],
    ['a page filling the screen over the sidebar out', { raised: true, full: 'tab', cards: asks('tab', 'beside') }, 'beside beside? shell popover menu preview tab tab? overlay'],
    ['Peek over a page filling the screen', { full: 'tab', peek, cards: asks('tab') }, 'shell beside menu preview tab tab? overlay peek popover'],
    ['a card whose page isn’t in the window', { cards: asks('gone') }, 'shell tab beside popover menu preview overlay'],
    ['an extension’s card that asks for more: over its popup, and over a page’s card', { popup: 'popup', boxOver: true, askOver: true, cards: asks('tab') }, 'shell tab beside menu tab? preview popup popover overlay'],
    ['the same with a card over the popup', { popup: 'popup', popupCard: 'popup?', boxOver: true, askOver: true }, 'shell tab beside menu preview popup popup? popover overlay'],
    ['the same filling the screen', { full: 'tab', popup: 'popup', boxOver: true, askOver: true }, 'shell beside menu preview popup popover tab overlay'],
  ])('%s', (_what, shown, order) => {
    expect(stackOrder({ ...base, ...shown }).join(' ')).toBe(order);
  });
});

/** Every state a window can be in, as far as the order goes. */
function* every(): Generator<Shown<string>> {
  const bool = [false, true];
  for (const raised of bool)
    for (const full of [null, 'tab'])
      for (const peeking of [null, { page: null }, peek])
        for (const menu of [null, 'menu'])
          for (const popup of [null, 'popup'])
            for (const boxOver of bool)
              for (const askOver of bool)
                for (let asking = 0; asking < 8; asking++)
                  // An ask is a box over.
                  if (boxOver || !askOver) yield { ...base, raised, full, peek: peeking, menu, popup, boxOver, askOver, cards: asks(...['tab', 'beside', 'peek'].filter((_, i) => asking & (1 << i))) };
}

/**
 * What's in front of a page, as the rule says it (DESIGN.md §7.18), not as window-stack.ts works it out: the sidebar out
 * is in front of the pages of the frame; Peek's chrome is in front of everything but Peek's page; and a page filling the
 * screen is in front of the sidebar and of the other pages.
 */
function inFrontOf(page: string, s: Shown<string>): string[] {
  const ofTheFrame = s.pages.includes(page);
  const fills = s.full === page;
  const front: string[] = [];
  if (s.raised && ofTheFrame && !fills) front.push(s.shell);
  if (s.peek && ofTheFrame) front.push(s.overlay);
  if (s.full && ofTheFrame && !fills && !s.peek) front.push(s.full);
  return front;
}

describe('in every state', () => {
  it('each rule holds, so none asks for what another forbids', () => {
    let states = 0;
    for (const s of every()) {
      states++;
      const order = stackOrder(s);
      const said = () => `${JSON.stringify(s)} → ${order.join(' ')}`;
      const at = (view: string) => order.indexOf(view);
      /** `top` is above `under`, where the window has both. */
      const above = (top: string | null, under: string | null) => {
        if (top && under && at(top) >= 0 && at(under) >= 0) expect(at(top), `${top} over ${under}: ${said()}`).toBeGreaterThan(at(under));
      };
      const peekPage = s.peek?.page ?? null;
      // Every view once.
      const views = [s.shell, ...s.pages, s.popover, s.menu, s.preview, s.overlay, s.popup, peekPage].filter(Boolean) as string[];
      const here = s.cards.filter((c) => views.includes(c.page));
      expect([...order].sort(), said()).toEqual([...new Set([...views, ...here.map((c) => c.card)])].sort());
      // The sidebar out is over the pages of the frame, and under them otherwise.
      for (const page of s.pages) {
        if (!s.raised) above(page, s.shell);
        else if (page !== s.full) above(s.shell, page);
      }
      // Peek: its chrome over the frame, its page over its chrome and over the sidebar, and the popover over its page.
      if (s.peek) {
        above(s.overlay, s.shell);
        above(peekPage, s.overlay);
        above(peekPage, s.shell);
        above(s.popover, peekPage);
        above(s.popover, s.overlay);
        above(s.overlay, s.full);
      }
      // A page filling the screen is over Chord's views and the other pages; the command bar goes over it.
      if (s.full && !s.peek) {
        for (const view of [s.shell, s.popover, s.menu, s.preview, s.popup, ...s.pages]) if (view !== s.full) above(s.full, view);
        above(s.overlay, s.full);
      }
      // The command bar, and Peek's chrome, over Chord's small views.
      for (const view of [s.menu, s.preview, s.popup, s.peek ? null : s.popover]) above(s.overlay, view);
      // The menu under a field is over the popover's cards, and under a box.
      if (s.peek || s.boxOver) above(s.popover, s.menu);
      else above(s.menu, s.popover);
      // An extension's card that asks for more is over its popup.
      if (s.askOver) above(s.popover, s.popup);
      for (const { page, card } of here) {
        above(card, page);
        const front = inFrontOf(page, s);
        // Under whatever is in front of its page.
        for (const view of front) above(view, card);
        if (front.length > 0) continue;
        // With nothing in front: over Chord's small views, under what you opened (a popup) and what takes a secret.
        if (s.peek) {
          above(card, s.shell);
          if (s.boxOver) above(s.popover, card);
          else above(card, s.popover);
        } else if (s.full) {
          // Filling the screen, the page and its card are over the lot but the command bar.
          for (const view of [s.shell, s.popover, s.menu, s.preview, s.popup]) above(card, view);
          above(s.overlay, card);
        } else {
          above(card, s.menu);
          above(s.popup, card);
          if (s.askOver) above(s.popover, card);
          above(s.overlay, card);
          if (s.boxOver) {
            above(s.popover, card);
            // The preview is over the popover as ever, and hidden while the box lies over a card.
            above(s.preview, card);
          } else {
            above(card, s.popover);
            above(card, s.preview);
          }
        }
      }
    }
    expect(states).toBe(1152);
  });
});

/** A parent that counts what's moved. */
function stack(children: string[]) {
  const moved: string[] = [];
  return {
    children,
    moved,
    addChildView(view: string, index = children.length) {
      expect(children).not.toContain(view);
      moved.push(view);
      children.splice(index, 0, view);
    },
    removeChildView(view: string) {
      children.splice(children.indexOf(view), 1);
    },
  };
}

describe('making an order so', () => {
  it('touches nothing that’s in order already', () => {
    const root = stack(['a', 'b', 'c']);
    applyOrder(root, ['a', 'b', 'c'], () => 1);
    expect(root.moved).toEqual([]);
  });

  it('moves only what’s out of place, and never the heaviest', () => {
    const root = stack(['a', 'b', 'c', 'd']);
    applyOrder(root, ['d', 'a', 'b', 'c'], () => 1);
    expect(root.moved).toEqual(['d']);
    const held = stack(['a', 'b', 'c', 'd']);
    applyOrder(held, ['d', 'a', 'b', 'c'], (view) => (view === 'd' ? 100 : 1));
    expect(held.children).toEqual(['d', 'a', 'b', 'c']);
    expect(held.moved).toEqual(['a', 'b', 'c']);
  });

  it('whatever was there, in whatever order, and what’s new or gone', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const some = (from: string[]) => from.map((v) => [random(1000), v] as const).sort((a, b) => a[0] - b[0]).slice(0, random(from.length + 1)).map(([, v]) => v);
    const all = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    for (let i = 0; i < 2000; i++) {
      const was = some(all);
      const want = some(all);
      const keys = want.filter((v) => was.includes(v))[0];
      const root = stack([...was]);
      applyOrder(root, want, (view) => (view === keys ? 1000 : 1));
      expect(root.children).toEqual(want);
      if (keys) expect(root.moved, `${was.join('')} → ${want.join('')}`).not.toContain(keys);
    }
  });
});
