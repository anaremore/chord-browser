/**
 * Words that come as you talk (S21, #724), until they go in the message box (Dictate.tsx). Pure. They're shown over the box and not in it: the
 * box's own text, its selection and what Undo knows of it stay as they were, so taking them back is nothing to do, and they go in
 * once, as one thing to undo.
 */
import { wordsAt } from '@chord/core';

export interface LiveWords {
  /** The chat whose box it was said in. */
  readonly chat: string;
  /** The box's text as you began: before the cursor, what was selected, and after it. */
  readonly before: string;
  readonly was: string;
  readonly after: string;
  /** All that came. */
  readonly words: string;
}

/** The box as you begin to talk, with no words yet. */
export const listening = (chat: string, value: string, from: number, to: number): LiveWords => ({ chat, before: value.slice(0, from), was: value.slice(from, to), after: value.slice(to), words: '' });

/** The first words get a space before them where one is missing. Those that follow come with their own, or are the rest of a word. */
export const said = (live: LiveWords, text: string): LiveWords => ({ ...live, words: live.words === '' ? wordsAt(live.before, text, '') : live.words + text });

/** What goes in the box: the words, and a space where one is missing before what's after them. */
export const inserted = ({ words, after }: LiveWords): string => words && wordsAt('', words, after);

/** Where they are in it, without the space before them. */
export interface SaidAt {
  from: number;
  words: string;
}

export const saidAt = ({ before, words }: LiveWords): SaidAt | undefined => {
  const said = words.trimStart();
  return said ? { from: before.length + words.length - said.length, words: said } : undefined;
};

/** The box's text with them in it. */
export const withWords = (live: LiveWords): string => (live.words === '' ? live.before + live.was : live.before + inserted(live)) + live.after;
