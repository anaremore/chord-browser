/**
 * #959: an agent's tab is closed by main as a held tab of yours is (control/leased-close.ts), on its own debugger and
 * send hold (agents/pickers.ts' agentTabClosing). While it goes, nothing is acted on there (the gate every agent tool and
 * deep.ts pass first: pickersLost, then one retry), it isn't armed again, a frame that starts stays paused, and a frame
 * leaving is main's doing, not a trip. What decides is whether its page's sends are held (Fetch on, on this attachment), not
 * whether it can be acted in now: a tab being armed again closes the same way. One whose sends aren't held closes as any page.
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getAppMetrics: () => [] }, webContents: { getAllWebContents: () => [] }, webFrameMain: { fromId: () => null } }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

/** What the debugger does with a command, in place of answering it at once (undefined: as ever). */
type Answer = (method: string, params: Record<string, unknown> | undefined, sessionId: string | undefined) => Promise<unknown> | undefined;
type Tab = EventEmitter & { debugger: EventEmitter & { sent: [string, string | undefined][]; attached: boolean; answer: Answer } } & Record<string, unknown>;

/** An agent's tab whose debugger answers every command, armed by holdFilePickers. */
async function heldTab(armed = true) {
  const pickers = await import('../../src/main/agents/pickers');
  const debug = Object.assign(new EventEmitter(), {
    sent: [] as [string, string | undefined][],
    attached: false,
    answer: (() => undefined) as Answer,
    isAttached: () => debug.attached,
    attach: () => void (debug.attached = true),
    detach: () => void (debug.attached = false),
    sendCommand: async (method: string, params?: Record<string, unknown>, sessionId?: string) => {
      debug.sent.push([method, sessionId]);
      const own = debug.answer(method, params, sessionId);
      if (own) return own;
      if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: 'top' } };
      if (method === 'Runtime.evaluate') return { result: { value: true } };
      return {};
    },
  });
  let destroyed = false;
  const tab = Object.assign(new EventEmitter(), {
    debugger: debug,
    isDestroyed: () => destroyed,
    destroy: () => void (destroyed = true),
    getURL: () => 'https://a.example/',
    isLoading: () => false,
    id: 1,
  }) as unknown as Tab;
  await pickers.holdFilePickers(tab as unknown as WebContents, () => undefined);
  if (armed) await vi.waitFor(() => expect(pickers.pickersLost(tab)).toBe(false));
  return { pickers, tab, debug };
}

const attach = (tab: Tab, sessionId: string, type: string) => tab.debugger.emit('message', {}, 'Target.attachedToTarget', { sessionId, targetInfo: { type, targetId: `t-${sessionId}` }, waitingForDebugger: true });

describe('an agent’s tab, closed by main (#959)', () => {
  it('its hold on: closed on its own debugger, its frames the hold’s, every session the page’s own', async () => {
    const { pickers, tab } = await heldTab();
    attach(tab, 'frame-1', 'iframe');
    attach(tab, 'worker-1', 'worker');
    expect(pickers.agentTabHeld(tab as unknown as WebContents)).toBe(true);
    const closing = pickers.agentTabClosing(tab as unknown as WebContents)!;
    expect(closing.host).toBe(tab);
    expect(closing.top).toBeUndefined();
    expect(closing.frames().map(([session]) => session)).toEqual(['frame-1']);
    expect([undefined, 'frame-1', 'worker-1'].map((s) => closing.pageSession(s))).toEqual([true, true, true]);
    closing.unpin();
  });

  it('acted in no more while it goes: the gate every tool passes refuses, and no retry arms it; once it’s over, armed again', async () => {
    const { pickers, tab } = await heldTab();
    const closing = pickers.agentTabClosing(tab as unknown as WebContents)!;
    tab.debugger.sent.length = 0;
    expect(pickers.pickersLost(tab)).toBe(true);
    expect(await pickers.retryPickers(tab)).toBe(false);
    expect(tab.debugger.sent).toEqual([]);
    // An action's own session there: none (nothing pressed or typed).
    const { openDeep } = await import('../../src/main/control/deep');
    expect(await openDeep(tab as unknown as WebContents, 'agent', 'token', 1)).toBeNull();
    expect(tab.debugger.sent.some(([m]) => m === 'Runtime.evaluate' || m.startsWith('DOM.') || m.startsWith('Input.'))).toBe(false);
    // Its close didn't end it: a tab as any other again.
    closing.unpin();
    await vi.waitFor(() => expect(pickers.pickersLost(tab)).toBe(false));
  });

  it.each([true, false])('as it goes (%s; the control, not going: each as ever): a frame or worker that starts stays paused, a frame leaving on its way is no trip, and a detach arms nothing', async (going) => {
    const { pickers, tab, debug } = await heldTab();
    const { tabTripped } = await import('../../src/main/control/frame-sends');
    const closing = going ? pickers.agentTabClosing(tab as unknown as WebContents) : null;
    debug.sent.length = 0;
    attach(tab, 'frame-2', 'iframe');
    attach(tab, 'worker-2', 'worker');
    attach(tab, 'other-1', 'service_worker');
    await vi.waitFor(() => expect(debug.sent.filter(([m]) => m === 'Network.setBypassServiceWorker').length).toBeGreaterThan(1));
    await new Promise((done) => setTimeout(done, 20));
    const ran = debug.sent.filter(([m]) => m === 'Runtime.runIfWaitingForDebugger').map(([, s]) => s);
    expect(ran.sort()).toEqual(going ? [] : ['frame-2', 'other-1', 'worker-2']);
    // Its frame on its own way, then gone: a trip, were it not main's doing.
    tab.debugger.emit('message', {}, 'Page.frameStartedNavigating', { frameId: 't-frame-2', navigationType: 'differentDocument' }, 'frame-2');
    tab.debugger.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'frame-2' });
    expect(tabTripped(tab)).toBe(!going);
    attach(tab, 'frame-3', 'iframe');
    debug.sent.length = 0;
    tab.debugger.emit('detach', {}, 'target closed');
    await new Promise((done) => setTimeout(done, 400));
    expect(debug.sent.some(([m]) => m === 'Target.setAutoAttach')).toBe(!going);
    // Its sessions went with the attachment, going or not.
    if (going) expect(closing!.frames()).toEqual([]);
    if (going) expect(pickers.frameSessionsOf(tab)).toEqual([]);
    closing?.unpin();
  });

  it('its hold not on (lost, or never armed): none; it closes as any page', async () => {
    const { pickers, tab, debug } = await heldTab();
    debug.attached = false;
    expect(pickers.agentTabHeld(tab as unknown as WebContents)).toBe(false);
    expect(pickers.agentTabClosing(tab as unknown as WebContents)).toBeNull();
    const other = Object.assign(new EventEmitter(), { debugger: { isAttached: () => true }, isDestroyed: () => false });
    expect(pickers.agentTabClosing(other as unknown as WebContents)).toBeNull();
  });

  /** Its debugger let go of, then armed again with a frame it finds there whose own hold fails: the tab's stays off. */
  async function armedAgainLost() {
    const held = await heldTab();
    const { tab, debug, pickers } = held;
    debug.answer = (method, _params, session) => {
      if (method === 'Target.setAutoAttach' && !session) attach(tab, 'running', 'iframe');
      return method === 'Page.setInterceptFileChooserDialog' && session === 'running' ? Promise.reject(new Error('no')) : undefined;
    };
    debug.attached = false;
    debug.emit('detach', {}, 'target closed');
    expect(pickers.agentTabHeld(tab as unknown as WebContents)).toBe(false);
    debug.sent.length = 0;
    void pickers.retryPickers(tab);
    await vi.waitFor(() => expect(debug.sent.filter(([m, s]) => m === 'Page.setInterceptFileChooserDialog' && s === 'running').length).toBe(2));
    await new Promise((done) => setTimeout(done, 10));
    return held;
  }

  it('acting off there (a frame’s hold failed as it was armed again), its page’s sends held all the same: closed by main', async () => {
    const { pickers, tab } = await armedAgainLost();
    expect(pickers.pickersLost(tab)).toBe(true);
    expect(pickers.agentTabHeld(tab as unknown as WebContents)).toBe(true);
    const closing = pickers.agentTabClosing(tab as unknown as WebContents);
    expect(closing).not.toBeNull();
    closing!.unpin();
  });

  it('its Fetch only on this attachment: an answer from before a detach says nothing of the next', async () => {
    const { pickers, tab, debug } = await heldTab();
    const { sendsOn } = await import('../../src/main/control/sends');
    let late = () => undefined as void;
    debug.answer = (method) => (method === 'Fetch.enable' ? new Promise((done) => (late = () => done({}))) : undefined);
    const asked = sendsOn(tab as unknown as WebContents);
    debug.attached = false;
    debug.emit('detach', {}, 'target closed');
    debug.attached = true;
    late();
    await asked;
    expect(pickers.agentTabHeld(tab as unknown as WebContents)).toBe(false);
  });

  it('a tab of yours, its sends held for the assistant: never an agent’s', async () => {
    const { pickers, tab } = await heldTab();
    const sends = await import('../../src/main/control/sends');
    const yours = Object.assign(new EventEmitter(), { debugger: Object.assign(new EventEmitter(), { isAttached: () => true, sendCommand: async () => ({}) }), isDestroyed: () => false }) as unknown as WebContents;
    sends.holdSends(yours, true);
    await sends.sendsOn(yours);
    expect([sends.sendsAreOn(yours), pickers.agentTabHeld(yours), pickers.agentTabClosing(yours)]).toEqual([true, false, null]);
    expect(pickers.agentTabHeld(tab as unknown as WebContents)).toBe(true);
  });

  it.each([true, false])('a frame still being armed: its Fetch put on as the close asks, and said if it can’t be (it answers: %s)', async (answers) => {
    const { pickers, tab, debug } = await heldTab();
    // Its arming waits on its first command: its Fetch isn't on yet.
    debug.answer = (method, _params, session) => {
      if (session !== 'arming') return undefined;
      if (method === 'Target.setAutoAttach') return new Promise(() => undefined);
      return method === 'Fetch.enable' && !answers ? Promise.reject(new Error('no')) : undefined;
    };
    attach(tab, 'arming', 'iframe');
    attach(tab, 'armed', 'iframe');
    await vi.waitFor(() => expect(debug.sent).toContainEqual(['Runtime.runIfWaitingForDebugger', 'armed']));
    const closing = pickers.agentTabClosing(tab as unknown as WebContents)!;
    debug.sent.length = 0;
    expect(await closing.held!('armed')).toBe(true);
    expect(debug.sent).toEqual([]);
    expect(await closing.held!('arming')).toBe(answers);
    expect(debug.sent).toEqual([['Fetch.enable', 'arming']]);
    closing.unpin();
  });

  it('an arming that ends as it goes doesn’t open it to acting', async () => {
    const { pickers, tab, debug } = await heldTab(false);
    let topKnown = () => undefined as void;
    debug.answer = (method) => (method === 'Target.getTargetInfo' ? new Promise((done) => (topKnown = () => done({ targetInfo: { targetId: 'top' } }))) : undefined);
    await vi.waitFor(() => expect(debug.sent.some(([m]) => m === 'Target.getTargetInfo')).toBe(true));
    const closing = pickers.agentTabClosing(tab as unknown as WebContents)!;
    topKnown();
    await new Promise((done) => setTimeout(done, 10));
    expect(pickers.pickersLost(tab)).toBe(true);
    debug.answer = () => undefined;
    closing.unpin();
    await vi.waitFor(() => expect(pickers.pickersLost(tab)).toBe(false));
  });

  it.each(['stays', 'detaches'])('its close over with its page still there: what started meanwhile runs then, but not what left (its debugger %s)', async (how) => {
    const { pickers, tab, debug } = await heldTab();
    const closing = pickers.agentTabClosing(tab as unknown as WebContents)!;
    attach(tab, 'frame-1', 'iframe');
    attach(tab, 'frame-gone', 'iframe');
    attach(tab, 'worker-1', 'worker');
    attach(tab, 'other-1', 'service_worker');
    await new Promise((done) => setTimeout(done, 20));
    const { sendsAreOn } = await import('../../src/main/control/sends');
    const on = () => ['frame-1', 'frame-gone'].map((s) => sendsAreOn(tab as unknown as WebContents, s));
    expect(on()).toEqual([true, true]);
    // Each secured, only waiting: nothing there refuses acting for good.
    expect(pickers.pickersUnsecured(tab)).toBe(false);
    tab.debugger.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'frame-gone' });
    expect(on()).toEqual([true, false]);
    if (how === 'detaches') debug.emit('detach', {}, 'target closed');
    const ran = () => debug.sent.filter(([m]) => m === 'Runtime.runIfWaitingForDebugger').map(([, s]) => s);
    expect(ran()).toEqual([]);
    closing.unpin();
    expect(ran().sort()).toEqual(how === 'stays' ? ['frame-1', 'other-1', 'worker-1'] : []);
  });

  it.each(['on', 'off for acting (armed again, a frame’s hold failed)', 'off (its debugger let go of)'])('the real hold and the real close together, its hold %s', async (how) => {
    const { tab, debug } = how.startsWith('off for') ? await armedAgainLost() : await heldTab();
    const { closeLeasedPage, leasedClosesForTests } = await import('../../src/main/control/leased-close');
    if (how === 'on') attach(tab, 'running', 'iframe');
    await new Promise((done) => setTimeout(done, 10));
    if (how.endsWith('let go of)')) {
      debug.attached = false;
      debug.emit('detach', {}, 'target closed');
    }
    const frame = { processId: 1, osProcessId: 0, origin: 'https://a.example', url: 'https://a.example/' };
    const failed: unknown[] = [];
    let closed = 0;
    let pauses = 0;
    const pause = (session: string | undefined, url: string, type: string, verb: string) =>
      debug.emit('message', {}, 'Fetch.requestPaused', { requestId: `r${++pauses}`, request: { method: verb, url, hasPostData: verb === 'POST' }, resourceType: type }, session);
    Object.assign(tab, { stop: () => undefined, session: { serviceWorkers: { getAllRunning: () => ({}) } }, mainFrame: { ...frame, framesInSubtree: [frame] } });
    Object.assign(tab, { close: () => (closed++, (tab.destroy as () => void)(), tab.emit('destroyed')) });
    debug.answer = (method, params, session) => {
      if (method === 'Page.getFrameTree') return Promise.resolve({ frameTree: { frame: { url: session ? 'https://b.example/f' : 'https://a.example/', securityOrigin: session ? 'https://b.example' : 'https://a.example' } } });
      if (method === 'Target.getTargets') return Promise.resolve({ targetInfos: [] });
      if (method === 'Fetch.failRequest') failed.push(session ?? 'top');
      if (method !== 'Page.navigate') return undefined;
      // As a page does: its new document asked for, then the old one's unload sends, and it commits.
      const url = String(params?.url);
      setTimeout(() => {
        if (session) pause(session, url, 'Document', 'GET');
        pause(session, 'https://send.example/bye', 'Ping', 'POST');
        debug.emit('message', {}, 'Page.frameNavigated', { frame: { url } }, session);
      }, 1);
      return Promise.resolve({});
    };
    debug.sent.length = 0;
    await closeLeasedPage(tab as unknown as WebContents);
    expect(closed).toBe(1);
    const held = !how.endsWith('let go of)');
    expect(leasedClosesForTests()).toEqual(held ? [{ graceful: true, killed: 0 }] : []);
    expect(debug.sent.filter(([m]) => m === 'Page.navigate').map(([, s]) => s)).toEqual(held ? ['running', undefined] : []);
    expect(failed).toEqual(held ? ['running', 'top'] : []);
  });

  /** What the real close needs of the tab, and a page that sends as each of its documents goes; what got out, and what was navigated. */
  function closable(tab: Tab, debug: Tab['debugger'], own: Answer) {
    const frame = { processId: 1, osProcessId: 0, origin: 'https://a.example', url: 'https://a.example/' };
    Object.assign(tab, { stop: () => undefined, session: { serviceWorkers: { getAllRunning: () => ({}) } }, mainFrame: { ...frame, framesInSubtree: [frame] } });
    Object.assign(tab, { close: () => ((tab.destroy as () => void)(), tab.emit('destroyed')) });
    const navigated: (string | undefined)[] = [];
    debug.answer = (method, params, session) => {
      const first = own(method, params, session);
      if (first) return first;
      if (method === 'Page.getFrameTree') return Promise.resolve({ frameTree: { frame: { url: `https://${session ?? 'a'}.example/`, securityOrigin: `https://${session ?? 'a'}.example` } } });
      if (method === 'Target.getTargets') return Promise.resolve({ targetInfos: [] });
      if (method !== 'Page.navigate') return undefined;
      navigated.push(session);
      const url = String(params?.url);
      setTimeout(() => {
        if (session) debug.emit('message', {}, 'Fetch.requestPaused', { requestId: `d-${session}`, request: { method: 'GET', url }, resourceType: 'Document' }, session);
        debug.emit('message', {}, 'Page.frameNavigated', { frame: { url } }, session);
      }, 1);
      return Promise.resolve({});
    };
    return navigated;
  }

  it.each([false, true])('a frame found running under one being armed, once its close began: nothing is sent away, and it isn’t called graceful (the control, one held at its start: %s)', async (paused) => {
    const { tab, debug } = await heldTab();
    let nestedCame = false;
    let armed = () => undefined as void;
    const navigated = closable(tab, debug, (method, _params, session) => {
      // The frame's own auto-attach answers only as its Fetch does, its nested frame said just before (as Chromium's order is).
      if (session === 'outer' && method === 'Target.setAutoAttach') return new Promise((done) => (armed = () => done({})));
      if (session === 'outer' && method === 'Fetch.enable' && !nestedCame) {
        nestedCame = true;
        tab.debugger.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'nested', targetInfo: { type: 'iframe', targetId: 't-nested' }, waitingForDebugger: paused }, 'outer');
        armed();
      }
      return undefined;
    });
    attach(tab, 'outer', 'iframe');
    const { closeLeasedPage, leasedClosesForTests } = await import('../../src/main/control/leased-close');
    await closeLeasedPage(tab as unknown as WebContents);
    expect(nestedCame).toBe(true);
    expect(navigated).toEqual(paused ? ['outer', undefined] : []);
    expect(leasedClosesForTests()).toEqual([{ graceful: paused, killed: 0 }]);
  });

  it('a frame whose Fetch answers only once the close’s time is up: never sent away', async () => {
    const { tab, debug } = await heldTab();
    let late: (() => void) | undefined;
    const navigated = closable(tab, debug, (method, _params, session) => {
      if (session !== 'slow') return undefined;
      if (method === 'Target.setAutoAttach') return new Promise(() => undefined);
      return method === 'Fetch.enable' ? new Promise((done) => (late = () => done({}))) : undefined;
    });
    attach(tab, 'slow', 'iframe');
    const { closeLeasedPage, leasedClosesForTests } = await import('../../src/main/control/leased-close');
    await closeLeasedPage(tab as unknown as WebContents, 60);
    // Asked, and answered only now, its close over: what waited on it goes on, and sends nothing away.
    expect(late).toBeDefined();
    late!();
    await new Promise((done) => setTimeout(done, 0));
    expect(navigated).toEqual([]);
    expect(leasedClosesForTests()).toEqual([{ graceful: false, killed: 0 }]);
  });

  it('a frame whose Fetch can’t be put on: nothing is sent away', async () => {
    const { tab, debug } = await heldTab();
    const navigated = closable(tab, debug, (method, _params, session) => (session === 'bad' && method === 'Fetch.enable' ? Promise.reject(new Error('no')) : undefined));
    attach(tab, 'bad', 'iframe');
    const { closeLeasedPage, leasedClosesForTests } = await import('../../src/main/control/leased-close');
    await closeLeasedPage(tab as unknown as WebContents);
    expect(navigated).toEqual([]);
    expect(leasedClosesForTests()).toEqual([{ graceful: false, killed: 0 }]);
  });

  it('its debugger let go of while a send of its is held: the card comes down', async () => {
    const { tab, debug } = await heldTab();
    const sends = await import('../../src/main/control/sends');
    let card: AbortSignal | undefined;
    sends.sendHoldDeps(tab as unknown as WebContents, { siteOf: (u: string) => new URL(u).origin, whose: () => 'agent', ask: (_s: unknown, _w: unknown, signal: AbortSignal) => ((card = signal), new Promise(() => undefined)), note: () => undefined } as never);
    debug.emit('message', {}, 'Fetch.requestPaused', { requestId: 'r', request: { method: 'POST', url: 'https://a.example/send', hasPostData: true }, resourceType: 'Fetch' });
    await vi.waitFor(() => expect(card).toBeDefined());
    expect(card!.aborted).toBe(false);
    debug.emit('detach', {}, 'target closed');
    expect(card!.aborted).toBe(true);
  });
});
