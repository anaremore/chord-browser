/**
 * Dictation in the assistant's message box (S21; docs/decisions/S21-dictation/plan.md): what main, the engine and the
 * shell all know about it.
 */

/**
 * Whether dictation ships in release builds. Off until slices 1 to 4 are in. While it's off, a packaged build has no dictation
 * session at all (`Dictation.make`, main/dictation/session.ts), so nothing can open the microphone, start the engine or download.
 */
export const DICTATION_RELEASED = false as boolean;

/** Whether this build has dictation (DICTATION_RELEASED, or any build that isn't packaged). */
export const dictationBuilt = (build: { packaged: boolean }, released = DICTATION_RELEASED): boolean => !build.packaged || released;

/** Samples a second: one channel, 16 bits each. What the engine wants, and all a voice needs. */
export const DICTATION_RATE = 16_000;

/** The longest one dictation can be, in seconds. Main's own limit, whatever the views do. */
export const DICTATION_MAX_SECONDS = 120;

/**
 * The longest piece the engine is given, in seconds. The wait after the last word is for the last piece alone, and on a
 * slow computer 20 s ones waited about twice as long (webassembly.md).
 */
export const DICTATION_PIECE_SECONDS = 10;

/** Which speech model writes it down: the one whose words show as you talk, or the one that writes when you stop. */
export const DICTATION_KINDS = ['live', 'after'] as const;
export type DictationKind = (typeof DICTATION_KINDS)[number];

/** Why it stopped: the connection; Chord's proxy can't be used; it isn't to be had from there; what came is wrong; you (Chord quit, or dictation is off). */
export type SpeechStoppedWhy = 'broke' | 'proxy' | 'no' | 'wrong' | 'you';

export type SpeechModelState =
  | { is: 'none' }
  | { is: 'fetching'; have: number; total: number }
  /** All of it is here: checked, and made into what Chord loads. `done`: how much of that work, from 0 to 1. */
  | { is: 'making'; done: number }
  | { is: 'stopped'; why: SpeechStoppedWhy; have: number; total: number }
  /** There isn't this much free. `have`: what of it is there all the same, and can be removed. */
  | { is: 'room'; needs: number; have: number }
  /** `stays`: you wanted it gone, and it couldn't be taken away. */
  | { is: 'ready'; stays?: true }
  /** It was there, and was changed or damaged: it's gone now. */
  | { is: 'damaged' };

/** Both, for the box and Settings. */
export type SpeechModelStates = Readonly<Record<DictationKind, SpeechModelState>>;

/** What the card and Settings show of them. */
export interface SpeechModelsView {
  states: SpeechModelStates;
  /** The one you chose, or else the one that's here, or that suits you and this computer. While it isn't here it's what the card offers. */
  wants: DictationKind;
  /** The one that's used: the other, if that's the one that's here. Null with neither. */
  used: DictationKind | null;
  /** The system's first language, when neither of them writes it: `ja`. */
  unwritten: string | null;
  /** You're dictating, in some window, and this one writes it down: it can't be removed now. */
  writing: DictationKind | null;
  /** There isn't enough free memory to load one now: how much it needs, in bytes. Null when there is. */
  short: number | null;
}

/** What you can do with one. `download` goes on from what there is; `cancel` takes that away; `remove` takes the finished one. */
export const SPEECH_MODEL_ACTIONS = ['download', 'cancel', 'remove'] as const;
export type SpeechModelAction = (typeof SPEECH_MODEL_ACTIONS)[number];

/** Each one's model, by its folder's name: a hash of its files' hashes, which scripts/speech-model/pins.mjs says as it writes their list (speech-models.ts). Here, so a launch can look for them without the lists of their files. */
export const DICTATION_MODEL_IDS: Readonly<Record<DictationKind, string>> = { live: 'e53d16cfa83d77ce', after: '90cc98ac34c262c0' };

/** What the one that writes when you stop writes besides English, which both do. */
const OTHER_LANGUAGES = ['bg', 'cs', 'da', 'de', 'el', 'es', 'et', 'fi', 'fr', 'hr', 'hu', 'it', 'lt', 'lv', 'mt', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'uk'];
/** Which of the two write a language. One that can't be told is taken for English. */
export const writesIn = (language: string | null): readonly DictationKind[] => (language === null || language === 'en' ? DICTATION_KINDS : OTHER_LANGUAGES.includes(language) ? ['after'] : []);

/**
 * The one for a computer you haven't chosen on: words as you talk where it keeps up (evidence.md). Never over your own choice. `mac`: its processor.
 * An Intel one fell far behind, and one with Apple's and 7 GB too, so a Mac needs 16 GB until one with 8 has been measured in the app.
 * `measured`: on computers of its kind at all (main/dictation/model.ts).
 */
export const dictationDefault = ({ cores, memoryGB, mac, measured }: { cores: number; memoryGB: number; mac: 'apple' | 'intel' | null; measured: boolean }): DictationKind =>
  measured && cores >= 4 && mac !== 'intel' && memoryGB >= (mac ? 15.5 : 7.5) ? 'live' : 'after';

/** The model that writes as you talk hears this many frames of 10 ms at once, and moves on by so many (renderer/dictation-engine/live.ts). */
export const LIVE_FRAMES = 121;
export const LIVE_SHIFT = 112;

/**
 * The engine's threads, for the logical cores the system reports: three at most, and one fewer than there are, so one stays
 * free for Chord. There's always one to work with. More than four were slower on eight cores (webassembly.md).
 */
export const dictationThreads = (cores: number): number => Math.min(3, Math.max(1, Math.floor(cores) - 1 || 1));

/**
 * Why it stopped with nothing written: the system refuses the microphone, there's none, nothing was heard, it couldn't be written
 * down, or memory was low. `part`: the words are in the box, and something was left out for having no speech in it.
 */
export type DictationProblem = 'refused' | 'missing' | 'nothing' | 'part' | 'engine' | 'memory';

/** What the box shows. `level` is how loud it is now, from 0 to 1. `kept`: Try again can write the same audio down. `left`: words with no speech behind them, which go in the box only if you say so; empty when there are none. `slow`: this computer doesn't keep up with words as you talk. `waits`: the model still loads, so none show yet. */
export type DictationSign =
  /** `stopped`: it wasn't done, and what had come stays in the box all the same. `left`: it was done because you left its window. */
  | { is: 'off'; slow?: boolean; stopped?: boolean; left?: boolean }
  | { is: 'asking' }
  | { is: 'listening'; level: number; seconds: number; slow?: boolean; waits?: boolean }
  | { is: 'working'; slow?: boolean }
  | { is: 'failed'; why: DictationProblem; kept: boolean; left: string };

/** What the box asks main for. `settings` opens the system's own, about the microphone; `choices` opens Chord's, about how it writes; `after`: write when I stop instead. */
export const DICTATION_ACTIONS = ['start', 'done', 'letGo', 'cancel', 'again', 'settings', 'choices', 'after'] as const;
export type DictationAction = (typeof DICTATION_ACTIONS)[number];

/** Where each system lets you allow the microphone. Linux has no such place. */
export const DICTATION_SETTINGS: Readonly<Record<string, string>> = {
  darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  win32: 'ms-settings:privacy-microphone',
};

/** Held for longer than this, letting go of the shortcut is Done. A quick tap leaves it on, and another is Done. */
export const DICTATION_TAP_MS = 300;

/** What the shortcut's keys do: hold to talk, or tap to start and tap to stop. */
export interface HeldKey {
  /** The letter is down: whatever it types is swallowed until it's up. */
  letter: boolean;
  /** When the press that started it came, while it's held. */
  since: number | null;
}

export type HeldKeyEvent = { type: 'down' | 'up'; code: string; ctrl: boolean; shift: boolean; alt: boolean; meta: boolean; repeat: boolean; at: number };

/**
 * ⌃⇧D on macOS, Ctrl+Shift+D elsewhere, by where the key is. Pure. `on`: it's listening, or about to. `swallow`: the box mustn't see
 * this key.
 */
export function heldKey(held: HeldKey, event: HeldKeyEvent, on: boolean): { held: HeldKey; say: 'start' | 'done' | 'letGo' | null; swallow: boolean } {
  const letter = event.code === 'KeyD';
  if (event.type === 'down') {
    if (letter && !event.repeat && event.ctrl && event.shift && !event.alt && !event.meta) {
      return on ? { held: { letter: true, since: null }, say: 'done', swallow: true } : { held: { letter: true, since: event.at }, say: 'start', swallow: true };
    }
    // Still down after the others were let go of: it would type.
    return { held, say: null, swallow: letter && held.letter && event.repeat };
  }
  const part = letter || /^(Control|Shift)/.test(event.code);
  if (!part) return { held, say: null, swallow: false };
  const after = { letter: held.letter && !letter, since: null };
  return { held: after, say: held.since !== null && event.at - held.since > DICTATION_TAP_MS ? 'letGo' : null, swallow: false };
}

/** Where words that came as you talked are in a chat's unsent text: what's there of them, and what's round them. `n` counts up, whatever happens to those texts. */
export interface SpokenAt {
  from: number;
  words: string;
  before: string;
  after: string;
  n: number;
}

/** As much of what's round them as tells whether they're still where they were. */
const ROUND = 40;

export const spokenAt = (text: string, from: number, words: string, n: number): SpokenAt => {
  const to = from + words.length;
  return { from, words, before: text.slice(Math.max(0, from - ROUND), from), after: text.slice(to, to + ROUND), n };
};

/** Words that were written down once their box had gone, for its chat's unsent text (#861). `was`: what of them had come by then, and `at`: where. Null: none of it got that far. `period`: one belongs at their end, if nothing comes after them. */
export interface LateWords {
  was: string;
  text: string;
  period: boolean;
  at: SpokenAt | null;
}

/** The words with a period at their end, if one belongs there and nothing in the box comes after them. */
export const ended = (text: string, period: boolean, after: string): string => (period && !after.trim() ? `${text}.` : text);

/** A word goes on there: a letter or a number, also past an apostrophe or a hyphen. */
const IN_WORD_BEFORE = /[\p{L}\p{N}_]['’-]?$/u;
const IN_WORD_AFTER = /^['’-]?[\p{L}\p{N}_]/u;

/** The one place in a text that says this, as whole words. Null if there's none, or more than one. */
function onlyPlace(text: string, words: string): number | null {
  let found: number | null = null;
  for (let from = text.indexOf(words); from >= 0; from = text.indexOf(words, from + 1)) {
    if (IN_WORD_BEFORE.test(text.slice(Math.max(0, from - 3), from)) || IN_WORD_AFTER.test(text.slice(from + words.length, from + words.length + 3))) continue;
    if (found !== null) return null;
    found = from;
  }
  return found;
}

/** Where what came of them as you talked is in a text now. Null: nowhere, or nobody can tell. */
function stillAt(text: string, was: string, at: SpokenAt | null): { from: number; to: number } | null {
  // The last words that came may not have got there before the box went.
  for (const words of at && was.startsWith(at.words) ? [was, at.words] : at ? [was] : []) {
    const { from, before, after } = at!;
    const to = from + words.length;
    // You may have typed after them since: then they still end there.
    const same = after ? text.startsWith(after, to) : !IN_WORD_AFTER.test(text.slice(to, to + 3));
    if (same && text.startsWith(words, from) && text.slice(0, from).endsWith(before)) return { from, to };
  }
  const from = onlyPlace(text, was);
  return from === null ? null : { from, to: from + was.length };
}

/** Where they go in a text: in place of what was there of them, or at its end. Null if you've changed or sent that since. */
export function lateEdit(text: string, late: LateWords): { from: number; to: number; text: string } | null {
  const was = late.was.trimStart();
  const there = (was && stillAt(text, was, late.at)) || (was && late.at ? null : { from: text.length, to: text.length });
  if (!there) return null;
  const after = text.slice(there.to);
  return { ...there, text: wordsAt(text.slice(0, there.from), ended(late.text, late.period, after), after) };
}

export const withEdit = (text: string, edit: { from: number; to: number; text: string }): string => text.slice(0, edit.from) + edit.text + text.slice(edit.to);

/** Words into a message at the cursor, with a space on either side where one is missing. */
export function wordsAt(before: string, words: string, after: string): string {
  // A straight quote opens after a space, and closes before one.
  const lead = before && !/^\s/.test(words) && !/(?:^|[\s([{“‘/-])["']*$/u.test(before) ? ' ' : '';
  const trail = after && !/\s$/.test(words) && !/^["']*(?:$|[\s.,;:!?)\]}”’])/u.test(after) ? ' ' : '';
  return lead + words + trail;
}
