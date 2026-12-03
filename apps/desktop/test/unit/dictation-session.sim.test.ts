/**
 * One dictation in main (S21, main/dictation/session.ts) in hundreds of random orders (sim-kit.ts): two windows, a microphone that
 * starts late, says no, is unplugged or sends nonsense, a writer that's slow, fails or answers late, and everything you, the system
 * and the windows do meanwhile.
 *
 * What must hold after every step: one microphone open at most, only while a window shows it, and none the sign didn't come before;
 * audio held only while it's shown or kept for Try again, for two minutes at most; words put once, whole and in order, in the
 * window and chat they were said in, and only once that microphone is closed; and, left alone, nothing left at all.
 */
import { DICTATION_MAX_SECONDS, DICTATION_RATE } from '@chord/core';
import { describe, it, vi } from 'vitest';
import { HeldAudio } from '../../src/main/dictation/audio';
import { EngineError, type EnginePiece } from '../../src/main/dictation/engine';
import { Dictation, KEPT_MS, LAST_MS, type DictationPlace, type DictationSign, type Heard } from '../../src/main/dictation/session';
import { forSeeds, invariant, type Sim } from './sim-kit';

interface Microphone {
  heard: Heard;
  place: DictationPlace;
  finishing: boolean;
  closed: boolean;
  /** Samples it sent that counted: each has the microphone's number as its value, so words can be traced to them. */
  sent: number;
}

async function run(sim: Sim): Promise<void> {
  const { rng, log } = sim;
  const audios = new Set<HeldAudio>();
  const append = HeldAudio.prototype.append;
  const spy = vi.spyOn(HeldAudio.prototype, 'append').mockImplementation(function (this: HeldAudio, message) {
    audios.add(this);
    return append.call(this, message);
  });
  const signs = new Map<string, { sign: DictationSign; since: number }>();
  const sign = (window: string) => signs.get(window)?.sign.is ?? 'off';
  const microphones: Microphone[] = [];
  const answers: { says(): void; fails(): void; session: number }[] = [];
  const put: string[] = [];
  let starting: DictationPlace | null = null;
  let quit = false;
  const pieces = rng.chance(0.7);
  const windows = ['w1', 'w2'];
  const open = () => microphones.filter((m) => !m.closed);

  const dictation = new Dictation({
    may: () => rng.chance(0.95),
    capture: (heard) => {
      const place = starting!;
      invariant(sign(place.window) === 'asking', 'the sign before the microphone');
      invariant(open().length === 0, 'one microphone at a time');
      if (rng.chance(0.05)) throw new Error('no view');
      const microphone: Microphone = { heard, place, finishing: false, closed: false, sent: 0 };
      microphones.push(microphone);
      if (rng.chance(0.05)) heard.failed('refused');
      return {
        finish: () => void (microphone.finishing = true),
        close: () => {
          invariant(!microphone.closed, 'closed once');
          microphone.closed = true;
        },
      };
    },
    writer: () => ({
      pieces,
      warm: () => undefined,
      finish: () => undefined,
      cancel: () => undefined,
      // Each piece's words say whose it is, which piece, and how long.
      write: ({ session, piece, samples }: EnginePiece) =>
        new Promise<string>((says, fail) => {
          invariant(samples.length > 0, 'a piece has sound in it');
          answers.push({ session, says: () => says(`${samples[0]}:${piece}:${samples.length}`), fails: () => fail(new EngineError(rng.pick(['crashed', 'slow', 'memory', 'cant'] as const))) });
        }),
    }),
    show: (place, next) => {
      log(`  ${place.window} ${next.is}`);
      if (next.is === 'busy') return invariant(windows.some((w) => w !== place.window && ['asking', 'listening', 'working'].includes(sign(w))), 'busy only while another window is');
      signs.set(place.window, { sign: next, since: Date.now() });
    },
    put: (place, text) => {
      log(`  words in ${place.window} ${place.chat}: ${text}`);
      const parts = text.split(' ').map((part) => part.split(':').map(Number) as [number, number, number]);
      const from = microphones[parts[0]![0] - 1000]!;
      invariant(parts.every(([who], i) => who === parts[0]![0] && parts[i]![1] === i), 'one dictation’s pieces, each once and in order');
      invariant(from.place === place, 'in the box it was said in');
      invariant(from.closed, 'its microphone is closed');
      invariant(parts.reduce((sum, [, , length]) => sum + length, 0) === from.sent, `all of what was heard: ${from.sent}`);
      invariant(!put.includes(String(parts[0]![0])), 'put once');
      invariant(sign(place.window) === 'working', 'the window was shown it');
      put.push(String(parts[0]![0]));
    },
  });

  const window = () => rng.pick(windows);
  const start = () => {
    starting = { window: window(), chat: rng.pick(['c1', 'c2']) };
    const started = dictation.start(starting);
    if (quit) invariant(!started, 'none once Chord quits');
  };
  const talk = () => {
    const at = microphones.length - 1;
    const microphone = microphones[at];
    if (!microphone) return;
    // As main has it: what comes once it's closed doesn't count, and no more than two minutes do.
    const message = new Int16Array(rng.pick([160, 1600, DICTATION_RATE])).fill(1000 + at);
    if (!microphone.closed) microphone.sent = Math.min(microphone.sent + message.length, DICTATION_MAX_SECONDS * DICTATION_RATE);
    microphone.heard.samples(message);
  };
  const latest = () => microphones.at(-1);
  const steps: [string, () => void | Promise<void>][] = [
    ['start', start],
    ['start', start],
    ['the microphone opens', () => latest()?.heard.started()],
    ['the microphone opens', () => latest()?.heard.started()],
    ['sound', talk],
    ['sound', talk],
    ['a lot of sound', () => { for (let i = rng.int(40); i > 0; i--) talk(); }],
    ['nonsense', () => void (rng.chance(0.3) && latest()?.heard.samples(rng.pick([null, 'x', new Int16Array(0), new Int16Array(DICTATION_RATE + 1), new Uint8Array(2)])))],
    ['the last samples are in', () => void (latest()?.finishing && latest()!.heard.finished())],
    ['the microphone fails', () => void (rng.chance(0.4) && latest()?.heard.failed(rng.pick(['refused', 'missing', 'gone'] as const)))],
    ['an old microphone speaks', () => { const m = microphones.length ? rng.pick(microphones) : null; if (m?.closed) rng.pick([() => m.heard.started(), () => m.heard.samples(new Int16Array(160).fill(1)), () => m.heard.finished(), () => m.heard.failed('gone')])(); }],
    ['written down', () => answers.splice(rng.int(answers.length || 1), 1)[0]?.says()],
    ['written down', () => answers.splice(rng.int(answers.length || 1), 1)[0]?.says()],
    ['not written down', () => void (rng.chance(0.5) && answers.splice(rng.int(answers.length || 1), 1)[0]?.fails())],
    ['done', () => dictation.done(window())],
    ['done', () => dictation.done(window())],
    ['blur', () => dictation.blur(window())],
    ['Esc', () => void (rng.chance(0.5) && dictation.cancel(window()))],
    ['stop everything', () => void (rng.chance(0.2) && dictation.cancelAll())],
    ['the computer locks', () => void (rng.chance(0.3) && dictation.halt())],
    ['again', () => void dictation.again(window())],
    ['again', () => void dictation.again(window())],
    ['quit', () => void (rng.chance(0.03) && ((quit = true), dictation.quit()))],
    ['time', () => sim.advance(rng.pick([5, 100, LAST_MS, 5_000, KEPT_MS, DICTATION_MAX_SECONDS * 1000]))],
  ];

  const holds = () => {
    const shown = windows.filter((w) => sign(w) !== 'off');
    invariant(shown.length <= 1, `one window has it: ${shown.join()}`);
    const [at] = shown;
    const is = at ? sign(at) : 'off';
    invariant(open().length <= 1, 'one microphone at a time');
    for (const microphone of open()) {
      invariant(microphone.place.window === at, 'a microphone is open only where it’s shown');
      invariant(is === 'asking' || is === 'listening' || (is === 'working' && Date.now() - signs.get(at!)!.since < LAST_MS), `a microphone is open while it’s ${is}`);
    }
    if (is === 'listening' || is === 'asking') invariant(open().length === 1, `shown as ${is}, with no microphone`);
    const held = [...audios].filter((audio) => audio.length > 0);
    invariant(held.length <= 1, 'one dictation’s audio');
    const now = at ? signs.get(at)! : null;
    const failed = now?.sign.is === 'failed' ? now.sign : null;
    if (held.length > 0) invariant(is === 'listening' || is === 'working' || (failed?.kept ?? false), `audio held while it’s ${is}`);
    if (failed) invariant(Date.now() - now!.since < KEPT_MS && failed.kept === (held.length > 0), 'kept for two minutes at most, and only when it says so');
    invariant(dictation.busy === (is === 'asking' || is === 'listening' || is === 'working'), 'busy is what’s shown');
    if (quit) invariant(is === 'off' && held.length === 0, 'nothing once Chord quits');
  };
  try {
    for (let i = 0; i < 60; i++) {
      const [name, step] = rng.pick(steps);
      log(name);
      await step();
      await sim.advance(0);
      holds();
    }
    log('left alone: what’s written down now is, and then nothing more comes');
    for (const answer of answers.splice(0)) answer.says();
    await sim.advance(DICTATION_MAX_SECONDS * 1000 + LAST_MS);
    holds();
    for (const answer of answers.splice(0)) answer.says();
    await sim.advance(KEPT_MS);
    holds();
    // Only the system's own question can wait for longer.
    if (sign('w1') !== 'asking' && sign('w2') !== 'asking') {
      invariant(open().length === 0 && [...audios].every((audio) => audio.length === 0), 'nothing left');
      invariant(vi.getTimerCount() === 0, 'no timer left');
    }
  } finally {
    spy.mockRestore();
  }
}

describe('a dictation, in every order', () => {
  it('500 seeds', () => forSeeds(500, run), 30_000);
});
