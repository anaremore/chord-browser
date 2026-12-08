/**
 * #959: an agent's tab is closed by main as a held tab of yours is (control/leased-close.ts), on its own debugger and
 * send hold (agents/pickers.ts' agentTabClosing). While it goes, nothing is acted on there (the gate every agent tool and
 * deep.ts pass first: pickersLost, then one retry), it isn't armed again, a frame that starts stays paused, and a frame
 * leaving is main's doing, not a trip. A tab whose hold isn't on has none: it closes as any page.
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ webContents: { getAllWebContents: () => [] }, webFrameMain: { fromId: () => null } }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

type Tab = EventEmitter & { debugger: EventEmitter & { sent: [string, string | undefined][]; attached: boolean } } & Record<string, unknown>;

/** An agent's tab whose debugger answers every command, armed by holdFilePickers. */
async function heldTab() {
  const pickers = await import('../../src/main/agents/pickers');
  const debug = Object.assign(new EventEmitter(), {
    sent: [] as [string, string | undefined][],
    attached: false,
    isAttached: () => debug.attached,
    attach: () => void (debug.attached = true),
    detach: () => void (debug.attached = false),
    sendCommand: async (method: string, _params?: unknown, sessionId?: string) => {
      debug.sent.push([method, sessionId]);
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
  await vi.waitFor(() => expect(pickers.pickersLost(tab)).toBe(false));
  return { pickers, tab, debug };
}

const attach = (tab: Tab, sessionId: string, type: string) => tab.debugger.emit('message', {}, 'Target.attachedToTarget', { sessionId, targetInfo: { type, targetId: `t-${sessionId}` }, waitingForDebugger: true });

describe('an agent’s tab, closed by main (#959)', () => {
  it('its hold on: closed on its own debugger, its frames the hold’s, its workers never the page’s', async () => {
    const { pickers, tab } = await heldTab();
    attach(tab, 'frame-1', 'iframe');
    attach(tab, 'worker-1', 'worker');
    expect(pickers.agentTabHeld(tab as unknown as WebContents)).toBe(true);
    const closing = pickers.agentTabClosing(tab as unknown as WebContents)!;
    expect(closing.host).toBe(tab);
    expect(closing.top).toBeUndefined();
    expect(closing.frames().map(([session]) => session)).toEqual(['frame-1']);
    expect([undefined, 'frame-1', 'worker-1'].map((s) => closing.pageSession(s))).toEqual([true, true, false]);
    closing.unpin();
  });

  it('acted in no more while it goes: the gate every tool passes refuses, and no retry arms it; once it’s over, armed again', async () => {
    const { pickers, tab } = await heldTab();
    const closing = pickers.agentTabClosing(tab as unknown as WebContents)!;
    tab.debugger.sent.length = 0;
    expect(pickers.pickersLost(tab)).toBe(true);
    expect(await pickers.retryPickers(tab)).toBe(false);
    // An action's own session there: none (nothing pressed or typed).
    const { openDeep } = await import('../../src/main/control/deep');
    expect(await openDeep(tab as unknown as WebContents, 'agent', 'token', 1)).toBeNull();
    expect(tab.debugger.sent.some(([m]) => m === 'Runtime.evaluate' || m.startsWith('DOM.') || m.startsWith('Input.'))).toBe(false);
    // Its close didn't end it: a tab as any other again.
    closing.unpin();
    await vi.waitFor(() => expect(pickers.pickersLost(tab)).toBe(false));
  });

  it.each([true, false])('as it goes (%s; the control, not going: each as ever): a frame or worker that starts stays paused, a frame leaving on its way is no trip, and a detach arms nothing and forgets nothing', async (going) => {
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
    if (going) expect(closing!.frames().map(([s]) => s)).toEqual(['frame-3']);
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
});
