/**
 * A stuck extension got going (#836, ExtensionHost.freeIfStuck): which extensions are looked at at all, and Chord quitting meanwhile.
 * A page left to Electron's teardown mid-request crashed main on Windows, and a stuck extension's nearly always is (extension-page.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeContents } from './fake-view';

/** Each empty page, in order: its load never ends, until `lands` says so. */
const pages: Page[] = [];
let lands = false;
class Page extends FakeContents {
  ended = false;
  constructor() {
    super();
    pages.push(this);
    this.loadURL.mockImplementation(() => (lands ? Promise.resolve() : new Promise(() => undefined)));
  }
  private alive<T>(value: T): T {
    if (this.destroyed) throw new TypeError('Object has been destroyed');
    return value;
  }
  getOSProcessId = () => this.alive(70);
  getProcessId = () => this.alive(7);
  forcefullyCrashRenderer = () => {
    this.alive(0);
    this.ended = true;
    // What it's asked after this has a new process.
    lands = true;
    setTimeout(() => this.emit('render-process-gone'), 5);
  };
}
vi.mock('electron', async () => {
  const { FakeView } = await import('./fake-view');
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  const own: Record<string | symbol, unknown> = {
    WebContentsView: class extends FakeView {
      constructor() {
        super({ webContents: new Page() });
      }
    },
    webContents: { getAllWebContents: () => [] },
    app: { getAppMetrics: () => [{ pid: 70, cpu: { cumulativeCPUUsage: 1 } }] },
  };
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : (own[k] ?? any)), has: () => true });
});

const { ExtensionHost } = await import('../../src/main/extensions/host');
const { ExtensionPages } = await import('../../src/main/extension-page');
const { COMES_MS, LOOK_MS } = await import('../../src/main/extensions/stuck');

/** A host with one extension, 'one', loaded: with a service worker or without, and running or not. */
function host({ worker = true, running = false, starts = async (): Promise<unknown> => undefined } = {}) {
  const startWorkerForScope = vi.fn(starts);
  const session = { serviceWorkers: { getAllRunning: () => (running ? { 1: { scope: 'chrome-extension://one/', renderProcessId: 9 } } : {}), startWorkerForScope } };
  const h = Object.create(ExtensionHost.prototype) as InstanceType<typeof ExtensionHost>;
  Object.assign(h, {
    session,
    lib: { hasNativeHost: () => false },
    pages: new ExtensionPages(session as never),
    looking: new Map(),
    ended: new Map(),
    loads: new Map([['one', 1]]),
    workers: new Map(worker ? [['one', new Promise(() => undefined)]] : []),
  });
  const loadAgain = vi.fn(async () => true);
  return { h, startWorkerForScope, loadAgain, look: (came = () => false) => h.freeIfStuck('one', came, loadAgain) };
}

beforeEach(() => {
  pages.length = 0;
  lands = false;
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a stuck extension', () => {
  it('its process is ended, and its worker started once a page of it is there', async () => {
    const t = host();
    const was = t.look();
    await vi.advanceTimersByTimeAsync(COMES_MS + LOOK_MS + 100);
    expect(await was).toBe(true);
    expect(pages.map((p) => p.ended)).toEqual([true, false]);
    expect(t.startWorkerForScope).toHaveBeenCalledOnce();
    expect(t.loadAgain).not.toHaveBeenCalled();
    expect(pages.every((p) => p.destroyed)).toBe(true);
    // Once until Chord quits.
    expect(await t.look()).toBe(false);
    expect(pages).toHaveLength(2);
  });

  it('is loaded again when its worker is none that can be started', async () => {
    const t = host({ starts: () => Promise.reject(new Error('Failed to start service worker.')) });
    const was = t.look();
    await vi.advanceTimersByTimeAsync(COMES_MS + LOOK_MS + 4_000);
    expect(await was).toBe(true);
    expect(t.loadAgain).toHaveBeenCalledOnce();
  });

  it('not loaded again (an update under way, removed, or it wouldn’t): its page isn’t asked for', async () => {
    const t = host({ starts: () => Promise.reject(new Error('Failed to start service worker.')) });
    t.loadAgain.mockResolvedValue(false);
    const was = t.look();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await was).toBe(false);
    expect(pages.every((p) => p.destroyed)).toBe(true);
  });

  it('two windows ask at once: one look, and both hear of it', async () => {
    const t = host();
    const both = [t.look(), t.look()];
    await vi.advanceTimersByTimeAsync(COMES_MS + LOOK_MS + 100);
    expect(await Promise.all(both)).toEqual([true, true]);
    expect(pages).toHaveLength(2);
  });

  it('one window’s page comes: it’s well, for both', async () => {
    const t = host();
    let came = false;
    const both = [t.look(), t.look(() => came)];
    await vi.advanceTimersByTimeAsync(COMES_MS + 1_000);
    came = true;
    await vi.advanceTimersByTimeAsync(200);
    expect(await Promise.all(both)).toEqual([false, false]);
    expect(pages.some((p) => p.ended)).toBe(false);
  });

  it('taken out and loaded again in the look: that look is over, and the new load has one of its own', async () => {
    const t = host();
    const old = t.look();
    await vi.advanceTimersByTimeAsync(COMES_MS + 1_000);
    const inner = t.h as unknown as { loads: Map<string, number>; workers: Map<string, Promise<boolean>> };
    inner.loads.set('one', 3);
    const next = t.look();
    await vi.advanceTimersByTimeAsync(200);
    expect(await old).toBe(false);
    expect(pages[0]!.ended).toBe(false);
    await vi.advanceTimersByTimeAsync(COMES_MS + LOOK_MS);
    expect(await next).toBe(true);
  });

  it('a look that fails says it isn’t stuck', async () => {
    const t = host();
    const was = t.look();
    await vi.advanceTimersByTimeAsync(COMES_MS + 200);
    pages[0]!.destroy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await was).toBe(false);
  });

  it.each([
    ['one without a service worker: its background scripts would run twice in an empty page', { worker: false }],
    ['one whose worker runs', { running: true }],
  ])('no page is opened for %s', async (_which, how) => {
    const t = host(how);
    const was = t.look();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await was).toBe(false);
    expect(pages).toHaveLength(0);
  });
});

describe('Chord quits', () => {
  it.each([
    ['before it’s looked at', COMES_MS - 500, 0],
    ['as the page has just been asked for', COMES_MS + 200, 1],
    ['in the look', COMES_MS + 2_000, 1],
  ])('%s: what’s open is closed, and nothing is opened or ended after', async (_when, at, opened) => {
    const t = host();
    const was = t.look();
    await vi.advanceTimersByTimeAsync(at);
    expect(pages).toHaveLength(opened);
    t.h.closePages();
    expect(pages.every((p) => p.destroyed)).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await was).toBe(false);
    expect(pages).toHaveLength(opened);
    expect(pages.some((p) => p.ended)).toBe(false);
  });

  it('in the second page: closed, and neither the worker nor the extension is started after', async () => {
    const t = host();
    const was = t.look();
    // Its process has been told to end, and is gone; the second page doesn't land.
    await vi.advanceTimersByTimeAsync(COMES_MS + LOOK_MS);
    lands = false;
    await vi.advanceTimersByTimeAsync(100);
    expect(pages).toHaveLength(2);
    expect(pages[1]!.destroyed).toBe(false);
    t.h.closePages();
    expect(pages[1]!.destroyed).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await was).toBe(false);
    expect(pages).toHaveLength(2);
    expect(t.startWorkerForScope).not.toHaveBeenCalled();
    expect(t.loadAgain).not.toHaveBeenCalled();
  });
});
