/** The line under the message box while you dictate, or when it couldn't (S21; plan.md: *When it can't*). Pure: Dictate.tsx shows it. */
import { DICTATION_SETTINGS, formatKeys, type DictationAction, type DictationKind, type DictationProblem, type DictationSign, type Platform, type SpeechModelState } from '@chord/core';
import { fell, picksUp, UNHEARD } from '../shared/speech-models';

/** What's shown without how loud it is, which only the bars follow. */
export type Shown = { is: 'off' | 'asking' } | { is: 'working'; slow: boolean; long?: boolean } | { is: 'listening'; soon: boolean; slow: boolean; waits: boolean } | Extract<DictationSign, { is: 'failed' }> | { is: 'busy' | 'unheard' | 'slow' | 'left' }
  /** A model you asked for has come. `first`: there was none before. */
  | { is: 'here'; first: boolean }
  /** Its download stopped by itself, with its card closed. `unheard`: main didn't take *Continue* for a press. */
  | { is: 'fell'; kind: DictationKind; state: SpeechModelState; unheard: boolean };

/** It says so this many seconds before it stops by itself. */
export const SOON = 10;
export const SOON_LINE = `Stops by itself in ${SOON} seconds.`;

export const WAITS_LINE = 'Words come in a moment.';
/** Said once writing it down has taken this long: the model may still load, on a computer with little free memory. */
export const LONG_MS = 8000;
export const LONG_LINE = 'This takes longer than usual. What you said is still here.';
/** *Click, or hold Ctrl+Shift+D.* */
export const toStart = (platform: Platform): string => `Click, or hold ${formatKeys('Ctrl+Shift+D', platform)}.`;

const PROBLEMS: Record<Exclude<DictationProblem, 'part'>, string> = {
  refused: 'Chord can’t use your microphone.',
  missing: 'No microphone found.',
  nothing: 'Nothing heard. Is the right microphone on?',
  engine: 'Chord couldn’t write that down. What you said is still here.',
  memory: 'There isn’t enough free memory to write that down. What you said is still here: close something, then try again.',
};
const REFUSED: Partial<Record<Platform, string>> = { darwin: ' macOS is set not to let it.', win32: ' Windows is set not to let it.' };

/** As much of them as the line shows. */
const LEFT = 60;

/** Cut between characters, never inside one (an emoji, or a rarer Chinese one, is two of a string's units). */
function short(words: string): string {
  const characters = Array.from(words);
  return characters.length > LEFT ? `${characters.slice(0, LEFT).join('').trimEnd()}…` : words;
}

export interface Line {
  text: string;
  /** `problem`: something went wrong, said at once by a screen reader. `maybe`: good to know, or words to put in or not, said when it's quiet. `soon`: what it's about to do. */
  kind: 'problem' | 'maybe' | 'soon';
  /** The way out, when there's one. */
  button: { label: string; says: DictationAction | 'download' } | null;
}

export function lineFor(shown: Shown, platform: Platform): Line | null {
  if (shown.is === 'listening' && shown.soon) return { text: SOON_LINE, kind: 'soon', button: null };
  // While it goes on, and after: you may have finished before you saw it. Nothing is changed unless you say so.
  if (shown.is === 'slow' || ((shown.is === 'listening' || shown.is === 'working') && shown.slow)) return { text: 'This computer is too slow to show words as you talk.', kind: 'problem', button: { label: 'Write when I stop instead', says: 'after' } };
  if (shown.is === 'listening' && shown.waits) return { text: WAITS_LINE, kind: 'soon', button: null };
  if (shown.is === 'working' && shown.long) return { text: LONG_LINE, kind: 'soon', button: null };
  if (shown.is === 'here') return { text: shown.first ? `You can talk now: click the microphone, or hold ${formatKeys('Ctrl+Shift+D', platform)}.` : 'Chord uses the model you downloaded now.', kind: 'maybe', button: null };
  if (shown.is === 'fell') return { text: [fell(shown.state), shown.unheard && UNHEARD].filter(Boolean).join(' '), kind: 'problem', button: { label: picksUp(shown.state) ? 'Continue' : 'Try again', says: 'download' } };
  if (shown.is === 'left') return { text: 'Stopped when you left this window.', kind: 'maybe', button: null };
  if (shown.is === 'busy') return { text: 'You’re already dictating in another window.', kind: 'problem', button: null };
  if (shown.is === 'unheard') return { text: `That didn’t start it. Hold ${formatKeys('Ctrl+Shift+D', platform)} in the message box instead.`, kind: 'problem', button: null };
  if (shown.is !== 'failed') return null;
  const { why, kept, left } = shown;
  // The words themselves, so you see at a glance whether you said them.
  if (left || why === 'part') return { text: `${why === 'nothing' ? 'Maybe heard' : 'Not sure you said'}: “${short(left)}”`, kind: 'maybe', button: { label: 'Put it in', says: 'again' } };
  const text = (shown.microphone ? `Nothing heard from “${shown.microphone}”. Is it on, and the right one?` : PROBLEMS[why]) + (why === 'refused' ? (REFUSED[platform] ?? '') : '');
  if (why === 'refused' && DICTATION_SETTINGS[platform]) return { text, kind: 'problem', button: { label: 'Open Settings', says: 'settings' } };
  // What's kept is written down; otherwise you say it again.
  return { text, kind: 'problem', button: { label: 'Try again', says: kept ? 'again' : 'start' } };
}
