/**
 * Two extensions', and one of them in a second profile, loads, unloads and folders (main/extensions/index.ts, host.ts) through hundreds of random orders of what can
 * happen to them: added, updated, removed, Undo, their session's proxy changed, one loaded again by itself
 * (`chrome.runtime.reload()`, which Electron does without Chord, and which can fail), a proxy that's slow to take, downloads and
 * loads that are slow or fail, versions that ask for more (#591), a yes or a no to them and to adding one, more given while it's used and taken back (#732), a disk that's full for a moment,
 * and Chord quit in the middle of any of it and launched again. The real Extensions and ExtensionHost, over a stand-in Electron and a disk in memory. The template: sim-kit.ts.
 */
import type { Command, InstalledExtension, State } from '@chord/core';
import { accessOf, agreedTo, isNothing, moreThan, NONE, requiredAccess, together, type ExtensionAccess, type Given } from '@chord/core/extension-access';
import { EventEmitter } from 'node:events';
import { describe, it, vi } from 'vitest';
import { forSeeds, invariant, type Sim } from './sim-kit';

/** More with SIM_SEEDS, by hand. */
const SEEDS = Number(process.env['SIM_SEEDS']) || 600;

/** The disk: each folder with its manifest. Paths with forward slashes, without a drive. */
const disk = vi.hoisted(() => {
  const folders = new Map<string, { manifest: Record<string, unknown>; going: boolean }>();
  const norm = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
  /** What the extension in each folder brought itself, whatever has been written there since. */
  const own = new Map<string, Record<string, unknown>>();
  /** Files beside a manifest, on their way to take its place. */
  const next = new Map<string, string>();
  const fill = (path: string, manifest: Record<string, unknown>) => {
    folders.set(path, { manifest, going: false });
    own.set(path, manifest);
  };
  return { folders, own, next, fill, full: (): boolean => false, norm, slow: async (): Promise<void> => undefined, log: (_line: string): void => undefined, unpacking: (_dest: string, _asks: object): void => undefined };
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
    if (disk.next.delete(disk.norm(path)) || /\.chord-(next|was)$/.test(path)) return;
    const folder = disk.folders.get(disk.norm(path));
    if (folder) folder.going = true;
    disk.log(`  disk: deleting ${disk.norm(path)}`);
    await disk.slow();
    disk.folders.delete(disk.norm(path));
  },
  // What Chord writes: a file beside the manifest, and then that in its place, whole.
  open: async (path: string, flags: string) => {
    const at = disk.norm(path);
    const step = async () => {
      await disk.slow();
      if (disk.full()) throw new Error('ENOSPC');
    };
    await step();
    if (flags !== 'wx' || disk.next.has(at)) throw new Error(`EEXIST ${at}`);
    disk.next.set(at, '');
    return { writeFile: async (text: string) => (await step(), void disk.next.set(at, text)), sync: step, close: async () => undefined };
  },
  rename: async (from: string, to: string) => {
    await disk.slow();
    if (disk.full()) throw new Error('ENOSPC');
    const folder = disk.folders.get(disk.norm(to).replace(/\/manifest\.json$/, ''));
    const text = disk.next.get(disk.norm(from));
    if (!folder || text === undefined) throw new Error(`ENOENT ${to}`);
    disk.next.delete(disk.norm(from));
    disk.log(`  disk: wrote ${disk.norm(to)}`);
    folder.manifest = JSON.parse(text) as Record<string, unknown>;
  },
}));
vi.mock('../../src/main/extensions/unpack', () => ({
  unpackInWorker: async (_worker: string, { id, dest, version, crx }: { id: string; dest: string; version: string; crx: { rules: boolean; asks: object } }) => {
    disk.unpacking(dest, crx.asks);
    await disk.slow();
    disk.fill(disk.norm(dest), manifest(id, version, crx.rules, crx.asks));
  },
}));
vi.mock('../../src/main/extensions/rules-only', () => ({
  writeRulesOnly: async (from: string, to: string) => {
    await disk.slow();
    const own = disk.folders.get(disk.norm(from));
    if (!own?.manifest['declarative_net_request']) return false;
    disk.fill(disk.norm(to), { ...own.manifest, name: 'Rules', background: undefined });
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
    getActionState = () => ({ actions: [] }); loadAgain = async (_id: string, load: () => Promise<unknown>) => ({ loaded: await load(), bringBack: async () => [] }); permissionsChanged() {}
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
const ASKS = [{}, { host_permissions: ['https://a.example/*'] }, { host_permissions: ['https://a.example/x', 'https://b.example/*'] }, { permissions: ['cookies'] }, { host_permissions: ['https://a.example/*', 'https://b.example/*'] }, { host_permissions: ['<all_urls>'], permissions: ['tabs'] }] as const;
/** What a version can ask for while it's used, and what it then does ask for. */
const OPTIONAL = [{}, { optional_permissions: ['tabs', 'alarms'] }, { optional_permissions: ['alarms', 'tabs'], optional_host_permissions: ['https://*/*'] }, { optional_permissions: ['alarms', 'tabs'], optional_host_permissions: ['*://*/*'] }] as const;
/** The last is wide: it covers the others' sites, and what some versions require. */
const GIVES: readonly Given[] = [{ sites: ['https://c.example/*'], permissions: [] }, { sites: [], permissions: ['alarms', 'tabs'] }, { sites: ['https://a.example/*', 'https://c.example/*'], permissions: ['alarms'] }, { sites: ['*://*/*'], permissions: [] }];
const WIDE = '*://*/*';
/** What's only a part of what's taken back goes with it. */
const goes = (less: Given) => (less.sites.includes(WIDE) ? { ...less, sites: [...new Set(GIVES.flatMap((g) => g.sites))] } : less);
const textsOf = (given: Given | undefined) => [...(given?.sites ?? []), ...(given?.permissions ?? [])];
const requires = (m: Record<string, unknown>) => [...((m['host_permissions'] as string[] | undefined) ?? []), ...((m['permissions'] as string[] | undefined) ?? [])];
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
  mayLoad: (id: string, path: string, requires: readonly string[]) => boolean = () => true;
  private put(path: string, { manifest }: { manifest: Record<string, unknown> }, since = Date.now(), itself = false) {
    // An old one that loads itself again, as what's agreed to has shrunk: not Chord's doing, and it's put right.
    if (!itself) this.never(this.mayLoad(String(manifest['id']), path, requires(manifest)), `something runs that asks for what you haven't said yes to: ${path}`);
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
    // Now and then longer than Chord waits before it loads the extension itself.
    const ms = by !== 'reload' ? this.sim.rng.int(400) : this.sim.rng.chance(0.75) ? this.sim.rng.int(6) : this.sim.rng.int(this.sim.rng.chance(0.2) ? 6_000 : 400);
    // Its files are read somewhere on the way, and it's in at the end.
    const read = this.sim.rng.int(ms + 1);
    await new Promise((done) => setTimeout(done, read));
    const folder = disk.folders.get(at);
    if (!folder || folder.going) {
      this.torn.push(`${by} ${at}${folder ? ' as it was deleted' : ' gone'}`);
      throw new Error(`Extension directory not found: ${at}`);
    }
    const since = Date.now();
    const { manifest } = folder;
    await new Promise((done) => setTimeout(done, ms - read));
    return { at, folder: { manifest }, since };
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
  disk.own.clear();
  disk.next.clear();
  disk.full = () => {
    const full = !t.calm && sim.rng.chance(0.03);
    if (full) sim.log('  disk: full');
    t.wasFull ||= full;
    return full;
  };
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
    /** Given something, or some of it taken back, and not answered yet: any number at once, each in its turn. */
    changes: new Map<string, { texts: string[]; back: boolean; undone?: boolean }[]>(),
    changing: (key: string, back?: boolean) => (t.changes.get(key) ?? []).filter((c) => back === undefined || c.back === back).flatMap((c) => c.texts),
    /** What it can have that it was given while it's used: what its record says, each change of which is looked at, and what's being changed now. */
    mayHaveGiven: (key: string) => [...textsOf(state.extensions[key]?.access?.given), ...t.changing(key), ...(t.leaving.has(key) ? t.removedGiven.get(key)! : [])],
    removedGiven: new Map<string, string[]>(),
    /** What a give was answered with a no to, and it hasn't been given since. */
    refused: new Map<string, Set<string>>(),
    answeredYes: new Map<string, Set<string>>(),
    /** What a give was answered with a yes to, with nothing changed since: a Chord that's killed starts with it. */
    sure: new Map<string, { path: string; texts: string[] }>(),
    /** And what was taken back with a yes: a Chord that's killed starts without it. */
    gone: new Map<string, string[]>(),
    /** Whether a version asks for nothing but what you've said yes to: what's agreed to, by meaning, and the very things it was given. */
    isAgreed(key: string, asks: ExtensionAccess) {
      const { sites, permissions, unread, devtools } = moreThan(t.mayHave(key), asks);
      const given = t.mayHaveGiven(key);
      return unread.length === 0 && !devtools && [...sites, ...permissions].every((text) => given.includes(text));
    },
    /** Whether its held update has something to ask you still, by its record: you can have given it all that since. A yes on a card is for that one try. */
    stillAsks(u: Unit) {
      const { agreed, given, held } = t.record(u)!.access!;
      const { sites, permissions, unread, devtools } = moreThan(agreed, held!.asks);
      return unread.length > 0 || devtools || [...sites, ...permissions].some((text) => !textsOf(given).includes(text));
    },
    /** What runs has nothing but what it brought and was given, at any moment. One that came in by itself is put right in a turn, or marked for it, or taken out again if it's been removed, till all's `settled`. */
    looked(settled = false) {
      for (const u of UNITS) {
        const loaded = t.loaded(u);
        t.engines.get(u.profileId)!.never(!textsOf(t.record(u)?.access?.given).some((text) => t.refused.get(u.key)?.has(text) && !t.changing(u.key).includes(text)), `its record has what was answered with a no: ${u.name}`);
        if (!loaded || loaded.name === 'Rules') continue;
        const may = [...requires(disk.own.get(loaded.path)!), ...t.mayHaveGiven(u.key)];
        const { turns, hosts } = t.extensions as unknown as { turns: { last: Map<string, unknown> }; hosts: Map<string, { isAgain(id: string): boolean }> };
        const onItsWay = !settled && loaded.itself && (!t.record(u) || turns.last.has(u.key) || hosts.get(u.profileId)!.isAgain(u.id));
        t.engines.get(u.profileId)!.never(requires(loaded.manifest).every((text) => may.includes(text)) || onItsWay, `it has more than it was given: ${u.name}, ${requires(loaded.manifest).join(' ')}, not ${may.join(' ')}`);
      }
    },
    /** The disk was full for a moment: something may have less than its record says. */
    wasFull: false,
    /** Nothing fails any more: the network, the store and the loads all work. */
    calm: false,
    /** What's on the disk of what's installed, with what you'd said yes to by then: Chord killed starts with that. */
    written: { extensions: {} as Record<string, InstalledExtension>, yes: new Map<string, ExtensionAccess>() },
    /** Chord's own file can't be written for a while: tried again till it can. */
    cantWriteUntil: 0,
    write(): boolean {
      if (Date.now() < t.cantWriteUntil) return false;
      t.written = { extensions: state.extensions, yes: new Map(t.yes) };
      return true;
    },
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
    async change(u: Unit, what: Given, back: boolean) {
      const { extensions } = t;
      const one = { texts: textsOf(back ? goes(what) : what), back, undone: false };
      t.sure.delete(u.key);
      t.gone.delete(u.key);
      const all = [...(t.changes.get(u.key) ?? []), one];
      t.changes.set(u.key, all);
      const done = await (back ? extensions.takeBack(u.profileId, u.id, what) : extensions.give(u.profileId, u.id, what));
      // Chord was killed meanwhile.
      if (t.extensions !== extensions) return;
      sim.log(`  ${back ? 'taken back' : 'given'}${done ? '' : ': no'}: ${u.name} ${one.texts.join(' ')}`);
      const rest = t.changes.get(u.key)!;
      const last = rest.at(-1) === one;
      t.changes.set(u.key, rest.filter((c) => c !== one));
      const given = textsOf(t.record(u)?.access?.given);
      // With another after it, it's that one's word.
      const own = t.record(u) ? disk.own.get(disk.norm(t.record(u)!.path))! : {};
      // What it requires isn't given once more.
      const isOwn = (text: string) => requires(own).includes(text) || (text.includes('://') && isNothing(moreThan(requiredAccess(own), accessOf({ patterns: [text], permissions: [] }))));
      // From one that's removed, and Undo brings it as it was: that's a no. Any other no is of the disk alone.
      const went = back && (done || !one.undone);
      // From one that's removed by now, too: Undo brings back what's there.
      const left = textsOf(state.removedExtensions.find((e) => e.id === u.id && e.profileId === u.profileId)?.access?.given);
      if (last && back && done && !t.record(u)) t.engines.get(u.profileId)!.never(!one.texts.some((text) => left.includes(text)), `taken back, and Undo has it: ${u.name}`);
      if (last && t.record(u) && (done || went)) t.engines.get(u.profileId)!.never(one.texts.every((text) => given.includes(text) !== back || (!back && isOwn(text))), `${back ? 'taken back, and still' : 'a yes that isn’t'} in its record: ${u.name}`);
      const refused = t.refused.get(u.key) ?? new Set();
      t.refused.set(u.key, refused);
      // Answered before this one, so it's there whatever comes of this.
      const yesTo = t.answeredYes.get(u.key) ?? new Set(textsOf(state.extensions[u.key]?.access?.given).filter((text) => !one.texts.includes(text)));
      t.answeredYes.set(u.key, yesTo);
      const others = t.changing(u.key);
      for (const text of one.texts) {
        if (back || done || yesTo.has(text) || others.includes(text)) refused.delete(text);
        else refused.add(text);
        // Nothing's taken back from one that's removed: Undo brings it as it was.
        if (went && t.record(u)) yesTo.delete(text);
        else if (done && !back) yesTo.add(text);
      }
      if (last && back && done && t.record(u)) t.gone.set(u.key, one.texts);
      // A yes is for what it runs with, whatever its record says. Out, or loading itself again: it's put right as it comes in.
      const runs = t.loaded(u);
      if (last && !back && done && runs?.itself === false) t.engines.get(u.profileId)!.never(one.texts.every((text) => isNothing(moreThan(requiredAccess(runs.manifest), accessOf({ patterns: text.includes('://') ? [text] : [], permissions: [] }))) && (text.includes('://') || requires(runs.manifest).includes(text))), `a yes, and it runs without it: ${u.name}`);
      // The same for what was taken back: a version that requires it by then keeps it, and that's a no. A wider site it was given is still its, and taken back by itself.
      if (last && back && done && runs?.itself === false) {
        const has = accessOf({ patterns: ((runs.manifest['host_permissions'] as string[] | undefined) ?? []).filter((text) => !given.includes(text)), permissions: [] });
        const still = textsOf(what).filter((text) => (text.includes('://') ? isNothing(moreThan(has, accessOf({ patterns: [text], permissions: [] }))) : requires(runs.manifest).includes(text)));
        t.engines.get(u.profileId)!.never(still.length === 0, `taken back, and it runs with it: ${u.name} ${still.join(' ')}`);
      }
      if (last && !back && done && t.record(u)) t.sure.set(u.key, { path: t.record(u)!.path, texts: given });
      t.looked();
      // It couldn't be written down: tried again.
      if (back && !done && sim.rng.chance(0.5)) t.running.push(t.change(u, what, true));
    },
    card: () => (t.extensions.held as unknown as { cards: Map<string, { id: number; key: string }> }).cards.get(WINDOW.id),
    /** The held update's card as it was last drawn, and what it listed then: a yes is for that alone, whatever's on it by the time you press. */
    drawn: null as { id: number; key: string; lists: ExtensionAccess } | null,
    draw() {
      const shown = t.extensions.held.cardFor(WINDOW.id);
      const key = t.card()?.key;
      const access = key === undefined ? undefined : state.extensions[key]?.access;
      if (!shown || key === undefined || !access?.held) return void (t.drawn = null);
      const more = moreThan(access.agreed, access.held.asks);
      const given = textsOf(access.given);
      t.drawn = { id: shown.id, key, lists: { ...more, sites: more.sites.filter((s) => !given.includes(s)), permissions: more.permissions.filter((p) => !given.includes(p)) } };
    },
    going: (u: Unit) => (t.extensions.held as unknown as { going: Set<string> }).going.has(u.key),
    undo(u: Unit) {
      const removed = state.removedExtensions.find((e) => e.id === u.id && e.profileId === u.profileId);
      if (!removed || t.record(u)) return;
      state.extensions = { ...state.extensions, [u.key]: removed };
      t.yes.set(u.key, together(t.yes.get(u.key) ?? NONE, t.removed.get(u.key)!));
      state.removedExtensions = state.removedExtensions.filter((e) => e !== removed);
      for (const change of t.changes.get(u.key) ?? []) change.undone = true;
      t.extensions.reconcile();
    },
    launch() {
      for (const profileId of PROFILES) {
        const engine = new Engine(sim, () => t.calm);
        engine.mayLoad = (id, path, has) => {
          const { key } = unitOf(profileId, id);
          const own = disk.own.get(path)!;
          return t.isAgreed(key, requiredAccess(own)) && has.every((text) => requires(own).includes(text) || t.mayHaveGiven(key).includes(text));
        };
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
              const asks = requiredAccess(disk.own.get(disk.norm(path))!);
              t.engines.get(profileId)!.never(t.isAgreed(u.key, asks), `put in without a yes: ${u.name} ${version}`);
              t.yes.set(u.key, asks);
              t.engines.get(profileId)!.never(textsOf(command.extension.access?.given).every((text) => textsOf(t.record(u)?.access?.given).includes(text)), `a new version was given what the one before wasn’t: ${u.name}`);
            } else {
              // What it was given changes only as you said: more, or, if that didn't work, not; and less.
              const [was, now] = [t.record(u), command.extension].map((e) => textsOf(e?.access?.given)) as [string[], string[]];
              t.engines.get(profileId)!.never(now.every((text) => was.includes(text) || t.changing(u.key, false).includes(text)), `its record says it was given what it wasn’t: ${u.name}`);
              t.engines.get(profileId)!.never(was.every((text) => now.includes(text) || t.changing(u.key).includes(text)), `its record forgot what it was given: ${u.name}`);
            }
          }
          if (command.t === 'extension.record') state.extensions = { ...state.extensions, [unitOf(command.extension.profileId, command.extension.id).key]: command.extension };
          else if (command.t === 'extension.forget') {
            const { key } = unitOf(command.profileId, command.id);
            t.removed.set(key, t.yes.get(key) ?? NONE);
            t.yes.delete(key);
            t.removedGiven.set(key, textsOf(state.extensions[key]?.access?.given));
            const turn = (extensions as unknown as { turns: { last: Map<string, Promise<unknown>> } }).turns.last.get(key);
            if (turn) {
              t.leaving.add(key);
              void turn.then(() => t.leaving.delete(key));
            }
            const { [unitOf(command.profileId, command.id).key]: gone, ...others } = state.extensions;
            state.extensions = others;
            if (gone) state.removedExtensions = [...state.removedExtensions.filter((e) => e.id !== gone.id || e.profileId !== gone.profileId), gone];
          }
          const write = () => void (t.write() || setTimeout(write, 250));
          setTimeout(write, 250);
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
            const waits = (u: Unit) => t.record(u)?.access?.held?.version === version && t.stillAsks(u) && !t.adding(u) && !t.going(u);
            t.engines.get('default')!.never(UNITS.some((u) => u.id === id && !waits(u) && (t.adding(u) || t.record(u))), `downloaded again as it waits for you: ${version}`);
            const name = `${id}@${version}`;
            const has = t.packages.get(name) ?? { rules: sim.rng.chance(0.4), asks: { ...sim.rng.pick(ASKS), ...sim.rng.pick(OPTIONAL) } };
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
        saved: async () => {
          await wait(400);
          // Removed and back with Undo, in the middle of it.
          const given = sim.rng.chance(0.05) && UNITS.find((u) => t.record(u) && t.changing(u.key, false).length > 0);
          if (given) {
            sim.log(`  removed and back: ${given.name}`);
            // Now and then as it's loading itself again, and can come in before this ends.
            if (sim.rng.chance(0.5)) t.engines.get(given.profileId)!.reload(given.id);
            extensions.remove(given.profileId, given.id);
            t.undo(given);
            await wait();
          }
          if (!t.calm && sim.rng.chance(0.1)) t.cantWriteUntil = Date.now() + sim.rng.int(3_000);
          return t.write();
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
      // What isn't in the record wasn't given, whatever its folder says.
      t.changes.clear();
      t.refused.clear();
      t.answeredYes = new Map(Object.entries(state.extensions).map(([key, e]) => [key, new Set(textsOf(e.access?.given))]));
      for (const [key, { path, texts }] of t.sure) {
        const e = state.extensions[key];
        if (e?.path === path) invariant(texts.every((text) => textsOf(e.access?.given).includes(text)), `a yes that’s gone as Chord was killed: ${key}`);
      }
      t.sure.clear();
      for (const [key, texts] of t.gone) invariant(!textsOf(state.extensions[key]?.access?.given).some((text) => texts.includes(text)), `taken back, and there again as Chord was killed: ${key}`);
      t.gone.clear();
      t.leaving.clear();
      t.drawn = null;
      t.launch();
    },
  };
  // Some are there from before.
  for (const { profileId, id, key } of UNITS) {
    if (sim.rng.chance(0.5)) continue;
    const path = `/ext/${profileId}/${id}/1.0_0`;
    disk.fill(path, manifest(id, '1.0', sim.rng.chance(0.4), { ...sim.rng.pick(ASKS), ...sim.rng.pick(OPTIONAL) }));
    t.yes.set(key, requiredAccess(disk.own.get(path)!));
    state.extensions[key] = { id, profileId, name: 'Fixture', version: '1.0', source: 'store', path, notifiedVersion: '1.0', access: { ...agreedTo(NONE), before: true }, pinned: true, installedAt: 1, updatedAt: 1 };
  }
  t.write();
  t.launch();
  return t;
}

const OPS = ['install', 'check', 'remove', 'undo', 'proxy', 'reload', 'advance', 'pin', 'ads', 'quit', 'review', 'yes', 'yes', 'no', 'add', 'add', 'no thanks', 'give', 'give', 'give', 'take back'] as const;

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
          else if (op === 'give' || op === 'take back') t.running.push(t.change(u, sim.rng.pick(GIVES), op === 'take back'));
          else if (op === 'review') {
            t.extensions.held.review(u.profileId, u.id);
            t.draw();
          }
          else if (op === 'yes' || op === 'no') {
            if (!t.card()) t.extensions.held.review(u.profileId, u.id);
            // Pressed as it was drawn, which can be a while ago: what's on it has changed since, and hasn't been drawn yet.
            if (t.drawn?.key !== t.card()?.key || sim.rng.chance(0.5)) t.draw();
            const { drawn } = t;
            if (drawn) {
              // What you gave it isn't on the card, though the update requires it: taken back as the card is up, or as the update is on its way.
              const of = UNITS.find((i) => i.key === drawn.key)!;
              const asks = t.record(of)?.access?.held?.asks.sites ?? [];
              const listed = GIVES.find((g) => g.sites.some((s) => asks.includes(s) && textsOf(t.record(of)?.access?.given).includes(s)));
              const back = async () => {
                await new Promise((done) => setTimeout(done, sim.rng.latency(600)));
                await t.change(of, listed!, true);
              };
              if (listed && sim.rng.chance(0.3)) {
                t.running.push(t.change(of, listed, true));
                await sim.advance(sim.rng.int(1_000));
              } else if (listed && sim.rng.chance(0.7)) t.running.push(back());
              const counts = t.extensions.held.cardFor(WINDOW.id)?.id === drawn.id;
              t.running.push(t.extensions.held.answer(WINDOW.id, drawn.id, op === 'yes'));
              if (op === 'yes' && counts) t.yes.set(drawn.key, together(t.yes.get(drawn.key)!, drawn.lists));
            }
          }
          else if (op === 'pin' && t.record(u)) t.state.extensions = { ...t.state.extensions, [u.key]: { ...t.record(u)!, pinned: !t.record(u)!.pinned } };
          else if (op === 'quit' && sim.rng.chance(0.5)) await t.quit();
          await sim.advance(sim.rng.chance(0.15) ? sim.rng.int(6_000) : sim.rng.int(120));
          t.looked();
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
        // Before any update, which would put a wrong one right.
        t.looked(true);
        invariant(!t.wrong(), t.wrong());
        // Once nothing fails any more, each is at the newest, or its update waits for you: none is left behind.
        t.calm = true;
        for (let i = 0; i < 5; i++) {
          void t.extensions.checkForUpdates();
          await sim.settle(60_000);
          t.looked(true);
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
          const own = disk.own.get(loaded.path)!;
          invariant(isNothing(moreThan(now.access!.agreed, requiredAccess(own))), 'nothing it has wasn’t agreed to');
          const should = [...new Set([...requires(own), ...textsOf(now.access!.given)])].sort();
          const has = [...new Set(requires(loaded.manifest))].sort();
          invariant(has.every((text) => should.includes(text)), `it has no more than it requires and was given: ${has.join(' ')}, not ${should.join(' ')}`);
          // By meaning: a site that it requires with others isn't put there once more.
          const missing = accessOf({ patterns: should.filter((text) => text.includes('://') && !has.includes(text)), permissions: [] });
          invariant(t.wasFull || (isNothing(moreThan(requiredAccess(loaded.manifest), missing)) && should.every((text) => text.includes('://') || has.includes(text))), `it has all it was given: ${has.join(' ')}, not ${should.join(' ')}`);
          if (held) invariant(t.stillAsks(u), `what waits has something left to ask: ${held.version}`);
          if (held) invariant(!isNothing(moreThan(now.access!.agreed, held.asks)) && Number(held.version) > Number(now.version), `what waits is newer, and asks for more: ${held.version}`);
          invariant(now.notifiedVersion === now.version, `it heard that it was installed or updated: ${now.notifiedVersion}, not ${now.version}`);
        }
      });
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });
});
