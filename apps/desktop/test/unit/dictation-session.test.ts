/**
 * One dictation in main (S21, main/dictation/session.ts): each row of the plan's *Every way it ends*, with the microphone, the
 * writer and the box faked. dictation-session.sim.test.ts has the orders.
 */
import { DICTATION_MAX_SECONDS, DICTATION_PIECE_SECONDS, DICTATION_RATE, DICTATION_RELEASED, type DictationSign, type LateWords } from '@chord/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeldAudio } from '../../src/main/dictation/audio';
import { EngineError, type EnginePiece, type Written } from '../../src/main/dictation/engine';
import { ASK_MS, Dictation, FOCUS_MS, KEPT_MS, LAG_SECONDS, MOST_KEPT_MS, LAST_MS, LATE_MS, follow, QUIET, STALL_MS, tidy, type DictationDeps, type DictationPlace, type Heard } from '../../src/main/dictation/session';
import { LEAD, STEP, stepCame, stepEnd, stepSound, TAIL } from '../../src/main/dictation/steps';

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
  /** `speech`: whether there's any in it. */
  says(text: string, speech?: boolean, took?: number): void;
  fails(problem?: ConstructorParameters<typeof EngineError>[0]): void;
}

function setup({ takes = 'pieces' as 'pieces' | 'steps' | 'all' } = {}) {
  const log: string[] = [];
  const microphones: Microphone[] = [];
  const given: Given[] = [];
  const words: [DictationPlace, string][] = [];
  /** What came without a box, and what's said about it. */
  const late: [DictationPlace, LateWords | 'engine' | 'memory'][] = [];
  const rested = vi.fn();
  const signs = new Map<string, DictationSign>();
  const world = { may: true, throws: false, tidies: true, saysSlow: true, coming: false, model: true, takes, atOnce: null as ((heard: Heard) => void) | null };
  const writer = {
    get takes() {
      return world.takes;
    },
    ready: true,
    warm: vi.fn((session: number) => void log.push(`warm ${session}`)),
    write: vi.fn((piece: EnginePiece) => new Promise<Written>((done, fail) => void given.push({ ...piece, says: (text, speech = true, took = 400) => done({ text, speech, took }), fails: (problem = 'crashed') => fail(new EngineError(problem)) }))),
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
    // Another one, for another model.
    writer: () => {
      if (!world.model) throw new Error('no model');
      return Object.create(writer, { takes: { value: world.takes } }) as typeof writer;
    },
    tidies: () => world.tidies,
    saysSlow: () => world.saysSlow,
    show: (place, sign) => {
      if (sign.is !== 'listening' || signs.get(place.window)?.is !== 'listening') log.push(`${place.window} ${sign.is}`);
      signs.set(place.window, sign);
    },
    put: (place, text, how, period) => void words.push([place, `${{ all: '', more: '+', whole: '=' }[how]}${text}${period ? ' [.]' : ''}`]),
    coming: () => world.coming,
    takeBack: (place) => void words.push([place, '-']),
    keep: (...all) => void late.push(all),
    lost: (...all) => void late.push(all),
    rested,
  };
  const dictation = Dictation.make(deps, { packaged: false })!;
  const microphone = () => microphones.at(-1)!;
  /** Started, listening, with `seconds` of sound in it. */
  const talk = (seconds = 1, place = A) => {
    expect(dictation.start(place)).toBe('started');
    microphone().heard.started();
    // Softer towards the end of each ten seconds, so that's where the pieces are cut.
    for (let i = 0; i < Math.round(seconds * 10); i++) microphone().heard.samples(sound(0.3 - (i % (DICTATION_PIECE_SECONDS * 10)) / 1000));
  };
  /** Done, with nothing more on its way. */
  const done = (window = 'w1') => {
    dictation.done(window);
    microphone().heard.finished();
  };
  return { dictation, world, log, microphones, microphone, given, words, late, rested, writer, deps, talk, done, sign: (window = 'w1') => signs.get(window) };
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
    // The time that was waited is over with it.
    vi.advanceTimersByTime(LAST_MS + LATE_MS);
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
    const t = setup({ takes: 'all' });
    t.talk(35);
    expect(t.given).toHaveLength(0);
    t.done();
    expect(t.given.map((p) => [p.piece, p.samples.length])).toEqual([[0, 35 * DICTATION_RATE]]);
  });

  it('the last samples are waited for two seconds and a bit at most, and count till then: a busy computer is late with the end of what you said', () => {
    // It comes 150 ms after you're done when all is well (worklet.ts).
    expect(LAST_MS).toBeGreaterThanOrEqual(2000);
    const late = setup();
    late.talk();
    late.dictation.done('w1');
    // All that time nothing of Chord's ran: the sound came, and its turn is after the timer's.
    vi.advanceTimersByTime(LAST_MS);
    late.microphone().heard.samples(sound());
    late.microphone().heard.finished();
    expect(late.given.map((p) => p.samples.length)).toEqual([DICTATION_RATE + sound().length]);
    late.dictation.cancel('w1');
    held = [];
    const t = setup();
    t.talk();
    t.dictation.done('w1');
    vi.advanceTimersByTime(LAST_MS + LATE_MS - 1);
    expect([t.microphone().closed, t.given.length]).toEqual([0, 0]);
    vi.advanceTimersByTime(1);
    expect([t.microphone().closed, t.given.length]).toEqual([1, 1]);
    // Too late, whatever it is.
    t.microphone().heard.samples(sound());
    t.microphone().heard.finished();
    t.microphone().heard.failed('gone');
    expect([t.given.length, kept()]).toEqual([1, DICTATION_RATE]);
  });

  it('a busy computer, and you’re done before the first of your sound is here: all of it counts', () => {
    const t = setup();
    t.dictation.start(A);
    t.microphone().heard.started();
    vi.advanceTimersByTime(900);
    t.dictation.done('w1');
    vi.advanceTimersByTime(700);
    for (let i = 0; i < 9; i++) t.microphone().heard.samples(sound());
    t.microphone().heard.finished();
    expect(t.given.map((p) => p.samples.length)).toEqual([0.9 * DICTATION_RATE]);
  });

  it.each([300, 1000, 1900])('a busy computer, and all of your sound comes %i ms late from the first on: what you said last counts too', (late) => {
    const t = setup();
    t.dictation.start(A);
    t.microphone().heard.started();
    // Three seconds, and you're done as they're said. The worklet's 150 ms after that come too.
    const done = 3000;
    for (let at = 100; at <= done + 100 + late; at += 100) {
      vi.advanceTimersByTime(100);
      if (at === done) t.dictation.done('w1');
      if (at > late && at - late <= done + 100) t.microphone().heard.samples(sound());
    }
    t.microphone().heard.finished();
    expect(t.given.map((p) => p.samples.length)).toEqual([(done + 100) / 1000 * DICTATION_RATE]);
  });

  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['two minutes by the clock', () => void vi.advanceTimersByTime(DICTATION_MAX_SECONDS * 1000 + LAST_MS + LATE_MS)],
    ['two minutes of sound', (t) => { for (let i = 0; i < DICTATION_MAX_SECONDS; i++) t.microphone().heard.samples(sound(0.3, 1)); }],
    ['the window loses focus', (t) => (t.dictation.blur('w1'), t.microphone().heard.finished())],
    ['the computer locks', (t) => t.dictation.lock()],
    ['the computer sleeps', (t) => t.dictation.sleep()],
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

  it('a busy computer gets the sound late, or some not at all: the clock goes by the time, so it says when its two minutes are nearly up', async () => {
    const t = setup();
    t.talk(0.1);
    // Ten seconds go by, with a second of sound in them.
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(1000);
      t.microphone().heard.samples(sound());
    }
    expect(t.sign()).toMatchObject({ is: 'listening', seconds: 10 });
    for (let i = 10; i < DICTATION_MAX_SECONDS - 2; i++) {
      vi.advanceTimersByTime(1000);
      t.microphone().heard.samples(sound());
    }
    expect(t.sign()).toMatchObject({ is: 'listening', seconds: DICTATION_MAX_SECONDS - 2 });
    // It ends as the clock says it does, and what came is written down: nothing is lost, and it isn't "nothing heard".
    vi.advanceTimersByTime(2000);
    expect(t.sign()!.is).toBe('working');
    t.microphone().heard.finished();
    expect(t.given.length).toBeGreaterThan(0);
    for (const piece of t.given) piece.says('words');
    await settle();
    expect([t.words.length, t.sign()!.is]).toEqual([1, 'off']);
  });

  it('the system clock is set back or on as you talk (NTP): the clock goes on as before, and it doesn’t stop early', () => {
    const t = setup();
    t.talk(0.1);
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(1000);
      t.microphone().heard.samples(sound());
    }
    for (const by of [-3600_000, 2 * 86_400_000]) {
      vi.setSystemTime(Date.now() + by);
      t.microphone().heard.samples(sound());
      expect(t.sign()).toMatchObject({ is: 'listening', seconds: 10 });
    }
  });

  it('sound that comes faster than the time: the clock goes by the sound, which ends it at two minutes too', () => {
    const t = setup();
    t.talk(0.1);
    for (let i = 0; i < 300; i++) t.microphone().heard.samples(sound());
    expect(t.sign()).toMatchObject({ is: 'listening', seconds: 30.1 });
  });

  it('you left the window, and that ended it: that’s said once it’s over. Not if you were done already', async () => {
    const over = async (go: (t: ReturnType<typeof setup>) => void) => {
      const t = setup();
      go(t);
      t.microphone().heard.finished();
      for (const piece of t.given) piece.says('words');
      await settle();
      return t.sign();
    };
    const left = { is: 'off', left: true };
    expect(await over((t) => (t.talk(1), t.dictation.blur('w1')))).toEqual(left);
    // Back, and gone again, as it's written down: it still ended there.
    expect(await over((t) => (t.talk(1), t.dictation.blur('w1'), t.dictation.focus('w1'), t.dictation.blur('w1')))).toEqual(left);
    expect(await over((t) => (t.talk(1), t.dictation.done('w1'), t.dictation.blur('w1')))).toEqual({ is: 'off' });
    expect(await over((t) => (t.talk(1), t.dictation.letGo('w1')))).toEqual({ is: 'off' });
    // Another window's is no business of this one.
    expect(await over((t) => (t.talk(1), t.dictation.blur('w2'), t.dictation.done('w1')))).toEqual({ is: 'off' });
    // It only asked: nothing was stopped that you'd said.
    expect(await over((t) => (t.dictation.start(A), t.dictation.blur('w1'), t.microphone().heard.started(), t.microphone().heard.samples(sound()), vi.advanceTimersByTime(FOCUS_MS)))).toEqual({ is: 'off' });
  });

  it('you left the window, and then something else ended it: that you left isn’t said', async () => {
    for (const [how, offered, ends] of [
      ['Try again', false, (t: ReturnType<typeof setup>) => (t.dictation.again('w1'), t.given.at(-1)!.says('One.'))],
      ['its line closed', false, (t: ReturnType<typeof setup>) => t.dictation.cancel('w1')],
      ['two minutes', false, () => vi.advanceTimersByTime(KEPT_MS)],
      ['Ctrl+.', false, (t: ReturnType<typeof setup>) => t.dictation.stop()],
      ['another chat', false, (t: ReturnType<typeof setup>) => t.dictation.moved('w1', 'c2')],
      ['Put it in', true, (t: ReturnType<typeof setup>) => t.dictation.again('w1')],
      ['its line closed', true, (t: ReturnType<typeof setup>) => t.dictation.cancel('w1')],
    ] as const) {
      const t = setup();
      t.talk(1);
      t.dictation.blur('w1');
      t.microphone().heard.finished();
      if (offered) t.given[0]!.says('Mm.', false);
      else t.given[0]!.fails();
      await settle();
      expect([how, t.sign()]).toEqual([how, expect.objectContaining({ is: 'failed' })]);
      t.dictation.focus('w1');
      ends(t);
      await settle();
      expect([how, t.sign()]).toEqual([how, { is: 'off' }]);
    }
    // As it's written down: your own Esc, and another chat.
    for (const ends of [(t: ReturnType<typeof setup>) => t.dictation.cancel('w1'), (t: ReturnType<typeof setup>) => t.dictation.moved('w1', 'c2')]) {
      const t = setup();
      t.talk(1);
      t.dictation.blur('w1');
      t.dictation.focus('w1');
      ends(t);
      await settle();
      expect(t.sign()).toEqual({ is: 'off' });
    }
  });

  it('the same chat’s box, or another window’s: it goes on', () => {
    const t = setup();
    t.talk(1);
    t.dictation.moved('w1', A.chat);
    t.dictation.moved('w2', null);
    t.dictation.gone('w2');
    expect([t.sign()!.is, t.microphone().closed]).toEqual(['listening', 0]);
  });

  it('Ctrl+.: the microphone closes at once, and what was heard is in the box', async () => {
    const t = setup();
    t.talk(1);
    t.dictation.stop();
    expect([t.sign(), t.microphone().closed]).toEqual([{ is: 'working' }, 1]);
    t.dictation.stop();
    t.given[0]!.says('One.');
    await settle();
    expect([t.words, t.sign(), kept()]).toEqual([[[A, 'One.']], { is: 'off' }, 0]);
    // While it's asked for there's nothing yet, and after a failure its line goes.
    const asking = setup();
    asking.dictation.start(A);
    asking.dictation.stop();
    const failed = setup();
    failed.talk(1);
    failed.done();
    failed.given[0]!.fails();
    await settle();
    failed.dictation.stop();
    expect([asking, failed].map((other) => [other.sign(), other.words, other.late, other.microphone().closed])).toEqual([[{ is: 'off' }, [], [], 1], [{ is: 'off' }, [], [], 1]]);
  });

  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['Esc', (t) => t.dictation.cancel('w1')],
    ['the assistant or dictation off', (t) => t.dictation.cancelAll()],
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

  it('while the system still asks: letting go and its own question go on as after a tap; done and a lock end it', () => {
    const t = setup();
    t.dictation.start(A);
    // You have to let go to click Allow, which takes the keyboard.
    t.dictation.letGo('w1');
    t.dictation.blur('w1');
    expect([t.sign()!.is, t.microphone().closed]).toEqual(['asking', 0]);
    t.dictation.done('w1');
    expect([t.sign()!.is, t.microphone().closed]).toEqual(['off', 1]);
    t.dictation.start(A);
    t.dictation.lock();
    expect([t.sign()!.is, t.microphone().closed]).toEqual(['off', 1]);
    t.talk();
    t.dictation.letGo('w1');
    expect(t.sign()!.is).toBe('working');
  });

  it('you left while the system asked: it listens only if you’re back within a second, and nothing is written down', () => {
    for (const back of [true, false]) {
      const t = setup();
      t.dictation.start(A);
      t.dictation.blur('w1');
      vi.advanceTimersByTime(60_000);
      t.microphone().heard.started();
      t.microphone().heard.samples(sound());
      vi.advanceTimersByTime(FOCUS_MS - 1);
      expect(t.sign()!.is).toBe('listening');
      if (back) t.dictation.focus('w1');
      vi.advanceTimersByTime(1);
      expect([t.sign()!.is, t.microphone().closed, t.given.length, kept() > 0]).toEqual(back ? ['listening', 0, 0, true] : ['off', 1, 0, false]);
      for (let i = 0; i < 120; i++) {
        vi.advanceTimersByTime(500);
        t.microphone().heard.samples(sound());
      }
      expect(t.sign()!.is).toBe(back ? 'listening' : 'off');
      t.dictation.cancel('w1');
    }
    // Not back, and it ends in that second: the same, whatever ends it.
    for (const end of [(d: Dictation) => d.done('w1'), (d: Dictation) => d.letGo('w1'), (d: Dictation) => d.blur('w1'), (d: Dictation) => d.lock()]) {
      const t = setup();
      t.dictation.start(A);
      t.dictation.blur('w1');
      t.microphone().heard.started();
      t.microphone().heard.samples(sound());
      end(t.dictation);
      expect([t.sign()!.is, t.microphone().closed, t.given.length, kept()]).toEqual(['off', 1, 0, 0]);
    }
    // Back before it opens: as if you'd never left.
    const t = setup();
    t.dictation.start(A);
    t.dictation.blur('w1');
    t.dictation.focus('w1');
    t.microphone().heard.started();
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(FOCUS_MS / 2);
      t.microphone().heard.samples(sound());
    }
    expect(t.sign()!.is).toBe('listening');
  });
});

describe('limits', () => {
  it('a microphone that’s never opened or refused: said after two minutes, and no window is held up any longer', () => {
    const t = setup();
    t.dictation.start(A);
    vi.advanceTimersByTime(ASK_MS - 1);
    expect([t.sign()!.is, t.dictation.start(B)]).toEqual(['asking', 'busy']);
    vi.advanceTimersByTime(1);
    expect([t.sign(), t.microphone().closed]).toEqual([{ is: 'failed', why: 'missing', kept: false, left: '' }, 1]);
    // Once it's open that's over.
    t.dictation.start(B);
    vi.advanceTimersByTime(ASK_MS - 1000);
    t.microphone().heard.started();
    for (let i = 0; i < 30; i++) {
      t.microphone().heard.samples(sound());
      vi.advanceTimersByTime(100);
    }
    expect(t.sign('w2')!.is).toBe('listening');
  });

  it('a microphone that goes silent without a word, or never sends any: five seconds and a bit, and what was heard is written down', () => {
    // A busy computer is late with it: as long as the microphone's view waits (dictation-page.test.ts).
    expect(STALL_MS).toBeGreaterThanOrEqual(5000);
    const t = setup();
    t.talk(1);
    vi.advanceTimersByTime(STALL_MS + LATE_MS - 1);
    expect(t.sign()!.is).toBe('listening');
    t.microphone().heard.samples(sound(0));
    vi.advanceTimersByTime(STALL_MS + LATE_MS - 1);
    expect(t.sign()!.is).toBe('listening');
    vi.advanceTimersByTime(1);
    expect([t.sign()!.is, t.microphone().closed, t.given.length]).toEqual(['working', 1, 1]);
    const u = setup();
    u.dictation.start(A);
    u.microphone().heard.started();
    vi.advanceTimersByTime(STALL_MS + LATE_MS);
    expect([u.sign(), u.microphone().closed]).toEqual([{ is: 'failed', why: 'nothing', kept: false, left: '' }, 1]);
  });

  it('a quit that’s called off: dictation works again', () => {
    const t = setup();
    t.dictation.quit();
    expect(t.dictation.start(A)).toBe('no');
    t.dictation.stay();
    expect(t.dictation.start(A)).toBe('started');
  });
});

describe('when there’s nothing to write down', () => {
  it.each<[string, DictationSign, (t: ReturnType<typeof setup>) => void]>([
    ['the system refuses the microphone', { is: 'failed', why: 'refused', kept: false, left: '' }, (t) => (t.dictation.start(A), t.microphone().heard.failed('refused'))],
    ['there’s no microphone', { is: 'failed', why: 'missing', kept: false, left: '' }, (t) => (t.dictation.start(A), t.microphone().heard.failed('missing'))],
    ['the view crashes as it opens', { is: 'failed', why: 'missing', kept: false, left: '' }, (t) => (t.dictation.start(A), t.microphone().heard.failed('gone'))],
    ['nothing was heard', { is: 'failed', why: 'nothing', kept: false, left: '' }, (t) => (t.dictation.start(A), t.microphone().heard.started(), t.microphone().heard.samples(sound(0)), t.done())],
    ['nothing was heard, and it has a name', { is: 'failed', why: 'nothing', kept: false, left: '', microphone: 'Yeti Nano' }, (t) => (t.dictation.start(A), t.microphone().heard.named('Yeti Nano'), t.microphone().heard.started(), t.microphone().heard.samples(sound(0)), t.done())],
    ['it has a name, and has gone', { is: 'failed', why: 'missing', kept: false, left: '' }, (t) => (t.dictation.start(A), t.microphone().heard.named('Yeti Nano'), t.microphone().heard.failed('gone'))],
    ['not one sample came', { is: 'failed', why: 'nothing', kept: false, left: '' }, (t) => (t.dictation.start(A), t.microphone().heard.started(), t.done())],
  ])('%s: closed, wiped, said, and no engine is asked', (_what, sign, go) => {
    const t = setup();
    go(t);
    expect([t.sign(), t.microphone().closed, t.given.length, kept(), t.dictation.busy]).toEqual([sign, 1, 0, 0, false]);
    expect(t.dictation.again('w1')).toBe(false);
    // The line goes by itself.
    vi.advanceTimersByTime(KEPT_MS);
    expect(t.sign()).toEqual({ is: 'off' });
    // And Try again is a new start.
    expect(t.dictation.start(A)).toBe('started');
  });

  it('no view can be made, or it says no as it’s made', () => {
    const t = setup();
    t.world.throws = true;
    t.dictation.start(A);
    expect(t.sign()).toEqual({ is: 'failed', why: 'missing', kept: false, left: '' });
    const u = setup();
    u.world.atOnce = (heard) => heard.failed('refused');
    u.dictation.start(A);
    expect([u.sign(), u.microphone().closed]).toEqual([{ is: 'failed', why: 'refused', kept: false, left: '' }, 1]);
  });

  it('only a piece with no sound at all isn’t given to the engine; a whisper is, and it says whether it’s words', async () => {
    // Around the limit: 3 of 32768 is under it, 4 is over.
    expect([3 / 32768 < QUIET, 4 / 32768 < QUIET]).toEqual([true, false]);
    for (const [value, given] of [[0, 1], [3, 1], [4, 2], [9, 2], [300, 2]] as const) {
      const t = setup();
      t.talk(5);
      for (let i = 0; i < 200; i++) t.microphone().heard.samples(new Int16Array(1600).fill(value));
      t.done();
      // The piece with the talk in it, and the rest, in pieces, if it has any sound.
      expect(t.given.length >= given && (given > 1 || t.given.length === 1), `${value}: ${t.given.length}`).toBe(true);
      const lengths = t.given.reduce((sum, p) => sum + p.samples.length, 0);
      if (given === 2) expect(lengths, String(value)).toBe(25 * DICTATION_RATE);
    }
  });

  it('an engine that writes no words for any of it: nothing heard, and nothing kept', async () => {
    for (const speech of [true, false]) {
      const t = setup();
      t.talk(5);
      t.done();
      t.given[0]!.says('  ', speech);
      await settle();
      expect([t.sign(), t.words, kept()]).toEqual([{ is: 'failed', why: 'nothing', kept: false, left: '' }, [], 0]);
      expect(t.dictation.again('w1')).toBe(false);
    }
  });
});

/** The engine writes words for some noise. Without speech in the sound they aren't put in the box, and they're offered: it may have been a whisper. */
describe('words with no speech behind them', () => {
  it('that’s all there is: nothing heard, the sound is wiped, and they go in the box if you say so', async () => {
    const t = setup();
    t.talk(12);
    t.done();
    t.given[0]!.says('No', false);
    t.given[1]!.says('more.', false);
    await settle();
    expect([t.words, t.sign(), kept()]).toEqual([[], { is: 'failed', why: 'nothing', kept: false, left: 'No more.' }, 0]);
    expect(t.dictation.again('w2')).toBe(false);
    expect(t.dictation.again('w1')).toBe(true);
    expect([t.words, t.sign(), t.given.length, vi.getTimerCount()]).toEqual([[[A, 'No more.']], { is: 'off' }, 2, 0]);
    expect(t.dictation.again('w1')).toBe(false);
  });

  const part = async (second: string, speech: boolean) => {
    const t = setup();
    t.talk(12);
    t.done();
    t.given[0]!.says('Hello.');
    t.given[1]!.says(second, speech);
    await settle();
    return t;
  };

  it('between or after others: those go in, it says that part was left out, and it goes in after them if you say so', async () => {
    const t = await part('No.', false);
    expect([t.words, t.sign(), kept()]).toEqual([[[A, 'Hello.']], { is: 'failed', why: 'part', kept: false, left: 'No.' }, 0]);
    expect(t.dictation.again('w1')).toBe(true);
    expect([t.words, t.sign(), vi.getTimerCount()]).toEqual([[[A, 'Hello.'], [A, 'No.']], { is: 'off' }, 0]);
  });

  it('a pause that gave no words isn’t worth one', async () => {
    const t = await part('', false);
    expect([t.words, t.sign()]).toEqual([[[A, 'Hello.']], { is: 'off' }]);
  });

  it('they go after two minutes, with Esc, with another chat, with a new dictation and when Chord quits: nothing of them is put', async () => {
    for (const end of [() => void vi.advanceTimersByTime(KEPT_MS), (t) => t.dictation.cancel('w1'), (t) => t.dictation.moved('w1', 'another'), (t) => t.dictation.sleep(), (t) => t.dictation.quit()] as ((t: Awaited<ReturnType<typeof part>>) => void)[]) {
      const t = await part('No.', false);
      end(t);
      expect([t.sign(), t.dictation.again('w1'), t.words.length]).toEqual([{ is: 'off' }, false, 1]);
    }
    const t = await part('No.', false);
    expect(t.dictation.start(B)).toBe('started');
    expect([t.sign(), t.dictation.again('w1'), t.words.length]).toEqual([{ is: 'off' }, false, 1]);
  });

  it('a box that ends it as the words land: nothing more is shown of it', async () => {
    const t = setup();
    const put = t.deps.put;
    t.deps.put = (...said) => {
      put(...said);
      t.dictation.cancelAll();
    };
    t.talk(12);
    t.done();
    t.given[0]!.says('Hello.');
    t.given[1]!.says('No.', false);
    await settle();
    expect([t.words.length, t.sign(), t.dictation.again('w1'), vi.getTimerCount()]).toEqual([1, { is: 'off' }, false, 0]);
  });

  it('the box can’t take them: they’re still offered. It couldn’t take the first ones: those come first', async () => {
    const boom = () => {
      throw new Error('boom');
    };
    const t = await part('No.', false);
    const put = t.deps.put;
    t.deps.put = boom;
    expect([t.dictation.again('w1'), t.sign()!.is]).toEqual([false, 'failed']);
    t.deps.put = put;
    expect([t.dictation.again('w1'), t.words.length]).toEqual([true, 2]);
    const u = setup();
    const take = u.deps.put;
    u.deps.put = boom;
    u.talk(12);
    u.done();
    u.given[0]!.says('Hello.');
    u.given[1]!.says('No.', false);
    await settle();
    expect(u.sign()).toEqual({ is: 'failed', why: 'engine', kept: true, left: '' });
    u.deps.put = take;
    u.dictation.again('w1');
    expect([u.words, u.sign()]).toEqual([[[A, 'Hello.']], { is: 'failed', why: 'part', kept: false, left: 'No.' }]);
  });
});

describe('its box goes before it’s written down (#861)', () => {
  const ways: [string, (t: ReturnType<typeof setup>) => void][] = [
    ['another chat', (t) => t.dictation.moved('w1', 'another')],
    ['the panel closed', (t) => t.dictation.moved('w1', null)],
    ['its window gone', (t) => t.dictation.gone('w1')],
    [
      'it can’t be shown any more',
      (t) => {
        t.deps.show = () => {
          throw new Error('gone');
        };
        t.microphone().heard.samples(sound());
        // (With the microphone closed already, the next thing that's shown.)
        t.dictation.gone('w1');
      },
    ],
  ];
  it.each(ways)('%s, at any moment: the microphone closes at once, and what you said is its chat’s', async (_what, goes) => {
    for (const moment of ['listening', 'the last samples on their way', 'writing it down', 'failed, with the audio kept']) {
      const t = setup();
      t.talk(15);
      if (moment !== 'listening') t.dictation.done('w1');
      if (moment.startsWith('writing') || moment.startsWith('failed')) t.microphone().heard.finished();
      if (moment.startsWith('failed')) t.given.forEach((piece) => piece.fails());
      await settle();
      goes(t);
      expect([t.microphone().closed, t.dictation.busy, t.dictation.writes], moment).toEqual([1, false, true]);
      const { heard } = t.microphone();
      heard.samples(sound());
      heard.finished();
      // (Those that failed are asked again.)
      const asked = t.given.filter(({ session }) => session === t.given.at(-1)!.session);
      expect(asked.map(({ piece }) => piece), moment).toEqual([0, 1]);
      asked[1]!.says('Two.');
      await settle();
      expect([t.late, t.rested.mock.calls.length], moment).toEqual([[], 0]);
      asked[0]!.says('One.');
      await settle();
      expect([t.words, t.late, t.rested.mock.calls.length, kept(), t.dictation.writes, vi.getTimerCount()], moment).toEqual([[], [[A, { was: '', text: 'One. Two.' }]], 1, 0, false, 0]);
    }
  });

  it('with nothing heard, or words that were only offered: nothing comes of it', async () => {
    const moments: ((t: ReturnType<typeof setup>) => void | Promise<void>)[] = [
      (t) => void t.dictation.start(A),
      // You left while the system asked.
      (t) => {
        t.dictation.start(A);
        t.dictation.blur('w1');
        t.microphone().heard.started();
        t.microphone().heard.samples(sound());
      },
      async (t) => {
        t.talk(1);
        t.done();
        t.given[0]!.says('No.', false);
        await settle();
      },
    ];
    for (const arrive of moments) {
      const t = setup();
      await arrive(t);
      t.dictation.moved('w1', null);
      await settle();
      expect([t.sign(), t.words, t.late, t.dictation.writes, kept(), vi.getTimerCount(), t.microphone().closed]).toEqual([{ is: 'off' }, [], [], false, 0, 0, 1]);
    }
  });

  it('you talk in the next chat at once: each has its own words, whichever is done first', async () => {
    for (const first of [0, 1]) {
      const t = setup();
      t.talk(1);
      t.dictation.moved('w1', 'c2');
      const next = { window: 'w1', chat: 'c2' };
      t.talk(1, next);
      // That one's ✕ is its own.
      t.dictation.moved('w1', 'c2');
      t.done();
      expect(t.given.map(({ session }) => session)).toEqual([1, 2]);
      t.given[first]!.says(first ? 'Two.' : 'One.');
      await settle();
      t.given[1 - first]!.says(first ? 'One.' : 'Two.');
      await settle();
      expect([t.words, t.late, t.sign(), t.rested.mock.calls.length]).toEqual([[[next, 'Two.']], [[A, { was: '', text: 'One.' }]], { is: 'off' }, 1]);
    }
    const t = setup();
    t.talk(1);
    t.dictation.moved('w1', 'c2');
    t.talk(1, { window: 'w1', chat: 'c2' });
    t.dictation.cancel('w1');
    t.given[0]!.says('One.');
    await settle();
    expect([t.words, t.late]).toEqual([[], [[A, { was: '', text: 'One.' }]]]);
  });

  it('a piece fails: it’s asked once more, and then all of it is there', async () => {
    const t = setup();
    t.talk(25);
    t.dictation.moved('w1', null);
    t.given[0]!.says('One.');
    t.given[1]!.fails();
    await settle();
    expect(t.given).toHaveLength(3);
    t.given[2]!.says('Three.');
    await settle();
    expect(t.given.slice(3).map(({ session, piece }) => [session, piece])).toEqual([[2, 1]]);
    expect(t.writer.finish).toHaveBeenLastCalledWith(2);
    t.given[3]!.says('Two.');
    await settle();
    expect([t.late, t.rested.mock.calls.length, kept()]).toEqual([[[A, { was: '', text: 'One. Two. Three.' }]], 1, 0]);
  });

  it('and fails again: that’s said, and the rest is there all the same', async () => {
    for (const [problem, why] of [['crashed', 'engine'], ['memory', 'memory']] as const) {
      const t = setup();
      t.talk(25);
      t.dictation.moved('w1', null);
      t.given[0]!.says('One.');
      t.given[1]!.fails(problem);
      t.given[2]!.says('Three.');
      await settle();
      t.given[3]!.fails(problem);
      await settle();
      expect([t.late, t.rested.mock.calls.length, kept()]).toEqual([[[A, why], [A, { was: '', text: 'One. Three.' }]], 1, 0]);
    }
  });

  it('dictation is turned off, or Chord quits: over', async () => {
    for (const end of [(d: Dictation) => d.cancelAll(), (d: Dictation) => d.quit()]) {
      const t = setup();
      t.talk(15);
      t.dictation.moved('w1', null);
      end(t.dictation);
      expect([kept(), t.dictation.writes, t.rested.mock.calls.length, vi.getTimerCount()]).toEqual([0, false, 1, 0]);
      for (const piece of t.given) piece.says('late');
      await settle();
      expect([t.words, t.late]).toEqual([[], []]);
    }
  });

  it.each<[string, string[], boolean, { was: string; text: string } | null]>([
    ['the rest, tidied', [' I think it costs', ' um five dollars now'], true, { was: '', text: '$5 now.' }],
    ['as it’s said', [' I think it costs', ' um five dollars now'], false, { was: '', text: 'um five dollars now' }],
    ['not if what it depends on had come', [' It costs a hundred and', ' five dollars now'], true, { was: '', text: 'five dollars now.' }],
    ['nor if that changes', [' I think um it costs', ' five dollars now'], true, { was: '', text: 'five dollars now.' }],
    ['nor with a web address', [' Go to example', ' dot com now'], true, { was: '', text: 'dot com now' }],
    ['with its last period', [' I think it costs', ' five dollars for the other'], true, { was: '', text: '$5 for the other.' }],
    ['nothing but a hesitation', [' I think that was it', ' um um um um.'], true, null],
    ['none had come', ['', ' It’s five dollars now'], true, { was: '', text: 'It’s $5 now' }],
    ['a word that’s cut in two is whole', [' one two thr', 'ee four'], false, { was: 'thr', text: 'three four' }],
    ['and so is its price', [' It costs $1', '00 or so'], false, { was: '$1', text: '$100 or so' }],
    ['a comma alone is nothing', [' one two', ', three'], false, { was: '', text: 'three' }],
    ['nor is a period', [' One two', '.'], false, null],
    ['all of it had come', [' One', ''], true, null],
  ])('words as you talk: what came is there, and the rest comes. %s', async (_what, [came, rest], tidies, late) => {
    const t = setup({ takes: 'steps' });
    t.world.tidies = tidies;
    t.talk(2);
    t.given[0]!.says(came!);
    await settle();
    t.dictation.moved('w1', null);
    // It isn't done, and what's shown stays.
    expect([t.words, t.sign()]).toEqual(came ? [[[A, `+${came.trim()}`]], { is: 'off', stopped: true }] : [[], { is: 'off' }]);
    t.given[1]!.says(rest!);
    for (const piece of t.given.slice(2)) piece.says('');
    await settle();
    expect([t.words.length, t.late, t.rested.mock.calls.length]).toEqual([came ? 1 : 0, late ? [[A, late]] : [], 1]);
  });

  describe('its window is gone, with words on their way to its box', () => {
    /** Three steps' words have gone there, and it has saved so many of them. */
    const threeSent = async (saved: number | null) => {
      const t = setup({ takes: 'steps' });
      t.talk(6);
      for (const [i, text] of [' Hello', ' there,', ' every'].entries()) t.given[i]!.says(text);
      await settle();
      expect(t.words.length).toBe(3);
      if (saved !== null) t.dictation.has('w1', saved);
      // Another window's is nobody's, and what's saved stays saved.
      t.dictation.has('w2', 3);
      t.dictation.has('w1', 0);
      if (saved === 3) t.dictation.has('w1', 1);
      return t;
    };
    const ends = async (t: ReturnType<typeof setup>) => {
      for (const given of t.given.slice(3)) given.says(given === t.given[3] ? 'one' : '');
      await settle();
      expect([kept(), t.rested.mock.calls.length]).toEqual([0, 1]);
      return t.late;
    };

    it.each<[number | null, { was: string; text: string }]>([
      [null, { was: '', text: 'Hello there, everyone' }],
      [1, { was: '', text: 'there, everyone' }],
      [3, { was: 'every', text: 'everyone' }],
      [9, { was: '', text: 'Hello there, everyone' }],
    ])('it had saved %s of the three: the rest is kept', async (saved, words) => {
      const t = await threeSent(saved);
      t.dictation.gone('w1');
      expect(await ends(t)).toEqual([[A, words]]);
      // Its sign can't be shown any more, and that says it first.
      const u = await threeSent(saved);
      u.deps.show = () => {
        throw new Error('gone');
      };
      u.microphone().heard.samples(sound());
      u.dictation.gone('w1');
      expect(await ends(u)).toEqual([[A, words]]);
    });

    it('what the last dictation’s box had saved, heard late, says nothing of this one’s', async () => {
      const t = setup({ takes: 'steps' });
      t.talk(3);
      t.given[0]!.says(' Old');
      t.given[1]!.says(' words');
      await settle();
      t.done();
      for (const given of t.given.slice(2)) given.says('');
      await settle();
      const before = t.given.length;
      t.talk(3);
      t.given[before]!.says(' New');
      t.given[before + 1]!.says(' ones');
      await settle();
      t.dictation.has('w1', 2);
      t.dictation.gone('w1');
      for (const given of t.given.slice(before + 2)) given.says('');
      await settle();
      expect(t.late).toEqual([[A, { was: '', text: 'New ones' }]]);
    });

    it('words the box couldn’t take once count when they’re there', async () => {
      const t = setup({ takes: 'steps' });
      t.talk(6);
      const { put } = t.deps;
      t.given[0]!.says(' Hello');
      await settle();
      t.deps.put = () => {
        throw new Error('another chat is open');
      };
      t.given[1]!.says(' there,');
      await settle();
      t.done();
      await settle();
      t.deps.put = put;
      const before = t.given.length;
      expect(t.dictation.again('w1')).toBe(true);
      t.given[before]!.says(' every');
      await settle();
      expect(t.words.map(([, words]) => words)).toEqual(['+Hello', '+ there,', '+ every']);
      // (The one that didn't go had a number too.)
      t.dictation.has('w1', 4);
      t.dictation.gone('w1');
      for (const given of t.given.slice(before + 1)) given.says(given === t.given[before + 1] ? 'one' : '');
      await settle();
      expect(t.late).toEqual([[A, { was: 'every', text: 'everyone' }]]);
    });

    it('the panel closed, or another chat: the box saves as it goes, so nothing is there twice', async () => {
      for (const chat of [null, 'another']) {
        const t = await threeSent(1);
        t.dictation.moved('w1', chat);
        expect(await ends(t)).toEqual([[A, { was: 'every', text: 'everyone' }]]);
      }
    });

    it('and another model writes the rest: from what it had saved on', async () => {
      const t = await threeSent(1);
      t.done();
      t.given[3]!.fails('memory');
      await settle();
      t.world.takes = 'pieces';
      const before = t.given.length;
      t.dictation.gone('w1');
      expect(t.given.slice(before).map((p) => p.samples.length)).toEqual([6 * DICTATION_RATE - stepEnd(0)]);
      t.given.at(-1)!.says('There, everyone.');
      await settle();
      expect(t.late).toEqual([[A, { was: '', text: 'There, everyone.' }]]);
    });
  });

  describe('another model is the one that’s used by then', () => {
    /** Two steps of it in the box, the third failed. */
    const twoIn = async () => {
      const t = setup({ takes: 'steps' });
      t.talk(6);
      t.given[0]!.says(' Hello');
      t.given[1]!.says(' there');
      await settle();
      t.done();
      t.given[2]!.fails('memory');
      await settle();
      expect([t.sign(), t.words]).toEqual([{ is: 'failed', why: 'memory', kept: true, left: '' }, [[A, '+Hello'], [A, '+ there']]]);
      t.given.length = 0;
      return t;
    };
    const REST = 6 * DICTATION_RATE - stepEnd(1);

    it('it writes what the box hasn’t, and that’s what’s kept: never again what is in the chat’s text', async () => {
      const t = await twoIn();
      t.world.takes = 'pieces';
      t.dictation.moved('w1', null);
      expect(t.given.map((p) => [p.piece, p.samples.length])).toEqual([[0, REST]]);
      t.given[0]!.says('Everyone, all of you.');
      await settle();
      expect([t.late, t.words.length, kept(), t.rested.mock.calls.length]).toEqual([[[A, { was: '', text: 'Everyone, all of you.' }]], 2, 0, 1]);
    });

    it('it was writing all of it anew as the box went: the same', async () => {
      const t = await twoIn();
      t.world.takes = 'pieces';
      expect(t.dictation.again('w1')).toBe(true);
      expect(t.given.map((p) => p.samples.length)).toEqual([6 * DICTATION_RATE]);
      t.dictation.moved('w1', null);
      expect(t.given.slice(1).map((p) => p.samples.length)).toEqual([REST]);
      // What becomes of the first of them now is nobody's.
      expect(t.writer.cancel).toHaveBeenLastCalledWith(t.given[0]!.session);
      t.given[0]!.fails();
      await settle();
      t.given[1]!.says('Everyone.');
      await settle();
      expect([t.late, t.words.length, kept()]).toEqual([[[A, { was: '', text: 'Everyone.' }]], 2, 0]);
    });

    it('and back to the first one, after that failed too: from the step after those in the box, with the sound before it', async () => {
      const t = await twoIn();
      t.world.takes = 'pieces';
      t.dictation.again('w1');
      t.given[0]!.fails('memory');
      await settle();
      t.given.length = 0;
      t.world.takes = 'steps';
      t.dictation.moved('w1', null);
      expect(t.given.map((p) => p.piece)).toEqual(t.given.map((_, i) => i + 2));
      expect(t.given[0]!.before!.length).toBe(stepEnd(1) + LEAD);
      // (Whether it's speech goes by the steps before it too, and you were talking then.)
      for (const given of t.given) given.says({ 2: ' every', 3: 'one' }[given.piece] ?? '', false);
      await settle();
      expect([t.late, t.words.length, kept()]).toEqual([[[A, { was: '', text: 'everyone' }]], 2, 0]);
    });

    it('it writes all of it anew, in steps, and is ten seconds behind as it begins: that isn’t said', async () => {
      const t = setup();
      t.talk(LAG_SECONDS + 4);
      t.done();
      for (const given of t.given) given.fails();
      await settle();
      t.given.length = 0;
      t.world.takes = 'steps';
      expect(t.dictation.again('w1')).toBe(true);
      t.given[0]!.says(' Hello');
      await settle();
      expect(t.sign()).toEqual({ is: 'working' });
      t.dictation.cancel('w1');
    });

    it('the first one wrote when you stop, and nothing is in the box yet: all of it', async () => {
      const t = setup();
      t.talk(4);
      t.done();
      t.given[0]!.fails();
      await settle();
      t.given.length = 0;
      t.world.takes = 'steps';
      t.dictation.moved('w1', null);
      expect(t.given[0]!.piece).toBe(0);
      for (const given of t.given) given.says({ 0: ' Hello', 1: ' there' }[given.piece] ?? '');
      await settle();
      expect([t.late, t.words, kept()]).toEqual([[[A, { was: '', text: 'Hello there' }]], [], 0]);
    });

    it('there’s none any more: it’s said that not all of it could be written, what had come is in the chat, and no sound stays', async () => {
      for (const moment of ['failed', 'still listening', 'it had begun to write all of it anew']) {
        const t = setup({ takes: 'steps' });
        t.talk(6);
        t.given[0]!.says(' Hello');
        t.given[1]!.fails('cant');
        await settle();
        if (moment !== 'still listening') t.done();
        await settle();
        if (moment.startsWith('it had')) {
          t.world.takes = 'pieces';
          t.dictation.again('w1');
          t.given.at(-1)!.fails('cant');
          await settle();
        }
        t.given.length = 0;
        t.world.model = false;
        t.dictation.moved('w1', null);
        await settle();
        expect([t.late, t.given.length, t.words, kept(), t.rested.mock.calls.length, vi.getTimerCount()], moment).toEqual([[[A, 'engine']], 0, [[A, '+Hello']], 0, 1, 0]);
      }
    });
  });

  it('it had failed already as its box goes: that’s tried once more, and no more', async () => {
    for (const shown of [true, false]) {
      const t = setup();
      t.talk(25);
      if (shown) t.dictation.done('w1');
      if (shown) t.microphone().heard.finished();
      t.given[0]!.says('One.');
      t.given[1]!.fails();
      await settle();
      expect(t.sign(), 'the line is there, or you’re still talking').toMatchObject({ is: shown ? 'failed' : 'listening' });
      t.dictation.moved('w1', null);
      const again = t.given.slice(2).find(({ piece }) => piece === 1)!;
      for (const given of t.given.slice(2)) if (given !== again) given.says('Three.');
      again.fails();
      await settle();
      expect([t.late.map(([, what]) => (typeof what === 'string' ? what : what.text.slice(0, 4))), t.dictation.writes, kept(), t.given.filter(({ piece }) => piece === 1).length]).toEqual([['engine', 'One.'], false, 0, 2]);
    }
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
    expect([t.sign(), kept(), t.dictation.busy]).toEqual([{ is: 'failed', why, kept: true, left: '' }, 25 * DICTATION_RATE, false]);
    // What the third says now is too late: it's asked again with the rest.
    t.given[2]!.says('late');
    await settle();
    expect(t.dictation.again('w2')).toBe(false);
    expect(t.dictation.again('w1')).toBe(true);
    expect(t.dictation.again('w1')).toBe(false);
    expect(t.sign()).toEqual({ is: 'working' });
    expect(t.writer.warm).toHaveBeenLastCalledWith(2);
    expect(t.writer.finish).toHaveBeenLastCalledWith(2);
    // Only what isn't written down, under another number, and the microphone stays closed.
    expect(t.given.slice(3).map((p) => [p.session, p.piece])).toEqual([[2, 1], [2, 2]]);
    // (Compared as bytes: one by one, 400,000 samples take a second, and five on a busy machine.)
    t.given.slice(3).forEach(({ samples }, i) => expect(Buffer.compare(Buffer.from(samples.buffer), Buffer.from(t.given[i + 1]!.samples.buffer))).toBe(0));
    expect(t.microphones).toHaveLength(1);
    t.given[4]!.says('Three.');
    t.given[3]!.says('Two.');
    await settle();
    expect([t.words, kept(), t.sign()!.is]).toEqual([[[A, 'One. Two. Three.']], 0, 'off']);
  });

  it('another model is used by then: it writes all of it down anew, in place of what came', async () => {
    const t = setup({ takes: 'steps' });
    t.talk(4);
    t.given[0]!.says(' Hello their');
    await settle();
    t.done();
    t.given[1]!.fails('memory');
    await settle();
    expect([t.sign(), t.words]).toEqual([{ is: 'failed', why: 'memory', kept: true, left: '' }, [[A, '+Hello their']]]);
    t.world.takes = 'pieces';
    const before = t.given.length;
    expect(t.dictation.again('w1')).toBe(true);
    expect(t.given.slice(before).map((p) => [p.piece, p.samples.length])).toEqual([[0, 4 * DICTATION_RATE]]);
    t.given[before]!.says('Hello there, all of you.');
    await settle();
    expect([t.words.at(-1), t.sign(), kept()]).toEqual([[A, '=Hello there, all of you.'], { is: 'off' }, 0]);

    // The other way round, with nothing in the box yet: it goes there when it's all in.
    const u = setup();
    u.talk(4);
    u.done();
    u.given[0]!.fails();
    await settle();
    u.world.takes = 'steps';
    u.dictation.again('w1');
    const steps = u.given.slice(1);
    expect(steps.length).toBeGreaterThan(3);
    steps[0]!.says(' Hello');
    await settle();
    expect(u.words).toEqual([]);
    for (const step of steps.slice(1)) step.says(step === steps[1] ? ' there' : '');
    await settle();
    expect([u.words, u.sign()]).toEqual([[[A, 'Hello there']], { is: 'off' }]);

    // It has no words for it: what had come stays. Words with no speech behind them are offered after that.
    for (const left of ['', 'Mm.']) {
      const v = setup({ takes: 'steps' });
      v.talk(4);
      v.given[0]!.says(' Hello');
      await settle();
      v.done();
      v.given[1]!.fails();
      await settle();
      v.world.takes = 'pieces';
      v.dictation.again('w1');
      v.given.at(-1)!.says(left, false);
      await settle();
      expect([v.words, v.sign()]).toEqual([[[A, '+Hello']], left ? { is: 'failed', why: 'part', kept: false, left } : { is: 'off' }]);
    }
  });

  it('a speech model is being fetched: the sound is kept till it’s here, and two minutes more; not if it never comes', async () => {
    const fails = async (t: ReturnType<typeof setup>) => {
      t.talk(2);
      t.done();
      t.given[0]!.fails('cant');
      await settle();
    };
    const t = setup();
    await fails(t);
    t.world.coming = true;
    vi.advanceTimersByTime(3.5 * KEPT_MS);
    expect([t.sign()!.is, kept()]).toEqual(['failed', 2 * DICTATION_RATE]);
    t.world.coming = false;
    t.dictation.arrived();
    vi.advanceTimersByTime(KEPT_MS - 1);
    expect([t.sign()!.is, kept()]).toEqual(['failed', 2 * DICTATION_RATE]);
    vi.advanceTimersByTime(1);
    expect([t.sign()!.is, kept(), vi.getTimerCount()]).toEqual(['off', 0, 0]);
    // However slowly it comes: an hour at most.
    const slow = setup();
    await fails(slow);
    slow.world.coming = true;
    vi.advanceTimersByTime(MOST_KEPT_MS - KEPT_MS);
    expect([slow.sign()!.is, kept()]).toEqual(['failed', 2 * DICTATION_RATE]);
    vi.advanceTimersByTime(KEPT_MS);
    expect([slow.sign()!.is, kept()]).toEqual(['off', 0]);
    // Since it first failed, however often it's tried again.
    const often = setup();
    await fails(often);
    often.world.coming = true;
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(MOST_KEPT_MS / 3 - 1000);
      expect(often.dictation.again('w1'), String(i)).toBe(true);
      often.given.at(-1)!.fails('cant');
      await settle();
    }
    expect(often.sign()!.is).toBe('failed');
    vi.advanceTimersByTime(KEPT_MS);
    expect([often.sign()!.is, kept()]).toEqual(['off', 0]);
    const u = setup();
    await fails(u);
    u.world.coming = true;
    vi.advanceTimersByTime(KEPT_MS);
    u.world.coming = false;
    vi.advanceTimersByTime(KEPT_MS);
    expect([u.sign()!.is, kept()]).toEqual(['off', 0]);
    // Words that are offered don't wait for a model.
    const offered = setup();
    offered.talk(2);
    offered.done();
    offered.given[0]!.says('Yeah.', false);
    await settle();
    offered.world.coming = true;
    vi.advanceTimersByTime(KEPT_MS - 1);
    expect(offered.sign()).toMatchObject({ is: 'failed', why: 'nothing', left: 'Yeah.' });
    vi.advanceTimersByTime(1);
    expect(offered.sign()).toEqual({ is: 'off' });
    // With nothing kept, or nothing at all, it's nobody's.
    u.dictation.arrived();
    expect(vi.getTimerCount()).toBe(0);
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
    expect(t.sign()).toEqual({ is: 'failed', why: 'engine', kept: true, left: '' });
    t.dictation.again('w1');
    expect(t.given.slice(1).map((p) => p.piece)).toEqual([0, 1, 2]);
  });

  it('once it has failed, what the other pieces say changes nothing', async () => {
    const t = setup();
    t.talk(25);
    t.done();
    await settle();
    t.given[1]!.fails('memory');
    t.given[0]!.fails('crashed');
    await settle();
    expect(t.sign()).toEqual({ is: 'failed', why: 'memory', kept: true, left: '' });
  });

  it('the computer locks while it’s being written down, or has failed: nothing changes', async () => {
    const t = setup();
    t.talk();
    t.done();
    const writing = t.log.length;
    t.dictation.lock();
    t.dictation.blur('w1');
    t.dictation.done('w1');
    expect([t.log.length, t.given.length]).toEqual([writing, 1]);
    t.given[0]!.fails();
    await settle();
    const failed = t.log.length;
    await vi.advanceTimersByTimeAsync(KEPT_MS - 1);
    t.dictation.lock();
    t.dictation.blur('w1');
    t.dictation.done('w1');
    expect([t.log.length, t.sign()]).toEqual([failed, { is: 'failed', why: 'engine', kept: true, left: '' }]);
    // Its two minutes didn't start again.
    await vi.advanceTimersByTimeAsync(1);
    expect(t.sign()).toEqual({ is: 'off' });
  });

  it('two pieces that fail while you talk: the first reason is the one that’s said', async () => {
    const t = setup();
    t.talk(25);
    t.given[0]!.fails('memory');
    t.given[1]!.fails('crashed');
    await settle();
    t.done();
    expect(t.sign()).toEqual({ is: 'failed', why: 'memory', kept: true, left: '' });
  });

  it('the computer sleeps after it has failed: the audio goes now, since two minutes may not run while it sleeps', async () => {
    const t = setup();
    t.talk();
    t.done();
    t.given[0]!.fails();
    await settle();
    t.dictation.sleep();
    expect([kept(), t.sign(), vi.getTimerCount()]).toEqual([0, { is: 'off' }, 0]);
  });

  it('a piece fails while you talk, and then it sleeps: nothing is kept', async () => {
    const t = setup();
    t.talk(12);
    t.given[0]!.fails();
    await settle();
    expect(t.sign()!.is).toBe('listening');
    t.dictation.sleep();
    expect([t.microphone().closed, kept(), t.sign(), vi.getTimerCount()]).toEqual([1, 0, { is: 'off' }, 0]);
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
      expect(t.dictation.start(B)).toBe('busy');
      // Nothing is shown there by the session: the answer says it, and goes when the box says so.
      expect([t.sign('w2'), t.sign(), t.microphones.length]).toEqual([undefined, before, 1]);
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
    expect(t.dictation.start({ window: 'w1', chat: 'c2' })).toBe('no');
    expect([t.sign()!.is, t.microphones.length]).toEqual(['listening', 1]);
  });

  it('one that failed gives way: its audio is wiped and its line goes first', async () => {
    const t = setup();
    t.talk();
    t.done();
    t.given[0]!.fails();
    await settle();
    expect(t.dictation.start(B)).toBe('started');
    expect([t.sign(), t.sign('w2'), kept()]).toEqual([{ is: 'off' }, { is: 'asking' }, 0]);
    expect(t.dictation.again('w1')).toBe(false);
    // The first's two minutes are gone with it: they'd have run out a minute from now.
    await vi.advanceTimersByTimeAsync(KEPT_MS - 1);
    expect(t.sign('w2')).toEqual({ is: 'asking' });
  });
});

/** Each outward call that throws, at each moment it's made: the microphone closes, what was heard is written down without the box, and the next dictation works. */
describe('when what’s outside throws', () => {
  const boom = () => {
    throw new Error('boom');
  };
  it.each(['asking', 'listening', 'working', 'failed', 'off'] as const)('the box can’t show *%s*', async (is) => {
    const t = setup();
    const show = t.deps.show;
    t.deps.show = (place, sign) => (sign.is === is ? boom() : show(place, sign));
    const started = t.dictation.start(A);
    expect(started).toBe(is === 'asking' ? 'no' : 'started');
    if (is === 'asking') expect(t.microphones).toHaveLength(0);
    else {
      t.microphone().heard.started();
      t.microphone().heard.samples(sound());
      t.done();
      for (const piece of t.given) piece[is === 'failed' ? 'fails' : 'says']('crashed');
      await settle();
      expect(t.microphone().closed).toBe(1);
    }
    // A failure that can't be said is tried once more.
    if (is === 'failed') t.given.at(-1)!.says('One.');
    await settle();
    expect([kept(), t.dictation.writes, vi.getTimerCount()]).toEqual([0, false, 0]);
    expect([t.words.length, t.late.length]).toEqual({ asking: [0, 0], listening: [0, 0], working: [0, 1], failed: [0, 1], off: [1, 0] }[is]);
    t.deps.show = show;
    expect(t.dictation.start(B)).toBe('started');
  });

  it('a box that calls back as it’s told: one microphone, and the dictation it started is the one that goes on', () => {
    const t = setup();
    t.talk();
    const show = t.deps.show;
    let again = true;
    t.deps.show = (place, sign) => {
      show(place, sign);
      if (sign.is === 'off' && again) {
        again = false;
        t.dictation.start(B);
      }
    };
    t.dictation.cancel('w1');
    expect([t.microphones.length, t.microphones[0]!.closed, t.microphones[1]!.closed, t.sign(), t.sign('w2')]).toEqual([2, 1, 0, { is: 'off' }, { is: 'asking' }]);
    // The same while a failed one gives way to a start: only one of the two starts.
    const u = setup();
    u.dictation.start(A);
    u.microphone().heard.failed('refused');
    const shown = u.deps.show;
    again = true;
    u.deps.show = (place, sign) => {
      shown(place, sign);
      if (sign.is === 'off' && again) {
        again = false;
        u.dictation.start(B);
      }
    };
    expect(u.dictation.start(A)).toBe('no');
    expect(u.microphones.filter((m) => m.closed === 0)).toHaveLength(1);
    // And one that ends it as it's told that it's asking, or listening.
    for (const at of ['asking', 'listening'] as const) {
      vi.clearAllTimers();
      const v = setup();
      const tell = v.deps.show;
      v.deps.show = (place, sign) => {
        tell(place, sign);
        if (sign.is === at) v.dictation.cancelAll();
      };
      v.dictation.start(A);
      v.microphones[0]?.heard.started();
      expect([v.microphones.filter((m) => m.closed === 0).length, v.dictation.busy, v.writer.warm.mock.calls.length, vi.getTimerCount()], at).toEqual([0, false, 0, 0]);
    }
  });

  it('a box that starts another and then throws: the other one goes on', () => {
    const t = setup();
    const show = t.deps.show;
    t.dictation.start(A);
    t.deps.show = (place, sign) => {
      show(place, sign);
      if (sign.is !== 'listening' || place.window !== 'w1') return;
      t.dictation.cancelAll();
      t.dictation.start(B);
      throw new Error('boom');
    };
    t.microphones[0]!.heard.started();
    expect([t.dictation.busy, t.microphones.map((m) => m.closed), t.sign('w2')]).toEqual([true, [1, 0], { is: 'asking' }]);
    t.dictation.cancel('w2');
    expect(t.dictation.busy).toBe(false);
  });

  it('a microphone that says it’s finished as it’s asked: what that comes to is the last thing shown', () => {
    const t = setup();
    t.dictation.start(A);
    t.microphone().heard.started();
    t.microphone().finish = () => void t.microphone().heard.finished();
    t.dictation.done('w1');
    expect(t.sign()).toEqual({ is: 'failed', why: 'nothing', kept: false, left: '' });
  });

  it('the same with sound to write down: it says it’s being written down', () => {
    const t = setup();
    t.talk();
    t.microphone().finish = () => void t.microphone().heard.finished();
    t.dictation.done('w1');
    expect([t.sign(), t.given.length, t.microphone().closed]).toEqual([{ is: 'working' }, 1, 1]);
    // Or that ends it: nothing is shown after that.
    const u = setup();
    u.talk();
    u.microphone().finish = () => void u.dictation.cancel('w1');
    u.dictation.done('w1');
    expect([u.sign(), u.dictation.busy]).toEqual([{ is: 'off' }, false]);
  });

  it('one that starts another in the same box as the last one ends: the new one’s sign stays', () => {
    const t = setup();
    t.talk();
    let again = true;
    t.writer.cancel.mockImplementation(() => {
      if (!again) return;
      again = false;
      t.dictation.start(A);
    });
    t.dictation.cancel('w1');
    expect([t.microphones.map((m) => m.closed), t.sign()]).toEqual([[1, 0], { is: 'asking' }]);
    // And one that ends twice: the box that’s told it’s listening ends it, starts another there, and then throws.
    const u = setup();
    const show = u.deps.show;
    u.dictation.start(A);
    u.deps.show = (place, sign) => {
      show(place, sign);
      if (sign.is !== 'listening') return;
      u.deps.show = show;
      u.dictation.cancelAll();
      u.dictation.start(A);
      throw new Error('boom');
    };
    u.microphones[0]!.heard.started();
    expect([u.microphones.map((m) => m.closed), u.sign(), u.writer.cancel.mock.calls.length]).toEqual([[1, 0], { is: 'asking' }, 1]);
  });

  it('Try again: the box can’t show it, or the writer can’t be told that was all', async () => {
    for (const what of ['show', 'finish'] as const) {
      const t = setup();
      t.talk();
      t.done();
      t.given[0]!.fails();
      await settle();
      const show = t.deps.show;
      if (what === 'show') t.deps.show = boom;
      else t.writer.finish.mockImplementation(boom);
      expect(t.dictation.again('w1'), what).toBe(what === 'finish');
      t.deps.show = show;
      t.given[1]!.says('words');
      await settle();
      expect([t.given.length, t.words.length, t.late.length, kept(), t.dictation.writes, vi.getTimerCount()], what).toEqual([2, what === 'finish' ? 1 : 0, what === 'finish' ? 0 : 1, 0, false, 0]);
    }
  });

  it('the level can’t be shown any more, in the middle: closed, and what was heard is its chat’s', async () => {
    const t = setup();
    t.talk();
    t.deps.show = boom;
    t.microphone().heard.samples(sound());
    expect([t.microphone().closed, t.dictation.busy]).toEqual([1, false]);
    t.given[0]!.says('One.');
    await settle();
    expect([t.late, kept()]).toEqual([[[A, { was: '', text: 'One.' }]], 0]);
  });

  it.each(['warm', 'finish', 'cancel', 'write'] as const)('the writer’s %s', async (what) => {
    const t = setup();
    t.writer[what].mockImplementation(boom);
    t.talk(12);
    expect(t.microphone().closed).toBe(0);
    t.done();
    await settle();
    if (what === 'write') {
      expect([t.sign(), kept()]).toEqual([{ is: 'failed', why: 'engine', kept: true, left: '' }, 12 * DICTATION_RATE]);
      t.dictation.cancel('w1');
    } else {
      for (const piece of t.given) piece.says('words');
      await settle();
      expect(t.words).toHaveLength(1);
    }
    expect([t.microphone().closed, kept(), t.dictation.busy, t.sign()]).toEqual([1, 0, false, { is: 'off' }]);
    // And cancelled in the middle.
    t.talk();
    t.dictation.cancel('w1');
    expect([t.microphone().closed, kept(), t.dictation.busy]).toEqual([1, 0, false]);
  });

  it('the microphone’s finish and close', () => {
    const t = setup();
    t.talk();
    t.microphone().finish = boom;
    t.microphone().close = boom;
    t.dictation.done('w1');
    vi.advanceTimersByTime(LAST_MS + LATE_MS);
    t.microphone().heard.samples(sound());
    expect([t.given.length, kept()]).toEqual([1, DICTATION_RATE]);
  });

  it('the box can’t take the words: they’re kept, and Try again puts them there, with nothing written down again', async () => {
    const t = setup();
    const put = t.deps.put;
    t.deps.put = boom;
    t.talk();
    t.done();
    t.given[0]!.says('words');
    await settle();
    expect([t.sign(), kept()]).toEqual([{ is: 'failed', why: 'engine', kept: true, left: '' }, DICTATION_RATE]);
    t.deps.put = put;
    expect(t.dictation.again('w1')).toBe(true);
    await settle();
    expect([t.words, t.given.length, kept(), t.sign()]).toEqual([[[A, 'words']], 1, 0, { is: 'off' }]);
  });
});

describe('the gate', () => {
  it('a packaged build has a session only once dictation is released', () => {
    const { deps } = setup();
    expect(Dictation.make(deps, { packaged: true }) !== null).toBe(DICTATION_RELEASED);
    expect(Dictation.make(deps, { packaged: false })).toBeInstanceOf(Dictation);
  });

  it('the words go where it was started, whatever becomes of what it was given', async () => {
    const t = setup();
    const place = { ...A };
    t.talk(1, place);
    place.chat = 'another';
    place.window = 'another';
    t.done();
    t.given[0]!.says('words');
    await settle();
    expect([t.words, t.sign()]).toEqual([[[A, 'words']], { is: 'off' }]);
  });

  it('a window that may not, or a Chord that’s quitting: no sign, no microphone', () => {
    const t = setup();
    t.world.may = false;
    expect(t.dictation.start(A)).toBe('no');
    t.world.may = true;
    t.dictation.quit();
    expect(t.dictation.start(A)).toBe('no');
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

describe('a model that writes when you stop', () => {
  it.each([
    [true, 'I think it costs $5 for the other [.]'],
    [false, 'I think um it costs five dollars for the other'],
  ])('its words are tidied: %s', async (tidies, writes) => {
    const t = setup();
    t.world.tidies = tidies;
    // In two pieces, and the price is in both.
    t.talk(DICTATION_PIECE_SECONDS + 2);
    t.done();
    expect(t.given).toHaveLength(2);
    t.given[0]!.says('I think um it costs five');
    t.given[1]!.says('dollars for the other');
    await settle();
    expect([t.words, t.sign()]).toEqual([[[A, writes]], { is: 'off' }]);
  });
});

describe('words as you talk', () => {
  /** Sound for `n` steps: the first is 0.7 s, then 1.12 s each. */
  const seconds = (n: number) => Math.ceil((stepEnd(n - 1) / DICTATION_RATE) * 10) / 10;
  const steps = () => setup({ takes: 'steps' });

  it('its model isn’t loaded yet: that’s said, until it is; not with one that writes when you stop', () => {
    for (const takes of ['steps', 'pieces', 'all'] as const) {
      const t = setup({ takes });
      t.writer.ready = false;
      t.talk(2);
      const waits = () => (t.sign() as { waits?: true }).waits ?? false;
      expect([takes, t.sign()!.is, waits()]).toEqual([takes, 'listening', takes === 'steps']);
      t.writer.ready = true;
      t.microphone().heard.samples(sound());
      expect([takes, t.sign()!.is, waits()]).toEqual([takes, 'listening', false]);
      t.dictation.cancelAll();
    }
  });

  it('each step goes to the engine as it comes, with what came before it, and its words to the box at once, in order', async () => {
    const t = steps();
    t.talk(seconds(3));
    expect(t.given.map(({ piece, samples, before }) => [piece, samples.length, before!.length])).toEqual([
      [0, stepEnd(0) + LEAD, 0],
      [1, STEP, stepEnd(0) + LEAD],
      [2, STEP, stepEnd(1) + LEAD],
    ]);
    t.given[0]!.says(' The quick');
    await settle();
    expect(t.words).toEqual([[A, '+The quick']]);
    expect(t.sign()).toMatchObject({ is: 'listening' });
    // Out of order it waits.
    t.given[2]!.says(' over');
    await settle();
    expect(t.words).toHaveLength(1);
    t.given[1]!.says('est fox');
    await settle();
    expect(t.words.slice(1)).toEqual([[A, '+est fox'], [A, '+ over']]);
    t.done();
    // The rest of the sound, and silence for the last word to be over.
    expect(t.given.length).toBeGreaterThan(3);
    for (const given of t.given.slice(3)) given.says('');
    await settle();
    expect([t.sign(), t.words.length]).toEqual([{ is: 'off' }, 3]);
  });

  it('the last words come after you’re done, and then it’s over', async () => {
    const t = steps();
    t.talk(1);
    t.given[0]!.says(' One');
    t.done();
    expect(t.sign()).toEqual({ is: 'working' });
    for (const [i, given] of t.given.slice(1).entries()) {
      await settle();
      expect(t.sign()).toEqual({ is: 'working' });
      given.says(i === 0 ? ' two.' : '');
    }
    await settle();
    expect([t.words, t.sign()]).toEqual([[[A, '+One'], [A, '+ two.']], { is: 'off' }]);
    expect(t.log.filter((line) => line.startsWith('finish'))).toHaveLength(1);
  });

  it('cancelled, while it listens or writes the last of it: what came is taken out again; with nothing there, nothing is', async () => {
    const t = steps();
    t.talk(1);
    t.dictation.cancel('w1');
    expect(t.words).toEqual([]);
    for (const done of [false, true]) {
      t.talk(1);
      t.given.at(-1)!.says(' Hello');
      await settle();
      if (done) t.done();
      t.words.length = 0;
      t.dictation.cancel('w1');
      expect([t.words, t.sign()]).toEqual([[[A, '-']], { is: 'off' }]);
    }
    // What another end leaves stays: the key that stops everything, another chat.
    for (const end of [() => t.dictation.cancelAll(), () => t.dictation.moved('w1', 'c2')]) {
      t.talk(1);
      t.given.at(-1)!.says(' Hello');
      await settle();
      t.words.length = 0;
      end();
      expect([t.words, t.sign()]).toEqual([[], { is: 'off', stopped: true }]);
    }
  });

  it('a step that fails: what came stays, Try again goes on from there, and closing the line takes nothing out', async () => {
    const t = steps();
    t.talk(seconds(3));
    t.given[0]!.says(' One');
    t.given[1]!.fails();
    t.given[2]!.says(' three');
    await settle();
    expect(t.words).toEqual([[A, '+One']]);
    t.done();
    expect(t.sign()).toMatchObject({ is: 'failed', why: 'engine', kept: true });
    const before = t.given.length;
    expect(t.dictation.again('w1')).toBe(true);
    const again = t.given.slice(before);
    expect([again[0]!.piece, again[0]!.before!.length]).toEqual([1, stepEnd(0) + LEAD]);
    again[0]!.says(' two');
    for (const given of again.slice(1)) given.says(given.piece === 2 ? ' three' : '');
    await settle();
    expect([t.words, t.sign()]).toEqual([[[A, '+One'], [A, '+ two'], [A, '+ three']], { is: 'off' }]);

    t.talk(seconds(2));
    t.given.at(-2)!.says(' One');
    t.given.at(-1)!.fails();
    await settle();
    t.done();
    t.words.length = 0;
    t.dictation.cancel('w1');
    expect(t.words).toEqual([]);
  });

  it('a space the model ends with isn’t left there', async () => {
    const t = steps();
    t.talk(seconds(2));
    t.done();
    t.given[0]!.says(' One ');
    for (const given of t.given.slice(1)) given.says('');
    await settle();
    expect(t.words.at(-1)).toEqual([A, '=One']);
  });

  it('ended before you’re done: the box is as it was, but for who turns it off, goes to another chat or quits', async () => {
    for (const [end, stays] of [
      [(d: Dictation) => d.cancel('w1'), false],
      [(d: Dictation) => d.cancelAll(), true],
      [(d: Dictation) => d.moved('w1', 'another'), true],
      [(d: Dictation) => d.moved('w1', null), true],
      [(d: Dictation) => d.quit(), true],
    ] as const) {
      const t = steps();
      t.talk(seconds(2));
      t.given[0]!.says(' One');
      await settle();
      end(t.dictation);
      expect([t.words, t.sign()]).toEqual([[[A, '+One'], ...(stays ? [] : [[A, '-']])], { is: 'off', ...(stays && { stopped: true }) }]);
    }
  });

  it('you left while the system asked: what’s written in that second is nowhere, whatever ends it, and there as soon as you’re back', async () => {
    const left = async () => {
      const t = steps();
      t.dictation.start(A);
      t.dictation.blur('w1');
      const { heard } = t.microphone();
      heard.started();
      for (let more = stepEnd(0); more > 0; more -= 1600) heard.samples(new Int16Array(1600).fill(3000));
      t.given[0]!.says(' One');
      await settle();
      expect(t.words).toEqual([]);
      return t;
    };
    for (const end of [() => void vi.advanceTimersByTime(FOCUS_MS), (d: Dictation) => d.done('w1'), (d: Dictation) => d.letGo('w1'), (d: Dictation) => d.blur('w1'), (d: Dictation) => d.lock(), (d: Dictation) => d.cancel('w1'), (d: Dictation) => d.cancelAll(), (d: Dictation) => d.moved('w1', 'another'), (d: Dictation) => d.moved('w1', null), (d: Dictation) => d.quit()]) {
      const t = await left();
      end(t.dictation);
      expect([t.words, t.sign()]).toEqual([[], { is: 'off' }]);
    }
    const t = await left();
    t.dictation.focus('w1');
    expect([t.words, t.sign()!.is]).toEqual([[[A, '+One']], 'listening']);
  });

  it('cancelled by the one who’s told of the words, as they’re put: they’re taken back', async () => {
    const t = steps();
    t.talk(seconds(2));
    const { put } = t.deps;
    t.deps.put = (...all) => (put(...all), t.dictation.cancel('w1'));
    t.given[0]!.says(' One');
    await settle();
    expect([t.words, t.sign()]).toEqual([[[A, '+One'], [A, '-']], { is: 'off' }]);
  });

  it('with no speech in ten seconds its words wait, and are offered after; a word that comes a step late counts', async () => {
    const t = steps();
    t.talk(seconds(13));
    t.given[0]!.says(' Mm.', false);
    t.given[1]!.says('', true);
    // Nine steps after it, and then the tenth.
    for (let i = 2; i <= 10; i++) t.given[i]!.says(i === 10 ? ' late' : '', false);
    t.given[11]!.says(' Yeah.', false);
    t.given[12]!.says('', false);
    t.done();
    for (const given of t.given.slice(13)) given.says('', false);
    await settle();
    expect([t.words, t.sign()]).toEqual([[[A, '+late']], { is: 'failed', why: 'part', kept: false, left: 'Mm. Yeah.' }]);
    expect(t.dictation.again('w1')).toBe(true);
    expect(t.words.at(-1)).toEqual([A, '+ Mm. Yeah.']);
  });

  it.each<[string, number[], number | null]>([
    ['three running that take longer than they last', [900, 1200, 1200, 1200], 3],
    ['two, a quick one, and two', [900, 1200, 1200, 500, 1200, 1200], null],
    ['one that takes three times as long', [900, 3400], 1],
    ['the first, which may have waited for the engine', [9000, 900], null],
  ])('too slow for words as you talk: %s', async (_what, times, at) => {
    const t = steps();
    t.talk(seconds(times.length));
    for (const [i, took] of times.entries()) {
      t.given[i]!.says(` ${i}`, true, took);
      await settle();
      t.microphone().heard.samples(sound());
      expect(Boolean((t.sign() as { slow?: boolean }).slow), String(i)).toBe(at !== null && i >= at);
    }
    // It goes on, and says so to the end and after it: the words are all there.
    t.done();
    for (const given of t.given.slice(times.length)) given.says('', false, 500);
    expect(t.sign()).toEqual(at === null ? { is: 'working' } : { is: 'working', slow: true });
    await settle();
    expect([t.sign(), t.words.length]).toEqual([at === null ? { is: 'off' } : { is: 'off', slow: true }, times.length]);
  });

  it.each<[string, (t: ReturnType<typeof steps>) => void | Promise<void>]>([
    ['never answers', () => {}],
    ['answered once, and no more', (t) => t.given[0]!.says(' One')],
    ['is gone', (t) => t.given[0]!.fails('crashed')],
    ['has no memory', (t) => t.given[0]!.fails('memory')],
  ])('the engine %s while you talk: ten seconds on, the box says it’s too slow; what came stays, and the rest is kept', async (_what, happens) => {
    const t = steps();
    t.talk(seconds(2));
    const came = t.given[0]!;
    await happens(t);
    await settle();
    const said = t.words.length;
    const slow = () => Boolean((t.sign() as { slow?: boolean }).slow);
    let behind = 0;
    for (let i = 0; !slow() && i < 200; i++, behind += 0.1) t.microphone().heard.samples(sound());
    expect([t.sign()!.is, slow()]).toEqual(['listening', true]);
    expect(behind).toBeGreaterThan(LAG_SECONDS - 3);
    expect(behind).toBeLessThan(LAG_SECONDS);
    t.done();
    for (const given of t.given.filter((g) => g !== came)) given.fails('slow');
    await settle();
    expect(t.sign()).toMatchObject({ is: 'failed', kept: true });
    expect(t.words).toHaveLength(said);
    // Try again writes only what isn't, and says where it ended.
    const before = t.given.length;
    expect(t.dictation.again('w1')).toBe(true);
    const again = t.given.slice(before);
    expect(again[0]!.piece).toBe(said);
    for (const given of again) given.says(given === again[0] ? ' more' : '');
    await settle();
    expect(t.words.at(-1)![1]).toMatch(/more/);
    expect(t.sign()!.is).toBe('off');
  });

  it('ten seconds behind as the engine loads, and then they catch up: it isn’t said any more. One that’s slow for each stays so', async () => {
    for (const took of [300, 1200]) {
      const t = steps();
      t.talk(seconds(1));
      for (let i = 0; i < LAG_SECONDS * 10; i++) t.microphone().heard.samples(sound());
      expect(t.sign()).toMatchObject({ is: 'listening', slow: true });
      const slow: boolean[] = [];
      for (let i = 0; i < t.given.length; i++) {
        t.given[i]!.says(` ${i}`, true, i === 0 ? 11_000 : took);
        await settle();
        if (i === t.given.length - 1) break;
        t.microphone().heard.samples(sound());
        slow.push('slow' in t.sign()!);
      }
      // Till they're no more than two steps behind.
      expect(slow.indexOf(false)).toBe(took === 300 ? slow.lastIndexOf(true) + 1 : -1);
      if (took === 300) expect(slow.length - slow.indexOf(false)).toBeLessThan(5);
      t.done();
      expect('slow' in t.sign()!).toBe(took !== 300);
      t.dictation.cancel('w1');
    }
  });

  it('you’re done while they’re far behind: it’s said as the rest is written, till they’ve caught up', async () => {
    const t = steps();
    t.talk(LAG_SECONDS + 2);
    t.done();
    expect(t.sign()).toEqual({ is: 'working', slow: true });
    const signs: boolean[] = [];
    for (const given of t.given.slice(0, -1)) {
      given.says(' a', true, 300);
      await settle();
      expect(t.sign()!.is).toBe('working');
      signs.push('slow' in t.sign()!);
    }
    expect(signs.indexOf(false)).toBeGreaterThan(5);
    expect(signs.lastIndexOf(true)).toBe(signs.indexOf(false) - 1);
    expect(signs.length - signs.indexOf(false)).toBeLessThan(4);
  });

  it('you’ve chosen what to do about it: it isn’t said any more, however slow the rest is', async () => {
    const t = steps();
    t.talk(seconds(6));
    for (const given of t.given.slice(0, 4)) given.says(' a', true, 2000);
    await settle();
    t.microphone().heard.samples(sound());
    expect(t.sign()).toMatchObject({ is: 'listening', slow: true });
    t.dictation.chose('w2');
    t.dictation.chose('w1');
    t.microphone().heard.samples(sound());
    expect('slow' in t.sign()!).toBe(false);
    for (let i = 0; i < (LAG_SECONDS + 2) * 10; i++) t.microphone().heard.samples(sound());
    expect('slow' in t.sign()!).toBe(false);
    t.done();
    for (const given of t.given.slice(4)) given.says('', false, 9000);
    await settle();
    expect(t.sign()).toEqual({ is: 'off' });
    // While it’s written to its end.
    t.talk(seconds(6));
    t.done();
    for (const given of t.given.slice(-5, -3)) given.says(' a', true, 9000);
    for (const given of t.given.filter((g) => g.session === 2).slice(0, 4)) given.says(' a', true, 2000);
    await settle();
    expect(t.sign()).toEqual({ is: 'working', slow: true });
    t.dictation.chose('w1');
    expect(t.sign()).toEqual({ is: 'working' });
  });

  it('it’s found out only as it’s written to its end', async () => {
    const t = steps();
    t.talk(seconds(4));
    t.done();
    for (const given of t.given.slice(0, 4)) given.says(' a', true, 2000);
    await settle();
    expect(t.sign()).toEqual({ is: 'working', slow: true });
  });

  it('what stays is tidied as it ends, once: what showed as you talked is as it came', async () => {
    const t = steps();
    t.talk(1);
    // A price in two steps: nobody could know at the first.
    t.given[0]!.says(' It costs less than$');
    t.done();
    for (const given of t.given.slice(1)) given.says(given.piece === 1 ? '6.' : '', given.piece === 1);
    await settle();
    expect([t.words.map(([, text]) => text), t.sign()]).toEqual([['+It costs less than$', '+6.', '=It costs less than $6.'], { is: 'off' }]);
  });

  it.each([
    ['tidied', true, '=I think that it costs $5 for them [.]'],
    ['not tidied, as you chose', false, null],
  ])('%s: what you said, once it ends', async (_what, tidies, whole) => {
    const t = steps();
    t.world.tidies = tidies;
    t.talk(seconds(2));
    // As it was when you started.
    t.world.tidies = !tidies;
    t.given[0]!.says(' I think that');
    t.given[1]!.says(' it um costs');
    t.done();
    for (const given of t.given.slice(2)) given.says(given.piece === 2 ? ' five dollars for them' : '');
    await settle();
    expect([t.words.map(([, text]) => text), t.sign()]).toEqual([['+I think that', '+ it um costs', '+ five dollars for them', ...(whole ? [whole] : [])], { is: 'off' }]);
  });

  it('a period alone is worth the whole once more, and there’s none where words are offered to come after it', async () => {
    for (const offered of [false, true]) {
      const t = steps();
      t.talk(seconds(12));
      t.given[0]!.says(' I saw that it is the other thing');
      for (const given of t.given.slice(1)) given.says('', false);
      t.done();
      for (const given of t.given.slice(12)) given.says(offered && given.piece === 12 ? ' and they um want five dollars' : '', false);
      await settle();
      expect(t.words.map(([, text]) => text)).toEqual(['+I saw that it is the other thing', ...(offered ? [] : ['=I saw that it is the other thing [.]'])]);
      if (offered) expect(t.sign()).toMatchObject({ is: 'failed', why: 'part', left: 'and they want $5' });
    }
  });

  it('nothing but noise: nothing in the box, and its words are offered', async () => {
    const t = steps();
    t.talk(1);
    t.done();
    for (const given of t.given) given.says([' Ye', 'ah.'][given.piece] ?? '', false);
    await settle();
    expect([t.words, t.sign()]).toEqual([[], { is: 'failed', why: 'nothing', kept: false, left: 'Yeah.' }]);
    expect(t.dictation.again('w1')).toBe(true);
    expect(t.words).toEqual([[A, 'Yeah.']]);
  });

  it('a box that isn’t there as they land: kept, and Try again puts them in', async () => {
    const t = steps();
    const { put } = t.deps;
    t.deps.put = () => {
      throw new Error('gone');
    };
    t.talk(seconds(2));
    t.given[0]!.says(' One');
    await settle();
    t.deps.put = put;
    t.given[1]!.says(' two');
    t.done();
    expect(t.sign()).toMatchObject({ is: 'failed', why: 'engine', kept: true });
    const before = t.given.length;
    t.dictation.again('w1');
    for (const given of t.given.slice(before)) given.says(given.piece === 1 ? ' two' : '');
    await settle();
    expect(t.words.map(([, text]) => text).join('')).toBe('+One+ two');
  });

  it('a box that ends it as a word lands: nothing more is put', async () => {
    const t = steps();
    const { put } = t.deps;
    t.deps.put = (...args) => {
      put(...args);
      t.dictation.cancelAll();
    };
    t.talk(seconds(2));
    t.given[1]!.says(' two');
    await settle();
    t.given[0]!.says(' One');
    await settle();
    expect([t.words, t.sign()]).toEqual([[[A, '+One']], { is: 'off', stopped: true }]);

    // The same as Try again puts them in: what was left out isn't offered for a dictation that's over.
    t.talk(seconds(2));
    t.deps.put = () => {
      throw new Error('gone');
    };
    const [noise, said] = t.given.slice(2);
    noise!.says(' Mm.', false);
    said!.says(' One');
    for (const given of t.given.slice(4)) given.says('', false);
    t.done();
    for (const given of t.given.slice(4)) given.says('', false);
    await settle();
    expect(t.sign()).toMatchObject({ is: 'failed', why: 'engine' });
    // Still no box.
    const tries = t.given.length;
    t.dictation.again('w1');
    for (const given of t.given.slice(tries)) given.says('', false);
    await settle();
    expect(t.sign()).toMatchObject({ is: 'failed', why: 'engine', kept: true });
    // All of it is written down by now.
    t.dictation.again('w1');
    expect(t.sign()).toMatchObject({ is: 'failed', why: 'engine', kept: true });
    t.deps.put = () => t.dictation.cancelAll();
    t.dictation.again('w1');
    await settle();
    expect(t.sign()).toEqual({ is: 'off', stopped: true });
  });

  it.each([
    ['', ' The', 'The'],
    ['The', ' fox', ' fox'],
    ['The fo', 'x', 'x'],
    ['The ', ' fox', 'fox'],
    ['less than', '$600', ' $600'],
    ['less', ' than$600 or', ' than $600 or'],
    ['US', '$600', '$600'],
  ])('after “%s”, “%s” is “%s”', (said, text, words) => expect(follow(said, text)).toBe(words));
});

describe('the steps', () => {
  const copy = (length: number) => {
    const all = Int16Array.from({ length }, (_, i) => (i % 30_000) + 1);
    return (from: number, to: number) => all.slice(from, to);
  };
  it('half a second of silence on either side: the first word and the last are whole', () => expect([LEAD, TAIL]).toEqual([8000, 8000]));

  it('together they’re all of the sound, once, after half a second of silence and with at least that after it', () => {
    for (const length of [1, 1600, stepEnd(0) - 1, stepEnd(0), stepEnd(0) + 1, stepEnd(3) - TAIL, stepEnd(3) - TAIL + 1, stepEnd(3), 8 * DICTATION_RATE]) {
      const parts: Int16Array[] = [];
      for (let n = 0; stepCame(n, length, true); n++) parts.push(stepSound(n, length, copy(length)).samples);
      const all = Int16Array.from(parts.flatMap((part) => [...part]));
      expect([...all.subarray(0, LEAD)].every((sample) => sample === 0)).toBe(true);
      expect(Buffer.compare(Buffer.from(all.slice(LEAD, LEAD + length).buffer), Buffer.from(copy(length)(0, length).buffer))).toBe(0);
      const after = all.subarray(LEAD + length);
      expect(after.every((sample) => sample === 0)).toBe(true);
      expect([after.length >= TAIL, after.length < TAIL + STEP]).toEqual([true, true]);
    }
    expect(stepCame(0, 0, true)).toBe(false);
  });

  it('each is there once all of it has come, and what came before goes back five steps', () => {
    expect([stepCame(0, stepEnd(0) - 1, false), stepCame(0, stepEnd(0), false), stepCame(1, stepEnd(0), false)]).toEqual([false, true, false]);
    const length = 20 * DICTATION_RATE;
    const sound = copy(length);
    // All the steps' own sound, one after the other.
    const whole = new Int16Array(length);
    let to = 0;
    for (let n = 0; n < 12; n++) {
      const { samples, before } = stepSound(n, length, sound);
      // The frames of a step start before its own sound, so it goes back to where the fifth last one's do.
      expect(Buffer.compare(Buffer.from(before.buffer), Buffer.from(whole.slice(Math.max(0, n - 5) * STEP, to).buffer)), String(n)).toBe(0);
      whole.set(samples, to);
      to += samples.length;
    }
  });
});
