/**
 * #563: on Windows, AltGr comes as Ctrl+Alt, and Electron gives its own state only in the raw `_modifiers` (blink's
 * kAltGrKey, `1 << 15`). Where AltGr types on the bracket keys (Spanish, Swiss, Belgian [ ], German ~), the router
 * took it as the panes' Ctrl+Alt+[ / ], and the page never got the character. A real Ctrl+Alt+[ (US) still is.
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});
const { attachShortcuts, keyInputOf } = await import('../../src/main/keyboard');

const ALT_GRAPH = 1 << 15;
/** A key down as Electron's before-input-event gives it on Windows: Ctrl+Alt, and the raw modifiers. */
const press = (key: string, code: string, altGraph: boolean) => ({
  type: 'keyDown',
  key,
  code,
  control: true,
  alt: true,
  shift: false,
  meta: false,
  isAutoRepeat: false,
  isComposing: false,
  location: 0,
  modifiers: ['control', 'alt'],
  // control (1 << 1) and alt (1 << 2), and AltGr's own bit when it's AltGr.
  _modifiers: (1 << 1) | (1 << 2) | (altGraph ? ALT_GRAPH : 0),
});

/** Run a key through the router: what it ran, and whether the page was kept from seeing it. */
function route(input: ReturnType<typeof press>) {
  const contents = new EventEmitter() as unknown as WebContents;
  const ran: string[] = [];
  attachShortcuts(contents, { run: (action) => (ran.push(action), true), onControlUp: () => undefined });
  let prevented = false;
  (contents as unknown as EventEmitter).emit('before-input-event', { preventDefault: () => void (prevented = true) }, input);
  return { ran, prevented };
}

describe.skipIf(process.platform === 'darwin')('AltGr on the bracket keys is typing, never the panes’ keys (#563)', () => {
  it('reads AltGr from Electron’s raw modifiers', () => {
    expect(keyInputOf(press('[', 'BracketLeft', true)).altGraph).toBe(true);
    expect(keyInputOf(press('[', 'BracketLeft', false)).altGraph).toBe(false);
    const noRaw: { type: string; _modifiers?: number } = { type: 'keyDown' };
    expect(keyInputOf(noRaw).altGraph).toBe(false);
  });

  it('AltGr+[ (Spanish [), AltGr+] (Spanish ]), AltGr on BracketRight (German ~): the page gets them', () => {
    for (const [key, code] of [
      ['[', 'BracketLeft'],
      [']', 'BracketRight'],
      ['~', 'BracketRight'],
    ] as const) {
      const { ran, prevented } = route(press(key, code, true));
      expect(ran, key).toEqual([]);
      expect(prevented, key).toBe(false);
    }
  });

  it('a real Ctrl+Alt+[ / ] (no AltGr: US): still the panes’ keys', () => {
    expect(route(press('[', 'BracketLeft', false))).toEqual({ ran: ['split.focusPrevious'], prevented: true });
    expect(route(press(']', 'BracketRight', false))).toEqual({ ran: ['split.focusNext'], prevented: true });
  });
});
