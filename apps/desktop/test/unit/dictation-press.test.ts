/** Whether a window may start dictation (S21, main/dictation/press.ts): a press of yours in its shell, just now, and the rest. */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendAgentInput } from '../../src/main/control/input';
import { mayStart, Presses, PRESS_MS } from '../../src/main/dictation/press';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function shell() {
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    setIgnoreMenuShortcuts: vi.fn(),
    sendInputEvent: (event: { type: string }) => contents.emit(event.type === 'mouseDown' ? 'before-mouse-event' : 'before-input-event', {}, { ...event, isAutoRepeat: false }),
  });
  const page = contents as unknown as WebContents;
  return {
    page,
    key: (more: object = {}) => contents.emit('before-input-event', {}, { type: 'keyDown', key: 'd', isAutoRepeat: false, ...more }),
    mouse: (type: string) => contents.emit('before-mouse-event', {}, { type }),
    touch: (type: string) => contents.emit('input-event', {}, { type }),
  };
}

describe('a press of yours', () => {
  it('a page that’s watched again has no second pair of ears (Settings asks each time it’s opened)', () => {
    const presses = new Presses();
    const a = shell();
    for (let i = 0; i < 3; i++) presses.watch(a.page);
    expect(a.page.listenerCount('before-input-event')).toBe(1);
    a.key();
    expect([presses.take(a.page), presses.take(a.page)]).toEqual([true, false]);
  });

  it('a key or a click in that shell counts for a second, and once', () => {
    const presses = new Presses();
    const a = shell();
    const b = shell();
    presses.watch(a.page);
    presses.watch(b.page);
    expect(presses.take(a.page)).toBe(false);
    a.key();
    expect(presses.take(b.page)).toBe(false);
    expect(presses.take(a.page)).toBe(true);
    expect(presses.take(a.page)).toBe(false);
    a.touch('touchStart');
    expect(presses.take(a.page)).toBe(true);
    a.mouse('mouseDown');
    vi.advanceTimersByTime(PRESS_MS);
    expect(presses.take(a.page)).toBe(true);
    a.mouse('mouseDown');
    vi.advanceTimersByTime(PRESS_MS + 1);
    expect(presses.take(a.page)).toBe(false);
  });

  it('not a key let go of or repeating, the pointer moving, or a clock that was turned back', () => {
    const presses = new Presses();
    const a = shell();
    presses.watch(a.page);
    a.key({ type: 'keyUp' });
    a.key({ isAutoRepeat: true });
    a.mouse('mouseMove');
    a.mouse('mouseUp');
    for (const type of ['touchEnd', 'touchMove', 'mouseMove', 'gestureTap']) a.touch(type);
    expect(presses.take(a.page)).toBe(false);
    a.key();
    vi.setSystemTime(Date.now() - 60_000);
    expect(presses.take(a.page)).toBe(false);
  });

  it('not input Chord sends for an agent', () => {
    const presses = new Presses();
    const a = shell();
    presses.watch(a.page);
    sendAgentInput(a.page, [{ type: 'mouseDown', x: 1, y: 1, button: 'left', clickCount: 1 }]);
    expect(presses.take(a.page)).toBe(false);
  });
});

describe('a window may start one', () => {
  const yes = { on: true, private: false, focused: true, pressed: true };
  it.each([
    ['everything holds', yes, true],
    ['it’s turned off', { ...yes, on: false }, false],
    ['a private window', { ...yes, private: true }, false],
    ['it isn’t in front', { ...yes, focused: false }, false],
    ['nothing was pressed', { ...yes, pressed: false }, false],
  ])('%s: %s', (_what, is, may) => expect(mayStart(is)).toBe(may));
});
