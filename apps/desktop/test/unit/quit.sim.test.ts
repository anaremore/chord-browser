/**
 * Quitting in any order (main/quit.ts, #826): the real `Quitting` and `quitInOrder`, in a model of Electron's own quit
 * (shell/browser/browser.cc, 45): `before-quit`, every window asked to close, the quit taken back if one refuses, and the
 * end with the last of them.
 *
 * Whatever the parts, the database, the windows and you do, once it has begun: Chord ends, within its limits, with
 * everything saved first; and one new Chord starts, with every link it was given meanwhile, if it was started again.
 */
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { GO_LIMIT_MS, KILL_LIMIT_MS, QUIT_LIMIT_MS, Quitting } from '../../src/main/quit';
import { forSeeds, invariant, type Sim } from './sim-kit';

/** chord-data's own close gives up by itself after this (persistence.ts). */
const CLOSE_MS = 2000;

type Kind = 'goes' | 'refuses' | 'hangs' | 'comes back';
interface Win {
  kind: Kind;
  closing: boolean;
}

/** Electron's quit, as far as Chord sees it. */
class Electron {
  private isQuitting = false;
  private isExiting = false;
  /** How the process ended. */
  ended: 'by itself' | 'exit' | 'killed' | null = null;
  readonly windows = new Set<Win>();
  /** What Chord hears of it (`app`). */
  readonly app = new EventEmitter();
  constructor(private readonly sim: Sim) {}

  open(kind: Kind): void {
    this.sim.log(`a window that ${kind}`);
    this.windows.add({ kind, closing: false });
  }
  quit(): void {
    if (this.ended || this.isQuitting) return;
    let prevented = false;
    this.app.emit('before-quit', { preventDefault: () => (prevented = true) });
    this.isQuitting = !prevented;
    if (prevented) return;
    if (this.windows.size === 0) return this.shutdown('by itself');
    for (const window of this.windows) this.ask(window);
  }
  exit(): void {
    if (this.ended) return;
    this.sim.log('exit');
    this.isQuitting = this.isExiting = true;
    if (this.windows.size === 0) return this.shutdown('exit');
    for (const window of [...this.windows]) this.gone(window);
  }
  kill(): void {
    if (this.ended) return;
    this.sim.log('killed');
    this.ended = 'killed';
  }

  private ask(window: Win): void {
    if (window.closing || window.kind === 'hangs') return;
    if (window.kind === 'refuses') return void (this.isQuitting = false);
    window.closing = true;
    setTimeout(() => this.gone(window), this.sim.rng.latency(400));
  }
  private gone(window: Win): void {
    if (this.ended || !this.windows.delete(window)) return;
    // An extension's, as the other goes.
    if (window.kind === 'comes back') this.open(this.sim.rng.chance(0.7) ? 'comes back' : 'goes');
    if (this.windows.size > 0) return;
    if (this.isExiting) this.shutdown('exit');
    else if (this.isQuitting) this.shutdown('by itself');
    // `window-all-closed`: Chord quits.
    else this.quit();
  }
  private shutdown(how: 'by itself' | 'exit'): void {
    if (this.ended) return;
    // (`app.exit` says only the second.)
    if (how === 'by itself') this.app.emit('will-quit', { preventDefault: () => undefined });
    this.app.emit('quit');
    this.sim.log(`ended ${how}`);
    this.ended = how;
  }
}

afterEach(() => void vi.restoreAllMocks());

it('once it has begun, it ends within its limits, saved, and starts one new Chord with every link if it was started again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const seen = { 'by itself': 0, exit: 0, killed: 0, reopened: 0, stayed: 0 };
  await forSeeds(400, async (sim) => {
    const { rng } = sim;
    const empty = rng.chance(0.1);
    let [mayQuit, begunAt, savedAt, closes, ends] = [true, null as number | null, null as number | null, 0, 0];
    const links: string[] = [];
    let started = false;
    const reopened: (readonly string[])[] = [];
    /** A part, or chord-data: at once, soon, late, failing. A part may also never end. */
    const work = (name: string, last: number, never: boolean) => (): Promise<void> => {
      if (rng.chance(0.15)) throw new Error(`${name}, at once`);
      const ms = never && rng.chance(0.2) ? Infinity : rng.latency(last);
      const fails = rng.chance(0.2);
      sim.log(`${name}: ${ms} ms${fails ? ', and fails' : ''}`);
      return new Promise((done, failed) => void (ms === Infinity || setTimeout(() => (fails ? failed(new Error(name)) : done()), ms)));
    };
    const part = (name: string) => {
      const how = work(name, 4000, true);
      return () => (ends++, how());
    };
    const quitting: Quitting = new Quitting({
      may: () => mayQuit,
      closing: () => undefined,
      plan: () =>
        empty
          ? null
          : {
              parts: { a: part('a'), b: part('b'), c: part('c') },
              close: async () => {
                closes++;
                await Promise.resolve()
                  .then(work('chord-data', CLOSE_MS, false))
                  .finally(() => (savedAt = Date.now()));
              },
            },
      quit: () => electron.quit(),
      exit: () => electron.exit(),
      kill: () => electron.kill(),
      reopen: (urls) => {
        invariant(!electron.ended, 'reopened by a process that had ended');
        reopened.push(urls);
      },
    });
    const electron: Electron = new Electron(sim);
    quitting.hear(electron.app as never);

    const check = () => {
      if (quitting.begun) begunAt ??= Date.now();
      else {
        invariant(begunAt === null, 'it had begun, and goes on');
        invariant(ends === 0 && closes === 0 && !electron.ended, 'something ended with no quit begun');
      }
      invariant(closes <= 1 && ends <= 3, 'ended twice');
      invariant(reopened.length <= 1, 'started twice');
      if (!electron.ended) return;
      invariant(empty || savedAt !== null, 'ended with chord-data open');
      invariant(reopened.length === (started ? 1 : 0), `started ${reopened.length} times, asked: ${started}`);
      if (started) invariant(JSON.stringify(reopened[0]) === JSON.stringify(links), `opened ${JSON.stringify(reopened[0])} of ${JSON.stringify(links)}`);
    };
    const advance = async (ms: number) => {
      for (let gone = 0; gone < ms; gone += 50) {
        await sim.advance(50);
        check();
      }
    };

    for (let i = rng.int(4); i > 0; i--) electron.open(rng.pick(['goes', 'goes', 'goes', 'refuses', 'hangs', 'comes back']));
    let n = 0;
    const link = () => {
      if (electron.ended) return;
      const urls = Array.from({ length: rng.int(3) }, () => `https://example.com/${n++}`);
      const taken = quitting.startedAgain(urls);
      sim.log(`started with ${urls.length} links: ${taken ? 'kept' : 'the running Chord’s'}`);
      invariant(taken === quitting.begun, 'a link is the running Chord’s, or the next one’s');
      if (!taken) return;
      started = true;
      links.push(...urls);
    };
    const steps = 4 + rng.int(12);
    for (let i = 0; i < steps; i++) {
      const what = rng.pick(['quit', 'quit', 'link', 'link', 'may', 'wait', 'wait', 'window']);
      if (what === 'quit') {
        sim.log(`Quit (${mayQuit ? 'it may' : 'it’s asked: Stay'})`);
        electron.quit();
        if (!mayQuit && !quitting.begun) seen.stayed++;
      } else if (what === 'link') link();
      else if (what === 'may') mayQuit = !mayQuit;
      else if (what === 'window' && !electron.ended && !quitting.begun) electron.open(rng.pick(['goes', 'refuses', 'comes back']));
      check();
      if (what === 'wait' || rng.chance(0.4)) await advance(rng.chance(0.8) ? rng.int(300) : rng.int(6000));
    }
    mayQuit = true;
    sim.log('Quit, at last');
    electron.quit();
    check();
    // Links come to the very end.
    const limit = QUIT_LIMIT_MS + CLOSE_MS + GO_LIMIT_MS + KILL_LIMIT_MS + 100;
    while (!electron.ended && Date.now() - begunAt! <= limit) {
      if (rng.chance(0.02)) link();
      await advance(50);
    }
    invariant(electron.ended !== null, `still there after ${limit} ms`);
    await sim.settle(20_000);
    check();
    seen[electron.ended!]++;
    if (started) seen.reopened++;
  });
  // Each way there is was gone down, or this shows nothing.
  if (!process.env['SIM_SEED']) for (const [what, times] of Object.entries(seen)) expect(times, what).toBeGreaterThan(20);
});
