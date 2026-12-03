/**
 * Words as you talk (S21, #724; main/dictation/session.ts) in hundreds of random orders (sim-kit.ts): steps that are answered late, out of
 * order, not at all or after their try was given up, a box that isn't there, and everything you do meanwhile. What else holds of a
 * dictation is dictation-session.sim.test.ts's.
 *
 * What must hold: a step's words are put once, in order, none before the ones that come before them, in the window and chat they were said
 * in, while it's shown there; never for a step with no speech in it or in the nine before; cancelled while it goes on, what came is taken
 * out again, and never otherwise; and when it ends by itself, all of them are in the box.
 */
import { DICTATION_RATE, type DictationSign } from '@chord/core';
import { describe, it, vi } from 'vitest';
import { EngineError, type EnginePiece, type Written } from '../../src/main/dictation/engine';
import { Dictation, KEPT_MS, LAST_MS, type DictationPlace, type Heard } from '../../src/main/dictation/session';
import { LEAD, STEP, stepEnd } from '../../src/main/dictation/steps';
import { forSeeds, invariant, type Sim } from './sim-kit';

interface Talk {
  place: DictationPlace;
  heard: Heard;
  closed: boolean;
  sent: number;
  /** What each step says and whether there's speech in it: the same however often it's written down. */
  steps: Map<number, Written>;
  /** In the box, by step. */
  box: number[];
  ended: 'taken back' | null;
}

async function run(sim: Sim): Promise<void> {
  const { rng, log } = sim;
  const talks: Talk[] = [];
  const answers: { says(): void; fails(): void }[] = [];
  const signs = new Map<string, DictationSign>();
  const is = (window: string) => signs.get(window)?.is ?? 'off';
  const speaks = rng.pick([0.1, 0.6, 1]);
  const throws = rng.chance(0.5) ? 0 : 0.1;
  let wrong: string | null = null;
  const check = (ok: boolean, what: string) => {
    if (!ok) wrong ??= what;
  };
  let cancelling: string | null = null;
  let starting: DictationPlace | null = null;
  /** Whether the words of a step go in the box: main's rule, said again here. */
  const counts = (talk: Talk, n: number) => Array.from({ length: 10 }, (_, i) => talk.steps.get(n - i)).some((step) => step?.speech);

  const dictation = Dictation.make(
    {
      may: () => true,
      capture: (heard) => {
        const talk: Talk = { place: starting!, heard, closed: false, sent: 0, steps: new Map(), box: [], ended: null };
        talks.push(talk);
        return { finish: () => undefined, close: () => void (talk.closed = true) };
      },
      writer: () => {
        const which = talks.length;
        const gone = new Set<number>();
        return {
          takes: 'steps',
          warm: () => undefined,
          finish: () => undefined,
          cancel: (session) => void gone.add(session),
          write: ({ session, piece, samples, before }: EnginePiece) => {
            const talk = talks[which]!;
            check(samples.length === (piece === 0 ? stepEnd(0) + LEAD : STEP), 'a step is a whole step');
            check(before!.length === (piece === 0 ? 0 : Math.min(5 * STEP + (stepEnd(0) + LEAD - STEP), stepEnd(piece - 1) + LEAD)), `what came before step ${piece}: ${before!.length}`);
            // Each sample says where it was said.
            const at = samples.findIndex((value) => value !== 0);
            if (at >= 0) check(samples[at] === (((piece === 0 ? at - LEAD : stepEnd(piece - 1) + at) % 30_000) + 1), `the sound of step ${piece}`);
            if (!talk.steps.has(piece)) talk.steps.set(piece, { text: rng.chance(0.7) ? ` ${which}.${piece}` : '', speech: rng.chance(speaks) });
            return new Promise<Written>((done, fail) => {
              const { text, speech } = talk.steps.get(piece)!;
              answers.push({ says: () => done({ text: gone.has(session) && text ? ' late' : text, speech }), fails: () => fail(new EngineError('crashed')) });
            });
          },
        };
      },
      show: (place, sign) => void (sign.is === 'off' ? signs.delete(place.window) : signs.set(place.window, sign)),
      put: (place, text, how) => {
        if (rng.chance(throws)) throw new Error('no box');
        log(`  ${how}: ${text}`);
        const talk = talks.at(-1)!;
        check(place.window === talk.place.window && place.chat === talk.place.chat, 'in the box it was said in');
        if (is(place.window) === 'failed') return check(how === (talk.box.length > 0 ? 'more' : 'all'), 'what was left is put after the rest');
        check(['listening', 'working'].includes(is(place.window)), `put while it’s ${is(place.window)}`);
        check(how === 'more', 'step by step');
        for (const word of text.trim().split(' ')) {
          const [who, n] = word.split('.').map(Number) as [number, number];
          check(who === talks.length - 1, `another’s words: ${word}`);
          check(n > (talk.box.at(-1) ?? -1), `${n} once, and in order`);
          check(counts(talk, n), `${n} has no speech near it`);
          for (let before = (talk.box.at(-1) ?? -1) + 1; before < n; before++) check(!talk.steps.get(before)!.text || !counts(talk, before), `${before} was left out before ${n}`);
          talk.box.push(n);
        }
      },
      takeBack: (place) => {
        const talk = talks.at(-1)!;
        check(cancelling === place.window && talk.box.length > 0 && talk.ended === null, 'taken out only when you cancel, and once');
        talk.ended = 'taken back';
      },
    },
    { packaged: false },
  )!;

  const windows = ['w1', 'w2'];
  const window = () => rng.pick(windows);
  const start = () => {
    starting = { window: window(), chat: rng.pick(['c1', 'c2']) };
    dictation.start(starting);
  };
  const talk = (tenths: number) => {
    for (; tenths > 0; tenths--) {
      const now = talks.at(-1);
      if (!now || now.closed) return;
      const { sent } = now;
      now.sent += DICTATION_RATE / 10;
      now.heard.samples(Int16Array.from({ length: DICTATION_RATE / 10 }, (_, i) => ((sent + i) % 30_000) + 1));
    }
  };
  const cancel = (w: string) => {
    const now = talks.at(-1);
    const going = now && now.place.window === w && ['listening', 'working'].includes(is(w)) && now.box.length > 0;
    cancelling = w;
    dictation.cancel(w);
    cancelling = null;
    if (going) check(now.ended === 'taken back', 'what came was left there');
  };
  const steps: [string, () => void][] = [
    ['start', start],
    ['start', start],
    ['sound', () => talk(rng.int(30))],
    ['sound', () => talk(rng.int(30))],
    ['sound', () => talk(rng.int(150))],
    ['written down', () => answers.shift()?.says()],
    ['written down', () => answers.shift()?.says()],
    ['written down', () => answers.splice(rng.int(answers.length || 1), 1)[0]?.says()],
    ['all of it is written down', () => answers.splice(0).forEach((answer) => answer.says())],
    ['not written down', () => void (rng.chance(0.5) && answers.splice(rng.int(answers.length || 1), 1)[0]?.fails())],
    ['done', () => dictation.done(window())],
    ['the last of it is in', () => talks.at(-1)?.heard.finished()],
    ['Esc', () => void (rng.chance(0.5) && cancel(window()))],
    ['another chat', () => void (rng.chance(0.3) && dictation.moved(window(), rng.pick(['c1', 'c2', null])))],
    ['stop everything', () => void (rng.chance(0.2) && dictation.cancelAll())],
    ['again', () => void dictation.again(window())],
    ['time', () => void 0],
  ];
  for (let i = 0; i < 60; i++) {
    const [name, step] = rng.pick(steps);
    log(name);
    step();
    if (name === 'time') await sim.advance(rng.pick([5, 100, LAST_MS, 3000]));
    await sim.advance(0);
    invariant(wrong === null, wrong ?? '');
  }
  log('left alone');
  for (let i = 0; i < 4; i++) {
    for (const answer of answers.splice(0)) answer.says();
    await sim.advance(LAST_MS);
    for (const w of windows) dictation.done(w);
    await sim.advance(LAST_MS);
  }
  invariant(wrong === null, wrong ?? '');
  // Over by itself, or with something left to offer: every word that counts is there.
  const last = talks.at(-1);
  const sign = last && signs.get(last.place.window);
  if (last && last.ended === null && sign?.is === 'failed' && (sign.why === 'part' || sign.why === 'nothing')) {
    for (const [n, { text }] of last.steps) invariant(!text || last.box.includes(n) === counts(last, n), `step ${n} is ${last.box.includes(n) ? '' : 'not '}in the box`);
  }
  await sim.advance(KEPT_MS);
  invariant(signs.size === 0 && vi.getTimerCount() === 0, 'nothing left');
}

describe('words as you talk, in every order', () => {
  it('500 seeds', () => forSeeds(500, run), 60_000);
});
