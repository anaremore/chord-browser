/**
 * Words that come as you talk (S21, #724), until they go in the message box (Dictate.tsx). Pure. They're shown over the box and not in it: the
 * box's own text, its selection and what Undo knows of it stay as they were, so taking them back is nothing to do, and they go in
 * once, as one thing to undo.
 */
import { withLate, wordsAt } from '@chord/core';
import type { AssistantView } from '@chord/ipc';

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

/** The box's text with them in it. */
export const withWords = (live: LiveWords): string => (live.words === '' ? live.before + live.was : live.before + inserted(live)) + live.after;

/** The message box, with the chat it shows. `late`: the number of the last late words that are in it. `yours`: you've done something in it since it showed this chat. */
export interface Box {
  chat: string;
  text: string;
  late: number;
  yours: boolean;
}

/** As a chat is shown: its unsent text, with all that's in it. */
export const boxFor = ({ chat, draft, late }: Pick<AssistantView, 'chat' | 'draft' | 'late'>): Box => ({ chat, text: draft, late: late.at(-1)?.n ?? 0, yours: false });

/** The box with what you said before you left its chat and was written down since (#861), as main has put it in the chat's text (assistant/drafts.ts). One you've done nothing in shows that text. Null: there's no news. */
export function caughtUp(box: Box, view: Pick<AssistantView, 'chat' | 'draft' | 'late'>): Box | null {
  const news = view.late.filter(({ n }) => n > box.late);
  if (view.chat !== box.chat || news.length === 0) return null;
  return box.yours ? { ...box, text: news.reduce(withLate, box.text), late: news.at(-1)!.n } : boxFor(view);
}

/** Whether the cursor, or an end of what's selected, stays where it was as there's more at the end of a box's text. Not if it would be in front of a word then: the box was empty, or the word at its end has come whole. */
export const stays = (at: number, was: string, is: string): boolean => is.startsWith(was) && (at < was.length || /^(\s|$)/.test(is.slice(at)));
