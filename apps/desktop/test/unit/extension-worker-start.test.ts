/**
 * #528: an extension's worker that doesn't come up by itself. On macOS the first `startWorkerForScope` right after
 * `loadExtension` failed ("Failed to start service worker.") until the scope's registration completed (1 to 7 tries in
 * the probe runs), and nothing tried again: the install step waited 15 s for a listener twice, then was recorded as
 * done, its rulesets never on. Its load starts the worker, tried again until it takes (ExtensionHost.load). A delivery
 * waits for its send however long it takes (the library waits for a listener and starts the worker on each try), and
 * retries only an answer of false, until its deadline (round 1 of #541).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({app: { isPackaged: true }, }));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class { on() {} } }));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => null } }));
const { deliver, ExtensionHost, startWorker, WORKER_WAIT_MS } = await import('../../src/main/extensions/host');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A worker whose scope can be started only from the `after`th try on (its registration not there before). */
const worker = (after: number) => {
  let tries = 0;
  return {
    start: async () => {
      tries++;
      if (tries < after) throw new Error('Failed to start service worker.');
    },
    tries: () => tries,
  };
};

/** A host on a stand-in session: its extension (with a worker or not), and its scope's start, failing `fails` times. */
function host(withWorker: boolean, fails: number) {
  let loaded = true;
  const ext = { id: 'abc', manifest: withWorker ? { background: { service_worker: 'sw.js' } } : {} };
  const startWorkerForScope = vi.fn(async (_scope: string) => {
    if (startWorkerForScope.mock.calls.length <= fails) throw new Error('Failed to start service worker.');
  });
  const session = {
    extensions: { on: () => undefined, loadExtension: async () => ext, getExtension: () => (loaded ? ext : null), removeExtension: () => void (loaded = false) },
    serviceWorkers: { startWorkerForScope },
  };
  const h = new ExtensionHost('default', session as never, '', {} as never);
  return { h, startWorkerForScope };
}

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

  it('ExtensionHost.load starts its worker, again until it takes: a start that fails twice is tried three times (round 1 of #541, SF1)', async () => {
    const { h, startWorkerForScope } = host(true, 2);
    await h.load('/ext');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(startWorkerForScope.mock.calls).toEqual([['chrome-extension://abc/'], ['chrome-extension://abc/'], ['chrome-extension://abc/']]);
    expect(await h.workerRan('abc')).toBe(true);
  });

  it('ExtensionHost.load: an extension with no worker gets no start', async () => {
    const { h, startWorkerForScope } = host(false, 0);
    await h.load('/ext');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(startWorkerForScope).not.toHaveBeenCalled();
    expect(await h.workerRan('abc')).toBe(false);
  });

  it('ExtensionHost.load: removed while its worker won’t start, the loop stops, and what it said goes with it (N3)', async () => {
    const { h, startWorkerForScope } = host(true, Infinity);
    await h.load('/ext');
    await vi.advanceTimersByTimeAsync(300);
    h.unload('abc');
    const calls = startWorkerForScope.mock.calls.length;
    await vi.advanceTimersByTimeAsync(WORKER_WAIT_MS);
    expect(startWorkerForScope.mock.calls.length).toBeLessThanOrEqual(calls + 1);
    expect(await h.workerRan('abc')).toBe(false);
  });

  it('unloaded after its worker started: what the loop said goes with it (round 2 of #541)', async () => {
    const { h } = host(true, 0);
    await h.load('/ext');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await h.workerRan('abc')).toBe(true);
    h.unload('abc');
    expect(await h.workerRan('abc')).toBe(false);
  });

  it('a delivery’s tries stay at most 2 s apart too: a listener there 9 s in is reached (round 3 of #541)', async () => {
    const at: number[] = [];
    const t0 = Date.now();
    const delivered = deliver(async () => {
      at.push(Date.now() - t0);
      return Date.now() - t0 >= 9_000;
    });
    await vi.advanceTimersByTimeAsync(WORKER_WAIT_MS);
    expect(await delivered).toBe(true);
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeLessThanOrEqual(2_000);
  });

  it('tries stay at most 2 s apart, so a scope startable 9 s in is started (round 2 of #541, SF-A)', async () => {
    const at: number[] = [];
    const t0 = Date.now();
    const started = startWorker(async () => {
      at.push(Date.now() - t0);
      if (Date.now() - t0 < 9_000) throw new Error('Failed to start service worker.');
    });
    await vi.advanceTimersByTimeAsync(WORKER_WAIT_MS);
    expect(await started).toBe(true);
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeLessThanOrEqual(2_000);
  });

  it('a start that throws at once is a failed try, never an unhandled rejection (N4)', async () => {
    const { h, startWorkerForScope } = host(true, 0);
    startWorkerForScope.mockImplementationOnce(() => {
      throw new Error('thrown at once');
    });
    await h.load('/ext');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(startWorkerForScope).toHaveBeenCalledTimes(2);
    expect(await h.workerRan('abc')).toBe(true);
  });

  it('a delivery waits for a send that’s waiting for its listener, past its deadline: delivered late still counts (SF2)', async () => {
    let answer: (v: boolean) => void = () => undefined;
    const delivered = deliver(() => new Promise<boolean>((resolve) => (answer = resolve)));
    await vi.advanceTimersByTimeAsync(WORKER_WAIT_MS + 5_000);
    answer(true);
    expect(await delivered).toBe(true);
  });

  it('an answer of false is tried again with backoff, until its deadline', async () => {
    let sends = 0;
    const delivered = deliver(async () => ++sends >= 3);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await delivered).toBe(true);
    expect(sends).toBe(3);
  });

  it('two deliveries share one deadline: an install waits WORKER_WAIT_MS at most, not twice that, and no backoff sleeps past it (N5)', async () => {
    const never = async () => false;
    const deadline = Date.now() + WORKER_WAIT_MS;
    const both = (async () => [await deliver(never, deadline), await deliver(never, deadline)])();
    // On the fake clock: how far it had to be moved before both gave up.
    let advanced = 0;
    let done: boolean[] | null = null;
    void both.then((r) => (done = r));
    while (!done && advanced < 3 * WORKER_WAIT_MS) {
      await vi.advanceTimersByTimeAsync(50);
      advanced += 50;
    }
    expect(done).toEqual([false, false]);
    expect(advanced).toBeLessThanOrEqual(WORKER_WAIT_MS + 100);
  });
});
