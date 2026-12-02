/**
 * Main's side of the speech engine on this computer (S21, main/dictation/engine.ts), with a fake engine: the tags, the
 * time limits, the one retry, memory, ending. dictation-engine.sim.test.ts has many orders of all of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DictationEngine, EngineError, engineSays, IDLE_MS, LOAD_MS, PIECE_MS, type EnginePiece } from '../../src/main/dictation/engine';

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
  words = (text: string, p = this.given.at(-1)!) => this.say({ says: 'words', session: p.session, piece: p.piece, text });
  die = () => {
    this.gone = true;
    this.ended();
  };
}

function setup({ endsWhenTold = true } = {}) {
  const engines: Fake[] = [];
  const world = { low: false, cantStart: false, diesAtOnce: false, endsWhenTold };
  const engine = new DictationEngine({
    lowMemory: () => world.low,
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
        end: () => {
          fake.told = true;
          if (world.endsWhenTold && !fake.gone) queueMicrotask(fake.die);
        },
      };
    },
  });
  return { engine, engines, world, last: () => engines.at(-1)! };
}

const piece = (session: number, n: number): EnginePiece => ({ session, piece: n, samples: Int16Array.of(session, n) });
const settle = () => vi.advanceTimersByTimeAsync(0);
/** A promise's outcome, as a word: its text, its problem, or that it's still open. */
function outcome(p: Promise<string>) {
  const o = { is: 'open' };
  p.then(
    (text) => (o.is = `words: ${text}`),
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
    expect(t.last().given).toEqual([]);
    t.last().ready();
    expect(t.last().given).toEqual([piece(1, 0)]);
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
    t.engine.warm();
    t.engine.warm();
    expect(t.engines).toHaveLength(1);
    t.last().ready();
    void outcome(t.engine.write(piece(1, 0)));
    expect(t.engines).toHaveLength(1);
    expect(t.last().given).toHaveLength(1);
  });

  it('answers that aren’t this piece’s are ignored', async () => {
    const t = setup();
    const a = outcome(t.engine.write(piece(3, 1)));
    // Words before it's even loaded.
    t.last().say({ says: 'words', session: 3, piece: 1, text: 'too early' });
    t.last().ready();
    for (const m of [{ says: 'words', session: 3, piece: 0, text: 'x' }, { says: 'words', session: 2, piece: 1, text: 'x' }, { says: 'failed', session: 2, piece: 1 }, { says: 'ready' }]) t.last().say(m);
    await settle();
    expect(a.is).toBe('open');
    expect(t.last().given).toHaveLength(1);
    t.last().words('mine');
    t.last().words('again', piece(3, 1));
    await settle();
    expect(a.is).toBe('words: mine');
  });

  it.each([null, 'words', {}, { says: 'words' }, { says: 'words', session: 3, piece: 1, text: 5 }, { says: 'words', session: 3, piece: 1, text: 'x'.repeat(4001) }])('an engine that says what none can is ended, and the piece goes to a new one: %j', async (nonsense) => {
    const t = setup();
    const a = outcome(t.engine.write(piece(3, 1)));
    const broken = t.last();
    broken.ready();
    broken.say(nonsense);
    expect(broken.told).toBe(true);
    broken.words('not any more', piece(3, 1));
    await settle();
    expect(t.engines).toHaveLength(2);
    t.last().ready();
    t.last().words('mine');
    await settle();
    expect(a.is).toBe('words: mine');
  });

  it('the same before it’s loaded, and with nothing to do', async () => {
    const t = setup();
    t.engine.warm();
    t.last().say({ says: 'hello' });
    expect(t.last().told).toBe(true);
    await settle();
    expect(t.engine.running).toBe(false);
    t.engine.warm();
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
    ['it’s too slow', () => void vi.advanceTimersByTime(PIECE_MS)],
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
    expect(a.is).toBe(_what === 'it’s too slow' ? 'slow' : 'crashed');
    // The next piece has a try of its own.
    expect(t.engines).toHaveLength(3);
    t.last().ready();
    t.last().words('two');
    await settle();
    expect(b.is).toBe('words: two');
  });

  it('it never loads, can’t be started, or is gone at once: twice, then failed', async () => {
    const t = setup();
    const a = outcome(t.engine.write(piece(1, 0)));
    await vi.advanceTimersByTimeAsync(LOAD_MS);
    expect(t.engines).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(LOAD_MS);
    expect(a.is).toBe('slow');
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

  it('the next one waits until the last is gone, so two models are never in memory; five seconds at most', async () => {
    const t = setup({ endsWhenTold: false });
    void outcome(t.engine.write(piece(1, 0)));
    t.last().ready();
    await vi.advanceTimersByTimeAsync(PIECE_MS);
    expect(t.last().told).toBe(true);
    expect(t.engines).toHaveLength(1);
    t.engine.warm();
    expect(t.engines).toHaveLength(1);
    t.engines[0]!.die();
    expect(t.engines).toHaveLength(2);
    // One that won't go.
    t.last().ready();
    const b = outcome(t.engine.write(piece(1, 1)));
    await vi.advanceTimersByTimeAsync(PIECE_MS);
    expect(t.engines).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.engines).toHaveLength(3);
    expect(b.is).toBe('open');
  });

  it('one that was given up on and won’t go is never heard again, not even for the same piece', async () => {
    const t = setup({ endsWhenTold: false });
    const a = outcome(t.engine.write(piece(1, 0)));
    t.last().ready();
    await vi.advanceTimersByTimeAsync(PIECE_MS + 5000);
    const [old, now] = t.engines as [Fake, Fake];
    old.words('from the old one', piece(1, 0));
    now.ready();
    old.words('from the old one', piece(1, 0));
    old.say({ says: 'failed', session: 1, piece: 0 });
    await settle();
    expect(a.is).toBe('open');
    expect(now.given).toEqual([piece(1, 0)]);
    now.words('from the new one');
    old.die();
    await settle();
    expect([a.is, t.engine.running]).toEqual(['words: from the new one', true]);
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
    t.engine.warm();
    expect(t.engines).toHaveLength(1);
    const b = outcome(t.engine.write(piece(1, 1)));
    t.last().ready();
    t.last().words('it still tries once');
    await settle();
    expect(b.is).toBe('words: it still tries once');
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
    // Warmed, and nothing said.
    t.engine.warm();
    t.last().ready();
    await vi.advanceTimersByTimeAsync(IDLE_MS);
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
    expect(engineSays({ says: 'words', session: 1, piece: 0, text: 'a', more: 1 })).toEqual({ says: 'words', session: 1, piece: 0, text: 'a' });
    expect(engineSays({ says: 'words', session: 1, piece: 0, text: 'pay\u0000 \u202Eyou\u2066 né\r\n\u200Dso\u001B' })).toMatchObject({ text: 'pay you né\u200Dso' });
    for (const m of [{ says: 'failed', session: 1.5, piece: 0 }, { says: 'failed', session: NaN, piece: 0 }, { says: 'failed', session: '1', piece: 0 }, { says: 'other', session: 1, piece: 0 }, []]) expect(engineSays(m)).toBeNull();
  });
});
