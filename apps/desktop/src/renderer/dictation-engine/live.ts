/**
 * Writing as you talk (S21, #724): the streaming model hears 1.12 s at a time, remembers what came before, and what it has written
 * never changes. Each step of sound main sends is one such step (main/dictation/steps.ts), so nothing waits here for the next.
 *
 * It's a plain transducer: at each place in the sound, the likeliest bit of a word until it says there's none, and then the next place.
 */
import { LIVE_FRAMES, LIVE_SHIFT } from '@chord/core';
import { bands, FRAME_AFTER, FRAME_BEFORE, HOP } from './features';

/** One step of sound as main sends it: `samples`, and what came just `before`, for an engine that hasn't heard it. */
export interface Step {
  session: number;
  piece: number;
  samples: Int16Array;
  before: Int16Array;
}

/** The encoder's answer: `places` places in the sound, and what it remembers. */
interface Places<Memory> {
  places: number;
  memory: Memory;
}

export interface LiveModel<Memory, State> {
  /** `data`: LIVE_FRAMES frames, [MELS, LIVE_FRAMES]. Null memory: nothing's been heard yet. */
  hear(data: Float32Array, memory: Memory | null): Promise<Places<Memory>>;
  /** What it expects after `token`. Null state: nothing's been said yet. */
  expect(token: number, state: State | null): Promise<State>;
  /** Scores at one of the places just heard, one for each token, the last being `blank`. */
  score(place: number, expected: State): Promise<ArrayLike<number>>;
  /** What was just heard goes. */
  forget(): void;
}

/** The most bits of words at one place, so a model that won't move on ends. NeMo's own number. */
const MAX_HERE = 10;

/** What's been heard of one dictation. */
interface Ear<Memory, State> {
  session: number;
  piece: number;
  /** The sound the next step needs, and where the first frame's middle is in it. */
  sound: Int16Array;
  at: number;
  memory: Memory | null;
  expected: State;
}

/** Writes steps down, in order. One that isn't the next of what it has heard starts over, with what came before it. */
export function writer<Memory, State>(model: LiveModel<Memory, State>, blank: number): { write(step: Step): Promise<number[]>; forget(): void } {
  let ear: Ear<Memory, State> | null = null;

  async function listen(to: Ear<Memory, State>, samples: Int16Array): Promise<number[]> {
    const sound = new Int16Array(to.sound.length + samples.length);
    sound.set(to.sound);
    sound.set(samples, to.sound.length);
    const said: number[] = [];
    let { at } = to;
    for (; at + (LIVE_FRAMES - 1) * HOP + FRAME_AFTER <= sound.length; at += LIVE_SHIFT * HOP) {
      const { places, memory } = await model.hear(bands(sound, LIVE_FRAMES, at), to.memory);
      to.memory = memory;
      for (let place = 0; place < places; place++) {
        for (let here = 0; here < MAX_HERE; here++) {
          const scores = await model.score(place, to.expected);
          let token = 0;
          for (let i = 1; i <= blank; i++) if (scores[i]! > scores[token]!) token = i;
          if (token === blank) break;
          said.push(token);
          to.expected = await model.expect(token, to.expected);
        }
      }
    }
    const from = Math.max(0, at - FRAME_BEFORE);
    to.sound = sound.slice(from);
    to.at = at - from;
    return said;
  }

  const write = async ({ session, piece, samples, before }: Step): Promise<number[]> => {
    let now = ear;
    // Until it's through: one that failed has heard nobody knows what.
    ear = null;
    if (!now || now.session !== session || now.piece !== piece - 1) {
      now = { session, piece, sound: new Int16Array(), at: 0, memory: null, expected: await model.expect(blank, null) };
      // Their words are in the box already.
      if (before.length > 0) await listen(now, before);
    }
    now.piece = piece;
    const said = await listen(now, samples);
    ear = now;
    return said;
  };
  // What you said isn't kept for when you talk again.
  const forget = () => {
    ear = null;
    model.forget();
  };
  return { write, forget };
}

