/**
 * #608: while the assistant acts in a tab of yours, its sites' background workers are held too (control/workers.ts):
 * service workers held through the tab's own Fetch hold, shared workers blocked during an action and its tail, both
 * found at the begin and as they start, its group's windows held as it is, and all let go of in order. A fake debugger
 * with targets of its own; what the containers' probes found (Electron 45.5) is the E2E's (assistant-workers.spec.ts).
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** S6: pages by their DevTools target id (Electron's webContents.fromDevToolsTargetId). */
const devtoolsPages = vi.hoisted(() => new Map<string, object>());
vi.mock('electron', () => ({ webContents: { fromDevToolsTargetId: (id: string) => devtoolsPages.get(id) } }));
const watch = await import('../../src/main/control/user-watch');
const { navigationCame, navigationStarted, reachReady, reachSettled, setReachGroup } = await import('../../src/main/control/reach');
await reachReady();
setReachGroup(() => []);
const { TAIL_MS, endUserLease } = watch;
const { WORKER_LIST_MS, MAX_STARTS, SETTLE_MS, WorkerHold } = await import('../../src/main/control/workers');

afterEach(() => {
  vi.useRealTimers();
  setReachGroup(() => []);
  devtoolsPages.clear();
});

type Target = { targetId: string; type: string; url: string; browserContextId: string };
type Version = { versionId: string; registrationId: string; scriptURL: string; runningStatus: string; status: string; targetId?: string };

interface TabOptions {
  targets?: Target[];
  /** Stopped service workers (their versions), and their registrations' scopes. */
  stopped?: Version[];
  scopes?: Record<string, string>;
  /** Commands that fail: by method, or `method@target` for an attach, or on that target's session. */
  fail?: Set<string>;
  /** #665 r2: commands held back (`method@session`) until the test lets them go. */
  wait?: Map<string, Promise<void>>;
  noLists?: boolean;
  /** A stopped worker started for the action that never says it stopped again. */
  neverStops?: boolean;
  /** As one is started, another worker of the same script is listed first, held by no one (#618 r3, Opus's N2). */
  decoyOnStart?: boolean;
  /** The tab's context as its debugger says it (none: unreadable). */
  context?: string | null;
}

/**
 * A tab of yours on game.example (context `ctx`), with the targets given: its debugger attaches them (a session each),
 * starts and stops service workers as Chromium says (their versions' updates), and keeps every command it's sent.
 */
function yourTab({ targets = [], stopped = [], scopes = {}, fail = new Set(), wait = new Map(), noLists = false, neverStops = false, decoyOnStart = false, context = 'ctx' }: TabOptions = {}) {
  const debug = new EventEmitter();
  let attached = false;
  let n = 0;
  const sent: { method: string; params: Record<string, unknown>; session?: string }[] = [];
  const sessions = new Map<string, string>();
  const live = [...targets];
  /** Block commands waiting on the test (slow ones): each resolves when the test says. */
  const slow: { urls: unknown; session?: string; answer(ok: boolean): void }[] = [];
  let slowBlocks = false;
  /** ServiceWorker on for this debugger: Chromium sends its lists only as it turns on (#618 r2). */
  let serviceWorkerOn = false;
  const versions = (v: Version[]) => debug.emit('message', {}, 'ServiceWorker.workerVersionUpdated', { versions: v });
  Object.assign(debug, {
    isAttached: () => attached,
    attach: () => void (attached = true),
    detach: () => {
      attached = false;
      serviceWorkerOn = false;
      debug.emit('detach', {}, 'target closed');
    },
    sendCommand: async (method: string, params: Record<string, unknown> = {}, session?: string) => {
      sent.push({ method, params, session });
      if (method === 'ServiceWorker.disable') serviceWorkerOn = false;
      if (fail.has(method) || fail.has(`${method}@${String(params['targetId'] ?? session ?? '')}`) || fail.has(`${method}@${sessions.get(session ?? '')}`)) throw new Error(`${method} failed`);
      const held = wait.get(`${method}@${session ?? ''}`);
      if (held) await held;
      if (method === 'Network.setBlockedURLs' && slowBlocks) return new Promise<void>((done, refuse) => slow.push({ urls: params['urls'], session, answer: (ok) => (ok ? done() : refuse(new Error('timed out'))) }));
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: `s${++n}` };
      if (method === 'Target.getTargetInfo' && !session) return { targetInfo: { targetId: 'the-page', type: 'page', ...(context ? { browserContextId: context } : {}) } };
      if (method === 'Target.getTargets') return { targetInfos: live.filter((t) => (params['filter'] as { type: string }[]).some((f) => f.type === t.type)) };
      if (method === 'Target.attachToTarget') {
        const id = String(params['targetId']);
        const sessionId = `w${++n}`;
        sessions.set(sessionId, id);
        const info = live.find((t) => t.targetId === id) ?? { targetId: id, type: 'page' };
        debug.emit('message', {}, 'Target.attachedToTarget', { sessionId, targetInfo: info, waitingForDebugger: false });
        return { sessionId };
      }
      if (method === 'ServiceWorker.startWorker') {
        const v = stopped.find((s) => scopes[s.registrationId] === params['scopeURL'])!;
        const targetId = `started-${v.versionId}`;
        if (decoyOnStart) live.push({ targetId: `decoy-${v.versionId}`, type: 'service_worker', url: v.scriptURL, browserContextId: 'ctx' });
        live.push({ targetId, type: 'service_worker', url: v.scriptURL, browserContextId: 'ctx' });
        queueMicrotask(() => versions([{ ...v, runningStatus: 'running', targetId }]));
      }
      if (method === 'ServiceWorker.stopWorker' && !neverStops) {
        const v = stopped.find((s) => s.versionId === params['versionId'])!;
        // Stopped, its target isn't listed any more (Chromium's), though a session on it stays.
        const at = live.findIndex((t) => t.targetId === `started-${v.versionId}`);
        if (at >= 0) live.splice(at, 1);
        queueMicrotask(() => versions([{ ...v, runningStatus: 'stopped' }]));
      }
      const firstEnable = method === 'ServiceWorker.enable' && !serviceWorkerOn;
      if (method === 'ServiceWorker.enable') serviceWorkerOn = true;
      if (firstEnable && !noLists)
        queueMicrotask(() => {
          debug.emit('message', {}, 'ServiceWorker.workerRegistrationUpdated', { registrations: Object.entries(scopes).map(([registrationId, scopeURL]) => ({ registrationId, scopeURL, isDeleted: false })) });
          versions(stopped);
        });
      return {};
    },
  });
  const frame = { origin: 'https://game.example', processId: 1, url: 'https://game.example/table' };
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, getURL: () => frame.url, debugger: debug, mainFrame: Object.assign(frame, { framesInSubtree: [frame] as object[] }) }) as unknown as WebContents;
  const notes: string[] = [];
  const deps = { siteOf: (u: string) => new URL(u).origin, ask: () => new Promise<'deny'>(() => undefined), note: (what: string) => void notes.push(what), askDownload: async () => false, siteOfPage: (u: string) => new URL(u).hostname };
  /** The session a target was attached in. */
  const sessionOf = (targetId: string) => [...sessions].find(([, t]) => t === targetId)?.[0];
  const on = (session: string | undefined) => sent.filter((c) => c.session === session && session !== undefined).map((c) => `${c.method}${c.method === 'Network.setBlockedURLs' ? ` ${JSON.stringify(c.params['urls'])}` : ''}`);
  /** A request paused in a session (Fetch.requestPaused, as Chromium sends it). */
  const paused = (session: string | undefined, requestId: string, method = 'POST') => debug.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method, url: 'https://game.example/sync' }, resourceType: 'Fetch' }, session);
  const answer = (requestId: string) => sent.find((c) => c.params['requestId'] === requestId && c.method.startsWith('Fetch.'))?.method ?? 'held';
  const detachOf = (session: string) => sent.findIndex((c) => c.method === 'Target.detachFromTarget' && c.params['sessionId'] === session);
  /** The page wakes a version this test's fake stopped: its target listed again, its session (if any) kept. */
  const wake = (versionId: string) => {
    const v = stopped.find((s) => s.versionId === versionId)!;
    const targetId = `started-${versionId}`;
    if (!live.some((t) => t.targetId === targetId)) live.push({ targetId, type: 'service_worker', url: v.scriptURL, browserContextId: 'ctx' });
    versions([{ ...v, runningStatus: 'running', targetId }]);
  };
  return { contents, debug, sent, deps, notes, sessionOf, on, paused, answer, live, detachOf, slow, slowly: (on = true) => void (slowBlocks = on), wake, stopped };
}

const worker = (targetId: string, type: 'service_worker' | 'shared_worker', url: string, browserContextId = 'ctx'): Target => ({ targetId, type, url, browserContextId });
const version = (versionId: string, registrationId: string, scriptURL: string): Version => ({ versionId, registrationId, scriptURL, runningStatus: 'stopped', status: 'activated' });
const begin = async (t: ReturnType<typeof yourTab>, deps: object = t.deps) => (await watch.beginUserAction(t.contents, 'chat:1', deps as never)).begun;
/** A member of the group (another site's window), with its page target. */
function member(t: ReturnType<typeof yourTab>, id = 'member-page') {
  const frame = { origin: 'https://code.example', processId: 2, url: 'https://code.example/' };
  const page = Object.assign(new EventEmitter(), { isDestroyed: () => false, getURL: () => frame.url, mainFrame: Object.assign(frame, { framesInSubtree: [frame] }) });
  devtoolsPages.set(id, page);
  t.live.push({ targetId: id, type: 'page', url: frame.url, browserContextId: 'ctx' });
  setReachGroup((c) => (c === t.contents ? [page] : c === (page as unknown) ? [t.contents] : []) as WebContents[]);
  return page;
}

/** #635: the members' close hold, as the lease hands it (a fixed token and key; never said here). */
const CLOSE_DEPS = { late: () => false, closeTokenOf: () => '0123456789abcdef0123456789abcdef', closeKey: 'aaaaaaaa', closeFar: () => Date.now() + 6000, closeNow: () => Date.now() + 6000, closeHeld: () => undefined };

describe('The acted tab’s sites’ background workers (#608)', () => {
  it('which are taken: its sites’ web workers in its context, a blob: one by its creator’s site; never another site’s (a blob: of it too), another context’s, an extension’s, a data: one, or Chord’s own', async () => {
    const t = yourTab({
      targets: [
        worker('sw', 'service_worker', 'https://game.example/sw.js'),
        worker('sub', 'shared_worker', 'https://www.game.example/sync.js'),
        worker('blob', 'shared_worker', 'blob:https://game.example/5d1c'),
        worker('blob-other', 'shared_worker', 'blob:https://elsewhere.example/5d1c'),
        worker('data', 'shared_worker', 'data:text/javascript,0'),
        worker('other', 'service_worker', 'https://elsewhere.example/sw.js'),
        worker('ctx2', 'service_worker', 'https://game.example/sw.js', 'ctx2'),
        worker('ext', 'service_worker', 'chrome-extension://abcdefghijklmnop/background.js'),
        worker('ours', 'shared_worker', 'chord://shell/worker.js'),
      ],
    });
    expect(await begin(t)).toBe('on');
    try {
      for (const id of ['sw', 'sub', 'blob']) expect(t.sessionOf(id), id).toBeDefined();
      for (const id of ['blob-other', 'data', 'other', 'ctx2', 'ext', 'ours']) expect(t.sessionOf(id), id).toBeUndefined();
      // A service worker: Fetch on, never stopped, never a frame's catches (S5).
      expect(t.on(t.sessionOf('sw'))).toEqual(['Fetch.enable']);
      // A shared worker: Network on and blocked for the action.
      expect(t.on(t.sessionOf('sub'))).toEqual(['Network.enable', 'Network.setBlockedURLs ["*"]']);
      expect(t.sent.some((c) => c.method === 'ServiceWorker.stopWorker' || c.method === 'ServiceWorker.stopAllWorkers')).toBe(false);
    } finally {
      endUserLease(t.contents);
    }
  });

  it('a worker’s sends after one that was refused are held all the same: at once, between the refusal and what follows it, and later', async () => {
    vi.useFakeTimers();
    const asked: string[][] = [];
    let answered: (a: 'deny') => void = () => undefined;
    const t = yourTab({ targets: [worker('sw', 'service_worker', 'https://game.example/sw.js')] });
    const action = await watch.beginUserAction(t.contents, 'chat:1', { ...t.deps, ask: (sites: string[]) => (asked.push(sites), new Promise<'deny'>((done) => (answered = done))) });
    const sw = t.sessionOf('sw')!;
    t.paused(sw, 'r1');
    t.paused(sw, 'r2');
    await vi.advanceTimersByTimeAsync(0);
    // A send that comes in the middle: as Chord has asked for the first's refusal, before it lets the one that isn't there through.
    const push = t.sent.push.bind(t.sent);
    t.sent.push = (command) => {
      const n = push(command);
      if (command.method === 'Fetch.failRequest' && command.params['requestId'] === 'r1') t.paused(sw, 'between');
      return n;
    };
    answered('deny');
    await vi.advanceTimersByTimeAsync(0);
    expect([t.answer('r1'), t.answer('r2')]).toEqual(['Fetch.failRequest', 'Fetch.failRequest']);
    expect(t.answer('between')).not.toBe('Fetch.continueRequest');
    t.paused(sw, 'r3');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answer('r3')).not.toBe('Fetch.continueRequest');
    expect(asked.length).toBeGreaterThan(1);
    answered('deny');
    await vi.advanceTimersByTimeAsync(0);
    answered('deny');
    await vi.advanceTimersByTimeAsync(0);
    expect([t.answer('between'), t.answer('r3')]).toEqual(['Fetch.failRequest', 'Fetch.failRequest']);
    // Nothing was ever let through there but the one that isn't.
    expect(t.sent.filter((c) => c.method === 'Fetch.continueRequest' && c.session === sw).every((c) => c.params['requestId'] === 'none')).toBe(true);
    action.end();
    endUserLease(t.contents);
  });

  it('a service worker’s send is held and asked about as the tab’s during the action and its tail; after, it goes', async () => {
    vi.useFakeTimers();
    const asked: string[][] = [];
    let answered: (a: 'deny') => void = () => undefined;
    const t = yourTab({ targets: [worker('sw', 'service_worker', 'https://game.example/sw.js')] });
    const action = await watch.beginUserAction(t.contents, 'chat:1', { ...t.deps, ask: (sites: string[]) => (asked.push(sites), new Promise<'deny'>((done) => (answered = done))) });
    const sw = t.sessionOf('sw')!;
    t.paused(sw, 'r1');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answer('r1')).toBe('held');
    expect(asked).toEqual([['https://game.example']]);
    action.end();
    answered('deny');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answer('r1')).toBe('Fetch.failRequest');
    // Then at once a request let go unchanged there, one that isn't: else Chromium installs each site's worker anew at every page
    // load once this session ends (sends.ts, `drop`; assistant-workers.spec.ts has it for real).
    const after = t.sent.slice(t.sent.findIndex((c) => c.method === 'Fetch.failRequest'));
    expect(after.slice(0, 2)).toEqual([
      { method: 'Fetch.failRequest', params: { requestId: 'r1', errorReason: 'BlockedByClient' }, session: sw },
      { method: 'Fetch.continueRequest', params: { requestId: 'none' }, session: sw },
    ]);
    await vi.advanceTimersByTimeAsync(TAIL_MS + 10);
    t.paused(sw, 'r2');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answer('r2')).toBe('Fetch.continueRequest');
    endUserLease(t.contents);
  });

  it('a shared worker is blocked only during an action and its tail (N3): off after the tail, on again before the next action’s input; what the block stops that sends is said, a read isn’t', async () => {
    vi.useFakeTimers();
    const t = yourTab({ targets: [worker('sh', 'shared_worker', 'https://game.example/sync.js')] });
    const first = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    const sh = t.sessionOf('sh')!;
    const blocked = (requestId: string, method: string) => {
      t.debug.emit('message', {}, 'Network.requestWillBeSent', { requestId, request: { method, url: 'https://game.example/sync' } }, sh);
      t.debug.emit('message', {}, 'Network.loadingFailed', { requestId, blockedReason: 'inspector' }, sh);
    };
    blocked('a', 'POST');
    blocked('b', 'GET');
    expect(t.notes).toEqual(['workerStopped']);
    first.end();
    await vi.advanceTimersByTimeAsync(TAIL_MS + 10);
    expect(t.on(sh).at(-1)).toBe('Network.setBlockedURLs []');
    // Not blocked now: another lease's block isn't this one's to say.
    blocked('c', 'POST');
    expect(t.notes).toEqual(['workerStopped']);
    const second = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(second.begun).toBe('on');
    expect(t.on(sh).at(-1)).toBe('Network.setBlockedURLs ["*"]');
    // A join within the tail, ended at once: the first tail's off never cuts the second's short (its timer cleared).
    second.end();
    await vi.advanceTimersByTimeAsync(TAIL_MS / 2);
    const third = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    third.end();
    await vi.advanceTimersByTimeAsync(TAIL_MS / 2 + 10);
    expect(t.on(sh).at(-1)).toBe('Network.setBlockedURLs ["*"]');
    await vi.advanceTimersByTimeAsync(TAIL_MS);
    expect(t.on(sh).at(-1)).toBe('Network.setBlockedURLs []');
    endUserLease(t.contents);
  });

  it('B1 (#618 r1): an action joining while the tail’s off is still going waits for it, then blocks again before any input; an off that fails or runs out leaves it unknown, so the next action blocks again', async () => {
    vi.useFakeTimers();
    const t = yourTab({ targets: [worker('sh', 'shared_worker', 'https://game.example/sync.js')] });
    const first = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    const sh = t.sessionOf('sh')!;
    t.slowly();
    first.end();
    await vi.advanceTimersByTimeAsync(TAIL_MS + 10);
    // The off is on its way; an action joins meanwhile.
    expect(t.slow.map((s) => s.urls)).toEqual([[]]);
    let joined: string | null = null;
    void watch.beginUserAction(t.contents, 'chat:1', t.deps).then((a) => {
      joined = a.begun;
      a.end();
    });
    await vi.advanceTimersByTimeAsync(0);
    // Not before the off answered and the block is on again.
    expect(joined).toBeNull();
    t.slow.shift()!.answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.slow.map((s) => s.urls)).toEqual([['*']]);
    expect(joined).toBeNull();
    t.slow.shift()!.answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(joined).toBe('on');
    // The next off runs out: unknown; the next action sends the block again.
    await vi.advanceTimersByTimeAsync(TAIL_MS + 10);
    t.slow.shift()!.answer(false);
    await vi.advanceTimersByTimeAsync(0);
    t.slowly(false);
    expect((await watch.beginUserAction(t.contents, 'chat:1', t.deps)).begun).toBe('on');
    expect(t.on(sh).slice(-2)).toEqual(['Network.setBlockedURLs []', 'Network.setBlockedURLs ["*"]']);
    endUserLease(t.contents);
  });

  it('B1 (#618 r1): a worker’s block still answering as the tail’s off is wanted: the off goes after it, so what’s confirmed is what was sent last, and the next action blocks again', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    const first = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    t.slowly();
    // A shared worker starts during the action: its block goes on, slowly.
    const late = worker('late', 'shared_worker', 'https://game.example/late.js');
    t.live.push(late);
    t.debug.emit('message', {}, 'Target.targetCreated', { targetInfo: late });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.slow.map((s) => s.urls)).toEqual([['*']]);
    first.end();
    await vi.advanceTimersByTimeAsync(TAIL_MS + 10);
    // The off is wanted now; it's sent only once the block has answered, never beside it.
    expect(t.slow.map((s) => s.urls)).toEqual([['*']]);
    t.slow.shift()!.answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.slow.map((s) => s.urls)).toEqual([[]]);
    t.slow.shift()!.answer(true);
    await vi.advanceTimersByTimeAsync(0);
    t.slowly(false);
    expect((await watch.beginUserAction(t.contents, 'chat:1', t.deps)).begun).toBe('on');
    expect(t.on(t.sessionOf('late')).at(-1)).toBe('Network.setBlockedURLs ["*"]');
    endUserLease(t.contents);
  });

  it('a block that can’t be turned on: no action (the begin’s, and a joined one’s)', async () => {
    const atBegin = yourTab({ targets: [worker('sh', 'shared_worker', 'https://game.example/sync.js')], fail: new Set(['Network.setBlockedURLs']) });
    expect(await begin(atBegin)).toBe('workers');
    vi.useFakeTimers();
    const later = yourTab({ targets: [worker('sh', 'shared_worker', 'https://game.example/sync.js')] });
    const first = await watch.beginUserAction(later.contents, 'chat:1', later.deps);
    first.end();
    await vi.advanceTimersByTimeAsync(TAIL_MS + 10);
    later.slowly();
    const joining = watch.beginUserAction(later.contents, 'chat:1', later.deps);
    await vi.advanceTimersByTimeAsync(0);
    later.slow.shift()!.answer(false);
    expect((await joining).begun).toBe('workers');
    // And refused from then on (the lease failed closed), before anything is asked of the worker or closed for it.
    const sent = later.sent.length;
    let closed = 0;
    const off = watch.onUserLease(() => void closed++);
    expect((await watch.beginUserAction(later.contents, 'chat:1', later.deps)).begun).toBe('workers');
    off();
    expect(closed).toBe(0);
    expect(later.sent.slice(sent).some((c) => c.method === 'Network.setBlockedURLs')).toBe(false);
    endUserLease(later.contents);
  });

  it('a stopped service worker of its own sites: started, held (Fetch), and stopped again, so the page’s wake is held from its first request (B2: no prime); another site’s or an extension’s stopped one is left', async () => {
    const t = yourTab({
      scopes: { '1': 'https://game.example/', '2': 'https://elsewhere.example/', '3': 'chrome-extension://abcdefghijklmnop/' },
      stopped: [version('v1', '1', 'https://game.example/sw.js'), version('v2', '2', 'https://elsewhere.example/sw.js'), version('v3', '3', 'chrome-extension://abcdefghijklmnop/bg.js')],
    });
    expect(await begin(t)).toBe('on');
    try {
      expect(t.sent.filter((c) => c.method === 'ServiceWorker.startWorker').map((c) => c.params['scopeURL'])).toEqual(['https://game.example/']);
      const sw = t.sessionOf('started-v1')!;
      expect(t.on(sw)).toEqual(['Fetch.enable']);
      // Stopped again only once it's held there, never a prime.
      const at = (m: string) => t.sent.findIndex((c) => c.method === m);
      expect(at('ServiceWorker.stopWorker')).toBeGreaterThan(t.sent.findIndex((c) => c.method === 'Fetch.enable' && c.session === sw));
      expect(t.sent.find((c) => c.method === 'ServiceWorker.stopWorker')?.params).toEqual({ versionId: 'v1' });
      expect(t.sent.some((c) => c.method === 'Runtime.evaluate')).toBe(false);
    } finally {
      endUserLease(t.contents);
    }
  });

  it('fails closed, refusing the action: ServiceWorker can’t be turned on; its lists aren’t in time; a stopped one not found once started, or not stopped again; too many to start; an attach that fails; its context unreadable', async () => {
    const own = { scopes: { '1': 'https://game.example/' }, stopped: [version('v1', '1', 'https://game.example/sw.js')] };
    const cases: [string, TabOptions][] = [
      ['ServiceWorker.enable fails', { fail: new Set(['ServiceWorker.enable']) }],
      ['a started worker not found', { ...own, fail: new Set(['ServiceWorker.startWorker']) }],
      ['not stopped again', { ...own, neverStops: true }],
      ['an attach that fails', { targets: [worker('sw', 'service_worker', 'https://game.example/sw.js')], fail: new Set(['Target.attachToTarget@sw']) }],
      ['its context unreadable', { context: null }],
      [
        'too many to start',
        {
          scopes: Object.fromEntries(Array.from({ length: MAX_STARTS + 1 }, (_, i) => [`${i}`, `https://game.example/s${i}/`])),
          stopped: Array.from({ length: MAX_STARTS + 1 }, (_, i) => version(`v${i}`, `${i}`, `https://game.example/s${i}/sw.js`)),
        },
      ],
    ];
    for (const [what, options] of cases) {
      const t = yourTab(options);
      expect(await begin(t), what).toBe('workers');
      expect(watch.userTabCatching(t.contents), what).toBe(false);
    }
    // The lists not in WORKER_LIST_MS: it waits that long, then refuses (#618 r1).
    vi.useFakeTimers();
    const slow = yourTab({ noLists: true });
    const begun = begin(slow);
    await vi.advanceTimersByTimeAsync(WORKER_LIST_MS + 10);
    expect(await begun).toBe('workers');
    const { USER_TAB_REFUSALS } = await import('../../src/main/assistant/scope');
    expect(USER_TAB_REFUSALS.workers).toMatch(/a window or a background worker that Chord can’t watch.*Ask the user to do this step/);
  });

  it('one started during the lease: taken as found (never stopped), and the chat told what it sent before wasn’t asked about (S1)', async () => {
    const t = yourTab();
    expect(await begin(t)).toBe('on');
    try {
      expect(t.sent.find((c) => c.method === 'Target.setDiscoverTargets')?.params).toMatchObject({ discover: true });
      const late = worker('late', 'shared_worker', 'https://game.example/late.js');
      t.live.push(late);
      t.debug.emit('message', {}, 'Target.targetCreated', { targetInfo: late });
      t.debug.emit('message', {}, 'Target.targetCreated', { targetInfo: worker('elsewhere', 'shared_worker', 'https://elsewhere.example/w.js') });
      await vi.waitFor(() => expect(t.on(t.sessionOf('late'))).toEqual(['Network.enable', 'Network.setBlockedURLs ["*"]']));
      expect(t.sessionOf('elsewhere')).toBeUndefined();
      expect(t.notes).toEqual(['workerLate']);
    } finally {
      endUserLease(t.contents);
    }
  });

  it('the begin waits for workers still being taken before any input (settled): one discovery finds as it turns on', async () => {
    const t = yourTab();
    let release: () => void = () => undefined;
    const send = (t.debug as unknown as { sendCommand: (m: string, p?: object, s?: string) => Promise<unknown> }).sendCommand;
    const sw = worker('sw', 'service_worker', 'https://game.example/sw.js');
    Object.assign(t.debug, {
      sendCommand: async (m: string, p?: object, s?: string) => {
        // Started between the list and discovery: discovery's cascade finds it, as the begin's.
        if (m === 'Target.setDiscoverTargets' && (p as { discover?: boolean }).discover) {
          t.live.push(sw);
          t.debug.emit('message', {}, 'Target.targetCreated', { targetInfo: sw });
        }
        if (m === 'Fetch.enable' && s) await new Promise<void>((done) => (release = done));
        return send(m, p, s);
      },
    });
    let begun: string | null = null;
    void begin(t).then((b) => (begun = b));
    await new Promise((r) => setTimeout(r, 20));
    expect(begun).toBeNull();
    release();
    await vi.waitFor(() => expect(begun).toBe('on'));
    endUserLease(t.contents);
  });

  it('let go of in order: what’s held fails first, then the blocks cleared, Fetch off, detached; discovery and ServiceWorker off (S9); the page closing itself fails what’s held first (N1); a worker gone is forgotten', async () => {
    vi.useFakeTimers();
    const t = yourTab({ targets: [worker('sw', 'service_worker', 'https://game.example/sw.js'), worker('sh', 'shared_worker', 'https://game.example/sync.js'), worker('gone', 'service_worker', 'https://game.example/gone.js')] });
    // Someone else's attachment (DevTools'), so the lease lets go of each session itself.
    (t.debug as unknown as { attach(): void }).attach();
    await begin(t);
    const sw = t.sessionOf('sw')!;
    const sh = t.sessionOf('sh')!;
    const gone = t.sessionOf('gone')!;
    t.debug.emit('message', {}, 'Target.detachedFromTarget', { sessionId: gone });
    t.paused(sw, 'held');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answer('held')).toBe('held');
    // The page closes itself: what's held fails before anything lets go.
    t.contents.emit('close');
    expect(t.answer('held')).toBe('Fetch.failRequest');
    endUserLease(t.contents);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.on(sh).slice(-2)).toEqual(['Network.setBlockedURLs []', 'Network.disable']);
    expect(t.on(sw).slice(-1)).toEqual(['Fetch.disable']);
    expect(t.sent.findIndex((c) => c.method === 'Fetch.disable' && c.session === sw)).toBeLessThan(t.detachOf(sw));
    expect(t.sent.findLastIndex((c) => c.method === 'Network.setBlockedURLs' && c.session === sh)).toBeLessThan(t.detachOf(sh));
    expect(t.on(gone)).toEqual(['Fetch.enable']);
    expect(t.detachOf(gone)).toBe(-1);
    expect(t.sent.filter((c) => c.method === 'Target.setDiscoverTargets').at(-1)?.params).toEqual({ discover: false });
    expect(t.sent.some((c) => c.method === 'ServiceWorker.disable')).toBe(true);
    // Never the frames' path: no auto-attach, no catches in a worker's session.
    for (const s of [sw, sh]) expect(t.on(s).some((m) => /setAutoAttach|Page\.|WebAuthn|setBypassServiceWorker/.test(m))).toBe(false);
  });

  it('what two holds on one tab’s debugger share (discovery, ServiceWorker) goes off only with the last (S2, #618 r1: a superseded lease’s end)', async () => {
    const t = yourTab();
    const send = (method: string, params?: object, sessionId?: string) => (t.debug as unknown as { sendCommand: (m: string, p?: object, s?: string) => Promise<unknown> }).sendCommand(method, params, sessionId);
    const hold = () =>
      new WorkerHold({ key: t.contents, send, sites: () => new Set(['game.example']), ownSites: () => new Set(['game.example']), members: () => [], pageOf: () => undefined, acting: () => false, ended: () => false, note: () => undefined, failFrom: () => undefined, ...CLOSE_DEPS });
    (t.debug as unknown as { attach(): void }).attach();
    const [a, b] = [hold(), hold()];
    t.debug.on('message', (_e: unknown, m: string, p: unknown, s?: string) => (a.onMessage(m, p, s), b.onMessage(m, p, s)));
    a.start();
    b.start();
    expect(await a.begin()).toBe(true);
    expect(await b.begin()).toBe(true);
    await a.end();
    expect(t.sent.some((c) => c.method === 'ServiceWorker.disable' || (c.method === 'Target.setDiscoverTargets' && c.params['discover'] === false))).toBe(false);
    await b.end();
    expect(t.sent.filter((c) => c.method === 'ServiceWorker.disable')).toHaveLength(1);
    expect(t.sent.filter((c) => c.method === 'Target.setDiscoverTargets' && c.params['discover'] === false)).toHaveLength(1);
  });

  it('S6: each window of its group (another site’s) attached and held as the tab is: its sends held during the action and said as that window’s, its frames and dedicated workers held as they start, its site’s workers taken; let go of at the end', async () => {
    vi.useFakeTimers();
    const asked: (string | undefined)[] = [];
    const t = yourTab({ targets: [worker('memsw', 'service_worker', 'https://code.example/sw.js')] });
    member(t);
    let answered: (a: 'deny') => void = () => undefined;
    const action = await watch.beginUserAction(t.contents, 'chat:1', { ...t.deps, ask: (_s: string[], _w: unknown, _sig: AbortSignal, _g?: string, by?: string) => (asked.push(by), new Promise<'deny'>((done) => (answered = done))) });
    expect(action.begun).toBe('on');
    const page = t.sessionOf('member-page')!;
    // #635: then its own close held as the tab's (Runtime, the binding before the script, then this lease's deadline),
    // and moved far again as the action begins.
    expect(t.on(page).slice(0, 7)).toEqual(['Fetch.enable', 'Page.enable', 'Target.setAutoAttach', 'Runtime.enable', 'Runtime.addBinding', 'Page.addScriptToEvaluateOnNewDocument', 'Page.addScriptToEvaluateOnNewDocument']);
    expect(t.on(t.sessionOf('memsw'))).toEqual(['Fetch.enable']);
    t.paused(page, 'kid');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answer('kid')).toBe('held');
    expect(asked).toEqual(['window']);
    action.end();
    answered('deny');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answer('kid')).toBe('Fetch.failRequest');
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'mf', targetInfo: { targetId: 'mf-t', type: 'iframe', url: 'https://ads.example/' }, waitingForDebugger: true }, page);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.on('mf')).toEqual(['Fetch.enable', 'Page.enable', 'Target.setAutoAttach', 'Runtime.runIfWaitingForDebugger']);
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'mw', targetInfo: { targetId: 'mw-t', type: 'worker', url: 'https://code.example/w.js' }, waitingForDebugger: true }, page);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.on('mw')).toEqual(['Runtime.runIfWaitingForDebugger']);
    endUserLease(t.contents);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.on(page).slice(-2)).toEqual(['Fetch.disable', 'Target.setAutoAttach']);
    expect(t.on('mf').at(-1)).toBe('Fetch.disable');
    expect(t.detachOf(page)).toBeGreaterThan(-1);
  });

  it('#635 (S3, S4, N6): a window of the group’s own close, held by its own token: said once for that window, never by another’s token; its deadline moves with the action’s and goes to 0 before Fetch goes off', async () => {
    vi.useFakeTimers();
    const { closeBinding } = await import('../../src/main/agents/agent-scripts');
    const t = yourTab();
    const page = member(t);
    const action = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(action.begun).toBe('on');
    const session = t.sessionOf('member-page')!;
    const token = watch.closeTokenOf(page as unknown as WebContents);
    expect(token).not.toBe(watch.closeTokenOf(t.contents));
    const binding = t.sent.find((c) => c.method === 'Runtime.addBinding' && c.session === session)?.params['name'];
    expect(binding).toBe(closeBinding(token));
    // Its binding, twice: said once. The tab's own token on the member's session, or the member's elsewhere: nothing.
    t.debug.emit('message', {}, 'Runtime.bindingCalled', { name: closeBinding(token), payload: 'close' }, session);
    t.debug.emit('message', {}, 'Runtime.bindingCalled', { name: closeBinding(token), payload: 'close' }, session);
    t.debug.emit('message', {}, 'Runtime.bindingCalled', { name: closeBinding(watch.closeTokenOf(t.contents)), payload: 'close' }, session);
    expect(t.notes.filter((n) => n === 'memberClose')).toEqual(['memberClose']);
    // As the action ends: its deadline to the tail's end (a new script, the last taken out).
    const before = t.sent.length;
    action.end();
    await vi.advanceTimersByTimeAsync(0);
    const moved = t.sent.slice(before).filter((c) => c.session === session).map((c) => c.method);
    expect(moved).toEqual(['Page.addScriptToEvaluateOnNewDocument', 'Page.removeScriptToEvaluateOnNewDocument']);
    endUserLease(t.contents);
    await vi.advanceTimersByTimeAsync(10);
    const last = t.sent.filter((c) => c.session === session);
    const zero = last.findIndex((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument' && /delete self\[UNTIL\]/.test(String(c.params['source'])));
    expect(zero, 'its deadline to 0').toBeGreaterThan(-1);
    expect(zero).toBeLessThan(last.findIndex((c) => c.method === 'Fetch.disable'));
  });

  it('#635 and #652’s one rule: your input in a window of the group mid-step: its close goes (deadline 0), the step stops (said as yours), the lease and its hold stay; the next action goes on; in the tail only, nothing stops', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    const page = member(t);
    const action = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(action.begun).toBe('on');
    const session = t.sessionOf('member-page')!;
    const before = t.sent.length;
    expect(watch.userTabMemberInput(page as unknown as WebContents)).toEqual([t.contents]);
    await vi.advanceTimersByTimeAsync(0);
    const zero = t.sent.slice(before).find((c) => c.session === session && c.method === 'Page.addScriptToEvaluateOnNewDocument');
    expect(String(zero?.params['source'])).toMatch(/delete self\[UNTIL\]/);
    expect([watch.userLeaseLost(t.contents), watch.userStoppedFromMember(t.contents)]).toEqual([true, true]);
    // Never released: still catching, what it sends still the assistant's.
    expect(watch.userTabCatching(t.contents)).toBe(true);
    action.end();
    // The next action joins and goes on.
    const next = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(next.begun).toBe('on');
    expect([watch.userLeaseLost(t.contents), watch.userStoppedFromMember(t.contents)]).toEqual([false, false]);
    next.end();
    // In the tail only: its close goes, nothing stops.
    expect(watch.userTabMemberInput(page as unknown as WebContents)).toEqual([]);
    expect(watch.userLeaseLost(t.contents)).toBe(false);
    endUserLease(t.contents);
  });

  it('#664 r1: a member’s close deadline renewed while an action runs (B), and stopped as it ends; a second action’s join moves it far again; a move that fails refuses that action only (Opus’s S)', async () => {
    vi.useFakeTimers();
    const fail = new Set<string>();
    const t = yourTab({ fail });
    member(t);
    const session = () => t.sessionOf('member-page')!;
    const fars = () => t.sent.filter((c) => c.session === session() && c.method === 'Page.addScriptToEvaluateOnNewDocument' && /until: \d+, member: true/.test(String(c.params['source']))).length;
    const action = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(action.begun).toBe('on');
    const atBegin = fars();
    // A step waiting on its card outlives AFTER_MS: renewed every 3 s meanwhile.
    await vi.advanceTimersByTimeAsync(3100);
    expect(fars()).toBe(atBegin + 1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(fars()).toBe(atBegin + 2);
    action.end();
    await vi.advanceTimersByTimeAsync(0);
    const atEnd = fars();
    // Past the tail (1.5 s), the lease still on: no renewal since the action ended.
    await vi.advanceTimersByTimeAsync(3500);
    expect(fars(), 'no renewal once it ended').toBe(atEnd);
    // A second action joining it, after the tail: far again before its input (Opus: the gate a join's move closes).
    const second = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(second.begun).toBe('on');
    expect(fars()).toBeGreaterThan(atEnd);
    second.end();
    await vi.advanceTimersByTimeAsync(0);
    // Its move fails: that action refused; the next, with it answering again, goes.
    fail.add(`Page.addScriptToEvaluateOnNewDocument@${session()}`);
    expect((await watch.beginUserAction(t.contents, 'chat:1', t.deps)).begun).toBe('workers');
    fail.clear();
    const fourth = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(fourth.begun).toBe('on');
    fourth.end();
    endUserLease(t.contents);
  });

  it('#664 r2 (Opus’s S): a window your input let go stays let go under the renewal while the stopped step runs on; the next action holds it again. Your input in the acted page itself is no member’s (N1)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    const page = member(t);
    const session = () => t.sessionOf('member-page')!;
    const scripts = () => t.sent.filter((c) => c.session === session() && c.method === 'Page.addScriptToEvaluateOnNewDocument' && /self\[UNTIL\]/.test(String(c.params['source'])));
    const action = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(action.begun).toBe('on');
    // The acted page is never its own member: nothing let go, nothing stopped.
    expect(watch.userTabMemberInput(t.contents)).toEqual([]);
    expect(watch.userLeaseLost(t.contents)).toBe(false);
    watch.userTabMemberInput(page as unknown as WebContents);
    await vi.advanceTimersByTimeAsync(0);
    const released = scripts().length;
    expect(String(scripts().at(-1)?.params['source'])).toMatch(/delete self\[UNTIL\]/);
    // The step still running (its card up): two renewals pass, the window stays let go.
    await vi.advanceTimersByTimeAsync(6200);
    expect(scripts().length, 'not held again by the renewal').toBe(released);
    action.end();
    await vi.advanceTimersByTimeAsync(0);
    // Let go again at 0 is skipped (N2: closeRelease's early return).
    const before = scripts().length;
    watch.userTabMemberInput(page as unknown as WebContents);
    await vi.advanceTimersByTimeAsync(0);
    // (the step-end move to the tail's end held it again first: this one lets it go once more)
    expect(scripts().length).toBeLessThanOrEqual(before + 1);
    // The next action: far again.
    const next = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(next.begun).toBe('on');
    expect(String(scripts().at(-1)?.params['source'])).toMatch(/until: \d+, member: true/);
    next.end();
    endUserLease(t.contents);
    await vi.advanceTimersByTimeAsync(10);
    // N2: once the lease has ended, no move goes (moveOne's ended() check).
    const after = scripts().length;
    watch.userTabMemberInput(page as unknown as WebContents);
    await vi.advanceTimersByTimeAsync(0);
    expect(scripts().length).toBe(after);
  });

  it('#664 r1 (Sonnet’s S): a member’s held close is said with that window as fromPage (the private, off-chord and unreadable rules apply)', async () => {
    vi.useFakeTimers();
    const { closeBinding } = await import('../../src/main/agents/agent-scripts');
    const t = yourTab();
    const page = member(t);
    const seen: unknown[][] = [];
    const action = await watch.beginUserAction(t.contents, 'chat:1', { ...t.deps, note: (...args: unknown[]) => void seen.push(args) });
    t.debug.emit('message', {}, 'Runtime.bindingCalled', { name: closeBinding(watch.closeTokenOf(page as unknown as WebContents)), payload: 'close' }, t.sessionOf('member-page'));
    const said = seen.find((a) => a[0] === 'memberClose');
    expect(said?.[3]).toBe(page);
    action.end();
    endUserLease(t.contents);
  });

  it('#652: a window joining the acted tab’s group mid-lease is held at once (Fetch, its close), before the next action; one that can’t be refuses the next action only (joined), not every later one', async () => {
    vi.useFakeTimers();
    const fail = new Set<string>();
    const t = yourTab({ fail });
    // No group as the lease begins.
    setReachGroup(() => []);
    const first = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(first.begun).toBe('on');
    first.end();
    // A window joins (recordOpener's hook): held at once.
    const page = member(t);
    watch.userTabGroupJoined(page as unknown as WebContents);
    await vi.advanceTimersByTimeAsync(0);
    const session = t.sessionOf('member-page')!;
    expect(t.on(session).slice(0, 4)).toEqual(['Fetch.enable', 'Page.enable', 'Target.setAutoAttach', 'Runtime.enable']);
    expect((await watch.beginUserAction(t.contents, 'chat:1', t.deps)).begun).toBe('on');
    endUserLease(t.contents);
    await vi.advanceTimersByTimeAsync(10);
    // Another lease; a window joins that can't be held: the next action refused in its own words, then the backstop holds it.
    const u = yourTab({ fail });
    setReachGroup(() => []);
    const one = await watch.beginUserAction(u.contents, 'chat:1', u.deps);
    one.end();
    const other = member(u, 'member-two');
    setReachGroup((c) => (c === u.contents ? [other] : []) as WebContents[]);
    fail.add('Target.attachToTarget@member-two');
    watch.userTabGroupJoined(other as unknown as WebContents);
    await vi.advanceTimersByTimeAsync(400);
    expect((await watch.beginUserAction(u.contents, 'chat:1', u.deps)).begun).toBe('joined');
    fail.clear();
    const after = await watch.beginUserAction(u.contents, 'chat:1', u.deps);
    expect(after.begun, 'never sticky: the backstop holds it now').toBe('on');
    expect(u.sessionOf('member-two')).toBeDefined();
    after.end();
    endUserLease(u.contents);
  });

  it('#665 r2 (N1): the lease ends while a joining window’s close hold is still being turned on: its last deadline script is a delete, never a late hold', async () => {
    vi.useFakeTimers();
    let release: () => void = () => undefined;
    const wait = new Map<string, Promise<void>>();
    const t = yourTab({ wait });
    setReachGroup(() => []);
    const first = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    first.end();
    const page = member(t);
    // The member's session is w-numbered as it attaches: hold its Runtime.addBinding (the close hold's first step after Runtime).
    const gate = new Promise<void>((done) => (release = done));
    const origGet = wait.get.bind(wait);
    wait.get = (key: string) => (key.startsWith('Runtime.addBinding@') && key !== 'Runtime.addBinding@' ? gate : origGet(key));
    watch.userTabGroupJoined(page as unknown as WebContents);
    await vi.advanceTimersByTimeAsync(0);
    endUserLease(t.contents);
    await vi.advanceTimersByTimeAsync(0);
    release();
    await vi.advanceTimersByTimeAsync(50);
    const session = t.sessionOf('member-page')!;
    const untils = t.sent.filter((c) => c.session === session && c.method === 'Page.addScriptToEvaluateOnNewDocument' && /self\[UNTIL\]/.test(String(c.params['source'])));
    expect(untils.length).toBeGreaterThan(0);
    expect(String(untils.at(-1)!.params['source'])).toMatch(/delete self\[UNTIL\]/);
  });

  it('#652 (N5): openedBy is written only by recordOpener, which hands a joined window to the leases', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(join(import.meta.dirname, '../../src/main/tabs.ts'), 'utf8');
    expect(source.match(/openedBy\.set\(/g)?.length).toBe(1);
    const body = source.slice(source.indexOf('function recordOpener('), source.indexOf('\n}\n', source.indexOf('function recordOpener(')));
    expect(body).toContain('openedBy.set(guest, by);');
    expect(body).toContain('userTabGroupJoined(guest);');
  });

  it('S6, B2 (#618 r1): a window of the group going (its own close, or Chord’s) fails what’s held from it first, its frames’ too; the tab’s own held stays', async () => {
    vi.useFakeTimers();
    for (const how of ['its close', 'Chord’s close'] as const) {
      const t = yourTab();
      const page = member(t);
      await begin(t);
      const session = t.sessionOf('member-page')!;
      t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'mf', targetInfo: { targetId: 'mf-t', type: 'iframe', url: 'https://ads.example/' }, waitingForDebugger: false }, session);
      await vi.advanceTimersByTimeAsync(0);
      t.paused(session, 'kid');
      t.paused('mf', 'kidframe');
      t.paused(undefined, 'own');
      await vi.advanceTimersByTimeAsync(0);
      if (how === 'its close') page.emit('close');
      else watch.userTabMemberGoing(page as unknown as WebContents);
      expect([t.answer('kid'), t.answer('kidframe'), t.answer('own')], how).toEqual(['Fetch.failRequest', 'Fetch.failRequest', 'held']);
      // Its own going is said by nothing: never as a frame's.
      expect(t.notes, how).toEqual([]);
      endUserLease(t.contents);
    }
  });

  it('S6: a window of its group that can’t be found, or held, or a frame of it that can’t be: no action (fail closed)', async () => {
    const unfound = yourTab();
    const frame = { origin: 'https://code.example', processId: 2, url: 'https://code.example/' };
    setReachGroup((c) => (c === unfound.contents ? [{ isDestroyed: () => false, getURL: () => frame.url, mainFrame: Object.assign(frame, { framesInSubtree: [frame] }) }] : []) as WebContents[]);
    expect(await begin(unfound)).toBe('workers');
    const unheld = yourTab({ fail: new Set(['Target.attachToTarget@member-page']) });
    member(unheld);
    expect(await begin(unheld)).toBe('workers');
    vi.useFakeTimers();
    const t = yourTab({ fail: new Set(['Fetch.enable@mf']) });
    member(t);
    const first = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'mf', targetInfo: { targetId: 'mf-t', type: 'iframe', url: 'https://ads.example/' }, waitingForDebugger: true }, t.sessionOf('member-page'));
    await vi.advanceTimersByTimeAsync(0);
    // Left paused at its start (never running unheld), and the next action refused, in its own words; never sticky
    // (#665 r1, N): the one after goes on, the frame still paused.
    expect(t.on('mf')).toEqual(['Fetch.enable']);
    first.end();
    expect((await watch.beginUserAction(t.contents, 'chat:1', t.deps)).begun).toBe('joined');
    const later = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(later.begun).toBe('on');
    expect(t.on('mf')).toEqual(['Fetch.enable']);
    later.end();
    endUserLease(t.contents);
  });

  it('a card about a worker’s send says so (the tail’s card and the action’s step); the page’s own doesn’t', async () => {
    vi.useFakeTimers();
    const { heldStep } = await import('../../src/main/control/tool-call');
    const { watchSends } = await import('../../src/main/control/sends');
    const asked: (string | undefined)[] = [];
    const t = yourTab({ targets: [worker('sw', 'service_worker', 'https://game.example/sw.js')] });
    const action = await watch.beginUserAction(t.contents, 'chat:1', { ...t.deps, ask: (_s: string[], _w: unknown, _sig: AbortSignal, _g?: string, by?: string) => (asked.push(by), new Promise<'deny'>(() => undefined)) });
    const w = watchSends(t.contents, null)!;
    t.paused(t.sessionOf('sw')!, 'bg');
    await vi.advanceTimersByTimeAsync(0);
    expect(w.held()).toEqual([{ url: 'https://game.example/sync', why: null, by: 'worker' }]);
    expect(heldStep(w.held(), ['https://game.example'], null, 'https://game.example/table').by).toBe('worker');
    t.paused(undefined, 'own');
    expect(heldStep(w.held(), ['https://game.example'], null, 'https://game.example/table').by).toBeUndefined();
    w.deny();
    w.end();
    action.end();
    t.paused(t.sessionOf('sw')!, 'tail');
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(['worker']);
    endUserLease(t.contents);
  });

  it('a frame of the tab gone to another site during the lease: that site’s workers taken, a stopped one started and held too (S7, S4)', async () => {
    const t = yourTab({ scopes: { '9': 'https://shop.example/' }, stopped: [version('v9', '9', 'https://shop.example/sw.js')] });
    expect(await begin(t)).toBe('on');
    try {
      t.live.push(worker('newsw', 'service_worker', 'https://shop.example/running.js'));
      // Not the tab's site yet: left.
      t.contents.emit('did-frame-navigate');
      await new Promise((r) => setTimeout(r, 0));
      expect(t.sessionOf('newsw')).toBeUndefined();
      expect(t.sent.some((c) => c.method === 'ServiceWorker.startWorker')).toBe(false);
      (t.contents as unknown as { mainFrame: { framesInSubtree: object[] } }).mainFrame.framesInSubtree.push({ origin: 'https://shop.example', processId: 3, url: 'https://shop.example/pay' });
      t.contents.emit('did-frame-navigate');
      await vi.waitFor(() => expect(t.on(t.sessionOf('newsw'))).toEqual(['Fetch.enable']));
      await vi.waitFor(() => expect(t.sent.find((c) => c.method === 'ServiceWorker.stopWorker')?.params).toEqual({ versionId: 'v9' }));
      expect(t.on(t.sessionOf('started-v9'))).toEqual(['Fetch.enable']);
    } finally {
      endUserLease(t.contents);
    }
  });

  it('#618 r2 (B): two navigations in one lease (a same-site link, a frame loading): the worker the begin started and stopped isn’t started again; actions go on, and its send is still held for the card', async () => {
    vi.useFakeTimers();
    const asked: (string | undefined)[] = [];
    const t = yourTab({ scopes: { '1': 'https://game.example/' }, stopped: [version('v1', '1', 'https://game.example/sw.js')] });
    const deps = { ...t.deps, ask: (_s: string[], _w: unknown, _sig: AbortSignal, _g?: string, by?: string) => (asked.push(by), new Promise<'deny'>(() => undefined)) };
    const first = await watch.beginUserAction(t.contents, 'chat:1', deps);
    expect(first.begun).toBe('on');
    const session = t.sessionOf('started-v1')!;
    // Stopped again: not listed (Chromium's).
    expect(t.live.some((x) => x.targetId === 'started-v1')).toBe(false);
    // A same-site link, then a frame of the site loading.
    t.contents.emit('did-frame-navigate');
    await vi.advanceTimersByTimeAsync(10);
    (t.contents as unknown as { mainFrame: { framesInSubtree: object[] } }).mainFrame.framesInSubtree.push({ origin: 'https://www.game.example', processId: 1, url: 'https://www.game.example/frame' });
    t.contents.emit('did-frame-navigate');
    await vi.advanceTimersByTimeAsync(10);
    expect(t.sent.filter((c) => c.method === 'ServiceWorker.startWorker')).toHaveLength(1);
    first.end();
    const next = await watch.beginUserAction(t.contents, 'chat:1', deps);
    expect(next.begun).toBe('on');
    // The page wakes it: held in the session kept, and carded as the worker's.
    t.wake('v1');
    t.paused(session, 'woken');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answer('woken')).toBe('held');
    next.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(['worker']);
    endUserLease(t.contents);
  });

  it('stopped by its own version (#618 r2, S3): a waiting version of the same script running doesn’t mask the stopped active one; the started one found by its own target, never another of that script', async () => {
    const waiting = { versionId: 'v2', registrationId: '1', scriptURL: 'https://game.example/sw.js', runningStatus: 'running', status: 'installed', targetId: 'waiting-t' };
    const t = yourTab({ targets: [worker('waiting-t', 'service_worker', 'https://game.example/sw.js')], scopes: { '1': 'https://game.example/' }, stopped: [version('v1', '1', 'https://game.example/sw.js'), waiting as Version] });
    expect(await begin(t)).toBe('on');
    try {
      expect(t.sent.find((c) => c.method === 'ServiceWorker.stopWorker')?.params).toEqual({ versionId: 'v1' });
      expect(t.on(t.sessionOf('started-v1'))).toEqual(['Fetch.enable']);
    } finally {
      endUserLease(t.contents);
    }
  });

  it('a worker discovered in another context isn’t taken (the context check, not only the list’s)', async () => {
    const t = yourTab();
    expect(await begin(t)).toBe('on');
    try {
      const other = worker('ctx2-late', 'shared_worker', 'https://game.example/late.js', 'ctx2');
      t.live.push(other);
      t.debug.emit('message', {}, 'Target.targetCreated', { targetInfo: other });
      await new Promise((r) => setTimeout(r, 10));
      expect(t.sessionOf('ctx2-late')).toBeUndefined();
    } finally {
      endUserLease(t.contents);
    }
  });
});

describe('A frame of a window of the group goes while what it sends is held', () => {
  /** A member with two frames (`mf`, and `mg` inside it) and a dedicated worker, while an action runs. */
  async function held(o: { loading?: boolean; starts?: number; fail?: Set<string>; wait?: Map<string, Promise<void>> } = {}) {
    vi.useFakeTimers();
    const t = yourTab({ fail: o.fail, wait: o.wait });
    const page = member(t);
    const loads = { now: Boolean(o.loading) };
    Object.assign(page, { isLoading: () => loads.now });
    // Heard of from its start, as every page is (tabs.ts): so many navigations under way.
    if (o.starts !== undefined) {
      reachSettled(page as unknown as WebContents);
      for (let i = 0; i < o.starts; i++) navigationStarted(page as unknown as WebContents);
    }
    const seen: unknown[][] = [];
    const cards: AbortSignal[] = [];
    const action = await watch.beginUserAction(t.contents, 'chat:1', { ...t.deps, note: (...args: unknown[]) => void seen.push(args), ask: (_s: string[], _w: unknown, signal: AbortSignal) => (cards.push(signal), new Promise<'deny'>(() => undefined)) });
    const root = t.sessionOf('member-page')!;
    const say = (method: string, params: object, session?: string) => t.debug.emit('message', {}, method, params, session);
    const attach = (sessionId: string, under: string, type = 'iframe', waitingForDebugger = true) => say('Target.attachedToTarget', { sessionId, targetInfo: { targetId: `${sessionId}-t`, type, url: 'https://ads.example/' }, waitingForDebugger }, under);
    attach('mf', root);
    attach('mg', 'mf');
    attach('mw', root, 'worker');
    await vi.advanceTimersByTimeAsync(0);
    const hold = async () => {
      for (const [session, id] of [[root, 'page'], ['mf', 'frame'], ['mg', 'inner'], [undefined, 'own']] as const) t.paused(session, id);
      await vi.advanceTimersByTimeAsync(0);
    };
    const answers = () => ['page', 'frame', 'inner', 'own'].map((id) => t.answer(id) === 'held');
    const end = async () => {
      action.end();
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(20);
    };
    return { t, page, root, seen, cards, say, attach, hold, answers, action, loads, end };
  }
  const STARTS = { navigationType: 'differentDocument', loaderId: 'L1' };

  it.each([
    ['it’s removed', (h) => h.say('Page.frameDetached', { frameId: 'mf-t', reason: 'remove' }, h.root), [true, false, false, true]],
    ['one inside it is removed', (h) => h.say('Page.frameDetached', { frameId: 'mg-t', reason: 'remove' }, 'mf'), [true, true, false, true]],
    ['it starts to navigate', (h) => h.say('Page.frameStartedNavigating', { frameId: 'mf-t', ...STARTS }, 'mf'), [true, false, false, true]],
    ['its window’s page starts to navigate', (h) => h.say('Page.frameStartedNavigating', { frameId: 'member-page', ...STARTS }, h.root), [true, false, false, true]],
    ['its window’s page commits another document', (h) => h.say('Page.frameNavigated', { frame: { id: 'member-page', loaderId: 'L1' } }, h.root), [true, false, false, true]],
    // Not going: a swap (the new session has that frame id), a move inside its document, the acted tab's own top.
    ['it swaps process', (h) => h.say('Page.frameDetached', { frameId: 'mf-t', reason: 'swap' }, h.root), [true, true, true, true]],
    ['it moves inside its document', (h) => h.say('Page.frameStartedNavigating', { frameId: 'mf-t', navigationType: 'sameDocument' }, 'mf'), [true, true, true, true]],
    ['the acted tab’s page starts to navigate', (h) => h.say('Page.frameStartedNavigating', { frameId: 'the-page', ...STARTS }), [true, true, true, true]],
  ] as [string, (h: Awaited<ReturnType<typeof held>>) => unknown, boolean[]][])('%s: what’s held from it, and from what’s inside it, fails at once; nothing else does', async (_what, go, left) => {
    const h = await held();
    await h.hold();
    expect(h.answers()).toEqual([true, true, true, true]);
    go(h);
    expect(h.answers()).toEqual(left);
    // Said, once for what fell together, as that window's (the private rule reads its page).
    const fell = left.includes(false);
    expect(h.seen.filter((a) => a[0] === 'memberFrame')).toEqual(fell ? [['memberFrame', '', 'https://code.example/', h.page]] : []);
    expect(h.seen.filter((a) => a[0] === 'frameGone')).toEqual([]);
    await h.end();
  });

  it('the card about it alone comes down, so no answer can send it', async () => {
    const h = await held();
    h.action.end();
    h.t.paused('mf', 'frame');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.cards).toHaveLength(1);
    h.say('Page.frameDetached', { frameId: 'mf-t', reason: 'remove' }, h.root);
    expect([h.cards[0]!.aborted, h.t.answer('frame')]).toEqual([true, 'Fetch.failRequest']);
    await h.end();
  });

  it('while it’s on its way, what it sends fails with no card; once it’s there, it’s asked about again. Its own form is the navigation, asked as ever', async () => {
    const h = await held();
    h.say('Page.frameStartedNavigating', { frameId: 'mf-t', ...STARTS }, 'mf');
    h.t.paused('mf', 'going');
    h.t.paused('mg', 'under');
    h.t.paused(h.root, 'page');
    expect(['going', 'under', 'page'].map(h.t.answer)).toEqual(['Fetch.failRequest', 'Fetch.failRequest', 'held']);
    expect(h.seen).toEqual([1, 2].map(() => ['memberFrame', '', 'https://code.example/', h.page]));
    h.t.debug.emit('message', {}, 'Fetch.requestPaused', { requestId: 'form', frameId: 'mf-t', request: { method: 'POST', url: 'https://game.example/order' }, resourceType: 'Document' }, 'mf');
    expect(h.t.answer('form')).toBe('held');
    h.say('Page.frameNavigated', { frame: { id: 'mf-t', loaderId: 'L1' } }, 'mf');
    h.t.paused('mf', 'there');
    h.t.paused('mg', 'old');
    expect(['there', 'old'].map(h.t.answer)).toEqual(['held', 'Fetch.failRequest']);
    await h.end();
  });

  it('a window loading as it’s taken on: every frame of it is going until it stops loading, and no longer', async () => {
    const h = await held({ loading: true });
    h.t.paused('mf', 'early');
    expect(h.t.answer('early')).toBe('Fetch.failRequest');
    // Another load is under way by the time the word comes: not yet, though the count is cleared first (tabs.ts).
    reachSettled(h.page as unknown as WebContents);
    h.page.emit('did-stop-loading');
    h.t.paused('mf', 'still');
    expect(h.t.answer('still')).toBe('Fetch.failRequest');
    h.loads.now = false;
    h.page.emit('did-stop-loading');
    h.t.paused('mf', 'late');
    expect(h.t.answer('late')).toBe('held');
    await h.end();
    expect([h.page.listenerCount('did-stop-loading'), h.page.listenerCount('close')]).toEqual([0, 0]);
  });

  it('a window that’s still loading, with nothing on its way: its frames are asked about. With something, not until that has come', async () => {
    const came = (h: Awaited<ReturnType<typeof held>>) => {
      navigationCame(h.page as unknown as WebContents);
      h.page.emit('did-frame-navigate');
    };
    const answer = (h: Awaited<ReturnType<typeof held>>, id: string) => (h.t.paused('mf', id), h.t.answer(id));
    // Its page is there, and only its pictures come.
    const pictures = await held({ loading: true, starts: 0 });
    expect(answer(pictures, 'pictures')).toBe('held');
    await pictures.end();
    const two = await held({ loading: true, starts: 2 });
    expect(answer(two, 'none')).toBe('Fetch.failRequest');
    came(two);
    expect(answer(two, 'one'), 'another is still on its way').toBe('Fetch.failRequest');
    came(two);
    expect(answer(two, 'both')).toBe('held');
    await two.end();
    expect([two.page.listenerCount('did-frame-navigate'), two.page.listenerCount('did-stop-loading')]).toEqual([0, 0]);
  });

  it('what’s stopped only because it’s loading is said as that, once an action; what’s really going, as going', async () => {
    const h = await held({ loading: true });
    const said = () => h.seen.map((a) => a[0]);
    for (const id of ['one', 'two', 'three']) h.t.paused('mf', id);
    expect(['one', 'two', 'three'].map(h.t.answer)).toEqual(['Fetch.failRequest', 'Fetch.failRequest', 'Fetch.failRequest']);
    expect(h.seen).toEqual([['memberLoading', '', 'https://code.example/', h.page]]);
    h.say('Page.frameStartedNavigating', { frameId: 'mf-t', ...STARTS }, 'mf');
    h.t.paused('mf', 'going');
    expect(said()).toEqual(['memberLoading', 'memberFrame']);
    const top = await held({ loading: true });
    top.say('Page.frameStartedNavigating', { frameId: 'member-page', ...STARTS }, top.root);
    top.t.paused('mf', 'with its page');
    expect(top.seen.map((a) => a[0])).toEqual(['memberFrame']);
    await top.end();
    h.action.end();
    await h.end();
    const next = await held({ loading: true });
    next.t.paused('mf', 'first');
    next.action.end();
    expect((await watch.beginUserAction(next.t.contents, 'chat:1', next.t.deps)).begun).toBe('on');
    for (const id of ['second', 'third']) next.t.paused('mf', id);
    expect(next.seen.map((a) => a[0]), 'once in each action').toEqual(['memberLoading', 'memberLoading']);
    await next.end();
  });

  it('a frame that’s slow to answer: the frames inside it are held, and no action is refused for it', async () => {
    let answer = () => undefined as void;
    const h = await held({ wait: new Map([['Page.enable@mf', new Promise<void>((done) => (answer = done))]]) });
    expect(h.t.on('mf').slice(0, 3)).toEqual(['Fetch.enable', 'Page.enable', 'Target.setAutoAttach']);
    expect(h.t.on('mg')).toContain('Fetch.enable');
    h.t.paused('mg', 'inner');
    expect(h.t.answer('inner')).toBe('held');
    await vi.advanceTimersByTimeAsync(260);
    expect(h.t.on('mf').at(-1), 'it runs, followed, and nothing waits out the answer').toBe('Runtime.runIfWaitingForDebugger');
    await vi.advanceTimersByTimeAsync(3100);
    h.say('Page.frameDetached', { frameId: 'mf-t', reason: 'remove' }, h.root);
    expect(h.t.answer('inner')).toBe('Fetch.failRequest');
    h.action.end();
    expect((await watch.beginUserAction(h.t.contents, 'chat:1', h.t.deps)).begun).toBe('on');
    answer();
    await h.end();
  });

  it('a frame there already, as its window loads on: it may be on its way unseen, so it’s going till the window stops', async () => {
    const h = await held();
    h.loads.now = true;
    h.attach('there', h.root, 'iframe', false);
    h.attach('made', h.root);
    await vi.advanceTimersByTimeAsync(0);
    h.t.paused('there', 'there');
    expect(h.t.answer('there')).toBe('Fetch.failRequest');
    h.loads.now = false;
    h.page.emit('did-stop-loading');
    h.t.paused('there', 'after');
    expect(h.t.answer('after')).toBe('held');
    // One made now is followed from its start: the window's loading says nothing about it.
    const again = await held();
    again.loads.now = true;
    again.attach('made', again.root);
    await vi.advanceTimersByTimeAsync(0);
    again.t.paused('made', 'made');
    expect(again.t.answer('made')).toBe('held');
    await h.end();
    await again.end();
  });

  it('a window that was there as it’s taken on, with nothing on its way: a page that comes later ends nothing by itself', async () => {
    const h = await held({ loading: true, starts: 0 });
    navigationStarted(h.page as unknown as WebContents);
    h.say('Page.frameStartedNavigating', { frameId: 'member-page', ...STARTS }, h.root);
    // The browser's word of the commit comes first; what the old document's frames send is still no one's to ask.
    navigationCame(h.page as unknown as WebContents);
    h.page.emit('did-frame-navigate');
    h.t.paused('mf', 'between');
    expect(h.t.answer('between')).toBe('Fetch.failRequest');
    h.say('Page.frameNavigated', { frame: { id: 'member-page', loaderId: 'L1' } }, h.root);
    h.t.paused('mf', 'after');
    expect(h.t.answer('after')).toBe('Fetch.failRequest');
    await h.end();
  });

  it('what a frame had held before it counts as going fails as it does', async () => {
    for (const tab of [false, true]) {
      const h = await held();
      Object.assign(tab ? h.t.contents : h.page, { isLoading: () => true });
      let go = () => undefined as void;
      const { debug } = h.t as unknown as { debug: { sendCommand(m: string, p?: unknown, s?: string): Promise<unknown> } };
      const send = debug.sendCommand;
      debug.sendCommand = async (m, p, s) => {
        if (m === 'Fetch.enable' && s === 'there') await new Promise<void>((done) => (go = done));
        return send(m, p, s);
      };
      h.say('Target.attachedToTarget', { sessionId: 'there', targetInfo: { targetId: 'there-t', type: 'iframe', url: 'https://ads.example/' }, waitingForDebugger: false }, tab ? undefined : h.root);
      h.t.paused('there', 'early');
      expect(h.t.answer('early')).toBe('held');
      go();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.t.answer('early'), tab ? 'the tab’s' : 'a window’s').toBe('Fetch.failRequest');
      await h.end();
    }
  });

  /** One command refused on the window's own session, once, after `ms`. */
  function refuseOnce(t: ReturnType<typeof yourTab>, method: string, ms: number): void {
    const { debug } = t as unknown as { debug: { sendCommand(m: string, p?: unknown, s?: string): Promise<unknown> } };
    const send = debug.sendCommand;
    let left = 1;
    debug.sendCommand = (m, p, s) => (m === method && s !== undefined && s === t.sessionOf('member-page') && left-- > 0 ? new Promise((_done, refuse) => setTimeout(() => refuse(new Error('no')), ms)) : send(m, p, s));
  }

  it('a window that joins and is refused once, then held: the next action goes on', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    const first = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    const page = member(t);
    refuseOnce(t, 'Page.enable', 0);
    watch.userTabGroupJoined(page as unknown as WebContents);
    await vi.advanceTimersByTimeAsync(400);
    first.end();
    const next = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    expect(next.begun).toBe('on');
    next.end();
    endUserLease(t.contents);
  });

  it('a frame that’s refused once nobody waits for its answer: the next action is refused, once', async () => {
    const h = await held();
    const { debug } = h.t as unknown as { debug: { sendCommand(m: string, p?: unknown, s?: string): Promise<unknown> } };
    const send = debug.sendCommand;
    debug.sendCommand = (m, p, s) => (m === 'Page.enable' && s === 'late' ? new Promise((_done, refuse) => setTimeout(() => refuse(new Error('no')), 600)) : send(m, p, s));
    h.attach('late', h.root);
    await vi.advanceTimersByTimeAsync(700);
    h.action.end();
    const begins = [await watch.beginUserAction(h.t.contents, 'chat:1', h.t.deps), await watch.beginUserAction(h.t.contents, 'chat:1', h.t.deps)];
    expect(begins.map((b) => b.begun)).toEqual(['joined', 'on']);
    for (const b of begins) b.end();
    await h.end();
  });

  it('a window that can’t be held after all: what’s held from it fails before it’s let go of', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    const action = await watch.beginUserAction(t.contents, 'chat:1', t.deps);
    const page = member(t);
    refuseOnce(t, 'Runtime.enable', 2000);
    watch.userTabGroupJoined(page as unknown as WebContents);
    await vi.advanceTimersByTimeAsync(300);
    const root = t.sessionOf('member-page')!;
    t.paused(root, 'held');
    expect(t.answer('held')).toBe('held');
    await vi.advanceTimersByTimeAsync(2500);
    const failed = t.sent.findIndex((c) => c.method === 'Fetch.failRequest' && c.params['requestId'] === 'held');
    const off = t.sent.findIndex((c) => c.method === 'Fetch.disable' && c.session === root);
    expect([failed >= 0, failed < off, off < t.detachOf(root)]).toEqual([true, true, true]);
    action.end();
    endUserLease(t.contents);
  });

  it('its dedicated worker isn’t a frame; a dialog it shows is never said as the tab’s, also once it’s let go of', async () => {
    const h = await held();
    const { frames } = { frames: (await import('../../src/main/control/frame-sends')).FrameSessions.prototype };
    const attached = vi.spyOn(frames, 'attached');
    h.attach('w2', h.root, 'worker');
    h.attach('f2', h.root);
    expect(attached.mock.calls.map(([session]) => session)).toEqual(['f2']);
    attached.mockRestore();
    const dialog = (session?: string) => h.say('Page.javascriptDialogOpening', { type: 'alert', message: 'hi', url: 'https://code.example/' }, session);
    dialog('mf');
    dialog(h.root);
    h.page.emit('close');
    dialog('mf');
    dialog(h.root);
    expect(h.seen).toEqual([]);
    dialog();
    expect(h.seen.map((a) => a[0])).toEqual(['dialog']);
    await h.end();
  });

  it('whichever way it’s let go of, nothing is left listening, and nothing is said after', async () => {
    const left = (page: EventEmitter) => [page.listenerCount('did-stop-loading'), page.listenerCount('close')];
    const closed = await held();
    closed.page.emit('close');
    expect(left(closed.page), 'it closed').toEqual([0, 0]);
    // Destroyed with no close of its own, Electron throws for anything asked of it.
    const destroyed = await held();
    Object.assign(destroyed.page, { isDestroyed: () => true, isLoading: () => { throw new Error('destroyed'); } });
    expect(() => destroyed.page.emit('did-stop-loading')).not.toThrow();
    await closed.end();
    const lost = await held();
    (lost.t.debug as unknown as { detach(): void }).detach();
    await vi.advanceTimersByTimeAsync(0);
    expect(left(lost.page), 'the debugger went').toEqual([0, 0]);
    const ended = await held();
    ended.t.paused('mf', 'late');
    await vi.advanceTimersByTimeAsync(0);
    await ended.end();
    expect(ended.seen).toEqual([]);
  });

  it('a navigation of its that never commits (a download) is over as the window stops loading', async () => {
    const h = await held();
    h.say('Page.frameStartedNavigating', { frameId: 'member-page', ...STARTS }, h.root);
    h.t.paused('mf', 'going');
    h.page.emit('did-stop-loading');
    h.t.paused('mf', 'after');
    expect(['going', 'after'].map(h.t.answer)).toEqual(['Fetch.failRequest', 'held']);
    await h.end();
  });

  it('where its frames can’t be followed: no action for the window, and a frame left paused at its start refuses the next one, once', async () => {
    const no = yourTab({ fail: new Set(['Page.enable@member-page']) });
    member(no);
    const tries = await begin(no);
    expect(tries).toBe('workers');
    // A refusal that takes a moment is one too.
    vi.useFakeTimers();
    const slow = yourTab();
    member(slow);
    const send = (slow.debug as unknown as { sendCommand(m: string, ...rest: unknown[]): Promise<unknown> }).sendCommand;
    Object.assign(slow.debug, { sendCommand: (m: string, p: unknown, s?: string) => (m === 'Page.enable' && s !== undefined && s === slow.sessionOf('member-page') ? new Promise((_done, refuse) => setTimeout(() => refuse(new Error('no')), 50)) : send(m, p, s)) });
    const refused = begin(slow);
    await vi.advanceTimersByTimeAsync(300);
    expect(await refused).toBe('workers');
    vi.useRealTimers();
    expect(no.detachOf(no.sessionOf('member-page')!), 'undone').toBeGreaterThan(-1);
    const h = await held({ fail: new Set(['Page.enable@mf']) });
    expect(h.t.on('mf'), 'never run').toEqual(['Fetch.enable', 'Page.enable', 'Target.setAutoAttach']);
    h.action.end();
    expect((await watch.beginUserAction(h.t.contents, 'chat:1', h.t.deps)).begun).toBe('joined');
    const later = await watch.beginUserAction(h.t.contents, 'chat:1', h.t.deps);
    expect(later.begun).toBe('on');
    later.end();
    await h.end();
  });

  it('two windows: a frame of the second is that window’s, in its record and in what’s said; a frame gone is forgotten', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    const pages = ['one', 'two'].map((id) => member(t, id) as unknown as WebContents);
    const fell: unknown[] = [];
    const send = (m: string, p?: object, s?: string) => (t.debug as unknown as { sendCommand(m: string, p?: object, s?: string): Promise<unknown> }).sendCommand(m, p, s);
    const hold = new WorkerHold({ key: t.contents, send, sites: () => new Set(), ownSites: () => new Set(), members: () => pages, pageOf: (id) => devtoolsPages.get(id) as WebContents, acting: () => true, ended: () => false, note: () => undefined, failFrom: (sessions, said) => void fell.push([...sessions, said]), ...CLOSE_DEPS });
    t.debug.on('message', (_e: unknown, m: string, p: unknown, sid?: string) => hold.onMessage(m, p, sid));
    expect(await hold.actionOn()).toBe(true);
    const [one, two] = [t.sessionOf('one')!, t.sessionOf('two')!];
    const say = (method: string, params: object, session: string) => t.debug.emit('message', {}, method, params, session);
    say('Target.attachedToTarget', { sessionId: 'mf', targetInfo: { targetId: 'mf-t', type: 'iframe', url: 'https://ads.example/' }, waitingForDebugger: false }, two);
    expect([one, two, 'mf', 'another', undefined].map((s) => hold.memberOf(s)?.page)).toEqual([pages[0], pages[1], pages[1], undefined, undefined]);
    say('Page.frameStartedNavigating', { frameId: 'mf-t', ...STARTS }, 'mf');
    const { frames } = hold.memberOf(two)!;
    expect([fell, frames.isGoing('mf'), hold.memberOf(one)!.frames.isGoing('mf')]).toEqual([[['mf', true]], true, false]);
    say('Target.detachedFromTarget', { sessionId: 'mf' }, two);
    expect([frames.isGoing('mf'), hold.memberOf('mf')]).toEqual([false, undefined]);
  });

  it('the acted tab’s own: a frame there already, while a navigation is under way, is going till the tab stops loading; one made now isn’t', async () => {
    const h = await held();
    Object.assign(h.t.contents, { isLoading: () => true });
    const attach = (sessionId: string, waitingForDebugger: boolean) => h.say('Target.attachedToTarget', { sessionId, targetInfo: { targetId: `${sessionId}-t`, type: 'iframe', url: 'https://ads.example/' }, waitingForDebugger });
    attach('made', true);
    await vi.advanceTimersByTimeAsync(0);
    h.t.paused('made', 'made');
    expect(h.t.answer('made')).toBe('held');
    attach('there', false);
    await vi.advanceTimersByTimeAsync(0);
    h.t.paused('there', 'there');
    expect(h.t.answer('there')).toBe('Fetch.failRequest');
    // The tab's record hears only that: its page coming doesn't end it.
    h.t.contents.emit('did-frame-navigate' as never);
    h.t.paused('there', 'came');
    expect(h.t.answer('came')).toBe('Fetch.failRequest');
    Object.assign(h.t.contents, { isLoading: () => false });
    h.t.contents.emit('did-stop-loading');
    h.t.paused('there', 'stopped');
    expect(h.t.answer('stopped')).toBe('held');
    await h.end();
  });

  it('a window acted in itself, too: its record as that tab stays its own', async () => {
    const { frameSessionsOf } = await import('../../src/main/control/frame-sends');
    const h = await held();
    h.say('Page.frameStartedNavigating', { frameId: 'mf-t', ...STARTS }, 'mf');
    expect([frameSessionsOf(h.page as unknown as WebContents).isGoing('mf'), frameSessionsOf(h.t.contents).isGoing('mf')]).toEqual([false, false]);
    await h.end();
  });
});

describe('A lease lost lets go of its workers’ share (#618 r3: user-watch’s forget() calls)', () => {
  it.each(['its debugger let go (DevTools)', 'its page gone'] as const)('%s: the tab’s next lease starts from the lists afresh, never one a lost lease kept', async (how) => {
    const t = yourTab({ scopes: { '1': 'https://game.example/' }, stopped: [version('v1', '1', 'https://game.example/sw.js')] });
    expect(await begin(t)).toBe('on');
    let destroyed = false;
    Object.assign(t.contents, { isDestroyed: () => destroyed });
    if (how === 'its page gone') destroyed = true;
    (t.debug as unknown as { detach(): void }).detach();
    await new Promise((r) => setTimeout(r, 20));
    destroyed = false;
    // The registration goes meanwhile: lists kept from the lost lease would still have it (and start it).
    t.stopped.splice(0);
    const sent = t.sent.length;
    expect(await begin(t), how).toBe('on');
    expect(t.sent.slice(sent).some((c) => c.method === 'ServiceWorker.startWorker'), how).toBe(false);
    endUserLease(t.contents);
  });
});

describe('A WorkerHold by itself (#618 r2: the gates no lease row reaches)', () => {
  type Send = (m: string, p?: object, s?: string) => Promise<unknown>;
  const holdOn = (t: ReturnType<typeof yourTab>, over: Partial<ConstructorParameters<typeof WorkerHold>[0]> = {}) => {
    const send: Send = (m, p, s) => (t.debug as unknown as { sendCommand: Send }).sendCommand(m, p, s);
    const hold = new WorkerHold({ key: t.contents, send, sites: () => new Set(['game.example']), ownSites: () => new Set(['game.example']), members: () => [], pageOf: () => undefined, acting: () => false, ended: () => false, note: () => undefined, failFrom: () => undefined, ...CLOSE_DEPS, ...over });
    t.debug.on('message', (_e: unknown, m: string, p: unknown, sid?: string) => hold.onMessage(m, p, sid));
    return hold;
  };

  /** #665 r1: a window of the group, joined by itself, with a send that can hold one command back or fail it once. */
  const joinRig = (o: { ended?: () => boolean; closeNow?: () => number } = {}) => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    const page = member(t);
    let gone = false;
    Object.assign(page, { isDestroyed: () => gone });
    const raw: Send = (m, p, sid) => (t.debug as unknown as { sendCommand: Send }).sendCommand(m, p, sid);
    const gates: { method: string; once: 'fail' | 'hold'; release?: () => void }[] = [];
    const listings = { hidden: 0 };
    const send: Send = async (m, p, sid) => {
      if (m === 'Target.getTargets' && listings.hidden > 0) {
        listings.hidden--;
        return { targetInfos: [] };
      }
      const gate = gates.find((g) => g.method === m && sid && sid !== undefined);
      if (gate && sid?.startsWith('w')) {
        gates.splice(gates.indexOf(gate), 1);
        if (gate.once === 'fail') throw new Error(`${m} failed`);
        await new Promise<void>((done) => (gate.release = done));
      }
      return raw(m, p, sid);
    };
    const hold = holdOn(t, { send, members: () => (gone ? [] : [page as unknown as WebContents]), pageOf: (id) => (id === 'member-page' ? (page as unknown as WebContents) : undefined), ...(o.ended ? { ended: o.ended } : {}), ...(o.closeNow ? { closeNow: o.closeNow } : {}) });
    return { t, page, hold, gates, listings, gone: () => void (gone = true), on: (m: string) => t.sent.filter((c) => c.method === m) };
  };

  it('#665 r1 (S5): a window being taken on isn’t held until its close hold is on (ready); its target found on a second look (FIND_TRIES)', async () => {
    const r = joinRig();
    r.listings.hidden = 1;
    const gate = { method: 'Runtime.addBinding', once: 'hold' as const, release: undefined as undefined | (() => void) };
    r.gates.push(gate);
    r.hold.join(r.page as unknown as WebContents);
    await new Promise((d) => setTimeout(d, 150));
    expect(r.hold.holdsMember(r.page as unknown as WebContents), 'not ready yet').toBe(false);
    gate.release?.();
    await vi.waitFor(() => expect(r.hold.holdsMember(r.page as unknown as WebContents)).toBe(true));
  });

  it('#665 r1 (S1): a join that fails half way is undone (Fetch off, detached), so its retry starts clean and nothing is left on', async () => {
    const r = joinRig();
    r.gates.push({ method: 'Target.setAutoAttach', once: 'fail' });
    r.hold.join(r.page as unknown as WebContents);
    await vi.waitFor(() => expect(r.on('Target.detachFromTarget').length).toBe(1));
    const first = r.on('Target.detachFromTarget')[0]!.params['sessionId'];
    expect(r.on('Fetch.disable').map((c) => c.session)).toContain(first);
    expect(r.hold.holdsMember(r.page as unknown as WebContents)).toBe(false);
    // The backstop's retry: a new session, held.
    expect(await r.hold.actionOn()).toBe(true);
    expect(r.hold.holdsMember(r.page as unknown as WebContents)).toBe(true);
  });

  it('#665 r1 (S4): the lease over while a window was being taken on: its close let go, Fetch off, detached; nothing kept (no listener, not held)', async () => {
    let ended = false;
    const r = joinRig({ ended: () => ended });
    const gate = { method: 'Runtime.addBinding', once: 'hold' as const, release: undefined as undefined | (() => void) };
    r.gates.push(gate);
    r.hold.join(r.page as unknown as WebContents);
    await new Promise((d) => setTimeout(d, 50));
    ended = true;
    gate.release?.();
    await vi.waitFor(() => expect(r.on('Target.detachFromTarget').length).toBe(1));
    expect(r.on('Fetch.disable').length).toBeGreaterThan(0);
    // Its close let go by the teardown (#665 r2, U6c): this lease's entry deleted.
    expect(r.on('Page.addScriptToEvaluateOnNewDocument').some((c) => /delete self\[UNTIL\]/.test(String(c.params['source'])))).toBe(true);
    expect(r.hold.holdsMember(r.page as unknown as WebContents)).toBe(false);
    expect((r.page as unknown as EventEmitter).listenerCount('close')).toBe(0);
  });

  it('#665 r1 (S2, S3): a window that closes is forgotten, so later moves (and actions) go; one that went while it failed to join refuses nothing', async () => {
    const r = joinRig();
    r.hold.join(r.page as unknown as WebContents);
    await vi.waitFor(() => expect(r.hold.holdsMember(r.page as unknown as WebContents)).toBe(true));
    // Its close: its session no longer answers, but it's forgotten first.
    r.gone();
    (r.page as unknown as EventEmitter).emit('close');
    expect(r.hold.holdsMember(r.page as unknown as WebContents)).toBe(false);
    expect(await r.hold.closeMove(Date.now() + 6000)).toBe(true);
    expect(await r.hold.actionOn()).toBe(true);
    // A join that fails, its window gone meanwhile: the next action goes.
    const s = joinRig();
    s.gates.push({ method: 'Target.setAutoAttach', once: 'fail' });
    s.gone();
    s.hold.join(s.page as unknown as WebContents);
    await new Promise((d) => setTimeout(d, 50));
    expect(await s.hold.actionOn()).toBe(true);
  });

  it('#665 r2 (S2a): a window’s session detached (another client let go of it): forgotten, and the next action holds it again', async () => {
    const r = joinRig();
    r.hold.join(r.page as unknown as WebContents);
    await vi.waitFor(() => expect(r.hold.holdsMember(r.page as unknown as WebContents)).toBe(true));
    const session = r.on('Target.attachToTarget').length;
    const first = r.t.sessionOf('member-page')!;
    r.t.debug.emit('message', {}, 'Target.detachedFromTarget', { sessionId: first });
    expect(r.hold.holdsMember(r.page as unknown as WebContents)).toBe(false);
    expect(await r.hold.actionOn()).toBe(true);
    expect(r.hold.holdsMember(r.page as unknown as WebContents)).toBe(true);
    expect(r.on('Target.attachToTarget').length).toBe(session + 1);
  });

  it('#665 r1 (S6): a window joining while the lease is idle (past its tail) gets no deadline: its close is its own', async () => {
    const r = joinRig({ closeNow: () => 0 });
    r.hold.join(r.page as unknown as WebContents);
    await vi.waitFor(() => expect(r.hold.holdsMember(r.page as unknown as WebContents)).toBe(true));
    const untils = r.t.sent.filter((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument' && /self\[UNTIL\]/.test(String(c.params['source'])));
    expect(String(untils.at(-1)?.params['source'])).toMatch(/delete self\[UNTIL\]/);
  });

  it('a second lease while another’s has ServiceWorker on gets no lists from Chromium: it uses the tab’s (#618 r2, S)', async () => {
    const t = yourTab({ scopes: { '1': 'https://game.example/' }, stopped: [] });
    (t.debug as unknown as { attach(): void }).attach();
    const a = holdOn(t);
    a.start();
    expect(await a.begin()).toBe(true);
    const b = holdOn(t);
    b.start();
    expect(await b.begin()).toBe(true);
    expect(t.sent.filter((c) => c.method === 'ServiceWorker.enable')).toHaveLength(2);
    await a.end();
    await b.end();
  });

  it('its sites unreadable: no stopped worker started, the begin refused', async () => {
    const t = yourTab({ scopes: { '1': 'https://game.example/' }, stopped: [version('v1', '1', 'https://game.example/sw.js')] });
    (t.debug as unknown as { attach(): void }).attach();
    const hold = holdOn(t, { ownSites: () => null });
    hold.start();
    expect(await hold.begin()).toBe(false);
    expect(t.sent.some((c) => c.method === 'ServiceWorker.startWorker')).toBe(false);
  });

  it('a worker being taken that never answers: the begin refused at SETTLE_MS', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    const late = worker('hangs', 'shared_worker', 'https://game.example/hang.js');
    const send = (t.debug as unknown as { sendCommand: Send }).sendCommand;
    Object.assign(t.debug, {
      sendCommand: (m: string, p?: object, s?: string) => {
        if (m === 'Target.setDiscoverTargets' && (p as { discover?: boolean }).discover) {
          t.live.push(late);
          t.debug.emit('message', {}, 'Target.targetCreated', { targetInfo: late });
        }
        if (m === 'Target.attachToTarget' && (p as { targetId?: string }).targetId === 'hangs') return new Promise(() => undefined);
        return send(m, p, s);
      },
    });
    const hold = holdOn(t);
    hold.start();
    let result: boolean | null = null;
    void hold.begin().then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 100);
    expect(result).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect(result).toBe(false);
  });

  it('at the end, a session that doesn’t answer gets the rest of its commands at once (#370)', async () => {
    const t = yourTab({ targets: [worker('sh', 'shared_worker', 'https://game.example/sync.js')], fail: new Set() });
    (t.debug as unknown as { attach(): void }).attach();
    const hold = holdOn(t);
    hold.start();
    expect(await hold.begin()).toBe(true);
    const sh = t.sessionOf('sh')!;
    const send = (t.debug as unknown as { sendCommand: Send }).sendCommand;
    Object.assign(t.debug, { sendCommand: (m: string, p?: object, s?: string) => (m === 'Network.setBlockedURLs' && s === sh ? Promise.reject(new Error('timed out')) : send(m, p, s)) });
    await hold.end();
    expect(t.on(sh).slice(-1)).toEqual(['Network.disable']);
    expect(t.detachOf(sh)).toBeGreaterThan(-1);
  });

  it('a lost lease lets go of its share without its debugger: the tab’s next lease turns ServiceWorker on afresh and off at its end (#618 r2, the note)', async () => {
    const t = yourTab({ scopes: { '1': 'https://game.example/' } });
    (t.debug as unknown as { attach(): void }).attach();
    const lost = holdOn(t);
    lost.start();
    expect(await lost.begin()).toBe(true);
    lost.forget();
    // The debugger went with it: ServiceWorker is off there.
    (t.debug as unknown as { detach(): void }).detach();
    (t.debug as unknown as { attach(): void }).attach();
    const next = holdOn(t);
    next.start();
    expect(await next.begin()).toBe(true);
    await next.end();
    expect(t.sent.filter((c) => c.method === 'ServiceWorker.disable')).toHaveLength(1);
  });

  it('a shared worker found as the tail ends: its block no longer wanted, never a failure (#618 r2, Opus’s N4)', async () => {
    vi.useFakeTimers();
    let acting = true;
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    const hold = holdOn(t, { acting: () => acting });
    hold.start();
    expect(await hold.begin()).toBe(true);
    t.slowly();
    const late = worker('late', 'shared_worker', 'https://game.example/late.js');
    t.live.push(late);
    t.debug.emit('message', {}, 'Target.targetCreated', { targetInfo: late });
    await vi.advanceTimersByTimeAsync(0);
    // The tail ends while its block is on its way; then that block fails.
    acting = false;
    hold.actionOff();
    t.slow.shift()!.answer(false);
    await vi.advanceTimersByTimeAsync(0);
    while (t.slow.length) t.slow.shift()!.answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(hold.failed).toBe(false);
  });

  it('the started worker is found by its own target, never another listed with its script and held by no one (#618 r3, Opus’s N2)', async () => {
    const t = yourTab({ scopes: { '1': 'https://game.example/' }, stopped: [version('v1', '1', 'https://game.example/sw.js')], decoyOnStart: true });
    (t.debug as unknown as { attach(): void }).attach();
    const hold = holdOn(t);
    hold.start();
    expect(await hold.begin()).toBe(true);
    expect(t.sessionOf('started-v1')).toBeDefined();
    expect(t.sessionOf('decoy-v1')).toBeUndefined();
  });

  it('ServiceWorker off with the tab’s last lease, at its end or lost: its lists forgotten, so the next lease starts from the tab’s lists afresh (#618 r3)', async () => {
    for (const how of ['end', 'forget'] as const) {
      const t = yourTab({ scopes: { '1': 'https://game.example/' }, stopped: [version('v1', '1', 'https://game.example/sw.js')] });
      (t.debug as unknown as { attach(): void }).attach();
      const first = holdOn(t);
      first.start();
      expect(await first.begin(), how).toBe(true);
      if (how === 'end') await first.end();
      else {
        first.forget();
        (t.debug as unknown as { detach(): void }).detach();
        (t.debug as unknown as { attach(): void }).attach();
      }
      // The registration goes while ServiceWorker is off: the next enable's lists don't have it.
      t.stopped.splice(0);
      const sent = t.sent.length;
      const next = holdOn(t);
      next.start();
      expect(await next.begin(), how).toBe(true);
      expect(t.sent.slice(sent).some((c) => c.method === 'ServiceWorker.startWorker'), how).toBe(false);
    }
  });
});

describe('Never started again, per lease (Opus’s repro on #618 r3)', () => {
  type Target = { targetId: string; type: string; url: string; browserContextId: string };
  /** A debugger with Chromium's semantics for one registration's v1: a held session keeps its host (same target id). */
  function tab() {
    const debug = new EventEmitter();
    let n = 0;
    let swOn = false;
    const live: Target[] = [];
    const held = new Set<string>();
    const v1 = { versionId: 'v1', registrationId: '1', scriptURL: 'https://game.example/sw.js', status: 'activated' };
    let running = true;
    const T1 = 'T1';
    live.push({ targetId: T1, type: 'service_worker', url: v1.scriptURL, browserContextId: 'ctx' });
    const versions = (v: object[]) => debug.emit('message', {}, 'ServiceWorker.workerVersionUpdated', { versions: v });
    const send = async (method: string, given: object = {}, session?: string): Promise<unknown> => {
      const params = given as Record<string, unknown>;
      if (method === 'ServiceWorker.disable') swOn = false;
      if (method === 'ServiceWorker.enable') {
        const first = !swOn;
        swOn = true;
        if (first)
          queueMicrotask(() => {
            debug.emit('message', {}, 'ServiceWorker.workerRegistrationUpdated', { registrations: [{ registrationId: '1', scopeURL: 'https://game.example/' }] });
            versions([{ ...v1, runningStatus: running ? 'running' : 'stopped', ...(running ? { targetId: T1 } : {}) }]);
          });
      }
      if (method === 'Target.getTargetInfo' && !session) return { targetInfo: { targetId: 'page', type: 'page', browserContextId: 'ctx' } };
      if (method === 'Target.getTargets') return { targetInfos: running ? live : [] };
      if (method === 'Target.attachToTarget') {
        const sessionId = `s${++n}`;
        held.add(sessionId);
        debug.emit('message', {}, 'Target.attachedToTarget', { sessionId, targetInfo: live.find((t) => t.targetId === params['targetId']), waitingForDebugger: false });
        return { sessionId };
      }
      if (method === 'Target.detachFromTarget') held.delete(String(params['sessionId']));
      if (method === 'ServiceWorker.startWorker') {
        running = true;
        // Restarted under the host a held session kept: the same target id.
        queueMicrotask(() => versions([{ ...v1, runningStatus: 'running', targetId: held.size ? T1 : 'T-new' }]));
      }
      if (method === 'ServiceWorker.stopWorker') {
        running = false;
        queueMicrotask(() => versions([{ ...v1, runningStatus: 'stopped' }]));
      }
      return {};
    };
    const idleStop = () => {
      running = false;
      versions([{ ...v1, runningStatus: 'stopped' }]);
    };
    return { debug, send, idleStop, key: {} };
  }
  const holdOn = (t: ReturnType<typeof tab>) => {
    const hold = new WorkerHold({ key: t.key, send: t.send, sites: () => new Set(['game.example']), ownSites: () => new Set(['game.example']), members: () => [], pageOf: () => undefined, acting: () => false, ended: () => false, note: () => undefined, failFrom: () => undefined, ...CLOSE_DEPS });
    t.debug.on('message', (_e: unknown, m: string, p: unknown, sid?: string) => hold.onMessage(m, p, sid));
    return hold;
  };
  const flush = () => new Promise((r) => setTimeout(r, 1800));

  it('one lease: the running worker it took, stopped by idle, a navigation: not refused', async () => {
    const t = tab();
    const a = holdOn(t);
    a.start();
    expect(await a.begin()).toBe(true);
    t.idleStop();
    a.refresh();
    await flush();
    expect(a.failed).toBe(false);
  });

  it('a superseding lease: the running worker it took, stopped by idle, a navigation: not refused', async () => {
    const t = tab();
    const a = holdOn(t);
    a.start();
    expect(await a.begin()).toBe(true);
    const b = holdOn(t);
    b.start();
    expect(await b.begin()).toBe(true);
    await a.end();
    t.idleStop();
    b.refresh();
    await flush();
    expect(b.failed).toBe(false);
  });
});
