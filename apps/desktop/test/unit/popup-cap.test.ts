/**
 * #621: a page can't open windows without end. Popups right after your click or key are yours, never counted; others
 * count, and past the cap in its window they're refused, said once a burst. The assistant's input is never yours.
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

const agentInput = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/main/control/input', () => ({ isAgentInput: () => agentInput.on }));
const { mayOpenPopup, watchGestures, POPUP_CAP, POPUP_GESTURE_MS, POPUP_WINDOW_MS } = await import('../../src/main/popup-cap');

const page = () => {
  const contents = new EventEmitter() as unknown as WebContents;
  watchGestures(contents);
  return contents;
};
const input = (contents: WebContents, type: string) => (contents as unknown as EventEmitter).emit('input-event', {}, { type });

describe('the popup cap (#621)', () => {
  it('a page on its own: the cap’s worth, then refused, said once a burst; a window later, again', () => {
    const p = page();
    const said = vi.fn();
    const t0 = 1_000_000;
    for (let i = 0; i < POPUP_CAP; i++) expect(mayOpenPopup(p, said, t0 + i)).toBe(true);
    expect(mayOpenPopup(p, said, t0 + 10)).toBe(false);
    expect(mayOpenPopup(p, said, t0 + 20)).toBe(false);
    expect(said).toHaveBeenCalledTimes(1);
    // A window on: room again.
    expect(mayOpenPopup(p, said, t0 + POPUP_WINDOW_MS + 5)).toBe(true);
  });

  it.each(['mouseDown', 'mouseUp', 'keyDown'])('right after your %s: yours, never counted, however many', (type) => {
    const p = page();
    const said = vi.fn();
    input(p, type);
    const now = Date.now();
    for (let i = 0; i < POPUP_CAP + 5; i++) expect(mayOpenPopup(p, said, now + i)).toBe(true);
    expect(said).not.toHaveBeenCalled();
    // Your gesture's moment over: the page on its own again, from an empty count.
    for (let i = 0; i < POPUP_CAP; i++) expect(mayOpenPopup(p, said, now + POPUP_GESTURE_MS + 10 + i)).toBe(true);
    expect(mayOpenPopup(p, said, now + POPUP_GESTURE_MS + 50)).toBe(false);
  });

  it('the assistant’s click or key is never yours: counted', () => {
    const p = page();
    agentInput.on = true;
    try {
      input(p, 'mouseDown');
    } finally {
      agentInput.on = false;
    }
    const now = Date.now();
    for (let i = 0; i < POPUP_CAP; i++) mayOpenPopup(p, vi.fn(), now + i);
    expect(mayOpenPopup(p, vi.fn(), now + 10)).toBe(false);
  });

  it('a mouse move or a key up is no gesture', () => {
    const p = page();
    input(p, 'mouseMove');
    input(p, 'keyUp');
    const now = Date.now();
    for (let i = 0; i < POPUP_CAP; i++) mayOpenPopup(p, vi.fn(), now + i);
    expect(mayOpenPopup(p, vi.fn(), now + 10)).toBe(false);
  });

  it('each page its own count', () => {
    const a = page();
    const b = page();
    const now = 5_000_000;
    for (let i = 0; i < POPUP_CAP; i++) mayOpenPopup(a, vi.fn(), now + i);
    expect(mayOpenPopup(a, vi.fn(), now + 10)).toBe(false);
    expect(mayOpenPopup(b, vi.fn(), now + 10)).toBe(true);
  });
});
