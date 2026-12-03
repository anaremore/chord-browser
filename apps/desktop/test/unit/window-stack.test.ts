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
  popupOver: false,
};
const asks = (...pages: string[]) => pages.map((page) => ({ page, card: `${page}?` }));
const peek = { page: 'peek' };

describe('a window’s views, bottom to top', () => {
  it.each<[string, Partial<Shown<string>>, string]>([
    ['at rest', {}, 'shell tab beside popover menu preview overlay'],
    ['a page asks: its card is over what of Chord’s was there', { popup: 'popup', cards: asks('tab') }, 'shell tab beside popover menu preview popup tab? overlay'],
    ['a popup opened since is over it', { popup: 'popup', popupOver: true, cards: asks('tab') }, 'shell tab beside popover menu preview tab? popup overlay'],
    ['a box that takes a secret: it’s over the card, and the menu stays under', { boxOver: true, cards: asks('tab') }, 'shell tab beside menu tab? popover preview overlay'],
    ['the same, with a popup that was there before', { popup: 'popup', boxOver: true, cards: asks('beside') }, 'shell tab beside menu popup beside? popover preview overlay'],
    ['a box and no card', { boxOver: true }, 'shell tab beside menu popover preview overlay'],
    ['the sidebar out over the pages: every card is under it', { raised: true, cards: asks('tab', 'beside') }, 'tab tab? beside beside? shell popover menu preview overlay'],
    ['Peek, before its page is in its card', { peek: { page: null }, cards: asks('tab') }, 'shell tab tab? beside menu preview overlay popover'],
    ['Peek, asking', { peek, cards: asks('tab', 'peek') }, 'shell tab tab? beside menu preview overlay peek popover peek?'],
    ['Peek, asking, with a box over', { peek, boxOver: true, cards: asks('peek') }, 'shell tab beside menu preview overlay peek peek? popover'],
    ['a page filling the screen: only the command bar goes over it', { full: 'tab', popup: 'popup', boxOver: true, popupOver: true, cards: asks('tab', 'beside') }, 'shell beside beside? menu popover preview popup tab tab? overlay'],
    ['Peek over a page filling the screen', { full: 'tab', peek, cards: asks('tab') }, 'shell beside menu preview tab tab? overlay peek popover'],
    ['a card whose page isn’t in the window', { cards: asks('gone') }, 'shell tab beside popover menu preview overlay'],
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
              for (const popupOver of popup ? bool : [false])
                for (let asking = 0; asking < 8; asking++)
                  yield { ...base, raised, full, peek: peeking, menu, popup, boxOver, popupOver, cards: asks(...['tab', 'beside', 'peek'].filter((_, i) => asking & (1 << i))) };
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
      const above = (top: string, under: string | null) => {
        if (under && at(top) >= 0 && at(under) >= 0) expect(at(top), `${top} over ${under}: ${said()}`).toBeGreaterThan(at(under));
      };
      const peekPage = s.peek?.page ?? null;
      // Every view once.
      const views = [s.shell, ...s.pages, s.popover, s.menu, s.preview, s.overlay, s.popup, peekPage].filter(Boolean) as string[];
      const here = s.cards.filter((c) => views.includes(c.page));
      expect([...order].sort(), said()).toEqual([...new Set([...views, ...here.map((c) => c.card)])].sort());
      // The sidebar is over the pages of the frame.
      if (s.raised) for (const page of s.pages) if (page !== s.full) above(s.shell, page);
      if (!s.raised) for (const page of s.pages) above(page, s.shell);
      // Chord's small views among themselves: the menu under a box, over the popover's other cards.
      if (s.peek) above(s.popover, s.menu);
      else if (s.boxOver) above(s.popover, s.menu);
      else above(s.menu ?? '', s.popover);
      for (const view of [s.popover, s.menu, s.preview, s.popup]) if (view && (!s.peek || view !== s.popover)) above(s.overlay, view);
      if (s.peek) {
        above(s.popover, s.overlay);
        above(s.popover, peekPage);
        if (peekPage) above(peekPage, s.overlay);
        above(s.overlay, s.full);
      } else if (s.full) {
        for (const view of [s.popover, s.menu, s.preview, s.popup, ...s.pages]) if (view !== s.full) above(s.full, view);
        above(s.overlay, s.full);
      }
      for (const { page, card } of here) {
        above(card, page);
        const front = !s.raised && (s.peek ? page === peekPage : s.full ? page === s.full : true);
        if (!front) {
          // Something is in front of the page: of the card too, and nothing of Chord's is under it.
          if (s.raised && page !== s.full && page !== peekPage) above(s.shell, card);
          if (s.peek && page !== peekPage) above(s.overlay, card);
          if (s.full && page !== s.full && !s.peek) above(s.full, card);
          continue;
        }
        // A box goes over the card, but for one under a page that fills the screen with no Peek on it.
        if (s.boxOver && (!s.full || s.peek)) above(s.popover, card);
        else above(card, s.popover);
        above(card, s.menu);
        if (s.peek) continue;
        if (s.full) {
          for (const view of [s.popover, s.preview, s.popup]) above(card, view);
        } else {
          // The preview keeps its place over the popover (hidden while the box is over a card).
          above(s.boxOver ? s.preview : card, s.boxOver ? card : s.preview);
          if (s.popup) above(s.popupOver ? s.popup : card, s.popupOver ? card : s.popup);
        }
        above(s.overlay, card);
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
