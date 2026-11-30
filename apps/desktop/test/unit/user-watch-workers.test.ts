/**
 * #608: while the assistant acts in a tab of yours, its sites' background workers are held too (control/workers.ts):
 * service workers held through the tab's own Fetch hold, shared workers blocked during an action and its tail, both
 * found at the begin and as they start, and let go of in order. A fake debugger with targets of its own; what the
 * containers' probes found (Electron 45.5) is the E2E's (assistant-workers.spec.ts).
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** S6: pages by their DevTools target id (Electron's webContents.fromDevToolsTargetId). */
const devtoolsPages = vi.hoisted(() => new Map<string, object>());
vi.mock('electron', () => ({ webContents: { fromDevToolsTargetId: (id: string) => devtoolsPages.get(id) } }));
const watch = await import('../../src/main/control/user-watch');
const { reachReady, setReachGroup } = await import('../../src/main/control/reach');
await reachReady();
setReachGroup(() => []);
const { TAIL_MS, endUserLease } = watch;
const { WORKER_LIST_MS } = await import('../../src/main/control/workers');

afterEach(() => {
  vi.useRealTimers();
  setReachGroup(() => []);
  devtoolsPages.clear();
});

type Target = { targetId: string; type: string; url: string; browserContextId: string };
type Version = { registrationId: string; scriptURL: string; runningStatus: string; status: string };

/**
 * A tab of yours on game.example (context `ctx`), with the targets given: its debugger attaches them (a session each),
 * starts a stopped service worker's target, and keeps every command it's sent, in order.
 */
function yourTab({ targets = [] as Target[], stopped = [] as Version[], scopes = {} as Record<string, string>, failAttach = new Set<string>(), noLists = false } = {}) {
  const debug = new EventEmitter();
  let attached = false;
  let n = 0;
  const sent: { method: string; params: Record<string, unknown>; session?: string }[] = [];
  const sessions = new Map<string, string>();
  const live = [...targets];
  Object.assign(debug, {
    isAttached: () => attached,
    attach: () => void (attached = true),
    detach: () => {
      attached = false;
      debug.emit('detach', {}, 'target closed');
    },
    sendCommand: async (method: string, params: Record<string, unknown> = {}, session?: string) => {
      sent.push({ method, params, session });
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: `s${++n}` };
      if (method === 'Target.getTargetInfo' && !session) return { targetInfo: { targetId: 'the-page', type: 'page', browserContextId: 'ctx' } };
      if (method === 'Target.getTargets') return { targetInfos: live.filter((t) => (params['filter'] as { type: string }[]).some((f) => f.type === t.type)) };
      if (method === 'Target.attachToTarget') {
        const id = String(params['targetId']);
        if (failAttach.has(id)) throw new Error('no such target');
        const sessionId = `w${++n}`;
        sessions.set(sessionId, id);
        const info = live.find((t) => t.targetId === id) ?? { targetId: id, type: 'page' };
        debug.emit('message', {}, 'Target.attachedToTarget', { sessionId, targetInfo: info, waitingForDebugger: false });
        return { sessionId };
      }
      if (method === 'ServiceWorker.startWorker') {
        const v = stopped.find((s) => scopes[s.registrationId] === params['scopeURL'])!;
        live.push({ targetId: `started-${v.registrationId}`, type: 'service_worker', url: v.scriptURL, browserContextId: 'ctx' });
      }
      if (method === 'ServiceWorker.enable' && !noLists)
        queueMicrotask(() => {
          debug.emit('message', {}, 'ServiceWorker.workerRegistrationUpdated', { registrations: Object.entries(scopes).map(([registrationId, scopeURL]) => ({ registrationId, scopeURL, isDeleted: false })) });
          debug.emit('message', {}, 'ServiceWorker.workerVersionUpdated', { versions: stopped });
        });
      return {};
    },
  });
  const frame = { origin: 'https://game.example', processId: 1, url: 'https://game.example/table' };
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, getURL: () => frame.url, debugger: debug, mainFrame: Object.assign(frame, { framesInSubtree: [frame] }) }) as unknown as WebContents;
  const notes: string[] = [];
  const deps = { siteOf: (u: string) => new URL(u).origin, ask: async () => 'deny' as const, note: (what: string) => void notes.push(what), askDownload: async () => false, siteOfPage: (u: string) => new URL(u).hostname };
  /** The session a target was attached in. */
  const sessionOf = (targetId: string) => [...sessions].find(([, t]) => t === targetId)?.[0];
  const on = (session: string | undefined) => sent.filter((c) => c.session === session && session !== undefined).map((c) => `${c.method}${c.method === 'Network.setBlockedURLs' ? ` ${JSON.stringify(c.params['urls'])}` : ''}`);
  /** A request paused in a session (Fetch.requestPaused, as Chromium sends it). */
  const paused = (session: string, requestId: string, method = 'POST') => debug.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method, url: 'https://game.example/sync' }, resourceType: 'Fetch' }, session);
  const answer = (requestId: string) => sent.find((c) => c.params['requestId'] === requestId && c.method.startsWith('Fetch.'))?.method ?? 'held';
  return { contents, debug, sent, deps, notes, sessionOf, on, paused, answer, live };
}

const worker = (targetId: string, type: 'service_worker' | 'shared_worker', url: string, browserContextId = 'ctx'): Target => ({ targetId, type, url, browserContextId });

describe('The acted tab’s sites’ background workers (#608)', () => {
  it('which are taken: its sites’ service and shared workers in its context, a blob: one by its creator’s site, one with no site as its; never another site’s, another context’s, or Chord’s own', async () => {
    const t = yourTab({
      targets: [
        worker('sw', 'service_worker', 'https://game.example/sw.js'),
        worker('sub', 'shared_worker', 'https://www.game.example/sync.js'),
        worker('blob', 'shared_worker', 'blob:https://game.example/5d1c'),
        worker('data', 'shared_worker', 'data:text/javascript,0'),
        worker('other', 'service_worker', 'https://elsewhere.example/sw.js'),
        worker('ctx2', 'service_worker', 'https://game.example/sw.js', 'ctx2'),
        worker('ours', 'shared_worker', 'chord://shell/worker.js'),
      ],
    });
    expect((await watch.beginUserAction(t.contents, 'chat:1', t.deps)).begun).toBe('on');
    try {
      for (const id of ['sw', 'sub', 'blob', 'data']) expect(t.sessionOf(id), id).toBeDefined();
      for (const id of ['other', 'ctx2', 'ours']) expect(t.sessionOf(id), id).toBeUndefined();
      // A service worker: Fetch on, never stopped, never a frame's catches (S5).
      expect(t.on(t.sessionOf('sw'))).toEqual(['Fetch.enable']);
      // A shared worker: Network on and blocked for the action.
      expect(t.on(t.sessionOf('sub'))).toEqual(['Network.enable', 'Network.setBlockedURLs ["*"]']);
      expect(t.sent.some((c) => c.method === 'ServiceWorker.stopWorker' || c.method === 'ServiceWorker.stopAllWorkers')).toBe(false);
    } finally {
      endUserLease(t.contents);
    }
  });

  it('a service worker’s send is held and asked about as the tab’s during the action and its tail; after, it goes', async () => {
    vi.useFakeTimers();
    const asked: string[][] = [];
    let answer: (a: 'deny') => void = () => undefined;
    const t = yourTab({ targets: [worker('sw', 'service_worker', 'https://game.example/sw.js')] });
    const action = await watch.beginUserAction(t.contents, 'chat:1', { ...t.deps, ask: (sites: string[]) => (asked.push(sites), new Promise<'deny'>((done) => (answer = done))) });
    const sw = t.sessionOf('sw')!;
    t.paused(sw, 'r1');
    await vi.advanceTimersByTimeAsync(0);
    // Held, on a card naming the site.
    expect(t.answer('r1')).toBe('held');
    expect(asked).toEqual([['https://game.example']]);
    action.end();
    answer('deny');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answer('r1')).toBe('Fetch.failRequest');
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
    second.end();
    endUserLease(t.contents);
  });

  it('a stopped service worker of its sites is started, held, then primed (its leak taken), before the action; another site’s stopped one is left', async () => {
    const t = yourTab({
      scopes: { '1': 'https://game.example/', '2': 'https://elsewhere.example/' },
      stopped: [
        { registrationId: '1', scriptURL: 'https://game.example/sw.js', runningStatus: 'stopped', status: 'activated' },
        { registrationId: '2', scriptURL: 'https://elsewhere.example/sw.js', runningStatus: 'stopped', status: 'activated' },
      ],
    });
    expect((await watch.beginUserAction(t.contents, 'chat:1', t.deps)).begun).toBe('on');
    try {
      const starts = t.sent.filter((c) => c.method === 'ServiceWorker.startWorker').map((c) => c.params['scopeURL']);
      expect(starts).toEqual(['https://game.example/']);
      const sw = t.sessionOf('started-1')!;
      expect(t.on(sw)).toEqual(['Fetch.enable', 'Runtime.evaluate']);
      expect(String(t.sent.find((c) => c.method === 'Runtime.evaluate')!.params['expression'])).toContain('chord-prime.invalid');
    } finally {
      endUserLease(t.contents);
    }
  });

  it('one started during the lease: taken as found (never stopped), and the chat told what it sent before wasn’t asked about (S1)', async () => {
    const t = yourTab();
    expect((await watch.beginUserAction(t.contents, 'chat:1', t.deps)).begun).toBe('on');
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

  it('a worker of its sites that can’t be held, or a stopped one that can’t be known (no list in time): no action (fail closed); said in its own words', async () => {
    const refused = yourTab({ targets: [worker('sw', 'service_worker', 'https://game.example/sw.js')], failAttach: new Set(['sw']) });
    expect((await watch.beginUserAction(refused.contents, 'chat:1', refused.deps)).begun).toBe('workers');
    expect(watch.userTabCatching(refused.contents)).toBe(false);
    const { USER_TAB_REFUSALS } = await import('../../src/main/assistant/scope');
    expect(USER_TAB_REFUSALS.workers).toMatch(/a window or a background worker that Chord can’t watch.*Ask the user to do this step/);
    // No list in WORKER_LIST_MS: it waits that long, then goes on with what it knows (the lists come within ms).
    vi.useFakeTimers();
    const slow = yourTab({ noLists: true });
    const begun = watch.beginUserAction(slow.contents, 'chat:1', slow.deps);
    await vi.advanceTimersByTimeAsync(WORKER_LIST_MS + 10);
    expect((await begun).begun).toBe('on');
    endUserLease(slow.contents);
  });

  it('let go of in order: what’s held fails first, then the blocks cleared, Fetch off, detached; discovery off (S9); the page closing itself fails what’s held first (N1)', async () => {
    vi.useFakeTimers();
    const t = yourTab({ targets: [worker('sw', 'service_worker', 'https://game.example/sw.js'), worker('sh', 'shared_worker', 'https://game.example/sync.js')] });
    // Someone else's attachment (DevTools'), so the lease lets go of each session itself.
    (t.debug as unknown as { attach(): void }).attach();
    await watch.beginUserAction(t.contents, 'chat:1', { ...t.deps, ask: () => new Promise<'deny'>(() => undefined) });
    const sw = t.sessionOf('sw')!;
    const sh = t.sessionOf('sh')!;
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
    // Each detached (on the page's session, by its id) only after its own are off.
    const at = (method: string, session: string) => t.sent.findIndex((c) => c.method === method && c.session === session);
    const detachAt = (session: string) => t.sent.findIndex((c) => c.method === 'Target.detachFromTarget' && c.params['sessionId'] === session);
    expect(at('Fetch.disable', sw)).toBeGreaterThan(-1);
    expect(at('Fetch.disable', sw)).toBeLessThan(detachAt(sw));
    expect(t.sent.findLastIndex((c) => c.method === 'Network.setBlockedURLs' && c.session === sh)).toBeLessThan(detachAt(sh));
    expect(t.sent.filter((c) => c.method === 'Target.setDiscoverTargets').at(-1)?.params).toEqual({ discover: false });
    // Never the frames' path: no auto-attach, no catches in a worker's session.
    for (const s of [sw, sh]) expect(t.on(s).some((m) => /setAutoAttach|Page\.|WebAuthn|setBypassServiceWorker/.test(m))).toBe(false);
  });

  it('S6: each window of its group (another site’s) attached and held as the tab is: its sends held during the action, its frames and dedicated workers held as they start, its site’s workers taken; let go of at the end', async () => {
    vi.useFakeTimers();
    const t = yourTab({ targets: [worker('memsw', 'service_worker', 'https://code.example/sw.js'), { targetId: 'member-page', type: 'page', url: 'https://code.example/', browserContextId: 'ctx' }] });
    const frame = { origin: 'https://code.example', processId: 2, url: 'https://code.example/' };
    const member = { isDestroyed: () => false, getURL: () => frame.url, mainFrame: Object.assign(frame, { framesInSubtree: [frame] }) };
    devtoolsPages.set('member-page', member);
    setReachGroup((c) => (c === t.contents ? [member] : c === (member as unknown) ? [t.contents] : []) as WebContents[]);
    let answered: (a: 'deny') => void = () => undefined;
    const action = await watch.beginUserAction(t.contents, 'chat:1', { ...t.deps, ask: () => new Promise<'deny'>((done) => (answered = done)) });
    expect(action.begun).toBe('on');
    const page = t.sessionOf('member-page')!;
    expect(t.on(page)).toEqual(['Fetch.enable', 'Target.setAutoAttach']);
    // Its site's service worker: taken too (the first hop).
    expect(t.on(t.sessionOf('memsw'))).toEqual(['Fetch.enable']);
    // What its listener sends on during the action: held, carded.
    t.paused(page, 'kid');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answer('kid')).toBe('held');
    action.end();
    answered('deny');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answer('kid')).toBe('Fetch.failRequest');
    // A frame of the member's in another process, paused at its start: held, then run; never the tab's catches.
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'mf', targetInfo: { targetId: 'mf-t', type: 'iframe', url: 'https://ads.example/' }, waitingForDebugger: true }, page);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.on('mf')).toEqual(['Fetch.enable', 'Target.setAutoAttach', 'Runtime.runIfWaitingForDebugger']);
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'mw', targetInfo: { targetId: 'mw-t', type: 'worker', url: 'https://code.example/w.js' }, waitingForDebugger: true }, page);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.on('mw')).toEqual(['Runtime.runIfWaitingForDebugger']);
    endUserLease(t.contents);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.on(page).slice(-2)).toEqual(['Fetch.disable', 'Target.setAutoAttach']);
    expect(t.on('mf').at(-1)).toBe('Fetch.disable');
    expect(t.sent.some((c) => c.method === 'Target.detachFromTarget' && c.params['sessionId'] === page)).toBe(true);
  });

  it('S6: a window of its group that can’t be found or held: no action (fail closed)', async () => {
    const t = yourTab();
    const frame = { origin: 'https://code.example', processId: 2, url: 'https://code.example/' };
    const member = { isDestroyed: () => false, getURL: () => frame.url, mainFrame: Object.assign(frame, { framesInSubtree: [frame] }) };
    setReachGroup((c) => (c === t.contents ? [member] : []) as WebContents[]);
    expect((await watch.beginUserAction(t.contents, 'chat:1', t.deps)).begun).toBe('workers');
  });

  it('a card about a worker’s send says so (the tail’s card and the action’s step); the page’s own doesn’t', async () => {
    vi.useFakeTimers();
    const { heldStep } = await import('../../src/main/control/tool-call');
    const { watchSends } = await import('../../src/main/control/sends');
    const asked: (boolean | undefined)[] = [];
    const t = yourTab({ targets: [worker('sw', 'service_worker', 'https://game.example/sw.js')] });
    const action = await watch.beginUserAction(t.contents, 'chat:1', { ...t.deps, ask: (_s: string[], _w: unknown, _sig: AbortSignal, _g?: string, background?: boolean) => (asked.push(background), new Promise<'deny'>(() => undefined)) });
    // In the action: its watch says which were the worker's, and the step's card says so.
    const w = watchSends(t.contents, null)!;
    t.paused(t.sessionOf('sw')!, 'bg');
    await vi.advanceTimersByTimeAsync(0);
    expect(w.held()).toEqual([{ url: 'https://game.example/sync', why: null, background: true }]);
    expect(heldStep(w.held(), ['https://game.example'], null, 'https://game.example/table').background).toBe(true);
    // The page's own: not.
    t.debug.emit('message', {}, 'Fetch.requestPaused', { requestId: 'own', request: { method: 'POST', url: 'https://game.example/move' }, resourceType: 'XHR' });
    expect(heldStep(w.held(), ['https://game.example'], null, 'https://game.example/table').background).toBeUndefined();
    w.deny();
    w.end();
    // After the action: the tail's card is told.
    action.end();
    t.paused(t.sessionOf('sw')!, 'tail');
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual([true]);
    endUserLease(t.contents);
  });

  it('a frame of the tab gone to another site during the lease: that site’s workers taken too (S7)', async () => {
    const t = yourTab();
    expect((await watch.beginUserAction(t.contents, 'chat:1', t.deps)).begun).toBe('on');
    try {
      t.live.push(worker('newsw', 'service_worker', 'https://shop.example/sw.js'));
      // Not the tab's site yet: left.
      t.contents.emit('did-frame-navigate');
      await new Promise((r) => setTimeout(r, 0));
      expect(t.sessionOf('newsw')).toBeUndefined();
      const main = (t.contents as unknown as { mainFrame: { framesInSubtree: object[] } }).mainFrame;
      main.framesInSubtree.push({ origin: 'https://shop.example', processId: 3, url: 'https://shop.example/pay' });
      t.contents.emit('did-frame-navigate');
      await vi.waitFor(() => expect(t.on(t.sessionOf('newsw'))).toEqual(['Fetch.enable']));
    } finally {
      endUserLease(t.contents);
    }
  });
});
