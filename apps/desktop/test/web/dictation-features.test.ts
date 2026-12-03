/** Sound to the speech model's features (S21), held to numbers made with librosa (fixtures/dictation/features.py). */
import { DICTATION_RATE } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { features, MELS } from '../../src/renderer/dictation-engine/features';
import reference from '../fixtures/dictation/features.json' with { type: 'json' };

/** The same clip as features.py makes: a rising tone and hiss, with quiet parts. */
function clip(): Int16Array {
  let seed = 11;
  return Int16Array.from({ length: DICTATION_RATE + 77 }, (_, i) => {
    seed = (seed * 16807) % 2147483647;
    const t = i / DICTATION_RATE;
    const sweep = Math.sin(2 * Math.PI * (120 * t + 1800 * t * t));
    return Math.floor((t % 0.5 < 0.3 ? 1 : 0.01) * (9000 * sweep + 4000 * ((seed / 2147483647) * 2 - 1)));
  });
}

describe('speech features', () => {
  it("are librosa's, in every band", () => {
    const made = features(clip())!;
    expect({ frames: made.frames, used: made.used }).toEqual({ frames: reference.frames, used: reference.used });
    expect(made.data).toHaveLength(MELS * made.frames);
    let furthest = 0;
    for (const [t, bands] of Object.entries(reference.at)) {
      expect(bands).toHaveLength(MELS);
      bands.forEach((value, band) => (furthest = Math.max(furthest, Math.abs(made.data[band * made.frames + Number(t)]! - value))));
    }
    expect(furthest).toBeLessThan(0.001);
  });

  it('are numbers for silence, and none for a clip too short for a word', () => {
    expect(features(new Int16Array(8000))!.data.every((value) => value === 0)).toBe(true);
    for (const length of [0, 1, 160, 319]) expect(features(new Int16Array(length)), String(length)).toBeNull();
    expect(features(new Int16Array(320))).toMatchObject({ frames: 3, used: 2 });
  });
});
