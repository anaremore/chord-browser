/**
 * One dictation in main (S21, main/dictation/session.ts) in hundreds of random orders (sim-kit.ts): two windows, a microphone that
 * starts late, says no, is unplugged, goes quiet or sends nonsense, a writer that's slow, fails or answers late, everything you, the system
 * and the windows do meanwhile, and a box, a writer and a microphone that throw.
 *
 * What must hold after every step: one microphone open at most, only while a window shows it, and none the sign didn't come before;
 * audio held only while it's shown or kept for Try again, and words that were left out with none, for two minutes at most; words put once, every sample of them and in order, in the
 * window and chat they were said in, and only once that microphone is closed, with no answer to a try that was given up; and, left alone, nothing left at all.
 * And what you said is in the box or in its chat's text, whenever the box went: thrown away only by you, a quit or dictation turned off.
 */
import { DICTATION_MAX_SECONDS, DICTATION_RATE, type DictationSign } from '@chord/core';
import { describe, it, vi } from 'vitest';
import { HeldAudio } from '../../src/main/dictation/audio';
import { EngineError, type EnginePiece, type Written } from '../../src/main/dictation/engine';
import { ASK_MS, Dictation, FOCUS_MS, KEPT_MS, LAST_MS, LATE_MS, STALL_MS, type DictationPlace, type Heard } from '../../src/main/dictation/session';
import { forSeeds, invariant, type Sim } from './sim-kit';

interface Microphone {
  heard: Heard;
  place: DictationPlace;
  finishing: boolean;
  closed: boolean;
  /** Samples it sent that counted. */
  sent: number;
  /** The tenths of a second of those with no sound at all, as numbers of blocks of 160. */
  silent: Set<number>;
  /** Blocks in pieces with no speech in them, and blocks whose words are in the box. */
  left: Set<number>;
  put: Set<number>;
  /** What was written for each piece, in the last try. */
  written: Map<number, Written>;
  /** Pieces that failed, in the last try. */
  failed: Set<number>;
  /** Its box went while there was something to write down, and it's written without it. Or that was ended too. */
  away: 'going' | 'ended' | null;
  /** How often its words came for the chat's text. */
  kept: number;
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
  const signs = new Map<string, { sign: DictationSign; since: number; chat: string }>();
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
  let isNew = false;
  let quit = false;
  const pieces = rng.chance(0.7);
  /** Windows you left while one listened there. */
  const left = new Set<string>();
  const windows = ['w1', 'w2'];
  const open = () => microphones.filter((m) => !m.closed);

  const dictation = Dictation.make({
    may: () => rng.chance(0.95),
    capture: (heard) => {
      const place = starting!;
      invariant(sign(place.window) === 'asking', 'the sign before the microphone');
      invariant(open().length === 0, 'one microphone at a time');
      if (rng.chance(0.05)) throw new Error('no view');
      const microphone: Microphone = { heard, place, finishing: false, closed: false, sent: 0, silent: new Set(), left: new Set(), put: new Set(), written: new Map(), failed: new Set(), away: null, kept: 0 };
      microphones.push(microphone);
      if (rng.chance(0.05)) heard.failed('refused');
      return {
        finish: () => {
          microphone.finishing = true;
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
      // Asked for as one starts, and again for its next try.
      const which = isNew ? microphones.length : microphones.length - 1;
      return {
        takes: pieces ? 'pieces' : 'all',
        ready: true,
        warm: () => outside('warm'),
        finish: () => outside('finish'),
        cancel: (session) => {
          cancelled.add(session);
          outside('cancel');
        },
        // Each piece's words say whose it is, whether its try was given up by then, which piece, and the first and last block of sound in it.
        write: ({ session, piece, samples }: EnginePiece) => {
          const { failed } = microphones[which]!;
          failed.add(piece);
          outside('write');
          failed.delete(piece);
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
            answers.push({ session, says: () => says(`${which}:${cancelled.has(session) ? 1 : 0}:${piece}:${said}`), fails: () => {
                if (!cancelled.has(session)) failed.add(piece);
                fail(new EngineError(rng.pick(['crashed', 'slow', 'memory', 'cant'] as const)));
              } });
          });
        },
      };
    },
    show: (place, next) => {
      log(`  ${place.window} ${next.is}`);
      if (owed !== null) check(next.is === 'failed' && next.why === 'part' && next.left === owed, `words with no speech behind them are offered: ${owed}`);
      owed = null;
      if (next.is === 'failed') check(next.left === (next.why === 'nothing' || next.why === 'part' ? leftWords(microphones.at(-1)!) : ''), `all that’s left is offered, and only then: ${next.why} ${next.left}`);
      // Once it has failed you were told of that, and what comes next is by your own press.
      if (next.is === 'asking' || next.is === 'failed') left.delete(place.window);
      if (next.is === 'off') check(!next.left || left.has(place.window), 'you left a window, it says, and you didn’t');
      if (next.is === 'off') signs.delete(place.window);
      // One that can't be shown ends it: it's shown as nothing, as its window is gone.
      try {
        outside('show');
      } catch (error) {
        const microphone = microphones.at(-1);
        // (As it opens there's nothing yet.)
        if (microphone && !microphone.away && (next.is !== 'listening' || sign(place.window) === 'listening') && heardSo(place.window, next)) {
          microphone.away = 'going';
          going++;
        }
        signs.delete(place.window);
        throw error;
      }
      if (next.is === 'listening' && sign(place.window) !== 'listening') openedAt = soundAt = Date.now();
      if (next.is !== 'off') signs.set(place.window, { sign: next, since: Date.now(), chat: place.chat });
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
    saysSlow: () => true,
    coming: () => false,
    takeBack: () => check(false, 'words taken back that never were in the box'),
    keep: (place, { was, text }) => {
      log(`  words for ${place.chat}’s text: ${text}`);
      const parts = text.split(' ').map((part) => part.split(':').map(Number) as [number, number, number, number, number]);
      const from = microphones[parts[0]![0]]!;
      check(parts.every(([who, late]) => who === parts[0]![0] && late === 0), 'one dictation’s pieces, and none of a try that was given up');
      check(from.away === 'going' && from.closed && from.kept++ === 0 && was === '', 'its box has gone, its microphone is closed, and they come once');
      check(from.place.chat === place.chat, 'for the chat it was said in');
      const said = parts.flatMap(([, , , first, last]) => Array.from({ length: last - first + 1 }, (_, i) => first + i));
      check(said.every((block, i) => (i === 0 || block > said[i - 1]!) && !from.left.has(block) && !from.put.has(block)), 'in order, each once, and all with speech in them');
      for (const block of said) from.put.add(block);
    },
    lost: () => void 0,
    rested: () => {
      log('  rested');
      check(!dictation.writes || dictation.busy, 'the last one is over');
      going = 0;
    },
  }, { packaged: false })!;

  /** How many there may be that are written without their box. */
  let going = 0;
  /** Whether there's something to write down as this is shown. (Listening in a window you've left, you left while the system asked.) */
  const heardSo = (w: string, now: DictationSign | undefined) => (now?.is === 'listening' && !blurred.has(w)) || now?.is === 'working' || (now?.is === 'failed' && now.kept);
  /** The box that shows one goes, in this window. */
  const goes = (w: string, how: () => void) => {
    left.delete(w);
    const microphone = microphones.at(-1);
    const now = signs.get(w)?.sign;
    if (microphone && heardSo(w, now)) {
      microphone.away = 'going';
      going++;
    }
    how();
    invariant(wrong === null, wrong ?? '');
    invariant(sign(w) === 'off', 'its box has gone, and it’s shown');
    if (microphone && now) invariant(microphone.closed, 'its box has gone, and the microphone is open');
  };
  const ends = (how: () => void) => {
    for (const microphone of microphones) if (microphone.away) microphone.away = 'ended';
    how();
  };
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
    isNew = true;
    const started = dictation.start(starting);
    isNew = false;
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
    const counts = !microphone.closed;
    if (rng.chance(0.03)) quiet = !quiet;
    for (let i = 0; i < message.length / 160; i++) {
      const block = microphone.sent / 160 + i;
      if (!quiet) message.fill(FIRST + block, i * 160, (i + 1) * 160);
      else if (counts) microphone.silent.add(block);
    }
    if (counts) microphone.sent = Math.min(microphone.sent + message.length, DICTATION_MAX_SECONDS * DICTATION_RATE);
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
    ['the window loses the keyboard', () => { const w = window(); blurred.set(w, Date.now()); if (sign(w) === 'listening') left.add(w); dictation.blur(w); }],
    ['the window loses the keyboard', () => { const w = window(); blurred.set(w, Date.now()); if (sign(w) === 'listening') left.add(w); dictation.blur(w); }],
    ['the window has it again', () => { const w = window(); blurred.delete(w); dictation.focus(w); }],
    ['Esc', () => { if (!rng.chance(0.5)) return; const w = window(); left.delete(w); dictation.cancel(w); }],
    ['another chat, or the panel closed', () => { if (!rng.chance(0.5)) return; const w = window(); const chat = rng.pick(['c1', 'c2', null]); if (signs.get(w)?.chat === chat) dictation.moved(w, chat); else goes(w, () => dictation.moved(w, chat)); }],
    ['its window goes', () => { if (!rng.chance(0.2)) return; const w = window(); goes(w, () => dictation.gone(w)); }],
    ['stop everything', () => { if (!rng.chance(0.2)) return; dictation.stop(); invariant(open().length === 0, 'the microphone is open after Stop everything'); }],
    ['dictation is turned off', () => { if (!rng.chance(0.1)) return; ends(() => dictation.cancelAll()); invariant(!dictation.writes && heldNow() === 0, 'something goes on with dictation off'); }],
    ['the computer locks', () => void (rng.chance(0.3) && dictation.lock())],
    ['the computer sleeps', () => { if (!rng.chance(0.3)) return; dictation.sleep(); invariant(!windows.some((w) => sign(w) === 'failed' && (signs.get(w)!.sign as { kept?: boolean }).kept), 'nothing kept across a sleep'); }],
    ['again', () => void dictation.again(window())],
    ['again', () => void dictation.again(window())],
    ['quit', () => void (rng.chance(0.03) && ((quit = true), ends(() => dictation.quit())))],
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
    invariant(held.length <= 1 + going, 'one dictation’s audio, and those whose box has gone');
    const now = at ? signs.get(at)! : null;
    const failed = now?.sign.is === 'failed' ? now.sign : null;
    const words = failed?.why === 'nothing' || failed?.why === 'part';
    if (held.length > 0 && going === 0) invariant(is === 'listening' || is === 'working' || ((failed?.kept ?? false) && !words), `audio held while it’s ${is}`);
    if (failed) invariant(Date.now() - now!.since < KEPT_MS && (going > 0 || (words ? held.length === 0 : failed.kept === (held.length > 0))), 'kept for two minutes at most, and only when it says so');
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
      invariant(!dictation.writes && going === 0, 'nothing is written down any more, and it was said');
      // Nothing you said is lost with its box.
      for (const [i, m] of microphones.entries()) {
        if (m.away !== 'going' || m.failed.size > 0) continue;
        for (let block = 0; block < m.sent / 160; block++) invariant(m.put.has(block) || m.left.has(block) || m.silent.has(block), `dictation ${i}: block ${block} of ${m.sent / 160} went with its box`);
      }
    }
  } finally {
    spy.mockRestore();
  }
}

describe('a dictation, in every order', () => {
  it('2000 seeds', () => forSeeds(2000, run), 60_000);
});
