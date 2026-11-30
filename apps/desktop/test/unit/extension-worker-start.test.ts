/**
 * #528: an extension's worker that doesn't come up by itself. On macOS every first `startWorkerForScope` right after
 * `loadExtension` failed ("Failed to start service worker."), and nothing tried again: the install step waited 15 s
 * for a listener twice, then was recorded as done, its rulesets never on. A start is tried again until it takes, and
 * a delivery asks the worker to start between its tries.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({}));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class {} }));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => null } }));
const { deliver, startWorker, WORKER_WAIT_MS } = await import('../../src/main/extensions/host');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A worker whose scope can be started only from the `after`th try on (its registration not there before). */
const worker = (after: number) => {
  let tries = 0;
  let running = false;
  return {
    start: async () => {
      tries++;
      if (tries < after) throw new Error('Failed to start service worker.');
      running = true;
    },
    /** A message to its listener: only a running worker listens. */
    send: async () => running,
    tries: () => tries,
  };
};

describe('an extension’s worker that doesn’t start at the first try (#528)', () => {
  it('startWorker tries again until it starts', async () => {
    const w = worker(3);
    const started = startWorker(w.start);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await started).toBe(true);
    expect(w.tries()).toBe(3);
  });

  it('startWorker gives up at its deadline, never past it', async () => {
    const w = worker(Infinity);
    const started = startWorker(w.start);
    await vi.advanceTimersByTimeAsync(WORKER_WAIT_MS + 1_000);
    expect(await started).toBe(false);
  });

  it('a delivery asks the worker to start between its tries: its rulesets go in, though its first start failed', async () => {
    const w = worker(2);
    // The install's own first start, which fails (as on macOS).
    await w.start().catch(() => undefined);
    const delivered = deliver(w.send, w.start);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await delivered).toBe(true);
  });

  it('without the start between tries, the same worker never hears it (as before #528)', async () => {
    const w = worker(2);
    await w.start().catch(() => undefined);
    const delivered = deliver(w.send);
    await vi.advanceTimersByTimeAsync(WORKER_WAIT_MS + 1_000);
    expect(await delivered).toBe(false);
  });

  it('two deliveries share one deadline: an install waits WORKER_WAIT_MS at most, not twice that', async () => {
    const w = worker(Infinity);
    const deadline = Date.now() + WORKER_WAIT_MS;
    const both = (async () => [await deliver(w.send, w.start, deadline), await deliver(w.send, w.start, deadline)])();
    // On the fake clock: how far it had to be moved before both gave up.
    let advanced = 0;
    let done: boolean[] | null = null;
    void both.then((r) => (done = r));
    while (!done && advanced < 3 * WORKER_WAIT_MS) {
      await vi.advanceTimersByTimeAsync(250);
      advanced += 250;
    }
    expect(done).toEqual([false, false]);
    expect(advanced).toBeLessThanOrEqual(WORKER_WAIT_MS + 2_500);
  });
});
