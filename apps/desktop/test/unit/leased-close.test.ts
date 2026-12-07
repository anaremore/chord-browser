/**
 * #939: a page whose sends the assistant holds is closed by main (control/leased-close.ts): its answers in, then its
 * processes killed (only those every page of which is going, each pid checked), a quiet moment with Fetch on, then the
 * close. The send hold and the lease are faked here (their own rows: leased-close-hold.test.ts).
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const log: string[] = [];
let metrics: { pid: number; type: string }[] = [];
let all: unknown[] = [];
const fromId = vi.fn();

vi.mock('electron', () => ({
  app: { getAppMetrics: () => metrics },
  webContents: { getAllWebContents: () => all },
  webFrameMain: { fromId: (...a: unknown[]) => fromId(...a) },
}));

let held = true;
let settled = true;
/** The answers never come in (a close that stalls). */
let stalls = false;
/** Whether the top's empty page commits (the graceful part's end); false: the steps fail, and the kill follows. */
let commits = false;
let current: ReturnType<typeof page> | null = null;
vi.mock('../../src/main/control/user-watch', () => ({
  userTabHeld: () => held,
  userTabClosing: (host: unknown) =>
    held
      ? {
          host,
          top: undefined,
          pageSession: () => true,
          frames: () => [],
          send: async (method: string, params: { url?: string }) => {
            if (method === 'Page.navigate') {
              log.push(`navigate ${params.url}`);
              if (!commits) throw new Error('refused');
              queueMicrotask(() => current?.debugger.emit('message', {}, 'Page.frameNavigated', { frame: { url: params.url } }));
            }
            return {};
          },
          unpin: () => log.push('unpin'),
        }
      : null,
}));
vi.mock('../../src/main/control/sends', () => ({
  sendsGoing: () => (log.push('going'), true),
  sendsSettled: async () => (log.push('settled'), stalls ? new Promise<boolean>(() => undefined) : settled),
  sendsQuiet: async () => (log.push('quiet'), true),
  sendsServe: () => undefined,
  sendsServed: () => true,
  sendsGone: () => undefined,
}));

/** A page: frames as [Chromium id, OS pid]; `workers` the Chromium ids of its session's running service workers. */
function page(frames: [number, number][], workers: number[] = []) {
  const contents = new EventEmitter() as EventEmitter & Record<string, unknown> & { debugger: EventEmitter };
  let destroyed = false;
  Object.assign(contents, {
    debugger: new EventEmitter(),
    isDestroyed: () => destroyed,
    stop: () => log.push('stop'),
    close: () => {
      log.push('close');
      destroyed = true;
      queueMicrotask(() => contents.emit('destroyed'));
    },
    mainFrame: { framesInSubtree: frames.map(([processId, osProcessId]) => ({ processId, osProcessId })) },
    session: { serviceWorkers: { getAllRunning: () => Object.fromEntries(workers.map((renderProcessId, i) => [i, { renderProcessId }])) } },
  });
  current = contents;
  return contents;
}

let kill: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log.length = 0;
  held = true;
  settled = true;
  stalls = false;
  commits = false;
  metrics = [];
  all = [];
  fromId.mockReset();
  kill = vi.spyOn(process, 'kill').mockImplementation(((pid: number) => {
    log.push(`kill ${pid}`);
    // Gone at once from the metrics.
    metrics = metrics.filter((m) => m.pid !== pid);
    return true;
  }) as typeof process.kill);
});
afterEach(() => {
  kill.mockRestore();
  vi.resetModules();
});

const renderers = (...pids: number[]) => (metrics = [...pids.map((pid) => ({ pid, type: 'Tab' })), { pid: process.pid, type: 'Browser' }]);

async function close(p: ReturnType<typeof page>): Promise<void> {
  const { closeLeasedPage } = await import('../../src/main/control/leased-close');
  await closeLeasedPage(p as unknown as WebContents);
}

describe('a held page’s close (#939)', () => {
  it('the steps failing: answers in, then its processes killed, a quiet moment with Fetch on, then the close; the lease after', async () => {
    const p = page([
      [1, 101],
      [2, 102],
    ]);
    renderers(101, 102);
    all = [p];
    await close(p);
    expect(log).toEqual(['going', 'stop', 'navigate about:blank', 'settled', 'kill 101', 'kill 102', 'quiet', 'close', 'unpin']);
  });

  it('let go of gracefully (the top committed main’s empty page, quiet): closed, nothing killed', async () => {
    commits = true;
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    await close(p);
    expect(log).toEqual(['going', 'stop', 'navigate about:blank', 'quiet', 'settled', 'close', 'unpin']);
  });

  it('a page no lease holds: closed at once, nothing killed', async () => {
    held = false;
    const p = page([[1, 101]]);
    renderers(101);
    await close(p);
    expect(log).toEqual(['close']);
  });

  it('answers not in by the deadline: killed all the same', async () => {
    settled = false;
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    await close(p);
    expect(log).toContain('kill 101');
  });

  it('one close, however often asked', async () => {
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    await Promise.all([closeLeasedPage(p as unknown as WebContents), closeLeasedPage(p as unknown as WebContents)]);
    expect(log.filter((l) => l === 'close')).toHaveLength(1);
  });

  it('a process a frame of it moved to while going is killed too', async () => {
    const p = page([[1, 101]]);
    renderers(101, 103);
    all = [p];
    fromId.mockReturnValue({ processId: 3, osProcessId: 103 });
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    const done = closeLeasedPage(p as unknown as WebContents);
    p.emit('did-frame-navigate', {}, 'https://x.example/', 200, 'OK', false, 3, 7);
    await done;
    expect(log).toEqual(expect.arrayContaining(['kill 101', 'kill 103']));
  });

  it('at quit: listed first, so each lease is pinned before any other part ends; at its cap, killed there and then, before quit stops waiting', async () => {
    stalls = true;
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    const { closeLeasedPagesAtQuit } = await import('../../src/main/control/leased-close');
    const { quitInOrder } = await import('../../src/main/quit');
    await quitInOrder({
      parts: { 'assistant tabs': () => closeLeasedPagesAtQuit(40), assistant: () => void log.push('assistant ends') },
      close: async () => void log.push('data closes'),
      quit: () => log.push('quit'),
      limitMs: 200,
    });
    expect(log.indexOf('going')).toBeLessThan(log.indexOf('assistant ends'));
    expect(log.indexOf('kill 101')).toBeGreaterThan(-1);
    expect(log.indexOf('kill 101')).toBeLessThan(log.indexOf('data closes'));
  });

  it('at quit, nothing held: nothing to do', async () => {
    held = false;
    all = [page([[1, 101]])];
    renderers(101);
    const { closeLeasedPagesAtQuit } = await import('../../src/main/control/leased-close');
    await closeLeasedPagesAtQuit(40);
    expect(log).toEqual([]);
  });

  // What isn't killed: one row each beside the control above (killed).
  const spared: [string, () => ReturnType<typeof page>][] = [
    [
      'shared with a page that isn’t going (a tab you haven’t handed over)',
      () => {
        const p = page([[1, 101]]);
        all = [p, page([[1, 101]])];
        renderers(101);
        return p;
      },
    ],
    [
      'a service worker runs in it',
      () => {
        const p = page([[1, 101]]);
        all = [p, page([[9, 109]], [1])];
        renderers(101, 109);
        return p;
      },
    ],
    [
      'its pid is 0 (it would take Chord’s whole group)',
      () => {
        const p = page([[1, 0]]);
        all = [p];
        renderers(0);
        return p;
      },
    ],
    [
      'its pid is Chord’s own',
      () => {
        const p = page([[1, process.pid]]);
        all = [p];
        metrics = [{ pid: process.pid, type: 'Tab' }];
        return p;
      },
    ],
    [
      'its pid isn’t one of Chord’s renderers now (gone, or reused)',
      () => {
        const p = page([[1, 101]]);
        all = [p];
        renderers();
        return p;
      },
    ],
  ];
  it.each(spared)('not killed when %s; closed after its answers', async (_name, make) => {
    await close(make());
    expect(log.filter((l) => l.startsWith('kill'))).toEqual([]);
    expect(log).toEqual(['going', 'stop', 'navigate about:blank', 'settled', 'quiet', 'close', 'unpin']);
  });
});
