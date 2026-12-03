/**
 * The speech model's answers to the numbers of words' bits (S21). Once with what the real model answered for a public-domain clip, held to the
 * words the native engine wrote for it (fixtures/dictation/words.mjs makes words.json), and then each rule by hand.
 */
import { describe, expect, it } from 'vitest';
import { findTokens, type WordModel } from '../../src/renderer/dictation-engine/words';
import recorded from '../fixtures/dictation/words.json' with { type: 'json' };

describe('recorded clips', () => {
  it.each(recorded.clips)('at $speed times the speed: the words the native engine wrote', async (clip) => {
    const steps = clip.steps.values();
    const model: WordModel<number> = {
      expect: (_token, state) => Promise.resolve(state === null ? 0 : state + 1),
      score(place, after) {
        const step = steps.next().value;
        // Asked anything the model wasn't: it went another way.
        expect({ place, after }).toEqual({ place: step?.place, after: step?.after });
        const scores = new Float32Array(recorded.blank + 1 + step!.jumps.length).fill(-1000);
        for (const [token, score] of step!.top) scores[token!] = score!;
        scores.set(step!.jumps, recorded.blank + 1);
        return Promise.resolve(scores);
      },
    };
    const said = await findTokens(model, clip.places, recorded.blank);
    expect(steps.next().done).toBe(true);
    const bits = clip.tokens as unknown as Record<string, string>;
    expect(said.map((token) => bits[token]).join('').replaceAll('▁', ' ').trim()).toBe(clip.native);
  });

  it('one of them stays at a place for a second token, as fast speech does', () => {
    const stays = recorded.clips.map(({ steps }) => steps.filter((step, i) => step.place === steps[i - 1]?.place).length);
    expect(stays[0]).toBe(0);
    expect(stays[1]).toBeGreaterThan(1);
  });
});

/** A model that says `[token, jump]` in turn, then nothing. Blank is 3. Keeps where it was asked, and after what. */
function scripted(answers: [number, number][]) {
  const asked: { place: number; after: string }[] = [];
  const model: WordModel<string> = {
    expect: (token, state) => Promise.resolve(`${state ?? ''}${token}`),
    score(place, after) {
      asked.push({ place, after });
      const [token, jump] = answers[asked.length - 1] ?? [3, 1];
      return Promise.resolve([0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i === token || i === 4 + jump ? 1 : 0)));
    },
  };
  return { model, asked };
}

describe('finding words', () => {
  it('jumps as far as it says, and expects the next bit after each it took', async () => {
    const { model, asked } = scripted([[0, 2], [3, 3], [1, 1]]);
    expect(await findTokens(model, 7, 3)).toEqual([0, 1]);
    // Blank isn't said, so what's expected stays the same over it.
    expect(asked).toEqual([{ place: 0, after: '3' }, { place: 2, after: '30' }, { place: 5, after: '30' }, { place: 6, after: '301' }]);
  });

  it('takes several at one place, when it says to stay', async () => {
    const { model, asked } = scripted([[0, 0], [1, 0], [2, 1]]);
    expect(await findTokens(model, 2, 3)).toEqual([0, 1, 2]);
    expect(asked.map((a) => a.place)).toEqual([0, 0, 0, 1]);
  });

  it('moves on when it says nothing and to stay, and after ten at one place', async () => {
    const still = scripted([[3, 0], [3, 0]]);
    expect(await findTokens(still.model, 2, 3)).toEqual([]);
    expect(still.asked.map((a) => a.place)).toEqual([0, 1]);

    const stuck = scripted(Array.from({ length: 99 }, () => [1, 0]));
    expect(await findTokens(stuck.model, 3, 3)).toHaveLength(30);
    expect(stuck.asked.filter((a) => a.place === 1)).toHaveLength(10);
  });

  it('takes the first of two that are as likely, as the native engine does', async () => {
    const model: WordModel<null> = { expect: () => Promise.resolve(null), score: () => Promise.resolve([0, 5, 5, 5, 0, 9, 9, 0]) };
    expect(await findTokens(model, 2, 3)).toEqual([1, 1]);
  });

  it('asks nothing about a clip with no places', async () => {
    const { model, asked } = scripted([]);
    expect(await findTokens(model, 0, 3)).toEqual([]);
    expect(asked).toEqual([]);
  });
});
