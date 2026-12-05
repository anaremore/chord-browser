/**
 * Where a window's keyboard belongs (window-keys.ts, #797): a table of what happens, and every state there is against the
 * rules in words. window-asking.test.ts runs the same rules over a whole window, at random.
 */
import { describe, expect, it } from 'vitest';
import { keysTo, stays, usable, type Place, type Put, type There } from '../../src/main/window-keys';

const quiet: There = { page: true, asking: false, cardCovered: false, popover: false, popoverKeeps: true, box: false, popoverCovered: false, barOrFull: false, overlay: false, shell: true, menu: false, popup: false, popupKeeps: false, full: false, boxYours: false };
/** A sign-in box over the card of the page you're on, yours: it asked, or you put the keyboard in it. */
const boxOverCard: Partial<There> = { asking: true, cardCovered: true, popover: true, box: true, boxYours: true };
/** The same, left; or a save-password box, which asks for no keyboard. */
const notYours: Partial<There> = { ...boxOverCard, boxYours: false };

const puts = (places: Place[]): Put<number>[] => places.map((place, choice) => ({ place, choice }));
/** Where the keyboard is after: where it was, or where it's moved to. */
const after = (now: Place | null, wanted: Place[], chosen: Place[], there: Partial<There>) => keysTo(now, puts(wanted), puts(chosen), { ...quiet, ...there })?.place ?? now;

describe('where the keyboard goes', () => {
  it.each<[string, Place | null, Place[], Partial<There>, Place | null]>([
    ['stays where you type', 'shell', ['page'], { asking: true }, 'shell'],
    ['find stays though a page’s card has come over it: it types nothing there', 'find', [], { asking: true, popover: true, popoverCovered: true }, 'find'],
    ['a popup stays', 'popup', [], { asking: true, popup: true, popupKeeps: true, cardCovered: true }, 'popup'],
    ['one that took it as it loads off the window keeps it', 'popup', ['page'], { popupKeeps: true }, 'popup'],
    ['but none still loading is sent it', null, ['popup', 'page'], { popupKeeps: true }, 'page'],
    ['a page that asks has its card for it', 'page', [], { asking: true }, 'card'],
    ['the command bar goes, from the page', null, ['page'], {}, 'page'],
    ['from the sidebar', null, ['shell', 'page'], {}, 'shell'],
    ['over a card: the card', null, ['page', 'shell'], { asking: true }, 'card'],
    ['over a card with a sign-in box on it: the box', null, ['box'], boxOverCard, 'box'],
    ['a box of yours that comes while the card has it', 'card', ['page'], boxOverCard, 'box'],
    ['one that isn’t yours: the card keeps it, and drops every key', 'card', ['page'], notYours, 'card'],
    ['a box you left, and the page you went back to asks: not the box, nor the page', 'page', ['page', 'box'], notYours, 'shell'],
    ['nor is it given it from nobody', null, ['page'], notYours, 'shell'],
    ['nor for want of anywhere else', null, [], { popover: true, box: true, page: false, shell: false }, 'shell'],
    ['a menu you pressed doesn’t keep it under a full screen', 'menu', ['page'], { menu: true, full: true, barOrFull: true }, 'page'],
    ['you were on the page, and it asks under a box: the box, before where you were before that', null, ['page', 'shell'], boxOverCard, 'box'],
    ['a page that has the keyboard as it asks, a box up', 'page', ['page', 'shell'], boxOverCard, 'box'],
    ['the sidebar slid away with the keyboard, a box up: the box', 'shell', ['page'], { ...boxOverCard, shell: false }, 'box'],
    ['the same with no box: the card', 'shell', ['page'], { asking: true, shell: false }, 'card'],
    ['a popup closed: where you were before it', null, ['shell', 'page'], {}, 'shell'],
    ['find, once what covered it has gone', null, ['find'], { popover: true }, 'find'],
    ['not find while it’s covered', null, ['find', 'page'], { popover: true, popoverCovered: true, asking: true }, 'card'],
    ['not a box under the command bar', 'card', [], { ...boxOverCard, barOrFull: true, overlay: true }, 'overlay'],
    ['the menu is never given it', null, ['menu'], { menu: true }, 'page'],
    ['a popover that may not keep it (macOS: nobody gave it to it): back where you were', 'find', ['page'], { popover: true, popoverKeeps: false }, 'page'],
    ['an empty window, or a page behind Chord’s error: there’s no page to send it to', null, ['page'], { page: false }, 'shell'],
    ['nor to the sidebar that has just slid away', 'shell', ['page'], { page: false, shell: false }, 'shell'],
    ['another pane, or developer tools, you were in', null, ['other', 'page'], {}, 'other'],
    ['a page that fills the screen: what it hides doesn’t keep it (a box’s Allow)', 'box', ['page'], { full: true, barOrFull: true, popover: true, box: true }, 'page'],
    ['nor the sidebar', 'shell', ['shell', 'page'], { full: true, barOrFull: true }, 'page'],
    ['nor find, nor another pane', 'find', ['find', 'other', 'page'], { full: true, barOrFull: true, popover: true }, 'page'],
    ['a page that asks never keeps it, whatever is over its card', 'page', ['page'], { asking: true, cardCovered: true }, 'shell'],
  ])('%s', (_what, now, chosen, there, to) => {
    expect(after(now, [], chosen, there)).toBe(to);
  });

  it.each<[string, Place | null, Place[], Partial<There>, Place | null]>([
    ['sent somewhere, it leaves where it is', 'page', ['overlay'], { overlay: true }, 'overlay'],
    ['not while that’s covered: it stays where it is', 'card', ['find'], { asking: true, popover: true, popoverCovered: true }, 'card'],
    ['the first that can be reached', 'page', ['page', 'overlay'], { page: false, overlay: true }, 'overlay'],
    ['to a page that asks: its card', 'shell', ['page'], { asking: true }, 'card'],
    ['to a page that asks, a box over its card: it stays where it is', 'shell', ['page'], boxOverCard, 'shell'],
  ])('%s', (_what, now, wanted, there, to) => {
    expect(after(now, wanted, [], there)).toBe(to);
  });

  it('says which choice sends it there, so the window knows which view that is', () => {
    expect(keysTo('page', puts(['find', 'overlay']), [], { ...quiet, overlay: true })).toEqual({ place: 'overlay', from: { place: 'overlay', choice: 1 } });
    expect(keysTo('page', [], [], quiet)).toBeNull();
  });
});

const PLACES: Place[] = ['page', 'card', 'box', 'find', 'menu', 'popup', 'overlay', 'shell', 'other'];
const FLAGS = Object.keys(quiet) as (keyof There)[];

describe('in every state', () => {
  it('never to what you can’t see or what’s covered, never leaves it where it can’t be, never moves it without a reason', () => {
    let states = 0;
    for (let bits = 0; bits < 1 << FLAGS.length; bits++) {
      const w = Object.fromEntries(FLAGS.map((flag, i) => [flag, Boolean(bits & (1 << i))])) as unknown as There;
      // A box is a card of the popover's.
      if (w.box && !w.popover) continue;
      // Whether it's yours says something only of a box.
      if (w.boxYours && !w.box) continue;
      // A popup on screen is one the window has.
      if (w.popup && !w.popupKeeps) continue;
      // A page filling the screen is one of the things over.
      if (w.full && !w.barOrFull) continue;
      for (const now of [null, ...PLACES]) {
        for (const chosen of [null, ...PLACES]) {
          states++;
          const to = after(now, [], chosen ? [chosen] : [], w);
          const said = () => `${now} (chose ${chosen}) ${JSON.stringify(w)} → ${to}`;
          if (to !== now) {
            const nowhere = !(['box', 'overlay', 'card', 'page', 'shell', ...(chosen ? [chosen] : [])] as Place[]).some((place) => usable(place === 'page' && w.asking ? 'card' : place, w));
            // Nowhere to send it: only off a page that asks, or from nobody, to the shell.
            if (nowhere) expect([now ?? 'page', to], said()).toEqual(['page', 'shell']);
            // Moved: to something there, with nothing over it. Never to a page that asks.
            else expect(to && usable(to, w), said()).toBe(true);
            if (to === 'page') expect(w.asking || !w.page, said()).toBe(false);
            if (to === 'find') expect(w.popoverCovered, said()).toBe(false);
            if (to === 'card') expect(w.cardCovered, said()).toBe(false);
            // Moved only because what had it can't keep it: gone, hidden or not its to keep; a page that asks (its card
            // takes it); or a card that waits under a box.
            const popoverGone = !(w.popover && w.popoverKeeps);
            const hidden = w.full && (['box', 'find', 'menu', 'popup', 'shell', 'other'] as (Place | null)[]).includes(now);
            const gone = !now || hidden || (now === 'page' && !w.page) || (now === 'box' && (!w.box || popoverGone)) || (now === 'find' && (w.box || popoverGone)) || (now === 'menu' && !w.menu) || (now === 'popup' && !w.popupKeeps) || (now === 'overlay' && !w.overlay) || (now === 'shell' && !w.shell) || (now === 'card' && !w.asking);
            const asks = now === 'page' && w.asking;
            const underBox = now === 'card' && w.cardCovered && w.box && w.boxYours;
            expect(gone || asks || underBox, said()).toBe(true);
          } else if (now && !stays(now, w) && !keysTo(now, [], chosen ? puts([chosen]) : [], w)) {
            // Left, with nothing sending it there again, where it can't stay: only with nowhere else.
            expect((['box', 'overlay', 'card', 'page', 'shell'] as Place[]).filter((place) => place !== now && usable(place === 'page' && w.asking ? 'card' : place, w)), said()).toEqual([]);
          }
          // Never left on, or sent to, a page that's asking while a box is up.
          if (w.asking && w.box) expect(to, said()).not.toBe('page');
          // Never given to a box that isn't yours.
          if (w.box && !w.boxYours && to !== now) expect(to, said()).not.toBe('box');
          // Sent somewhere, it goes there or stays by the same rules; never to what can't take it.
          const sent = keysTo(now, chosen ? puts([chosen]) : [], [], w);
          if (sent?.from) expect(usable(sent.place, w), `sent: ${said()}`).toBe(true);
        }
      }
    }
    expect(states).toBe(921_600);
  }, 60_000);
});
