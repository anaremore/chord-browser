/**
 * #958: an extension's worker stuck as it starts. Chromium can leave its process waiting for itself for good when its worker draws its
 * icon as it starts while another `loadExtension` goes on in the session (#836's kind). So loads in a session go one at a time, each
 * after Chord's ad blocking is in and the last one's worker started (for at most NEXT_LOAD_MS); and one stuck anyway is found as it
 * starts, with nothing of it clicked, its process ended, and its worker started again, once. The real ExtensionHost and BlockerExtension
 * over stand-ins for Electron.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The processor time every process has had: one that's stuck does no work. */
const cpu = vi.hoisted(() => ({ seconds: 1 }));
vi.mock('electron', () => ({
  app: { isPackaged: true, getAppMetrics: () => [{ pid: 7, cpu: { cumulativeCPUUsage: cpu.seconds } }] },
  webContents: { getAllWebContents: () => [] },
}));
vi.mock('node:fs/promises', () => ({ cp: async () => undefined, mkdir: async () => undefined, rm: async () => undefined, writeFile: async () => undefined }));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class extends EventEmitter { hasNativeHost = () => false; } }));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => null } }));

/** The extension's empty pages (extension-page.ts): whether one answers, and its process ended. */
const pages = vi.hoisted(() => ({
  /** Whether a page of the extension's comes: not while its process is stuck. */
  answers: true,
  /** Whether a page comes once its process was ended: it has a new one. */
  newProcessAnswers: true,
  opened: [] as { id: string; withoutWorker: boolean }[],
  crashed: [] as string[],
}));
vi.mock('../../src/main/extension-page', () => ({
  ExtensionPages: class {
    isClosed = false;
    close() {
      this.isClosed = true;
    }
    empty(id: string, options?: { withoutWorker?: boolean }) {
      pages.opened.push({ id, withoutWorker: Boolean(options?.withoutWorker) });
      const contents = Object.assign(new EventEmitter(), {
        getOSProcessId: () => 7,
        getProcessId: () => 70,
        forcefullyCrashRenderer: () => {
          pages.crashed.push(id);
          // Its next page has a new process.
          pages.answers = pages.newProcessAnswers;
          setTimeout(() => contents.emit('render-process-gone'), 5);
        },
      });
      const answered = pages.answers ? Promise.resolve() : new Promise<void>(() => undefined);
      return { contents, answered, close: () => undefined };
    }
  },
}));

const { ExtensionHost, NEXT_LOAD_MS } = await import('../../src/main/extensions/host');
const { BlockerExtension, SETTLE_CAP_MS, whenBlockerSettled } = await import('../../src/main/ad-blocking/extension');

const BLOCKER = '/blocker';

interface Ext {
  id: string;
  path: string;
  manifest: object;
}

/** A load Electron is under way with, to finish by hand. */
interface Loading {
  path: string;
  at: number;
  finish(): void;
}

/**
 * A session. Each load finishes when `finish` is called, or by itself after `loadMs` (null: only by hand). Its worker's start
 * answers as `worker` says (per scope).
 */
function sessionStub({ loadMs = 100 as number | null, mv3 = true } = {}) {
  const loaded = new Map<string, Ext>();
  const loading: Loading[] = [];
  const started: string[] = [];
  /** How each extension's worker start answers: at once, never, or failing. */
  const worker = new Map<string, 'ok' | 'hangs' | 'fails'>();
  const extensions = Object.assign(new EventEmitter(), {
    getExtension: (id: string) => loaded.get(id) ?? null,
    removeExtension: (id: string) => {
      const was = loaded.get(id);
      if (loaded.delete(id)) extensions.emit('extension-unloaded', {}, was);
    },
    loadExtension: (path: string) =>
      new Promise<Ext>((resolve) => {
        const id = path.slice(1);
        const finish = () => {
          const ext = { id, path, manifest: mv3 && path !== BLOCKER ? { background: { service_worker: 'w.js' } } : {} };
          loaded.set(id, ext);
          extensions.emit('extension-loaded', {}, ext);
          resolve(ext);
        };
        loading.push({ path, at: Date.now(), finish });
        if (loadMs !== null) setTimeout(finish, loadMs);
      }),
  });
  const serviceWorkers = {
    getAllRunning: () => ({}),
    startWorkerForScope: (scope: string) => {
      const id = new URL(scope).host;
      started.push(id);
      const how = worker.get(id) ?? 'ok';
      if (how === 'hangs') return new Promise(() => undefined);
      return how === 'fails' ? Promise.reject(new Error('no registration')) : Promise.resolve();
    },
  };
  return { session: { extensions, serviceWorkers } as never, loaded, loading, started, worker, extensions };
}

/** A load under fake timers: its 100 ms passed. */
async function loaded<T>(load: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(100);
  return await load;
}

const callbacks = () => ({ outside: vi.fn(), loadAgainAfterStuck: vi.fn<(_id: string, _loadedSince: () => boolean) => Promise<boolean>>(async () => false) });
function hostOn(session: never, told = callbacks()) {
  const host = new ExtensionHost('default', session, '', told as never);
  let turn = Promise.resolve();
  told.loadAgainAfterStuck.mockImplementation((id, loadedSince) => {
    const next = turn.then(async () => {
      if (host.quitting || loadedSince() || !host.get(id)) return false;
      const folder = host.loadedFrom(id);
      if (!folder) return false;
      host.unload(id);
      await host.load(folder, id);
      return Boolean(host.get(id));
    });
    turn = next.then(() => undefined, () => undefined);
    return next;
  });
  return Object.assign(host, { setTurn: (t: Promise<void>) => void (turn = t) });
}

beforeEach(() => {
  vi.useFakeTimers();
  pages.answers = true;
  pages.newProcessAnswers = true;
  pages.opened.length = 0;
  pages.crashed.length = 0;
  cpu.seconds = 1;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('ad blocking goes first in its session (#958)', () => {
  it('an extension’s load waits for the blocker’s; the blocker’s own is never delayed', async () => {
    const s = sessionStub({ loadMs: null });
    const blocker = new BlockerExtension(s.session, BLOCKER);
    const host = hostOn(s.session);
    const user = host.load('/a');
    const blocking = blocker.load();
    await vi.advanceTimersByTimeAsync(500);
    expect(s.loading.map((l) => l.path), 'the blocker loads at once, and the extension waits').toEqual([BLOCKER]);
    s.loading[0]!.finish();
    await blocking;
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loading.map((l) => l.path)).toEqual([BLOCKER, '/a']);
    s.loading[1]!.finish();
    await expect(user).resolves.toMatchObject({ id: 'a' });
  });

  it('a list update’s write and load: its unload as it writes lets no extension in meanwhile', async () => {
    const s = sessionStub({ loadMs: null });
    const blocker = new BlockerExtension(s.session, BLOCKER);
    const first = blocker.load();
    s.loading[0]!.finish();
    await first;
    expect(whenBlockerSettled(s.session)).toBeNull();
    // An update: written (taken out first), then loaded again.
    await blocker.write('/set');
    expect(blocker.loaded).toBe(false);
    const host = hostOn(s.session);
    const user = host.load('/a');
    await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS / 2);
    expect(s.loading.map((l) => l.path)).toEqual([BLOCKER]);
    const again = blocker.load();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loading.map((l) => l.path), 'the blocker’s load is never held').toEqual([BLOCKER, BLOCKER]);
    s.loading[1]!.finish();
    await again;
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loading.map((l) => l.path)).toEqual([BLOCKER, BLOCKER, '/a']);
    s.loading[2]!.finish();
    await user;
  });

  it.each<[string, (blocker: InstanceType<typeof BlockerExtension>) => void]>([
    ['blocking off (unloaded)', (b) => b.unload()],
    ['the service won’t load it (settled)', (b) => b.settled()],
  ])('%s: extensions load at once', async (_what, off) => {
    const s = sessionStub();
    off(new BlockerExtension(s.session, BLOCKER));
    expect(whenBlockerSettled(s.session)).toBeNull();
    void hostOn(s.session).load('/a');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loading.map((l) => l.path)).toEqual(['/a']);
  });

  it('a blocker that never loads holds them for SETTLE_CAP_MS at most', async () => {
    const s = sessionStub({ loadMs: null });
    new BlockerExtension(s.session, BLOCKER);
    void hostOn(s.session).load('/a');
    await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS - 10);
    expect(s.loading).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(s.loading.map((l) => l.path)).toEqual(['/a']);
  });

  it('blocking turned off and back on without write() (or retry): blocker.load() arms the gate so extensions wait', async () => {
    const s = sessionStub({ loadMs: null });
    const blocker = new BlockerExtension(s.session, BLOCKER);
    blocker.unload();
    expect(whenBlockerSettled(s.session)).toBeNull();
    const blocking = blocker.load();
    expect(whenBlockerSettled(s.session)).not.toBeNull();
    const user = hostOn(s.session).load('/a');
    await vi.advanceTimersByTimeAsync(200);
    expect(s.loading.map((l) => l.path)).toEqual([BLOCKER]);
    s.loading[0]!.finish();
    await blocking;
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loading.map((l) => l.path)).toEqual([BLOCKER, '/a']);
    s.loading[1]!.finish();
    await user;
  });

  it('another session’s blocker, or none (a private window’s): no wait', async () => {
    const other = sessionStub({ loadMs: null });
    new BlockerExtension(other.session, BLOCKER);
    const s = sessionStub();
    expect(whenBlockerSettled(s.session)).toBeNull();
    void hostOn(s.session).load('/a');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loading.map((l) => l.path)).toEqual(['/a']);
  });
});

describe('one load at a time in a session (#958)', () => {
  it('the next waits for the last one’s load and its worker’s start', async () => {
    const s = sessionStub();
    const host = hostOn(s.session);
    const both = Promise.all([host.load('/a'), host.load('/b')]);
    await vi.advanceTimersByTimeAsync(250);
    await both;
    const [a, b] = s.loading;
    // a's worker started as it loaded: b right after, never alongside.
    expect([a!.path, b!.path, b!.at - a!.at]).toEqual(['/a', '/b', 100]);
    expect(s.started).toEqual(['a', 'b']);
  });

  it('…for at most NEXT_LOAD_MS, when its worker doesn’t start', async () => {
    const s = sessionStub();
    s.worker.set('a', 'hangs');
    const host = hostOn(s.session);
    const both = Promise.all([host.load('/a'), host.load('/b')]);
    await vi.advanceTimersByTimeAsync(100 + NEXT_LOAD_MS - 10);
    expect(s.loading.map((l) => l.path)).toEqual(['/a']);
    await vi.advanceTimersByTimeAsync(120);
    await both;
    expect(s.loading[1]!.at - s.loading[0]!.at).toBe(100 + NEXT_LOAD_MS);
  });

  it('presetRulesets serializes behind the session load gate and blocker gate', async () => {
    const s = sessionStub({ loadMs: null });
    const blocker = new BlockerExtension(s.session, BLOCKER);
    const host = hostOn(s.session);
    const preset = host.presetRulesets('a', '/a_rules', { enable: [], others: [], before: [] });
    await vi.advanceTimersByTimeAsync(100);
    expect(s.loading).toEqual([]);
    blocker.settled();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loading.map((l) => l.path)).toEqual(['/a_rules']);
    // While presetRulesets holds its stand-in, a concurrent host.load waits behind it.
    const nextLoad = host.load('/b');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loading.map((l) => l.path)).toEqual(['/a_rules']);
    s.loading[0]!.finish();
    await preset;
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loading.map((l) => l.path)).toEqual(['/a_rules', '/b']);
    s.loading[1]!.finish();
    await nextLoad;
  });

  it('one that fails lets the next go at once', async () => {
    const s = sessionStub({ loadMs: null });
    const host = hostOn(s.session);
    const a = host.load('/a', 'not-a');
    const b = host.load('/b');
    await vi.advanceTimersByTimeAsync(0);
    s.loading[0]!.finish();
    await expect(a).rejects.toThrow('another ID');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loading.map((l) => l.path)).toEqual(['/a', '/b']);
    s.loading[1]!.finish();
    await b;
  });
});

describe('a worker stuck as it starts, with nothing of it clicked (#958)', () => {
  /** Loaded, its worker stuck starting: its process does no work, and no page of it comes. */
  async function stuck(after: 'starts' | 'still registering' = 'starts') {
    const s = sessionStub();
    const told = callbacks();
    const host = hostOn(s.session, told);
    s.worker.set('a', 'hangs');
    pages.answers = false;
    await loaded(host.load('/a'));
    // Its new process: the worker starts there, or isn't there to start yet (loaded again for that).
    s.worker.set('a', after === 'starts' ? 'ok' : 'fails');
    return { s, host, told };
  }

  it('its process is ended, and its worker started in the new one', async () => {
    const { s, host, told } = await stuck();
    // Looked at after 2 s, for 4 s.
    await vi.advanceTimersByTimeAsync(5_900);
    expect(pages.crashed).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(pages.crashed).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.wasEnded('a')).toBe(true);
    expect(pages.opened.at(-1), 'a page of it first, for its new process').toEqual({ id: 'a', withoutWorker: true });
    expect(s.started.at(-1)).toBe('a');
    await expect(host.workerRan('a')).resolves.toBe(true);
    expect(s.loading).toHaveLength(1);
    expect(told.outside).not.toHaveBeenCalled();
  });

  it('still being registered: loaded again in its turn via loadAgainAfterStuck, and never ended twice', async () => {
    const { s, host, told } = await stuck('still registering');
    await vi.advanceTimersByTimeAsync(6_500);
    expect(pages.crashed).toEqual(['a']);
    // Its start in the new process failed: loaded again through `callbacks.loadAgainAfterStuck` (not `outside`).
    s.worker.set('a', 'hangs');
    pages.answers = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.loading.map((l) => l.path)).toEqual(['/a', '/a']);
    expect(told.loadAgainAfterStuck).toHaveBeenCalledTimes(1);
    expect(told.outside).not.toHaveBeenCalled();
    // Its new load's worker is stuck too: that's not looked at again, so it can't go round in circles.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pages.crashed).toEqual(['a']);
    expect(host.get('a')).not.toBeNull();
  });

  it('removed while its reload waits for an in-flight turn on the extension: stays out, never reloaded', async () => {
    const s = sessionStub();
    const told = callbacks();
    const host = hostOn(s.session, told);
    s.worker.set('a', 'hangs');
    pages.answers = false;
    await loaded(host.load('/a'));
    s.worker.set('a', 'fails');
    // Hold `a`'s per-extension turn busy (e.g. an update or removal turn in `Extensions`).
    let releaseTurn!: () => void;
    host.setTurn(new Promise<void>((resolve) => (releaseTurn = resolve)));
    await vi.advanceTimersByTimeAsync(7_000);
    expect(pages.crashed).toEqual(['a']);
    expect(told.loadAgainAfterStuck).toHaveBeenCalledTimes(1);
    expect(s.loading).toHaveLength(1);
    // The in-flight turn unloads `a` before releasing!
    host.unload('a');
    releaseTurn();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(s.loading.map((l) => l.path), 'a was never loaded a second time after removal').toEqual(['/a']);
    expect(host.get('a')).toBeNull();
  });

  it('removed meanwhile: not loaded again', async () => {
    pages.newProcessAnswers = false;
    const { s, host, told } = await stuck('still registering');
    await vi.advanceTimersByTimeAsync(6_500);
    expect(pages.crashed).toEqual(['a']);
    host.unload('a');
    pages.answers = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.loading).toHaveLength(1);
    expect(told.outside).not.toHaveBeenCalled();
  });

  it.each<[string, { mv3: boolean; worker: 'ok' | 'hangs'; answers: boolean; quitting?: boolean; working?: boolean }]>([
    ['its worker starts', { mv3: true, worker: 'ok', answers: false }],
    ['no worker (an older one: its background page would run twice)', { mv3: false, worker: 'hangs', answers: false }],
    ['slow, not stuck: a page of it comes', { mv3: true, worker: 'hangs', answers: true }],
    ['slow, not stuck: its process is working', { mv3: true, worker: 'hangs', answers: false, working: true }],
    ['Chord quitting', { mv3: true, worker: 'hangs', answers: false, quitting: true }],
  ])('%s: never ended', async (_what, { mv3, worker, answers, quitting, working }) => {
    const s = sessionStub({ mv3 });
    s.worker.set('a', worker);
    pages.answers = answers;
    const host = hostOn(s.session);
    await loaded(host.load('/a'));
    if (quitting) host.closePages();
    const busy = working ? setInterval(() => (cpu.seconds += 0.5), 1_000) : undefined;
    await vi.advanceTimersByTimeAsync(20_000);
    clearInterval(busy);
    expect(pages.crashed).toEqual([]);
    expect(host.wasEnded('a')).toBe(false);
    // One whose worker started, or that has none, isn't looked at with a page at all.
    if (worker === 'ok' || !mv3) expect(pages.opened).toEqual([]);
  });
});
