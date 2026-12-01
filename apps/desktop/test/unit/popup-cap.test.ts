/**
 * #621: a page can't open windows without end. Up to two popups right after your click or key are yours, never counted;
 * others count, against the page the chain began with (popups that open popups share one count), and past the cap in
 * its window they're refused, said once a burst. The assistant's input is never yours.
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

const agentInput = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/main/control/input', () => ({ isAgentInput: () => agentInput.on }));
const { mayOpenPopup, watchGestures, POPUP_CAP, POPUP_GESTURE_MS, POPUP_WINDOW_MS, POPUPS_PER_GESTURE } = await import('../../src/main/popup-cap');

const page = () => {
  const contents = new EventEmitter() as unknown as WebContents;
  watchGestures(contents);
  return contents;
};
const input = (contents: WebContents, type: string, event = 'input-event') => (contents as unknown as EventEmitter).emit(event, {}, { type });
/** A page that opens popups on its own, as its own root. */
const open = (p: WebContents, said = vi.fn(), now = Date.now(), root: object = p) => mayOpenPopup(p, root, said, now);

describe('the popup cap (#621)', () => {
  it('a page on its own: the cap’s worth, then refused, said once for the burst; a window later, again', () => {
    const p = page();
    const said = vi.fn();
    const t0 = 1_000_000;
    for (let i = 0; i < POPUP_CAP; i++) expect(open(p, said, t0 + i)).toBe(true);
    expect(open(p, said, t0 + 10)).toBe(false);
    expect(open(p, said, t0 + 20)).toBe(false);
    expect(said).toHaveBeenCalledTimes(1);
    // A window on: room again; a new burst is said again.
    expect(open(p, said, t0 + POPUP_WINDOW_MS + 5)).toBe(true);
    for (let i = 0; i < POPUP_CAP; i++) open(p, said, t0 + POPUP_WINDOW_MS + 10 + i);
    expect(said).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['mouseDown', 'input-event'],
    ['mouseUp', 'input-event'],
    ['keyDown', 'input-event'],
    ['rawKeyDown', 'input-event'],
    ['touchStart', 'input-event'],
    ['mouseDown', 'before-mouse-event'],
  ])('right after your %s (%s): two popups are yours, never counted; a third counts (#632 r1, S1, S2, S3)', (type, event) => {
    const p = page();
    input(p, type, event);
    const now = Date.now();
    for (let i = 0; i < POPUPS_PER_GESTURE; i++) expect(open(p, vi.fn(), now + i)).toBe(true);
    // Past two: the page on its own, counted from empty.
    for (let i = 0; i < POPUP_CAP; i++) expect(open(p, vi.fn(), now + 10 + i)).toBe(true);
    expect(open(p, vi.fn(), now + 20)).toBe(false);
  });

  it('your gesture’s moment over: counted', () => {
    const p = page();
    input(p, 'mouseDown');
    const now = Date.now();
    for (let i = 0; i < POPUP_CAP; i++) expect(open(p, vi.fn(), now + POPUP_GESTURE_MS + 10 + i)).toBe(true);
    expect(open(p, vi.fn(), now + POPUP_GESTURE_MS + 50)).toBe(false);
  });

  it('the assistant’s click or key is never yours: counted', () => {
    const p = page();
    agentInput.on = true;
    try {
      input(p, 'mouseDown');
      input(p, 'mouseDown', 'before-mouse-event');
    } finally {
      agentInput.on = false;
    }
    const now = Date.now();
    for (let i = 0; i < POPUP_CAP; i++) open(p, vi.fn(), now + i);
    expect(open(p, vi.fn(), now + 10)).toBe(false);
  });

  it('a mouse move or a key up is no gesture', () => {
    const p = page();
    input(p, 'mouseMove');
    input(p, 'keyUp');
    input(p, 'mouseMove', 'before-mouse-event');
    const now = Date.now();
    for (let i = 0; i < POPUP_CAP; i++) open(p, vi.fn(), now + i);
    expect(open(p, vi.fn(), now + 10)).toBe(false);
  });

  it('popups that open popups share one count, the chain’s first page’s (#632 r1, B1); another chain its own', () => {
    const root = page();
    const now = 5_000_000;
    // Each popup opens the next, each a page of its own: still one count.
    const chain = Array.from({ length: POPUP_CAP + 1 }, () => page());
    chain.forEach((popup, i) => expect(open(popup, vi.fn(), now + i, root), String(i)).toBe(i < POPUP_CAP));
    const other = page();
    expect(open(other, vi.fn(), now + 10)).toBe(true);
  });
});
