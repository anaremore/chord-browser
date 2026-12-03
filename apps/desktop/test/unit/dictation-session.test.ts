/**
 * One dictation in main (S21, main/dictation/session.ts): each row of the plan's *Every way it ends*, with the microphone, the
 * writer and the box faked. dictation-session.sim.test.ts has the orders.
 */
import { DICTATION_MAX_SECONDS, DICTATION_PIECE_SECONDS, DICTATION_RATE } from '@chord/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeldAudio } from '../../src/main/dictation/audio';
import { EngineError, type EnginePiece } from '../../src/main/dictation/engine';
import { Dictation, KEPT_MS, LAST_MS, makeDictation, QUIET, tidy, type DictationDeps, type DictationPlace, type DictationSign, type Heard } from '../../src/main/dictation/session';

const A: DictationPlace = { window: 'w1', chat: 'c1' };
const B: DictationPlace = { window: 'w2', chat: 'c9' };
/** A tenth of a second, as loud as `level` (0 to 1). */
const sound = (level = 0.3, seconds = 0.1) => new Int16Array(Math.round(DICTATION_RATE * seconds)).fill(Math.round(level * 32767));

class Microphone {
  finished = 0;
  closed = 0;
  constructor(readonly heard: Heard) {}
  finish = () => void this.finished++;
  close = () => void this.closed++;
}

interface Given extends EnginePiece {
  says(text: string): void;
  fails(problem?: ConstructorParameters<typeof EngineError>[0]): void;
}

function setup({ pieces = true } = {}) {
  const log: string[] = [];
  const microphones: Microphone[] = [];
  const given: Given[] = [];
  const words: [DictationPlace, string][] = [];
  const signs = new Map<string, DictationSign>();
  const world = { may: true, throws: false, atOnce: null as ((heard: Heard) => void) | null };
  const writer = {
    pieces,
    warm: vi.fn((session: number) => void log.push(`warm ${session}`)),
    write: vi.fn((piece: EnginePiece) => new Promise<string>((says, fail) => void given.push({ ...piece, says, fails: (problem = 'crashed') => fail(new EngineError(problem)) }))),
    finish: vi.fn((session: number) => void log.push(`finish ${session}`)),
    cancel: vi.fn((session: number) => void log.push(`cancel ${session}`)),
  };
  const deps: DictationDeps = {
    may: () => world.may,
    capture: (heard) => {
      log.push('microphone');
      if (world.throws) throw new Error('no');
      const made = new Microphone(heard);
      microphones.push(made);
      world.atOnce?.(heard);
      return made;
    },
    writer: () => writer,
    show: (place, sign) => {
      if (sign.is !== 'listening' || signs.get(place.window)?.is !== 'listening') log.push(`${place.window} ${sign.is}`);
      signs.set(place.window, sign);
    },
    put: (place, text) => void words.push([place, text]),
  };
  const dictation = new Dictation(deps);
  const microphone = () => microphones.at(-1)!;
  /** Started, listening, with `seconds` of sound in it. */
  const talk = (seconds = 1, place = A) => {
    expect(dictation.start(place)).toBe(true);
    microphone().heard.started();
    // Softer towards the end of each ten seconds, so that's where the pieces are cut.
    for (let i = 0; i < Math.round(seconds * 10); i++) microphone().heard.samples(sound(0.3 - (i % (DICTATION_PIECE_SECONDS * 10)) / 1000));
  };
  /** Done, with nothing more on its way. */
  const done = (window = 'w1') => {
    dictation.done(window);
    microphone().heard.finished();
  };
  return { dictation, world, log, microphones, microphone, given, words, writer, deps, talk, done, sign: (window = 'w1') => signs.get(window) };
}

/** Whether every audio made here has been overwritten and let go of. */
let held: HeldAudio[];
const settle = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => {
  vi.useFakeTimers();
  held = [];
  const append = HeldAudio.prototype.append;
  vi.spyOn(HeldAudio.prototype, 'append').mockImplementation(function (this: HeldAudio, message) {
    if (!held.includes(this)) held.push(this);
    return append.call(this, message);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const kept = () => held.reduce((sum, audio) => sum + audio.length, 0);

describe('a dictation', () => {
  it('the sign, then the microphone, then the engine once you can talk; done, the last samples, the words; nothing left', async () => {
    const t = setup();
    t.dictation.start(A);
    expect(t.log).toEqual(['w1 asking', 'microphone']);
    t.microphone().heard.started();
    expect(t.log.slice(2)).toEqual(['w1 listening', 'warm 1']);
    t.microphone().heard.samples(sound(0.5));
    expect(t.sign()).toEqual({ is: 'listening', level: expect.closeTo(0.5, 2) as number, seconds: 0.1 });
    t.dictation.done('w1');
    expect([t.sign()!.is, t.microphone().finished, t.microphone().closed]).toEqual(['working', 1, 0]);
    // The last word is still on its way.
    t.microphone().heard.samples(sound());
    expect(t.given).toHaveLength(0);
    t.microphone().heard.finished();
    expect(t.microphone().closed).toBe(1);
    expect(t.given.map((p) => [p.session, p.piece, p.samples.length])).toEqual([[1, 0, 3200]]);
    expect(t.log.at(-1)).toBe('finish 1');
    // The quarter of a second that was waited is over with it.
    vi.advanceTimersByTime(LAST_MS);
    expect(t.writer.finish).toHaveBeenCalledTimes(1);
    expect([t.words.length, kept()]).toEqual([0, 3200]);
    t.given[0]!.says(' Hello there. ');
    await settle();
    expect(t.words).toEqual([[A, 'Hello there.']]);
    expect([t.sign()!.is, kept(), t.dictation.busy, vi.getTimerCount()]).toEqual(['off', 0, false, 0]);
  });

  it('pieces are written down while you talk, and go in the box in order, once, whatever order they’re done in', async () => {
    const t = setup();
    t.talk(DICTATION_PIECE_SECONDS * 2.5);
    expect(t.given).toHaveLength(2);
    t.given[1]!.says('two');
    t.done();
    expect(t.given).toHaveLength(3);
    t.given[2]!.says('three');
    await settle();
    expect(t.words).toEqual([]);
    t.given[0]!.says('One,');
    await settle();
    expect(t.words).toEqual([[A, 'One, two three']]);
    const samples = t.given.map((p) => p.samples.length);
    expect(samples.reduce((a, b) => a + b)).toBe(DICTATION_PIECE_SECONDS * 2.5 * DICTATION_RATE);
  });

  it('a writer that takes it whole gets all of it as one, and nothing before you’re done', () => {
    const t = setup({ pieces: false });
    t.talk(35);
    expect(t.given).toHaveLength(0);
    t.done();
    expect(t.given.map((p) => [p.piece, p.samples.length])).toEqual([[0, 35 * DICTATION_RATE]]);
  });

  it('the last samples are waited for a quarter of a second at most', () => {
    const t = setup();
    t.talk();
    t.dictation.done('w1');
    vi.advanceTimersByTime(LAST_MS - 1);
    expect([t.microphone().closed, t.given.length]).toEqual([0, 0]);
    vi.advanceTimersByTime(1);
    expect([t.microphone().closed, t.given.length]).toEqual([1, 1]);
    // Too late, whatever it is.
    t.microphone().heard.samples(sound());
    t.microphone().heard.finished();
    t.microphone().heard.failed('gone');
    expect([t.given.length, kept()]).toEqual([1, DICTATION_RATE]);
  });

  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['two minutes by the clock', () => void vi.advanceTimersByTime(DICTATION_MAX_SECONDS * 1000 + LAST_MS)],
    ['two minutes of sound', (t) => { for (let i = 0; i < DICTATION_MAX_SECONDS; i++) t.microphone().heard.samples(sound(0.3, 1)); }],
    ['the window loses focus', (t) => (t.dictation.blur('w1'), t.microphone().heard.finished())],
    ['the computer locks', (t) => t.dictation.halt()],
    ['the microphone is unplugged', (t) => t.microphone().heard.failed('gone')],
    ['the view says it’s finished, unasked', (t) => t.microphone().heard.finished()],
    ['the view sends what isn’t samples', (t) => t.microphone().heard.samples('voice')],
  ])('%s: the microphone is closed, and what was heard is written down', async (_what, go) => {
    const t = setup();
    t.talk(1);
    go(t);
    expect([t.microphone().closed, t.sign()!.is]).toEqual([1, 'working']);
    expect(kept()).toBeGreaterThan(0);
    for (const piece of t.given) piece.says('words');
    await settle();
    expect([t.words.length, t.sign()!.is, kept()]).toEqual([1, 'off', 0]);
  });

  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['Esc, or the chat, the panel or the window closed', (t) => t.dictation.cancel('w1')],
    ['Ctrl+., the assistant off, another engine', (t) => t.dictation.cancelAll()],
    ['quitting', (t) => t.dictation.quit()],
  ])('%s, at any moment: closed at once, wiped, and what comes late is nobody’s', async (_what, go) => {
    const moments: [string, (t: ReturnType<typeof setup>) => void][] = [
      ['asking', (t) => void t.dictation.start(A)],
      ['listening', (t) => t.talk(15)],
      ['the last samples on their way', (t) => (t.talk(15), t.dictation.done('w1'))],
      ['writing it down', (t) => (t.talk(15), t.done())],
      ['failed, with the audio kept', (t) => (t.talk(15), t.done(), t.given.forEach((p) => p.fails()))],
    ];
    for (const [moment, arrive] of moments) {
      const t = setup();
      arrive(t);
      await settle();
      go(t);
      expect([t.microphone().closed, t.sign()!.is, kept(), t.dictation.busy, vi.getTimerCount()], moment).toEqual([1, 'off', 0, false, 0]);
      expect(t.writer.cancel, moment).toHaveBeenCalledWith(1);
      const { heard } = t.microphone();
      heard.started();
      heard.samples(sound());
      heard.finished();
      heard.failed('refused');
      for (const piece of t.given) piece.says('late');
      await vi.advanceTimersByTimeAsync(KEPT_MS * 2);
      expect([t.words, t.sign()!.is, kept(), t.microphones.length], moment).toEqual([[], 'off', 0, 1]);
    }
  });

  it('done, locked or let go of while the system still asks', () => {
    const t = setup();
    t.dictation.start(A);
    // Its own question takes the focus: it goes on.
    t.dictation.blur('w1');
    expect([t.sign()!.is, t.microphone().closed]).toEqual(['asking', 0]);
    t.dictation.done('w1');
    expect([t.sign()!.is, t.microphone().closed]).toEqual(['off', 1]);
    t.dictation.start(A);
    t.dictation.halt();
    expect([t.sign()!.is, t.microphone().closed]).toEqual(['off', 1]);
  });
});

describe('when there’s nothing to write down', () => {
  it.each<[string, DictationSign, (t: ReturnType<typeof setup>) => void]>([
    ['the system refuses the microphone', { is: 'failed', why: 'refused', kept: false }, (t) => (t.dictation.start(A), t.microphone().heard.failed('refused'))],
    ['there’s no microphone', { is: 'failed', why: 'missing', kept: false }, (t) => (t.dictation.start(A), t.microphone().heard.failed('missing'))],
    ['the view crashes as it opens', { is: 'failed', why: 'missing', kept: false }, (t) => (t.dictation.start(A), t.microphone().heard.failed('gone'))],
    ['nothing was heard', { is: 'failed', why: 'nothing', kept: false }, (t) => (t.dictation.start(A), t.microphone().heard.started(), t.microphone().heard.samples(sound(QUIET / 2)), t.done())],
    ['not one sample came', { is: 'failed', why: 'nothing', kept: false }, (t) => (t.dictation.start(A), t.microphone().heard.started(), t.done())],
  ])('%s: closed, wiped, said, and no engine is asked', (_what, sign, go) => {
    const t = setup();
    go(t);
    expect([t.sign(), t.microphone().closed, t.given.length, kept(), t.dictation.busy]).toEqual([sign, 1, 0, 0, false]);
    expect(t.dictation.again('w1')).toBe(false);
    // The line goes by itself.
    vi.advanceTimersByTime(KEPT_MS);
    expect(t.sign()).toEqual({ is: 'off' });
    // And Try again is a new start.
    expect(t.dictation.start(A)).toBe(true);
  });

  it('no view can be made, or it says no as it’s made', () => {
    const t = setup();
    t.world.throws = true;
    t.dictation.start(A);
    expect(t.sign()).toEqual({ is: 'failed', why: 'missing', kept: false });
    const u = setup();
    u.world.atOnce = (heard) => heard.failed('refused');
    u.dictation.start(A);
    expect([u.sign(), u.microphone().closed]).toEqual([{ is: 'failed', why: 'refused', kept: false }, 1]);
  });

  it('a quiet piece isn’t given to the engine, and engines that write nothing at all: nothing heard', async () => {
    const t = setup();
    t.talk(5);
    for (let i = 0; i < 100; i++) t.microphone().heard.samples(sound(0));
    for (let i = 0; i < 100; i++) t.microphone().heard.samples(sound(0));
    t.done();
    expect(t.given).toHaveLength(1);
    t.given[0]!.says('  ');
    await settle();
    expect([t.sign(), t.words, kept()]).toEqual([{ is: 'failed', why: 'nothing', kept: false }, [], 0]);
  });
});

describe('when it couldn’t be written down', () => {
  it.each([['crashed', 'engine'], ['slow', 'engine'], ['cant', 'engine'], ['memory', 'memory']] as const)('%s: the audio is kept, and Try again writes the same down', async (problem, why) => {
    const t = setup();
    t.talk(25);
    t.given[0]!.says('One.');
    t.done();
    t.given[1]!.fails(problem);
    await settle();
    expect([t.sign(), kept(), t.dictation.busy]).toEqual([{ is: 'failed', why, kept: true }, 25 * DICTATION_RATE, false]);
    // What the third says now is too late: it's asked again with the rest.
    t.given[2]!.says('late');
    await settle();
    expect(t.dictation.again('w2')).toBe(false);
    expect(t.dictation.again('w1')).toBe(true);
    expect(t.dictation.again('w1')).toBe(false);
    expect(t.sign()).toEqual({ is: 'working' });
    // Only what isn't written down, under another number, and the microphone stays closed.
    expect(t.given.slice(3).map((p) => [p.session, p.piece])).toEqual([[2, 1], [2, 2]]);
    expect(t.given.slice(3).map((p) => p.samples)).toEqual([t.given[1]!.samples, t.given[2]!.samples]);
    expect(t.microphones).toHaveLength(1);
    t.given[4]!.says('Three.');
    t.given[3]!.says('Two.');
    await settle();
    expect([t.words, kept(), t.sign()!.is]).toEqual([[[A, 'One. Two. Three.']], 0, 'off']);
  });

  it('a piece that fails while you talk: you go on, no more is given, and it’s said once you’re done', async () => {
    const t = setup();
    t.talk(15);
    t.given[0]!.fails();
    await settle();
    expect([t.sign()!.is, t.microphone().closed]).toEqual(['listening', 0]);
    for (let i = 0; i < 100; i++) t.microphone().heard.samples(sound());
    expect(t.given).toHaveLength(1);
    t.done();
    expect(t.sign()).toEqual({ is: 'failed', why: 'engine', kept: true });
    t.dictation.again('w1');
    expect(t.given.slice(1).map((p) => p.piece)).toEqual([0, 1, 2]);
  });

  it('once it has failed, what the other pieces say changes nothing', async () => {
    const t = setup();
    t.talk(25);
    t.done();
    t.given[1]!.fails('memory');
    t.given[0]!.fails('crashed');
    await settle();
    expect(t.sign()).toEqual({ is: 'failed', why: 'memory', kept: true });
  });

  it('the computer locks while it’s being written down, or has failed: nothing changes', async () => {
    const t = setup();
    t.talk();
    t.done();
    const writing = t.log.length;
    t.dictation.halt();
    t.dictation.blur('w1');
    t.dictation.done('w1');
    expect([t.log.length, t.given.length]).toEqual([writing, 1]);
    t.given[0]!.fails();
    await settle();
    const failed = t.log.length;
    await vi.advanceTimersByTimeAsync(KEPT_MS - 1);
    t.dictation.halt();
    t.dictation.blur('w1');
    t.dictation.done('w1');
    expect([t.log.length, t.sign()]).toEqual([failed, { is: 'failed', why: 'engine', kept: true }]);
    // Its two minutes didn't start again.
    await vi.advanceTimersByTimeAsync(1);
    expect(t.sign()).toEqual({ is: 'off' });
  });

  it('kept for two minutes; a second try that fails has two of its own', async () => {
    const t = setup();
    t.talk();
    t.done();
    t.given[0]!.fails();
    await settle();
    await vi.advanceTimersByTimeAsync(KEPT_MS - 1);
    t.dictation.again('w1');
    // The first two minutes are over in the middle of it.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.sign()).toEqual({ is: 'working' });
    t.given[1]!.fails();
    await settle();
    await vi.advanceTimersByTimeAsync(KEPT_MS - 1);
    expect(kept()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(1);
    expect([kept(), t.sign()!.is]).toEqual([0, 'off']);
  });
});

describe('one in the whole app', () => {
  it('another window can’t start while one asks, listens or is written down, and the first goes on', async () => {
    const t = setup();
    for (const arrive of [() => void t.dictation.start(A), () => (t.microphone().heard.started(), t.microphone().heard.samples(sound())), () => t.done()]) {
      arrive();
      const before = t.sign();
      expect(t.dictation.start(B)).toBe(false);
      expect([t.sign('w2'), t.sign(), t.microphones.length]).toEqual([{ is: 'busy' }, before, 1]);
      // What the second window does is nothing to the first.
      t.dictation.cancel('w2');
      t.dictation.done('w2');
      t.dictation.blur('w2');
      expect(t.sign()).toEqual(before);
    }
    t.given[0]!.says('mine');
    await settle();
    expect(t.words).toEqual([[A, 'mine']]);
  });

  it('the same window again does nothing', () => {
    const t = setup();
    t.talk();
    expect(t.dictation.start({ window: 'w1', chat: 'c2' })).toBe(false);
    expect([t.sign()!.is, t.microphones.length]).toEqual(['listening', 1]);
  });

  it('one that failed gives way: its audio is wiped and its line goes first', async () => {
    const t = setup();
    t.talk();
    t.done();
    t.given[0]!.fails();
    await settle();
    expect(t.dictation.start(B)).toBe(true);
    expect([t.sign(), t.sign('w2'), kept()]).toEqual([{ is: 'off' }, { is: 'asking' }, 0]);
    expect(t.dictation.again('w1')).toBe(false);
    // The first's two minutes are gone with it.
    await vi.advanceTimersByTimeAsync(KEPT_MS * 2);
    expect(t.sign('w2')).toEqual({ is: 'asking' });
  });
});

describe('the gate', () => {
  it('a packaged build with dictation off has no session at all', () => {
    const { deps } = setup();
    expect(makeDictation(deps, { packaged: true })).toBeNull();
    expect(makeDictation(deps, { packaged: true }, true)).toBeInstanceOf(Dictation);
    expect(makeDictation(deps, { packaged: false })).toBeInstanceOf(Dictation);
  });

  it('a window that may not, or a Chord that’s quitting: no sign, no microphone', () => {
    const t = setup();
    t.world.may = false;
    expect(t.dictation.start(A)).toBe(false);
    t.world.may = true;
    t.dictation.quit();
    expect(t.dictation.start(A)).toBe(false);
    expect(t.log).toEqual([]);
  });
});

describe('words for the box', () => {
  it.each([
    [['One', ' two ', '', 'three.'], 'One two three.'],
    [['for less than$600.'], 'for less than $600.'],
    [['US$5, A$6 and $7, a$b'], 'US$5, A$6 and $7, a$b'],
    [['', ' '], ''],
  ])('%j', (pieces, text) => expect(tidy(pieces)).toBe(text));
});
