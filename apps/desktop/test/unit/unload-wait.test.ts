// #633: main's side of a held page's unload: its frames told, and each ask answered once its lease's Fetch is quiet.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const frames = vi.hoisted(() => new Map<string, { said: unknown[] }>());
vi.mock('electron', () => ({
  webFrameMain: { fromId: (processId: number, routingId: number) => {
    const f = frames.get(`${processId}:${routingId}`);
    return f ? { send: (_channel: string, up: unknown) => void f.said.push(up) } : undefined;
  } },
}));
const { CAP_MS, QUIET_MS, UNLOADING, holdUnloads, releaseUnloads, unloadsHeldForTests } = await import('../../src/main/control/unload-wait');

/** A page: its frames (what each was told), its IPC, its debugger. */
function page(n = 2) {
  const said: unknown[][] = Array.from({ length: n }, () => []);
  const p = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(),
    debugger: new EventEmitter(),
    destroyed: false,
    isDestroyed() {
      return p.destroyed;
    },
    mainFrame: { framesInSubtree: said.map((s) => ({ send: (_channel: string, up: unknown) => void s.push(up) })) },
  });
  return { p: p as unknown as Electron.WebContents, said, raw: p };
}
/** The frame asks; when it's answered (ms from the ask), or null. */
function ask(raw: ReturnType<typeof page>['raw']) {
  const at = Date.now();
  const answered = { ms: null as number | null };
  const event = {} as { returnValue?: unknown };
  Object.defineProperty(event, 'returnValue', { set: () => void (answered.ms = Date.now() - at) });
  raw.ipc.emit(UNLOADING, event);
  return answered;
}
const pause = (owner: ReturnType<typeof page>['raw']) => owner.debugger.emit('message', {}, 'Fetch.requestPaused', {});

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  frames.clear();
});

describe('a page held for the assistant', () => {
  it('its frames are told, and told again as it’s let go of; nothing listens for an ask then', () => {
    const tab = page();
    holdUnloads(tab.p, tab.p);
    expect([tab.said, tab.raw.ipc.listenerCount(UNLOADING), unloadsHeldForTests()]).toEqual([[[true], [true]], 1, 1]);
    releaseUnloads(tab.p, tab.p);
    expect([tab.said, tab.raw.ipc.listenerCount(UNLOADING), tab.raw.debugger.listenerCount('message'), unloadsHeldForTests()]).toEqual([[[true, false], [true, false]], 0, 0, 0]);
  });

  it('an ask is answered once Fetch has paused nothing for QUIET_MS', () => {
    const tab = page();
    holdUnloads(tab.p, tab.p);
    const a = ask(tab.raw);
    vi.advanceTimersByTime(QUIET_MS - 5);
    expect(a.ms).toBeNull();
    vi.advanceTimersByTime(10);
    expect(a.ms).toBeGreaterThanOrEqual(QUIET_MS);
    releaseUnloads(tab.p, tab.p);
  });

  it('pauses keep it waiting, QUIET_MS after the last; and CAP_MS at most', () => {
    const tab = page();
    holdUnloads(tab.p, tab.p);
    const a = ask(tab.raw);
    vi.advanceTimersByTime(10);
    pause(tab.raw);
    vi.advanceTimersByTime(QUIET_MS - 5);
    expect(a.ms).toBeNull();
    vi.advanceTimersByTime(10);
    expect(a.ms).toBeGreaterThanOrEqual(10 + QUIET_MS);
    const b = ask(tab.raw);
    for (let t = 0; t < CAP_MS * 2 && b.ms === null; t += 5) {
      pause(tab.raw);
      vi.advanceTimersByTime(5);
    }
    expect(b.ms).toBe(CAP_MS);
    releaseUnloads(tab.p, tab.p);
  });

  it('a window of the group is held by its lease’s tab: that debugger’s pauses are what it waits on', () => {
    const tab = page();
    const popup = page(1);
    holdUnloads(popup.p, tab.p);
    const a = ask(popup.raw);
    vi.advanceTimersByTime(10);
    pause(popup.raw);
    pause(tab.raw);
    vi.advanceTimersByTime(QUIET_MS);
    expect(a.ms).toBeGreaterThanOrEqual(10 + QUIET_MS);
    releaseUnloads(popup.p, tab.p);
    expect(tab.raw.debugger.listenerCount('message')).toBe(0);
  });

  it('two leases hold it: let go of by both before its frames hear so', () => {
    const tab = page(1);
    const other = page(1);
    holdUnloads(tab.p, tab.p);
    holdUnloads(tab.p, other.p);
    holdUnloads(tab.p, tab.p);
    releaseUnloads(tab.p, tab.p);
    releaseUnloads(tab.p, other.p);
    expect([tab.said, unloadsHeldForTests()]).toEqual([[[true]], 1]);
    releaseUnloads(tab.p, tab.p);
    // Let go of more often than held: nothing more happens.
    releaseUnloads(tab.p, tab.p);
    expect([tab.said, unloadsHeldForTests()]).toEqual([[[true, false]], 0]);
  });

  it('a document that came after it was told is told too', () => {
    const tab = page(1);
    frames.set('4:7', { said: [] });
    holdUnloads(tab.p, tab.p);
    tab.raw.emit('did-frame-navigate', {}, 'https://a.test/', 200, 'OK', false, 4, 7);
    expect(frames.get('4:7')!.said).toEqual([true]);
    releaseUnloads(tab.p, tab.p);
    tab.raw.emit('did-frame-navigate', {}, 'https://a.test/', 200, 'OK', false, 4, 7);
    expect(frames.get('4:7')!.said).toEqual([true]);
  });

  it('the page gone while it waits: answered at once', () => {
    const tab = page(1);
    holdUnloads(tab.p, tab.p);
    const a = ask(tab.raw);
    tab.raw.destroyed = true;
    vi.advanceTimersByTime(5);
    expect(a.ms).toBe(5);
    releaseUnloads(tab.p, tab.p);
  });
});
