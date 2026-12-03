/**
 * The two ways dictation writes, in words (S21 slice 4; docs/decisions/S21-dictation/live-words.html): what each does for you, what it needs, and
 * what's going on with its model. For the message box's card and Settings → Assistant → Dictation.
 */
import type { DictationKind, SpeechModelsView, SpeechModelState } from '@chord/core';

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
  after: { name: 'Writes when you stop', does: 'English and 24 other European languages. Better for long texts.', card: 'Your words are written down when you stop talking, in English and 24 other European languages.', size: '670 MB', memory: '1.2 GB', accepts: false },
};

const mb = (bytes: number): number => Math.floor(bytes / 1_000_000);
/** *240 of 670 MB*. */
export const arrived = (kind: DictationKind, have: number): string => `${mb(have)} of ${WAYS[kind].size}`;
/** *1.5 GB*. */
export const gigabytes = (bytes: number): string => `${(Math.ceil(bytes / 100_000_000) / 10).toFixed(1)} GB`;

/** How much of what's going on is done, from 0 to 1; null when nothing is. */
export const progress = (state: SpeechModelState): number | null => (state.is === 'fetching' ? state.have / state.total : state.is === 'making' ? state.done : null);

/** The model that's being got now, if one is: another has to wait for it. */
export const fetching = ({ states }: SpeechModelsView): DictationKind | null => (['live', 'after'] as const).find((kind) => progress(states[kind]) !== null) ?? null;

/** The first click of a double click: the second would press what comes in the button's place. */
export const once = (e: { detail: number }): boolean => e.detail < 2;
