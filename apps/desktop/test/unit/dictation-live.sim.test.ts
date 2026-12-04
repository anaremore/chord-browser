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
import { CAUGHT_UP_SECONDS, Dictation, KEPT_MS, LAG_SECONDS, LAST_MS, LATE_MS, type DictationPlace, type Heard } from '../../src/main/dictation/session';
import { LEAD, STEP, stepEnd, TAIL } from '../../src/main/dictation/steps';
import { forSeeds, invariant, type Sim } from './sim-kit';

interface Talk {
  place: DictationPlace;
  heard: Heard;
  closed: boolean;
  sent: number;
  /** Steps written down, and how the engine did: three running that took longer than they last, or one three times as long. */
  written: Set<number>;
  behind: number;
  paced: boolean;
  /** What a step may take: one engine is quick for all of them. */
  takes: number[];
  /** Its words were ten seconds behind, and haven't caught up since. */
  late: boolean;
  /** What each step says and whether there's speech in it: the same however often it's written down. */
  steps: Map<number, Written>;
  /** In the box, by step. */
  box: number[];
  ended: 'taken back' | null;
  /** You left its window while the system asked, and aren't back: what it hears is nobody's. */
  alone: boolean;
  /** You've stopped everything or left the chat: what came by then stays. */
  stays: boolean;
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
  /** Something ends it, now: what's over without that has all of its words in the box. */
  let ending = false;
  const end = (what: () => void) => {
    ending = true;
    what();
    ending = false;
  };
  /** How far its words are behind what was said, in seconds. While you're not in its window none of them go in the box. */
  const behind = (talk: Talk) => {
    let done = 0;
    while (!talk.alone && talk.written.has(done)) done++;
    return (talk.sent - done * STEP) / DICTATION_RATE;
  };
  let starting: DictationPlace | null = null;
  /** Whether the words of a step go in the box: main's rule, said again here. */
  const counts = (talk: Talk, n: number) => Array.from({ length: 10 }, (_, i) => talk.steps.get(n - i)).some((step) => step?.speech);

  const dictation = Dictation.make(
    {
      may: () => true,
      capture: (heard) => {
        const talk: Talk = { place: starting!, heard, closed: false, sent: 0, written: new Set(), behind: 0, paced: false, takes: rng.pick([[100], [100, 900], [100, 1500, 5000]]), late: false, steps: new Map(), box: [], ended: null, alone: false, stays: false };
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
            if (!talk.steps.has(piece)) talk.steps.set(piece, { text: rng.chance(0.7) ? ` ${which}.${piece}` : '', speech: rng.chance(speaks), took: rng.pick(talk.takes) });
            return new Promise<Written>((done, fail) => {
              const { text, speech, took } = talk.steps.get(piece)!;
              answers.push({ says: () => {
                if (!gone.has(session)) {
                  talk.written.add(piece);
                  if (piece > 0) talk.behind = took > 1120 ? talk.behind + 1 : 0;
                  talk.paced ||= talk.behind >= 3 || (piece > 0 && took >= 3 * 1120);
                  if (behind(talk) <= CAUGHT_UP_SECONDS) talk.late = false;
                }
                done({ text: gone.has(session) && text ? ' late' : text, speech, took });
              }, fails: () => fail(new EngineError('crashed')) });
            });
          },
        };
      },
      show: (place, sign) => {
        const talk = talks.at(-1);
        if (sign.is === 'off' && !ending && is(place.window) === 'working' && talk) {
          // All of the sound was given, and every step that counts is in the box.
          const given = Math.max(-1, ...talk.steps.keys());
          check(talk.sent === 0 || stepEnd(given) >= talk.sent + TAIL, `over by itself with sound left: ${given}, ${talk.sent}`);
          for (const [n, { text }] of talk.steps) check(!text || talk.box.includes(n) === counts(talk, n), `over by itself, and step ${n} is wrong`);
        }
        // However it ends: what came is as it was said it stays, and otherwise the box is as it was. (After a failure, its line alone goes.)
        if (sign.is === 'off' && talk && ['listening', 'working'].includes(is(place.window)) && talk.box.length > 0) {
          const stays = talk.stays || !ending;
          check((talk.ended === null) === stays, stays ? 'what came was taken out' : 'what came was left there');
        }
        // Too slow: said once its words are far behind, and not once they've caught up, unless it's slow for each of them.
        if (sign.is === 'listening' && talk && sign.seconds > 0) {
          const now = behind(talk);
          if (now >= LAG_SECONDS) talk.late = true;
          if (now <= CAUGHT_UP_SECONDS) talk.late = false;
          if (talk.late) check(!!sign.slow, `${now} s behind, and not a word of it`);
          // (A box that can't take words holds up what follows.)
          else if (throws === 0 && !talk.paced) check(!sign.slow, `${now} s behind, and too slow all the same`);
        }
        if (sign.is === 'off') signs.delete(place.window);
        else signs.set(place.window, sign);
      },
      put: (place, text, how) => {
        if (rng.chance(throws)) throw new Error('no box');
        log(`  ${how}: ${text}`);
        const talk = talks.at(-1)!;
        check(place.window === talk.place.window && place.chat === talk.place.chat, 'in the box it was said in');
        if (is(place.window) === 'failed') return check(how === (talk.box.length > 0 ? 'more' : 'all'), 'what was left is put after the rest');
        check(['listening', 'working'].includes(is(place.window)), `put while it’s ${is(place.window)}`);
        check(how === 'more', 'step by step');
        check(!talk.alone, 'shown, and you aren’t in its window');
        for (const word of text.trim().split(' ')) {
          const [who, n] = word.split('.').map(Number) as [number, number];
          check(who === talks.length - 1, `another’s words: ${word}`);
          check(n > (talk.box.at(-1) ?? -1), `${n} once, and in order`);
          check(counts(talk, n), `${n} has no speech near it`);
          for (let before = (talk.box.at(-1) ?? -1) + 1; before < n; before++) check(!talk.steps.get(before)!.text || !counts(talk, before), `${before} was left out before ${n}`);
          talk.box.push(n);
        }
      },
      tidies: () => true,
      coming: () => false,
      takeBack: (place) => {
        const talk = talks.at(-1)!;
        check(place.window === talk.place.window && talk.box.length > 0 && talk.ended === null, 'taken out there, and once');
        talk.ended = 'taken back';
      },
    },
    { packaged: false },
  )!;

  const windows = ['w1', 'w2'];
  const window = () => rng.pick(windows);
  const start = () => {
    starting = { window: window(), chat: rng.pick(['c1', 'c2']) };
    const place = starting;
    end(() => dictation.start(place));
    // The system's question may take the keyboard.
    if (rng.chance(0.3)) blur(place.window);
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
  /** These keep what came: plan.md, *It ends as before*. */
  const keep = (what: () => void) => {
    const now = talks.at(-1);
    if (now) now.stays = true;
    end(what);
    if (now) now.stays = false;
  };
  const blur = (w: string) => {
    const now = talks.at(-1);
    if (now?.place.window === w && is(w) === 'asking') now.alone = true;
    end(() => dictation.blur(w));
  };
  const focus = (w: string) => {
    const now = talks.at(-1);
    // (What waited comes with it.)
    if (now?.place.window === w) now.alone = false;
    dictation.focus(w);
  };
  let late: number | null = null;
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
    ['a busy computer: you’re done, and the sound comes late, its first too', () => {
      const now = talks.at(-1);
      if (!now || now.closed || is(now.place.window) === 'off') return;
      dictation.done(now.place.window);
      late = rng.int(LAST_MS);
    }],
    ['the last of it is in', () => talks.at(-1)?.heard.finished()],
    ['Esc', () => void (rng.chance(0.5) && end(() => dictation.cancel(window())))],
    ['another chat', () => keep(() => void (rng.chance(0.3) && dictation.moved(window(), rng.pick(['c1', 'c2', null]))))],
    ['stop everything', () => keep(() => void (rng.chance(0.2) && dictation.cancelAll()))],
    ['the computer locks', () => void (rng.chance(0.3) && dictation.lock())],
    ['the computer sleeps', () => void (rng.chance(0.1) && end(() => dictation.sleep()))],
    ['the window loses the keyboard', () => void (rng.chance(0.3) && blur(window()))],
    ['the window has it again', () => focus(window())],
    ['letting go', () => void (rng.chance(0.3) && dictation.letGo(window()))],
    ['the microphone is gone', () => void (rng.chance(0.3) && !talks.at(-1)?.closed && talks.at(-1)?.heard.failed('gone'))],
    ['nonsense', () => void (rng.chance(0.1) && !talks.at(-1)?.closed && talks.at(-1)?.heard.samples('x'))],
    ['again', () => void dictation.again(window())],
    ['time', () => void 0],
  ];
  for (let i = 0; i < 60; i++) {
    const [name, step] = rng.pick(steps);
    log(name);
    step();
    if (late !== null) {
      await sim.advance(late);
      talk(rng.int(20));
      talks.at(-1)?.heard.finished();
      late = null;
    }
    if (name === 'time') await sim.advance(rng.pick([5, 100, LAST_MS, 3000]));
    await sim.advance(0);
    invariant(wrong === null, wrong ?? '');
  }
  log('left alone');
  for (let i = 0; i < 4; i++) {
    for (const answer of answers.splice(0)) answer.says();
    await sim.advance(LAST_MS + LATE_MS);
    for (const w of windows) dictation.done(w);
    await sim.advance(LAST_MS + LATE_MS);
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
