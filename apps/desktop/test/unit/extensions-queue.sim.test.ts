/**
 * Two extensions', and one of them in a second profile, loads, unloads and folders (main/extensions/index.ts, host.ts) through hundreds of random orders of what can
 * happen to them: added, updated, removed, Undo, their session's proxy changed, one loaded again by itself
 * (`chrome.runtime.reload()`, which Electron does without Chord, and which can fail), a proxy that's slow to take, downloads and
 * loads that are slow or fail, versions that ask for more (#591), a yes or a no to them and to adding one, and Chord quit in the middle of any
 * of it and launched again. The real Extensions and ExtensionHost, over a stand-in Electron and a disk in memory. The template: sim-kit.ts.
 */
import type { Command, InstalledExtension, State } from '@chord/core';
import { agreedTo, isNothing, moreThan, NONE, requiredAccess, together, type ExtensionAccess } from '@chord/core/extension-access';
import { EventEmitter } from 'node:events';
import { describe, it, vi } from 'vitest';
import { forSeeds, invariant, type Sim } from './sim-kit';

/** More with SIM_SEEDS, by hand. */
const SEEDS = Number(process.env['SIM_SEEDS']) || 600;

/** The disk: each folder with its manifest. Paths with forward slashes, without a drive. */
const disk = vi.hoisted(() => {
  const folders = new Map<string, { manifest: Record<string, unknown>; going: boolean }>();
  const norm = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
  return { folders, norm, slow: async (): Promise<void> => undefined, log: (_line: string): void => undefined, unpacking: (_dest: string, _asks: object): void => undefined };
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
  // What launch sweeps: profiles, extensions, versions.
  readdir: async (dir: string, as?: { withFileTypes: boolean }) => {
    const at = `${disk.norm(dir)}/`;
    const names = [...new Set([...disk.folders.keys()].filter((path) => path.startsWith(at)).map((path) => path.slice(at.length).split('/')[0]!))];
    return as ? names.map((name) => ({ name, isDirectory: () => true })) : names;
  },
  cp: async () => undefined,
  // Gone a file at a time: what's being deleted can't be loaded whole.
  rm: async (path: string) => {
    const folder = disk.folders.get(disk.norm(path));
    if (folder) folder.going = true;
    disk.log(`  disk: deleting ${disk.norm(path)}`);
    await disk.slow();
    disk.folders.delete(disk.norm(path));
  },
}));
vi.mock('../../src/main/extensions/unpack', () => ({
  unpackInWorker: async (_worker: string, { id, dest, version, crx }: { id: string; dest: string; version: string; crx: { rules: boolean; asks: object } }) => {
    disk.unpacking(dest, crx.asks);
    await disk.slow();
    disk.folders.set(disk.norm(dest), { manifest: manifest(id, version, crx.rules, crx.asks), going: false });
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
vi.mock('@chord/chrome-extensions', () => ({ 
  ElectronChromeExtensions: class extends EventEmitter {
    private readonly engine: Engine;
    constructor({ session }: { session: { extensions: Engine } }) {
      super();
      this.engine = session.extensions;
    }
    getActionState = () => ({ actions: [] });
    dispatchRuntimeInstalled = (id: string) => this.engine.hear(id);
    addTab() {}
    selectTab() {}
  },
}));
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

const IDS = ['a'.repeat(32), 'b'.repeat(32)] as const;
/** An extension in a profile: one of them is in two, each with its own session, folder and version. */
interface Unit {
  name: string;
  profileId: string;
  id: string;
  key: string;
}
const UNITS = [
  ['a', 'default', IDS[0]],
  ['b', 'default', IDS[1]],
  ['a in work', 'work', IDS[0]],
].map(([name, profileId, id]): Unit => ({ name: name!, profileId: profileId!, id: id!, key: `${profileId!}:${id!}` }));
const PROFILES = ['default', 'work'] as const;
const unitOf = (profileId: string, id: string) => UNITS.find((u) => u.profileId === profileId && u.id === id)!;
/** What a version can ask for: in no order, so each can be less, more, or the same in other words. */
const ASKS = [{}, { host_permissions: ['https://a.example/*'] }, { host_permissions: ['https://a.example/x', 'https://b.example/*'] }, { permissions: ['cookies'] }, { host_permissions: ['<all_urls>'], permissions: ['tabs'] }] as const;
function manifest(id: string, version: string, rules: boolean, asks: object): Record<string, unknown> {
  return { ...asks, id, manifest_version: 3, name: 'Fixture', version, background: { service_worker: 'sw.js' }, ...(rules ? { declarative_net_request: { rule_resources: [{ id: 'ads', enabled: true, path: 'r.json' }] } } : {}) };
}

const { Extensions } = await import('../../src/main/extensions/index');

interface Loaded {
  id: string;
  path: string;
  name: string;
  version: string;
  manifest: Record<string, unknown>;
  /** Since when its worker can run (Chromium may start it before it says the load is done), whether it came in by itself, and whether Chord has started its worker. */
  at: number;
  itself: boolean;
  worker: boolean;
}

/** Electron's `session.extensions`: loads take a while, and what's loaded is what the folder was. */
class Engine extends EventEmitter {
  /** What went wrong inside a call of Chord's: looked at after each step. Thrown there, Chord's own catches would take it for an update that failed. */
  readonly wrong: string[] = [];
  never(ok: boolean, what: string) {
    if (!ok) this.wrong.push(what);
  }
  readonly loaded = new Map<string, Loaded>();
  /** Out by themselves: `getExtension` still answers for these, whether or not they come in again (measured in Electron 45.6). */
  readonly out = new Map<string, Loaded>();
  /** Chord's loads under way, and any there were two of at once. */
  readonly inFlight = new Map<string, number>();
  readonly overlaps: string[] = [];
  /** Chord's own ad blocking, in the same session and not of the host's: loaded and taken out by others. */
  ads = { id: 'p'.repeat(32), name: 'Blocking', version: '1', path: '/ads', url: '', manifest: {} };
  adsIn = false;
  /** It goes in or out, as ad blocking is turned on and off. */
  turnAds(on: boolean) {
    this.adsIn = on;
    this.say(on ? 'extension-loaded' : 'extension-unloaded', this.ads);
  }
  /** Loads from a folder that was being deleted, or wasn't there. */
  readonly torn: string[] = [];
  constructor(
    private readonly sim: Sim,
    private readonly calm: () => boolean,
  ) {
    super();
  }
  private saying = false;
  private say(event: string, ext: unknown) {
    this.saying = true;
    this.emit(event, {}, ext);
    this.saying = false;
  }
  getExtension = (id: string) => (id === this.ads.id ? (this.adsIn ? this.ads : null) : (this.loaded.get(id) ?? this.out.get(id) ?? null));
  getAllExtensions = () => [...this.loaded.values(), ...this.out.values()];
  /** What you've said yes to, by the test's own count: nothing else of an extension's is ever loaded. */
  mayLoad: (id: string, asks: ExtensionAccess) => boolean = () => true;
  private put(path: string, { manifest }: { manifest: Record<string, unknown> }, since = Date.now(), itself = false) {
    // An old one that loads itself again, as what's agreed to has shrunk: not Chord's doing, and it's put right.
    if (!itself) this.never(this.mayLoad(String(manifest['id']), requiredAccess(manifest)), `something runs that asks for what you haven't said yes to: ${path}`);
    const ext: Loaded = { id: String(manifest['id']), path, name: String(manifest['name']), version: String(manifest['version']), manifest, at: since, itself, worker: false };
    this.take(ext.id);
    this.out.delete(ext.id);
    this.loaded.set(ext.id, ext);
    this.say('extension-loaded', ext);
    return ext;
  }
  private take(id: string) {
    const was = this.loaded.get(id);
    if (!was) return;
    this.loaded.delete(id);
    this.say('extension-unloaded', was);
  }
  private async read(path: string, by: string) {
    const at = disk.norm(path);
    // Itself again takes 2 to 5 ms in Electron (measured, 25,000 rules in it); on a busy disk, longer.
    const ms = by === 'reload' && this.sim.rng.chance(0.8) ? this.sim.rng.int(6) : this.sim.rng.int(400);
    // Its files are read somewhere on the way, and it's in at the end.
    const read = this.sim.rng.int(ms + 1);
    await new Promise((done) => setTimeout(done, read));
    const folder = disk.folders.get(at);
    if (!folder || folder.going) {
      this.torn.push(`${by} ${at}${folder ? ' as it was deleted' : ' gone'}`);
      throw new Error(`Extension directory not found: ${at}`);
    }
    const since = Date.now();
    await new Promise((done) => setTimeout(done, ms - read));
    return { at, folder, since };
  }
  loadExtension = async (path: string) => {
    const id = IDS.find((i) => path.includes(i))!;
    const now = (this.inFlight.get(id) ?? 0) + 1;
    this.inFlight.set(id, now);
    const there = this.loaded.get(id);
    if (there && !there.itself) this.overlaps.push(`load ${disk.norm(path)} over ${there.path}`);
    if (now > 1) this.overlaps.push(`load ${disk.norm(path)}`);
    this.sim.log(`  engine: load ${disk.norm(path)}`);
    try {
      const { at, folder, since } = await this.read(path, 'load');
      if (!this.calm() && this.sim.rng.chance(0.04)) throw new Error('would not load');
      this.sim.log(`  engine: loaded ${at}`);
      return this.put(at, folder, since);
    } finally {
      this.inFlight.set(id, this.inFlight.get(id)! - 1);
    }
  };
  removeExtension = (id: string) => {
    this.never(!this.saying, 'taken out in the middle of Electron saying it came or went: that ends the browser');
    this.never(id !== this.ads.id, 'Chord’s ad blocking was taken out by this');
    this.sim.log(`  engine: out ${this.loaded.get(id)?.path ?? 'already'}`);
    this.out.delete(id);
    this.take(id);
  };
  /** `chrome.runtime.reload()`: out at once, and in again from its folder, without Chord. A folder that's gone, or can't be read for now: not in again, and no word. */
  reload(id: string) {
    const ext = this.loaded.get(id);
    if (!ext || ext.name === 'Rules') return;
    this.sim.log(`  engine: the extension reloads itself from ${ext.path}`);
    this.out.set(id, ext);
    this.take(id);
    const refused = this.sim.rng.chance(0.15);
    this.read(ext.path, 'reload').then(
      ({ at, folder, since }) => {
        this.sim.log(`  engine: ${refused ? 'could not be read again' : 'reloaded'} ${at}`);
        if (!refused) this.put(at, folder, since, true);
      },
      () => undefined,
    );
  }
  /** A load's worker, started: it can fail at first, four times at most (Chord gives up after 15 s). */
  private readonly unlucky = new WeakMap<Loaded, number>();
  startWorker = async (scope: string) => {
    const ext = this.loaded.get(new URL(scope).host);
    await new Promise((done) => setTimeout(done, this.sim.rng.latency(100)));
    if (!ext || this.loaded.get(ext.id) !== ext) throw new Error('no registration');
    const failed = this.unlucky.get(ext) ?? 0;
    this.unlucky.set(ext, failed + 1);
    if (failed < 4 && this.sim.rng.chance(0.2)) throw new Error('no registration');
    ext.worker = true;
  };
  /** `runtime.onInstalled`, sent to whatever is loaded: heard if its worker runs. */
  hear = async (id: string) => {
    await new Promise((done) => setTimeout(done, this.sim.rng.latency(100)));
    return this.loaded.get(id)?.worker === true;
  };
}

/** You're in it, or not, at each look. */
const WINDOW = { id: 'w1', isPrivate: false, window: { isFocused: () => WINDOW.focused() }, focused: () => true };

function world(sim: Sim) {
  WINDOW.focused = () => sim.rng.chance(0.7);
  disk.folders.clear();
  proxy.taking = null;
  const wait = (max?: number) => new Promise<void>((done) => setTimeout(done, sim.rng.latency(max)));
  disk.slow = () => new Promise<void>((done) => setTimeout(done, sim.rng.int(150)));
  disk.log = (line) => sim.log(line);
  disk.unpacking = (dest, asks) => {
    const [, , profileId, id] = disk.norm(dest).split('/');
    const u = unitOf(profileId!, id!);
    if (t.adding(u)) t.unpacked.set(u.key, [...(t.unpacked.get(u.key) ?? []), JSON.stringify(requiredAccess(asks as Record<string, unknown>))]);
  };
  page.answer = async () => {
    await wait(sim.rng.chance(0.05) ? 8_000 : 200);
    return {};
  };
  const state = { extensions: {} as Record<string, InstalledExtension>, removedExtensions: [] as InstalledExtension[], settings: {}, windows: {}, chords: {}, nodes: {} };
  let served = 1;
  const t = {
    state,
    engines: new Map<string, Engine>(),
    sessions: new Map<string, { extensions: Engine }>(),
    extensions: undefined as unknown as InstanceType<typeof Extensions>,
    /** What's been asked of the Chord that runs now. */
    running: [] as Promise<unknown>[],
    /** When each session's route last began to change, or had changed. */
    routed: new Map<string, number>(),
    record: (u: Unit) => state.extensions[u.key],
    /** What's loaded of it. */
    loaded: (u: Unit) => t.engines.get(u.profileId)!.loaded.get(u.id),
    /** What went wrong, in any session. */
    wrong: () => [...t.engines.values()].flatMap((e) => [...e.wrong, ...e.overlaps.map((l) => `Chord loaded it while it was loading it, or over one it loaded: ${l}`)]).join('; '),
    /** Nothing fails any more: the network, the store and the loads all work. */
    calm: false,
    /** What's on the disk of what's installed, with what you'd said yes to by then: Chord killed starts with that. */
    written: { extensions: {} as Record<string, InstalledExtension>, yes: new Map<string, ExtensionAccess>() },
    write: () => void (t.written = { extensions: state.extensions, yes: new Map(t.yes) }),
    /** What each version has, whoever gets it. */
    packages: new Map<string, { rules: boolean; asks: object }>(),
    publish: () => ++served,
    newest: () => `${served}.0`,
    /** What you've said yes to having, for each: as it was added, or on a card. Removed, it's nothing, until Undo. */
    yes: new Map<string, ExtensionAccess>(),
    removed: new Map<string, ExtensionAccess>(),
    /** Removed with a turn under way, which can still load it, and then takes it out again. */
    leaving: new Set<string>(),
    mayHave: (key: string) => together(t.yes.get(key) ?? NONE, t.leaving.has(key) ? t.removed.get(key)! : NONE),
    adding: (u: Unit) => (t.extensions as unknown as { installing: Map<string, unknown> }).installing.has(u.key),
    /** The card as you add one: your answer, and what it was about. */
    answerAdd(add: boolean) {
      const { adding } = t.extensions;
      const card = adding.cardFor(WINDOW.id);
      if (!card) return;
      const [{ extension }] = (adding as unknown as { waiting: { extension: { profileId: string; id: string; asks: ExtensionAccess } }[] }).waiting as [{ extension: { profileId: string; id: string; asks: ExtensionAccess } }];
      const { key } = unitOf(extension.profileId, extension.id);
      t.engines.get(extension.profileId)!.never(t.unpacked.get(key)?.includes(JSON.stringify(extension.asks)) === true, `a card for what no package of it asks for: ${key}`);
      if (add) t.yes.set(key, together(t.yes.get(key) ?? NONE, extension.asks));
      sim.log(`  ${add ? 'added' : 'no thanks'}: ${key}`);
      adding.respond(WINDOW.id, card.id, add ? 'add' : 'cancel');
    },
    /** What each package that was unpacked as one was being added asks for, by its own manifest: an update's can be among them (Undo). */
    unpacked: new Map<string, string[]>(),
    card: () => (t.extensions.held as unknown as { cards: Map<string, { id: number; key: string; asks: ExtensionAccess }> }).cards.get(WINDOW.id),
    going: (u: Unit) => (t.extensions.held as unknown as { going: Set<string> }).going.has(u.key),
    undo(u: Unit) {
      const removed = state.removedExtensions.find((e) => e.id === u.id && e.profileId === u.profileId);
      if (!removed || t.record(u)) return;
      state.extensions = { ...state.extensions, [u.key]: removed };
      t.yes.set(u.key, together(t.yes.get(u.key) ?? NONE, t.removed.get(u.key)!));
      state.removedExtensions = state.removedExtensions.filter((e) => e !== removed);
      t.extensions.reconcile();
    },
    launch() {
      for (const profileId of PROFILES) {
        const engine = new Engine(sim, () => t.calm);
        engine.mayLoad = (id, asks) => isNothing(moreThan(t.mayHave(unitOf(profileId, id).key), asks));
        t.engines.set(profileId, engine);
        t.sessions.set(profileId, { extensions: engine, serviceWorkers: { startWorkerForScope: engine.startWorker }, isPersistent: () => true } as never);
      }
      const extensions: InstanceType<typeof Extensions> = new Extensions({
        state: () => state as unknown as State,
        dispatch: (command: Command) => {
          sim.log(`  store: ${command.t} ${command.t === 'extension.record' ? `${command.extension.version} in ${disk.norm(command.extension.path)}` : ''}`);
          if (command.t === 'extension.record') {
            const { id, profileId, version, path } = command.extension;
            const u = unitOf(profileId, id);
            // What's agreed to is what the version that's in asks for: less than before, too.
            if (t.record(u)?.version !== version || t.record(u)?.path !== path) {
              const asks = requiredAccess(disk.folders.get(disk.norm(path))!.manifest);
              t.engines.get(profileId)!.never(isNothing(moreThan(t.yes.get(u.key) ?? NONE, asks)), `put in without a yes: ${u.name} ${version}`);
              t.yes.set(u.key, asks);
            }
          }
          if (command.t === 'extension.record') state.extensions = { ...state.extensions, [unitOf(command.extension.profileId, command.extension.id).key]: command.extension };
          else if (command.t === 'extension.forget') {
            const { key } = unitOf(command.profileId, command.id);
            t.removed.set(key, t.yes.get(key) ?? NONE);
            t.yes.delete(key);
            const turn = (extensions as unknown as { turns: { last: Map<string, Promise<unknown>> } }).turns.last.get(key);
            if (turn) {
              t.leaving.add(key);
              void turn.then(() => t.leaving.delete(key));
            }
            const { [unitOf(command.profileId, command.id).key]: gone, ...others } = state.extensions;
            state.extensions = others;
            if (gone) state.removedExtensions = [...state.removedExtensions.filter((e) => e.id !== gone.id || e.profileId !== gone.profileId), gone];
          }
          setTimeout(() => t.write(), 250);
          // Browser calls it as the store changes.
          queueMicrotask(() => extensions.reconcile());
        },
        profileSession: (profileId: string) => t.sessions.get(profileId) as never,
        root: '/ext',
        preloadPath: 'unused',
        unpackWorkerPath: 'unused',
        webStore: {
          check: async (asked: { id: string; version?: string }[]) => {
            await wait();
            // An answer names the extension and nothing more. Asked of one twice at once, it answers of one.
            return IDS.flatMap((id) => {
              const one = asked.find((a) => a.id === id);
              if (!one) return [];
              if (!t.calm && sim.rng.chance(0.05)) return [{ id, status: 'error-internal', version: null, codebase: null, sha256: null }];
              return [one.version === `${served}.0` ? { id, status: 'noupdate', version: null, codebase: null, sha256: null } : { id, status: 'ok', version: `${served}.0`, codebase: 'x', sha256: null }];
            });
          },
          download: async ({ id, version }: { id: string; version: string }) => {
            const waits = (u: Unit) => t.record(u)?.access?.held?.version === version && !t.adding(u) && !t.going(u);
            t.engines.get('default')!.never(UNITS.some((u) => u.id === id && !waits(u) && (t.adding(u) || t.record(u))), `downloaded again as it waits for you: ${version}`);
            const name = `${id}@${version}`;
            const has = t.packages.get(name) ?? { rules: sim.rng.chance(0.4), asks: sim.rng.pick(ASKS) };
            t.packages.set(name, has);
            await wait(sim.rng.chance(0.1) ? 5_000 : 600);
            if (!t.calm && sim.rng.chance(0.1)) throw new Error('no network');
            return has;
          },
        },
        windows: () => [],
        windowById: () => WINDOW,
        lastWindow: () => WINDOW,
        liveTabs: () => [],
        toast: () => sim.rng.chance(0.9),
        cardsChanged: () => undefined,
        showCard: () => undefined,
        language: () => 'en-US',
        saved: async () => {
          await wait(400);
          if (!t.calm && sim.rng.chance(0.1)) return false;
          t.write();
          return true;
        },
        changed: () => undefined,
      } as never);
      Object.assign(t, { extensions });
      t.running = [extensions.start()];
    },
    /** Chord's gone in the middle of whatever it was doing, and what was still to Undo with it; it's launched again. */
    async quit() {
      invariant(!t.wrong(), t.wrong());
      t.extensions.closePages();
      t.extensions.stop();
      // What it's in the middle of now sets its timers first: none is left of it.
      await sim.advance(0);
      const now = Date.now();
      vi.clearAllTimers();
      // Which puts the clock back too.
      vi.setSystemTime(now);
      proxy.taking = null;
      state.removedExtensions = [];
      // Quit, everything's written. Killed, it isn't.
      if (sim.rng.chance(0.5)) t.write();
      else sim.log('  killed');
      state.extensions = t.written.extensions;
      t.yes = new Map(t.written.yes);
      t.leaving.clear();
      t.launch();
    },
  };
  // Some are there from before.
  for (const { profileId, id, key } of UNITS) {
    if (sim.rng.chance(0.5)) continue;
    const path = `/ext/${profileId}/${id}/1.0_0`;
    disk.folders.set(path, { manifest: manifest(id, '1.0', sim.rng.chance(0.4), sim.rng.pick(ASKS)), going: false });
    t.yes.set(key, requiredAccess(disk.folders.get(path)!.manifest));
    state.extensions[key] = { id, profileId, name: 'Fixture', version: '1.0', source: 'store', path, notifiedVersion: '1.0', access: { ...agreedTo(NONE), before: true }, pinned: true, installedAt: 1, updatedAt: 1 };
  }
  t.write();
  t.launch();
  return t;
}

const OPS = ['install', 'check', 'remove', 'undo', 'proxy', 'reload', 'advance', 'pin', 'ads', 'quit', 'review', 'yes', 'yes', 'no', 'add', 'add', 'no thanks'] as const;

describe('extensions’ loads, unloads and folders, in any order', () => {
  it('one at a time, and what’s loaded in the end is what’s installed, from a folder that’s whole', { timeout: 600_000 }, async () => {
    const quiet = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'info')].map((spy) => spy.mockImplementation(() => undefined));
    try {
      await forSeeds(SEEDS, async (sim) => {
        const t = world(sim);
        const inside = () => t.extensions as unknown as { unloadable: Set<string>; turns: { last: Map<string, unknown> }; starting: boolean };
        // Only some of it in each, and often to one of them: that's when things land in the middle of each other.
        const ops = OPS.filter(() => sim.rng.chance(0.6));
        const one = sim.rng.chance(0.6);
        for (let step = 0; step < 30 && ops.length; step++) {
          const op = sim.rng.pick(ops);
          const u = one ? UNITS[0]! : sim.rng.pick(UNITS);
          const engine = t.engines.get(u.profileId)!;
          sim.log(`${step} ${op} ${u.name} (installed ${t.record(u)?.version ?? 'no'}, loaded ${t.loaded(u)?.version ?? 'no'})`);
          if (op === 'install') t.running.push(t.extensions.install(u.profileId, u.id));
          else if (op === 'check') {
            if (sim.rng.chance(0.8)) t.publish();
            t.running.push(t.extensions.checkForUpdates());
          } else if (op === 'remove' && t.record(u)) {
            t.extensions.remove(u.profileId, u.id);
            invariant(!t.loaded(u), 'removed: out at once, whatever is under way');
          } else if (op === 'undo') t.undo(u);
          else if (op === 'proxy') {
            const taking = new Promise<void>((done) => setTimeout(done, sim.rng.latency(1_500))).then(() => {
              if (proxy.taking !== taking) return;
              proxy.taking = null;
              t.routed.set(u.profileId, Date.now());
            });
            proxy.taking = taking;
            t.routed.set(u.profileId, Date.now());
            const idle = UNITS.filter((i) => i.profileId === u.profileId && t.record(i) && !inside().starting && !inside().turns.last.has(i.key));
            t.running.push(t.extensions.restartIn(t.sessions.get(u.profileId) as never));
            for (const i of idle) invariant(!t.loaded(i), `a new route: ${i.name} is out at once, whatever the other is doing`);
          } else if (op === 'ads') engine.turnAds(!engine.adsIn);
          else if (op === 'reload') engine.reload(u.id);
          else if (op === 'add' || op === 'no thanks') t.answerAdd(op === 'add');
          else if (op === 'review') t.extensions.held.review(u.profileId, u.id);
          else if (op === 'yes' || op === 'no') {
            if (!t.card()) t.extensions.held.review(u.profileId, u.id);
            // As it's drawn before it's answered.
            const shown = t.extensions.held.cardFor(WINDOW.id);
            const card = t.card();
            if (shown && card) {
              if (op === 'yes') t.yes.set(card.key, together(t.yes.get(card.key)!, card.asks));
              t.running.push(t.extensions.held.answer(WINDOW.id, shown.id, op === 'yes'));
            }
          }
          else if (op === 'pin' && t.record(u)) t.state.extensions = { ...t.state.extensions, [u.key]: { ...t.record(u)!, pinned: !t.record(u)!.pinned } };
          else if (op === 'quit' && sim.rng.chance(0.5)) await t.quit();
          await sim.advance(sim.rng.chance(0.15) ? sim.rng.int(6_000) : sim.rng.int(120));
          invariant(!t.wrong(), t.wrong());
        }
        await sim.settle(60_000);
        // Whatever still waits for you is answered, one way or the other.
        for (let i = 0; i < 10; i++) {
          t.answerAdd(sim.rng.chance(0.5));
          await sim.settle(20_000);
        }
        let answered = false;
        void Promise.allSettled(t.running).then(() => (answered = true));
        await sim.settle(60_000);
        invariant(answered, 'whatever was asked is answered');
        // Once nothing fails any more, each is at the newest, or its update waits for you: none is left behind.
        t.calm = true;
        for (let i = 0; i < 5; i++) {
          void t.extensions.checkForUpdates();
          await sim.settle(60_000);
        }
        invariant(!t.wrong(), t.wrong());
        for (const { inFlight, torn } of t.engines.values()) {
          invariant([...inFlight.values()].every((n) => n === 0), 'nothing still loading');
          invariant(torn.filter((l) => l.startsWith('load ')).length === 0, `Chord never loads a folder that's gone or going: ${torn.join(', ')}`);
        }
        for (const u of UNITS) {
          const now = t.record(u);
          const loaded = t.loaded(u);
          sim.log(`end: ${u.name} installed ${now ? `${now.version} in ${disk.norm(now.path)}` : 'no'}, loaded ${loaded?.path ?? 'no'}`);
          if (!now) {
            invariant(!loaded, `removed, and not loaded: ${loaded?.path}`);
            continue;
          }
          invariant(disk.folders.get(disk.norm(now.path))?.going === false, `its folder is there, and whole: ${now.path}`);
          if (!loaded) {
            invariant(inside().unloadable.has(u.key), 'installed, and not loaded though nothing says it won’t');
            continue;
          }
          invariant(loaded.path === disk.norm(now.path), `what's loaded is the installed version: ${loaded.path}, not ${now.path}`);
          invariant(loaded.at >= (t.routed.get(u.profileId) ?? 0), 'it runs by the route there is now: loaded since it changed');
          invariant(loaded.worker, 'its worker was started, however it came in');
          const held = now.access?.held;
          invariant(now.version === t.newest() || held?.version === t.newest(), `at the newest, or it waits for you: ${u.name} at ${now.version}, waiting ${held?.version ?? 'none'}, the store has ${t.newest()}`);
          invariant(!isNothing(now.access!.agreed) || isNothing(requiredAccess(loaded.manifest)), 'what it has is what was agreed to');
          invariant(isNothing(moreThan(now.access!.agreed, requiredAccess(loaded.manifest))), 'nothing it has wasn’t agreed to');
          if (held) invariant(!isNothing(moreThan(now.access!.agreed, held.asks)) && Number(held.version) > Number(now.version), `what waits is newer, and asks for more: ${held.version}`);
          invariant(now.notifiedVersion === now.version, `it heard that it was installed or updated: ${now.notifiedVersion}, not ${now.version}`);
        }
      });
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });
});
