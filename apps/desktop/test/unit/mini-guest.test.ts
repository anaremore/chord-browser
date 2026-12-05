/**
 * #613 r1/r2: a mini window's new-tab link opens a mini window of its own around the popup Chromium made
 * (MiniWindows.showGuest): only from a mini window still there, not moving to a tab, in the guest's sign-ins; with the
 * first one's chord; and its window closes with its page.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});

const { MiniWindows } = await import('../../src/main/mini-window');

function minis({ promoted = false, sameSession = true, quitting = false } = {}) {
  const session = { id: 's' };
  const from = { promoted, target: 'c2', page: { webContents: { session: sameSession ? session : { id: 'other' } } } };
  const window = { isDestroyed: () => false, close: vi.fn() };
  const make = vi.fn(() => ({ window }));
  const self = Object.assign(Object.create(MiniWindows.prototype) as object, { open: new Map([['m1', from]]), make, deps: { quitting: () => quitting } }) as unknown as InstanceType<typeof MiniWindows>;
  const guest = Object.assign(new EventEmitter(), { session });
  return { self, make, window, guest };
}

describe('MiniWindows.showGuest (#613)', () => {
  it('a mini window of its own around the guest, with the first one’s chord', () => {
    const t = minis();
    expect(t.self.showGuest('m1' as never, 'https://x.test/', t.guest as never)).toBe(true);
    expect(t.make).toHaveBeenCalledWith('https://x.test/', { guest: t.guest, target: 'c2' });
  });

  it.each([
    ['the first gone', { gone: true }],
    ['the first moving to a tab', { promoted: true }],
    ['other sign-ins than the first’s', { sameSession: false }],
    ['Chord quits', { quitting: true }],
  ])('%s: none (the caller closes the guest)', (_what, how) => {
    const t = minis(how as { promoted?: boolean; sameSession?: boolean; quitting?: boolean });
    expect(t.self.showGuest(('gone' in how ? 'm9' : 'm1') as never, 'https://x.test/', t.guest as never)).toBe(false);
    expect(t.make).not.toHaveBeenCalled();
  });

  it.each(['close', 'destroyed'])('its page’s %s closes its window', (event) => {
    const t = minis();
    t.self.showGuest('m1' as never, 'https://x.test/', t.guest as never);
    t.guest.emit(event);
    expect(t.window.close).toHaveBeenCalled();
  });
});

describe('MiniWindows.contentsIn: whose page a mini window’s own keys act on (#840)', () => {
  it.each([
    ['its own', false, true],
    ['none once it’s fading out after Open in: that page is a tab’s', true, false],
  ])('%s', (_what, promoted, has) => {
    const page = { isDestroyed: () => false };
    const window = {};
    const self = Object.assign(Object.create(MiniWindows.prototype) as object, { open: new Map([['m1', { window, promoted, page: { webContents: page } }]]) }) as unknown as InstanceType<typeof MiniWindows>;
    expect(self.contentsIn(window as never)).toBe(has ? page : undefined);
  });
});
