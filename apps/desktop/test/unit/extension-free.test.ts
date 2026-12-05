/**
 * A stuck extension got going (#836, ExtensionHost.freeIfStuck): which extensions are looked at at all, and Chord quitting meanwhile.
 * A page left to Electron's teardown mid-request crashed main on Windows, and a stuck extension's nearly always is (extension-page.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeContents } from './fake-view';

/** Each empty page, in order: its load never ends, until `lands` says so. */
const pages: Page[] = [];
let lands = false;
/** What Chromium says of the process's work, in seconds, or nothing. */
let worked: number | null = 1;
/** Whether a process told to end goes, and how long it takes to be heard. */
let goes = true;
let goneAfter = 5;
class Page extends FakeContents {
  ended = false;
  constructor() {
    super();
    pages.push(this);
    this.loadURL.mockImplementation((url: string) => (url === 'about:blank' || lands ? Promise.resolve() : new Promise(() => undefined)));
  }
  debugger = { attach: vi.fn(), sendCommand: vi.fn(async () => undefined) };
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
    if (goes) setTimeout(() => this.emit('render-process-gone'), goneAfter);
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
    app: { getAppMetrics: () => (worked === null ? [{ pid: 70, cpu: {} }] : [{ pid: 70, cpu: { cumulativeCPUUsage: worked } }]) },
  };
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : (own[k] ?? any)), has: () => true });
});

const { ExtensionHost } = await import('../../src/main/extensions/host');
const { ExtensionPages } = await import('../../src/main/extension-page');
const { COMES_MS, LOOK_MS } = await import('../../src/main/extensions/stuck');

/** A host with one extension, 'one', loaded: with a service worker or without, and running or not. */
function host({ worker = true, running = false, starts = async (): Promise<unknown> => undefined } = {}) {
  const startWorkerForScope = vi.fn(starts);
  const session = { extensions: { getExtension: () => ({}) }, serviceWorkers: { getAllRunning: () => (running ? { 1: { scope: 'chrome-extension://one/', renderProcessId: 9 } } : {}), startWorkerForScope } };
  const h = Object.create(ExtensionHost.prototype) as InstanceType<typeof ExtensionHost>;
  Object.assign(h, {
    session,
    lib: { hasNativeHost: () => false },
    pages: new ExtensionPages(session as never),
    looking: new Map(),
    ended: new Map(),
    loads: new Map([['one', 1]]),
    workers: new Map(worker ? [['one', new Promise(() => undefined)]] : []),
    // #879's: Chord's own loads, and what came in by itself.
    loadsUnderWay: 0,
    cameMeanwhile: [],
    mine: new Set(),
    outByItself: new Set(),
    again: new Set(),
    asked: new Map(),
    standIns: new Set(),
  });
  const loadAgain = vi.fn(async () => true);
  return { h, startWorkerForScope, loadAgain, look: (came = () => false) => h.freeIfStuck('one', came, loadAgain) };
}

beforeEach(() => {
  pages.length = 0;
  lands = false;
  worked = 1;
  goes = true;
  goneAfter = 5;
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
    // The second without its service worker, which would start the process itself if it answers for that address.
    expect(pages.map((p) => p.debugger.sendCommand.mock.calls.length)).toEqual([0, 2]);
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

  it('not loaded again (its turn didn’t come in 30 s, removed, or it wouldn’t): its page isn’t asked for', async () => {
    const t = host({ starts: () => Promise.reject(new Error('Failed to start service worker.')) });
    t.loadAgain.mockResolvedValue(false);
    const was = t.look();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await was).toBe(false);
    expect(pages.every((p) => p.destroyed)).toBe(true);
  });

  it('a worker that’s only slow to start is waited for, and the extension isn’t loaded again for it', async () => {
    const t = host({ starts: () => new Promise((resolve) => setTimeout(resolve, 8_000)) });
    const was = t.look();
    await vi.advanceTimersByTimeAsync(COMES_MS + LOOK_MS + 5_000);
    expect(pages[1]!.destroyed).toBe(false);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await was).toBe(true);
    expect(t.loadAgain).not.toHaveBeenCalled();
  });

  it('nor for one that never says: its page is asked for after a while', async () => {
    const t = host({ starts: () => new Promise(() => undefined) });
    const was = t.look();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await was).toBe(true);
    expect(t.loadAgain).not.toHaveBeenCalled();
    expect(pages.every((p) => p.destroyed)).toBe(true);
  });

  it('loading it again never ends: the look does', async () => {
    const t = host({ starts: () => Promise.reject(new Error('Failed to start service worker.')) });
    t.loadAgain.mockReturnValue(new Promise(() => undefined));
    const was = t.look();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await was).toBe(false);
    expect(pages.every((p) => p.destroyed)).toBe(true);
    expect((t.h as unknown as { looking: Map<string, unknown> }).looking.size).toBe(0);
  });

  it.each([['isn’t known', null], ['isn’t a number', Number.NaN]])('what its process does %s: never ended', async (_how, reading) => {
    const t = host();
    worked = reading;
    const was = t.look();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await was).toBe(false);
    expect(pages.some((p) => p.ended)).toBe(false);
  });

  it.each([['4 s', 4_000], ['30 s', 30_000]])('its process is heard to end after %s: that was its one time, and it’s got going all the same', async (_after, ms) => {
    const t = host();
    goneAfter = ms;
    const presses = [t.look(), t.look(), t.look()];
    await vi.advanceTimersByTimeAsync(COMES_MS + LOOK_MS + 3_000);
    presses.push(t.look());
    await vi.advanceTimersByTimeAsync(ms + 60_000);
    expect(await Promise.all(presses)).toEqual([true, true, true, true]);
    expect(pages.filter((p) => p.ended)).toHaveLength(1);
    expect(t.h.wasEnded('one')).toBe(true);
    expect(t.startWorkerForScope).toHaveBeenCalledOnce();
  });

  it('its process is told to end and is never heard to: never told again, and said to have been', async () => {
    const t = host();
    goes = false;
    const was = t.look();
    await vi.advanceTimersByTimeAsync(COMES_MS + LOOK_MS + 61_000);
    expect(await was).toBe(false);
    expect(await t.look()).toBe(false);
    expect(pages.filter((p) => p.ended)).toHaveLength(1);
    expect(t.h.wasEnded('one')).toBe(true);
  });

  it('taken out while its worker is waited for: not said to be got going', async () => {
    const t = host({ starts: () => Promise.reject(new Error('Failed to start service worker.')) });
    t.loadAgain.mockImplementation(async () => {
      const inner = t.h as unknown as { loads: Map<string, number> };
      inner.loads.set('one', 2);
      setTimeout(() => inner.loads.set('one', 3), 1_000);
      return true;
    });
    const was = t.look();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await was).toBe(false);
  });

  it('a worker start that never settles: what waits for it doesn’t wait for ever', async () => {
    const t = host({ starts: () => new Promise(() => undefined) });
    const was = t.look();
    await vi.advanceTimersByTimeAsync(60_000);
    await was;
    const ran = t.h.workerRan('one');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await ran).toBe(false);
  });

  it('asked for again while it’s being got going, its load another by then: the same look', async () => {
    const t = host({ starts: () => new Promise((resolve) => setTimeout(resolve, 8_000)) });
    const first = t.look();
    await vi.advanceTimersByTimeAsync(COMES_MS + LOOK_MS + 2_000);
    const next = t.look();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await Promise.all([first, next])).toEqual([true, true]);
    expect(pages).toHaveLength(2);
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

  it.each([
    ['starts', (done: (ok: boolean) => void) => done(true)],
    ['is refused', (done: (ok: boolean) => void) => done(false)],
  ])('as its worker is being started, which then %s: not said to be got going, and not loaded again', async (_how, ends) => {
    let done: (ok: boolean) => void = () => undefined;
    const t = host({ starts: () => new Promise((resolve, reject) => (done = (ok) => (ok ? resolve(undefined) : reject(new Error('no'))))) });
    const was = t.look();
    await vi.advanceTimersByTimeAsync(COMES_MS + LOOK_MS + 1_000);
    expect(t.startWorkerForScope).toHaveBeenCalledOnce();
    t.h.closePages();
    ends((ok) => done(ok));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await was).toBe(false);
    expect(t.loadAgain).not.toHaveBeenCalled();
    expect(pages).toHaveLength(2);
  });
});

describe('around it', () => {
  it('the load’s own tries to start its worker end with the process: none comes before a page of it does', async () => {
    const startWorkerForScope = vi.fn(() => Promise.reject(new Error('Failed to start service worker.')));
    const t = host();
    Object.assign(t.h, {
      ready: () => null,
      session: { serviceWorkers: { getAllRunning: () => ({}), startWorkerForScope }, extensions: { loadExtension: async () => ({ id: 'one', manifest: { background: { service_worker: 'sw.js' } } }), getExtension: () => ({}) } },
    });
    await t.h.load('/one');
    await vi.advanceTimersByTimeAsync(1_000);
    const tries = startWorkerForScope.mock.calls.length;
    expect(tries).toBeGreaterThan(1);
    const inner = t.h as unknown as { loads: Map<string, number>; ended: Map<string, number | undefined> };
    inner.ended.set('one', inner.loads.get('one'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(startWorkerForScope.mock.calls.length).toBe(tries);
  });

  it('an empty page: none once Chord is quitting, and one that’s gone already is closed quietly', async () => {
    const hidden = new ExtensionPages({} as never);
    const page = hidden.empty('one');
    pages[0]!.destroy();
    expect(() => page.close()).not.toThrow();
    expect(pages[0]!.close).not.toHaveBeenCalled();
    const other = hidden.empty('one', { withoutWorker: true });
    const answered = expect(other.answered).rejects.toThrow();
    hidden.close();
    await answered;
    expect(pages[1]!.loadURL.mock.calls.flat()).not.toContain('chrome-extension://one/_generated_background_page.html');
    expect(() => hidden.empty('one')).toThrow('quitting');
    expect(pages).toHaveLength(2);
  });
});
