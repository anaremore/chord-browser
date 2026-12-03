/** The line under the message box while you dictate, or when it couldn't (S21; plan.md: *When it can't*). Pure: Dictate.tsx shows it. */
import { DICTATION_SETTINGS, formatKeys, type DictationAction, type DictationProblem, type DictationSign, type Platform } from '@chord/core';

/** What's shown without how loud it is, which only the bars follow. */
export type Shown = { is: 'off' | 'asking' } | { is: 'working'; slow: boolean } | { is: 'listening'; soon: boolean; slow: boolean } | Extract<DictationSign, { is: 'failed' }> | { is: 'busy' | 'unheard' | 'slow' };

/** It says so this many seconds before it stops by itself. */
export const SOON = 10;
export const SOON_LINE = `Stops by itself in ${SOON} seconds.`;

const PROBLEMS: Record<Exclude<DictationProblem, 'part'>, string> = {
  refused: 'Chord can’t use your microphone.',
  missing: 'No microphone found.',
  nothing: 'Nothing heard. Is the right microphone on?',
  engine: 'Chord couldn’t write that down.',
  memory: 'There isn’t enough free memory to write that down. Close something, then try again.',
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
  /** `problem`: something went wrong, said at once by a screen reader. `maybe`: words to put in or not, said when it's quiet. `soon`: it's about to stop. */
  kind: 'problem' | 'maybe' | 'soon';
  /** The way out, when there's one. */
  button: { label: string; says: DictationAction } | null;
}

export function lineFor(shown: Shown, platform: Platform): Line | null {
  if (shown.is === 'listening' && shown.soon) return { text: SOON_LINE, kind: 'soon', button: null };
  // While it goes on, and after: you may have finished before you saw it. Nothing is changed unless you say so.
  if (shown.is === 'slow' || ((shown.is === 'listening' || shown.is === 'working') && shown.slow)) return { text: 'This computer is too slow to show words as you talk.', kind: 'problem', button: { label: 'Write when I stop instead', says: 'after' } };
  if (shown.is === 'busy') return { text: 'You’re already dictating in another window.', kind: 'problem', button: null };
  if (shown.is === 'unheard') return { text: `That didn’t start it. Hold ${formatKeys('Ctrl+Shift+D', platform)} in the message box instead.`, kind: 'problem', button: null };
  if (shown.is !== 'failed') return null;
  const { why, kept, left } = shown;
  // The words themselves, so you see at a glance whether you said them.
  if (left || why === 'part') return { text: `${why === 'nothing' ? 'Maybe heard' : 'Left out'}: “${short(left)}”`, kind: 'maybe', button: { label: 'Put it in', says: 'again' } };
  const text = PROBLEMS[why] + (why === 'refused' ? (REFUSED[platform] ?? '') : '');
  if (why === 'refused' && DICTATION_SETTINGS[platform]) return { text, kind: 'problem', button: { label: 'Open Settings', says: 'settings' } };
  // What's kept is written down; otherwise you say it again.
  return { text, kind: 'problem', button: { label: 'Try again', says: kept ? 'again' : 'start' } };
}
