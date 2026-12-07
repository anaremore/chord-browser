/**
 * #939: what a held page's close (control/leased-close.ts) stands on. The send hold (sends.ts): once the page is going,
 * every pause of its own fails first, whoever's it would have been, and its answers can be awaited. The lease
 * (user-watch.ts): pinned while the page goes, so nothing ends it (Fetch off, the debugger let go) before it's gone.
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
  it.each(ends)('%s: Fetch stays on and the lease stays until it’s unpinned', async (_name, end) => {
    const { watch, t } = await leased();
    const closing = watch.userTabClosing(t.contents)!;
    expect(closing).not.toBeNull();
    end(watch, t);
    await new Promise((done) => setTimeout(done, 0));
    expect(t.sent.some(([m]) => m === 'Fetch.disable')).toBe(false);
    expect(watch.userLeaseOwner(t.contents)).toBe('chat:1');
    closing.unpin();
    await new Promise((done) => setTimeout(done, 0));
    expect(watch.userLeaseOwner(t.contents)).toBeNull();
  });

  it('the control: unpinned, the same end ends it at once', async () => {
    const { watch, t } = await leased();
    watch.endUserLease(t.contents);
    expect(watch.userLeaseOwner(t.contents)).toBeNull();
  });

  it('a frame waiting for the debugger is never run once the page is going', async () => {
    const { watch, t } = await leased();
    watch.userTabClosing(t.contents);
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'late', waitingForDebugger: true, targetInfo: { type: 'iframe', targetId: 't-late' } });
    await new Promise((done) => setTimeout(done, 10));
    expect(t.sent.filter(([m, , s]) => m === 'Runtime.runIfWaitingForDebugger' && s === 'late')).toEqual([]);
  });
});
