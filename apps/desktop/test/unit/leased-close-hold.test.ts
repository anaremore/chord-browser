/**
 * #939: what a held page's close (control/leased-close.ts) stands on. The send hold (sends.ts): once the page is going,
 * every pause of its own fails first, whoever's it would have been, and its answers can be awaited. The lease
 * (user-watch.ts): pinned while the page goes, so nothing ends it (Fetch off, the debugger let go) before it's gone.
 * And #642: a frame's document response on the lease, held through an action and let go of as it ends.
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as UserWatch from '../../src/main/control/user-watch';

vi.mock('electron', () => ({}));

afterEach(() => vi.resetModules());

/** A tab with a debugger answering every command (`slow`: Fetch's answers wait to be let go), its commands logged. */
function tab(slow = false) {
  const debug = new EventEmitter();
  const sent: [string, object, string | undefined][] = [];
  const waiting: (() => void)[] = [];
  let attached = false;
  let n = 0;
  Object.assign(debug, {
    isAttached: () => attached,
    attach: () => void (attached = true),
    detach: () => void (attached = false),
    sendCommand: async (method: string, params: object, sessionId?: string) => {
      sent.push([method, params, sessionId]);
      if (slow && method.startsWith('Fetch.') && method !== 'Fetch.enable') await new Promise<void>((done) => waiting.push(done));
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: `s${++n}` };
      if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: 'the-page', type: 'page', browserContextId: 'ctx' } };
      if (method === 'Target.attachToTarget') return { sessionId: `p${++n}` };
      if (method === 'ServiceWorker.enable') queueMicrotask(() => void (debug.emit('message', {}, 'ServiceWorker.workerRegistrationUpdated', { registrations: [] }), debug.emit('message', {}, 'ServiceWorker.workerVersionUpdated', { versions: [] })));
      return {};
    },
  });
  const frame = { origin: 'https://game.example', processId: 1, url: 'https://game.example/' };
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, getURL: () => frame.url, mainFrame: Object.assign(frame, { framesInSubtree: [frame] }), debugger: debug });
  const pause = (requestId: string, sessionId?: string, url = 'https://game.example/send') =>
    debug.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method: 'POST', url, hasPostData: true }, resourceType: 'Fetch' }, sessionId);
  const answers = () => sent.filter(([m]) => m === 'Fetch.failRequest' || m === 'Fetch.continueRequest' || m === 'Fetch.fulfillRequest').map(([m, p, s]) => `${m.slice(6)} ${(p as { requestId: string }).requestId}${s ? ` @${s}` : ''}`);
  return { contents: contents as unknown as WebContents, debug, sent, pause, answers, letGo: () => waiting.splice(0).forEach((go) => go()), letGoFirst: () => waiting.shift()?.() };
}

const deps = { siteOf: (u: string) => new URL(u).origin, ask: async () => 'deny' as const, note: () => undefined, askDownload: async () => false, siteOfPage: (u: string) => new URL(u).hostname };

describe('the send hold as its page goes (#939)', () => {
  it('every pause of the page’s own fails first, even one that would be yours; one of another session’s goes on as ever', async () => {
    const sends = await import('../../src/main/control/sends');
    const t = tab();
    // Attached, as a lease's debugger is.
    (t.debug as unknown as { attach(): void }).attach();
    sends.holdSends(t.contents);
    sends.sendHoldDeps(t.contents, { ...deps, whose: () => 'user' });
    // The control: before it goes, yours goes.
    t.pause('a');
    expect(sends.sendsGoing(t.contents, (s) => s !== 'worker')).toBe(true);
    t.pause('b');
    t.pause('c', 'frame');
    t.pause('d', 'worker');
    await new Promise((done) => setTimeout(done, 0));
    expect(t.answers()).toEqual(['continueRequest a', 'failRequest b', 'failRequest c @frame', 'continueRequest none @frame', 'continueRequest d @worker']);
  });

  it('a window of the group going: only its pauses fail; the tab’s own go on as ever, and again once it’s gone', async () => {
    const sends = await import('../../src/main/control/sends');
    const t = tab();
    (t.debug as unknown as { attach(): void }).attach();
    sends.holdSends(t.contents);
    sends.sendHoldDeps(t.contents, { ...deps, whose: () => 'user' });
    const kid = (s: string | undefined) => s === 'kid' || s === 'kid-frame';
    expect(sends.sendsGoing(t.contents, kid, () => new Set(['kid', 'kid-frame']))).toBe(true);
    t.pause('a');
    t.pause('b', 'kid');
    t.pause('c', 'kid-frame');
    sends.sendsGone(t.contents, kid);
    t.pause('d', 'kid');
    await new Promise((done) => setTimeout(done, 0));
    expect(t.answers()).toEqual(['continueRequest a', 'failRequest b @kid', 'continueRequest none @kid', 'failRequest c @kid-frame', 'continueRequest none @kid-frame', 'continueRequest d @kid']);
  });

  it('a document’s response as it goes fails too (never let on with the agent’s policy)', async () => {
    const sends = await import('../../src/main/control/sends');
    const t = tab();
    (t.debug as unknown as { attach(): void }).attach();
    sends.holdSends(t.contents);
    sends.sendHoldDeps(t.contents, { ...deps, whose: () => 'user' });
    sends.sendsGoing(t.contents, () => true);
    t.debug.emit('message', {}, 'Fetch.requestPaused', { requestId: 'res', request: { method: 'GET', url: 'https://game.example/next' }, resourceType: 'Document', responseStatusCode: 200, responseHeaders: [] });
    await new Promise((done) => setTimeout(done, 0));
    expect(t.sent.some(([m]) => m === 'Fetch.continueResponse')).toBe(false);
    expect(t.sent.find(([m]) => m === 'Fetch.fulfillRequest')?.[1]).toMatchObject({ requestId: 'res', responseCode: 204 });
  });

  it('a document it loads gets the hold’s empty answer, never a failure', async () => {
    const sends = await import('../../src/main/control/sends');
    const t = tab();
    // Attached, as a lease's debugger is.
    (t.debug as unknown as { attach(): void }).attach();
    sends.holdSends(t.contents);
    sends.sendHoldDeps(t.contents, { ...deps, whose: () => 'user' });
    sends.sendsGoing(t.contents, () => true);
    t.debug.emit('message', {}, 'Fetch.requestPaused', { requestId: 'doc', request: { method: 'GET', url: 'https://game.example/next' }, resourceType: 'Document' });
    await new Promise((done) => setTimeout(done, 0));
    expect(t.sent.find(([m]) => m === 'Fetch.fulfillRequest')?.[1]).toEqual({ requestId: 'doc', responseCode: 204, responseHeaders: [] });
  });

  it('main’s own empty page for a frame: answered once, only as a plain GET of that document at that exact address', async () => {
    const sends = await import('../../src/main/control/sends');
    const t = tab();
    (t.debug as unknown as { attach(): void }).attach();
    sends.holdSends(t.contents);
    sends.sendHoldDeps(t.contents, { ...deps, whose: () => 'user' });
    sends.sendsGoing(t.contents, () => true);
    const url = 'https://other.example/f?chord-gone=abc';
    sends.sendsServe(t.contents, 'frame', url);
    const doc = (requestId: string, sessionId: string | undefined, how: { url?: string; method?: string; type?: string; body?: boolean } = {}) =>
      t.debug.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method: how.method ?? 'GET', url: how.url ?? url, hasPostData: how.body ?? false }, resourceType: how.type ?? 'Document' }, sessionId);
    // Each beside the one that's answered: another session, another address, a POST, a body, not a document.
    doc('other-session', 'elsewhere');
    doc('other-address', 'frame', { url: `${url}x` });
    doc('post', 'frame', { method: 'POST' });
    doc('body', 'frame', { body: true });
    doc('script', 'frame', { type: 'Script' });
    expect(sends.sendsServed(t.contents, 'frame')).toBe(false);
    doc('it', 'frame');
    // Once only.
    doc('again', 'frame');
    await new Promise((done) => setTimeout(done, 0));
    const fulfilled = t.sent.filter(([m]) => m === 'Fetch.fulfillRequest').map(([, p]) => p as { requestId: string; responseCode: number });
    expect(fulfilled.map((p) => `${p.requestId} ${p.responseCode}`)).toEqual(['other-session 204', 'other-address 204', 'post 204', 'body 204', 'it 200', 'again 204']);
    expect(t.answers().filter((a) => a.startsWith('failRequest'))).toEqual(['failRequest script @frame']);
    expect(sends.sendsServed(t.contents, 'frame')).toBe(true);
  });

  it('settled only once every answer is in and none came meanwhile', async () => {
    const sends = await import('../../src/main/control/sends');
    const t = tab(true);
    // Attached, as a lease's debugger is.
    (t.debug as unknown as { attach(): void }).attach();
    sends.holdSends(t.contents);
    sends.sendHoldDeps(t.contents, { ...deps, whose: () => 'user' });
    sends.sendsGoing(t.contents, () => true);
    t.pause('a');
    let done = false;
    const settled = sends.sendsSettled(t.contents, performance.now() + 5000).then((ok) => ((done = true), ok));
    await new Promise((r) => setTimeout(r, 10));
    // Another comes while the first is unanswered; the first answered.
    t.pause('b');
    t.letGoFirst();
    await new Promise((r) => setTimeout(r, 10));
    expect(done).toBe(false);
    t.letGo();
    expect(await settled).toBe(true);
  });

  it('not settled by the deadline: says so', async () => {
    const sends = await import('../../src/main/control/sends');
    const t = tab(true);
    // Attached, as a lease's debugger is.
    (t.debug as unknown as { attach(): void }).attach();
    sends.holdSends(t.contents);
    sends.sendHoldDeps(t.contents, { ...deps, whose: () => 'user' });
    sends.sendsGoing(t.contents, () => true);
    t.pause('a');
    expect(await sends.sendsSettled(t.contents, performance.now() + 20)).toBe(false);
  });

  it('quiet: a pause in the window starts it again', async () => {
    const sends = await import('../../src/main/control/sends');
    const t = tab();
    // Attached, as a lease's debugger is.
    (t.debug as unknown as { attach(): void }).attach();
    sends.holdSends(t.contents);
    sends.sendHoldDeps(t.contents, { ...deps, whose: () => 'user' });
    sends.sendsGoing(t.contents, () => true);
    const start = performance.now();
    const quiet = sends.sendsQuiet(t.contents, 40, start + 5000);
    setTimeout(() => t.pause('late'), 25);
    expect(await quiet).toBe(true);
    expect(performance.now() - start).toBeGreaterThanOrEqual(60);
  });
});

describe('the lease as its page goes (#939)', () => {
  async function leased() {
    const reach = await import('../../src/main/control/reach');
    const watch = await import('../../src/main/control/user-watch');
    // In no group (a begin with no group known refuses: reach.test).
    reach.setReachGroup(() => []);
    const t = tab();
    expect((await watch.beginUserAction(t.contents, 'chat:1', deps)).begun).toBe('on');
    return { watch, t };
  }

  it('held while an action is under way; not without a lease', async () => {
    const { watch, t } = await leased();
    expect(watch.userTabHeld(t.contents)).toBe(true);
    expect(watch.userTabHeld(tab().contents)).toBe(false);
  });

  // Each way a lease ends meanwhile: kept until the page is gone, then run.
  const ends: [string, (watch: typeof UserWatch, t: ReturnType<typeof tab>) => void][] = [
    ['your input', (watch, t) => watch.endUserLease(t.contents)],
    ['its chat ending (the assistant quitting)', (watch, t) => watch.endUserLease(t.contents, 'chat:1')],
    ['the debugger let go', (_watch, t) => void t.debug.emit('detach')],
    ['the renderer gone (the close’s own kill)', (_watch, t) => void (t.contents as unknown as EventEmitter).emit('render-process-gone', {}, { reason: 'killed' })],
  ];
  it.each(ends)('%s: the lease ends at once (the step stops, what it sends is yours); Fetch stays on until it’s unpinned', async (_name, end) => {
    const { watch, t } = await leased();
    const closing = watch.userTabClosing(t.contents)!;
    expect(closing).not.toBeNull();
    end(watch, t);
    // Long enough for a teardown that wasn't kept to have run (it takes a few ms here).
    await new Promise((done) => setTimeout(done, 50));
    expect(watch.userLeaseOwner(t.contents)).toBeNull();
    // Kept until the unpin: Fetch on, the debugger attached, the send hold still answering.
    expect(t.sent.some(([m]) => m === 'Fetch.disable')).toBe(false);
    expect((t.debug as unknown as { isAttached(): boolean }).isAttached()).toBe(true);
    t.pause('after');
    await new Promise((done) => setTimeout(done, 0));
    expect(t.answers().filter((a) => a.endsWith(' after'))).toHaveLength(1);
    closing.unpin();
    await vi.waitFor(() => expect(t.sent.some(([m]) => m === 'Fetch.disable') || !(t.debug as unknown as { isAttached(): boolean }).isAttached()).toBe(true), { timeout: 2000 });
  });

  it('no begin on a page that’s going; one on a tab pinned meanwhile waits until it’s unpinned', async () => {
    const { watch, t } = await leased();
    const closing = watch.userTabClosing(t.contents)!;
    expect((await watch.beginUserAction(t.contents, 'chat:1', deps)).begun).toBe('no');
    closing.unpin();
  });

  // A tab pinned by a window of its group closing: a begin waits; your input meanwhile cancels it, as it would any begin.
  it.each([
    ['your input meanwhile: nothing is pressed once it’s unpinned', (watch: typeof UserWatch, t: ReturnType<typeof tab>) => watch.endUserLease(t.contents), 'no'],
    ['its chat ending meanwhile: the same', (watch: typeof UserWatch, t: ReturnType<typeof tab>) => watch.endUserLease(t.contents, 'chat:1'), 'no'],
    ['its tab closed meanwhile (its own lease over, closing once the window is gone): refused as it’s unpinned', (watch: typeof UserWatch, t: ReturnType<typeof tab>) => watch.userTabClosingPlainly(t.contents), 'no'],
    ['its chat’s lease revoked meanwhile: the same', (watch: typeof UserWatch, t: ReturnType<typeof tab>) => watch.revokeUserLease(t.contents, 'chat:1'), 'no'],
    ['the control: nothing meanwhile, it goes on once unpinned', () => undefined, 'on'],
  ] as const)('a begin on a pinned tab: %s', async (_name, meanwhile, begun) => {
    const { watch, t } = await leased();
    const unpin = watch.userTabPinForTests(t.contents);
    let settled = false;
    const next = watch.beginUserAction(t.contents, 'chat:1', deps).finally(() => void (settled = true));
    await new Promise((done) => setTimeout(done, 10));
    expect(settled).toBe(false);
    meanwhile(watch, t);
    unpin();
    expect((await next).begun).toBe(begun);
  });

  it.each([
    ['revoked meanwhile: nothing is set up once it’s unpinned', true, 'no'],
    ['the control: not revoked, it’s set up', false, 'on'],
  ] as const)('a first begin on a pinned tab (no lease yet): %s', async (_name, revoke, begun) => {
    const reach = await import('../../src/main/control/reach');
    const watch = await import('../../src/main/control/user-watch');
    reach.setReachGroup(() => []);
    const t = tab();
    const unpin = watch.userTabPinForTests(t.contents);
    const next = watch.beginUserAction(t.contents, 'chat:1', deps);
    await new Promise((done) => setTimeout(done, 10));
    if (revoke) watch.revokeUserLease(t.contents, 'chat:1');
    unpin();
    expect((await next).begun).toBe(begun);
  });

  it('a tab closing plainly is acted in no more; still there after its close, it is again', async () => {
    const { watch, t } = await leased();
    const kept = watch.userTabClosingPlainly(t.contents);
    expect((await watch.beginUserAction(t.contents, 'chat:1', deps)).begun).toBe('no');
    kept();
    expect((await watch.beginUserAction(t.contents, 'chat:1', deps)).begun).toBe('on');
  });

  it('a begin waits out every pin, one after another (a window of its group, then another)', async () => {
    const { watch, t } = await leased();
    const first = watch.userTabPinForTests(t.contents);
    let settled = false;
    const next = watch.beginUserAction(t.contents, 'chat:1', deps).finally(() => void (settled = true));
    await new Promise((done) => setTimeout(done, 10));
    // The first let go of, and another pinned at once, before the waiting begin runs on: it still waits.
    first();
    const second = watch.userTabPinForTests(t.contents);
    await new Promise((done) => setTimeout(done, 10));
    expect(settled).toBe(false);
    second();
    expect((await next).begun).toBe('on');
  });

  it('the control: unpinned, the same end ends it at once', async () => {
    const { watch, t } = await leased();
    watch.endUserLease(t.contents);
    expect(watch.userLeaseOwner(t.contents)).toBeNull();
  });

  // A frame of it, and a worker of it, attaching as it goes, each waiting for the debugger: never run (it waits for good).
  it.each([
    ['a frame', 'iframe'],
    ['a dedicated worker', 'worker'],
  ])('%s waiting for the debugger is never run once the page is going', async (_name, type) => {
    const { watch, t } = await leased();
    watch.userTabClosing(t.contents);
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'late', waitingForDebugger: true, targetInfo: { type, targetId: 't-late', url: 'https://game.example/w.js' } });
    await new Promise((done) => setTimeout(done, 10));
    expect(t.sent.filter(([m, , s]) => m === 'Runtime.runIfWaitingForDebugger' && s === 'late')).toEqual([]);
  });

  it('a frame of it leaving as it goes doesn’t trip the tab (main’s close takes its frames); the control: it does', async () => {
    for (const going of [true, false]) {
      vi.resetModules();
      const { watch, t } = await leased();
      t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: 't-f1' } });
      await new Promise((done) => setTimeout(done, 10));
      const closing = going ? watch.userTabClosing(t.contents) : null;
      // It starts to go somewhere itself, then its session goes: a move Chord can't follow.
      t.debug.emit('message', {}, 'Page.frameStartedNavigating', { frameId: 't-f1', navigationType: 'differentDocument', loaderId: 'l1' }, 'f1');
      t.debug.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'f1', targetId: 't-f1' });
      await new Promise((done) => setTimeout(done, 10));
      const { tabTripped } = await import('../../src/main/control/frame-sends');
      expect(tabTripped(t.contents)).toBe(!going);
      closing?.unpin();
    }
  });

  it('a step under way as it goes is lost (no input of it lands), and isn’t joined again', async () => {
    const { watch, t } = await leased();
    expect(watch.userLeaseLost(t.contents)).toBe(false);
    watch.userTabClosing(t.contents);
    expect(watch.userLeaseLost(t.contents)).toBe(true);
    expect((await watch.beginUserAction(t.contents, 'chat:1', deps)).begun).toBe('no');
  });

  it('its frames stay on record when the debugger lets go as it goes (its close reads them); the control: cleared', async () => {
    for (const going of [true, false]) {
      vi.resetModules();
      const { watch, t } = await leased();
      t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: 't-f1' } });
      await new Promise((done) => setTimeout(done, 10));
      const closing = going ? watch.userTabClosing(t.contents) : null;
      const { frameSessionsOf } = await import('../../src/main/control/frame-sends');
      expect(frameSessionsOf(t.contents).sessions().map(([id]) => id)).toContain('f1');
      t.debug.emit('detach');
      expect(frameSessionsOf(t.contents).sessions().map(([id]) => id).includes('f1')).toBe(going);
      closing?.unpin();
    }
  });

  it('it isn’t said to have stayed for unsaved changes as it goes; the control: said', async () => {
    for (const going of [true, false]) {
      vi.resetModules();
      const note = vi.fn();
      const reach = await import('../../src/main/control/reach');
      const watch = await import('../../src/main/control/user-watch');
      reach.setReachGroup(() => []);
      const t = tab();
      expect((await watch.beginUserAction(t.contents, 'chat:1', { ...deps, note })).begun).toBe('on');
      const closing = going ? watch.userTabClosing(t.contents) : null;
      (t.contents as unknown as EventEmitter).emit('will-prevent-unload', { preventDefault: () => undefined });
      await new Promise((done) => setTimeout(done, 300));
      expect(note.mock.calls.some(([what]) => what === 'unload')).toBe(!going);
      closing?.unpin();
    }
  });

});

/**
 * #965: a window of an acted tab's group, closed by main through that tab's hold. The group is faked at its edge: the
 * tab's hold says the window is its member (WorkerHold.member), with the window's sessions as they are now.
 */
describe('a window of the group as it goes (#965)', () => {
  afterEach(() => vi.restoreAllMocks());

  async function group() {
    const reach = await import('../../src/main/control/reach');
    const watch = await import('../../src/main/control/user-watch');
    const { WorkerHold } = await import('../../src/main/control/workers');
    reach.setReachGroup(() => []);
    const t = tab();
    const begun = await watch.beginUserAction(t.contents, 'chat:1', deps);
    expect(begun.begun).toBe('on');
    const kid = tab();
    // Its sessions now: its own, and its frame's.
    const live = new Set(['kid', 'kid-frame']);
    vi.spyOn(WorkerHold.prototype, 'member').mockImplementation((page) => (page === kid.contents ? { session: 'kid', frames: { sessions: () => [] } as never, sessions: () => new Set(live) } : undefined));
    const closings = vi.spyOn(WorkerHold.prototype, 'memberClosing');
    return { watch, t, kid, live, closings, begun };
  }

  it('closed through the acted tab’s hold, its sessions its own even once its close drops them from the group', async () => {
    const { watch, t, kid, live } = await group();
    const closing = watch.userTabClosing(kid.contents)!;
    expect(closing.host).toBe(t.contents);
    expect(closing.pageSession('kid-frame')).toBe(true);
    // Its own close takes its frame out of the group: still its.
    live.delete('kid-frame');
    expect(closing.pageSession('kid-frame')).toBe(true);
    expect(closing.sessions?.().has('kid-frame')).toBe(true);
    // One of its that comes after its close began: its too.
    live.add('kid-late');
    expect(closing.pageSession('kid-late')).toBe(true);
    // The control: the acted tab's own, and another's, aren't.
    expect(closing.pageSession(undefined)).toBe(false);
    expect(closing.pageSession('other')).toBe(false);
    closing.unpin();
  });

  it('marked as closing on the tab’s hold (its waiting frames and workers stay paused), and unmarked once it’s gone', async () => {
    const { watch, kid, closings } = await group();
    const closing = watch.userTabClosing(kid.contents)!;
    expect(closings.mock.calls.map(([page, going]) => [page === kid.contents, going])).toEqual([[true, true]]);
    closing.unpin();
    expect(closings.mock.calls.map(([page, going]) => [page === kid.contents, going])).toEqual([
      [true, true],
      [true, false],
    ]);
  });

  it('acted in no more while it goes; the control: once it’s gone from main’s hands, it may be', async () => {
    const { watch, kid } = await group();
    const closing = watch.userTabClosing(kid.contents)!;
    expect((await watch.beginUserAction(kid.contents, 'chat:1', deps)).begun).toBe('no');
    closing.unpin();
    expect((await watch.beginUserAction(kid.contents, 'chat:1', deps)).begun).toBe('on');
  });

  it('a begin under way as it starts going: no action handed out either', async () => {
    const { watch, kid } = await group();
    const under = watch.beginUserAction(kid.contents, 'chat:2', deps);
    const closing = watch.userTabClosing(kid.contents)!;
    expect((await under).begun).toBe('no');
    closing.unpin();
  });

  it('one that starts going as the begin last tops up its group: no action handed out either', async () => {
    const { watch, kid } = await group();
    const { WorkerHold } = await import('../../src/main/control/workers');
    let closing: ReturnType<typeof watch.userTabClosing> = null;
    let once = true;
    vi.spyOn(WorkerHold.prototype, 'unheld').mockImplementation(() => once);
    vi.spyOn(WorkerHold.prototype, 'topUp').mockImplementation(async () => {
      once = false;
      closing = watch.userTabClosing(kid.contents);
      return true;
    });
    expect((await watch.beginUserAction(kid.contents, 'chat:2', deps)).begun).toBe('no');
    expect(closing).not.toBeNull();
    closing!.unpin();
  });

  it.each([
    ['its own lease idle: the acted tab’s hold holds it', true],
    ['the control: its own lease acting: its own holds it', false],
  ] as const)('a window with a lease of its own: %s', async (_name, idle) => {
    const { watch, t, kid } = await group();
    const own = await watch.beginUserAction(kid.contents, 'chat:2', deps);
    expect(own.begun).toBe('on');
    if (idle) {
      own.end();
      // Past its tail: nothing of its own held now.
      const later = Date.now() + 60_000;
      vi.spyOn(Date, 'now').mockReturnValue(later);
    }
    const closing = watch.userTabClosing(kid.contents)!;
    expect(closing.host).toBe(idle ? t.contents : kid.contents);
    closing.unpin();
  });
});

describe('a frame’s document response on the lease (#642)', () => {
  /** A lease with one frame of another process (f1), each answer to a frame's response by its request id. */
  async function framed() {
    const reach = await import('../../src/main/control/reach');
    const watch = await import('../../src/main/control/user-watch');
    const { tabTripped } = await import('../../src/main/control/frame-sends');
    const { agentActed, TAIL_MS } = await import('../../src/main/control/frame-response-hold');
    reach.setReachGroup(() => []);
    const t = tab();
    const action = await watch.beginUserAction(t.contents, 'chat:1', deps);
    expect(action.begun).toBe('on');
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: 't-f1' } });
    await new Promise((done) => setTimeout(done, 10));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    const response = (requestId: string, status = 200, sessionId = 'f1') =>
      t.debug.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method: 'GET', url: 'https://other.example/next' }, resourceType: 'Document', responseStatusCode: status, responseHeaders: [] }, sessionId);
    const answer = (requestId: string) => t.sent.filter(([m, p]) => m.startsWith('Fetch.') && (p as { requestId?: string }).requestId === requestId).map(([m, p, s]) => [m, p, s]);
    return { watch, t, action, response, answer, acted: () => agentActed(t.contents), tail: TAIL_MS, tabTripped };
  }
  afterEach(() => vi.useRealTimers());

  it('pauses a frame’s document response, never the page’s own top’s', async () => {
    const { t, action } = await framed();
    const patterns = (session: string | undefined) => t.sent.filter(([m, , s]) => m === 'Fetch.enable' && s === session).map(([, p]) => p);
    expect(patterns(undefined)).toEqual([{ patterns: [{ urlPattern: '*', requestStage: 'Request' }] }]);
    expect(patterns('f1')).toEqual([{ patterns: [{ urlPattern: '*', requestStage: 'Request' }, { resourceType: 'Document', requestStage: 'Response' }] }]);
    action.end();
  });

  it('held through the input’s tail, and once the step’s done through its end’s, then let go as it came (its own headers)', async () => {
    const { action, response, answer, acted, tail } = await framed();
    acted();
    response('r1');
    vi.advanceTimersByTime(tail - 1);
    expect(answer('r1')).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(answer('r1')).toEqual([['Fetch.continueResponse', { requestId: 'r1' }, 'f1']]);
    // The step's end: what's held from then is the end's tail, as what the page sends is (sendsUntil).
    action.end();
    response('r2');
    vi.advanceTimersByTime(tail - 1);
    expect(answer('r2')).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(answer('r2')).toEqual([['Fetch.continueResponse', { requestId: 'r2' }, 'f1']]);
  });

  it('a lone step refused before it acted still holds through sendsUntil so a detach after release never trips the tab', async () => {
    const { t, action, response, answer, tail, tabTripped } = await framed();
    response('r1');
    action.end();
    vi.advanceTimersByTime(tail - 1);
    expect(answer('r1')).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(answer('r1')).toEqual([['Fetch.continueResponse', { requestId: 'r1' }, 'f1']]);
    t.debug.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'f1', targetId: 't-f1' });
    expect(tabTripped(t.contents)).toBe(false);
  });

  it('overlapping steps: an acted step ending while another stays open gets its own end tail, and a later refused step holds through sendsUntil', async () => {
    const { watch, t, action, response, answer, acted, tail, tabTripped } = await framed();
    const { CAP_MS } = await import('../../src/main/control/frame-response-hold');
    acted();
    vi.advanceTimersByTime(200);
    // Joined action B begins after A's input and never acts; A ends near B's cap so A's end tail outlasts B's cap.
    const second = await watch.beginUserAction(t.contents, 'chat:1', deps);
    expect(second.begun).toBe('on');
    vi.advanceTimersByTime(CAP_MS - 500);
    action.end();
    response('r-acted-tail');
    vi.advanceTimersByTime(600);
    // Past B's CAP_MS, still inside A's end + TAIL_MS.
    expect(answer('r-acted-tail')).toEqual([]);
    vi.advanceTimersByTime(tail - 600);
    expect(answer('r-acted-tail')).toEqual([['Fetch.continueResponse', { requestId: 'r-acted-tail' }, 'f1']]);

    // Now B ends without acting: sendsUntil starts at B's end and holds r1 through TAIL_MS.
    second.end();
    response('r1');
    vi.advanceTimersByTime(tail - 1);
    expect(answer('r1')).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(answer('r1')).toEqual([['Fetch.continueResponse', { requestId: 'r1' }, 'f1']]);
    // Chromium detaches the frame session 1 ms after continueResponse: outside sendsUntil, so the tab isn't tripped.
    t.debug.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'f1', targetId: 't-f1' });
    expect(tabTripped(t.contents)).toBe(false);
  });

  it.each([
    ['your input: the tab’s yours, so it goes on', (w: typeof UserWatch, t: ReturnType<typeof tab>) => w.endUserLease(t.contents), 'Fetch.continueResponse'],
    ['the chat revoked (a drain): it fails as an abort', (w: typeof UserWatch, t: ReturnType<typeof tab>) => w.revokeUserLease(t.contents, 'chat:1'), 'Fetch.failRequest'],
    ['Stop (its chat’s end): it fails as an abort', (w: typeof UserWatch, t: ReturnType<typeof tab>) => w.endUserLease(t.contents, 'chat:1'), 'Fetch.failRequest'],
  ])('%s', async (_name, end, method) => {
    const { watch, t, action, response, answer, acted } = await framed();
    acted();
    response('r1');
    end(watch, t);
    expect(answer('r1')).toEqual([[method, method === 'Fetch.failRequest' ? { requestId: 'r1', errorReason: 'Aborted' } : { requestId: 'r1' }, 'f1']]);
    action.end();
  });

  it('a frame response arriving after revokeUserLease (during the drain) fails immediately as an abort', async () => {
    const { watch, t, action, response, answer, acted } = await framed();
    acted();
    watch.revokeUserLease(t.contents, 'chat:1');
    response('r-drain');
    expect(answer('r-drain')).toEqual([['Fetch.failRequest', { requestId: 'r-drain', errorReason: 'Aborted' }, 'f1']]);
    action.end();
  });

  it('closing a group member window (#939 sendsGoing) fails that member’s held frame response as an abort and leaves the tab’s own held', async () => {
    const { watch, action, response, answer, acted } = await framed();
    const { sendsGoing } = await import('../../src/main/control/sends');
    const { WorkerHold } = await import('../../src/main/control/workers');
    const kid = tab();
    vi.spyOn(WorkerHold.prototype, 'member').mockImplementation((page) => (page === kid.contents ? { session: 'kid', frames: { sessions: () => ['kid-f1'] } as never, sessions: () => new Set(['kid', 'kid-f1']) } : undefined));
    acted();
    response('r-tab', 200, 'f1');
    response('r-kid', 200, 'kid-f1');
    const closing = watch.userTabClosing(kid.contents)!;
    sendsGoing(closing.host, closing.pageSession, closing.sessions);
    expect(answer('r-kid')).toEqual([['Fetch.failRequest', { requestId: 'r-kid', errorReason: 'Aborted' }, 'kid-f1']]);
    expect(answer('r-tab')).toEqual([]);
    closing.unpin();
    action.end();
    vi.restoreAllMocks();
  });

  it('its session gone: what it held is no one’s to answer', async () => {
    const { t, action, response, answer, acted, tail } = await framed();
    acted();
    response('r1');
    t.debug.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'f1', targetId: 't-f1' });
    vi.advanceTimersByTime(tail * 2);
    expect(answer('r1')).toEqual([]);
    action.end();
  });
});
