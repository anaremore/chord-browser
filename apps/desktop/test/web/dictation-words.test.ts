/**
 * The speech model's answers to words (S21). Once with what the real model answered for a public-domain clip, held to the
 * words the native engine wrote for it (fixtures/dictation/words.json), and then each rule by hand.
 */
import { describe, expect, it } from 'vitest';
import { findTokens, readTokens, toText, type WordModel } from '../../src/renderer/dictation-engine/words';
import recorded from '../fixtures/dictation/words.json' with { type: 'json' };

describe('a recorded clip', () => {
  it('gives the words the native engine wrote', async () => {
    const steps = recorded.steps.values();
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
    const said = await findTokens(model, recorded.places, recorded.blank);
    expect(steps.next().done).toBe(true);
    const tokens: string[] = [];
    for (const [token, bit] of Object.entries(recorded.tokens)) tokens[Number(token)] = bit;
    expect(toText(said, tokens)).toBe(recorded.native);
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

describe('tokens as text', () => {
  it('reads the list by its numbers', () => {
    expect(readTokens('<unk> 0\n▁the 2\ns 1\n<blk> 3\n')).toEqual(['<unk>', 's', '▁the', '<blk>']);
  });

  it("joins bits into words, and never writes the model's own marks", () => {
    const tokens = ['<unk>', '▁The', '▁cat', 's', '<|en|>', '<', '>', '.'];
    expect(toText([4, 1, 2, 3, 0, 7], tokens)).toBe('The cats.');
    expect(toText([1, 5, 6, 99], tokens)).toBe('The<>');
    expect(toText([], tokens)).toBe('');
  });
});
