/** The line under the message box when dictation couldn't, and its way out (S21, renderer/shell/dictation-line.ts). */
import type { Platform } from '@chord/core';
import { expect, it } from 'vitest';
import { lineFor, type Shown } from '../../src/renderer/shell/dictation-line';

const failed = (why: Extract<Shown, { is: 'failed' }>['why'], kept = false, left = ''): Shown => ({ is: 'failed', why, kept, left });
it.each<[Shown, Platform, string | null, string | null]>([
  [{ is: 'off' }, 'win32', null, null],
  [{ is: 'asking' }, 'win32', null, null],
  [{ is: 'working', slow: false }, 'win32', null, null],
  [{ is: 'listening', soon: false, slow: false }, 'win32', null, null],
  [{ is: 'listening', soon: true, slow: true }, 'win32', 'Stops by itself in 10 seconds.', null],
  ...[{ is: 'listening', soon: false, slow: true }, { is: 'working', slow: true }, { is: 'slow' }].map((shown): [Shown, Platform, string, string] => [shown as Shown, 'linux', 'This computer is too slow to show words as you talk.', 'Write when I stop instead: after']),
  [{ is: 'busy' }, 'win32', 'You’re already dictating in another window.', null],
  [{ is: 'unheard' }, 'win32', 'That didn’t start it. Hold Ctrl+Shift+D in the message box instead.', null],
  [failed('refused'), 'win32', 'Chord can’t use your microphone. Windows is set not to let it.', 'Open Settings: settings'],
  [failed('refused'), 'darwin', 'Chord can’t use your microphone. macOS is set not to let it.', 'Open Settings: settings'],
  [failed('refused'), 'linux', 'Chord can’t use your microphone.', 'Try again: start'],
  [failed('missing'), 'win32', 'No microphone found.', 'Try again: start'],
  [failed('nothing'), 'win32', 'Nothing heard. Is the right microphone on?', 'Try again: start'],
  // Words with nobody's voice behind them: shown, to be put in or not.
  [failed('nothing', false, 'Yeah.'), 'win32', 'Maybe heard: “Yeah.”', 'Put it in: again'],
  [failed('part', false, 'No.'), 'win32', 'Left out: “No.”', 'Put it in: again'],
  [failed('part', false, 'word '.repeat(30).trim()), 'linux', `Left out: “${'word '.repeat(12).trim()}…”`, 'Put it in: again'],
  [failed('part', false, '𠮷'.repeat(70)), 'linux', `Left out: “${'𠮷'.repeat(60)}…”`, 'Put it in: again'],
  [failed('engine', true), 'win32', 'Chord couldn’t write that down.', 'Try again: again'],
  [failed('memory', true), 'win32', 'There isn’t enough free memory to write that down. Close something, then try again.', 'Try again: again'],
])('%j on %s: %s', (shown, platform, text, button) => {
  const line = lineFor(shown, platform);
  expect([line?.text ?? null, line?.button ? `${line.button.label}: ${line.button.says}` : null]).toEqual([text, button]);
  if (line) expect(line.kind).toBe(shown.is === 'listening' && shown.soon ? 'soon' : shown.is === 'failed' && shown.left ? 'maybe' : 'problem');
});
