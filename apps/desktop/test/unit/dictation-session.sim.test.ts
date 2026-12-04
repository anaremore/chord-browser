/**
 * One dictation in main (S21, main/dictation/session.ts) in hundreds of random orders (sim-kit.ts): two windows, a microphone that
 * starts late, says no, is unplugged, goes quiet or sends nonsense, a writer that's slow, fails or answers late, everything you, the system
 * and the windows do meanwhile, and a box, a writer and a microphone that throw.
 *
 * What must hold after every step: one microphone open at most, only while a window shows it, and none the sign didn't come before;
 * audio held only while it's shown or kept for Try again, and words that were left out with none, for two minutes at most; words put once, every sample of them and in order, in the
 * window and chat they were said in, and only once that microphone is closed, with no answer to a try that was given up; and, left alone, nothing left at all.
 */
import { DICTATION_MAX_SECONDS, DICTATION_RATE, type DictationSign } from '@chord/core';
import { describe, it, vi } from 'vitest';
import { HeldAudio } from '../../src/main/dictation/audio';
import { EngineError, type EnginePiece, type Written } from '../../src/main/dictation/engine';
import { ASK_MS, Dictation, FOCUS_MS, KEPT_MS, LAST_MS, LATE_MS, STALL_MS, TAIL_MS, type DictationPlace, type Heard } from '../../src/main/dictation/session';
import { forSeeds, invariant, type Sim } from './sim-kit';

interface Microphone {
  heard: Heard;
  place: DictationPlace;
  finishing: boolean;
  closed: boolean;
  /** When its first sound was, as near as main can tell; and till when it counts. */
  began: number;
  until: number;
  /** Samples it sent that counted. */
  sent: number;
  /** The tenths of a second of those with no sound at all, as numbers of blocks of 160. */
  silent: Set<number>;
  /** Blocks in pieces with no speech in them, and blocks whose words are in the box. */
  left: Set<number>;
  put: Set<number>;
  /** What was written for each piece, in the last try. */
  written: Map<number, Written>;
}

/** The first block's number, so no block of sound is quiet. */
const FIRST = 1000;

/** The first and last block of 160 samples in a piece. A quiet one takes its number from its neighbors. */
function blocks(samples: Int16Array, microphone: Microphone): string {
  const at = samples.findIndex((value) => value !== 0);
  const first = samples[at]! - FIRST - Math.floor(at / 160);
  const last = first + samples.length / 160 - 1;
  for (let i = 0; i < samples.length; i += 160) {
    const right = samples[i] === 0 ? microphone.silent.has(first + i / 160) : samples[i] === FIRST + first + i / 160;
    if (!right || samples[i] !== samples[i + 159]) return `-1:-1`;
  }
  return `${first}:${last}`;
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
  /** The numbers of tries that were cancelled: what they say is nobody's. */
  const cancelled = new Set<number>();
  /** How often something outside throws in this world. */
  const throws = rng.chance(0.5) ? 0 : 0.04;
  const outside = (what: string) => {
    if (!rng.chance(throws)) return;
    log(`  ${what} throws`);
    throw new Error(what);
  };
  /** Something wrong seen inside a call that the session catches: raised by `holds`. */
  let wrong: string | null = null;
  const check = (ok: boolean, what: string) => {
    if (!ok) wrong ??= what;
  };
  /** The words for pieces with no speech in them, as they'd be offered. */
  const leftWords = (microphone: Microphone) =>
    [...microphone.written]
      .filter(([, { text, speech }]) => text && !speech)
      .sort(([a], [b]) => a - b)
      .map(([, { text }]) => text)
      .join(' ');
  /** Words are in the box, and these are to be offered next. */
  let owed: string | null = null;
  let starting: DictationPlace | null = null;
  let quit = false;
  const pieces = rng.chance(0.7);
  const windows = ['w1', 'w2'];
  const open = () => microphones.filter((m) => !m.closed);

  const dictation = Dictation.make({
    may: () => rng.chance(0.95),
    capture: (heard) => {
      const place = starting!;
      invariant(sign(place.window) === 'asking', 'the sign before the microphone');
      invariant(open().length === 0, 'one microphone at a time');
      if (rng.chance(0.05)) throw new Error('no view');
      const microphone: Microphone = { heard, place, finishing: false, closed: false, began: Infinity, until: Infinity, sent: 0, silent: new Set(), left: new Set(), put: new Set(), written: new Map() };
      microphones.push(microphone);
      if (rng.chance(0.05)) heard.failed('refused');
      return {
        finish: () => {
          microphone.finishing = true;
          microphone.until = Date.now() + TAIL_MS;
          outside('the microphone’s finish');
        },
        close: () => {
          if (microphone.closed) wrong = 'closed twice';
          microphone.closed = true;
          outside('the microphone’s close');
        },
      };
    },
    writer: () => {
      const which = microphones.length;
      return {
        takes: pieces ? 'pieces' : 'all',
        warm: () => outside('warm'),
        finish: () => outside('finish'),
        cancel: (session) => {
          cancelled.add(session);
          outside('cancel');
        },
        // Each piece's words say whose it is, whether its try was given up by then, which piece, and the first and last block of sound in it.
        write: ({ session, piece, samples }: EnginePiece) => {
          outside('write');
          const said = blocks(samples, microphones[which]!);
          const [first, last] = said.split(':').map(Number) as [number, number];
          // Whether there's speech in it, and words for it all the same.
          const speech = rng.chance(0.7);
          const words = speech || rng.chance(0.6);
          for (let block = first; block <= last; block++) microphones[which]!.left[speech ? 'delete' : 'add'](block);
          return new Promise<Written>((done, fail) => {
            const says = (text: string) => {
              const written = { text: words ? text : '', speech, took: 100 };
              if (!cancelled.has(session)) microphones[which]!.written.set(piece, written);
              done(written);
            };
            answers.push({ session, says: () => says(`${which}:${cancelled.has(session) ? 1 : 0}:${piece}:${said}`), fails: () => fail(new EngineError(rng.pick(['crashed', 'slow', 'memory', 'cant'] as const))) });
          });
        },
      };
    },
    show: (place, next) => {
      log(`  ${place.window} ${next.is}`);
      if (owed !== null) check(next.is === 'failed' && next.why === 'part' && next.left === owed, `words with no speech behind them are offered: ${owed}`);
      owed = null;
      if (next.is === 'failed') check(next.left === (next.why === 'nothing' || next.why === 'part' ? leftWords(microphones.at(-1)!) : ''), `all that’s left is offered, and only then: ${next.why} ${next.left}`);
      if (next.is === 'off') signs.delete(place.window);
      // One that can't be shown ends it: it's shown as nothing, as its window is gone.
      try {
        outside('show');
      } catch (error) {
        signs.delete(place.window);
        throw error;
      }
      if (next.is === 'listening' && sign(place.window) !== 'listening') openedAt = soundAt = Date.now();
      if (next.is !== 'off') signs.set(place.window, { sign: next, since: Date.now() });
    },
    put: (place, text) => {
      log(`  words in ${place.window} ${place.chat}: ${text}`);
      outside('put');
      const parts = text.split(' ').map((part) => part.split(':').map(Number) as [number, number, number, number, number]);
      const from = microphones[parts[0]![0]]!;
      check(parts.every(([who]) => who === parts[0]![0]), 'one dictation’s pieces');
      check(parts.every(([, late]) => late === 0), 'nothing said after its try was given up');
      check(from.place.window === place.window && from.place.chat === place.chat, 'in the box it was said in');
      check(from.closed, 'its microphone is closed');
      const offered = sign(place.window) === 'failed';
      check(offered || sign(place.window) === 'working', 'the window was shown it');
      // Every block with sound in it, each once and in order.
      const said = parts.flatMap(([, , , first, last]) => Array.from({ length: last - first + 1 }, (_, i) => first + i));
      check(said.every((block, i) => i === 0 || block > said[i - 1]!), 'in order, and each once');
      const there = new Set(said);
      // Without speech in them they're put only once you've asked, and then nothing else is.
      check(said.every((block) => from.left.has(block) === offered), 'what has no speech in it is only offered');
      check(said.every((block) => !from.put.has(block)), 'each in the box once');
      for (const block of said) from.put.add(block);
      if (!offered) owed = leftWords(from) || null;
      for (let block = 0; block < from.sent / 160; block++) check(there.has(block) || from.put.has(block) || from.left.has(block) || from.silent.has(block), `block ${block} of ${from.sent / 160} was heard, and isn’t in the words`);
    },
    tidies: () => true,
    coming: () => false,
    takeBack: () => check(false, 'words taken back that never were in the box'),
  }, { packaged: false })!;

  const heldNow = () => [...audios].reduce((sum, audio) => sum + audio.length, 0);
  let quiet = false;
  /** Windows without the keyboard, since when. A start gives its window it. */
  const blurred = new Map<string, number>();
  const window = () => rng.pick(windows);
  const start = () => {
    starting = { window: window(), chat: rng.pick(['c1', 'c2']) };
    const before = JSON.stringify([...signs]);
    const held = heldNow();
    const was = dictation.busy;
    const started = dictation.start(starting);
    if (started === 'started') blurred.delete(starting.window);
    if (was) {
      invariant(started === (windows.find((w) => ['asking', 'listening', 'working'].includes(sign(w))) === starting.window ? 'no' : 'busy') || started === 'no', 'none while another is going');
      invariant(JSON.stringify([...signs]) === before && heldNow() === held && open().length <= 1, 'a start that’s refused changes nothing');
    }
    if (quit) invariant(started === 'no', 'none once Chord quits');
  };
  const talk = () => {
    const at = microphones.length - 1;
    const microphone = microphones[at];
    if (!microphone) return;
    // As main has it: what comes once it's closed doesn't count, and no more than two minutes do. Each block of 160 is its own number, or silent.
    const message = new Int16Array(rng.pick([160, 1600, DICTATION_RATE]));
    // Nor what was said after you were done.
    const counts = !microphone.closed && microphone.began + (microphone.sent / DICTATION_RATE) * 1000 <= microphone.until;
    if (rng.chance(0.03)) quiet = !quiet;
    for (let i = 0; i < message.length / 160; i++) {
      const block = microphone.sent / 160 + i;
      if (!quiet) message.fill(FIRST + block, i * 160, (i + 1) * 160);
      else if (counts) microphone.silent.add(block);
    }
    if (counts) microphone.sent = Math.min(microphone.sent + message.length, DICTATION_MAX_SECONDS * DICTATION_RATE);
    if (counts) microphone.began = Math.min(microphone.began, Date.now() - (microphone.sent / DICTATION_RATE) * 1000);
    if (counts) soundAt = Date.now();
    microphone.heard.samples(message);
  };
  /** When the box was first shown as listening, and when sound last came. */
  let openedAt = 0;
  let soundAt = 0;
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
    ['the last samples come late', async () => {
      if (!latest()?.finishing) return;
      await sim.advance(rng.int(LAST_MS + LATE_MS + 100));
      for (let i = rng.int(20); i >= 0; i--) talk();
      latest()!.heard.finished();
    }],
    ['the last samples are in', () => void (latest()?.finishing && latest()!.heard.finished())],
    ['the microphone fails', () => void (rng.chance(0.4) && latest()?.heard.failed(rng.pick(['refused', 'missing', 'gone'] as const)))],
    ['an old microphone speaks', () => { const m = microphones.length ? rng.pick(microphones) : null; if (m?.closed) rng.pick([() => m.heard.started(), () => m.heard.samples(new Int16Array(160).fill(1)), () => m.heard.finished(), () => m.heard.failed('gone')])(); }],
    ['written down', () => answers.splice(rng.int(answers.length || 1), 1)[0]?.says()],
    ['written down', () => answers.splice(rng.int(answers.length || 1), 1)[0]?.says()],
    ['not written down', () => void (rng.chance(0.5) && answers.splice(rng.int(answers.length || 1), 1)[0]?.fails())],
    ['done', () => dictation.done(window())],
    ['done', () => dictation.done(window())],
    ['letting go', () => dictation.letGo(window())],
    ['the window loses the keyboard', () => { const w = window(); blurred.set(w, Date.now()); dictation.blur(w); }],
    ['the window loses the keyboard', () => { const w = window(); blurred.set(w, Date.now()); dictation.blur(w); }],
    ['the window has it again', () => { const w = window(); blurred.delete(w); dictation.focus(w); }],
    ['Esc', () => void (rng.chance(0.5) && dictation.cancel(window()))],
    ['stop everything', () => void (rng.chance(0.2) && dictation.cancelAll())],
    ['the computer locks', () => void (rng.chance(0.3) && dictation.lock())],
    ['the computer sleeps', () => { if (!rng.chance(0.3)) return; dictation.sleep(); invariant(!windows.some((w) => sign(w) === 'failed' && (signs.get(w)!.sign as { kept?: boolean }).kept), 'nothing kept across a sleep'); }],
    ['again', () => void dictation.again(window())],
    ['again', () => void dictation.again(window())],
    ['quit', () => void (rng.chance(0.03) && ((quit = true), dictation.quit()))],
    ['time', () => sim.advance(rng.pick([5, 100, LAST_MS, FOCUS_MS, STALL_MS, 5_000, KEPT_MS, DICTATION_MAX_SECONDS * 1000]))],
  ];

  const holds = () => {
    invariant(wrong === null, wrong ?? '');
    const shown = windows.filter((w) => sign(w) !== 'off');
    invariant(shown.length <= 1, `one window has it: ${shown.join()}`);
    const [at] = shown;
    const is = at ? sign(at) : 'off';
    invariant(open().length <= 1, 'one microphone at a time');
    for (const microphone of open()) {
      invariant(microphone.place.window === at, 'a microphone is open only where it’s shown');
      invariant(is === 'asking' || is === 'listening' || (is === 'working' && Date.now() - signs.get(at!)!.since < LAST_MS + LATE_MS), `a microphone is open while it’s ${is}`);
    }
    if (is === 'listening') invariant(Date.now() - soundAt < STALL_MS + LATE_MS, 'it listens to a microphone that has stopped');
    if (is === 'asking') invariant(Date.now() - signs.get(at!)!.since < ASK_MS, 'it asks for longer than it may');
    if (is === 'listening') invariant(!blurred.has(at!) || Date.now() - Math.max(blurred.get(at!)!, openedAt) < FOCUS_MS, 'it listens in a window you’ve left');
    if (is === 'listening' || (is === 'asking' && throws === 0)) invariant(open().length === 1, `shown as ${is}, with no microphone`);
    const held = [...audios].filter((audio) => audio.length > 0);
    invariant(held.length <= 1, 'one dictation’s audio');
    const now = at ? signs.get(at)! : null;
    const failed = now?.sign.is === 'failed' ? now.sign : null;
    const words = failed?.why === 'nothing' || failed?.why === 'part';
    if (held.length > 0) invariant(is === 'listening' || is === 'working' || ((failed?.kept ?? false) && !words), `audio held while it’s ${is}`);
    if (failed) invariant(Date.now() - now!.since < KEPT_MS && (words ? held.length === 0 : failed.kept === (held.length > 0)), 'kept for two minutes at most, and only when it says so');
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
    await sim.advance(DICTATION_MAX_SECONDS * 1000 + LAST_MS + LATE_MS);
    holds();
    for (const answer of answers.splice(0)) answer.says();
    await sim.advance(KEPT_MS);
    holds();
    if (throws === 0) invariant(wrong === null, wrong ?? '');
    {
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
