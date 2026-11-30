import { describe, expect, it } from 'vitest';
import { findShortcut, keycapFor, type KeyInput } from '../src';

const press = (input: Partial<KeyInput>): KeyInput => ({ type: 'keyDown', key: '', code: '', control: false, shift: false, alt: false, meta: false, ...input }) as KeyInput;

describe('split view keys', () => {
  it('Split with… is Mod+Shift+\\, by the key’s position', () => {
    expect(keycapFor('split.with', 'win32', {})).toBe('Ctrl+Shift+\\');
    expect(keycapFor('split.with', 'darwin', {})).toBe('⇧⌘\\');
    expect(findShortcut(press({ key: '|', code: 'Backslash', control: true, shift: true }), 'win32', 'reserved')?.id).toBe('split.with');
    expect(findShortcut(press({ key: '|', code: 'Backslash', meta: true, shift: true }), 'darwin', 'reserved')?.id).toBe('split.with');
  });

  it('AltGr letters stay typeable (no Ctrl+Alt+letter for split view)', () => {
    expect(findShortcut(press({ key: 'ś', code: 'KeyS', control: true, alt: true }), 'win32', 'reserved')).toBeUndefined();
  });

  // #563: on Windows, AltGr comes as Ctrl+Alt with the AltGraph state set (Electron's `_modifiers`, blink's kAltGrKey).
  // Where AltGr types on the bracket keys (Spanish, Swiss, Belgian [ ], German ~), it's typing, never Ctrl+Alt+[ / ].
  it('AltGr on the bracket keys types (Spanish [ ], German ~): never the panes’ Ctrl+Alt+[ / ] (#563)', () => {
    const altGr = { control: true, alt: true, altGraph: true };
    expect(findShortcut(press({ key: '[', code: 'BracketLeft', ...altGr }), 'win32', 'reserved')).toBeUndefined();
    expect(findShortcut(press({ key: ']', code: 'BracketRight', ...altGr }), 'win32', 'reserved')).toBeUndefined();
    expect(findShortcut(press({ key: '~', code: 'BracketRight', ...altGr }), 'win32', 'reserved')).toBeUndefined();
    expect(findShortcut(press({ key: '[', code: 'BracketLeft', ...altGr }), 'linux', 'reserved')).toBeUndefined();
    // A real Ctrl+Alt (a layout with no AltGr there, US): still the panes' keys.
    expect(findShortcut(press({ key: '[', code: 'BracketLeft', control: true, alt: true, altGraph: false }), 'win32', 'reserved')?.id).toBe('split.focusPrevious');
    expect(findShortcut(press({ key: ']', code: 'BracketRight', control: true, alt: true }), 'win32', 'reserved')?.id).toBe('split.focusNext');
    // A key that types nothing stays a shortcut with AltGr's state on (a real Ctrl+Alt can be reported so): Ctrl+Alt+→.
    expect(findShortcut(press({ key: 'ArrowRight', code: 'ArrowRight', ...altGr }), 'win32', 'reserved')?.id).toBe('chord.next');
  });

  it('⌘⌥[ / ⌘⌥] (Ctrl+Alt+[ / ]) move focus between panes', () => {
    expect(findShortcut(press({ key: '[', code: 'BracketLeft', control: true, alt: true }), 'win32', 'reserved')?.id).toBe('split.focusPrevious');
    expect(findShortcut(press({ key: '‘', code: 'BracketRight', meta: true, alt: true }), 'darwin', 'reserved')?.id).toBe('split.focusNext');
  });
});
