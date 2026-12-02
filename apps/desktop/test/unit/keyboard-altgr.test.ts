/**
 * #563: AltGr typing on the bracket keys (Spanish, Swiss, Belgian [ ], German ~) is the page's, never the panes'
 * Ctrl+Alt+[ / ]. Electron gives AltGr's state only in the raw `_modifiers` (blink's kAltGrKey, `1 << 15`).
 *
 * Two shapes. **Chromium's** on Windows (Chromium 156, Opus's reading of events_win_utils.cc and
 * platform_key_map_win.cc): AltGr, or a Ctrl+Alt that types a character, comes as AltGraph *alone*, no Ctrl or Alt,
 * so it never matched a Ctrl+Alt key, on main either. **Ctrl+Alt with AltGraph** (remote desktop, injected input: not
 * the usual Windows path) did match on main; core's guard takes it as typing. A real Ctrl+Alt+[ (US) is the panes'.
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});
// Windows' shortcuts (Ctrl+Alt+[), on every platform these tests run on (#655): keyboard.ts reads platform.ts as it loads.
vi.mock('../../src/main/platform', async (original) => ({ ...(await original<object>()), platform: 'win32' }));
const { attachShortcuts, keyInputOf } = await import('../../src/main/keyboard');

const ALT_GRAPH = 1 << 15;
/** A key down as Electron's before-input-event gives it: `shape` says which modifiers, and the raw ones with them. */
type Shape = 'chromium-altgr' | 'ctrl-alt-altgr' | 'ctrl-alt';
const press = (key: string, code: string, shape: Shape) => {
  const ctrlAlt = shape !== 'chromium-altgr';
  const altGraph = shape !== 'ctrl-alt';
  return {
    type: 'keyDown',
    key,
    code,
    control: ctrlAlt,
    alt: ctrlAlt,
    shift: false,
    meta: false,
    isAutoRepeat: false,
    isComposing: false,
    location: 0,
    modifiers: ctrlAlt ? ['control', 'alt'] : [],
    // control (1 << 1) and alt (1 << 2), and AltGr's own bit.
    _modifiers: (ctrlAlt ? (1 << 1) | (1 << 2) : 0) | (altGraph ? ALT_GRAPH : 0),
  };
};

/** Run a key through the router: what it ran, and whether the page was kept from seeing it. */
function route(input: ReturnType<typeof press>) {
  const contents = new EventEmitter() as unknown as WebContents;
  const ran: string[] = [];
  attachShortcuts(contents, { run: (action) => (ran.push(action), true), onControlUp: () => undefined });
  let prevented = false;
  (contents as unknown as EventEmitter).emit('before-input-event', { preventDefault: () => void (prevented = true) }, input);
  return { ran, prevented };
}

describe('AltGr on the bracket keys is typing, never the panes’ keys (#563)', () => {
  it('reads AltGr from Electron’s raw modifiers', () => {
    expect(keyInputOf(press('[', 'BracketLeft', 'ctrl-alt-altgr')).altGraph).toBe(true);
    expect(keyInputOf(press('[', 'BracketLeft', 'ctrl-alt')).altGraph).toBe(false);
    const noRaw: { type: string; _modifiers?: number } = { type: 'keyDown' };
    expect(keyInputOf(noRaw).altGraph).toBe(false);
  });

  const typed = [
    ['[', 'BracketLeft'],
    [']', 'BracketRight'],
    ['~', 'BracketRight'],
  ] as const;

  it('Chromium’s shape on Windows (AltGraph alone): the page gets AltGr+[ ] ~ (as on main: it never matched)', () => {
    for (const [key, code] of typed) {
      expect(keyInputOf(press(key, code, 'chromium-altgr')).altGraph, key).toBe(true);
      const { ran, prevented } = route(press(key, code, 'chromium-altgr'));
      expect(ran, key).toEqual([]);
      expect(prevented, key).toBe(false);
    }
  });

  it('Ctrl+Alt with AltGraph (remote desktop, injected input): the page gets AltGr+[ ] ~ (on main the panes took them)', () => {
    for (const [key, code] of typed) {
      const { ran, prevented } = route(press(key, code, 'ctrl-alt-altgr'));
      expect(ran, key).toEqual([]);
      expect(prevented, key).toBe(false);
    }
  });

  it('a real Ctrl+Alt+[ / ] (no AltGr: US): still the panes’ keys', () => {
    expect(route(press('[', 'BracketLeft', 'ctrl-alt'))).toEqual({ ran: ['split.focusPrevious'], prevented: true });
    expect(route(press(']', 'BracketRight', 'ctrl-alt'))).toEqual({ ran: ['split.focusNext'], prevented: true });
  });
});
