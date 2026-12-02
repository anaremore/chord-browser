/**
 * Main's side of the speech engine (S21, main/dictation/engine.ts) in hundreds of random orders (sim-kit.ts): pieces,
 * cancels, warming, crashes, engines that are late, silent, slow to go or can't start, low memory, stopping.
 *
 * What must hold whatever the order: every piece settles exactly once, with its own words or a reason; one engine at a
 * time, and never a new one while the last is still going, however long that is; none left running once there's nothing to do.
 */
import { describe, it } from 'vitest';
import { AFTER_MS, DictationEngine, EngineError, IDLE_MS, LOAD_MS, PIECE_MS, type EnginePiece } from '../../src/main/dictation/engine';
import { forSeeds, invariant, type Sim } from './sim-kit';

interface Fake {
  given: EnginePiece[];
  told: number | null;
  gone: boolean;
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

  /** The test's own list of tokens: each letter is its character's number. */
  const tokens = (text: string) => Uint16Array.from(text, (c) => c.charCodeAt(0));
  const engine = new DictationEngine({
    lowMemory: () => low,
    words: (said) => String.fromCharCode(...said),
    start: (said, ended) => {
      if (cantStart) throw new Error('can’t start');
      invariant(alive().length === 0, 'a new engine while the last is still going');
      const fake: Fake = {
        given: [],
        told: null,
        gone: false,
        say: said,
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
        },
        end: () => {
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
      (text) => ((p.is = text), p.times++),
      (e: unknown) => ((p.is = e instanceof EngineError ? `!${e.problem}` : `?${String(e)}`), p.times++),
    );
  };
  const answer = (e: Fake | undefined, p: EnginePiece | undefined) => p && e?.say({ says: 'tokens', session: p.session, piece: p.piece, tokens: tokens(`${p.session}/${p.piece}`) });

  const steps: [string, () => void | Promise<void>][] = [
    ['write', write],
    ['write', write],
    ['warm', () => engine.warm()],
    ['ready', () => alive().at(-1)?.say({ says: 'ready' })],
    ['ready', () => alive().at(-1)?.say({ says: 'ready' })],
    ['words', () => answer(alive().at(-1), alive().at(-1)?.given.at(-1))],
    ['words', () => answer(alive().at(-1), alive().at(-1)?.given.at(-1))],
    ['late words', () => answer(engines.length ? rng.pick(engines) : undefined, engines.length ? rng.pick(engines).given[0] : undefined)],
    ['says it failed', () => void alive().at(-1)?.given.slice(-1).forEach((p) => alive().at(-1)!.say({ says: 'failed', session: p.session, piece: p.piece }))],
    ['nonsense', () => alive().at(-1)?.say(rng.pick([null, 1, {}, { says: 'tokens', session, piece: n, tokens: 5 }]))],
    ['says it can’t start', () => alive().at(-1)?.say({ says: 'cant' })],
    ['finish', () => engine.finish(session)],
    ['dies', () => (alive().length ? rng.pick(alive()).die() : undefined)],
    ['cancel', () => engine.cancel(session++)],
    ['memory', () => void (low = rng.chance(0.3))],
    ['can it start', () => void (cantStart = rng.chance(0.3))],
    ['time', () => sim.advance(rng.pick([10, 900, 5000, PIECE_MS, IDLE_MS, AFTER_MS]))],
    ['stop', () => void (rng.chance(0.3) && engine.stop())],
  ];
  const holds = () => {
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

  // Left alone, it all comes to an end: what's left never answers.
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
