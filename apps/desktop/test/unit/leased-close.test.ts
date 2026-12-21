/**
 * #939: a page whose sends the assistant holds is closed by main (control/leased-close.ts): its frames let go of
 * gently, deepest first, to main's own empty pages, then its top; or, when that fails, its answers in, then its
 * processes killed (only those nothing not going uses, each pid checked), a quiet moment with Fetch on, then the close.
 * The send hold and the lease are faked here (their own rows: leased-close-hold.test.ts); the page's debugger answers
 * as Chromium's does, as far as the close asks it. A page destroyed takes its debugger with it (`detachOnDestroy`): of a pair each
 * closing through the other, one still going then ends by the kill that detach brings; so the first goes only once
 * the other's steps are over (#965).
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const log: string[] = [];
let metrics: { pid: number; type: string; creationTime: number }[] = [];
let all: Page[] = [];
const fromId = vi.fn();

vi.mock('electron', () => ({
  app: { getAppMetrics: () => metrics },
  webContents: { getAllWebContents: () => all },
  webFrameMain: { fromId: (...a: unknown[]) => fromId(...a) },
}));
vi.mock('../../src/main/control/reach', () => ({ reachSiteOf: (url: string) => new URL(url).hostname }));

/** A frame session of the page: its parent's (the top's: undefined), its address and origin, and how it answers a navigation. */
interface FrameRow {
  parent?: string;
  url: string;
  origin: string;
  /** 'commits' (main's page arrives), 'refused', 'never' (no answer), 'unserved' (it commits, but not as main served it). */
  how?: 'commits' | 'refused' | 'never' | 'unserved';
}
let frames: Record<string, FrameRow> = {};
let topHow: FrameRow['how'] = 'commits';
let held = true;
/** Pages whose own lease is over (no hold of their own), while others may still be held. */
const unheld = new Set<Page>();
let settled = true;
/** The answers never come in (a close that stalls). */
let stalls = false;
/** The page's own browser context, as its target says (null: it can't be read). */
let ownContext: string | null = 'ctx-page';
/** Other pages about, for a row of the killed table. */
let others: Page[] = [];
/** Shared workers running: an address (in the page's own browser context), or its target info as given. */
let sharedWorkers: (string | { url: string; browserContextId: string })[] = [];
let served = new Set<string>();
/** For each settle: how long it was given, from when it was asked. */
const settleLeft: number[] = [];
/** Each page's host (a window of a group: the acted tab), when it isn't the page itself. */
const hosts = new Map<Page, Page>();
/** Run as a navigation of main's is sent (a pid begun again meanwhile, say). */
let onNavigate: (() => void) | null = null;
/** Pages whose top never answers main's navigation, whatever `topHow` says. */
const slow = new Set<Page>();
/** How long a killed pid stays in the metrics, for that pid alone (else `lingers`). */
const lingerFor = new Map<number, number>();
/** Pages whose close doesn't end them. */
const stuck = new Set<Page>();
/** A page destroyed lets go of its debugger, as Chromium's does: whatever is held on it sees `detach`. */
let detachOnDestroy = false;
/** Something throws: reading the page's frames as its close is set up, or the wait for its answers. */
let throws: 'frames' | 'settle' | 'targets' | 'gone' | null = null;
/** With `throws = 'settle'`: only this page's wait for its answers throws (null: every page's). */
let settleThrowsOn: Page | null = null;

const hostOf = (p: Page) => hosts.get(p) ?? p;
const throwing = (what: typeof throws) => {
  if (throws === what) throw new Error(`no ${what}`);
};

/** An agent's tab (#959): main closes it on its own hold, as a held tab of yours; `agentOff`, its hold not on. */
const agentTabs = new Set<Page>();
const agentOff = new Set<Page>();
/** The page's closing, as the hold it's held on gives it (the user's or the agent's: the same to the close). */
function closingOf(contents: Page) {
  const on = hostOf(contents);
  const closing = {
    host: on,
    top: undefined,
    pageSession: () => true,
    frames: () => (throwing('frames'), Object.entries(frames).map(([s, f]) => [s, f.parent] as [string, string | undefined])),
    send: async (method: string, params: { url?: string }, session?: string) => {
      if (method === 'Target.getTargetInfo') return ownContext === null ? Promise.reject(new Error('no answer')) : { targetInfo: { browserContextId: ownContext } };
      if (method === 'Target.getTargets') return { targetInfos: sharedWorkers.map((w) => (typeof w === 'string' ? { url: w, browserContextId: 'ctx-page' } : w)) };
      if (method === 'Page.getFrameTree') {
        const f = session ? frames[session] : { url: 'https://top.example/', origin: 'https://top.example' };
        return f ? { frameTree: { frame: { url: f.url, securityOrigin: f.origin } } } : null;
      }
      if (method === 'Page.navigate') {
        onNavigate?.();
        log.push(`navigate ${session ?? 'top'} ${params.url?.replace(/chord-gone=[0-9a-f]+/, 'chord-gone=*')}`);
        // Its beforeunload, as Chromium asks for main's own navigation: heard while it's under way.
        const asked = { prevented: false, preventDefault: () => void (asked.prevented = true) };
        contents.emit('will-prevent-unload', asked);
        if (asked.prevented) log.push('beforeunload passed');
        const how = slow.has(contents) ? 'never' : session ? frames[session]?.how : topHow;
        if (how === 'refused') return { errorText: 'net::ERR_ABORTED' };
        if (how === 'never') return new Promise(() => undefined);
        if (how !== 'unserved' && session) served.add(session);
        queueMicrotask(() => on.debugger.emit('message', {}, 'Page.frameNavigated', { frame: { url: params.url } }, session));
        return {};
      }
      return {};
    },
    unpin: () => log.push('unpin'),
  };
  // A send that throws as it's sent (its debugger gone between reads), not as an answer.
  const send = closing.send;
  closing.send = (method: string, params: { url?: string }, session?: string) => (method === 'Target.getTargets' && throwing('targets'), send(method, params, session));
  return closing;
}
vi.mock('../../src/main/control/user-watch', () => ({
  userTabHeld: (contents: Page) => held && !agentTabs.has(contents),
  userTabClosingPlainly: (contents: Page) => (log.push(`plainly ${contents === all[0] ? 'tab' : 'other'}`), () => void log.push('plainly undone')),
  userTabClosing: (contents: Page) => (!held || unheld.has(contents) || agentTabs.has(contents) ? null : closingOf(contents)),
}));
vi.mock('../../src/main/agents/pickers', () => ({
  agentTabHeld: (contents: Page) => agentTabs.has(contents) && !agentOff.has(contents),
  agentTabClosing: (contents: Page) => (agentTabs.has(contents) && !agentOff.has(contents) ? closingOf(contents) : null),
}));
vi.mock('../../src/main/control/sends', () => ({
  sendsGoing: () => (log.push('going'), true),
  sendsSettled: async (host: unknown, until: number) => (log.push('settled'), (settleThrowsOn === null || host === settleThrowsOn) && throwing('settle'), settleLeft.push(until - performance.now()), stalls ? new Promise<boolean>(() => undefined) : settled),
  // Its quiet moment: begun, a tick, over.
  sendsQuiet: async () => {
    log.push('quiet');
    await new Promise((done) => setTimeout(done, 0));
    log.push('quiet over');
    return true;
  },
  sendsServe: () => undefined,
  sendsServed: (_host: unknown, session: string) => served.has(session),
  sendsGone: () => void (log.push('sends gone'), throwing('gone')),
}));

type Page = EventEmitter & Record<string, unknown> & { debugger: EventEmitter; destroy(): void; isDestroyed(): boolean };

/** One session's pages (the same profile, not a private window): `page(…, …, theSession)`. */
const theSession = {};
/**
 * A page: its frames as [Chromium id, OS pid, origin]; `workers`, the Chromium ids of its session's running service
 * workers; `session`, shared with another page's for the same partition (else its own).
 */
function page(rows: [number, number, string?][], workers: number[] = [], session: object = {}): Page {
  const contents = new EventEmitter() as Page;
  let destroyed = false;
  Object.assign(contents, {
    debugger: new EventEmitter(),
    isDestroyed: () => destroyed,
    stop: () => log.push('stop'),
    close: () => {
      log.push('close');
      // A close Electron doesn't end (the page stays).
      if (stuck.has(contents)) return;
      contents.destroy();
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (detachOnDestroy) contents.debugger.emit('detach', {}, 'target closed');
      queueMicrotask(() => contents.emit('destroyed'));
    },
    mainFrame: { framesInSubtree: rows.map(([processId, osProcessId, origin = 'https://top.example']) => ({ processId, osProcessId, origin })) },
    session: Object.assign(session, { serviceWorkers: { getAllRunning: () => Object.fromEntries(workers.map((renderProcessId, i) => [i, { renderProcessId }])) } }),
  });
  return contents;
}

let kill: ReturnType<typeof vi.spyOn>;
/** How long a killed process stays in the metrics (goneAll waits it out). */
let lingers = 0;
beforeEach(() => {
  log.length = 0;
  frames = {};
  topHow = 'commits';
  held = true;
  unheld.clear();
  agentTabs.clear();
  agentOff.clear();
  settled = true;
  stalls = false;
  sharedWorkers = [];
  served = new Set();
  settleLeft.length = 0;
  ownContext = 'ctx-page';
  hosts.clear();
  onNavigate = null;
  detachOnDestroy = false;
  slow.clear();
  stuck.clear();
  lingerFor.clear();
  throws = null;
  settleThrowsOn = null;
  metrics = [];
  all = [];
  lingers = 0;
  fromId.mockReset();
  kill = vi.spyOn(process, 'kill').mockImplementation(((pid: number) => {
    log.push(`kill ${pid}`);
    const drop = () => {
      log.push(`gone ${pid}`);
      metrics = metrics.filter((m) => m.pid !== pid);
    };
    const stays = lingerFor.get(pid) ?? lingers;
    if (stays) setTimeout(drop, stays);
    else drop();
    return true;
  }) as typeof process.kill);
});
afterEach(() => {
  kill.mockRestore();
  vi.resetModules();
});

/** Chord's renderers now, each begun at its pid (so a pid begun again has another `creationTime`). */
const renderers = (...pids: number[]) => (metrics = [...pids.map((pid) => ({ pid, type: 'Tab', creationTime: pid })), { pid: process.pid, type: 'Browser', creationTime: 1 }]);

async function closeIt(p: Page, cap?: number): Promise<{ graceful: boolean; killed: number } | undefined> {
  const { closeLeasedPage, leasedClosesForTests } = await import('../../src/main/control/leased-close');
  await closeLeasedPage(p as unknown as WebContents, cap);
  return leasedClosesForTests().at(-1);
}
const kills = () => log.filter((l) => l.startsWith('kill'));

describe('a held page’s close (#939): let go of gently', () => {
  it('its frames deepest first, each to main’s own page at its own origin and path, then the top; nothing killed', async () => {
    frames = {
      a: { url: 'https://a.example/x/y?q', origin: 'https://a.example' },
      b: { parent: 'a', url: 'https://b.example/in', origin: 'https://b.example' },
      c: { parent: 'b', url: 'https://c.example/', origin: 'https://c.example' },
    };
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    expect(await closeIt(p)).toEqual({ graceful: true, killed: 0 });
    expect(log.filter((l) => l.startsWith('navigate'))).toEqual([
      'navigate c https://c.example/?chord-gone=*',
      'navigate b https://b.example/in?chord-gone=*',
      'navigate a https://a.example/x/y?chord-gone=*',
      'navigate top about:blank',
    ]);
    expect(kills()).toEqual([]);
    expect(log.at(-1)).toBe('unpin');
  });

  // Where a frame of no web origin goes: one with an address of its own, that address's site; one with none, its
  // nearest ancestor's with one.
  it.each([
    ['a sandboxed frame with an address of its own: that address’s origin and path', { url: 'https://s.example/p', origin: 'null' }, 'https://s.example/p?chord-gone=*'],
    ['a sandboxed srcdoc: its nearest web ancestor’s origin', { url: 'about:srcdoc', origin: 'null' }, 'https://a.example/?chord-gone=*'],
  ])('%s', async (_name, row, to) => {
    frames = { a: { url: 'https://a.example/', origin: 'https://a.example' }, s: { parent: 'a', ...row } };
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    await closeIt(p);
    expect(log).toContain(`navigate s ${to}`);
  });

  it('its beforeunload asks no one while main’s own navigation is under way; never otherwise', async () => {
    frames = { a: { url: 'https://a.example/', origin: 'https://a.example' } };
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    const done = closeLeasedPage(p as unknown as WebContents);
    // The page's own close meanwhile (no navigation of main's under way): it stays.
    const own = { prevented: false, preventDefault: () => void (own.prevented = true) };
    p.emit('will-prevent-unload', own);
    await done;
    expect(own.prevented).toBe(false);
    expect(log.filter((l) => l === 'beforeunload passed')).toHaveLength(2);
  });

  it('a tab of yours told of a frame already running as it goes: still let go of gently (only an agent’s tab is ended for it, #959)', async () => {
    frames = { a: { url: 'https://a.example/', origin: 'https://a.example' } };
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    const { closeLeasedPage, leasedClosesForTests } = await import('../../src/main/control/leased-close');
    const done = closeLeasedPage(p as unknown as WebContents);
    p.debugger.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'late', targetInfo: { type: 'iframe', targetId: 't-late' }, waitingForDebugger: false });
    await done;
    expect(leasedClosesForTests().at(-1)).toEqual({ graceful: true, killed: 0 });
  });
});

describe('a held page’s close (#939): otherwise, its processes ended', () => {
  // Each way the gentle part fails, beside the control (let go of gently, above): ended by the kill.
  const failing: [string, () => void, (p: Page) => void][] = [
    ['the top’s navigation refused', () => void (topHow = 'refused'), () => undefined],
    ['a frame’s navigation refused', () => void (frames = { a: { url: 'https://a.example/', origin: 'https://a.example', how: 'refused' } }), () => undefined],
    ['a frame committed a page main didn’t answer', () => void (frames = { a: { url: 'https://a.example/', origin: 'https://a.example', how: 'unserved' } }), () => undefined],
    [
      'a frame leaving that main didn’t send away',
      () => void (frames = { a: { parent: 'z', url: 'https://a.example/', origin: 'https://a.example', how: 'never' }, z: { url: 'https://z.example/', origin: 'https://z.example' } }),
      (p) => p.debugger.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'z' }),
    ],
    ['its renderer gone', () => void (topHow = 'never'), (p) => p.emit('render-process-gone', {}, { reason: 'crashed' })],
  ];
  it.each(failing)('%s', async (_name, arrange, meanwhile) => {
    arrange();
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    const { closeLeasedPage, leasedClosesForTests } = await import('../../src/main/control/leased-close');
    // A deadline well past the test's own timeout: ended by what failed, never by it.
    const done = closeLeasedPage(p as unknown as WebContents, 60_000);
    await new Promise((r) => setTimeout(r, 20));
    meanwhile(p);
    await done;
    expect(leasedClosesForTests().at(-1)).toEqual({ graceful: false, killed: 1 });
    expect(log.indexOf('kill 101')).toBeLessThan(log.indexOf('close'));
  });

  it('the order: answers in, then killed, waited out, a quiet moment with Fetch on, then the close; the lease after', async () => {
    topHow = 'refused';
    lingers = 30;
    const p = page([
      [1, 101],
      [2, 102],
    ]);
    renderers(101, 102);
    all = [p];
    await closeIt(p);
    const at = (l: string) => log.indexOf(l);
    expect(at('settled')).toBeLessThan(at('kill 101'));
    expect(at('kill 102')).toBeLessThan(at('gone 101'));
    expect(at('gone 102')).toBeLessThan(at('quiet'));
    expect(at('quiet')).toBeLessThan(at('close'));
    expect(log.at(-1)).toBe('unpin');
  });

  it('the deadline holds against steps that never answer: closed by it, not by each command’s own wait', async () => {
    frames = { a: { url: 'https://a.example/', origin: 'https://a.example', how: 'never' } };
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    // Its commands never answer at all: only the deadline ends it (else the test's own timeout would).
    expect(await closeIt(p, 100)).toEqual({ graceful: false, killed: 1 });
  });

  it('past the deadline, the answers already asked for still get their own moment before the kill', async () => {
    frames = { a: { url: 'https://a.example/', origin: 'https://a.example', how: 'never' } };
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    await closeIt(p, 50);
    // Given ANSWER_MS (250) from then, not the deadline that's gone already.
    expect(settleLeft[0]).toBeGreaterThan(200);
    expect(kills()).toEqual(['kill 101']);
  });

  it('a step failed while main’s navigation still waits for its answer: the page’s own close is no longer passed over', async () => {
    topHow = 'never';
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    const { closeLeasedPage, pageGoingByMain } = await import('../../src/main/control/leased-close');
    const done = closeLeasedPage(p as unknown as WebContents, 2000);
    await new Promise((r) => setTimeout(r, 10));
    // The control: under way, it is.
    expect(pageGoingByMain(p)).toBe(true);
    p.emit('render-process-gone', {}, { reason: 'crashed' });
    const own = { prevented: false, preventDefault: () => void (own.prevented = true) };
    p.emit('will-prevent-unload', own);
    expect(own.prevented).toBe(false);
    expect(pageGoingByMain(p)).toBe(false);
    await done;
  });

  it('a process not yet among Chord’s when first seen: when it began is read again before the kill, and it’s killed', async () => {
    topHow = 'refused';
    const p = page([[1, 101]]);
    all = [p];
    metrics = [];
    onNavigate = () => renderers(101);
    expect(await closeIt(p)).toEqual({ graceful: false, killed: 1 });
    expect(kills()).toEqual(['kill 101']);
  });

  it('its debugger let go by another: killed at once, before the steps end', async () => {
    topHow = 'never';
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    const done = closeLeasedPage(p as unknown as WebContents, 2000);
    await new Promise((r) => setTimeout(r, 10));
    p.debugger.emit('detach', {}, 'canceled_by_user');
    expect(kills()).toEqual(['kill 101']);
    await done;
    // Counted in how it ended.
    const { leasedClosesForTests } = await import('../../src/main/control/leased-close');
    expect(leasedClosesForTests().at(-1)).toEqual({ graceful: false, killed: 1 });
  });

  it('closed by itself meanwhile (gone before the kill): what it had is killed all the same', async () => {
    topHow = 'never';
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    const done = closeLeasedPage(p as unknown as WebContents, 100);
    await new Promise((r) => setTimeout(r, 10));
    p.destroy();
    await done;
    expect(kills()).toEqual(['kill 101']);
  });

  it('answers not in by the deadline: killed all the same', async () => {
    settled = false;
    topHow = 'refused';
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    await closeIt(p);
    expect(kills()).toEqual(['kill 101']);
  });

  it('a page no lease holds: closed at once, nothing killed', async () => {
    held = false;
    const p = page([[1, 101]]);
    renderers(101);
    await closeIt(p);
    expect(log).toEqual(['close']);
  });

  it('one close, however often asked', async () => {
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    const first = closeLeasedPage(p as unknown as WebContents);
    // Asked again while it's under way: the same close, not a second.
    expect(closeLeasedPage(p as unknown as WebContents)).toBe(first);
    await first;
    expect(log.filter((l) => l === 'going')).toHaveLength(1);
    expect(log.filter((l) => l === 'unpin')).toHaveLength(1);
    expect(log.filter((l) => l === 'close')).toHaveLength(1);
  });

  it('its hold on the sends let go of once it’s gone, before its lease', async () => {
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    await closeIt(p);
    expect(log.slice(log.indexOf('close'))).toEqual(['close', 'sends gone', 'unpin']);
  });

  it.each([
    ['held', () => undefined, true],
    ['its own lease over, a window of its group closing through it', (tab: Page) => void (all.push(tab), (held = false)), true],
    ['the control: neither', () => void (held = false), false],
  ] as const)('its close is main’s to run when %s', async (_name, arrange, mains) => {
    const tab = page([[1, 101]]);
    renderers(101, 102);
    all = [tab];
    const { closeLeasedPage, closesThroughMain } = await import('../../src/main/control/leased-close');
    let window: Promise<void> | null = null;
    if (_name.startsWith('its own lease over')) {
      const kid = page([[2, 102]]);
      hosts.set(kid, tab);
      topHow = 'never';
      window = closeLeasedPage(kid as unknown as WebContents, 100);
    }
    arrange(tab);
    expect(closesThroughMain(tab as unknown as WebContents)).toBe(mains);
    await window;
  });

  it('a process a frame of it moved to while going is killed too', async () => {
    topHow = 'refused';
    const p = page([[1, 101]]);
    renderers(101, 103);
    all = [p];
    fromId.mockReturnValue({ processId: 3, osProcessId: 103, origin: 'https://x.example' });
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    const done = closeLeasedPage(p as unknown as WebContents);
    p.emit('did-frame-navigate', {}, 'https://x.example/', 200, 'OK', false, 3, 7);
    await done;
    expect(kills().sort()).toEqual(['kill 101', 'kill 103']);
  });

  it('one process shared, another not: the other is killed', async () => {
    topHow = 'refused';
    const p = page([
      [1, 101],
      [2, 102],
    ]);
    all = [p, page([[1, 101]])];
    renderers(101, 102);
    await closeIt(p);
    expect(kills()).toEqual(['kill 102']);
  });

  it('a window of a group: the tab it’s held on closes only once the window is gone', async () => {
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]]);
    hosts.set(kid, tab);
    topHow = 'never';
    renderers(101, 102);
    all = [tab, kid];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    const window = closeLeasedPage(kid as unknown as WebContents, 150);
    topHow = 'commits';
    let kidGoneFirst = false;
    tab.once('destroyed', () => (kidGoneFirst = kid.isDestroyed()));
    await Promise.all([window, closeLeasedPage(tab as unknown as WebContents, 2000)]);
    expect(kidGoneFirst).toBe(true);
  });

  it('two pages each closing through the other (#965): neither waits for good, nor goes before the other’s steps are over', async () => {
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]]);
    hosts.set(kid, tab);
    hosts.set(tab, kid);
    topHow = 'never';
    renderers(101, 102);
    all = [tab, kid];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    // Each one's hold is the other's: whichever goes first, the other's steps (here: its kill) are over by then.
    let killsAtFirst: string[] | undefined;
    const first = () => (killsAtFirst ??= kills());
    tab.once('destroyed', first);
    kid.once('destroyed', first);
    await Promise.all([closeLeasedPage(tab as unknown as WebContents, 100), closeLeasedPage(kid as unknown as WebContents, 1500)]);
    expect(tab.isDestroyed() && kid.isDestroyed()).toBe(true);
    expect(killsAtFirst).toEqual(expect.arrayContaining(['kill 101', 'kill 102']));
  }, 10_000);

  it('a ring of three, each closing through the next (#965): all go, each unpinned, none before the steps of one closing through it', async () => {
    const [a, b, c] = [page([[1, 101]]), page([[2, 102]]), page([[3, 103]])];
    hosts.set(a, b);
    hosts.set(b, c);
    hosts.set(c, a);
    lingers = 30;
    renderers(101, 102, 103);
    all = [a, b, c];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    // a and b let go gently at once; c's top never answers, so it's killed at its cap. c closes through a.
    const gentle = [a, b].map((p) => closeLeasedPage(p as unknown as WebContents, 2000));
    await vi.waitFor(() => expect(log.filter((l) => l.startsWith('navigate top'))).toHaveLength(2));
    topHow = 'never';
    const slow = closeLeasedPage(c as unknown as WebContents, 300);
    let atA: { log: string[]; pids: number[] } | undefined;
    const close = a['close'] as () => void;
    a['close'] = () => ((atA = { log: [...log], pids: metrics.map((m) => m.pid) }), close());
    await Promise.all([...gentle, slow]);
    expect([a, b, c].every((p) => p.isDestroyed())).toBe(true);
    expect(log.filter((l) => l === 'unpin')).toHaveLength(3);
    // a went only once c's kill was waited out and its quiet moment over.
    expect(atA?.log).toContain('kill 103');
    expect(atA?.pids).not.toContain(103);
    expect(atA!.log.lastIndexOf('quiet over')).toBeGreaterThan(atA!.log.indexOf('kill 103'));
  }, 10_000);

  it('a pair each closing through the other, the first’s debugger gone with it (#965): the first goes only once the second’s steps are over', async () => {
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]]);
    hosts.set(kid, tab);
    hosts.set(tab, kid);
    detachOnDestroy = true;
    // A killed process stays a while in the metrics: its steps wait it out.
    lingers = 30;
    renderers(101, 102);
    all = [tab, kid];
    const { closeLeasedPage, leasedClosesForTests } = await import('../../src/main/control/leased-close');
    // The tab lets go gently at once; the window's top never answers, so it's killed at its cap.
    const first = closeLeasedPage(tab as unknown as WebContents, 2000);
    await vi.waitFor(() => expect(log.some((l) => l.startsWith('navigate top'))).toBe(true));
    topHow = 'never';
    const second = closeLeasedPage(kid as unknown as WebContents, 300);
    // Read as the tab is closed, before its debugger goes.
    let killsAtFirst: string[] | undefined;
    let logAtFirst: string[] = [];
    let pidsAtFirst: number[] = [];
    const close = tab['close'] as () => void;
    tab['close'] = () => ((killsAtFirst = kills()), (logAtFirst = [...log]), (pidsAtFirst = metrics.map((m) => m.pid)), close());
    await Promise.all([first, second]);
    expect(tab.isDestroyed() && kid.isDestroyed()).toBe(true);
    // The window's steps were over (its kill done) before the tab, and its debugger, went.
    expect(killsAtFirst).toContain('kill 102');
    // …waited out, and its quiet moment over.
    expect(pidsAtFirst).not.toContain(102);
    expect(logAtFirst.lastIndexOf('quiet over')).toBeGreaterThan(logAtFirst.indexOf('kill 102'));
    expect(kills()).not.toContain('kill 101');
    expect(leasedClosesForTests().slice(-2)).toEqual(expect.arrayContaining([
      { graceful: true, killed: 0 },
      { graceful: false, killed: 1 },
    ]));
  }, 10_000);

  it('a pair each closing through the other, whose steps throw (#965): what each had is still ended, and both go', async () => {
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]]);
    hosts.set(kid, tab);
    hosts.set(tab, kid);
    lingers = 30;
    renderers(101, 102);
    all = [tab, kid];
    topHow = 'never';
    throws = 'settle';
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    // Read as the first of them is closed: both kills waited out by then.
    let atFirst: { kills: string[]; pids: number[] } | undefined;
    for (const p of [tab, kid]) {
      const close = p['close'] as () => void;
      p['close'] = () => ((atFirst ??= { kills: kills(), pids: metrics.map((m) => m.pid) }), close());
    }
    const closes = [closeLeasedPage(tab as unknown as WebContents, 100), closeLeasedPage(kid as unknown as WebContents, 300)];
    for (const close of closes) await expect(close).rejects.toThrow('no settle');
    expect(atFirst?.kills.sort()).toEqual(['kill 101', 'kill 102']);
    expect(atFirst?.pids).not.toContain(101);
    expect(atFirst?.pids).not.toContain(102);
    expect(tab.isDestroyed() && kid.isDestroyed()).toBe(true);
  }, 10_000);

  it('its shared workers’ read throwing as it’s sent (#965): the close goes on to the kill all the same', async () => {
    renderers(101);
    topHow = 'never';
    throws = 'targets';
    const p = page([[1, 101]]);
    all = [p];
    expect(await closeIt(p, 100)).toEqual({ graceful: false, killed: 1 });
    expect(p.isDestroyed()).toBe(true);
  });

  it('quit’s part with one close that throws (#965): the others still killed at its cap', async () => {
    const thrower = page([[1, 101]]);
    const stuck = page([[2, 102]]);
    renderers(101, 102);
    all = [thrower, stuck];
    // The first's answers throw; the second's never come.
    throws = 'settle';
    settleThrowsOn = thrower;
    stalls = true;
    const { closeLeasedPagesAtQuit } = await import('../../src/main/control/leased-close');
    await closeLeasedPagesAtQuit(300);
    expect(kills()).toContain('kill 102');
  }, 10_000);

  it('let go of gently, then a step that throws (#965): nothing killed', async () => {
    renderers(101);
    throws = 'settle';
    const p = page([[1, 101]]);
    all = [p];
    await expect(closeIt(p, 2000)).rejects.toThrow('no settle');
    expect(kills()).toEqual([]);
    expect(p.isDestroyed()).toBe(true);
  });

  it.each([
    ['reading its frames', 'frames'],
    ['putting on its debugger’s message listener', 'message'],
    ['putting on its debugger’s detach listener, the one before on', 'detach'],
    ['putting on its renderer-gone listener, the ones before on', 'render-process-gone'],
    ['putting on its last listener, the others on', 'will-prevent-unload'],
  ] as const)('a close whose setting up throws (#965, #966), %s: what it had ended first, nothing of it left on, and a page closing through it doesn’t wait on it', async (_name, where) => {
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]]);
    hosts.set(kid, tab);
    hosts.set(tab, kid);
    renderers(101, 102);
    all = [tab, kid];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    // Its listeners go on its host's debugger (the tab's) and on itself: the one named throws as it's put on.
    const throwOn = (emitter: EventEmitter, method: 'on' | 'prependListener') => {
      const add = emitter[method].bind(emitter);
      emitter[method] = ((event: string, fn: (...a: unknown[]) => void) => {
        if (event === where) throw new Error('no frames');
        return add(event, fn);
      }) as never;
      return () => void (emitter[method] = add as never);
    };
    const restore = [throwOn(tab.debugger, 'on'), throwOn(kid, 'on'), throwOn(kid, 'prependListener')];
    if (where === 'frames') throws = 'frames';
    // Its killed process stays a while: its close waits it out.
    lingers = 30;
    const { pageGoing } = await import('../../src/main/control/leased-close');
    // A rejection, as any close's (#966): never a throw as it's asked.
    const failing = closeLeasedPage(kid as unknown as WebContents, 100);
    // Asked again while it ends: the same close.
    expect(closeLeasedPage(kid as unknown as WebContents, 100)).toBe(failing);
    await expect(failing).rejects.toThrow('no frames');
    for (const undo of restore) undo();
    // Still live as it threw: its processes ended and waited out, then it's closed, then its hold let go of, then its
    // lease; in that order. Going no more after.
    expect(log.filter((l) => ['kill 102', 'gone 102', 'close', 'sends gone', 'unpin'].includes(l))).toEqual(['kill 102', 'gone 102', 'close', 'sends gone', 'unpin']);
    expect(kid.isDestroyed()).toBe(true);
    expect(pageGoing(kid)).toBe(false);
    // Nothing of it left on.
    expect(kid.listenerCount('did-frame-navigate') + kid.listenerCount('render-process-gone') + kid.listenerCount('will-prevent-unload')).toBe(0);
    expect(tab.debugger.listenerCount('message') + tab.debugger.listenerCount('detach')).toBe(0);
    throws = null;
    await closeLeasedPage(tab as unknown as WebContents, 100);
    expect(tab.isDestroyed()).toBe(true);
  }, 10_000);

  it('a set-up that throws, its hold and its lease let go of throwing too (#966): every listener off, its lease let go of, its own error kept', async () => {
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]]);
    hosts.set(kid, tab);
    renderers(101, 102);
    all = [tab, kid];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    // Its last listener can't be put on; the first can't be taken off; and its hold's let-go throws.
    const add = kid.prependListener.bind(kid);
    kid.prependListener = ((event: string, fn: (...a: unknown[]) => void) => {
      if (event === 'will-prevent-unload') throw new Error('no listener');
      return add(event, fn);
    }) as never;
    const off = tab.debugger.off.bind(tab.debugger);
    tab.debugger.off = ((event: string, fn: (...a: unknown[]) => void) => {
      if (event === 'message') throw new Error('no off');
      return off(event, fn);
    }) as never;
    throws = 'gone';
    await expect(closeLeasedPage(kid as unknown as WebContents, 100)).rejects.toThrow('no listener');
    expect(tab.debugger.listenerCount('detach') + kid.listenerCount('render-process-gone') + kid.listenerCount('did-frame-navigate')).toBe(0);
    expect(log).toContain('unpin');
  }, 10_000);

  it('a pair and a third window, the pair’s other set-up throwing as the third is killed (#966): the tab goes only once that one’s kill is waited out', async () => {
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]]);
    const third = page([[3, 103]]);
    hosts.set(kid, tab);
    hosts.set(tab, kid);
    hosts.set(third, tab);
    slow.add(third);
    // The third's kill waited out at once; the window's, a while: the tab's next read finds the window still ending.
    lingerFor.set(102, 300);
    renderers(101, 102, 103);
    all = [tab, kid, third];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    const tabGoes = closeLeasedPage(tab as unknown as WebContents, 2000);
    const thirdGoes = closeLeasedPage(third as unknown as WebContents, 100);
    await vi.waitFor(() => expect(log).toContain('kill 103'), { interval: 1 });
    throws = 'frames';
    const kidGoes = closeLeasedPage(kid as unknown as WebContents, 100);
    throws = null;
    let atTab: string[] | undefined;
    const close = tab['close'] as () => void;
    tab['close'] = () => ((atTab = [...log]), close());
    await Promise.allSettled([tabGoes, thirdGoes, kidGoes]);
    expect(atTab).toContain('gone 102');
    expect(log.filter((l) => l === 'unpin')).toHaveLength(3);
  }, 10_000);

  it('a set-up that throws, a shared worker of its site another page of its session may use (#966): its process spared, as the kill’s own path spares it', async () => {
    sharedWorkers = ['https://top.example/w.js'];
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]], [], theSession);
    hosts.set(kid, tab);
    all = [tab, kid, page([[9, 109]], [], theSession)];
    renderers(101, 102, 109);
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    const add = kid.prependListener.bind(kid);
    kid.prependListener = ((event: string, fn: (...a: unknown[]) => void) => {
      if (event === 'will-prevent-unload') throw new Error('no listener');
      return add(event, fn);
    }) as never;
    await expect(closeLeasedPage(kid as unknown as WebContents, 100)).rejects.toThrow('no listener');
    expect(kills()).toEqual([]);
    expect(kid.isDestroyed()).toBe(true);
  }, 10_000);

  it('a window closed again after a close that didn’t end it (#966): its new close waited for too', async () => {
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]]);
    const third = page([[3, 103]]);
    hosts.set(kid, tab);
    hosts.set(third, tab);
    // The first close of the window doesn't end it; the third keeps the tab waiting meanwhile.
    stuck.add(kid);
    slow.add(third);
    renderers(101, 102, 103);
    all = [tab, kid, third];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    const firstKidClose = closeLeasedPage(kid as unknown as WebContents, 100);
    const thirdGoes = closeLeasedPage(third as unknown as WebContents, 2500);
    const tabGoes = closeLeasedPage(tab as unknown as WebContents, 100);
    await firstKidClose.catch(() => undefined);
    expect(kid.isDestroyed()).toBe(false);
    // Closed again, this time to its end, slowly.
    stuck.delete(kid);
    slow.add(kid);
    const secondKidClose = closeLeasedPage(kid as unknown as WebContents, 3000);
    let kidGoneFirst: boolean | undefined;
    const close = tab['close'] as () => void;
    tab['close'] = () => ((kidGoneFirst = kid.isDestroyed()), close());
    await Promise.allSettled([thirdGoes, tabGoes, secondKidClose]);
    expect(kidGoneFirst).toBe(true);
  }, 15_000);

  it.each([
    ['held', false],
    ['its own lease over (a plain close)', true],
  ] as const)('a window that starts going through the tab while the tab waits (#966): waited for too: %s', async (_name, plain) => {
    const tab = page([[1, 101]]);
    const first = page([[2, 102]]);
    const second = page([[4, 104]]);
    const later = page([[3, 103]]);
    hosts.set(first, tab);
    hosts.set(second, tab);
    hosts.set(later, tab);
    if (plain) unheld.add(tab);
    topHow = 'never';
    renderers(101, 102, 103, 104);
    all = [tab, first, second, later];
    const { closeLeasedPage } = await import('../../src/main/control/leased-close');
    // Two windows going slowly, the second slower than the later one too; the tab's close waits for all.
    const firstGoes = closeLeasedPage(first as unknown as WebContents, 300);
    const secondGoes = closeLeasedPage(second as unknown as WebContents, 1500);
    const tabGoes = closeLeasedPage(tab as unknown as WebContents, 100);
    // Once the tab waits for it: its plain close asked, or its own steps over (its kill, then its quiet moment).
    await vi.waitFor(() => expect(plain ? log.includes('plainly tab') : log.indexOf('quiet over', log.indexOf('kill 101')) > 0).toBe(true), { interval: 1 });
    // Meanwhile, another starts going through it, and takes longer still.
    const laterGoes = closeLeasedPage(later as unknown as WebContents, 1000);
    let goneFirst: boolean[] | undefined;
    const close = tab['close'] as () => void;
    tab['close'] = () => ((goneFirst = [first, second, later].map((w) => w.isDestroyed())), close());
    await Promise.all([firstGoes, secondGoes, tabGoes, laterGoes]);
    expect(goneFirst).toEqual([true, true, true]);
  }, 10_000);

  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8].flatMap((hops) => [false, true].map((plain) => ({ hops, plain }))))(
    'a window that starts going through the tab $hops ticks after the last it waited for went (plain: $plain, #966): waited for, unless the tab’s close came first',
    async ({ hops, plain }) => {
      const tab = page([[1, 101]]);
      const first = page([[2, 102]]);
      const later = page([[3, 103]]);
      hosts.set(first, tab);
      hosts.set(later, tab);
      if (plain) unheld.add(tab);
      // The first is killed at its cap, long after the tab is waiting for it.
      slow.add(first);
      renderers(101, 102, 103);
      all = [tab, first, later];
      const { closeLeasedPage } = await import('../../src/main/control/leased-close');
      let laterGoes: Promise<void> | undefined;
      const firstGoes = closeLeasedPage(first as unknown as WebContents, 300);
      void firstGoes.then(async () => {
        for (let i = 0; i < hops; i++) await Promise.resolve();
        laterGoes = closeLeasedPage(later as unknown as WebContents, 300);
      });
      let atClose: { started: boolean; gone: boolean } | undefined;
      const close = tab['close'] as () => void;
      tab['close'] = () => ((atClose = { started: laterGoes !== undefined, gone: later.isDestroyed() }), close());
      await closeLeasedPage(tab as unknown as WebContents, 100);
      await vi.waitFor(() => expect(laterGoes).toBeDefined());
      await laterGoes!.catch(() => undefined);
      // The control: at 0 ticks it's begun before the tab's close, so the sweep isn't empty.
      if (hops === 0) expect(atClose?.started).toBe(true);
      // Begun before the tab's close: gone before it.
      if (atClose?.started) expect(atClose.gone).toBe(true);
    },
    10_000,
  );

  it('quit’s part at its cap (#966): a window that began going after it did is killed too', async () => {
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]]);
    hosts.set(kid, tab);
    topHow = 'never';
    renderers(101, 102);
    all = [tab];
    const { closeLeasedPage, closeLeasedPagesAtQuit } = await import('../../src/main/control/leased-close');
    const quit = closeLeasedPagesAtQuit(300);
    // After quit's part began: a window closing through the tab, with a cap of its own far off.
    void closeLeasedPage(kid as unknown as WebContents, 60_000);
    await quit;
    expect(kills()).toContain('kill 102');
  }, 10_000);

  it('the same, with the tab’s own lease over: its plain close still waits for the window closing through it', async () => {
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]]);
    hosts.set(kid, tab);
    topHow = 'never';
    renderers(101, 102);
    all = [tab, kid];
    const { closeLeasedPage, pageHostsGoing, pageGoing, pageClosingPlainly } = await import('../../src/main/control/leased-close');
    const window = closeLeasedPage(kid as unknown as WebContents, 150);
    expect(pageHostsGoing(tab)).toBe(true);
    unheld.add(tab);
    // The control: not going before its close is asked.
    expect(pageGoing(tab)).toBe(false);
    let kidGoneFirst = false;
    let goingAtItsClose: boolean | null = null;
    let plainlyAtItsClose: boolean | null = null;
    const close = tab['close'] as () => void;
    tab['close'] = () => ((goingAtItsClose = pageGoing(tab)), (plainlyAtItsClose = pageClosingPlainly(tab)), close());
    tab.once('destroyed', () => (kidGoneFirst = kid.isDestroyed()));
    const tabClosed = closeLeasedPage(tab as unknown as WebContents, 2000);
    // Asked again while it waits: the same close.
    expect(closeLeasedPage(tab as unknown as WebContents, 2000)).toBe(tabClosed);
    // Waiting: going (nothing opens, asks or downloads from it) and acted in no more; its processes left to its own close.
    expect(pageGoing(tab)).toBe(true);
    expect(log).toContain('plainly tab');
    await Promise.all([window, tabClosed]);
    expect(kidGoneFirst).toBe(true);
    // Its own close as decided before it waited: no longer going by then.
    expect(goingAtItsClose).toBe(false);
    // Decided before it waited: its page isn't asked again (leave-guard's keeps lets it go).
    expect(plainlyAtItsClose).toBe(true);
    expect(pageClosingPlainly(tab)).toBe(false);
    expect(kills()).toEqual(['kill 102']);
    expect(pageHostsGoing(tab)).toBe(false);
    // Gone: nothing to undo.
    expect(log).not.toContain('plainly undone');
  });

  it('the same, its close refused some other way (still there after it): the assistant’s to act in again', async () => {
    const tab = page([[1, 101]]);
    const kid = page([[2, 102]]);
    hosts.set(kid, tab);
    topHow = 'never';
    renderers(101, 102);
    all = [tab, kid];
    const { closeLeasedPage, pageGoing } = await import('../../src/main/control/leased-close');
    const window = closeLeasedPage(kid as unknown as WebContents, 150);
    unheld.add(tab);
    // Its close asked, and it stays all the same.
    tab['close'] = () => void log.push('close asked, stayed');
    await Promise.all([window, closeLeasedPage(tab as unknown as WebContents, 2000)]);
    expect(tab.isDestroyed()).toBe(false);
    expect(log).toContain('plainly undone');
    expect(pageGoing(tab)).toBe(false);
    // Closed again later: a close anew, not the last one's promise.
    await closeLeasedPage(tab as unknown as WebContents, 2000);
    expect(log.filter((l) => l === 'close asked, stayed')).toHaveLength(2);
  });

  // What isn't killed: one row each beside the control above (killed).
  const spared: [string, () => Page][] = [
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
      'a service worker of another session runs in it',
      () => {
        const p = page([[1, 101]]);
        all = [p, page([[9, 109]], [1])];
        renderers(101, 109);
        return p;
      },
    ],
    [
      'a shared worker of its site runs, with another page of that site about in its own session',
      () => {
        sharedWorkers = ['https://top.example/w.js'];
        const p = page([[1, 101]], [], theSession);
        all = [p, page([[9, 109]], [], theSession)];
        renderers(101, 109);
        return p;
      },
    ],
    [
      'a shared worker of its site in another browser context, its own context unknown (every worker counts)',
      () => {
        ownContext = null;
        sharedWorkers = [{ url: 'https://top.example/w.js', browserContextId: 'ctx-other' }];
        const p = page([[1, 101]], [], theSession);
        all = [p, page([[9, 109]], [], theSession)];
        renderers(101, 109);
        return p;
      },
    ],
    [
      'a shared worker of its site, with another page of that site about, its own session unknown (every page counts)',
      () => {
        sharedWorkers = ['https://top.example/w.js'];
        const p = page([[1, 101]]);
        Object.defineProperty(p, 'session', { get: () => { throw new Error('gone'); } });
        all = [p, page([[9, 109]])];
        renderers(101, 109);
        return p;
      },
    ],
    [
      'a shared worker of its site, with another page of that site about whose session can’t be read (counted as its)',
      () => {
        sharedWorkers = ['https://top.example/w.js'];
        const p = page([[1, 101]], [], theSession);
        const other = page([[9, 109]]);
        Object.defineProperty(other, 'session', { get: () => { throw new Error('gone'); } });
        all = [p, other];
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
        metrics = [{ pid: process.pid, type: 'Tab', creationTime: 1 }];
        return p;
      },
    ],
    [
      'its pid isn’t one of Chord’s renderers now (gone)',
      () => {
        const p = page([[1, 101]]);
        all = [p];
        renderers();
        return p;
      },
    ],
    [
      'its pid was begun again since (another renderer now)',
      () => {
        const p = page([[1, 101]]);
        all = [p];
        renderers(101);
        // Recorded as begun at 101; then that process ends, and another renderer begins with its pid.
        onNavigate = () => void (metrics = [{ pid: 101, type: 'Tab', creationTime: 999 }]);
        return p;
      },
    ],
  ];
  it.each(spared)('not killed when %s; closed after its answers', async (_name, make) => {
    topHow = 'refused';
    await closeIt(make());
    expect(kills()).toEqual([]);
    expect(log.indexOf('close')).toBeGreaterThan(log.indexOf('settled'));
  });

  // Beside the rows above: what is killed though it looks shared.
  it.each([
    ['its own service worker, in its own process and session', () => page([[1, 101]], [1])],
    [
      'a shared worker of its site with no other page of that site about',
      () => {
        sharedWorkers = ['https://top.example/w.js'];
        return page([[1, 101]]);
      },
    ],
    [
      'a shared worker of its site, with the other page of that site in another session (a private window)',
      () => {
        sharedWorkers = ['https://top.example/w.js'];
        const p = page([[1, 101]], [], theSession);
        others = [page([[9, 109]])];
        return p;
      },
    ],
    [
      'a shared worker of its site in another browser context, with another page of that site in its own session',
      () => {
        sharedWorkers = [{ url: 'https://top.example/w.js', browserContextId: 'ctx-other' }];
        const p = page([[1, 101]], [], theSession);
        others = [page([[9, 109]], [], theSession)];
        return p;
      },
    ],
  ])('killed though %s runs there', async (_name, make) => {
    topHow = 'refused';
    others = [];
    const p = make();
    renderers(101, 109);
    all = [p, ...others];
    await closeIt(p);
    expect(kills()).toEqual(['kill 101']);
  });
});

describe('a held page’s close at quit (#939)', () => {
  it('listed first, so each lease is pinned before any other part ends; at its cap, killed there and then, before quit stops waiting', async () => {
    stalls = true;
    topHow = 'refused';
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

  it('a page already going when quit begins (its lease over meanwhile): in quit’s part too, killed at its cap', async () => {
    topHow = 'never';
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    const { closeLeasedPage, closeLeasedPagesAtQuit } = await import('../../src/main/control/leased-close');
    const going = closeLeasedPage(p as unknown as WebContents, 60_000);
    await new Promise((r) => setTimeout(r, 10));
    held = false;
    await closeLeasedPagesAtQuit(40);
    // At quit's cap, not its own far deadline.
    expect(kills()).toEqual(['kill 101']);
    // As Chromium tells of it.
    p.emit('render-process-gone', {}, { reason: 'killed' });
    await going;
  });

  it('nothing held: nothing to do', async () => {
    held = false;
    all = [page([[1, 101]])];
    renderers(101);
    const { closeLeasedPagesAtQuit } = await import('../../src/main/control/leased-close');
    await closeLeasedPagesAtQuit(40);
    expect(log).toEqual([]);
  });
});

describe('an agent’s tab, closed by main (#959): the same close as a held tab of yours', () => {
  it('its hold on: let go of gently, as yours is, its outcome recorded; or, refused, its processes ended', async () => {
    for (const how of ['commits', 'refused'] as const) {
      vi.resetModules();
      log.length = 0;
      held = false;
      topHow = how;
      const a = page([[1, 101]]);
      agentTabs.add(a);
      renderers(101);
      all = [a];
      const outcome = await closeIt(a);
      expect(outcome).toEqual({ graceful: how === 'commits', killed: how === 'commits' ? 0 : 1 });
      expect(kills()).toEqual(how === 'commits' ? [] : ['kill 101']);
      expect(log.slice(log.indexOf('close'))).toEqual(['close', 'sends gone', 'unpin']);
    }
  });

  it.each([
    ['a tab of yours, its lease lapsed', (p: Page): void => void (unheld.add(p), (held = true))],
    ['an agent’s tab, its hold not on', (p: Page): void => void (agentTabs.add(p), agentOff.add(p), (held = false))],
  ] as const)('%s: closed at once, as any page; no outcome, nothing killed', async (_name, arrange) => {
    const p = page([[1, 101]]);
    renderers(101);
    all = [p];
    arrange(p);
    const before = (await import('../../src/main/control/leased-close')).leasedClosesForTests().length;
    await closeIt(p);
    expect((await import('../../src/main/control/leased-close')).leasedClosesForTests()).toHaveLength(before);
    expect(log).toEqual(['close']);
  });

  it.each([
    ['held', false, true],
    ['its hold not on', true, false],
  ] as const)('its close is main’s to run when %s', async (_name, off, mains) => {
    held = false;
    const a = page([[1, 101]]);
    agentTabs.add(a);
    if (off) agentOff.add(a);
    const { closesThroughMain } = await import('../../src/main/control/leased-close');
    expect(closesThroughMain(a as unknown as WebContents)).toBe(mains);
  });

  it.each([
    ['both held: the renderer they share is killed', false, ['kill 101']],
    ['the control, the agent’s hold not on: the renderer its page still uses is spared', true, []],
  ] as const)('at quit, a tab of yours and an agent’s sharing one renderer, %s', async (_name, off, killed) => {
    topHow = 'refused';
    const mine = page([[1, 101]]);
    const agents = page([[1, 101]]);
    agentTabs.add(agents);
    if (off) agentOff.add(agents);
    renderers(101);
    all = [mine, agents];
    const { closeLeasedPagesAtQuit } = await import('../../src/main/control/leased-close');
    await closeLeasedPagesAtQuit(300);
    expect(kills()).toEqual(killed);
    expect(agents.isDestroyed()).toBe(!off);
    expect(mine.isDestroyed()).toBe(true);
  });
});
