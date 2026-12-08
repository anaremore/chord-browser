/**
 * Seeded interleavings of a held page's close (control/leased-close.ts): main lets its frames go and then its top, while
 * the debugger answers late, never, or with a refusal; frames commit late or elsewhere; and outside events come in any
 * order: its renderer gone, its debugger let go by another, the page closed by itself, a frame leaving unsent, another
 * page coming to share one of its processes, a pid ending and begun again by another renderer, the close asked again,
 * quit's part. Some seeds have a window of its group closing through it first (its hold is theirs), and the page's
 * own lease over by then (a plain close, once theirs is over); a frame moving to another process; a shared worker of
 * its site that another page of its session may use; Chord's metrics listing pid 0 and its own pid as renderers; the page
 * an agent's tab (#959), held on its own hold, not a lease, and closed the same way.
 * Checked after every step: nothing is killed that a page not going uses, nor a pid begun again, nor pid 0 or Chord's
 * own; the page is closed once at most; its lease is let go of once, and only once it's gone; the page goes only once
 * the window closing through it has; its beforeunload is passed over while main's own navigation of it is under way
 * and none of main's steps has failed or run out, and never before main's first navigation or after that. Once it's
 * all over: the page and the window are gone, each lease let go of, and the close took no longer than its deadline
 * and the bounded waits after it; its outcome counts exactly the kills that came before it was recorded; if nothing
 * failed, it was let go of gently with nothing killed. Out of scope here (leased-close-hold.test.ts and
 * leased-close.test.ts have their rows): user-watch's pins and begins, and pages that close through each other.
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
    /** A window of its group closing through it (its debugger the page's), in some seeds. */
    kid: Page | null;
    /** The page's own lease over when its close is asked: a plain close. */
    plain: boolean;
    /** An agent's tab (#959), held on its own hold, not a lease: the same close. */
    agent: boolean;
    log: string[];
    frames: Record<string, { parent?: string; url: string; origin: string }>;
    served: Set<string>;
    /** A shared worker of the page's site running (some seeds). */
    sharedWorker: boolean;
    /** Main's steps for the page have failed (as the fakes see it), or run out. */
    stepsOver: () => boolean;
    /** Main's navigation of the page being asked now, in its Page.navigate. */
    inNavigate: boolean;
    /** Its frame a moves to another process (107) as main's page commits there. */
    moves: boolean;
  },
}));

vi.mock('electron', () => ({
  app: { getAppMetrics: () => world.metrics },
  webContents: { getAllWebContents: () => world.all },
  // A frame that moved to another process (its own, 107): seen as main's commit lands, in some seeds.
  webFrameMain: { fromId: (processId: number) => (processId === 7 ? { processId: 7, osProcessId: 107, origin: 'https://top.example' } : null) },
}));
vi.mock('../../src/main/control/reach', () => ({
  reachSiteOf: (url: string) => new URL(url).hostname,
}));
vi.mock('../../src/main/control/user-watch', () => ({
  userTabHeld: (contents: unknown) => world.run !== null && contents === world.run.page && !world.run.plain && !world.run.agent,
  userTabClosingPlainly: (contents: Page) => {
    const r = world.run!;
    r.log.push(contents === r.page ? 'plainly' : 'plainly other');
    return () => void r.log.push('plainly undone');
  },
  userTabClosing: (contents: Page) => (world.run!.agent && contents === world.run!.page ? null : pageClosing(contents)),
}));
vi.mock('../../src/main/agents/pickers', () => ({
  agentTabHeld: (contents: unknown) => world.run !== null && contents === world.run.page && !world.run.plain && world.run.agent,
  agentTabClosing: (contents: Page) => (world.run!.agent && contents === world.run!.page ? pageClosing(contents) : null),
}));
/** The page's closing (or its window's), as the hold it's held on gives it: a lease's, or an agent's tab's own. */
function pageClosing(contents: Page) {
  const r = world.run!;
  const { sim } = r;
  if (contents === r.page && r.plain) return null;
  if (contents === r.kid) return kidClosing(r.kid, r.page);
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
    pageSession: (on?: string) => on !== 'kid',
    frames: () => Object.entries(r.frames).map(([s, f]) => [s, f.parent] as [string, string | undefined]),
    send: (method: string, params: { url?: string }, session?: string) => {
      if (method === 'Target.getTargets') return later(() => ({ targetInfos: r.sharedWorker ? [{ url: 'https://top.example/w.js', browserContextId: 'ctx' }] : [] }));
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
        // Main's navigation of the page is under way here, for certain: passed over unless its steps are over.
        const over = r.stepsOver();
        r.inNavigate = true;
        contents.emit('will-prevent-unload', asked);
        r.inNavigate = false;
        r.log.push(`navigate ${session ?? 'top'}${asked.prevented ? ' (beforeunload passed)' : ''}`);
        if (asked.prevented === over) r.log.push(`wrong: its beforeunload ${asked.prevented ? 'passed over with main’s steps over' : 'kept with main’s navigation under way'}`);
        if (sim.rng.chance(0.05)) return later(() => ({ errorText: 'net::ERR_ABORTED' }));
        return later(() => {
          if (session && !sim.rng.chance(0.05)) r.served.add(session);
          // It commits, a moment later (sometimes somewhere else).
          setTimeout(() => {
            if (!contents.isDestroyed() && r.moves && session === 'a') contents.emit('did-frame-navigate', {}, params.url, 200, 'OK', false, 7, 1);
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
}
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
    // The window's (its pages' sessions are 'kid''s), or the page's.
    sendsGone: (_host: unknown, pageSession: (on?: string) => boolean) => {
      const r = world.run!;
      const theWindow = pageSession('kid');
      const gone = theWindow ? r.kid!.isDestroyed() : r.page.isDestroyed();
      r.log.push(`gone${theWindow ? ' kid' : ''}${gone ? '' : ' (page still there)'}`);
    },
  };
});

/** The window's close, through the page's hold: its top on session 'kid' of the page's debugger, no frames of its own. */
function kidClosing(kid: Page, page: Page) {
  const { sim, log } = world.run!;
  const later = <T>(value: () => T): Promise<T> => new Promise<T>((done) => setTimeout(() => done(value()), sim.rng.latency(200)));
  return {
    host: page,
    top: 'kid',
    pageSession: (on?: string) => on === 'kid',
    frames: () => [] as [string, string | undefined][],
    send: (method: string, params: { url?: string }) => {
      if (method === 'Target.getTargets') return later(() => ({ targetInfos: [] }));
      if (method === 'Page.getFrameTree') return later(() => ({ frameTree: { frame: { url: 'https://kid.example/', securityOrigin: 'https://kid.example' } } }));
      if (method === 'Page.navigate') {
        log.push('navigate kid');
        if (sim.rng.chance(0.2)) return new Promise(() => undefined);
        return later(() => {
          setTimeout(() => {
            if (!page.isDestroyed()) page.debugger.emit('message', {}, 'Page.frameNavigated', { frame: { url: params.url } }, 'kid');
          }, sim.rng.latency(100));
          return {};
        });
      }
      return later(() => ({}));
    },
    unpin: () => void log.push(kid.isDestroyed() ? 'unpin kid' : 'unpin kid (still there)'),
  };
}

const { closeLeasedPage, closeLeasedPagesAtQuit, leasedClosesForTests, CLOSE_MS } = await import('../../src/main/control/leased-close');

/** After the deadline: the answers' budget, the shared workers' read, the kill's wait, the quiet, the page's own end; and some ticks. */
const AFTER_DEADLINE_MS = 250 + 250 + 1000 + 50 + 1000 + 100;

function makePage(frames: [number, number][], session: object = {}): Page {
  const contents = new EventEmitter() as Page;
  let destroyed = false;
  Object.assign(contents, {
    debugger: new EventEmitter(),
    isDestroyed: () => destroyed,
    stop: () => undefined,
    // As Electron's: a close ends a moment later; a destroy at once.
    close: () => {
      world.run?.log.push(contents === world.run?.page ? 'close' : contents === world.run?.kid ? 'close kid' : 'close other');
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
    session: Object.assign(session, { serviceWorkers: { getAllRunning: () => ({}) } }),
  });
  return contents;
}

async function run(sim: Sim) {
  const lying = sim.rng.chance(0.15);
  const theSession = {};
  // The page: its top in 101, its frames in 102 and 103, nested two deep; some seeds also list frames in pid 0 and in
  // Chord's own pid, with the metrics lying that they're renderers.
  const page = makePage(
    [
      [1, 101],
      [2, 102],
      [3, 103],
      ...(lying
        ? ([
            [5, 0],
            [6, process.pid],
          ] as [number, number][])
        : []),
    ],
    theSession,
  );
  const hosted = sim.rng.chance(0.3);
  const kid = hosted ? makePage([[4, 104]]) : null;
  const log: string[] = [];
  let deadline = Infinity;
  /** Main's steps over as the fakes see them: something failed, or its deadline passed. */
  let failedSeen = false;
  world.run = {
    sim,
    page,
    kid,
    plain: hosted && sim.rng.chance(0.5),
    agent: sim.rng.chance(0.4),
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
    sharedWorker: sim.rng.chance(0.3),
    stepsOver: () => failedSeen || performance.now() >= deadline,
    inNavigate: false,
    moves: sim.rng.chance(0.3),
  };
  const fails = () => void ((failedSeen = true), log.push('fails'));
  world.metrics = [101, 102, 103, 104, 107]
    .map((pid) => ({ pid, type: 'Tab', creationTime: pid }))
    .concat(lying ? [{ pid: 0, type: 'Tab', creationTime: 0 }] : [])
    .concat([{ pid: process.pid, type: lying ? 'Tab' : 'Browser', creationTime: 1 }]);
  /** Pages that aren't going, and the pids they use now: never to be killed. */
  const others: Page[] = [];
  world.all = kid ? [page, kid] : [page];
  /** Pids begun again by another renderer since (never to be killed). */
  const reborn = new Set<number>();
  const pagePids = [101, 102, 103, 107];
  const killed: number[] = [];
  let killedBeforeClose = 0;
  const violations: string[] = [];
  /** Outcomes already recorded before this run; and each new one, with the page's and the window's kills before it. */
  const known = new Set(leasedClosesForTests());
  const outcomesSeen = new Map<{ graceful: boolean; killed: number }, { page: number; kid: number }>();
  const pageKills = () => killed.filter((p) => pagePids.includes(p)).length;
  const kidKills = () => killed.filter((p) => p === 104).length;
  const seeOutcomes = () => {
    for (const o of leasedClosesForTests()) if (!known.has(o) && !outcomesSeen.has(o)) outcomesSeen.set(o, { page: pageKills(), kid: kidKills() });
  };
  const kill = vi.spyOn(process, 'kill').mockImplementation(((pid: number) => {
    // Any outcome recorded since the last look came before this kill.
    seeOutcomes();
    const protectedNow = new Set(others.flatMap((o) => (o.mainFrame as { framesInSubtree: { osProcessId: number }[] }).framesInSubtree.map((f) => f.osProcessId)));
    // Noted, and checked after the step: the module's own try around process.kill would swallow a throw here.
    const wrong = [
      [pid > 0 && pid !== process.pid, `killed pid ${pid}`],
      [!protectedNow.has(pid), `killed pid ${pid}, which a page that isn't going uses`],
      [!reborn.has(pid), `killed pid ${pid}, begun again by another renderer since`],
      [[...pagePids, 104].includes(pid), `killed pid ${pid}, never the page's nor the window's`],
    ] as const;
    for (const [ok, what] of wrong) if (!ok) violations.push(what);
    killed.push(pid);
    if (pagePids.includes(pid) && !log.includes('close')) killedBeforeClose++;
    sim.log(`kill ${pid}`);
    // As Chromium tells it: the process gone, then its top's renderer gone, or its frame's session detached.
    setTimeout(() => {
      world.metrics = world.metrics.filter((m) => m.pid !== pid);
      if (pid === 104) {
        if (kid && !kid.isDestroyed()) kid.emit('render-process-gone', {}, { reason: 'killed' });
        return;
      }
      if (page.isDestroyed()) return;
      if (pid === 101) {
        failedSeen = true;
        page.emit('render-process-gone', {}, { reason: 'killed' });
      } else if (pid === 102 || pid === 103) {
        const session = pid === 102 ? 'a' : 'b';
        // A frame main hadn't sent away yet: a failure of its steps.
        if (!log.some((l) => l.startsWith(`navigate ${session}`))) failedSeen = true;
        page.debugger.emit('message', {}, 'Target.detachedFromTarget', { sessionId: session });
      }
    }, sim.rng.latency(200));
    return true;
  }) as typeof process.kill);
  try {
    // Outside main's own navigation: never passed over before main's first navigation of it, nor once its steps are over.
    page.on('will-prevent-unload', (asked: { prevented: boolean }) => {
      if (world.run?.inNavigate) return;
      const sent = log.some((l) => l.startsWith('navigate ') && !l.startsWith('navigate kid'));
      if (asked.prevented && (!sent || world.run!.stepsOver())) violations.push(`its own beforeunload passed over ${sent ? 'with main’s steps over' : 'before main navigated it'}`);
    });
    // The window closing through it first: the page's hold is theirs.
    let kidDone = !kid;
    if (kid) {
      void closeLeasedPage(kid as unknown as WebContents).then(() => (kidDone = true));
      sim.log('the window’s close asked');
      kid.once('destroyed', () => undefined);
      await sim.advance(sim.rng.latency(100));
    }
    let closedByItself = false;
    page.once('destroyed', () => {
      if (kid && !kid.isDestroyed() && !closedByItself) violations.push('the page went before the window closing through it');
    });
    const start = performance.now();
    deadline = world.run.plain ? Infinity : start + CLOSE_MS;
    let done = false;
    let took = 0;
    const closed = closeLeasedPage(page as unknown as WebContents).then(() => {
      done = true;
      took = performance.now() - start;
    });
    sim.log(world.run.plain ? 'close asked (its lease over)' : 'close asked');
    const events: [string, () => void][] = [
      ['its renderer gone', () => void (fails(), page.emit('render-process-gone', {}, { reason: 'crashed' }))],
      ['its debugger let go by another', () => void (fails(), page.debugger.emit('detach', {}, 'canceled_by_user'))],
      ['closed by itself', () => void ((closedByItself = true), page.destroy())],
      [
        'a frame leaving unsent',
        () =>
          void (
            log.some((l) => l.startsWith('navigate b')) || fails(),
            page.debugger.emit('message', {}, 'Target.detachedFromTarget', {
              sessionId: 'b',
            })
          ),
      ],
      [
        'another page comes to share 102',
        () => {
          // Sometimes of the page's own session (a shared worker of its site may be theirs).
          const other = makePage([[2, 102]], sim.rng.chance(0.5) ? theSession : {});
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
    const ownClose = events.find(([name]) => name.startsWith('the page’s own close'))!;
    for (let step = 0; step < 12 && !done; step++) {
      await sim.advance(sim.rng.latency(300));
      // Its own beforeunload, often: while main's navigation is under way, and after.
      const [name, act] = sim.rng.chance(0.25) ? ownClose : sim.rng.chance(0.35) ? sim.rng.pick(events) : [null, null];
      if (name && act) {
        sim.log(name);
        if (!page.isDestroyed() || name === 'quit’s part') act();
      }
      seeOutcomes();
      invariant(violations.length === 0, violations.join('; '));
      invariant(!log.some((l) => l.startsWith('wrong:')), log.filter((l) => l.startsWith('wrong:')).join('; '));
      invariant(log.filter((l) => l === 'close').length <= 1, 'closed more than once');
      invariant(!log.includes('unpin (page still there)'), 'its lease let go of while the page was still there');
      invariant(!log.includes('unpin kid (still there)'), 'the window’s lease let go of while it was still there');
      invariant(!log.includes('gone (page still there)'), 'its hold let go of while the page was still there');
    }
    await sim.settle();
    await closed;
    seeOutcomes();
    invariant(violations.length === 0, violations.join('; '));
    invariant(!log.some((l) => l.startsWith('wrong:')), log.filter((l) => l.startsWith('wrong:')).join('; '));
    invariant(page.isDestroyed(), 'the page is gone');
    invariant(!kid || (kid.isDestroyed() && kidDone), 'the window is gone');
    const unpins = log.filter((l) => l.startsWith('unpin') && !l.startsWith('unpin kid')).length;
    invariant(unpins === (world.run.plain ? 0 : 1), `its lease let go of ${unpins} times`);
    invariant(!kid || log.filter((l) => l.startsWith('unpin kid')).length === 1, 'the window’s lease let go of once');
    invariant(done && took <= CLOSE_MS + AFTER_DEADLINE_MS, `its close took ${Math.round(took)} ms`);
    // Its outcome (and the window's) counts the kills that came before it was recorded (a foreign detach's and quit's
    // too), no more and no fewer.
    const outcomes = [...outcomesSeen];
    invariant(outcomes.length === (world.run.plain ? 0 : 1) + (kid ? 1 : 0), `${outcomes.length} outcomes recorded`);
    const pageOutcome = world.run.plain ? undefined : kid ? outcomes.find(([o, at]) => o.killed === at.page && o.killed !== at.kid)?.[0] ?? outcomes.find(([o, at]) => o.killed === at.page)?.[0] : outcomes[0]?.[0];
    for (const [o, at] of outcomes) invariant(o.killed === at.page || o.killed === at.kid, `an outcome counts ${o.killed} kills; ${at.page} of the page's and ${at.kid} of the window's came before it`);
    if (!world.run.plain) {
      const [o, at] = outcomes.find(([x]) => x === pageOutcome) ?? [undefined, undefined];
      invariant(o !== undefined && at !== undefined && o.killed === at.page, 'its close recorded, with its kills');
    }
    // Gently: any kill before main closed it came from its debugger let go, or quit's cap.
    if (pageOutcome?.graceful) {
      invariant(
        ['a', 'b', 'top'].every((at) => log.some((l) => l.startsWith(`navigate ${at}`))),
        'let go of gently, yet not every frame and the top were sent away',
      );
      // Each level (b, then a, then the top) followed by a quiet moment before the next.
      const order = log.filter((l) => /^(navigate (a|b|top)|quiet)/.test(l)).map((l) => l.split(' ').slice(0, 2).join(' '));
      // (The window's own quiet moments, through the same hold, can come between.)
      const levels = kid ? /navigate b,(quiet,)+navigate a,(quiet,)+navigate top,quiet/.test(order.join(',')) : order.join(',').startsWith('navigate b,quiet,navigate a,quiet,navigate top,quiet');
      invariant(levels, `let go of gently, yet in the order ${order.join(',')}`);
      // Anything main didn't do before the top was sent away: never gently.
      const top = log.findIndex((l) => l.startsWith('navigate top'));
      invariant(!log.slice(0, top).includes('fails'), 'let go of gently, though something failed before its top was sent away');
      invariant(killedBeforeClose === 0 || sim.trace.some((l) => l === 'its debugger let go by another' || l === 'quit’s part'), 'let go of gently, yet killed');
    }
  } finally {
    kill.mockRestore();
    for (const o of others) o.destroy();
    kid?.destroy();
    world.run = null;
  }
}

describe('a held page’s close, interleaved (#939)', () => {
  it('holds its invariants whatever the order', async () => {
    await forSeeds(300, run);
  }, 60_000);
});
