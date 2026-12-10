/**
 * Giving an extension what it asks for while it's used, and taking it back (#732; S24's D, E and F): the real Extensions and ExtensionHost, with folders on
 * the disk, over a stand-in for Electron's extensions, which reads them as Electron does. In any order with the rest, and killed at any step:
 * extensions-queue.sim.test.ts.
 */
import type { InstalledExtension } from '@chord/core';
import { agreedTo, NONE, requiredAccess, type Given } from '@chord/core/extension-access';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: true }, BaseWindow: class { static getFocusedWindow = () => pages.front }, BrowserWindow: class extends EventEmitter {
    // A window an extension makes, where it's put (`pages.place`); shown as it says.
    bounds = { ...pages.place };
    shown: boolean;
    webContents = Object.assign(new EventEmitter(), { session: {}, isDestroyed: () => false, getURL: () => '', setWindowOpenHandler: () => undefined, loadURL: async () => undefined });
    constructor(options: { show?: boolean }) {
      super();
      this.shown = options.show !== false;
      pages.made.push(this);
    }
    isDestroyed = () => false;
    isVisible = () => this.shown;
    minimized = false;
    isMinimized = () => this.minimized;
    loadURL = async () => undefined;
    getBounds = () => this.bounds;
    showInactive() {
      this.shown = true;
      this.emit('show');
    }
    setBounds(b: object) {
      this.bounds = { ...this.bounds, ...b };
      this.emit('move');
    }
  }, Menu: {}, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) }, WebContentsView: class {} }));
/** Its open pages: what happens as they come back, and what they're told. What its worker's start waits for. */
const pages = vi.hoisted(() => ({ made: [] as { setBounds(b: object): void; emit(event: string): boolean; shown: boolean; minimized: boolean }[], place: { x: 100, y: 100, width: 400, height: 300 }, back: async (): Promise<void> => undefined, told: [] as string[], worker: async (): Promise<void> => undefined, refused: false, front: null as object | null, popupPage: null as unknown, popup: null as { closed: boolean; options: { cardHasKeys(): boolean } } | null, lib: null as { requestPermissions(extension: { id: string }, permissions: object, asker: object): Promise<boolean>; openActionPopup(details: object): void; selectTab(contents: unknown, window: unknown): void } | null, emitter: null as { emit(event: string, ...args: unknown[]): boolean } | null }));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class extends EventEmitter { constructor(options: never) { super(); pages.lib = options; pages.emitter = this; } getActionState = () => ({ actions: [] }); loadAgain = async (id: string, load: () => Promise<unknown>) => { if (pages.refused) throw new Error(`${id} is being loaded again already`); return { loaded: await load(), bringBack: async () => (await pages.back(), []) }; }; permissionsChanged = (_id: string, how: string, what: object) => void pages.told.push(`${how} ${JSON.stringify(what)}`); dispatchRuntimeInstalled = async () => true; } }));
vi.mock('../../src/main/ipc', () => ({ send: () => {} }));
vi.mock('../../src/main/own-loads', () => ({ onlyOwnLoads: () => undefined }));
vi.mock('../../src/main/extensions/popup', () => ({ ExtensionPopup: class { closed = false; view: { webContents: unknown }; constructor(_w: unknown, readonly options: { cardHasKeys(): boolean; page?: unknown }) { this.view = { webContents: pages.popupPage }; pages.popup = this; } close() { this.closed = true; } } }));
const proxy = vi.hoisted(() => ({ taking: null as Promise<void> | null }));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => proxy.taking } }));
vi.mock('../../src/main/extensions/unpack', () => ({
  unpackInWorker: async (_worker: string, { dest, crx }: { dest: string; crx: object }) => {
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, 'manifest.json'), JSON.stringify(crx));
  },
}));

const { Extensions } = await import('../../src/main/extensions/index');

type Manifest = Record<string, unknown>;
const ID = 'a'.repeat(32);
const KEY = `default:${ID}`;
const OWN = { manifest_version: 3, name: 'Page Helper', version: '1.0', permissions: ['storage'], host_permissions: ['https://have.example/*'], optional_permissions: ['tabs', 'cookies'], optional_host_permissions: ['https://*/*'] };
const WITH_WORKER = { ...OWN, background: { service_worker: 'sw.js' } };
const A: Given = { sites: ['https://a.example/*'], permissions: [] };
const AB: Given = { sites: ['https://a.example/*'], permissions: ['tabs'] };
const WINDOW = { id: 'w1', isPrivate: false, window: { isFocused: () => false, isDestroyed: () => false } };
const ALL: Given = { sites: ['https://a.example/*', 'https://b.example/*'], permissions: ['tabs'] };

const root = mkdtempSync(join(tmpdir(), 'chord-given-'));
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
// Its loads and turns are real promises and timers; a busy machine can take longer than the default 5 s.
vi.setConfig({ testTimeout: 15_000 });
let n = 0;
let said: { mockRestore(): void; mock: { calls: unknown[][] } };
beforeEach(() => {
  proxy.taking = null;
  Object.assign(pages, { back: async () => undefined, told: [], worker: async () => undefined });
  said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => said.mockRestore());

/** One extension, installed and loaded unless `given` and `file` say it was left otherwise. */
async function chord({ given, file = OWN, launch = true, deps = {} }: { given?: Given; file?: Manifest; launch?: boolean; deps?: object } = {}) {
  const dir = join(root, String(++n));
  const path = join(dir, 'default', ID, '1.0_0');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'manifest.json'), JSON.stringify(file));
  const loaded = new Map<string, { id: string; path: string; manifest: Manifest }>();
  const t = {
    path,
    /** What happens, in order. */
    log: [] as string[],
    /** A load that fails, with what's in its manifest then. */
    wontLoad: (_manifest: Manifest): boolean => false,
    saves: true,
    /** How often Settings was told to look. */
    looks: 0,
    /** As the record is written down. */
    saving: (): void => undefined,
    next: null as Manifest | null,
    /** What a download waits for. */
    network: Promise.resolve() as Promise<void>,
    /** As it was removed, for Undo. */
    forgot: undefined as InstalledExtension | undefined,
    state: {
      extensions: { [KEY]: { id: ID, profileId: 'default', name: 'Page Helper', version: '1.0', source: 'store', path, notifiedVersion: '1.0', pinned: true, installedAt: 1, updatedAt: 1, access: { ...agreedTo(requiredAccess(OWN)), ...(given ? { given } : {}) } } } as Record<string, InstalledExtension>,
      settings: {}, windows: {}, chords: {}, nodes: {},
    },
    record: () => t.state.extensions[KEY],
    file: (at = t.record()?.path ?? path) => JSON.parse(readFileSync(join(at, 'manifest.json'), 'utf8')) as Manifest,
    /** What Chromium gives it. */
    has: () => {
      const m = loaded.get(ID)?.manifest;
      return m && [...(m['permissions'] as string[]), ...(m['host_permissions'] as string[])];
    },
    electron: undefined as unknown as EventEmitter,
    /** `chrome.runtime.reload()`, its first half; its answer is the second, with the files as they were when it went. */
    reloads: () => {
      const was = loaded.get(ID)!;
      loaded.delete(ID);
      t.electron.emit('extension-unloaded', {}, was);
      const manifest = t.file(was.path);
      return () => {
        // In over one that Chord has loaded meanwhile.
        if (loaded.has(ID)) t.electron.emit('extension-unloaded', {}, loaded.get(ID));
        loaded.set(ID, { ...was, manifest });
        t.electron.emit('extension-loaded', {}, loaded.get(ID));
      };
    },
    session: undefined as unknown,
    extensions: undefined as unknown as InstanceType<typeof Extensions>,
  };
  t.electron = Object.assign(new EventEmitter(), {
    getExtension: (id: string) => loaded.get(id) ?? null,
    getAllExtensions: () => [...loaded.values()],
    loadExtension: async (from: string) => {
      const manifest = t.file(from);
      await new Promise((resolve) => setTimeout(resolve, 2));
      const fails = t.wontLoad(manifest);
      t.log.push(`load ${(manifest['version'] as string)}${fails ? ' fails' : ''}`);
      if (fails) throw new Error('It won’t load.');
      const ext = { id: ID, path: from, name: 'Page Helper', version: manifest['version'], manifest };
      loaded.set(ID, ext);
      t.electron.emit('extension-loaded', {}, ext);
      return ext;
    },
    removeExtension: (id: string) => {
      const was = loaded.get(id);
      t.log.push('out');
      if (loaded.delete(id)) t.electron.emit('extension-unloaded', {}, was);
    },
  });
  const session = { extensions: t.electron, serviceWorkers: { startWorkerForScope: () => pages.worker() }, isPersistent: () => true };
  t.session = session;
  t.extensions = new Extensions({
    state: () => t.state,
    dispatch: (command: { t: string; extension: InstalledExtension }) => {
      t.log.push(command.t === 'extension.forget' ? 'forgotten' : `record ${JSON.stringify(command.extension.access?.given ?? null)}`);
      if (command.t === 'extension.forget') t.forgot = t.record();
      t.state.extensions = command.t === 'extension.forget' ? {} : { [KEY]: command.extension };
    },
    profileSession: () => session,
    root: dir,
    webStore: {
      check: async (asked: { id: string }[]) => asked.map(({ id }) => (t.next ? { id, status: 'ok', version: t.next['version'], codebase: 'x', sha256: null } : { id, status: 'noupdate' })),
      download: async () => (await t.network, t.next),
    },
    windows: () => [], windowById: () => WINDOW, lastWindow: () => WINDOW, liveTabs: () => [],
    toast: () => true, cardsChanged: () => undefined, showCard: () => undefined, changed: () => void t.looks++,
    saved: async () => {
      await new Promise((resolve) => setTimeout(resolve, 2));
      t.log.push(t.saves ? 'on the disk' : 'not on the disk');
      t.saving();
      return t.saves;
    },
    ...deps,
  } as never);
  if (launch) {
    await t.extensions.start();
    t.extensions.stop();
    t.log.length = 0;
  }
  return t;
}
const OWN_HAS = ['storage', 'https://have.example/*'];
const settled = () => new Promise((resolve) => setTimeout(resolve, 40));

describe('giving', () => {
  it('it has exactly that: out first, then loaded, then written down, and only then is it yes (D2, D3)', async () => {
    const t = await chord();
    expect(await t.extensions.give('default', ID, AB)).toBe(true);
    expect(t.has()).toEqual(['storage', 'tabs', 'https://have.example/*', 'https://a.example/*']);
    expect(t.log).toEqual(['out', 'load 1.0', `record ${JSON.stringify(AB)}`, 'on the disk']);
    // More of it later: both. And what it agreed to as it was added is as it was.
    expect(await t.extensions.give('default', ID, ALL)).toBe(true);
    expect([t.record()!.access, readdirSync(t.path)]).toEqual([{ ...agreedTo(requiredAccess(OWN)), given: ALL }, ['manifest.json']]);
  });

  it.each<[string, Given]>([
    ['what it doesn’t list (D1)', { sites: [], permissions: ['history'] }],
    ['a site it doesn’t list', { sites: ['http://a.example/*'], permissions: [] }],
    ['some of it listed', { sites: ['https://a.example/*'], permissions: ['nativeMessaging'] }],
  ])('%s: no, and it’s never taken out', async (_what, more) => {
    const t = await chord();
    expect([await t.extensions.give('default', ID, more), t.log]).toEqual([false, []]);
  });

  it('what it has already, required or given: a yes, and it’s never taken out (Neon’s S4)', async () => {
    const t = await chord({ file: { ...OWN, optional_permissions: ['storage', 'tabs'] } });
    expect([await t.extensions.give('default', ID, { sites: ['https://have.example/*'], permissions: ['storage'] }), t.log, t.record()!.access!.given]).toEqual([true, [], undefined]);
    await t.extensions.give('default', ID, AB);
    t.log.length = 0;
    expect([await t.extensions.give('default', ID, { sites: ['https://a.example/*', 'https://have.example/*'], permissions: ['tabs'] }), t.log, t.record()!.access!.given]).toEqual([true, [], AB]);
  });

  it('optional is what its own manifest says, not what Chord has written there', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    writeFileSync(join(t.path, 'manifest.json'), JSON.stringify({ ...t.file(), optional_permissions: [] }));
    expect(await t.extensions.give('default', ID, { sites: [], permissions: ['cookies'] })).toBe(false);
  });

  it.each<[string, (t: Awaited<ReturnType<typeof chord>>) => void]>([
    ['it isn’t the store’s (development)', (t) => void (t.state.extensions = { [KEY]: { ...t.record()!, source: 'unpacked' } })],
    ['another profile’s uses its folder too (D4)', (t) => void (t.state.extensions = { ...t.state.extensions, [`Default:${ID}`]: { ...t.record()!, profileId: 'Default' } })],
    ['its manifest can’t be read', (t) => writeFileSync(join(t.path, 'manifest.json'), '{ // not JSON')],
    ['the new manifest can’t be written: before it’s taken out (D3c)', (t) => mkdirSync(join(t.path, 'manifest.json.chord-next', 'x'), { recursive: true })],
    ['it’s loading itself again', (t) => void t.reloads()],
    ['it was removed', (t) => t.extensions.remove('default', ID)],
  ])('%s: no, and nothing’s changed', async (_what, happens) => {
    const t = await chord();
    happens(t);
    t.log.length = 0;
    expect([await t.extensions.give('default', ID, A), t.log]).toEqual([false, []]);
  });

  it('it won’t load with that: it’s back as it was, and nothing was given (D7)', async () => {
    const t = await chord({ given: A, file: { ...OWN, host_permissions: [...OWN.host_permissions, ...A.sites], chord_given: { host_permissions: A.sites } } });
    t.wontLoad = (m) => (m['permissions'] as string[]).includes('tabs');
    expect(await t.extensions.give('default', ID, AB)).toBe(false);
    expect([t.has(), t.record()!.access!.given]).toEqual([[...OWN_HAS, 'https://a.example/*'], A]);
    expect(t.log).toEqual(['out', 'load 1.0 fails', 'load 1.0']);
  });

  it('…and its open pages are brought back all the same, once it’s back as it was (#867 r2, N2)', async () => {
    const t = await chord({ given: A, file: { ...OWN, host_permissions: [...OWN.host_permissions, ...A.sites], chord_given: { host_permissions: A.sites } } });
    t.wontLoad = (m) => (m['permissions'] as string[]).includes('tabs');
    pages.back = async () => void t.log.push('pages back');
    expect(await t.extensions.give('default', ID, AB)).toBe(false);
    expect(t.log).toEqual(['out', 'load 1.0 fails', 'load 1.0', 'pages back']);
  });

  it('it can’t be written down: no, and it’s loaded again without it', async () => {
    const t = await chord();
    t.saves = false;
    expect(await t.extensions.give('default', ID, AB)).toBe(false);
    expect([t.has(), t.record()!.access, t.file()]).toEqual([OWN_HAS, agreedTo(requiredAccess(OWN)), OWN]);
  });

  it('…and there’s no room to write the old manifest again: it’s back in its place all the same (Opus’s S3)', async () => {
    const t = await chord();
    const was = readFileSync(join(t.path, 'manifest.json'), 'utf8');
    t.saves = false;
    t.saving = () => void mkdirSync(join(t.path, 'manifest.json.chord-next', 'x'), { recursive: true });
    expect(await t.extensions.give('default', ID, AB)).toBe(false);
    expect([t.has(), readFileSync(join(t.path, 'manifest.json'), 'utf8')]).toEqual([OWN_HAS, was]);
  });

  it('taken back while its pages can’t be kept going (a load before still holds them): loaded again all the same, as its record says (#867 r1, N3)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    pages.refused = true;
    try {
      expect([await t.extensions.takeBack('default', ID, AB), t.has(), t.record()!.access!.given]).toEqual([true, OWN_HAS, undefined]);
    } finally {
      pages.refused = false;
    }
  });

  it('given while its pages can’t be kept going: given all the same, nothing staged left beside the manifest (#867 r2, S1)', async () => {
    const t = await chord();
    pages.refused = true;
    try {
      expect([await t.extensions.give('default', ID, A), t.has(), t.record()!.access!.given, readdirSync(t.path)]).toEqual([true, [...OWN_HAS, 'https://a.example/*'], A, ['manifest.json']]);
    } finally {
      pages.refused = false;
    }
  });

  it('what’s given and taken back is as Settings shows it then', async () => {
    const t = await chord();
    t.looks = 0;
    await t.extensions.give('default', ID, AB);
    const given = t.looks;
    await t.extensions.takeBack('default', ID, AB);
    expect([given, t.looks]).toEqual([1, 2]);
  });

  it('a turn that takes over its 15 minutes adds to, and takes from, what there is by then', async () => {
    for (const saves of [true, false]) {
      const t = await chord();
      await t.extensions.give('default', ID, { sites: [], permissions: ['tabs'] });
      t.saves = saves;
      // Another turn's, meanwhile: something taken back, and something given.
      t.saving = () => {
        t.saving = () => undefined;
        t.state.extensions = { [KEY]: { ...t.record()!, access: { ...t.record()!.access!, given: { sites: [...(saves ? A.sites : []), 'https://b.example/*'], permissions: [] } } } };
      };
      expect(await t.extensions.give('default', ID, A)).toBe(saves);
      expect(t.record()!.access!.given).toEqual({ sites: [...(saves ? A.sites : []), 'https://b.example/*'], permissions: [] });
    }
  });

  it.each<[string, (t: Awaited<ReturnType<typeof chord>>, gone: () => void) => void]>([
    ['the session’s proxy is waited for', (_t, gone) => void (proxy.taking = new Promise<void>((resolve) => setTimeout(resolve, 5)).then(gone))],
    ['it loads', (t, gone) => void (t.wontLoad = () => (gone(), false))],
    ['it’s written down', (t, gone) => void (t.saving = gone)],
  ])('removed as %s: it stays out, and it’s no', async (_what, as) => {
    const t = await chord();
    as(t, () => t.extensions.remove('default', ID));
    expect(await t.extensions.give('default', ID, AB)).toBe(false);
    await settled();
    expect([t.has(), t.record()]).toEqual([undefined, undefined]);
  });

  it('removed as it loads, with another turn waiting: out as that load ends, and nothing’s written down', async () => {
    const t = await chord();
    t.wontLoad = () => (t.extensions.remove('default', ID), false);
    const given = t.extensions.give('default', ID, AB);
    let over = () => undefined as void;
    void (t.extensions as unknown as { turns: { run(key: string, turn: () => Promise<void>): Promise<void> } }).turns.run(KEY, () => new Promise((resolve) => (over = resolve)));
    expect(await given).toBe(false);
    expect([t.has(), t.log.filter((l) => /record|disk/.test(l))]).toEqual([undefined, []]);
    over();
  });

  it('removed as it’s written down, and then Undo: it hasn’t got what was never said yes to (Neon’s S1)', async () => {
    for (const saves of [true, false]) {
      const t = await chord();
      await t.extensions.give('default', ID, { sites: [], permissions: ['tabs'] });
      let removed: InstalledExtension | undefined;
      t.saves = saves;
      t.saving = () => {
        t.extensions.remove('default', ID);
        removed = t.forgot;
      };
      expect(await t.extensions.give('default', ID, A)).toBe(false);
      t.state.extensions = { [KEY]: removed! };
      t.extensions.reconcile();
      await vi.waitFor(() => expect(t.has()).toEqual(['storage', 'tabs', 'https://have.example/*']), 5_000);
      expect(removed!.access!.given).toEqual({ sites: [], permissions: ['tabs'] });
    }
  });

  it('removed and back with Undo, both as it’s written down: no, and it hasn’t got it (Neon’s S2)', async () => {
    const t = await chord();
    t.saving = () => {
      t.saving = () => undefined;
      t.extensions.remove('default', ID);
      t.state.extensions = { [KEY]: t.forgot! };
      t.extensions.reconcile();
    };
    expect(await t.extensions.give('default', ID, A)).toBe(false);
    await settled();
    await vi.waitFor(() => expect(t.has()).toEqual(OWN_HAS), 5_000);
    expect(t.record()!.access!.given).toBeUndefined();
  });

  it('…and it was loading itself again by then, and comes in with it as that’s written down: it’s loaded once more, without (Opus’s S1)', async () => {
    const t = await chord();
    t.saving = () => {
      t.saving = () => undefined;
      const back = t.reloads();
      t.extensions.remove('default', ID);
      t.state.extensions = { [KEY]: t.forgot! };
      t.extensions.reconcile();
      back();
    };
    expect(await t.extensions.give('default', ID, A)).toBe(false);
    expect(t.has()).toEqual(OWN_HAS);
    await settled();
    expect([t.has(), t.record()!.access!.given]).toEqual([OWN_HAS, undefined]);
  });

  it.each<[string, boolean, string[] | undefined]>([
    ['as Chord’s load of it fails: out, as Settings says', true, undefined],
    ['after Chord’s load of it failed: loaded once more', false, OWN_HAS],
  ])('it can’t be written down, and a reload of its own comes in with it %s', async (_what, during, has) => {
    const t = await chord();
    t.saves = false;
    let back = () => undefined as void;
    t.saving = () => void (back = t.reloads());
    t.wontLoad = (m) => {
      if (JSON.stringify(m).includes('a.example')) return false;
      t.wontLoad = () => false;
      if (during) back();
      return true;
    };
    expect(await t.extensions.give('default', ID, A)).toBe(false);
    if (!during) back();
    await settled();
    await vi.waitFor(() => expect([t.has(), t.extensions.infos()[0]!.loaded]).toEqual([has, has !== undefined]));
  });

  it('…all of it as its pages come back: the same', async () => {
    const t = await chord();
    pages.back = async () => {
      pages.back = async () => undefined;
      const back = t.reloads();
      t.extensions.remove('default', ID);
      t.state.extensions = { [KEY]: t.forgot! };
      t.extensions.reconcile();
      back();
    };
    expect([await t.extensions.give('default', ID, A), t.has(), t.record()!.access!.given, pages.told]).toEqual([false, OWN_HAS, undefined, []]);
  });

  it('its pages can’t be brought back (that throws): it’s given all the same, told so, and looked at again (Fable’s S1 on #867 r3)', async () => {
    const t = await chord();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      pages.back = async () => {
        throw new Error('Its pages didn’t answer.');
      };
      expect([await t.extensions.give('default', ID, A), t.record()!.access!.given]).toEqual([true, A]);
      await settled();
      expect(pages.told).toEqual([`onAdded ${JSON.stringify({ origins: A.sites, permissions: [] })}`]);
      expect(errors.mock.calls.some(([said]) => String(said).includes('its pages couldn’t be brought back'))).toBe(true);
    } finally {
      errors.mockRestore();
    }
  });

  it('…and it’s removed and back meanwhile, all of it: the same, and nothing is told (#867 r4)', async () => {
    const t = await chord();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      pages.back = async () => {
        pages.back = async () => undefined;
        const back = t.reloads();
        t.extensions.remove('default', ID);
        t.state.extensions = { [KEY]: t.forgot! };
        t.extensions.reconcile();
        back();
        throw new Error('Its pages didn’t answer.');
      };
      expect([await t.extensions.give('default', ID, A), t.has(), t.record()!.access!.given, pages.told]).toEqual([false, OWN_HAS, undefined, []]);
    } finally {
      errors.mockRestore();
    }
  });

  it('…and it loads itself again before that: it’s told as it’s back with its worker up', async () => {
    const t = await chord({ file: WITH_WORKER });
    const ups: (() => void)[] = [];
    pages.worker = () => new Promise((resolve) => void ups.push(resolve));
    await t.extensions.give('default', ID, A);
    const back = t.reloads();
    ups[0]!();
    await settled();
    back();
    await vi.waitFor(() => expect(ups).toHaveLength(2));
    expect(pages.told).toEqual([]);
    ups[1]!();
    await settled();
    expect(pages.told).toEqual([`onAdded ${JSON.stringify({ origins: A.sites, permissions: [] })}`]);
  }, 15_000);

  it('…and some of it is taken back before that: it’s never told that it was given that', async () => {
    const t = await chord({ file: WITH_WORKER });
    // Its worker comes up once, for every wait for it, those before and after: the give's and the take-back's, in whichever order they come.
    let isUp = false;
    const waits: (() => void)[] = [];
    pages.worker = () => (isUp ? Promise.resolve() : new Promise<void>((resolve) => void waits.push(resolve)));
    const up = () => {
      isUp = true;
      for (const resolve of waits.splice(0)) resolve();
    };
    await t.extensions.give('default', ID, AB);
    const takes = t.extensions.takeBack('default', ID, A);
    await vi.waitFor(() => expect(t.record()!.access!.given).toEqual({ sites: [], permissions: ['tabs'] }));
    await settled();
    expect(pages.told).toEqual([]);
    up();
    await takes;
    await settled();
    await vi.waitFor(() => expect(pages.told).toEqual([`onAdded ${JSON.stringify({ origins: [], permissions: ['tabs'] })}`, `onRemoved ${JSON.stringify({ origins: A.sites, permissions: [] })}`]));
  }, 15_000);

  it.each(['give', 'takeBack'] as const)('its pages come back, and the answer, once Chromium has read its scripts in pages (%s, #721)', async (how) => {
    const t = await chord({ file: { ...OWN, permissions: ['storage', 'scripting'] }, ...(how === 'takeBack' ? { given: A } : {}) });
    const electron = t.electron as unknown as { loadExtension(from: string): Promise<unknown> };
    const { loadExtension } = electron;
    electron.loadExtension = async (from: string) => {
      if (!from.endsWith('nothing')) return loadExtension(from);
      // A turn of Chromium's file work (scripts-ready.ts).
      await new Promise((resolve) => setTimeout(resolve, 10));
      t.log.push('a turn');
      throw new Error('No such folder.');
    };
    pages.back = async () => void t.log.push('its pages');
    t.log.length = 0;
    await t.extensions[how]('default', ID, A);
    expect(t.log.slice(-3)).toEqual(['a turn', 'a turn', 'its pages']);
  });

  it.each(['give', 'takeBack'] as const)('removed as its worker’s waited for (%s): its pages are dead, and nobody asks them (Neon’s S2 on #867)', async (how) => {
    const t = await chord({ file: WITH_WORKER, ...(how === 'takeBack' ? { given: A } : {}) });
    let asked = 0;
    pages.back = async () => void asked++;
    pages.worker = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      t.extensions.remove('default', ID);
    };
    await t.extensions[how]('default', ID, A);
    expect([t.has(), asked, pages.told]).toEqual([undefined, 0, []]);
  });

  it.each<[string, 'give' | 'takeBack', boolean, string[]]>([
    ['given more', 'give', false, [`onAdded ${JSON.stringify({ origins: A.sites, permissions: [] })}`]],
    ['having some taken back', 'takeBack', false, [`onRemoved ${JSON.stringify({ origins: A.sites, permissions: [] })}`]],
    ['…and loaded again before its worker was up: by the later one, once', 'give', true, [`onAdded ${JSON.stringify({ origins: A.sites, permissions: [] })}`]],
  ])('%s, with a worker that takes longer to start than is waited for: it’s told once that’s up (Opus’s S2 on #867)', async (_what, how, again, told) => {
    const t = await chord({ file: WITH_WORKER, ...(how === 'takeBack' ? { given: A } : {}) });
    const ups: (() => void)[] = [];
    pages.worker = () => new Promise((resolve) => void ups.push(resolve));
    await t.extensions[how]('default', ID, A);
    expect([ups.length, pages.told]).toEqual([1, []]);
    if (again) {
      const restarted = t.extensions.restartIn(t.session as never);
      await vi.waitFor(() => expect(ups).toHaveLength(2));
      ups[0]!();
      await settled();
      expect(pages.told).toEqual([]);
      ups[1]!();
      await restarted;
    } else ups[0]!();
    await vi.waitFor(() => expect(pages.told).toEqual(told));
    await settled();
    expect(pages.told).toEqual(told);
  }, 15_000);

  it('the disk was full as it was loaded, so it runs with less than its record: asked for again, it’s a yes once it has it (Opus’s S2)', async () => {
    const t = await chord({ given: AB, launch: false });
    mkdirSync(join(t.path, 'manifest.json.chord-next', 'x'), { recursive: true });
    await t.extensions.start();
    t.extensions.stop();
    // Still full: no, and it runs on.
    expect([await t.extensions.give('default', ID, A), t.has(), t.record()!.access!.given]).toEqual([false, OWN_HAS, AB]);
    rmSync(join(t.path, 'manifest.json.chord-next'), { recursive: true });
    expect([await t.extensions.give('default', ID, A), t.has(), t.record()!.access!.given]).toEqual([true, ['storage', 'tabs', 'https://have.example/*', 'https://a.example/*'], AB]);
    // Its pages are told of what's new to them, though its record had it.
    expect(pages.told).toEqual([`onAdded ${JSON.stringify({ origins: A.sites, permissions: [] })}`]);
    // It has it now: not taken out for that.
    t.log.length = 0;
    expect([await t.extensions.give('default', ID, AB), t.log]).toEqual([true, []]);
  });

  it('…and its scripts run in the site: that’s no host permission, so it’s loaded again with it (#855 r3, Fable’s N3)', async () => {
    const file = { ...OWN, content_scripts: [{ matches: ['https://a.example/*'], js: ['c.js'] }] };
    const t = await chord({ given: A, file, launch: false });
    t.state.extensions[KEY] = { ...t.record()!, access: { ...agreedTo(requiredAccess(file)), given: A } };
    mkdirSync(join(t.path, 'manifest.json.chord-next', 'x'), { recursive: true });
    await t.extensions.start();
    t.extensions.stop();
    expect(t.has()).toEqual(OWN_HAS);
    rmSync(join(t.path, 'manifest.json.chord-next'), { recursive: true });
    expect([await t.extensions.give('default', ID, A), t.has()]).toEqual([true, [...OWN_HAS, 'https://a.example/*']]);
  });

  it('removed as its new manifest is put in place: it isn’t loaded any more (Neon’s S4)', async () => {
    const t = await chord();
    const { extensions } = t;
    // What's put in place is there, and the turn hasn't gone on yet.
    const looked = extensions as unknown as { stillCurrent(e: InstalledExtension): boolean };
    const still = looked.stillCurrent.bind(extensions);
    let looks = 0;
    looked.stillCurrent = (e) => {
      if (++looks === 2) extensions.remove('default', ID);
      return still(e);
    };
    expect([await extensions.give('default', ID, AB), t.log.filter((l) => l.startsWith('load'))]).toEqual([false, []]);
  });

  it('it loads itself again as the proxy is waited for: no, and it isn’t loaded over that', async () => {
    const t = await chord();
    let back = () => undefined as void;
    proxy.taking = new Promise<void>((resolve) => setTimeout(resolve, 5)).then(() => void (back = t.reloads()));
    expect(await t.extensions.give('default', ID, AB)).toBe(false);
    // What was staged for it isn't left beside its manifest (#855 r1, N1).
    expect([readdirSync(t.path), t.file()]).toEqual([['manifest.json'], OWN]);
    back();
    await settled();
    expect([t.has(), t.log]).toEqual([OWN_HAS, []]);
  });
});

describe('taking it back', () => {
  it('the record first, on the disk, and then its load (D3a, E1)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, ALL);
    t.log.length = 0;
    await t.extensions.takeBack('default', ID, { sites: ['https://a.example/*'], permissions: [] });
    expect(t.log).toEqual([`record ${JSON.stringify({ sites: ['https://b.example/*'], permissions: ['tabs'] })}`, 'on the disk', 'out', 'load 1.0']);
    expect(t.has()).toEqual(['storage', 'tabs', 'https://have.example/*', 'https://b.example/*']);
    await t.extensions.takeBack('default', ID, ALL);
    expect([t.has(), t.record()!.access, t.file()]).toEqual([OWN_HAS, agreedTo(requiredAccess(OWN)), OWN]);
  });

  it('one site, under every site you gave it: a no, and it keeps every site, as a site isn’t taken back in part (Fable’s N1 on #855 r1)', async () => {
    const t = await chord();
    const EVERY = { sites: ['https://*/*'], permissions: [] };
    await t.extensions.give('default', ID, EVERY);
    expect([await t.extensions.takeBack('default', ID, A), t.record()!.access!.given]).toEqual([false, EVERY]);
    // Every site itself goes.
    expect([await t.extensions.takeBack('default', ID, EVERY), t.record()!.access!.given]).toEqual([true, undefined]);
  });

  it('one site you gave it, under every site you gave it too: a no, as it still has it, and what can go goes (#855 r2)', async () => {
    const t = await chord();
    const EVERY = { sites: ['https://*/*'], permissions: [] };
    await t.extensions.give('default', ID, EVERY);
    await t.extensions.give('default', ID, A);
    expect(t.record()!.access!.given).toEqual({ sites: ['https://*/*', 'https://a.example/*'], permissions: [] });
    expect([await t.extensions.takeBack('default', ID, A), t.record()!.access!.given]).toEqual([false, EVERY]);
  });

  it('it can’t be written down: it hasn’t got it any more, and that’s said (Opus’s S2)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    t.saves = false;
    expect([await t.extensions.takeBack('default', ID, AB), t.has(), t.record()!.access!.given]).toEqual([false, OWN_HAS, undefined]);
    // Nor by a second try, until it is (Neon's S1). It isn't taken out for that.
    t.log.length = 0;
    expect(await t.extensions.takeBack('default', ID, AB)).toBe(false);
    t.saves = true;
    expect(await t.extensions.takeBack('default', ID, AB)).toBe(true);
    expect(t.log).toEqual(['not on the disk', 'on the disk']);
  });

  it('it’s removed before its turn comes, and back with Undo after: it has it, so it’s not yes (Opus’s S3)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, A);
    let over = () => undefined as void;
    void (t.extensions as unknown as { turns: { run(key: string, turn: () => Promise<void>): Promise<void> } }).turns.run(KEY, () => new Promise((resolve) => (over = resolve)));
    const taken = t.extensions.takeBack('default', ID, A);
    t.extensions.remove('default', ID);
    over();
    expect(await taken).toBe(false);
    t.state.extensions = { [KEY]: t.forgot! };
    t.extensions.reconcile();
    await settled();
    await vi.waitFor(() => expect(t.has()).toEqual([...OWN_HAS, 'https://a.example/*']));
  });

  it('a reload of its own that took longer than Chord waits ends after Chord’s: what it had then isn’t what it has (Opus)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    const back = t.reloads();
    // Chord has loaded it itself by now, as it didn't come back in time.
    await (t.extensions as unknown as { loadInstalled(key: string): Promise<void> }).loadInstalled(KEY);
    await t.extensions.takeBack('default', ID, AB);
    expect(t.has()).toEqual(OWN_HAS);
    back();
    expect(t.has()).toContain('tabs');
    await settled();
    await vi.waitFor(() => expect(t.has()).toEqual(OWN_HAS), 5_000);
  });

  it('what it was never given: nothing happens (E6). What it requires, alone or with that: a no (E5)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, A);
    for (const [less, done] of [[{ sites: ['https://b.example/*'], permissions: ['tabs'] }, true], [{ sites: [], permissions: ['storage', 'tabs'] }, false], [{ sites: ['https://have.example/*'], permissions: [] }, false]] as const) {
      t.log.length = 0;
      expect([await t.extensions.takeBack('default', ID, less as unknown as Given), t.log.filter((l) => l !== 'on the disk'), t.has()]).toEqual([done, [], [...OWN_HAS, 'https://a.example/*']]);
    }
    // Some of it is there to take back, and goes.
    expect([await t.extensions.takeBack('default', ID, { ...A, permissions: ['storage'] }), t.has()]).toEqual([false, OWN_HAS]);
  });

  it.each<[string, (t: Awaited<ReturnType<typeof chord>>, take: () => void) => void]>([
    ['loads', (t, take) => void (t.wontLoad = (m) => (m['version'] === '2.0' && take(), false))],
    ['is written down', (t, take) => void (t.saving = take)],
  ])('as a version that requires it %s: it has it for good, so that’s a no (Opus’s S on #855)', async (_what, as) => {
    const t = await chord();
    await t.extensions.give('default', ID, A);
    t.next = { ...OWN, version: '2.0', host_permissions: [...OWN.host_permissions, ...A.sites] };
    let taken: Promise<boolean> | undefined;
    as(t, () => void (taken ??= t.extensions.takeBack('default', ID, A)));
    expect(await t.extensions.checkForUpdates()).toBe(1);
    expect([await taken, t.record()!.version, t.record()!.access!.given, t.has()]).toEqual([false, '2.0', undefined, [...OWN_HAS, 'https://a.example/*']]);
  });

  it('as it loads itself again, with its files read before: it’s loaded once more as it comes in, without it', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    const back = t.reloads();
    await t.extensions.takeBack('default', ID, AB);
    expect(t.has()).toBeUndefined();
    back();
    expect(t.has()).toContain('tabs');
    await settled();
    await vi.waitFor(() => expect(t.has()).toEqual(OWN_HAS), 5_000);
  });

  it('…and it’s told once its worker is up, having heard nothing as it was away (Neon’s S2 on #867)', async () => {
    const t = await chord({ file: WITH_WORKER });
    await t.extensions.give('default', ID, ALL);
    const away = async (...back: Given[]) => {
      pages.told.length = 0;
      const comes = t.reloads();
      for (const less of back) await t.extensions.takeBack('default', ID, less);
      return comes;
    };
    let up = 0;
    pages.worker = async () => void up++;
    const comes = await away({ sites: ['https://b.example/*'], permissions: [] }, { sites: [], permissions: ['tabs'] });
    expect(pages.told).toEqual([]);
    comes();
    await vi.waitFor(() => expect(pages.told).toEqual([`onRemoved ${JSON.stringify({ origins: ['https://b.example/*'], permissions: ['tabs'] })}`]), 5_000);
    expect([t.has(), up]).toEqual([[...OWN_HAS, 'https://a.example/*'], 2]);
    // Once.
    await t.extensions.restartIn(t.session as never);
    await settled();
    expect(pages.told).toHaveLength(1);
    // It doesn't come in by itself: Chord loads it, and tells it.
    await away(A);
    await (t.extensions as unknown as { loadInstalled(key: string): Promise<void> }).loadInstalled(KEY);
    await vi.waitFor(() => expect(pages.told).toEqual([`onRemoved ${JSON.stringify({ origins: A.sites, permissions: [] })}`]), 5_000);
  });

  it('…and it’s removed before it’s been told, then *Undo*: that’s another start, with nothing to hear (Neon’s on #867)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    t.reloads();
    await t.extensions.takeBack('default', ID, AB);
    t.extensions.remove('default', ID);
    pages.told.length = 0;
    t.state.extensions = { [KEY]: t.forgot! };
    t.extensions.reconcile();
    await vi.waitFor(() => expect(t.has()).toEqual(OWN_HAS), 5_000);
    await settled();
    expect(pages.told).toEqual([]);
  });

  it('…and given again before it’s been told: it isn’t told that it went', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    const back = t.reloads();
    await t.extensions.takeBack('default', ID, AB);
    pages.told.length = 0;
    back();
    await t.extensions.give('default', ID, A);
    await settled();
    expect(pages.told.sort()).toEqual([`onAdded ${JSON.stringify({ origins: A.sites, permissions: [] })}`, `onRemoved ${JSON.stringify({ origins: [], permissions: ['tabs'] })}`]);
  });

  it('…and given again in that very moment, as it still runs with it: it’s written down as any other', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    const back = t.reloads();
    await t.extensions.takeBack('default', ID, AB);
    back();
    expect([await t.extensions.give('default', ID, AB), t.record()!.access!.given]).toEqual([true, AB]);
    await settled();
    await vi.waitFor(() => expect(t.has()).toContain('tabs'));
  });

  it('the new manifest can’t be written: it isn’t loaded with what it had, and Settings says it didn’t load', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    mkdirSync(join(t.path, 'manifest.json.chord-next', 'x'), { recursive: true });
    await t.extensions.takeBack('default', ID, AB);
    expect([t.has(), t.extensions.infos()[0]!.loaded, t.record()!.access!.given]).toEqual([undefined, false, undefined]);
  });
});

it('it wouldn’t load, and then did: after *Remove* and *Undo* it’s in again (Opus’s N1 on #855)', async () => {
  const t = await chord();
  t.wontLoad = () => true;
  await t.extensions.restartIn(t.session as never);
  expect(t.has()).toBeUndefined();
  t.wontLoad = () => false;
  t.next = { ...OWN, version: '2.0' };
  await t.extensions.checkForUpdates();
  expect(t.has()).toEqual(OWN_HAS);
  t.extensions.remove('default', ID);
  t.state.extensions = { [KEY]: t.forgot! };
  t.extensions.reconcile();
  await vi.waitFor(() => expect(t.has()).toEqual(OWN_HAS), 5_000);
});

describe('as Chord starts, its folder is as its record says', () => {
  const left = (given: Given): Manifest => ({ ...OWN, permissions: [...OWN.permissions, ...given.permissions], host_permissions: [...OWN.host_permissions, ...given.sites], chord_given: { host_permissions: given.sites, permissions: given.permissions } });
  it.each<[string, Given | undefined, Manifest, string[], number]>([
    ['killed as it was given more: the file had it, the record hadn’t (D3)', undefined, left(AB), OWN_HAS, 1],
    ['killed as some was taken back (D3a)', A, left(AB), [...OWN_HAS, 'https://a.example/*'], 1],
    ['an older Chord put another version in, with a manifest of its own (D6a)', AB, OWN, ['storage', 'tabs', 'https://have.example/*', 'https://a.example/*'], 1],
    ['…and that one doesn’t list all of it any more', AB, { ...OWN, optional_permissions: ['cookies'] }, [...OWN_HAS, 'https://a.example/*'], 1],
    ['as it was left', AB, left(AB), ['storage', 'tabs', 'https://have.example/*', 'https://a.example/*'], 0],
    ['never given anything', undefined, OWN, OWN_HAS, 0],
  ])('%s', async (_what, given, file, has, writes) => {
    const t = await chord({ ...(given ? { given } : {}), file, launch: false });
    const before = readFileSync(join(t.path, 'manifest.json'), 'utf8');
    await t.extensions.start();
    t.extensions.stop();
    expect([t.has(), readFileSync(join(t.path, 'manifest.json'), 'utf8') === before ? 0 : 1]).toEqual([has, writes]);
  });

  it('it can’t be written: one that has less than you gave it runs, and one that has more isn’t loaded', async () => {
    // The last has what an older Chord's version doesn't list any more (Neon's S3).
    for (const [given, file, has] of [[AB, OWN, OWN_HAS], [undefined, left(AB), undefined], [A, left(AB), undefined], [AB, { ...left(AB), optional_permissions: [] }, undefined]] as const) {
      const t = await chord({ ...(given ? { given } : {}), file, launch: false });
      mkdirSync(join(t.path, 'manifest.json.chord-next', 'x'), { recursive: true });
      await t.extensions.start();
      t.extensions.stop();
      expect(t.has()).toEqual(has);
    }
  });

  it('what an extension from before is agreed to with is its own, never what its file says was given', async () => {
    const t = await chord({ file: left(AB), launch: false });
    t.state.extensions = { [KEY]: { ...t.record()!, access: { ...agreedTo(NONE), before: true } } };
    await t.extensions.start();
    t.extensions.stop();
    expect([t.record()!.access, t.has()]).toEqual([agreedTo(requiredAccess(OWN)), OWN_HAS]);
  });

  it('…and one from before that you’ve given something since: that stays given (Fable’s N4 on #855 r1)', async () => {
    const t = await chord({ given: AB, file: left(AB), launch: false });
    t.state.extensions = { [KEY]: { ...t.record()!, access: { ...agreedTo(NONE), before: true, given: AB } } };
    await t.extensions.start();
    t.extensions.stop();
    expect(t.record()!.access).toEqual({ ...agreedTo(requiredAccess(OWN)), given: AB });
  });

  it('a folder of yours is read as it’s written, a key Chord writes in a store one’s included (#855 r1, Fable’s N5)', async () => {
    const t = await chord({ launch: false });
    const file = { ...OWN, host_permissions: ['https://have.example/*', 'https://a.example/*'], chord_given: { host_permissions: ['https://a.example/*'] } };
    writeFileSync(join(t.path, 'manifest.json'), JSON.stringify(file));
    const requires = (e: InstalledExtension) => (t.extensions as unknown as { requires(e: InstalledExtension): { sites: string[] } }).requires(e).sites;
    expect(requires({ ...t.record()!, source: 'unpacked', updatedAt: 2 })).toEqual(['https://a.example/*', 'https://have.example/*']);
    expect(requires(t.record()!)).toEqual(['https://have.example/*']);
  });

  it('a folder of yours that lists the site itself: taking it back is a no, whatever key is in it (#855 r3, N1)', async () => {
    const t = await chord({ launch: false });
    writeFileSync(join(t.path, 'manifest.json'), JSON.stringify({ ...OWN, host_permissions: ['https://have.example/*', 'https://a.example/*'], chord_given: { host_permissions: ['https://a.example/*'] } }));
    t.state.extensions = { [KEY]: { ...t.record()!, source: 'unpacked' } };
    expect(await t.extensions.takeBack('default', ID, A)).toBe(false);
  });

  it.each(['https://a.example/', 'https://a.example/x/*', 'https://A.example/*'])(
    'as the extension writes it (%s), with its scripts in the site: a no, and what you gave goes (#855 r3, Fable’s S1)',
    async (site) => {
      const t = await chord({ file: { ...OWN, content_scripts: [{ matches: ['https://a.example/*'], js: ['c.js'] }] } });
      await t.extensions.give('default', ID, A);
      expect([await t.extensions.takeBack('default', ID, { sites: [site], permissions: [] }), t.record()!.access!.given, t.has()]).toEqual([false, undefined, OWN_HAS]);
    },
  );

  it('what it requires, as the extension writes it: a no. One that isn’t a site: a no, and nothing changes (#855 r3, Fable’s S1)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, A);
    expect(await t.extensions.takeBack('default', ID, { sites: ['https://have.example/'], permissions: [] })).toBe(false);
    t.log.length = 0;
    expect([await t.extensions.takeBack('default', ID, { sites: ['https://a.example/*', 'a.example'], permissions: [] }), t.log, t.record()!.access!.given]).toEqual([false, [], A]);
  });

  it('its own http: and a wider https: you gave still have the site you take back: a no (#855 r3, Fable’s N2)', async () => {
    const t = await chord({ file: { ...OWN, host_permissions: ['https://have.example/*', 'http://b.example/*'], optional_host_permissions: ['*://*/*'] } });
    const B = { sites: ['*://b.example/*'], permissions: [] };
    expect(await t.extensions.give('default', ID, { sites: ['https://*/*'], permissions: [] })).toBe(true);
    expect(await t.extensions.give('default', ID, B)).toBe(true);
    expect([await t.extensions.takeBack('default', ID, B), t.record()!.access!.given]).toEqual([false, { sites: ['https://*/*'], permissions: [] }]);
  });

  it('in a folder another profile’s uses too: neither has it', async () => {
    const t = await chord({ given: AB, file: left(AB), launch: false });
    t.state.extensions = { ...t.state.extensions, [`Default:${ID}`]: { ...t.record()!, profileId: 'Default' } };
    const [first] = Object.keys(t.state.extensions);
    expect(first).toBe(KEY);
    Object.assign(t.extensions, { splitShared: async () => undefined });
    await t.extensions.start();
    t.extensions.stop();
    expect(t.has()).toEqual(OWN_HAS);
  });
});

describe('an update', () => {
  const V2 = { ...OWN, version: '2.0' };
  it.each<[string, Manifest, Given | undefined, string[]]>([
    ['lists it as before: it has it from the first', V2, AB, ['storage', 'tabs', 'https://have.example/*', 'https://a.example/*']],
    ['lists less of it', { ...V2, optional_permissions: [] }, A, [...OWN_HAS, 'https://a.example/*']],
    ['lists none of it', { ...V2, optional_permissions: [], optional_host_permissions: [] }, undefined, OWN_HAS],
    ['requires it now: it’s what you agreed to, and nobody’s asked', { ...V2, permissions: ['storage', 'tabs'], host_permissions: ['https://have.example/*', 'https://a.example/*'] }, undefined, ['storage', 'tabs', 'https://have.example/*', 'https://a.example/*']],
  ])('that %s', async (_what, next, given, has) => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    t.next = next;
    expect(await t.extensions.checkForUpdates()).toBe(1);
    expect([t.record()!.version, t.record()!.access, t.has()]).toEqual(['2.0', { ...agreedTo(requiredAccess(next)), ...(given ? { given } : {}) }, has]);
    expect(existsSync(t.path)).toBe(false);
  });

  it('that runs a script in a site you gave it: still given, as a script’s site is no host permission. Taking it back is a no, and one that requires it after isn’t news (Fable’s B1 and B2 on #855)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, A);
    const script = { ...V2, content_scripts: [{ matches: ['https://a.example/*'], js: ['c.js'] }] };
    t.next = script;
    expect(await t.extensions.checkForUpdates()).toBe(1);
    // Its scripts' site is agreed to with the update; what you gave stays given, and in its host permissions.
    expect([t.record()!.access, t.has()]).toEqual([{ ...agreedTo(requiredAccess(script)), given: A }, [...OWN_HAS, 'https://a.example/*']]);
    // Its scripts still read the site: a no. What can go goes.
    expect([await t.extensions.takeBack('default', ID, A), t.record()!.access!.given, t.has()]).toEqual([false, undefined, OWN_HAS]);
    t.next = { ...script, version: '3.0', host_permissions: [...OWN.host_permissions, 'https://a.example/*'] };
    expect(await t.extensions.checkForUpdates()).toBe(1);
    expect(t.record()!.access).toEqual(agreedTo(requiredAccess(t.next)));
  });

  it('one whose scripts run in a site, given that site: a yes, and it’s in its host permissions (#855 r2, B2)', async () => {
    const t = await chord({ file: { ...OWN, content_scripts: [{ matches: ['https://a.example/*'], js: ['c.js'] }] } });
    expect([await t.extensions.give('default', ID, A), t.record()!.access!.given, t.has()]).toEqual([true, A, [...OWN_HAS, 'https://a.example/*']]);
    expect(t.file()).toMatchObject({ host_permissions: ['https://have.example/*', 'https://a.example/*'] });
  });

  it('that requires what you gave it and one thing more: held, with what you gave it as it was (F2)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, A);
    t.next = { ...V2, host_permissions: ['https://have.example/*', 'https://a.example/*', 'https://c.example/*'] };
    expect(await t.extensions.checkForUpdates()).toBe(0);
    expect([t.record()!.version, t.record()!.access!.given, t.has()]).toEqual(['1.0', A, [...OWN_HAS, 'https://a.example/*']]);
    // Once nothing waits any more, too.
    t.next = null;
    await t.extensions.checkForUpdates();
    expect(t.record()!.access).toEqual({ ...agreedTo(requiredAccess(OWN)), given: A });
  });

  it('whose turn takes over its 15 minutes, with something taken back meanwhile: the new one hasn’t got it either (Opus’s N2 on #855)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    t.next = V2;
    // Another turn's, as the new version loads.
    t.wontLoad = (m) => {
      if (m['version'] === '2.0') t.state.extensions = { [KEY]: { ...t.record()!, access: { ...t.record()!.access!, given: A } } };
      t.wontLoad = () => false;
      return false;
    };
    expect(await t.extensions.checkForUpdates()).toBe(1);
    expect([t.record()!.version, t.record()!.access!.given, t.has()]).toEqual(['2.0', A, [...OWN_HAS, 'https://a.example/*']]);
  });

  it('…and the new one won’t load: the one that worked comes back without it too (Opus’s S1 on #855 r1)', async () => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    t.next = V2;
    t.wontLoad = (m) => {
      if (m['version'] !== '2.0') return false;
      t.state.extensions = { [KEY]: { ...t.record()!, access: { ...t.record()!.access!, given: A } } };
      t.wontLoad = () => false;
      return true;
    };
    await t.extensions.checkForUpdates();
    expect([t.record()!.version, t.record()!.access!.given, t.has()]).toEqual(['1.0', A, [...OWN_HAS, 'https://a.example/*']]);
  });

  it('that’s held, and you give all it asks for while its card is up: the card goes, and the next check puts the update in (Opus’s N3 on #855)', async () => {
    const t = await chord();
    t.next = { ...V2, host_permissions: [...OWN.host_permissions, ...A.sites] };
    await t.extensions.checkForUpdates();
    const { held } = t.extensions;
    held.review('default', ID);
    expect([held.cardFor('w1')?.lines.map((l) => l.text), t.extensions.infos()[0]!.held !== null]).toEqual([['Read and change a.example'], true]);
    await t.extensions.give('default', ID, A);
    expect([held.cardFor('w1'), t.extensions.infos()[0]!.held, t.record()!.version]).toEqual([null, null, '1.0']);
    // Taken back, it waits again; given again, and it's as any update.
    await t.extensions.takeBack('default', ID, A);
    expect([await t.extensions.checkForUpdates(), t.extensions.infos()[0]!.held !== null]).toEqual([0, true]);
    await t.extensions.give('default', ID, A);
    expect([await t.extensions.checkForUpdates(), t.record()!.version, t.record()!.access]).toEqual([1, '2.0', agreedTo(requiredAccess(t.next))]);
  });

  it('…and *Review*, from a toast that was there before: it goes in at once', async () => {
    const t = await chord();
    t.next = { ...V2, host_permissions: [...OWN.host_permissions, ...A.sites] };
    await t.extensions.checkForUpdates();
    await t.extensions.give('default', ID, A);
    t.extensions.held.review('default', ID);
    await vi.waitFor(() => expect([t.record()!.version, t.has()]).toEqual(['2.0', [...OWN_HAS, 'https://a.example/*']]), 5_000);
  });

  describe('that requires what you gave it, and one thing more, so its card lists that alone', () => {
    const C = { ...V2, host_permissions: ['https://have.example/*', 'https://a.example/*', 'https://c.example/*'] };
    async function shown() {
      const t = await chord();
      await t.extensions.give('default', ID, A);
      t.next = C;
      await t.extensions.checkForUpdates();
      const { held } = t.extensions;
      held.review('default', ID);
      const card = () => held.cardFor('w1');
      const lines = () => card()?.lines.map((l) => l.text);
      expect(lines()).toEqual(['Read and change c.example']);
      return { t, held, card, lines };
    }

    it('*Update*, and it keeps what you gave it: that goes in', async () => {
      const { t, held, card } = await shown();
      await held.answer('w1', card()!.id, true);
      expect([t.record()!.version, t.record()!.access, t.has()]).toEqual(['2.0', agreedTo(requiredAccess(C)), ['storage', ...C.host_permissions]]);
    });

    it('*Update*, and what you gave it is taken back as that’s on its way: it waits for you again, with both (Opus’s B1, F13)', async () => {
      const { t, held, card, lines } = await shown();
      let arrives = () => undefined as void;
      t.network = new Promise((resolve) => (arrives = resolve));
      const updated = held.answer('w1', card()!.id, true);
      await settled();
      expect(await t.extensions.takeBack('default', ID, A)).toBe(true);
      arrives();
      await updated;
      expect([t.record()!.version, t.has(), lines()]).toEqual(['1.0', OWN_HAS, ['Read and change a.example and c.example']]);
      await held.answer('w1', card()!.id, true);
      expect([t.record()!.version, t.has()]).toEqual(['2.0', ['storage', ...C.host_permissions]]);
    });

    it('it’s taken back with the card open: another card, and an answer to the first does nothing (Opus’s B1, F12)', async () => {
      const { t, held, card, lines } = await shown();
      const { id } = card()!;
      await t.extensions.takeBack('default', ID, A);
      await held.answer('w1', id, true);
      expect([t.record()!.version, t.has(), card()!.id === id, lines()]).toEqual(['1.0', OWN_HAS, false, ['Read and change a.example and c.example']]);
    });
  });

  it.each([false, true])('that won’t load: the old one is back, with what you gave it (its folder changed meanwhile: %s)', async (changed) => {
    const t = await chord();
    await t.extensions.give('default', ID, AB);
    if (changed) writeFileSync(join(t.path, 'manifest.json'), JSON.stringify(OWN));
    t.next = V2;
    t.wontLoad = (m) => m['version'] === '2.0';
    await t.extensions.checkForUpdates();
    expect([t.record()!.version, t.has()]).toEqual(['1.0', ['storage', 'tabs', 'https://have.example/*', 'https://a.example/*']]);
  });
});

it('one at a time with everything else: an update that’s asked for as it’s being given something has it', async () => {
  const t = await chord();
  t.next = { ...OWN, version: '2.0' };
  const [given, updated] = await Promise.all([t.extensions.give('default', ID, AB), t.extensions.checkForUpdates()]);
  expect([given, updated, t.record()!.version, t.record()!.access!.given, t.has()]).toEqual([true, 1, '2.0', AB, ['storage', 'tabs', 'https://have.example/*', 'https://a.example/*']]);
});

describe('several at once, as a page asks again before the first is answered (#732)', () => {
  const TABS: Given = { sites: [], permissions: ['tabs'] };

  it('given, given more and some taken back, all at once: each in its turn, and it ends with what the last left', async () => {
    const t = await chord();
    const done = await Promise.all([t.extensions.give('default', ID, A), t.extensions.give('default', ID, TABS), t.extensions.takeBack('default', ID, A)]);
    expect([done, t.record()!.access!.given, t.has()]).toEqual([[true, true, true], TABS, ['storage', 'tabs', 'https://have.example/*']]);
    expect(t.file()['host_permissions']).toEqual(OWN.host_permissions);
  });

  it('one won’t load with what it’s given, and another is given meanwhile: the no is in neither its record nor what it runs with', async () => {
    const t = await chord();
    t.wontLoad = (manifest) => (manifest['host_permissions'] as string[]).includes('https://a.example/*');
    const done = await Promise.all([t.extensions.give('default', ID, A), t.extensions.give('default', ID, TABS)]);
    expect([done, t.record()!.access!.given, t.has()]).toEqual([[false, true], TABS, ['storage', 'tabs', 'https://have.example/*']]);
  });
});

describe('asking for more as it’s used (#732)', () => {
  const FRONT = { isDestroyed: () => false, getBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }) };
  const SHOWN = { id: 'w1', isPrivate: false, window: FRONT, activeTabContents: null as unknown, shell: { webContents: {} } };
  const FRONT_PRIVATE = { isDestroyed: () => false };
  const PRIVATE = { id: 'w2', isPrivate: true, window: FRONT_PRIVATE, activeTabContents: null as unknown, shell: { webContents: {} } };
  const SCRIPTS = { ...WITH_WORKER, content_scripts: [{ matches: ['https://a.example/*'], js: ['c.js'] }] };
  const tab = (url: string, session: unknown) => Object.assign(new EventEmitter(), { getURL: () => url, isDestroyed: () => false, session });
  const asking = async (tabs: [string, string][] = [['n1', 'https://a.example/x']], extra: Record<string, unknown> = {}) => {
    const toasts: unknown[][] = [];
    const reloaded: string[] = [];
    let cards = 0;
    const live: [string, unknown][] = [];
    const t = await chord({
      file: SCRIPTS,
      deps: { windows: () => [SHOWN, PRIVATE], windowById: (id: string) => (id === 'w1' ? SHOWN : id === 'w2' ? PRIVATE : undefined), liveTabs: () => live, toast: (...args: unknown[]) => void toasts.push(args), cardsChanged: () => void cards++, reloadTab: (nodeId: string) => void reloaded.push(nodeId), cardHasKeys: () => false, nodeFor: () => undefined, ownWindowMade: () => undefined, ...extra },
    });
    for (const [nodeId, url] of tabs) live.push([nodeId, tab(url, t.session)]);
    pages.front = FRONT;
    const worker = { type: 'service-worker' };
    const ask = (permissions: object) => pages.lib!.requestPermissions({ id: ID }, permissions, worker);
    const card = () => t.extensions.asks.cardFor('w1' as never);
    /** On screen, and its buttons answer from a moment later. */
    const shown = async () => {
      await vi.waitFor(() => expect(card()).not.toBeNull());
      t.extensions.asks.seen('w1' as never, card()!.id);
      await new Promise((resolve) => setTimeout(resolve, 560));
    };
    /**
     * What it was told, and its card: a no, with none, is `[false, null]`. One that waits on a card instead is told so, at once, as a failed assertion rather
     * than a test that times out (Fable's r4 N2 on #877); that card is then answered no, as far as it can be yet.
     */
    const refused = async (asked: Promise<unknown>): Promise<[unknown, unknown]> => {
      const said = await Promise.race([asked, new Promise((resolve) => setTimeout(() => resolve('waits on its card'), 500))]);
      const shownCard = card();
      if (said === 'waits on its card' && shownCard) t.extensions.asks.respond('w1' as never, shownCard.id, false);
      return [said, shownCard];
    };
    return { t, toasts, reloaded, live, cards: () => cards, ask, card, shown, refused, clicks: () => void pages.emitter!.emit('extension-clicked', ID) };
  };

  it('without a click in it first, Chrome’s error, and no card', async () => {
    const a = await asking();
    await expect(a.ask({ origins: ['https://b.example/*'] })).rejects.toThrow('This function must be called during a user gesture');
    expect(a.card()).toBeNull();
  });

  it('after one: its card, and Allow gives it; its one open tab its scripts ran in says so, with Reload, once', async () => {
    const a = await asking();
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    expect(a.card()).toMatchObject({ name: 'Page Helper', lot: false });
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect(await answer).toBe(true);
    expect(a.t.record()!.access!.given).toEqual({ sites: ['https://b.example/*'], permissions: [] });
    expect(a.toasts).toEqual([['w1', 'Page Helper works on a.example after a reload', { label: 'Reload', extensionReload: expect.any(String) }, `extension-reload:${KEY}`]]);
    const { extensionReload: token } = a.toasts[0]![2] as { extensionReload: string };
    a.t.extensions.reloadFromToast(token);
    a.t.extensions.reloadFromToast(token);
    a.t.extensions.reloadFromToast('another');
    expect(a.reloaded).toEqual(['n1']);
  });

  it.each<[string, [string, string][]]>([
    ['no open tab its scripts run in', [['n1', 'https://b.example/']]],
    ['several: nothing said of them yet', [['n1', 'https://a.example/'], ['n2', 'https://a.example/y']]],
  ])('given, with %s: no toast', async (_what, tabs) => {
    const a = await asking(tabs);
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect([await answer, a.toasts]).toEqual([true, []]);
  });

  it('Not now: nothing given, nothing said', async () => {
    const a = await asking();
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, false);
    expect([await answer, a.t.record()!.access!.given, a.toasts, a.t.log]).toEqual([false, undefined, [], []]);
  });

  it('while its card is up, its update waits', async () => {
    const a = await asking();
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    expect(a.t.extensions.asks.holds('default', ID)).toBe(true);
    a.t.next = { ...SCRIPTS, version: '2.0' };
    await a.t.extensions.checkForUpdates();
    await settled();
    expect(a.t.log.filter((line) => line.startsWith('load'))).toEqual([]);
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, false);
    await answer;
  });

  it.each<[string, [string, object], boolean]>([
    ['a press of the mouse', ['before-mouse-event', { type: 'mouseDown' }], true],
    ['Enter', ['before-input-event', { type: 'keyDown', key: 'Enter', isAutoRepeat: false }], true],
    ['Space', ['before-input-event', { type: 'keyDown', key: ' ', isAutoRepeat: false }], true],
    ['Enter, held', ['before-input-event', { type: 'keyDown', key: 'Enter', isAutoRepeat: true }], false],
    ['another key', ['before-input-event', { type: 'keyDown', key: 'a', isAutoRepeat: false }], false],
    ['the mouse let go', ['before-mouse-event', { type: 'mouseUp' }], false],
  ])('in a page of its own, %s: a click or not', async (_what, [event, input], counts) => {
    const a = await asking();
    const page = tab(`chrome-extension://${ID}/p.html`, a.t.session);
    a.t.extensions.watchClicks(page as never);
    page.emit(event, {}, input);
    const answer = a.ask({ origins: ['https://b.example/*'] });
    if (!counts) return void (await expect(answer).rejects.toThrow('user gesture'));
    await a.shown();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, false);
    expect(await answer).toBe(false);
  });

  it('in a site’s page, or another extension’s: none', async () => {
    const a = await asking();
    for (const url of ['https://a.example/', `chrome-extension://${'b'.repeat(32)}/p.html`]) {
      const page = tab(url, a.t.session);
      a.t.extensions.watchClicks(page as never);
      page.emit('before-mouse-event', {}, { type: 'mouseDown' });
    }
    await expect(a.ask({ origins: ['https://b.example/*'] })).rejects.toThrow('user gesture');
  });

  it('in a window you’re not in, or a private one: no card', async () => {
    const a = await asking();
    pages.front = null;
    a.clicks();
    expect(await a.refused(a.ask({ origins: ['https://b.example/*'] }))).toEqual([false, null]);
    // A private window in front: its worker, its page shown there, its popup there.
    pages.front = FRONT_PRIVATE;
    a.clicks();
    expect([await a.ask({ origins: ['https://b.example/*'] }), a.card(), a.t.extensions.asks.cardFor('w2' as never)]).toEqual([false, null, null]);
    const page = Object.assign(tab(`chrome-extension://${ID}/p.html`, a.t.session), { mainFrame: {} });
    PRIVATE.activeTabContents = page;
    a.clicks();
    expect(await pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, { type: 'frame', sender: page, frame: page.mainFrame })).toBe(false);
    PRIVATE.activeTabContents = null;
    pages.popupPage = page;
    pages.lib!.openActionPopup({ extensionId: ID, tab: page, window: FRONT_PRIVATE, url: `chrome-extension://${ID}/p.html` });
    a.clicks();
    expect([await pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, { type: 'frame', sender: page, frame: page.mainFrame }), a.t.extensions.asks.cardFor('w2' as never)]).toEqual([false, null]);
    pages.popupPage = null;
  });

  it('its worker, with a window of another profile in front: no card; its card goes if its window comes to show another profile', async () => {
    const a = await asking();
    a.t.state.windows = { w1: { activeChordId: 'c' } } as never;
    a.t.state.chords = { c: { profileId: 'other', name: 'Work' } } as never;
    a.clicks();
    expect(await a.refused(a.ask({ origins: ['https://b.example/*'] }))).toEqual([false, null]);
    a.t.state.windows = {} as never;
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await vi.waitFor(() => expect(a.card()).not.toBeNull());
    a.t.state.windows = { w1: { activeChordId: 'c' } } as never;
    a.t.extensions.asks.look();
    expect(await a.refused(answer)).toEqual([false, null]);
    a.t.state.windows = {} as never;
    a.t.state.chords = {} as never;
  });

  it('an agent’s page: its clicks don’t count, and what it asks is refused as without one', async () => {
    const agentPages = new Set<unknown>();
    const a = await asking(undefined, { agentPage: (contents: unknown) => agentPages.has(contents) });
    const page = Object.assign(tab(`chrome-extension://${ID}/p.html`, a.t.session), { mainFrame: {} });
    agentPages.add(page);
    a.t.extensions.watchClicks(page as never);
    page.emit('before-mouse-event', {}, { type: 'mouseDown' });
    await expect(a.ask({ origins: ['https://b.example/*'] })).rejects.toThrow('user gesture');
    // A click of yours elsewhere, then its page asks: refused all the same.
    SHOWN.activeTabContents = page;
    a.clicks();
    await expect(pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, { type: 'frame', sender: page, frame: page.mainFrame })).rejects.toThrow('user gesture');
    SHOWN.activeTabContents = null;
  });

  it.each<[string, (t: Awaited<ReturnType<typeof chord>>) => unknown]>([
    ['another extension is being added there', (t) => void ((t.extensions.adding as unknown as { cardFor: () => object }).cardFor = () => ({}))],
    ['an update waits there', (t) => void ((t.extensions.held as unknown as { cardFor: () => object }).cardFor = () => ({}))],
    ['it’s a folder of yours (development)', (t) => void (t.state.extensions = { [KEY]: { ...t.record()!, source: 'unpacked' } })],
  ])('%s: no card', async (_what, happens) => {
    const a = await asking();
    const under = happens(a.t);
    a.clicks();
    expect(await a.refused(a.ask({ origins: ['https://b.example/*'] }))).toEqual([false, null]);
    // Over before the next test: nothing of this one's is left to call what that one sets up.
    await under;
  });

  // Something of Chord's under way with it: the turn it's in is what refuses, once it's loaded again (Fable's r4 N3 on #877: a row that asked as the give
  // began was refused by the unload alone).
  it.each(['give', 'take back'] as const)('a load of it under way (a %s), its pages still coming back: no card', async (how) => {
    const a = await asking();
    if (how === 'take back') {
      expect(await a.t.extensions.give('default', ID, A)).toBe(true);
      a.t.log.length = 0;
    }
    // Its pages come back only once this is let go: every call waits for it, whoever's.
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    pages.back = () => gate;
    const turn = how === 'give' ? a.t.extensions.give('default', ID, A) : a.t.extensions.takeBack('default', ID, A);
    await vi.waitFor(() => expect(a.t.log).toContain('load 1.0'));
    a.clicks();
    expect(await a.refused(a.ask({ origins: ['https://b.example/*'] }))).toEqual([false, null]);
    letGo();
    // Over (a take back says no here: its scripts require that site).
    expect(await turn).toBe(how === 'give');
  });

  it('its popup in a window you’re not in: no card; its card’s window gone private (never as such): the card goes', async () => {
    const a = await asking();
    const page = Object.assign(tab(`chrome-extension://${ID}/p.html`, a.t.session), { mainFrame: {} });
    pages.popupPage = page;
    pages.lib!.openActionPopup({ extensionId: ID, tab: page, window: FRONT, url: `chrome-extension://${ID}/p.html` });
    pages.front = null;
    a.clicks();
    expect(await a.refused(pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, { type: 'frame', sender: page, frame: page.mainFrame }))).toEqual([false, null]);
    pages.popupPage = null;
    pages.front = FRONT;
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await vi.waitFor(() => expect(a.card()).not.toBeNull());
    SHOWN.isPrivate = true;
    a.t.extensions.asks.look();
    const left = a.card();
    SHOWN.isPrivate = false;
    expect(left).toBeNull();
    expect(await answer).toBe(false);
  });

  it('given as another load than the one that asked: nothing given', async () => {
    const a = await asking();
    const give = (a.t.extensions as unknown as { giveAsked(asker: object, more: Given, load: unknown): Promise<boolean> }).giveAsked.bind(a.t.extensions);
    expect([await give({ profileId: 'default', id: ID, page: null }, { sites: ['https://b.example/*'], permissions: [] }, {}), a.t.log]).toEqual([false, []]);
  });

  it('its popup stays open while its card is up in that window', async () => {
    const a = await asking();
    const page = Object.assign(tab(`chrome-extension://${ID}/p.html`, a.t.session), { mainFrame: {} });
    pages.popupPage = page;
    pages.lib!.openActionPopup({ extensionId: ID, tab: page, window: FRONT, url: `chrome-extension://${ID}/p.html` });
    const popup = pages.popup!;
    expect(popup.options.cardHasKeys()).toBe(false);
    a.clicks();
    const answer = pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, { type: 'frame', sender: page, frame: page.mainFrame });
    await a.shown();
    expect(popup.options.cardHasKeys()).toBe(true);
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, false);
    expect([await answer, popup.options.cardHasKeys()]).toEqual([false, false]);
    pages.popupPage = null;
  });

  it.each<[string, (a: Awaited<ReturnType<typeof asking>>) => void]>([
    ['its one tab is in another profile’s session', (a) => void (a.live[0]![1] = tab('https://a.example/x', {}))],
    ['it isn’t loaded again (nothing in its scripts stopped)', (a) => void ((a.t.extensions as unknown as { give: () => Promise<boolean> }).give = async () => true)],
  ])('given, and %s: no toast', async (_what, happens) => {
    const a = await asking();
    happens(a);
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect([await answer, a.toasts]).toEqual([true, []]);
  });

  it('given, and its one tab is an agent’s: no toast', async () => {
    const a = await asking(undefined, { agentPage: () => true });
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect([await answer, a.toasts]).toEqual([true, []]);
  });

  it('given while you’ve gone to a private window: no toast there', async () => {
    const a = await asking(undefined, { lastWindow: () => PRIVATE });
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    pages.front = FRONT_PRIVATE;
    expect([await answer, a.toasts]).toEqual([true, []]);
  });

  it('a click or key of yours anywhere in its window: its card’s buttons wait a moment again', async () => {
    const a = await asking(undefined, { windowOf: () => 'w1' });
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await vi.waitFor(() => expect(a.card()).not.toBeNull());
    a.t.extensions.asks.seen('w1' as never, a.card()!.id);
    const site = tab('https://a.example/', a.t.session);
    a.t.extensions.watchClicks(site as never);
    // While its buttons wait: they wait 500 ms from this click.
    await new Promise((resolve) => setTimeout(resolve, 300));
    site.emit('before-mouse-event', {}, { type: 'mouseDown' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect(a.card()).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 560));
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, false);
    expect(await answer).toBe(false);
  });

  it('a toast that can’t be said: it has what you allowed all the same', async () => {
    const a = await asking(undefined, { toast: () => { throw new Error('No window.'); } });
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect([await answer, a.t.record()!.access!.given]).toEqual([true, { sites: ['https://b.example/*'], permissions: [] }]);
  });

  it('a page of it asks in a window you’re not in: no card; its worker’s card stays as you leave Chord, its buttons waiting for you to be back (Opus’s S1, N1 on #877)', async () => {
    const a = await asking();
    const page = Object.assign(tab(`chrome-extension://${ID}/p.html`, a.t.session), { mainFrame: {} });
    SHOWN.activeTabContents = page;
    pages.front = null;
    a.clicks();
    expect(await a.refused(pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, { type: 'frame', sender: page, frame: page.mainFrame }))).toEqual([false, null]);
    SHOWN.activeTabContents = null;
    pages.front = FRONT;
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    pages.front = null;
    a.t.extensions.asks.look();
    expect(a.card()).not.toBeNull();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect(a.card()).not.toBeNull();
    // Back in front: once its wait, begun anew, is over.
    pages.front = FRONT;
    await new Promise((resolve) => setTimeout(resolve, 560));
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, false);
    expect(await answer).toBe(false);
  });

  it('a toast’s Reload: only its extension’s last one works (Opus’s N2 on #877)', async () => {
    const a = await asking();
    for (const site of ['https://b.example/*', 'https://c.example/*']) {
      a.clicks();
      const answer = a.ask({ origins: [site] });
      await a.shown();
      a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
      expect(await answer).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 560));
    }
    const [first, last] = a.toasts.map((toast) => (toast[2] as { extensionReload: string }).extensionReload);
    a.t.extensions.reloadFromToast(first!);
    expect(a.reloaded).toEqual([]);
    a.t.extensions.reloadFromToast(last!);
    expect(a.reloaded).toEqual(['n1']);
  });

  it('a page of it asks: only at the top of the tab you’re looking at, as that document', async () => {
    const a = await asking();
    const page = Object.assign(tab(`chrome-extension://${ID}/p.html`, a.t.session), { mainFrame: {} });
    const site = Object.assign(tab('https://a.example/', a.t.session), { mainFrame: {} });
    const frameOf = (contents: typeof page) => ({ type: 'frame', sender: contents, frame: contents.mainFrame });
    // A frame of it in a site's page.
    SHOWN.activeTabContents = site;
    a.clicks();
    expect(await pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, frameOf(site))).toBe(false);
    // Its own page, at the top of the tab in front.
    SHOWN.activeTabContents = page;
    a.clicks();
    const answer = pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, frameOf(page));
    await vi.waitFor(() => expect(a.card()).not.toBeNull());
    // Another document comes in its place: the card goes, as a no.
    page.emit('did-navigate');
    expect(await a.refused(answer)).toEqual([false, null]);
    SHOWN.activeTabContents = null;
  });

  /** `windows.create({type: 'popup'})` from it, at `place` (over Chord's window, unless said), shown without the keyboard. */
  const ownWindow = async (place = { x: 100, y: 100, width: 400, height: 300 }, url = `chrome-extension://${ID}/out.html`) => {
    pages.place = place;
    await (pages.lib as unknown as { createWindow(details: object): Promise<unknown> }).createWindow({ type: 'popup', url, focused: false });
    return pages.made.at(-1)!;
  };
  const AWAY = { x: 1200, y: 0, width: 400, height: 300 };

  it('a window of its own shown over Chord’s while its card is up: the card goes, as a no (Opus’s r2 S1 on #877)', async () => {
    const a = await asking();
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    await ownWindow();
    expect([await answer, a.card(), a.t.record()!.access!.given]).toEqual([false, null, undefined]);
  });

  it('one shown before it asks (in that same click, say): no card', async () => {
    const a = await asking();
    a.clicks();
    await ownWindow();
    expect(await a.refused(a.ask({ origins: ['https://b.example/*'] }))).toEqual([false, null]);
    // Asked from its page at the top of the tab you're looking at, likewise.
    const page = Object.assign(tab(`chrome-extension://${ID}/p.html`, a.t.session), { mainFrame: {} });
    SHOWN.activeTabContents = page;
    a.clicks();
    expect(await a.refused(pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, { type: 'frame', sender: page, frame: page.mainFrame }))).toEqual([false, null]);
    SHOWN.activeTabContents = null;
  });

  it('one shown elsewhere: the card stays, its buttons wait again; moved over Chord’s, the card goes; and one Chord’s window is moved under, at your answer', async () => {
    const a = await asking();
    a.clicks();
    let answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    const win = await ownWindow(AWAY);
    expect(a.card()).not.toBeNull();
    // Shown just now: Allow waits a moment again.
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect(a.card()).not.toBeNull();
    // By window.moveTo, say.
    win.setBounds({ x: 900 });
    expect(await a.refused(answer)).toEqual([false, null]);
    // Away again, and another card; then nothing of its moves, but Chord's window is under it by your answer.
    win.setBounds(AWAY);
    await new Promise((resolve) => setTimeout(resolve, 560));
    a.clicks();
    answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    const was = FRONT.getBounds;
    FRONT.getBounds = () => ({ x: 0, y: 0, width: 1300, height: 800 });
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    FRONT.getBounds = was;
    expect([await answer, a.card(), a.t.record()!.access!.given]).toEqual([false, null, undefined]);
  });

  it('another extension’s window over Chord’s ends its card too: two of one author’s could cover each other’s', async () => {
    const a = await asking();
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    await ownWindow(undefined, `chrome-extension://${'b'.repeat(32)}/out.html`);
    expect([await answer, a.card(), a.t.record()!.access!.given]).toEqual([false, null, undefined]);
  });

  it.each(['closed', 'hide', 'minimize', 'show', 'restore', 'resize'])('one elsewhere, %s: its buttons wait again (Fable’s r2 S4, r3 on #877)', async (event) => {
    const a = await asking();
    const win = await ownWindow(AWAY);
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    win.emit(event);
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect(a.card()).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 560));
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, false);
    expect(await answer).toBe(false);
  });

  it('one hidden over Chord’s: its card comes, and Allow gives it', async () => {
    const a = await asking();
    const win = await ownWindow();
    win.shown = false;
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect(await answer).toBe(true);
  });

  it('gone out by itself, to come back (chrome.runtime.reload()): no card, though Electron still lists it a moment (Fable’s r3 N on #877)', async () => {
    const a = await asking();
    const ext = (a.t.electron as unknown as { getExtension(id: string): unknown }).getExtension(ID);
    a.t.electron.emit('extension-unloaded', {}, ext);
    a.clicks();
    expect(await a.refused(a.ask({ origins: ['https://b.example/*'] }))).toEqual([false, null]);
    // It comes back, and Chord loads it again as it came: over before the next test (Fable's r4 N1 on #877).
    a.t.electron.emit('extension-loaded', {}, ext);
    await vi.waitFor(() => expect(a.t.log).toEqual(['out', 'load 1.0']));
    await vi.waitFor(() => expect([...(a.t.extensions as unknown as { turns: { keys(): Iterable<string> } }).turns.keys()]).not.toContain(KEY));
  });

  it.each<[string, { x: number; y: number; width: number; height: number }]>([
    ['to its right', { x: 1000, y: 100, width: 400, height: 300 }],
    ['to its left', { x: -400, y: 100, width: 400, height: 300 }],
    ['below it', { x: 100, y: 800, width: 400, height: 300 }],
    ['above it', { x: 100, y: -300, width: 400, height: 300 }],
  ])('a window of its own just %s, touching: its card comes, and Allow gives it (Fable’s r3 on #877)', async (_where, place) => {
    const a = await asking();
    await ownWindow(place);
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect(await answer).toBe(true);
  });

  it('one minimized over Chord’s: its card comes, and Allow gives it (Fable’s r3 on #877)', async () => {
    const a = await asking();
    const win = await ownWindow();
    win.minimized = true;
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect(await answer).toBe(true);
  });

  it('a card from its popup: none with a window of its own over Chord’s; one that comes stays while that popup is there (Fable’s r3 on #877)', async () => {
    const a = await asking();
    const page = Object.assign(tab(`chrome-extension://${ID}/p.html`, a.t.session), { mainFrame: {} });
    pages.popupPage = page;
    pages.lib!.openActionPopup({ extensionId: ID, tab: page, window: FRONT, url: `chrome-extension://${ID}/p.html` });
    const asks = () => pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, { type: 'frame', sender: page, frame: page.mainFrame });
    const win = await ownWindow();
    a.clicks();
    expect(await a.refused(asks())).toEqual([false, null]);
    win.minimized = true;
    a.clicks();
    const answer = asks();
    await a.shown();
    a.t.extensions.asks.look();
    expect(a.card()).not.toBeNull();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect(await answer).toBe(true);
    pages.popupPage = null;
  });

  it.each<[string, (s: { gone: boolean }) => () => void]>([
    ['its window closed', () => {
      const was = FRONT.isDestroyed;
      FRONT.isDestroyed = () => true;
      return () => void (FRONT.isDestroyed = was);
    }],
    ['its window gone from Chord’s', (s) => {
      s.gone = true;
      return () => void (s.gone = false);
    }],
  ])('a worker’s card, %s: it goes, as a no (Fable’s r2 S2 on #877)', async (_what, happens) => {
    const s = { gone: false };
    const a = await asking(undefined, { windowById: (id: string) => (s.gone ? undefined : id === 'w1' ? SHOWN : id === 'w2' ? PRIVATE : undefined) });
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    const undo = happens(s);
    a.t.extensions.asks.look();
    expect(await a.refused(answer)).toEqual([false, null]);
    undo();
  });

  it('a page’s card: stays while you’re in another window, goes once another tab is shown there (Fable’s r2 S2 on #877)', async () => {
    const a = await asking();
    const page = Object.assign(tab(`chrome-extension://${ID}/p.html`, a.t.session), { mainFrame: {} });
    SHOWN.activeTabContents = page;
    a.clicks();
    const answer = pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, { type: 'frame', sender: page, frame: page.mainFrame });
    await vi.waitFor(() => expect(a.card()).not.toBeNull());
    pages.front = null;
    a.t.extensions.asks.look();
    expect(a.card()).not.toBeNull();
    pages.front = FRONT;
    SHOWN.activeTabContents = tab('https://a.example/', a.t.session);
    a.t.extensions.asks.look();
    expect(await a.refused(answer)).toEqual([false, null]);
    SHOWN.activeTabContents = null;
  });

  it('a card from its popup goes once that popup is another window’s (Fable’s r2 S2 on #877)', async () => {
    const a = await asking();
    const page = Object.assign(tab(`chrome-extension://${ID}/p.html`, a.t.session), { mainFrame: {} });
    pages.popupPage = page;
    pages.lib!.openActionPopup({ extensionId: ID, tab: page, window: FRONT, url: `chrome-extension://${ID}/p.html` });
    a.clicks();
    const answer = pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, { type: 'frame', sender: page, frame: page.mainFrame });
    await vi.waitFor(() => expect(a.card()).not.toBeNull());
    const popups = (a.t.extensions as unknown as { popups: Map<string, unknown> }).popups;
    popups.set('w3', popups.get('w1'));
    popups.delete('w1');
    a.t.extensions.asks.look();
    expect(await a.refused(answer)).toEqual([false, null]);
    pages.popupPage = null;
  });

  it('taken out: its toast’s Reload does nothing (Opus’s r2 N on #877)', async () => {
    const a = await asking();
    a.clicks();
    const answer = a.ask({ origins: ['https://b.example/*'] });
    await a.shown();
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, true);
    expect(await answer).toBe(true);
    const { extensionReload: token } = a.toasts[0]![2] as { extensionReload: string };
    a.t.extensions.remove('default', ID);
    a.t.extensions.reloadFromToast(token);
    expect(a.reloaded).toEqual([]);
  });

  it('selectTab closes an open popup only on a real tab switch when no permission card is up (Opus SF1)', async () => {
    const activeContents = tab('https://a.example/x', {});
    const otherContents = tab('https://a.example/y', {});
    const activated: string[] = [];
    const a = await asking(
      [
        ['n1', 'https://a.example/x'],
        ['n2', 'https://a.example/y'],
      ],
      {
        nodeFor: (c: unknown) => (c === activeContents ? 'n1' : c === otherContents ? 'n2' : undefined),
        dispatch: (cmd: { t: string; nodeId?: string; extension?: InstalledExtension }) => {
          if (cmd.t === 'tab.activate') {
            activated.push(cmd.nodeId!);
            return;
          }
          a.t.state.extensions = cmd.t === 'extension.forget' ? {} : { [KEY]: cmd.extension! };
        },
      },
    );
    a.t.state.windows = {
      w1: { id: 'w1', activeChordId: 'c1', activeTab: { c1: 'n1' } } as never,
    };
    a.t.state.nodes = {
      c1: {
        n1: { id: 'n1', chordId: 'c1', kind: 'tab', section: 'tabs', parentId: null, position: 'a', url: 'https://a.example/x', title: '' },
        n2: { id: 'n2', chordId: 'c1', kind: 'tab', section: 'tabs', parentId: null, position: 'b', url: 'https://a.example/y', title: '' },
      } as never,
    };
    const popupContents = Object.assign(tab(`chrome-extension://${ID}/p.html`, a.t.session), { mainFrame: {} });
    pages.popupPage = popupContents;

    // Re-selecting the already-active tab never dismisses an open popup (e.g. another extension's).
    pages.lib!.openActionPopup({ extensionId: ID, tab: popupContents, window: FRONT, url: `chrome-extension://${ID}/p.html` });
    pages.lib!.selectTab(activeContents, FRONT);
    expect(pages.popup!.closed).toBe(false);
    expect(activated).toEqual([]);

    // While a permission card is up in that window, even switching tabs keeps the popup open.
    a.clicks();
    const answer = pages.lib!.requestPermissions({ id: ID }, { origins: ['https://b.example/*'] }, { type: 'frame', sender: popupContents, frame: popupContents.mainFrame });
    await a.shown();
    pages.lib!.selectTab(otherContents, FRONT);
    expect(pages.popup!.closed).toBe(false);
    expect(activated).toEqual(['n2']);
    a.t.extensions.asks.respond('w1' as never, a.card()!.id, false);
    await answer;

    // With no card up, switching to a different tab closes the popup and activates the tab.
    pages.lib!.selectTab(otherContents, FRONT);
    expect(pages.popup!.closed).toBe(true);
    expect(activated).toEqual(['n2', 'n2']);
    pages.popupPage = null;
  });
});
