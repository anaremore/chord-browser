/** The line under the message box when dictation couldn't, and its way out (S21, renderer/shell/dictation-line.ts). */
import type { Platform, SpeechModelState } from '@chord/core';
import { expect, it } from 'vitest';
import { lineFor, type Shown } from '../../src/renderer/shell/dictation-line';

const failed = (why: Extract<Shown, { is: 'failed' }>['why'], kept = false, left = ''): Shown => ({ is: 'failed', why, kept, left });
const fell = (state: SpeechModelState, unheard = false): Shown => ({ is: 'fell', kind: 'live', state, unheard });
it.each<[Shown, Platform, string | null, string | null]>([
  [{ is: 'off' }, 'win32', null, null],
  [{ is: 'asking' }, 'win32', null, null],
  [{ is: 'working', slow: false }, 'win32', null, null],
  [{ is: 'listening', soon: false, slow: false, waits: false }, 'win32', null, null],
  [{ is: 'listening', soon: false, slow: false, waits: true }, 'win32', 'Words come in a moment.', null],
  [{ is: 'listening', soon: true, slow: true, waits: true }, 'win32', 'Stops by itself in 10 seconds.', null],
  ...[{ is: 'listening', soon: false, slow: true, waits: false }, { is: 'working', slow: true }, { is: 'slow' }].map((shown): [Shown, Platform, string, string] => [shown as Shown, 'linux', 'This computer is too slow to show words as you talk.', 'Write when I stop instead: after']),
  [{ is: 'here', first: true }, 'win32', 'You can talk now: click the microphone, or hold Ctrl+Shift+D.', null],
  [{ is: 'here', first: true }, 'darwin', 'You can talk now: click the microphone, or hold ⌃⇧D.', null],
  [{ is: 'here', first: false }, 'win32', 'Chord uses the model you downloaded now.', null],
  [fell({ is: 'stopped', why: 'broke', have: 240e6, total: 660e6 }), 'win32', 'The speech model’s download stopped. Check your internet connection.', 'Continue: download'],
  [fell({ is: 'stopped', why: 'no', have: 0, total: 660e6 }), 'win32', 'The speech model’s download stopped. It isn’t on Hugging Face right now.', 'Try again: download'],
  [fell({ is: 'room', needs: 1.52e9, have: 0 }), 'win32', 'There isn’t room for the speech model. It needs 1.6 GB.', 'Try again: download'],
  [fell({ is: 'stopped', why: 'broke', have: 240e6, total: 660e6 }, true), 'win32', 'The speech model’s download stopped. Check your internet connection. Press it once more.', 'Continue: download'],
  [{ is: 'working', slow: false, long: true }, 'win32', 'This takes longer than usual. What you said is still here.', null],
  [{ is: 'left' }, 'win32', 'Stopped when you left this window.', null],
  [{ is: 'busy' }, 'win32', 'You’re already dictating in another window.', null],
  [{ is: 'unheard' }, 'win32', 'That didn’t start it. Hold Ctrl+Shift+D in the message box instead.', null],
  [failed('refused'), 'win32', 'Chord can’t use your microphone. Windows is set not to let it.', 'Open Settings: settings'],
  [failed('refused'), 'darwin', 'Chord can’t use your microphone. macOS is set not to let it.', 'Open Settings: settings'],
  [failed('refused'), 'linux', 'Chord can’t use your microphone.', 'Try again: start'],
  [failed('missing'), 'win32', 'No microphone found.', 'Try again: start'],
  [failed('nothing'), 'win32', 'Nothing heard. Is the right microphone on?', 'Try again: start'],
  [{ ...(failed('nothing') as object), microphone: 'Yeti Nano' } as Shown, 'win32', 'Nothing heard from “Yeti Nano”. Is it on, and the right one?', 'Try again: start'],
  // Words with nobody's voice behind them: shown, to be put in or not.
  [failed('nothing', false, 'Yeah.'), 'win32', 'Maybe heard: “Yeah.”', 'Put it in: again'],
  [failed('part', false, 'No.'), 'win32', 'Not sure you said: “No.”', 'Put it in: again'],
  [failed('part', false, 'word '.repeat(30).trim()), 'linux', `Not sure you said: “${'word '.repeat(12).trim()}…”`, 'Put it in: again'],
  [failed('part', false, '𠮷'.repeat(70)), 'linux', `Not sure you said: “${'𠮷'.repeat(60)}…”`, 'Put it in: again'],
  [failed('engine', true), 'win32', 'Chord couldn’t write that down. What you said is still here.', 'Try again: again'],
  [failed('memory', true), 'win32', 'There isn’t enough free memory to write that down. What you said is still here: close something, then try again.', 'Try again: again'],
])('%j on %s: %s', (shown, platform, text, button) => {
  const line = lineFor(shown, platform);
  expect([line?.text ?? null, line?.button ? `${line.button.label}: ${line.button.says}` : null]).toEqual([text, button]);
  if (line) expect(line.kind).toBe(shown.is === 'listening' && (shown.soon || shown.waits) || (shown.is === 'working' && !shown.slow) ? 'soon' : shown.is === 'here' || shown.is === 'left' || (shown.is === 'failed' && shown.left) ? 'maybe' : 'problem');
});
