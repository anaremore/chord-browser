/**
 * The two ways dictation writes, in words (S21 slice 4; docs/decisions/S21-dictation/live-words.html): what each does for you, what it needs, and
 * what's going on with its model. For the message box's card and Settings → Assistant → Dictation.
 */
import { languagesOf, type DictationKind, type SpeechModelsView, type SpeechModelState, type SpeechStoppedWhy } from '@chord/core';

export const NVIDIA_LICENSE = 'https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/';

interface Way {
  name: string;
  /** In Settings. */
  does: string;
  /** On the card. */
  card: string;
  size: string;
  memory: string;
  /** Its license has to be accepted before it's fetched. */
  accepts: boolean;
}

export const WAYS: Readonly<Record<DictationKind, Way>> = {
  live: { name: 'Shows words as you talk', does: 'English. Better where it’s noisy.', card: 'Your words show as you talk, in English.', size: '660 MB', memory: '1 GB', accepts: true },
  after: { name: 'Writes when you stop', does: 'English, German, French, Spanish and 21 more European languages. Better for long texts.', card: 'Your words are written down when you stop talking, in English, German, French, Spanish and 21 more European languages.', size: '670 MB', memory: '1.2 GB', accepts: false },
};

const mb = (bytes: number): number => Math.floor(bytes / 1_000_000);
/** *240 of 670 MB*. Never more than that: the size in words is a round one. */
export const arrived = (kind: DictationKind, have: number): string => `${Math.min(mb(have), Number.parseInt(WAYS[kind].size, 10))} of ${WAYS[kind].size}`;
/** *1.5 GB*. */
export const gigabytes = (bytes: number): string => `${(Math.ceil(bytes / 100_000_000) / 10).toFixed(1)} GB`;

const WHY: Readonly<Record<SpeechStoppedWhy, string>> = {
  you: '',
  broke: 'Check your internet connection.',
  proxy: 'Chord can’t use its proxy.',
  no: 'It isn’t on Hugging Face right now.',
  wrong: 'What came wasn’t right, so Chord didn’t keep it.',
};
/** There's enough of it to be worth saying so: a megabyte and a bit. */
export const picksUp = (state: SpeechModelState): boolean => state.is === 'stopped' && state.have / state.total >= 1 / 600;
/** Under *The download stopped*: why, and what there is. */
export const stopped = (kind: DictationKind, state: Extract<SpeechModelState, { is: 'stopped' }>): string =>
  [WHY[state.why], picksUp(state) ? `Chord has ${arrived(kind, state.have)} and picks up from there.` : ''].filter(Boolean).join(' ') || 'None of it is here yet.';
/** With its card closed, the same in one line: *The speech model’s download stopped. Check your internet connection.* */
export const fell = (state: SpeechModelState): string | null => (state.is === 'stopped' && state.why !== 'you' ? `The speech model’s download stopped. ${WHY[state.why]}` : state.is === 'room' ? wrongWith('live', state) : null);
/** There's some of it that takes up room, and nothing is being done with it: it can be removed. */
export const hasRest = (state: SpeechModelState): boolean => state.is === 'stopped' || (state.is === 'room' && state.have > 0);
/** What's wrong with it, if anything is. */
export function wrongWith(kind: DictationKind, state: SpeechModelState): string | null {
  switch (state.is) {
    case 'stopped':
      return `The download stopped. ${stopped(kind, state)}`;
    case 'room':
      return `There isn’t room for the speech model. It needs ${gigabytes(state.needs)}.`;
    case 'damaged':
      return 'The speech model was damaged, so Chord removed it.';
    case 'ready':
      return state.stays ? 'Chord couldn’t remove it. Try again in a moment.' : null;
    default:
      return null;
  }
}
/** Said before anything is fetched. It may pass, so *Download* still works. */
export const shortOfMemory = (needs: number): string => `This computer doesn’t have enough free memory to dictate right now. It needs ${gigabytes(needs)}.`;
const nameOf = (language: string): string | undefined => new Intl.DisplayNames('en', { type: 'language', fallback: 'none' }).of(language);
/** All that a way writes, by name: *Bulgarian, Croatian, … and Ukrainian*. */
export const languages = (kind: DictationKind): string => new Intl.ListFormat('en').format(languagesOf(kind).map((language) => nameOf(language)!).sort((a, b) => a.localeCompare(b, 'en')));
/** Codes for no language, or more than one. */
const NO_LANGUAGE = ['und', 'mul', 'zxx'];
/** *Neither of Chord’s speech models writes Japanese.* Null for one there's no name for. */
export function unwritten(language: string): string | null {
  const name = NO_LANGUAGE.includes(language) ? undefined : nameOf(language);
  return name ? `Neither of Chord’s speech models writes ${name}.` : null;
}
/** Chosen, or on its way, and the other is used till it's here. */
export const comes = (kind: DictationKind, view: SpeechModelsView): boolean => view.used !== null && view.used !== kind && (view.wants === kind || fetching(view) === kind);
/** Main didn't take it for a press of yours. */
export const UNHEARD = 'Press it once more.';
/** What it takes for a moment as it starts, with either. */
export const STARTS_WITH = '1.6 GB';
/** The room on the disk either takes until it's ready, in words: the download, what's made of it, and some left free (`speechRoom`). */
export const ROOM = '1.6 GB';

/** How much of what's going on is done, from 0 to 1; null when nothing is. */
export const progress = (state: SpeechModelState): number | null => (state.is === 'fetching' ? state.have / state.total : state.is === 'making' ? state.done : null);

export const percent = (done: number): number => Math.round(done * 100);

/** For the microphone, with the card closed: how much of its download is done, in percent, and in words. All of it while it's being got ready. */
export function coming(view: SpeechModelsView | null): { percent: number; says: string } | null {
  const kind = view && fetching(view);
  if (!kind) return null;
  const state = view.states[kind];
  if (state.is !== 'fetching') return { percent: 100, says: 'Getting the speech model ready.' };
  const done = percent(state.have / state.total);
  return { percent: done, says: `Getting the speech model: ${done}%.` };
}

/** The model that's being got now, if one is: another has to wait for it. */
export const fetching = ({ states }: SpeechModelsView): DictationKind | null => (['live', 'after'] as const).find((kind) => progress(states[kind]) !== null) ?? null;
