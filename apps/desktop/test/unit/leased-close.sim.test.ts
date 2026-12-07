/**
 * Seeded interleavings of a held page's close (control/leased-close.ts): main lets its frames go and then its top, while
 * the debugger answers late, never, or with a refusal; frames commit late or elsewhere; and outside events come in any
 * order: its renderer gone, its debugger let go by another, the page closed by itself, a frame leaving unsent, another
 * page coming to share one of its processes, a pid ending and begun again by another renderer, the close asked again,
 * quit's part. Checked after every step: nothing is killed that a page not going uses, nor a pid begun again, nor pid
 * 0 or Chord's own; the page is closed once at most; its lease is let go of once, and only once it's gone; its
 * beforeunload is passed over only while main's own navigation is under way. Once it's all over: the page is gone, its
 * lease let go of, and its close took no longer than its deadline and the bounded waits after it; if nothing failed,
 * it was let go of gently with nothing killed.
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, it, vi } from 'vitest';
import { forSeeds, invariant, type Sim } from './sim-kit';

type Page = EventEmitter &
  Record<string, unknown> & {
    debugger: EventEmitter;
    isDestroyed(): boolean;
    destroy(): void;
  };

const world = vi.hoisted(() => ({
  metrics: [] as { pid: number; type: string; creationTime: number }[],
  all: [] as unknown[],
  run: null as null | {
    sim: Sim;
    page: Page;
    log: string[];
    frames: Record<string, { parent?: string; url: string; origin: string }>;
    served: Set<string>;
  },
}));

vi.mock('electron', () => ({
  app: { getAppMetrics: () => world.metrics },
  webContents: { getAllWebContents: () => world.all },
  webFrameMain: { fromId: () => null },
}));
vi.mock('../../src/main/control/reach', () => ({
  reachSiteOf: (url: string) => new URL(url).hostname,
}));
vi.mock('../../src/main/control/user-watch', () => ({
  userTabHeld: (contents: unknown) => contents === world.run?.page,
  userTabClosing: (contents: Page) => {
    const r = world.run!;
    const { sim } = r;
    /** An answer of the debugger's: late, sometimes never. */
    const later = <T>(value: () => T): Promise<T> =>
      sim.rng.chance(0.04)
        ? new Promise<T>(() => undefined)
        : new Promise<T>((done) => {
            setTimeout(() => done(value()), sim.rng.latency(400));
          });
    return {
      host: contents,
      top: undefined,
      pageSession: () => true,
      frames: () => Object.entries(r.frames).map(([s, f]) => [s, f.parent] as [string, string | undefined]),
      send: (method: string, params: { url?: string }, session?: string) => {
        if (method === 'Target.getTargets') return later(() => ({ targetInfos: [] }));
        if (method === 'Page.getFrameTree') {
          const f = session ? r.frames[session] : { url: 'https://top.example/', origin: 'https://top.example' };
          return later(() =>
            f
              ? {
                  frameTree: {
                    frame: { url: f.url, securityOrigin: f.origin },
                  },
                }
              : null,
          );
        }
        if (method === 'Page.navigate') {
          // Its beforeunload, asked as main's navigation begins: passed over only if main's own is under way.
          const asked = {
            prevented: false,
            preventDefault: () => void (asked.prevented = true),
          };
          contents.emit('will-prevent-unload', asked);
          r.log.push(`navigate ${session ?? 'top'}${asked.prevented ? ' (beforeunload passed)' : ''}`);
          if (sim.rng.chance(0.05)) return later(() => ({ errorText: 'net::ERR_ABORTED' }));
          return later(() => {
            if (session && !sim.rng.chance(0.05)) r.served.add(session);
            // It commits, a moment later (sometimes somewhere else).
            setTimeout(() => {
              if (!contents.isDestroyed())
                contents.debugger.emit(
                  'message',
                  {},
                  'Page.frameNavigated',
                  {
                    frame: {
                      url: sim.rng.chance(0.03) ? 'https://elsewhere.example/' : params.url,
                    },
                  },
                  session,
                );
            }, sim.rng.latency(100));
            return {};
          });
        }
        return later(() => ({}));
      },
      unpin: () => {
        r.log.push(contents.isDestroyed() ? 'unpin' : 'unpin (page still there)');
      },
    };
  },
}));
vi.mock('../../src/main/control/sends', () => {
  /** Like the real ones: an answer by `until` at the latest (sometimes that it didn't settle). */
  const wait = (until: number) =>
    new Promise<boolean>((done) => {
      const { rng } = world.run!.sim;
      const at = rng.latency(300);
      const left = Math.max(0, until - performance.now());
      setTimeout(() => done(at <= left && !rng.chance(0.1)), Math.min(at, left));
    });
  return {
    sendsGoing: () => true,
    sendsSettled: (_host: unknown, until: number) => wait(until),
    sendsQuiet: (_host: unknown, _ms: number, until: number) => (world.run!.log.push('quiet'), wait(until)),
    sendsServe: () => undefined,
    sendsServed: (_host: unknown, session: string) => world.run!.served.has(session),
    sendsGone: () => world.run!.log.push(world.run!.page.isDestroyed() ? 'gone' : 'gone (page still there)'),
  };
});

const { closeLeasedPage, closeLeasedPagesAtQuit, leasedClosesForTests, pageGoingByMain, CLOSE_MS } = await import('../../src/main/control/leased-close');

/** After the deadline: the answers' budget, the shared workers' read, the kill's wait, the quiet, the page's own end; and some ticks. */
const AFTER_DEADLINE_MS = 250 + 250 + 1000 + 50 + 1000 + 100;

function makePage(frames: [number, number][]): Page {
  const contents = new EventEmitter() as Page;
  let destroyed = false;
  Object.assign(contents, {
    debugger: new EventEmitter(),
    isDestroyed: () => destroyed,
    stop: () => undefined,
    // As Electron's: a close ends a moment later; a destroy at once.
    close: () => {
      world.run?.log.push(contents === world.run?.page ? 'close' : 'close other');
      setTimeout(() => contents.destroy(), world.run ? world.run.sim.rng.latency(100) : 0);
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      contents.emit('destroyed');
    },
    mainFrame: {
      framesInSubtree: frames.map(([processId, osProcessId]) => ({
        processId,
        osProcessId,
        origin: 'https://top.example',
      })),
    },
    session: { serviceWorkers: { getAllRunning: () => ({}) } },
  });
  return contents;
}

async function run(sim: Sim) {
  // The page: its top in 101, its frames in 102 and 103, nested two deep.
  const page = makePage([
    [1, 101],
    [2, 102],
    [3, 103],
  ]);
  const log: string[] = [];
  world.run = {
    sim,
    page,
    log,
    frames: {
      a: { url: 'https://a.example/x', origin: 'https://a.example' },
      b: {
        parent: 'a',
        url: 'https://b.example/',
        origin: 'https://b.example',
      },
    },
    served: new Set(),
  };
  world.metrics = [101, 102, 103].map((pid) => ({ pid, type: 'Tab', creationTime: pid })).concat([{ pid: process.pid, type: 'Browser', creationTime: 1 }]);
  /** Pages that aren't going, and the pids they use now: never to be killed. */
  const others: Page[] = [];
  world.all = [page];
  /** Pids begun again by another renderer since (never to be killed). */
  const reborn = new Set<number>();
  const killed: number[] = [];
  let killedBeforeClose = 0;
  const violations: string[] = [];
  const kill = vi.spyOn(process, 'kill').mockImplementation(((pid: number) => {
    const protectedNow = new Set(others.flatMap((o) => (o.mainFrame as { framesInSubtree: { osProcessId: number }[] }).framesInSubtree.map((f) => f.osProcessId)));
    // Noted, and checked after the step: the module's own try around process.kill would swallow a throw here.
    const wrong = [
      [pid > 0 && pid !== process.pid, `killed pid ${pid}`],
      [!protectedNow.has(pid), `killed pid ${pid}, which a page that isn't going uses`],
      [!reborn.has(pid), `killed pid ${pid}, begun again by another renderer since`],
      [[101, 102, 103].includes(pid), `killed pid ${pid}, never the page's`],
    ] as const;
    for (const [ok, what] of wrong) if (!ok) violations.push(what);
    killed.push(pid);
    if (!log.includes('close')) killedBeforeClose++;
    sim.log(`kill ${pid}`);
    // As Chromium tells it: the process gone, then its top's renderer gone, or its frame's session detached.
    setTimeout(() => {
      world.metrics = world.metrics.filter((m) => m.pid !== pid);
      if (page.isDestroyed()) return;
      if (pid === 101) page.emit('render-process-gone', {}, { reason: 'killed' });
      else
        page.debugger.emit('message', {}, 'Target.detachedFromTarget', {
          sessionId: pid === 102 ? 'a' : 'b',
        });
    }, sim.rng.latency(200));
    return true;
  }) as typeof process.kill);
  try {
    // Main's own listener runs first (prepended): its beforeunload passed over exactly while main's navigation is under way.
    page.on('will-prevent-unload', (asked: { prevented: boolean }) => {
      invariant(asked.prevented === pageGoingByMain(page), `its beforeunload ${asked.prevented ? 'passed over' : 'kept'} with main's navigation ${pageGoingByMain(page) ? '' : 'not '}under way`);
    });
    const before = leasedClosesForTests().at(-1);
    const start = performance.now();
    let done = false;
    let took = 0;
    const closed = closeLeasedPage(page as unknown as WebContents).then(() => {
      done = true;
      took = performance.now() - start;
    });
    sim.log('close asked');
    const events: [string, () => void][] = [
      ['its renderer gone', () => void (log.push('fails'), page.emit('render-process-gone', {}, { reason: 'crashed' }))],
      ['its debugger let go by another', () => void (log.push('fails'), page.debugger.emit('detach', {}, 'canceled_by_user'))],
      ['closed by itself', () => void page.destroy()],
      [
        'a frame leaving unsent',
        () =>
          void (
            log.some((l) => l.startsWith('navigate b')) || log.push('fails'),
            page.debugger.emit('message', {}, 'Target.detachedFromTarget', {
              sessionId: 'b',
            })
          ),
      ],
      [
        'another page comes to share 102',
        () => {
          const other = makePage([[2, 102]]);
          others.push(other);
          world.all = [...world.all, other];
        },
      ],
      [
        '103 ends and is begun again by another renderer',
        () => {
          reborn.add(103);
          world.metrics = world.metrics.map((m) => (m.pid === 103 ? { ...m, creationTime: 9999 } : m));
        },
      ],
      ['the close asked again', () => void closeLeasedPage(page as unknown as WebContents)],
      ['quit’s part', () => void closeLeasedPagesAtQuit(sim.rng.int(3000))],
      [
        'the page’s own close meanwhile',
        () => {
          const asked = {
            prevented: false,
            preventDefault: () => void (asked.prevented = true),
          };
          page.emit('will-prevent-unload', asked);
        },
      ],
    ];
    // Some seeds have another page come to share a process, or a pid begun again, early on (before any kill).
    const early = events.filter(([name]) => name.startsWith('another page') || name.startsWith('103 ends'));
    for (const [name, act] of early) {
      if (sim.rng.chance(0.3))
        setTimeout(() => {
          sim.log(name);
          if (!page.isDestroyed()) act();
        }, sim.rng.int(CLOSE_MS));
    }
    for (let step = 0; step < 12 && !done; step++) {
      await sim.advance(sim.rng.latency(300));
      if (sim.rng.chance(0.35)) {
        const [name, act] = sim.rng.pick(events);
        sim.log(name);
        if (!page.isDestroyed() || name === 'quit’s part') act();
      }
      invariant(violations.length === 0, violations.join('; '));
      invariant(log.filter((l) => l === 'close').length <= 1, 'closed more than once');
      invariant(!log.includes('unpin (page still there)'), 'its lease let go of while the page was still there');
      invariant(!log.includes('gone (page still there)'), 'its hold let go of while the page was still there');
    }
    await sim.settle();
    await closed;
    invariant(violations.length === 0, violations.join('; '));
    invariant(page.isDestroyed(), 'the page is gone');
    invariant(log.filter((l) => l.startsWith('unpin')).length === 1, `its lease let go of once (${log.filter((l) => l.startsWith('unpin')).length})`);
    invariant(done && took <= CLOSE_MS + AFTER_DEADLINE_MS, `its close took ${Math.round(took)} ms`);
    const outcome = leasedClosesForTests().at(-1);
    invariant(outcome !== undefined && outcome !== before, 'its close recorded');
    // Its outcome counts kills that came (a foreign detach's and quit's too), and no others.
    invariant(outcome !== undefined && outcome.killed <= killed.length, `its outcome counts ${outcome?.killed} kills, ${killed.length} came`);
    // Gently: any kill before main closed it came from its debugger let go, or quit's cap.
    if (outcome?.graceful) {
      invariant(
        ['a', 'b', 'top'].every((at) => log.some((l) => l.startsWith(`navigate ${at}`))),
        'let go of gently, yet not every frame and the top were sent away',
      );
      // Each level (b, then a, then the top) followed by a quiet moment before the next.
      const order = log.filter((l) => /^(navigate|quiet)/.test(l)).map((l) => l.split(' ').slice(0, 2).join(' '));
      invariant(order.join(',').startsWith('navigate b,quiet,navigate a,quiet,navigate top,quiet'), `let go of gently, yet in the order ${order.join(',')}`);
      // Anything main didn't do before the top was sent away: never gently.
      const top = log.findIndex((l) => l.startsWith('navigate top'));
      invariant(!log.slice(0, top).includes('fails'), 'let go of gently, though something failed before its top was sent away');
      invariant(killedBeforeClose === 0 || sim.trace.some((l) => l === 'its debugger let go by another' || l === 'quit’s part'), 'let go of gently, yet killed');
    }
  } finally {
    kill.mockRestore();
    for (const o of others) o.destroy();
    world.run = null;
  }
}

describe('a held page’s close, interleaved (#939)', () => {
  it('holds its invariants whatever the order', async () => {
    await forSeeds(300, run);
  }, 60_000);
});
