/** The speech engine's worker, as main's messages come (S21): what it says to each, and that a dictation that's over is forgotten. */
import { expect, it, vi } from 'vitest';
import { answers, liveWrites, type Start, type Writes } from '../../src/renderer/dictation-engine/answers';

const START: Start = { threads: 2, check: false, model: 'm' };
const step = (piece: number) => ({ session: 3, piece, samples: Int16Array.of(piece), before: Int16Array.of(9) });

it('it starts, writes each piece, says the one it couldn’t do, and forgets', async () => {
  const said: object[] = [];
  const own = { write: vi.fn(({ piece }: { piece: number }) => (piece === 1 ? Promise.reject(new Error('no')) : Promise.resolve([5, 6]))), forget: vi.fn() };
  const start = vi.fn((_options: Start): Promise<Writes> => Promise.resolve(liveWrites(own, (samples) => Promise.resolve(samples[0] === 2))));
  const hears = answers(start, (message) => void said.push(message));
  // Nothing to forget yet.
  await hears({ forget: true });
  await hears(START);
  for (const n of [0, 1, 2]) await hears(step(n));
  expect(start).toHaveBeenCalledExactlyOnceWith(START);
  expect(said).toEqual([{ says: 'ready' }, { says: 'tokens', session: 3, piece: 0, tokens: Uint16Array.of(5, 6), speech: false }, { says: 'failed', session: 3, piece: 1 }, { says: 'tokens', session: 3, piece: 2, tokens: Uint16Array.of(5, 6), speech: true }]);
  expect(own.write.mock.calls[0]).toEqual([step(0)]);
  expect(own.forget).not.toHaveBeenCalled();
  await hears({ forget: true });
  expect(own.forget).toHaveBeenCalledOnce();
  expect(said).toHaveLength(4);
});

it('one that can’t start says so', async () => {
  const said: object[] = [];
  await answers(() => Promise.reject(new Error('no')), (message) => void said.push(message))(START);
  expect(said).toEqual([{ says: 'cant' }]);
});
