/**
 * Main's side of the speech engine (S21, main/dictation/engine.ts) in hundreds of random orders (sim-kit.ts): pieces,
 * cancels, warming, crashes, engines that are late, silent, slow to go or can't start, low memory, stopping.
 *
 * What must hold whatever the order: every piece settles exactly once, with its own words or a reason; one engine at a
 * time, and never a new one while the last is still going, however long that is; none left running once there's nothing to do; and an engine is told to end only for a reason.
 */
import { describe, it } from 'vitest';
import { AFTER_MS, DictationEngine, EngineError, IDLE_MS, LOAD_MS, PIECE_MS, type EnginePiece } from '../../src/main/dictation/engine';
import { forSeeds, invariant, type Sim } from './sim-kit';

interface Fake {
  given: EnginePiece[];
  told: number | null;
  gone: boolean;
  /** When it was started, whether it's loaded, when it was given the piece it has, and since when it's had nothing to do (from its start: a minute's rest runs from `warm`). */
  since: { started: number; given: number | null; idle: number; ready: boolean };
  /** It said something it shouldn't have, or that it couldn't. */
  broke: boolean;
  say(message: unknown): void;
  die(): void;
}

interface Piece {
  name: string;
  session: number;
  is: string | null;
  times: number;
}

async function run(sim: Sim): Promise<void> {
  const { rng, log } = sim;
  const engines: Fake[] = [];
  const pieces: Piece[] = [];
  let low = false;
  let cantStart = false;
  let session = 1;
  let n = 0;
  // One in four worlds has engines that don't go when they're told to.
  const stubborn = rng.chance(0.25);
  const alive = () => engines.filter((e) => !e.gone);
  /** When the minute began that sessions with something left have: as one was finished, and as an engine was ready or answered since. And whether `stop` is being called. */
  const finished: number[] = [];
  let stopping = false;
  /** Sessions still being talked in: an engine with nothing to do stays for them. */
  const talking = new Set<number>();
  let forNothing: string | null = null;
  /** Why an engine may be told to end now; null for a healthy one. */
  const reason = (e: Fake): string | null => {
    const now = Date.now();
    if (e.broke) return 'it broke';
    if (stopping) return 'stop';
    if (low && (e.since.given !== null || talking.size === 0)) return 'memory';
    if (!e.since.ready) return now - e.since.started >= LOAD_MS || finished.some((at) => now - at === AFTER_MS) ? 'slow to load' : null;
    if (e.since.given !== null) return now - e.since.given >= PIECE_MS || finished.some((at) => now - at === AFTER_MS) ? 'slow' : null;
    return talking.size === 0 && now - e.since.idle >= IDLE_MS ? 'idle' : null;
  };

  /** The test's own list of tokens: each letter is its character's number. */
  const tokens = (text: string) => Uint16Array.from(text, (c) => c.charCodeAt(0));
  const engine = new DictationEngine({
    cant: () => undefined,
    lowMemory: () => low,
    words: (said) => String.fromCharCode(...said),
    start: (said, ended) => {
      if (cantStart) throw new Error('can’t start');
      invariant(alive().length === 0, 'a new engine while the last is still going');
      const fake: Fake = {
        given: [],
        told: null,
        gone: false,
        since: { started: Date.now(), given: null, idle: Date.now(), ready: false },
        broke: false,
        say: (message) => {
          const m = (message ?? {}) as Partial<EnginePiece> & { says?: string; tokens?: unknown };
          const asked = fake.since.given !== null ? fake.given.at(-1) : undefined;
          if (!fake.since.ready && m.says === 'ready') fake.since.ready = true;
          else if (asked && m.says === 'tokens' && m.session === asked.session && m.piece === asked.piece && m.tokens instanceof Uint16Array) fake.since = { ...fake.since, given: null, idle: Date.now() };
          else fake.broke = true;
          if (!fake.broke && finished.length > 0) finished.push(Date.now());
          said(message);
        },
        die: () => {
          if (fake.gone) return;
          fake.gone = true;
          ended();
        },
      };
      engines.push(fake);
      log(`  started engine ${engines.length}`);
      return {
        send: (p) => {
          if (fake.gone) throw new Error('gone');
          invariant(fake.told === null, 'a piece given to an engine that was told to end');
          fake.given.push(p);
          fake.since.given = Date.now();
        },
        forget: () => undefined,
        end: () => {
          // Said by `holds`: the engine catches what its end throws.
          if (fake.told === null && !fake.gone && reason(fake) === null) forNothing = `engine ${engines.indexOf(fake) + 1} (${JSON.stringify(fake.since)} at ${Date.now()}) ended with nothing wrong with it`;
          fake.told ??= Date.now();
          if (!stubborn) setTimeout(fake.die, rng.latency(900));
        },
      };
    },
  });

  const write = () => {
    const p: Piece = { name: `${session}/${n}`, session, is: null, times: 0 };
    pieces.push(p);
    engine.write({ session, piece: n++, samples: new Int16Array(1) }).then(
      ({ text }) => ((p.is = text), p.times++),
      (e: unknown) => ((p.is = e instanceof EngineError ? `!${e.problem}` : `?${String(e)}`), p.times++),
    );
  };
  const answer = (e: Fake | undefined, p: EnginePiece | undefined) => p && e?.say({ says: 'tokens', session: p.session, piece: p.piece, tokens: tokens(`${p.session}/${p.piece}`), speech: true });

  const steps: [string, () => void | Promise<void>][] = [
    ['write', write],
    ['write', write],
    ['warm', () => (talking.add(session), engine.warm(session))],
    ['ready', () => alive().at(-1)?.say({ says: 'ready' })],
    ['ready', () => alive().at(-1)?.say({ says: 'ready' })],
    ['words', () => answer(alive().at(-1), alive().at(-1)?.given.at(-1))],
    ['words', () => answer(alive().at(-1), alive().at(-1)?.given.at(-1))],
    ['late words', () => answer(engines.length ? rng.pick(engines) : undefined, engines.length ? rng.pick(engines).given[0] : undefined)],
    ['says it failed', () => void alive().at(-1)?.given.slice(-1).forEach((p) => alive().at(-1)!.say({ says: 'failed', session: p.session, piece: p.piece }))],
    ['nonsense', () => alive().at(-1)?.say(rng.pick([null, 1, {}, { says: 'tokens', session, piece: n, tokens: 5 }]))],
    ['says it can’t start', () => alive().at(-1)?.say({ says: 'cant' })],
    ['finish', () => (pieces.some((p) => p.session === session && p.is === null) && finished.push(Date.now()), talking.delete(session), engine.finish(session))],
    ['dies', () => (alive().length ? rng.pick(alive()).die() : undefined)],
    ['cancel', () => (talking.delete(session), engine.cancel(session++))],
    ['memory', () => void (low = rng.chance(0.3))],
    ['can it start', () => void (cantStart = rng.chance(0.3))],
    ['time', () => sim.advance(rng.pick([10, 900, 5000, PIECE_MS, IDLE_MS, AFTER_MS]))],
    ['stop', () => {
      if (!rng.chance(0.3)) return;
      stopping = true;
      talking.clear();
      void engine.stop();
      stopping = false;
    }],
  ];
  const holds = () => {
    invariant(forNothing === null, forNothing ?? '');
    invariant(engines.filter((e) => !e.gone && e.told === null).length <= 1, 'one engine at a time');
    for (const p of pieces) {
      invariant(p.times <= 1, `${p.name} settled once`);
      invariant(p.is === null || p.is === p.name || /^!(crashed|slow|cant|memory|cancelled|ended)$/.test(p.is), `${p.name} has its own words or a reason, not ${p.is}`);
      invariant(p.session >= session || p.is !== null, `${p.name}: its session is over, so it's settled`);
    }
  };
  for (let i = 0; i < 45; i++) {
    const [name, step] = rng.pick(steps);
    log(name);
    await step();
    await sim.advance(0);
    holds();
  }

  // Left alone, it all comes to an end: what's left never answers, and nobody talks for ever.
  for (const s of [...talking]) {
    talking.delete(s);
    if (pieces.some((p) => p.session === s && p.is === null)) finished.push(Date.now());
    engine.finish(s);
  }
  log('left alone');
  await sim.advance((LOAD_MS + PIECE_MS + 5000) * 2 * (pieces.length + 1) + IDLE_MS + 5000);
  holds();
  for (const p of pieces) invariant(p.times === 1, `${p.name} settled`);
  invariant(!engine.running, 'no engine left');
  invariant(
    engines.every((e) => e.gone || e.told !== null),
    'every engine was told to end',
  );
}

describe('the speech engine, in every order', () => {
  it('600 seeds', () => forSeeds(600, run), 20_000);
});
