/** The speech models in words (S21 slice 4, renderer/shared/speech-models.ts): how far, what's wrong and why, and which presses count. */
import { DICTATION_KINDS, languagesOf, type SpeechModelsView, type SpeechModelState } from '@chord/core';
import { speechDownload, speechModelFor, speechRoom } from '@chord/core/speech-models';
import { describe, expect, it } from 'vitest';
import { arrived, comes, coming, fetching, gigabytes, hasRest, languages, percent, picksUp, progress, ROOM, shortOfMemory, stopped, unwritten, WAYS, wrongWith } from '../../src/renderer/shared/speech-models';

const MB = 1_000_000;
const stoppedAt = (have: number, why: 'you' | 'broke' | 'proxy' | 'no' | 'wrong' = 'you'): Extract<SpeechModelState, { is: 'stopped' }> => ({ is: 'stopped', why, have, total: 660 * MB });

it('megabytes are never more than there are, and gigabytes never less than it needs', () => {
  expect([arrived('live', 240.9 * MB), arrived('after', 0)]).toEqual(['240 of 660 MB', '0 of 670 MB']);
  // As it ends: what they publish is a little more than the round size.
  expect(DICTATION_KINDS.map((kind) => arrived(kind, speechDownload(speechModelFor(kind))))).toEqual(['660 of 660 MB', '670 of 670 MB']);
  // What the card says before *Download* is what it's refused for with less.
  expect(DICTATION_KINDS.map((kind) => gigabytes(speechRoom(speechModelFor(kind))))).toEqual([ROOM, ROOM]);
  expect([gigabytes(1.5e9), gigabytes(1.51e9), gigabytes(0.5e9)]).toEqual(['1.5 GB', '1.6 GB', '0.5 GB']);
  expect(shortOfMemory(1.6e9)).toBe('This computer doesn’t have enough free memory to dictate right now. It needs 1.6 GB.');
  const both = (live: SpeechModelState, after: SpeechModelState) => coming({ states: { live, after }, wants: 'live', used: null, unwritten: null, writing: null, short: null });
  expect([
    coming(null),
    both({ is: 'none' }, { is: 'ready' }),
    both({ is: 'fetching', have: 237.6e6, total: 660e6 }, { is: 'ready' }),
    both({ is: 'ready' }, { is: 'making', done: 0.3 }),
  ]).toEqual([null, null, { percent: 36, says: 'Getting the speech model: 36%.' }, { percent: 100, says: 'Getting the speech model ready.' }]);
  expect([percent(0.404), percent(0.406)]).toEqual([40, 41]);
});

it('all the languages by name, in order; how many there are is what the row and the card say', () => {
  expect(languages('live')).toBe('English');
  expect(languages('after')).toBe('Bulgarian, Croatian, Czech, Danish, Dutch, English, Estonian, Finnish, French, German, Greek, Hungarian, Italian, Latvian, Lithuanian, Maltese, Polish, Portuguese, Romanian, Russian, Slovak, Slovenian, Spanish, Swedish, and Ukrainian');
  expect(languagesOf('after')).toHaveLength(25);
  for (const words of [WAYS.after.does, WAYS.after.card]) expect(words).toContain('English, German, French, Spanish and 21 more European languages');
});

describe('what’s wrong', () => {
  it.each<[SpeechModelState, string | null]>([
    [{ is: 'none' }, null],
    [{ is: 'fetching', have: 1, total: 2 }, null],
    [{ is: 'making', done: 0.5 }, null],
    [{ is: 'ready' }, null],
    [{ is: 'ready', stays: true }, 'Chord couldn’t remove it. Try again in a moment.'],
    [{ is: 'damaged' }, 'The speech model was damaged, so Chord removed it.'],
    [{ is: 'room', needs: 1.5e9, have: 0 }, 'There isn’t room for the speech model. It needs 1.5 GB.'],
    [stoppedAt(240 * MB), 'The download stopped. Chord has 240 of 660 MB and picks up from there.'],
    [stoppedAt(240 * MB, 'broke'), 'The download stopped. Check your internet connection. Chord has 240 of 660 MB and picks up from there.'],
    [stoppedAt(0, 'proxy'), 'The download stopped. Chord can’t use its proxy.'],
    [stoppedAt(0, 'no'), 'The download stopped. It isn’t on Hugging Face right now.'],
    [stoppedAt(900, 'wrong'), 'The download stopped. What came wasn’t right, so Chord didn’t keep it.'],
  ])('%j', (state, words) => expect(wrongWith('live', state)).toBe(words));

  it('what’s left of one can be removed wherever it takes up room', () => {
    expect([stoppedAt(5), { is: 'room', needs: 1, have: 5 }, { is: 'room', needs: 1, have: 0 }, { is: 'none' }, { is: 'damaged' }, { is: 'ready' }].map((state) => hasRest(state as SpeechModelState))).toEqual([true, true, false, false, false, false]);
  });

  it('never with nothing under its title; and it picks up only where there’s something', () => {
    expect(stopped('live', stoppedAt(0))).toBe('None of it is here yet.');
    expect([picksUp(stoppedAt(1 * MB)), picksUp(stoppedAt(1.2 * MB)), picksUp({ is: 'none' })]).toEqual([false, true, false]);
  });
});

const view = (live: SpeechModelState, after: SpeechModelState): SpeechModelsView => ({ states: { live, after }, wants: 'live', used: null, unwritten: null, writing: null, short: null });
it('the one that’s being got: fetched, or made ready', () => {
  expect(fetching(view(stoppedAt(5), { is: 'fetching', have: 1, total: 4 }))).toBe('after');
  expect(fetching(view({ is: 'making', done: 0 }, { is: 'none' }))).toBe('live');
  expect(fetching(view({ is: 'damaged' }, { is: 'ready' }))).toBeNull();
  expect([progress({ is: 'fetching', have: 1, total: 4 }), progress({ is: 'making', done: 0 }), progress({ is: 'ready' })]).toEqual([0.25, 0, null]);
});

it('used once it’s here: the one you chose or that’s on its way, while the other is used', () => {
  const none: SpeechModelState = { is: 'none' };
  const ready: SpeechModelState = { is: 'ready' };
  const of = (now: SpeechModelsView, more: Partial<SpeechModelsView>) => DICTATION_KINDS.filter((kind) => comes(kind, { ...now, ...more }));
  expect(of(view(ready, none), { used: 'live', wants: 'live' })).toEqual([]);
  expect(of(view(ready, none), { used: 'live', wants: 'after' })).toEqual(['after']);
  expect(of(view(ready, { is: 'fetching', have: 1, total: 4 }), { used: 'live', wants: 'live' })).toEqual(['after']);
  expect(of(view(ready, ready), { used: 'after', wants: 'after' })).toEqual([]);
  // With none, there's nothing to use until then.
  expect(of(view(none, none), { used: null, wants: 'live' })).toEqual([]);
});

it('a language neither writes is named, and one with no name isn’t', () => {
  expect(['zzz', 'qaa', 'und', 'mul', 'zxx'].map(unwritten)).toEqual([null, null, null, null, null]);
  expect(['ja', 'ca'].map(unwritten)).toEqual(['Neither of Chord’s speech models writes Japanese.', 'Neither of Chord’s speech models writes Catalan.']);
});
