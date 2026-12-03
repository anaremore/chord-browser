/**
 * Who gets a window's keyboard when something goes (window-keys.ts, #797): a table of what happens, and every state there
 * is against the rules in words. window-asking.test.ts runs the same rules over a whole window, at random.
 */
import { describe, expect, it } from 'vitest';
import { keysTo, usable, type Place, type There } from '../../src/main/window-keys';

const quiet: There = { asking: false, cardCovered: false, popover: false, box: false, popoverCovered: false, barOrFull: false, overlay: false, shell: true, menu: false, popup: false };
/** A sign-in box over the card of the page you're on. */
const boxOverCard: Partial<There> = { asking: true, cardCovered: true, popover: true, box: true };

describe('where the keyboard goes', () => {
  it.each<[string, Place | null, (Place | null)[], Partial<There>, Place | null]>([
    ['stays where you type', 'shell', ['page'], { asking: true }, 'shell'],
    ['find stays though a page’s card has come over it: it types nothing there', 'find', [], { asking: true, popover: true, popoverCovered: true }, 'find'],
    ['a popup stays', 'popup', [], { asking: true, popup: true, cardCovered: true }, 'popup'],
    ['a page that asks has its card for it', 'page', [], { asking: true }, 'card'],
    ['the command bar goes, from the page', null, ['page'], {}, 'page'],
    ['from the sidebar', null, ['shell', 'page'], {}, 'shell'],
    ['over a card: the card', null, ['card', 'shell'], { asking: true }, 'card'],
    ['over a card with a sign-in box on it: the box', null, ['box'], boxOverCard, 'box'],
    ['the same, where the card had them before the box came', 'card', ['card'], boxOverCard, 'box'],
    ['a page that asked while the bar was open, a box up: the box, never the page', null, ['page', 'page'], boxOverCard, 'box'],
    ['a list that goes as your page asks, a box up: the box', 'overlay', ['box', 'card'], boxOverCard, 'box'],
    ['the same with no box: the card', 'overlay', ['box', 'card'], { asking: true }, 'card'],
    ['the sidebar slid in with the keyboard, a box up: the box', 'shell', ['page'], { ...boxOverCard, shell: false }, 'box'],
    ['the same with no box: the card', 'shell', ['page'], { asking: true, shell: false }, 'card'],
    ['a popup closed: where you were as it opened', null, ['shell'], {}, 'shell'],
    ['find, once what covered it has gone', null, ['find'], { popover: true }, 'find'],
    ['not find while it’s covered', null, ['find'], { popover: true, popoverCovered: true, asking: true }, 'card'],
    ['not a box under the command bar', 'card', [], { ...boxOverCard, barOrFull: true, overlay: true }, 'overlay'],
    ['the menu is never given it', null, ['menu'], { menu: true }, 'page'],
    ['you were on a page that has since asked: its card, before anything else', null, ['page'], { asking: true, overlay: true }, 'card'],
  ])('%s', (_what, now, was, there, to) => {
    expect(keysTo(now, was, { ...quiet, ...there })).toBe(to);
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
      for (const now of [null, ...PLACES]) {
        for (const was of [null, ...PLACES]) {
          states++;
          const to = keysTo(now, [was], w);
          const said = () => `${now} (was ${was}) ${JSON.stringify(w)} → ${to}`;
          // Where it can be sent: where it was, or one of the places there always is something to say of.
          const nowhere = !([was, 'box', 'overlay', 'card', 'page', 'shell'] as const).some((place) => place && usable(place === 'page' && w.asking ? 'card' : place, w));
          if (nowhere) {
            // Nowhere to send it: it stays, or goes off a page that asks to the shell.
            expect([now, 'shell'], said()).toContain(to);
          } else if (to !== now) {
            // Moved: to something there, with nothing over it. Never to a page that asks.
            expect(to && usable(to, w), said()).toBe(true);
            if (to === 'page') expect(w.asking, said()).toBe(false);
            if (to === 'find') expect(w.popoverCovered, said()).toBe(false);
            if (to === 'card') expect(w.cardCovered, said()).toBe(false);
            // Moved only because what had it can't keep it: gone or hidden; a page that asks (its card takes it); or a
            // card that waits under a box.
            const gone = !now || (now === 'box' && !(w.box && w.popover)) || (now === 'find' && !(w.popover && !w.box)) || (now === 'menu' && !w.menu) || (now === 'popup' && !w.popup) || (now === 'overlay' && !w.overlay) || (now === 'shell' && !w.shell) || (now === 'card' && !w.asking);
            const asks = now === 'page' && w.asking;
            const underBox = now === 'card' && w.cardCovered && w.box;
            expect(gone || asks || underBox, said()).toBe(true);
          }
          // Never left on, or sent to, a page that's asking while a box is up.
          if (w.asking && w.box) expect(to, said()).not.toBe('page');
        }
      }
    }
    expect(states).toBe(76_800);
  });
});
