/**
 * Main's side of the speech engine on this computer (S21, main/dictation/engine.ts), with a fake engine: the tags, the
 * time limits, the one retry, memory, ending. dictation-engine.sim.test.ts has many orders of all of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AFTER_MS, DictationEngine, EngineError, engineSays, IDLE_MS, LOAD_MS, mostTokens, PIECE_MS, type EnginePiece, type Written } from '../../src/main/dictation/engine';

/** The test's own list of tokens: each letter is its character's number, and 0 isn't in it. */
const tokens = (text: string) => Uint16Array.from(text, (c) => c.charCodeAt(0));

/** One engine that was started, driven by the test. */
class Fake {
  given: EnginePiece[] = [];
  told = false;
  gone = false;
  constructor(
    readonly say: (message: unknown) => void,
    private readonly ended: () => void,
  ) {}
  ready = () => this.say({ says: 'ready' });
  words = (text: string, p = this.given.at(-1)!, speech = true) => this.say({ says: 'tokens', session: p.session, piece: p.piece, tokens: tokens(text), speech });
  forgot = 0;
  die = () => {
    this.gone = true;
    this.ended();
  };
}

function setup({ endsWhenTold = true } = {}) {
  const engines: Fake[] = [];
  const suspected: number[] = [];
  const world = { low: false as boolean | ((loaded: boolean) => boolean), cantStart: false, diesAtOnce: false, endsWhenTold };
  const engine = new DictationEngine({
    cant: () => void suspected.push(engines.length),
    lowMemory: (loaded) => (typeof world.low === 'function' ? world.low(loaded) : world.low),
    words: (said) => (said.includes(0) ? null : String.fromCharCode(...said)),
    start: (said, ended) => {
      if (world.cantStart) throw new Error('no');
      const fake = new Fake(said, ended);
      engines.push(fake);
      if (world.diesAtOnce) fake.die();
      return {
        send: (p) => {
          if (fake.gone) throw new Error('gone');
          fake.given.push(p);
        },
        forget: () => void fake.forgot++,
        end: () => {
          fake.told = true;
          if (world.endsWhenTold && !fake.gone) queueMicrotask(fake.die);
        },
      };
    },
  });
  return { engine, engines, world, suspected, last: () => engines.at(-1)! };
}

const piece = (session: number, n: number): EnginePiece => ({ session, piece: n, samples: new Int16Array(8000).fill(session * 10 + n) });
const settle = () => vi.advanceTimersByTimeAsync(0);
/** A promise's outcome, as a word: its text, its problem, or that it's still open. */
function outcome(p: Promise<Written>) {
  const o = { is: 'open' };
  p.then(
    ({ text, speech }) => (o.is = `${speech ? 'words' : 'no speech'}: ${text}`),
    (e: unknown) => (o.is = e instanceof EngineError ? e.problem : `not an EngineError: ${String(e)}`),
  );
  return o;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('the speech engine, from main', () => {
  it('started by the first piece, which waits until it’s loaded; then one piece at a time, in order', async () => {
    const t = setup();
    expect(t.engine.running).toBe(false);
    const a = outcome(t.engine.write(piece(1, 0)));
    const b = outcome(t.engine.write(piece(1, 1)));
    expect(t.engines).toHaveLength(1);
    expect([t.last().given, t.engine.ready]).toEqual([[], false]);
    t.last().ready();
    expect([t.last().given, t.engine.ready]).toEqual([[piece(1, 0)], true]);
    t.last().words('one');
    await settle();
    expect([a.is, b.is]).toEqual(['words: one', 'open']);
    expect(t.last().given).toHaveLength(2);
    t.last().words('two');
    await settle();
    expect(b.is).toBe('words: two');
    expect(t.engines).toHaveLength(1);
  });

  it('warmed while you talk: loaded before the first piece, and never two', async () => {
    const t = setup();
    t.engine.warm(1);
    t.engine.warm(1);
    expect(t.engines).toHaveLength(1);
    t.last().ready();
    void outcome(t.engine.write(piece(1, 0)));
    expect(t.engines).toHaveLength(1);
    expect(t.last().given).toHaveLength(1);
  });

  it.each<[string, unknown]>([
    ['nothing', null],
    ['a word', 'words'],
    ['an object', {}],
    ['no numbers', { says: 'tokens' }],
    ['text', { says: 'tokens', session: 3, piece: 1, text: 'hello' }],
    ['an array', { says: 'tokens', session: 3, piece: 1, tokens: [104], speech: true }],
    ['one that isn’t in the list', { says: 'tokens', session: 3, piece: 1, tokens: Uint16Array.of(104, 0), speech: true }],
    ['more than the piece could hold', { says: 'tokens', session: 3, piece: 1, tokens: new Uint16Array(mostTokens(8000) + 1).fill(104), speech: true }],
    ['nothing about speech', { says: 'tokens', session: 3, piece: 1, tokens: tokens('x') }],
    ['something else about speech', { says: 'tokens', session: 3, piece: 1, tokens: tokens('x'), speech: 1 }],
    ['another piece’s', { says: 'tokens', session: 3, piece: 0, tokens: tokens('x'), speech: true }],
    ['another session’s', { says: 'tokens', session: 2, piece: 1, tokens: tokens('x'), speech: true }],
    ['that it couldn’t do another', { says: 'failed', session: 2, piece: 1 }],
    ['that it’s ready, again', { says: 'ready' }],
    ['that it can’t start, when it has', { says: 'cant' }],
  ])('an engine that says what it can’t now is ended, and the piece goes to a new one: %s', async (_what, message) => {
    const t = setup();
    const a = outcome(t.engine.write(piece(3, 1)));
    const broken = t.last();
    broken.ready();
    broken.say(message);
    expect(broken.told).toBe(true);
    broken.words('not any more', piece(3, 1));
    await settle();
    expect(a.is).toBe('open');
    expect(t.engines).toHaveLength(2);
    t.last().ready();
    t.last().words('mine');
    await settle();
    expect(a.is).toBe('words: mine');
  });

  it('as many tokens as the piece could hold are its words', async () => {
    const t = setup();
    expect([0, 8000, 160_000].map(mostTokens)).toEqual([10, 23, 260]);
    const a = outcome(t.engine.write(piece(1, 0)));
    t.last().ready();
    t.last().words('x'.repeat(23));
    await settle();
    expect(a.is).toBe(`words: ${'x'.repeat(23)}`);
  });

  it('a second answer to a piece ends it, also while the next one is being done', async () => {
    const t = setup();
    const a = outcome(t.engine.write(piece(1, 0)));
    const b = outcome(t.engine.write(piece(1, 1)));
    t.last().ready();
    t.last().words('one');
    t.last().words('one again', piece(1, 0));
    expect(t.engines[0]!.told).toBe(true);
    await settle();
    t.last().ready();
    t.last().words('two');
    await settle();
    expect([a.is, b.is, t.engines.length]).toEqual(['words: one', 'words: two', 2]);
  });

  it('whether there’s speech in a piece is said with its words', async () => {
    const t = setup();
    const a = outcome(t.engine.write(piece(1, 0)));
    t.last().ready();
    t.last().words('No.', undefined, false);
    await settle();
    expect(a.is).toBe('no speech: No.');
  });

  it('it says it couldn’t start: no second try, and no wait', async () => {
    const t = setup();
    const a = outcome(t.engine.write(piece(1, 0)));
    t.last().say({ says: 'cant' });
    expect(t.last().told).toBe(true);
    await settle();
    expect([a.is, t.engines.length, t.suspected]).toEqual(['cant', 1, [1]]);
    // Warmed, with nothing to do yet: the first piece has a try of its own.
    t.engine.warm(2);
    t.last().say({ says: 'cant' });
    await settle();
    expect([t.engines.length, t.engine.running]).toEqual([2, false]);
  });

  it('it couldn’t start, or crashed, and memory is low once it has gone: that’s what’s said', async () => {
    for (const how of ['cant', 'crash'] as const) {
      for (const low of [true, false]) {
        const t = setup();
        const asked: boolean[] = [];
        t.world.endsWhenTold = false;
        // Its own gigabyte is still taken until it has gone.
        let gone = false;
        t.world.low = (loaded) => (asked.push(loaded), !gone || low);
        const a = outcome(t.engine.write(piece(1, 0)));
        if (how === 'cant') {
          t.last().say({ says: 'cant' });
          await settle();
          expect([a.is, asked]).toEqual(['open', []]);
        }
        gone = true;
        t.last().die();
        await settle();
        expect([a.is, asked], how).toEqual([low ? 'memory' : how === 'cant' ? 'cant' : 'open', [false]]);
        expect(t.engines).toHaveLength(how === 'crash' && !low ? 2 : 1);
        // Only then may it be the model.
        expect(t.suspected).toHaveLength(how === 'cant' && !low ? 1 : 0);
        void t.engine.stop();
        await settle();
      }
    }
  });

  it('the same before it’s loaded, and with nothing to do', async () => {
    const t = setup();
    t.engine.warm(1);
    t.last().say({ says: 'hello' });
    expect(t.last().told).toBe(true);
    await settle();
    expect(t.engine.running).toBe(false);
    t.engine.warm(1);
    t.last().ready();
    t.last().say(1);
    expect(t.last().told).toBe(true);
    await settle();
    expect(t.engines).toHaveLength(2);
    expect(t.engine.running).toBe(false);
  });

  it.each<[string, (t: ReturnType<typeof setup>) => Promise<void> | void]>([
    ['it ends in the middle', (t) => t.last().die()],
    ['it says it couldn’t', (t) => t.last().say({ says: 'failed', session: 1, piece: 0 })],
  ])('%s: the same piece once more in a new one; twice, and it has failed', async (_what, go) => {
    const t = setup();
    const a = outcome(t.engine.write(piece(1, 0)));
    const b = outcome(t.engine.write(piece(1, 1)));
    t.last().ready();
    await go(t);
    await settle();
    expect(t.engines).toHaveLength(2);
    expect(a.is).toBe('open');
    t.last().ready();
    expect(t.last().given).toEqual([piece(1, 0)]);
    await go(t);
    await settle();
    expect(a.is).toBe('crashed');
    // The next piece has a try of its own.
    expect(t.engines).toHaveLength(3);
    t.last().ready();
    t.last().words('two');
    await settle();
    expect(b.is).toBe('words: two');
  });

  it('too slow: ended, and no second try; the next piece has one of its own', async () => {
    const t = setup();
    const a = outcome(t.engine.write(piece(1, 0)));
    const b = outcome(t.engine.write(piece(1, 1)));
    t.last().ready();
    await vi.advanceTimersByTimeAsync(PIECE_MS);
    expect([a.is, b.is, t.engines[0]!.told, t.engines.length]).toEqual(['slow', 'open', true, 2]);
    expect(t.last().given).toEqual([]);
    t.last().ready();
    t.last().words('two');
    await settle();
    expect(b.is).toBe('words: two');
  });

  it('after the last word it may say nothing for a minute: one that still answers is let finish, however slow', async () => {
    const t = setup();
    const told = [piece(1, 0), piece(1, 1), piece(1, 2), piece(1, 3), piece(2, 0)].map((p) => outcome(t.engine.write(p)));
    t.engine.finish(1);
    t.engine.finish(1);
    // Nearly a minute to load, and nearly the limit for each: together more than two.
    await vi.advanceTimersByTimeAsync(LOAD_MS - 1);
    t.last().ready();
    for (const words of ['one', 'two']) {
      await vi.advanceTimersByTimeAsync(PIECE_MS - 1);
      t.last().words(words);
    }
    await settle();
    expect(told.map((o) => o.is)).toEqual(['words: one', 'words: two', 'open', 'open', 'open']);
    // Then nothing: the piece has its own limit, and what's left a minute from the last answer.
    await vi.advanceTimersByTimeAsync(PIECE_MS);
    expect(told.map((o) => o.is).slice(2)).toEqual(['slow', 'open', 'open']);
    await vi.advanceTimersByTimeAsync(AFTER_MS - PIECE_MS);
    expect(told.map((o) => o.is).slice(3)).toEqual(['slow', 'open']);
    await settle();
    t.last().ready();
    t.last().words('theirs');
    await settle();
    expect(told[4]!.is).toBe('words: theirs');
  });

  it('behind another’s long queue: each answer gives it its minute anew, and silence ends it', async () => {
    const t = setup();
    const long = [0, 1, 2, 3, 4].map((n) => outcome(t.engine.write(piece(1, n))));
    const behind = outcome(t.engine.write(piece(2, 0)));
    t.engine.finish(1);
    t.engine.finish(2);
    t.last().ready();
    for (const words of ['a', 'b', 'c', 'd', 'e']) {
      await vi.advanceTimersByTimeAsync(PIECE_MS - 1);
      t.last().words(words);
    }
    await settle();
    expect(5 * PIECE_MS, 'together more than a minute').toBeGreaterThan(AFTER_MS + 5);
    expect([long.at(-1)!.is, behind.is]).toEqual(['words: e', 'open']);
    t.last().words('theirs');
    await settle();
    expect(behind.is).toBe('words: theirs');
    const silent = setup();
    const [first, second] = [outcome(silent.engine.write(piece(1, 0))), outcome(silent.engine.write(piece(2, 0)))];
    silent.engine.finish(1);
    silent.engine.finish(2);
    silent.last().ready();
    await vi.advanceTimersByTimeAsync(AFTER_MS);
    expect([first.is, second.is]).toEqual(['slow', 'slow']);
  });

  describe('steps, with what came before them', () => {
    const step = (n: number, session = 1): EnginePiece => ({ ...piece(session, n), before: new Int16Array(8000 * Math.min(n, 5)).fill(n) });

    it('what came before goes to the engine with each step, and again after a crash', async () => {
      const t = setup();
      void outcome(t.engine.write(step(0)));
      t.last().ready();
      t.last().words('a');
      const b = outcome(t.engine.write(step(7)));
      await settle();
      const given = () => t.last().given.at(-1)!;
      expect([given().piece, given().before!.length, given().before![0]]).toEqual([7, 40_000, 7]);
      t.last().die();
      await settle();
      t.last().ready();
      expect([t.engines.length, given().piece, given().before!.length, given().before![0]]).toEqual([2, 7, 40_000, 7]);
      t.last().words('b');
      await settle();
      expect(b.is).toBe('words: b');
      // A piece that has none is sent none.
      void outcome(t.engine.write(piece(3, 0)));
      expect('before' in given()).toBe(false);
      await t.engine.stop();
    });

    it('an engine that hasn’t heard them has the time for each; one that has, for the step alone', async () => {
      const t = setup();
      t.engine.warm(1);
      const a = outcome(t.engine.write(step(6)));
      t.last().ready();
      await vi.advanceTimersByTimeAsync(6 * PIECE_MS - 1);
      expect(a.is).toBe('open');
      t.last().words('a');
      const b = outcome(t.engine.write(step(7)));
      await vi.advanceTimersByTimeAsync(PIECE_MS - 1);
      expect([a.is, b.is]).toEqual(['words: a', 'open']);
      await vi.advanceTimersByTimeAsync(1);
      expect(b.is).toBe('slow');
      // One that has heard an earlier step, and not the last, has all to hear too.
      const gap = outcome(t.engine.write(step(9)));
      await settle();
      t.last().ready();
      t.last().words('x');
      const later = outcome(t.engine.write(step(12)));
      await vi.advanceTimersByTimeAsync(6 * PIECE_MS - 1);
      expect([gap.is, later.is]).toEqual(['words: x', 'open']);
      await vi.advanceTimersByTimeAsync(1);
      expect(later.is).toBe('slow');
      // The next engine has heard nothing.
      const c = outcome(t.engine.write(step(8)));
      await settle();
      t.last().ready();
      await vi.advanceTimersByTimeAsync(6 * PIECE_MS - 1);
      expect(c.is).toBe('open');
      await vi.advanceTimersByTimeAsync(1);
      expect(c.is).toBe('slow');
    });

    it('more words than a step can hold, as from one that won’t move on: it’s ended', async () => {
      const t = setup();
      // What came before it makes no room for more: those words are in the box.
      const a = outcome(t.engine.write(step(7)));
      for (let tries = 0; tries < 2; tries++) {
        await settle();
        t.last().ready();
        t.last().say({ says: 'tokens', session: 1, piece: 7, tokens: new Uint16Array(mostTokens(8000) + 1).fill(65), speech: true });
        expect(t.last().told).toBe(true);
      }
      await settle();
      expect(a.is).toBe('crashed');
    });

    it('how long a step took is said with its words: from when the engine had it', async () => {
      const t = setup();
      const took: number[] = [];
      for (const n of [0, 1]) void t.engine.write(step(n)).then((written) => took.push(written.took));
      await vi.advanceTimersByTimeAsync(4000);
      t.last().ready();
      for (const ms of [300, 900]) {
        await vi.advanceTimersByTimeAsync(ms);
        t.last().words('x');
        await settle();
      }
      expect(took.map(Math.round)).toEqual([300, 900]);
      // One that has the five before it to hear as well, as after a crash: how long for each.
      void t.engine.write(step(7)).then((written) => took.push(written.took));
      await vi.advanceTimersByTimeAsync(4800);
      t.last().words('x');
      await settle();
      expect(Math.round(took[2]!)).toBe(800);
      await t.engine.stop();
    });

    it('*Try again* with the ones before it to hear has the time for each, also after Done; what waits behind it has no more', async () => {
      const t = setup();
      const a = outcome(t.engine.write(step(7)));
      t.engine.finish(1);
      t.last().ready();
      await vi.advanceTimersByTimeAsync(6 * PIECE_MS - 1);
      expect(a.is).toBe('open');
      t.last().words('a');
      await settle();
      expect(a.is).toBe('words: a');
      const b = outcome(t.engine.write(step(17)));
      const c = outcome(t.engine.write(step(18)));
      t.engine.finish(1);
      await vi.advanceTimersByTimeAsync(6 * PIECE_MS - 1);
      expect([b.is, c.is]).toEqual(['open', 'open']);
      await vi.advanceTimersByTimeAsync(1);
      expect([b.is, c.is]).toEqual(['slow', 'slow']);
    });

    it('what it remembers of a dictation goes as it’s over, and not before', async () => {
      const t = setup();
      t.engine.warm(1);
      t.last().ready();
      void outcome(t.engine.write(step(0)));
      t.last().words('a');
      await settle();
      // You’re still talking.
      expect(t.last().forgot).toBe(0);
      void outcome(t.engine.write(step(1)));
      t.engine.finish(1);
      expect(t.last().forgot).toBe(0);
      t.last().words('b');
      await settle();
      expect(t.last().forgot).toBe(1);
      // Cancelled, with a step in hand and with none; and done with none left.
      t.engine.warm(2);
      void outcome(t.engine.write(step(0, 2)));
      t.engine.cancel(2);
      t.last().words('late', step(0, 2));
      await settle();
      expect(t.last().forgot).toBe(2);
      t.engine.cancel(2);
      expect(t.last().forgot).toBe(3);
      t.engine.warm(3);
      t.engine.finish(3);
      expect(t.last().forgot).toBe(4);
    });
  });

  it('gone: only once the process is, however long after it was told', async () => {
    const t = setup({ endsWhenTold: false });
    void outcome(t.engine.write(piece(1, 0)));
    const stopped = t.engine.stop();
    let gone = false;
    void t.engine.gone().then(() => (gone = true));
    await vi.advanceTimersByTimeAsync(5000);
    expect([await stopped, gone]).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gone).toBe(false);
    t.last().die();
    await settle();
    expect(gone).toBe(true);
    await t.engine.gone();
  });

  it('a session that’s done in time, cancelled, or had nothing left leaves no limit behind', async () => {
    const t = setup();
    t.engine.finish(1);
    const a = outcome(t.engine.write(piece(1, 0)));
    t.engine.finish(1);
    t.last().ready();
    t.last().words('one');
    void outcome(t.engine.write(piece(2, 0)));
    t.engine.finish(2);
    t.engine.cancel(2);
    t.last().words('late', piece(2, 0));
    await settle();
    expect(a.is).toBe('words: one');
    // Only the minute's rest is left to wait for.
    expect(vi.getTimerCount()).toBe(1);
    await t.engine.stop();
  });

  it('it can’t be started, or is gone at once: twice, then failed; one that never loads, once', async () => {
    const t = setup();
    const a = outcome(t.engine.write(piece(1, 0)));
    await vi.advanceTimersByTimeAsync(LOAD_MS);
    expect(a.is).toBe('slow');
    expect(t.engines).toHaveLength(1);
    expect(t.engine.running).toBe(false);
    for (const how of ['cantStart', 'diesAtOnce'] as const) {
      const u = setup();
      u.world[how] = true;
      const b = outcome(u.engine.write(piece(1, 0)));
      await settle();
      expect(b.is, how).toBe('crashed');
      u.world[how] = false;
      const c = outcome(u.engine.write(piece(1, 0)));
      u.last().ready();
      u.last().words('now it can');
      await settle();
      expect(c.is, how).toBe('words: now it can');
    }
  });

  it('the next one waits until the last’s process is gone, however long, so two models are never in memory', async () => {
    const t = setup({ endsWhenTold: false });
    const a = outcome(t.engine.write(piece(1, 0)));
    const b = outcome(t.engine.write(piece(1, 1)));
    t.last().ready();
    await vi.advanceTimersByTimeAsync(PIECE_MS);
    expect([a.is, t.last().told, t.engines.length]).toEqual(['slow', true, 1]);
    t.engine.warm(1);
    await vi.advanceTimersByTimeAsync(LOAD_MS - 1);
    expect([b.is, t.engines.length]).toEqual(['open', 1]);
    const old = t.engines[0]!;
    old.die();
    expect(t.engines).toHaveLength(2);
    // Nothing the old one says counts, not even for the piece it had.
    old.words('from the old one', piece(1, 1));
    t.last().ready();
    old.words('from the old one', piece(1, 1));
    await settle();
    expect(b.is).toBe('open');
    t.last().words('from the new one');
    await settle();
    expect(b.is).toBe('words: from the new one');
  });

  it('a piece cancelled while it waits for the last one to go leaves no limit to end the next engine', async () => {
    const t = setup({ endsWhenTold: false });
    void outcome(t.engine.write(piece(1, 0)));
    t.last().ready();
    await vi.advanceTimersByTimeAsync(PIECE_MS);
    void outcome(t.engine.write(piece(2, 0)));
    t.engine.cancel(2);
    t.engines[0]!.die();
    const c = outcome(t.engine.write(piece(3, 0)));
    t.last().ready();
    // Busy or not, for longer than that limit was.
    await vi.advanceTimersByTimeAsync(PIECE_MS - 1);
    t.last().words('mine');
    await vi.advanceTimersByTimeAsync(LOAD_MS - PIECE_MS + 1000);
    expect([c.is, t.last().told, t.engine.running]).toEqual(['words: mine', false, true]);
  });

  it('one that won’t go: pieces fail after as long as loading may take, and none is started beside it', async () => {
    const t = setup({ endsWhenTold: false });
    void outcome(t.engine.write(piece(1, 0)));
    t.last().ready();
    await vi.advanceTimersByTimeAsync(PIECE_MS);
    const b = outcome(t.engine.write(piece(1, 1)));
    const c = outcome(t.engine.write(piece(1, 2)));
    await vi.advanceTimersByTimeAsync(LOAD_MS);
    expect([b.is, c.is]).toEqual(['slow', 'open']);
    await vi.advanceTimersByTimeAsync(LOAD_MS);
    expect([c.is, t.engines.length]).toEqual(['slow', 1]);
  });

  it('memory is low: no second try, no warming, and it ends as soon as it has nothing to do', async () => {
    const t = setup();
    const a = outcome(t.engine.write(piece(1, 0)));
    t.last().ready();
    t.world.low = true;
    t.last().die();
    await settle();
    expect(a.is).toBe('memory');
    expect(t.engines).toHaveLength(1);
    t.engine.warm(1);
    expect(t.engines).toHaveLength(1);
    const b = outcome(t.engine.write(piece(1, 1)));
    t.last().ready();
    t.last().words('it still tries once');
    await settle();
    expect(b.is).toBe('words: it still tries once');
    // You're still talking, and the next piece would have to load it again.
    expect(t.engine.running).toBe(true);
    t.engine.finish(1);
    expect(t.engine.running).toBe(false);
    expect(t.last().told).toBe(true);
  });

  it('cancelled: its pieces fail at once; the one in the engine is left to finish, unheard; another session’s go on', async () => {
    const t = setup();
    const [a, b, c] = [piece(1, 0), piece(1, 1), piece(2, 0)].map((p) => outcome(t.engine.write(p)));
    t.last().ready();
    t.engine.cancel(1);
    await settle();
    expect([a!.is, b!.is, c!.is]).toEqual(['cancelled', 'cancelled', 'open']);
    expect(t.last().given).toHaveLength(1);
    t.last().words('late');
    expect(t.last().given).toEqual([piece(1, 0), piece(2, 0)]);
    t.last().words('two');
    await settle();
    expect([a!.is, c!.is]).toEqual(['cancelled', 'words: two']);
    expect(t.engines).toHaveLength(1);
  });

  it('cancelled while it loads, or before it crashes: never given, never tried again', async () => {
    const t = setup();
    const a = outcome(t.engine.write(piece(1, 0)));
    t.engine.cancel(1);
    t.last().ready();
    await settle();
    expect(a.is).toBe('cancelled');
    expect(t.last().given).toEqual([]);
    void outcome(t.engine.write(piece(2, 0)));
    t.engine.cancel(2);
    t.last().die();
    await settle();
    expect(t.engines).toHaveLength(1);
    expect(t.engine.running).toBe(false);
  });

  it('ends a minute after its last piece, and not while it has one', async () => {
    const t = setup();
    const a = outcome(t.engine.write(piece(1, 0)));
    t.last().ready();
    t.last().words('one');
    await settle();
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    void outcome(t.engine.write(piece(1, 1)));
    await vi.advanceTimersByTimeAsync(PIECE_MS - 1);
    expect(t.last().told).toBe(false);
    t.last().words('two');
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(t.engine.running).toBe(false);
    expect(t.last().told).toBe(true);
    expect(a.is).toBe('words: one');
    // Warmed, and nothing said: it stays as long as you may still talk, and then a minute.
    for (const over of ['finish', 'cancel'] as const) {
      t.engine.warm(2);
      t.last().ready();
      await vi.advanceTimersByTimeAsync(IDLE_MS * 3);
      expect(t.engine.running, over).toBe(true);
      t.engine[over](2);
      await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
      expect(t.engine.running, over).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(t.engine.running, over).toBe(false);
    }
  });

  it('warmed again just before its minute is over: it stays', async () => {
    const t = setup();
    t.engine.warm(1);
    t.last().ready();
    t.engine.finish(1);
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    t.engine.warm(2);
    await vi.advanceTimersByTimeAsync(IDLE_MS * 2);
    expect([t.engine.running, t.engines.length, t.last().told]).toEqual([true, 1, false]);
  });

  it('memory is asked about as what it is: too low to load isn’t too low to keep one that’s loaded', async () => {
    const u = setup();
    u.world.low = (loaded) => loaded;
    u.engine.warm(1);
    expect(u.engines).toHaveLength(1);
    const t = setup();
    t.world.low = (loaded) => !loaded;
    void outcome(t.engine.write(piece(1, 0)));
    t.last().ready();
    t.last().words('one');
    await settle();
    expect(t.engine.running).toBe(true);
    t.engine.warm(2);
    t.world.low = (loaded) => loaded;
    t.engine.finish(2);
    expect(t.engine.running).toBe(false);
  });

  it('a second try is decided once the one that failed has gone, with what it held', async () => {
    const t = setup({ endsWhenTold: false });
    // Low only while the first is there.
    t.world.low = (loaded) => !loaded && !t.engines[0]!.gone;
    const a = outcome(t.engine.write(piece(1, 0)));
    t.last().ready();
    t.last().say('nonsense');
    await settle();
    expect([a.is, t.engines.length]).toEqual(['open', 1]);
    t.last().die();
    expect(t.engines).toHaveLength(2);
    t.last().ready();
    t.last().words('mine');
    await settle();
    expect(a.is).toBe('words: mine');
  });

  it('warmed while the last one is still going: the next loads once it has, if you’re still talking', async () => {
    const t = setup({ endsWhenTold: false });
    const going = async () => {
      t.engine.warm(1);
      void t.engine.stop();
      expect(t.last().told).toBe(true);
    };
    await going();
    t.engine.warm(2);
    expect(t.engines).toHaveLength(1);
    t.last().die();
    expect(t.engines).toHaveLength(2);
    await going();
    t.engine.warm(3);
    t.engine.cancel(3);
    t.last().die();
    expect(t.engines).toHaveLength(2);
    expect(t.engine.running).toBe(false);
  });

  it('stopped: everything fails, and it resolves once the engine is gone, or says it isn’t', async () => {
    const t = setup({ endsWhenTold: false });
    const [a, b] = [piece(1, 0), piece(1, 1)].map((p) => outcome(t.engine.write(p)));
    t.last().ready();
    let gone: boolean | null = null;
    void t.engine.stop().then((g) => (gone = g));
    await settle();
    expect([a!.is, b!.is, gone]).toEqual(['ended', 'ended', null]);
    t.last().die();
    await settle();
    expect(gone).toBe(true);
    await expect(t.engine.stop()).resolves.toBe(true);
    void outcome(t.engine.write(piece(1, 2)));
    gone = null;
    void t.engine.stop().then((g) => (gone = g));
    await vi.advanceTimersByTimeAsync(5000);
    expect(gone).toBe(false);
  });

  it('only what an engine can say is taken', () => {
    expect(engineSays({ says: 'ready', more: 1 })).toEqual({ says: 'ready' });
    expect(engineSays({ says: 'cant', why: 'x' })).toEqual({ says: 'cant' });
    expect(engineSays({ says: 'tokens', session: 1, piece: 0, tokens: tokens('a'), speech: false, more: 1 })).toEqual({ says: 'tokens', session: 1, piece: 0, tokens: tokens('a'), speech: false });
    for (const m of [{ says: 'failed', session: 1.5, piece: 0 }, { says: 'failed', session: NaN, piece: 0 }, { says: 'failed', session: '1', piece: 0 }, { says: 'other', session: 1, piece: 0 }, { says: 'words', session: 1, piece: 0, text: 'x' }, []]) expect(engineSays(m)).toBeNull();
  });
});
