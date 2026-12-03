/**
 * One extension's loads, unloads and folders (main/extensions/index.ts, host.ts) through hundreds of random orders of what can
 * happen to it: added, updated, removed, Undo, its session's proxy changed, loaded again by itself (`chrome.runtime.reload()`,
 * which Electron does without Chord), a proxy that's slow to take, downloads and loads that are slow or fail, and quitting. The
 * real Extensions and ExtensionHost, over a stand-in Electron and a disk in memory. The template: sim-kit.ts.
 */
import type { Command, InstalledExtension, State } from '@chord/core';
import { EventEmitter } from 'node:events';
import { describe, it, vi } from 'vitest';
import { forSeeds, invariant, type Sim } from './sim-kit';

/** The disk: each folder with its manifest. Paths with forward slashes, without a drive. */
const disk = vi.hoisted(() => {
  const folders = new Map<string, { manifest: Record<string, unknown>; going: boolean }>();
  const norm = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
  return { folders, norm, slow: async (): Promise<void> => undefined };
});
vi.mock('node:fs', async (original) => ({
  ...(await original<object>()),
  existsSync: (path: string) => disk.folders.has(disk.norm(path).replace(/\/manifest\.json$/, '')),
  readFileSync: (path: string) => {
    const folder = disk.folders.get(disk.norm(path).replace(/\/manifest\.json$/, ''));
    if (!folder) throw new Error(`ENOENT ${path}`);
    return JSON.stringify(folder.manifest);
  },
}));
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<object>()),
  readdir: async () => [],
  cp: async () => undefined,
  // Gone a file at a time: what's being deleted can't be loaded whole.
  rm: async (path: string) => {
    const folder = disk.folders.get(disk.norm(path));
    if (folder) folder.going = true;
    await disk.slow();
    disk.folders.delete(disk.norm(path));
  },
}));
vi.mock('../../src/main/extensions/unpack', () => ({
  unpackInWorker: async (_worker: string, { dest, version, crx }: { dest: string; version: string; crx: { rules: boolean } }) => {
    await disk.slow();
    disk.folders.set(disk.norm(dest), { manifest: manifest(version, crx.rules), going: false });
  },
}));
vi.mock('../../src/main/extensions/rules-only', () => ({
  writeRulesOnly: async (from: string, to: string) => {
    await disk.slow();
    const own = disk.folders.get(disk.norm(from));
    if (!own?.manifest['declarative_net_request']) return false;
    disk.folders.set(disk.norm(to), { manifest: { ...own.manifest, name: 'Rules', background: undefined }, going: false });
    return true;
  },
}));
vi.mock('electron', () => ({ app: { isPackaged: true }, BaseWindow: class {}, BrowserWindow: class {}, Menu: {}, nativeImage: {}, WebContentsView: class {} }));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class extends EventEmitter { getActionState = () => ({ actions: [] }); dispatchRuntimeInstalled = async () => true; addTab() {} selectTab() {} } }));
vi.mock('../../src/main/ipc', () => ({ send: () => {} }));
vi.mock('../../src/main/extensions/popup', () => ({ ExtensionPopup: class {} }));
/** The hidden page that asks Chromium about rulesets: an answer that's slow, or none in time. */
const page = vi.hoisted(() => ({ answer: async (): Promise<unknown> => ({}) }));
vi.mock('../../src/main/extension-page', () => ({
  ExtensionPages: class {
    blank = async (_id: string, body: string, wanted?: { still(): boolean }) => {
      const said = await page.answer();
      if (wanted && !wanted.still()) throw new Error('No longer wanted');
      return /return await enabled\(\)/.test(body) ? [] : said;
    };
    close() {}
  },
}));
/** What a load waits for: the session's proxy, while it's being set. */
const proxy = vi.hoisted(() => ({ taking: null as Promise<void> | null }));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => proxy.taking } }));

const ID = 'abcdefghijklmnopabcdefghijklmnop';
const KEY = `default:${ID}`;
function manifest(version: string, rules: boolean): Record<string, unknown> {
  return { manifest_version: 3, name: 'Fixture', version, background: { service_worker: 'sw.js' }, ...(rules ? { declarative_net_request: { rule_resources: [{ id: 'ads', enabled: true, path: 'r.json' }] } } : {}) };
}

const { Extensions } = await import('../../src/main/extensions/index');

/** Electron's `session.extensions`, for the one extension there is: loads take a while, and what's loaded is what the folder was. */
class Engine extends EventEmitter {
  loaded: { path: string; version: string; name: string } | null = null;
  /** Chord's calls under way, and the most there were at once. */
  inFlight = 0;
  overlaps: string[] = [];
  /** Chord's own ad blocking, in the same session and not of the host's: loaded and taken out by others. */
  ads = { id: 'p'.repeat(32), name: 'Blocking', version: '1', path: '/ads', url: '', manifest: {} };
  adsIn = false;
  /** It goes in or out, as ad blocking is turned on and off. */
  turnAds(on: boolean) {
    this.adsIn = on;
    this.say(on ? 'extension-loaded' : 'extension-unloaded', this.ads);
  }
  /** Loads from a folder that was being deleted, or wasn't there. */
  torn: string[] = [];
  constructor(private readonly sim: Sim) {
    super();
  }
  private saying = false;
  private say(event: string, ext: unknown) {
    this.saying = true;
    this.emit(event, {}, ext);
    this.saying = false;
  }
  private details() {
    return this.loaded && { id: ID, name: this.loaded.name, version: this.loaded.version, path: this.loaded.path, url: `chrome-extension://${ID}/`, manifest: disk.folders.get(this.loaded.path)?.manifest ?? {} };
  }
  getExtension = (id: string) => (id === ID ? this.details() : id === this.ads.id && this.adsIn ? this.ads : null);
  getAllExtensions = () => [this.details()].filter(Boolean);
  private put(path: string, folder: { manifest: Record<string, unknown> }) {
    if (this.loaded) this.take();
    this.loaded = { path, version: String(folder.manifest['version']), name: String(folder.manifest['name']) };
    this.say('extension-loaded', this.details());
    return this.details()!;
  }
  private take() {
    const was = this.details();
    this.loaded = null;
    this.say('extension-unloaded', was);
  }
  private async read(path: string, by: string) {
    const at = disk.norm(path);
    // Itself again takes 2 to 5 ms in Electron (measured, 25,000 rules in it); on a busy disk, longer.
    const max = by === 'reload' && this.sim.rng.chance(0.8) ? 6 : 400;
    await new Promise((done) => setTimeout(done, this.sim.rng.latency(max)));
    const folder = disk.folders.get(at);
    if (!folder || folder.going) {
      this.torn.push(`${by} ${at}${folder ? ' as it was deleted' : ' gone'}`);
      throw new Error(`Extension directory not found: ${at}`);
    }
    return { at, folder };
  }
  loadExtension = async (path: string) => {
    // #721's turns are a folder that isn't there: no load of anything.
    if (path.includes('nothing')) throw new Error('not there');
    if (this.inFlight > 0) this.overlaps.push(`load ${disk.norm(path)}`);
    this.inFlight++;
    this.sim.log(`  engine: load ${disk.norm(path)}`);
    try {
      const { at, folder } = await this.read(path, 'load');
      if (this.sim.rng.chance(0.04)) throw new Error('would not load');
      this.sim.log(`  engine: loaded ${at}`);
      return this.put(at, folder);
    } finally {
      this.inFlight--;
    }
  };
  removeExtension = (id: string) => {
    invariant(!this.saying, 'never taken out in the middle of Electron saying it came or went: that ends the browser');
    invariant(id !== this.ads.id, 'Chord’s ad blocking is never taken out by this');
    if (id !== ID || !this.loaded) return;
    this.sim.log(`  engine: out ${this.loaded.path}`);
    this.take();
  };
  /** `chrome.runtime.reload()`: out at once, and in again from its folder, without Chord. A folder that's gone: not in again, and no word. */
  reload() {
    if (!this.loaded || this.loaded.name === 'Rules') return;
    const { path } = this.loaded;
    this.sim.log(`  engine: the extension reloads itself from ${path}`);
    this.take();
    this.read(path, 'reload').then(
      ({ at, folder }) => {
        this.sim.log(`  engine: reloaded ${at}`);
        this.put(at, folder);
      },
      () => undefined,
    );
  }
}

function world(sim: Sim) {
  disk.folders.clear();
  proxy.taking = null;
  const wait = (max?: number) => new Promise<void>((done) => setTimeout(done, sim.rng.latency(max)));
  disk.slow = () => wait(150);
  page.answer = async () => {
    await wait(sim.rng.chance(0.05) ? 8_000 : 200);
    return {};
  };
  const engine = new Engine(sim);
  const session = { extensions: engine, serviceWorkers: { startWorkerForScope: async () => undefined }, isPersistent: () => true };
  const state = { extensions: {} as Record<string, InstalledExtension>, removedExtensions: [] as InstalledExtension[], settings: {}, windows: {}, chords: {}, nodes: {} };
  let served = 1;
  const said: string[] = [];
  const extensions: InstanceType<typeof Extensions> = new Extensions({
    state: () => state as unknown as State,
    dispatch: (command: Command) => {
      const at = state.extensions[KEY];
      if (command.t === 'extension.record') state.extensions = { ...state.extensions, [KEY]: command.extension };
      else if (command.t === 'extension.forget' && at) {
        state.extensions = {};
        state.removedExtensions = [at];
      }
      // Undo.
      else if (command.t === 'extension.restore' && !at && state.removedExtensions[0]) {
        state.extensions = { [KEY]: state.removedExtensions[0] };
        state.removedExtensions = [];
      }
      // Browser calls it as the store changes.
      queueMicrotask(() => extensions.reconcile());
    },
    profileSession: () => session as never,
    root: '/ext',
    preloadPath: 'unused',
    unpackWorkerPath: 'unused',
    webStore: {
      check: async (asked: { id: string; version?: string }[]) => {
        await wait();
        return asked.map(({ id }) => ({ id, status: 'ok', version: `${served}.0`, codebase: 'x', sha256: null }));
      },
      download: async () => {
        const rules = sim.rng.chance(0.4);
        await wait(sim.rng.chance(0.1) ? 5_000 : 600);
        if (sim.rng.chance(0.05)) throw new Error('no network');
        return { rules };
      },
    },
    windows: () => [],
    windowById: () => undefined,
    lastWindow: () => undefined,
    liveTabs: () => [],
    toast: (_w: string, message: string) => said.push(message),
    changed: () => undefined,
  } as never);
  const record = () => state.extensions[KEY];
  return { engine, extensions, session, record, state, said, publish: () => ++served };
}

const OPS = ['install', 'check', 'remove', 'undo', 'proxy', 'reload', 'advance', 'advance', 'advance', 'pin', 'ads'] as const;

describe('an extension’s loads, unloads and folders, in any order', () => {
  it('one at a time, and what’s loaded in the end is what’s installed, from a folder that’s whole', { timeout: 60_000 }, async () => {
    const quiet = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'info')].map((spy) => spy.mockImplementation(() => undefined));
    try {
      await forSeeds(400, async (sim) => {
        const t = world(sim);
        const running: Promise<unknown>[] = [];
        for (let step = 0; step < 14; step++) {
          const op = sim.rng.pick(OPS);
          sim.log(`${step} ${op} (installed ${t.record()?.version ?? 'no'}, loaded ${t.engine.loaded?.version ?? 'no'})`);
          if (op === 'install') running.push(t.extensions.install('default', ID));
          else if (op === 'check') {
            if (sim.rng.chance(0.8)) t.publish();
            running.push(t.extensions.checkForUpdates());
          } else if (op === 'remove' && t.record()) t.extensions.remove('default', ID);
          else if (op === 'undo' && t.state.removedExtensions[0] && !t.record()) {
            t.state.extensions = { [KEY]: t.state.removedExtensions[0] };
            t.state.removedExtensions = [];
            t.extensions.reconcile();
          } else if (op === 'proxy') {
            const taking = new Promise<void>((done) => setTimeout(done, sim.rng.latency(1_500))).then(() => {
              if (proxy.taking === taking) proxy.taking = null;
            });
            proxy.taking = taking;
            running.push(t.extensions.restartIn(t.session as never));
          } else if (op === 'ads') t.engine.turnAds(!t.engine.adsIn);
          else if (op === 'reload') t.engine.reload();
          else if (op === 'pin' && t.record()) t.state.extensions = { [KEY]: { ...t.record()!, pinned: !t.record()!.pinned } };
          await sim.advance(sim.rng.latency(op === 'advance' ? 3_000 : 60));
          invariant(t.engine.overlaps.length === 0, `Chord never loads it while it's loading it: ${t.engine.overlaps.join(', ')}`);
        }
        await sim.settle(60_000);
        await Promise.allSettled(running);
        await sim.settle(60_000);
        const now = t.record();
        const { loaded } = t.engine;
        sim.log(`end: installed ${now ? `${now.version} in ${disk.norm(now.path)}` : 'no'}, loaded ${loaded?.path ?? 'no'}`);
        invariant(t.engine.inFlight === 0, 'nothing still loading');
        invariant(t.engine.torn.filter((l) => l.startsWith('load ')).length === 0, `Chord never loads a folder that's gone or going: ${t.engine.torn.join(', ')}`);
        if (!now) return invariant(loaded === null, `removed, and not loaded: ${loaded?.path}`);
        invariant(disk.folders.has(disk.norm(now.path)), `its folder is there: ${now.path}`);
        const couldnt = (t.extensions as unknown as { unloadable: Set<string> }).unloadable.has(KEY);
        if (!loaded) return invariant(couldnt, 'installed, and not loaded though nothing says it won’t');
        invariant(loaded.path === disk.norm(now.path), `what's loaded is the installed version: ${loaded.path}, not ${now.path}`);
      });
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });
});
