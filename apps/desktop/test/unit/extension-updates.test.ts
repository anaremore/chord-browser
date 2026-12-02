/**
 * Updating Web Store extensions (main/extensions/index.ts) while the
 * unpacking happens in a worker: update checks don't overlap, and an
 * extension removed partway through its update stays removed. The packages
 * go through the real worker; Electron's extension engine is a stand-in.
 */
import type { InstalledExtension, State } from '@chord/core';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { crx3, extensionIdOf, keyPair, sha256Hex, spki, zip } from '../fixtures/crx';
import { buildUnpackWorker } from '../fixtures/extension-worker';

/** What the stand-in engine has loaded (id → folder), and a hook to hold a load open. */
const engine = vi.hoisted(() => ({
  loaded: new Map<string, string>(),
  beforeLoad: null as null | ((path: string) => Promise<void>),
  /** #528: the extension has a service worker; it heard onInstalled; its worker started at all. */
  worker: false,
  told: true as boolean | Promise<boolean>,
  ran: true,
  /** The install step's whole wait, and each step's deadline as it was called (round 1 of #541). */
  waitMs: 15_000,
  deadlines: [] as [string, number | undefined][],
  /** The rulesets' answer (held, if a promise), and how long they take to go in (round 2 of #541). */
  rulesets: true as boolean | Promise<boolean>,
  rulesetsMs: 0,
  /** Loads and unloads, counted as the real host does (#564, #571). */
  loads: 0,
  /** The rulesets asked for, each time. */
  asked: [] as { ids: string[]; ifNone: boolean }[],
  /** #686: what else its manifest says (its rulesets, a popup). */
  manifest: {} as Record<string, unknown>,
}));

/** One ruleset its manifest enables, and one it doesn't. */
const RULES = vi.hoisted(() => ({ declarative_net_request: { rule_resources: [{ id: 'ads', enabled: true }, { id: 'extra', enabled: false }] } }));

vi.mock('electron', () => ({ BaseWindow: class {}, BrowserWindow: class {}, Menu: {}, nativeImage: {}, WebContentsView: class {} }));
vi.mock('../../src/main/ipc', () => ({ send: () => {} }));
vi.mock('../../src/main/extensions/popup', () => ({ ExtensionPopup: class {} }));
vi.mock('../../src/main/extensions/host', () => ({
  get WORKER_WAIT_MS() {
    return engine.waitMs;
  },
  within: <T>(promise: Promise<T>, ms: number) => Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]),
  ExtensionHost: class {
    readonly session = { serviceWorkers: { startWorkerForScope: async () => {} } };
    async load(path: string) {
      await engine.beforeLoad?.(path);
      const manifest = JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8')) as { name: string; version: string };
      const id = path.split(/[\\/]/).at(-2)!;
      engine.loaded.set(id, path);
      engine.loads++;
      return { id, name: manifest.name, version: manifest.version, manifest };
    }
    unload(id: string) {
      engine.loaded.delete(id);
      engine.loads++;
    }
    loadOver() {
      const now = engine.loads;
      return () => engine.loads !== now;
    }
    // No proxy being set in these sessions (#468): nothing to wait for.
    ready() {
      return null;
    }
    get(id: string) {
      const path = engine.loaded.get(id);
      return path ? { id, manifest: { manifest_version: 3, ...engine.manifest, ...(engine.worker ? { ...RULES, background: { service_worker: 'sw.js' } } : {}) } } : null;
    }
    async notifyInstalled(_id: string, _details: unknown, deadline?: number) {
      engine.deadlines.push(['told', deadline]);
      return await engine.told;
    }
    async workerRan() {
      return engine.ran;
    }
    async enableStaticRulesets(_id: string, ids: string[], ask: { deadline?: number; ifNone?: boolean; on(ids: string[]): void }) {
      engine.deadlines.push(['rulesets', ask.deadline]);
      engine.asked.push({ ids, ifNone: Boolean(ask.ifNone) });
      if (engine.rulesetsMs) await new Promise((resolve) => setTimeout(resolve, engine.rulesetsMs));
      const on = await engine.rulesets;
      if (on) ask.on(ids);
      return on;
    }
  },
}));

const { Extensions } = await import('../../src/main/extensions/index');

const developer = keyPair('rsa');
const publisher = keyPair('ec');
const publisherKeyHash = sha256Hex(spki(publisher.publicKey));
const id = extensionIdOf(developer.publicKey);
const pkg = (version: string) => crx3(zip({ 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Fixture', version }), 'a.js': `/* ${version} */` }), developer, [developer, publisher]);
const v1 = pkg('1.0');
const v2 = pkg('2.0');

let dir: string;
let workerPath: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'chord-ext-updates-'));
  workerPath = await buildUnpackWorker(dir);
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));

let n = 0;
let root: string;
let state: State;
let downloads: number;
/** Resolves a download that's waiting (when a test holds it). */
let release: (() => void) | null;
let holdDownload: boolean;
let announced: string;

function setup({ updateDeadlineMs = 30_000 } = {}) {
  const extensions = new Extensions({
    state: () => state,
    tabMoves: { load: vi.fn(), reload: vi.fn(), go: vi.fn() },
    dispatch: (command) => {
      const extensions = { ...state.extensions };
      if (command.t === 'extension.record') extensions[`${command.extension.profileId}:${command.extension.id}`] = command.extension;
      else if (command.t === 'extension.forget') delete extensions[`${command.profileId}:${command.id}`];
      state = { ...state, extensions };
    },
    profileSession: () => ({}) as never,
    root,
    preloadPath: 'unused',
    unpackWorkerPath: workerPath,
    publisherKeyHash,
    updateDeadlineMs,
    webStore: {
      check: async () => [{ id, status: 'ok', version: '2.0', codebase: 'https://example.com/a.crx', sha256: announced }],
      download: async () => {
        downloads++;
        if (holdDownload) await new Promise<void>((resolve) => (release = resolve));
        return Buffer.from(v2);
      },
    } as never,
    windows: () => [],
    windowById: () => undefined,
    lastWindow: () => undefined,
    windowOfNode: () => undefined,
    nodeFor: () => undefined,
    liveTabs: () => [],
    ensureTab: () => undefined,
    toast: () => {},
    openSettings: () => {},
    changed: () => {},
  });
  // The profile's engine, with version 1.0 loaded, as after launch.
  extensions.reconcile();
  return extensions;
}

const record = () => state.extensions[`default:${id}`];
/** The install step's finish for the record as it is now, as a launch runs it (private: finishInstall). */
const finish = (extensions: ReturnType<typeof setup>) => (extensions as unknown as { finishInstall(r: InstalledExtension): Promise<void> }).finishInstall(record()!);
const folder = (version: string) => join(root, 'default', id, `${version}_0`);

beforeEach(async () => {
  root = join(dir, `root-${n++}`);
  downloads = 0;
  release = null;
  holdDownload = false;
  announced = sha256Hex(v2);
  engine.loaded.clear();
  engine.beforeLoad = null;
  engine.worker = false;
  engine.told = true;
  engine.ran = true;
  engine.waitMs = 15_000;
  engine.deadlines = [];
  engine.rulesets = true;
  engine.rulesetsMs = 0;
  engine.manifest = {};
  engine.asked = [];
  // Version 1.0, installed and loaded, as the installer leaves it.
  const { unpackInWorker } = await import('../../src/main/extensions/unpack');
  await unpackInWorker(workerPath, { crx: Buffer.from(v1), id, version: '1.0', dest: folder('1.0'), publisherKeyHash });
  engine.loaded.set(id, folder('1.0'));
  const installed: InstalledExtension = { id, profileId: 'default', name: 'Fixture', version: '1.0', source: 'store', path: folder('1.0'), notifiedVersion: '1.0', pinned: true, installedAt: 1, updatedAt: 1 };
  state = { extensions: { [`default:${id}`]: installed }, settings: {} } as unknown as State;
});

/** Wait until the update has asked for its download. */
const downloading = () => vi.waitFor(() => expect(release).not.toBeNull());

describe('updating extensions with the unpacking in a worker', () => {
  it('updates, and removes the old version’s folder', async () => {
    expect(await setup().checkForUpdates()).toBe(1);
    expect(record()).toMatchObject({ version: '2.0', path: folder('2.0'), notifiedVersion: '2.0' });
    expect(engine.loaded.get(id)).toBe(folder('2.0'));
    expect(existsSync(folder('1.0'))).toBe(false);
  });

  it('a record whose folder is outside Chord’s extensions folder (restored from elsewhere): updated, and that folder is never deleted (#590)', async () => {
    const outside = join(dir, `outside-${n++}`, '1.0_0');
    cpSync(folder('1.0'), outside, { recursive: true });
    engine.loaded.set(id, outside);
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, path: outside } } } as unknown as State;
    expect(await setup().checkForUpdates()).toBe(1);
    expect(record()).toMatchObject({ version: '2.0', path: folder('2.0') });
    expect(existsSync(join(outside, 'manifest.json'))).toBe(true);
  });

  it('#528: an update its worker never heard of, the worker never having started: not recorded as done, so it’s tried again', async () => {
    engine.worker = true;
    engine.told = false;
    engine.ran = false;
    await setup().checkForUpdates();
    expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '1.0' });
  });

  it('#528: an update its worker ran for but doesn’t listen to (some don’t): recorded, one try per version', async () => {
    engine.worker = true;
    engine.told = false;
    engine.ran = true;
    await setup().checkForUpdates();
    expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0' });
  });

  it('#541 r2, B1: its worker ran but never listens, so the send never settles (the real router): recorded at the wait, and its rulesets aren’t sent again at the next launch', async () => {
    engine.worker = true;
    // Long enough that onInstalled's wait ends at the deadline itself, as in Chord (15 s): the Add's wait runs a moment
    // past it (round 3 of #541).
    engine.waitMs = 1_200;
    engine.told = new Promise<boolean>(() => {});
    engine.ran = true;
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, notifiedVersion: null } } } as unknown as State;
    const extensions = setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await extensions.checkForUpdates();
      // Recorded by the time the Add stops waiting, and not said to be still waiting (round 3 of #541).
      expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0' });
      expect(warn.mock.calls.flat().map(String).join(' ')).not.toContain('still waiting');
    } finally {
      warn.mockRestore();
    }
    // The next launch's finish: done, nothing sent again (on 7a61a8d3 its rulesets went in again every launch).
    const sent = engine.deadlines.length;
    await finish(extensions);
    expect(engine.deadlines.length).toBe(sent);
  });

  it('runs one check at a time: a second check while one runs gets the same one', async () => {
    holdDownload = true;
    const extensions = setup();
    const scheduled = extensions.checkForUpdates();
    await downloading();
    const fromSettings = extensions.checkForUpdates();
    expect(fromSettings).toBe(scheduled);
    release!();
    expect(await Promise.all([scheduled, fromSettings])).toEqual([1, 1]);
    expect(downloads).toBe(1);
    expect(record()).toMatchObject({ version: '2.0', path: folder('2.0') });
    expect(JSON.parse(readFileSync(join(folder('2.0'), 'manifest.json'), 'utf8')).version).toBe('2.0');
    // Once it's done, the next check is a new one (and finds nothing newer).
    expect(await extensions.checkForUpdates()).toBe(0);
  });

  it('keeps the version that works when the download doesn’t match the announced hash', async () => {
    announced = sha256Hex('something else');
    expect(await setup().checkForUpdates()).toBe(0);
    expect(record()).toMatchObject({ version: '1.0', path: folder('1.0') });
    expect(engine.loaded.get(id)).toBe(folder('1.0'));
    expect(existsSync(folder('2.0'))).toBe(false);
  });

  it('an extension removed while its update downloads and unpacks stays removed', async () => {
    holdDownload = true;
    const extensions = setup();
    const check = extensions.checkForUpdates();
    await downloading();
    extensions.remove('default', id);
    release!();
    expect(await check).toBe(0);
    expect(record()).toBeUndefined();
    expect(engine.loaded.has(id)).toBe(false);
    expect(existsSync(folder('2.0'))).toBe(false);
    // The old folder stays until next launch, so Undo can bring it back.
    expect(existsSync(folder('1.0'))).toBe(true);
  });

  it('an extension removed while its new version loads stays removed', async () => {
    const extensions = setup();
    engine.beforeLoad = async (path) => {
      if (path === folder('2.0')) extensions.remove('default', id);
    };
    expect(await extensions.checkForUpdates()).toBe(0);
    expect(record()).toBeUndefined();
    expect(engine.loaded.has(id)).toBe(false);
    expect(existsSync(folder('2.0'))).toBe(false);
  });

  it('Remove, then Undo, while it updates: the update goes ahead', async () => {
    holdDownload = true;
    const extensions = setup();
    const check = extensions.checkForUpdates();
    await downloading();
    const before = record()!;
    extensions.remove('default', id);
    expect(record()).toBeUndefined();
    // Undo puts the same record back (extension.restore).
    state = { ...state, extensions: { ...state.extensions, [`default:${id}`]: before } };
    release!();
    expect(await check).toBe(1);
    expect(record()).toMatchObject({ version: '2.0', path: folder('2.0'), notifiedVersion: '2.0' });
    expect(engine.loaded.get(id)).toBe(folder('2.0'));
    expect(existsSync(folder('1.0'))).toBe(false);
  });

  it('#541 r1, SF2: onInstalled heard after the wait: the update finishes at the wait, and the version is recorded once it’s heard, in the same session', async () => {
    engine.worker = true;
    engine.waitMs = 300;
    // Its worker not known to have run: kept waiting (round 2: one that ran is recorded at the wait).
    engine.ran = false;
    let hear: (v: boolean) => void = () => undefined;
    engine.told = new Promise<boolean>((resolve) => (hear = resolve));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const t0 = Date.now();
      expect(await setup().checkForUpdates()).toBe(1);
      expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '1.0' });
      // SF3: said, with what it's waiting for.
      expect(warn.mock.calls.flat().join(' ')).toContain('still waiting for its worker (onInstalled)');
      // Heard at 1.1 s, past onInstalled's own wait: a worker that never ran is still waited for then (round 3 of #541).
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, 1_100 - (Date.now() - t0))));
      expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '1.0' });
      hear(true);
      await vi.waitFor(() => expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0' }));
    } finally {
      warn.mockRestore();
    }
  });

  it('#541 r1, SF3: a step not done says what wasn’t', async () => {
    engine.worker = true;
    engine.told = false;
    engine.ran = false;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await setup().checkForUpdates();
      expect(warn.mock.calls.flat().join(' ')).toContain('install step not done: onInstalled (its worker never ran)');
    } finally {
      warn.mockRestore();
    }
  });

  it('#541 r3 (Fable’s S1): a first install whose rulesets didn’t go in, its worker run and told: not recorded, and the warning names its rulesets', async () => {
    engine.worker = true;
    engine.rulesets = false;
    engine.told = true;
    engine.ran = true;
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, notifiedVersion: null } } } as unknown as State;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await setup().checkForUpdates();
      expect(record()).toMatchObject({ version: '2.0', notifiedVersion: null });
      const said = warn.mock.calls.flat().map(String).join(' ');
      expect(said).toContain('install step not done: its rulesets');
      expect(said).not.toContain('onInstalled (its worker never ran)');
    } finally {
      warn.mockRestore();
    }
  });

  it('#541 r1, N1: a first install’s two steps share one deadline, though the first took a while (round 2: a fresh one would differ)', async () => {
    engine.worker = true;
    engine.rulesetsMs = 60;
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, notifiedVersion: null } } } as unknown as State;
    await setup().checkForUpdates();
    expect(engine.deadlines.map(([step]) => step)).toEqual(['rulesets', 'told']);
    expect(engine.deadlines[0]![1]).toBeGreaterThan(0);
    expect(engine.deadlines[1]![1]).toBe(engine.deadlines[0]![1]);
  });

  it('#541 r3: rulesets that went in near the deadline, and a worker that ran but never listens: the Add waits out onInstalled’s own wait, and it’s recorded, never said to be still waiting', async () => {
    engine.worker = true;
    engine.waitMs = 300;
    engine.rulesetsMs = 350;
    engine.told = new Promise<boolean>(() => {});
    engine.ran = true;
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, notifiedVersion: null } } } as unknown as State;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await setup().checkForUpdates();
      expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0' });
      expect(warn.mock.calls.flat().map(String).join(' ')).not.toContain('still waiting');
    } finally {
      warn.mockRestore();
    }
  });

  it('#541 r2: one finish per version at a time: asked again while it waits, nothing is sent twice', async () => {
    engine.worker = true;
    engine.waitMs = 300;
    engine.told = new Promise<boolean>(() => {});
    engine.ran = false;
    const extensions = setup();
    await extensions.checkForUpdates();
    await finish(extensions);
    expect(engine.deadlines.filter(([step]) => step === 'told').length).toBe(1);
  });

  it('#541 r2: a finish over is forgotten: asked again after one not done, it’s tried again', async () => {
    engine.worker = true;
    engine.told = false;
    engine.ran = false;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const extensions = setup();
      await extensions.checkForUpdates();
      await finish(extensions);
      expect(engine.deadlines.filter(([step]) => step === 'told').length).toBe(2);
    } finally {
      warn.mockRestore();
    }
  });

  it('#541 r2: heard late, after the extension moved to another version meanwhile: that version isn’t marked as told', async () => {
    engine.worker = true;
    engine.waitMs = 300;
    engine.ran = false;
    let hear: (v: boolean) => void = () => undefined;
    engine.told = new Promise<boolean>((resolve) => (hear = resolve));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await setup().checkForUpdates();
      state = { ...state, extensions: { [`default:${id}`]: { ...record()!, version: '3.0' } } } as unknown as State;
      hear(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(record()).toMatchObject({ version: '3.0', notifiedVersion: '1.0' });
    } finally {
      warn.mockRestore();
    }
  });

  it('#541 r2: rulesets that went in after the wait: onInstalled gets a wait of its own from then, not the one already over', async () => {
    engine.worker = true;
    engine.waitMs = 300;
    engine.rulesetsMs = 500;
    engine.told = new Promise<boolean>(() => {});
    engine.ran = false;
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, notifiedVersion: null } } } as unknown as State;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await setup().checkForUpdates();
      await vi.waitFor(() => expect(engine.deadlines.map(([step]) => step)).toEqual(['rulesets', 'told']), { timeout: 3_000 });
      expect(engine.deadlines[1]![1]! - engine.deadlines[0]![1]!).toBeGreaterThan(500);
    } finally {
      warn.mockRestore();
    }
  });

  it('#541 r2: a step that fails outright says so, and is tried again', async () => {
    engine.worker = true;
    engine.told = Promise.reject(new Error('the router broke'));
    engine.told.catch(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const extensions = setup();
      await extensions.checkForUpdates();
      expect(warn.mock.calls.flat().map(String).join(' ')).toContain('install step failed');
      expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '1.0' });
      // Not recorded, and not held as under way: the next finish (the next launch's) tries it again, and records it.
      engine.told = true;
      await finish(extensions);
      expect(engine.deadlines.filter(([step]) => step === 'told').length).toBe(2);
      expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0' });
    } finally {
      warn.mockRestore();
    }
  });

  it('a step that never settles fails that extension’s update at its deadline, and the check still finishes', async () => {
    const extensions = setup({ updateDeadlineMs: 500 });
    engine.beforeLoad = (path) => (path === folder('2.0') ? new Promise<void>(() => {}) : Promise.resolve());
    const started = Date.now();
    expect(await extensions.checkForUpdates()).toBe(0);
    expect(Date.now() - started).toBeGreaterThanOrEqual(450);
    expect(record()).toMatchObject({ version: '1.0', path: folder('1.0') });
    // The next check is a new one, and leaves the stuck update alone instead of unpacking beside it.
    expect(await extensions.checkForUpdates()).toBe(0);
    expect(downloads).toBe(1);
  });

  it('adding the extension again while its old update finishes waits for it, then installs', async () => {
    holdDownload = true;
    const extensions = setup();
    const check = extensions.checkForUpdates();
    await downloading();
    extensions.remove('default', id);
    holdDownload = false;
    const install = extensions.install('default', id);
    release!();
    expect(await check).toBe(0);
    expect(await install).toEqual({ ok: true, name: 'Fixture' });
    expect(record()).toMatchObject({ version: '2.0', path: folder('2.0') });
    expect(engine.loaded.get(id)).toBe(folder('2.0'));
  });

  // #556: an Add says Added once the extension is loaded and its rulesets are on, never waiting out onInstalled for an
  // extension that doesn't listen (some don't: Adding… showed for 15 s). onInstalled goes on, and is recorded when heard.
  /** Removed, then added again from the store, with these steps. */
  const addAgain = async () => {
    const extensions = setup();
    extensions.remove('default', id);
    const result = await extensions.install('default', id);
    return { extensions, result };
  };

  it('#556: its worker never hears onInstalled: Added at once (not after the 15 s wait), and recorded once it’s heard', async () => {
    engine.worker = true;
    engine.ran = false;
    let hear: (v: boolean) => void = () => undefined;
    engine.told = new Promise<boolean>((resolve) => (hear = resolve));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { result } = await addAgain();
      expect(result).toEqual({ ok: true, name: 'Fixture' });
      expect(record()).toMatchObject({ version: '2.0', notifiedVersion: null });
      hear(true);
      await vi.waitFor(() => expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0' }));
      expect(engine.deadlines.filter(([step]) => step === 'told').length).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('#556: the Add waits for its rulesets: Added only once they’re on', async () => {
    engine.worker = true;
    engine.told = true;
    let turnOn: (v: boolean) => void = () => undefined;
    engine.rulesets = new Promise<boolean>((resolve) => (turnOn = resolve));
    const extensions = setup();
    extensions.remove('default', id);
    let added = false;
    const install = extensions.install('default', id).then((r) => ((added = true), r));
    await vi.waitFor(() => expect(engine.deadlines.map(([step]) => step)).toContain('rulesets'));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(added).toBe(false);
    turnOn(true);
    expect(await install).toEqual({ ok: true, name: 'Fixture' });
  });

  it('#556: one that listens hears onInstalled once, as an install, and it’s recorded', async () => {
    engine.worker = true;
    engine.told = true;
    const { result } = await addAgain();
    expect(result).toEqual({ ok: true, name: 'Fixture' });
    await vi.waitFor(() => expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0' }));
    expect(engine.deadlines.map(([step]) => step)).toEqual(['rulesets', 'told']);
  });

  it('#571: removed while onInstalled is waiting, and the same version added again: the new copy’s rulesets go on, and only its own step records it', async () => {
    engine.worker = true;
    engine.ran = false;
    let hearOld: (v: boolean) => void = () => undefined;
    engine.told = new Promise<boolean>((resolve) => (hearOld = resolve));
    const { extensions } = await addAgain();
    expect(engine.deadlines.map(([step]) => step)).toEqual(['rulesets', 'told']);
    // Removed, and added again before the old copy's step has ended.
    extensions.remove('default', id);
    let hearNew: (v: boolean) => void = () => undefined;
    engine.told = new Promise<boolean>((resolve) => (hearNew = resolve));
    expect(await extensions.install('default', id)).toEqual({ ok: true, name: 'Fixture' });
    expect(engine.deadlines.map(([step]) => step)).toEqual(['rulesets', 'told', 'rulesets', 'told']);
    // The old step ends now, as heard: the new copy isn't done by it, and its own step is still the one under way.
    hearOld(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(record()).toMatchObject({ version: '2.0', notifiedVersion: null });
    void finish(extensions);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(engine.deadlines.length).toBe(4);
    hearNew(true);
    await vi.waitFor(() => expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0' }));
  });

  it('#571: removed while onInstalled is waiting, then Undo, and a proxy change’s reload: each load does its own install step, until one is done', async () => {
    engine.worker = true;
    engine.ran = false;
    engine.told = new Promise<boolean>(() => undefined);
    const { extensions } = await addAgain();
    const added = record()!;
    extensions.remove('default', id);
    // Undo: it's in state again, and reconcile loads it.
    state = { ...state, extensions: { [`default:${id}`]: added } };
    extensions.reconcile();
    await vi.waitFor(() => expect(engine.deadlines.map(([step]) => step)).toEqual(['rulesets', 'told', 'told']));
    // Its rulesets, on since the first, are never turned on again (#686). A proxy change loads its session's extensions again.
    engine.told = true;
    const { session } = (extensions as unknown as { host(p: string, make: boolean): { session: Electron.Session } }).host('default', false);
    await extensions.restartIn(session);
    await vi.waitFor(() => expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0' }));
    expect(engine.deadlines.length).toBe(4);
    // Done: another reload does nothing more.
    await extensions.restartIn(session);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(engine.deadlines.length).toBe(4);
  });

  it('#571: removed while its rulesets are waiting, and added again: the old step never sends the new copy an onInstalled of its own', async () => {
    engine.worker = true;
    engine.told = true;
    const { extensions } = await addAgain();
    await vi.waitFor(() => expect(record()).toMatchObject({ notifiedVersion: '2.0' }));
    // As a launch finds one whose step wasn't done.
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, notifiedVersion: null, rulesetsOn: undefined } } };
    engine.deadlines = [];
    let oldRulesets: (v: boolean) => void = () => undefined;
    engine.rulesets = new Promise<boolean>((resolve) => (oldRulesets = resolve));
    void finish(extensions);
    extensions.remove('default', id);
    engine.rulesets = true;
    expect(await extensions.install('default', id)).toEqual({ ok: true, name: 'Fixture' });
    await vi.waitFor(() => expect(record()).toMatchObject({ notifiedVersion: '2.0' }));
    oldRulesets(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(engine.deadlines.map(([step]) => step)).toEqual(['rulesets', 'rulesets', 'told']);
  });

  it('#686: no service worker, only rules: the rulesets its manifest enables go on before Added, and it’s recorded with no onInstalled', async () => {
    engine.manifest = RULES;
    let turnOn: (v: boolean) => void = () => undefined;
    engine.rulesets = new Promise<boolean>((resolve) => (turnOn = resolve));
    const extensions = setup();
    extensions.remove('default', id);
    let added = false;
    const install = extensions.install('default', id).then((r) => ((added = true), r));
    await vi.waitFor(() => expect(engine.asked).toEqual([{ ids: ['ads'], ifNone: false }]));
    expect(added).toBe(false);
    expect(record()).toMatchObject({ notifiedVersion: null });
    turnOn(true);
    expect(await install).toEqual({ ok: true, name: 'Fixture' });
    await vi.waitFor(() => expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0', rulesetsOn: ['ads'] }));
    expect(engine.deadlines.map(([step]) => step)).toEqual(['rulesets']);
  });

  it('#686: its rulesets refused: not recorded as done, so they’re tried again at the next launch', async () => {
    engine.manifest = RULES;
    engine.rulesets = false;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { extensions } = await addAgain();
    expect(record()).toMatchObject({ version: '2.0', notifiedVersion: null });
    expect(warn.mock.calls.flat().join(' ')).toContain('its rulesets');
    warn.mockRestore();
    engine.rulesets = true;
    await finish(extensions);
    expect(record()).toMatchObject({ notifiedVersion: '2.0' });
  });

  it('#686: one added before, its rulesets never on: with no worker they go on once, if it has none on; with a worker it’s left alone', async () => {
    const extensions = setup();
    const asks = async (manifest: Record<string, unknown>, worker = false) => {
      engine.manifest = manifest;
      engine.worker = worker;
      engine.asked = [];
      await finish(extensions);
      return engine.asked;
    };
    expect(await asks(RULES, true), 'a worker: asked for as it was added').toEqual([]);
    expect(await asks({}), 'no rules').toEqual([]);
    expect(await asks({ ...RULES, manifest_version: 2 }), 'Manifest V2').toEqual([]);
    expect(record()!.rulesetsOn).toBeUndefined();
    expect(await asks(RULES)).toEqual([{ ids: ['ads'], ifNone: true }]);
    // It isn't told it was installed again.
    expect(record()).toMatchObject({ notifiedVersion: '1.0', rulesetsOn: ['ads'] });
    expect(engine.deadlines.map(([step]) => step)).toEqual(['rulesets']);
    // Once: what it does with them since is its own.
    expect(await asks(RULES)).toEqual([]);
  });

  it('#686: turned on once, they’re never turned on again: not at a launch, an update, nor a first step tried again', async () => {
    // A worker that never hears onInstalled: its step isn't done, so a launch tries it again, without its rulesets.
    engine.worker = true;
    engine.ran = false;
    engine.told = new Promise<boolean>(() => undefined);
    const { extensions } = await addAgain();
    expect(record()).toMatchObject({ version: '2.0', notifiedVersion: null, rulesetsOn: ['ads'] });
    extensions.reconcile();
    engine.loads++;
    engine.told = true;
    await finish(extensions);
    expect(record()).toMatchObject({ notifiedVersion: '2.0', rulesetsOn: ['ads'] });
    expect(engine.asked.length).toBe(1);
    // An update, with no worker: only a ruleset that's new in it.
    engine.worker = false;
    engine.manifest = { declarative_net_request: { rule_resources: [{ id: 'ads', enabled: true }, { id: 'fresh', enabled: true }] } };
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, version: '3.0' } } };
    await finish(extensions);
    expect(engine.asked.slice(1)).toEqual([{ ids: ['fresh'], ifNone: false }]);
    expect(record()).toMatchObject({ notifiedVersion: '3.0', rulesetsOn: ['ads', 'fresh'] });
  });

  it('#686: removed while it’s still being added, then Undo: it’s loaded once that Add is over', async () => {
    engine.worker = true;
    let turnOn: (v: boolean) => void = () => undefined;
    engine.rulesets = new Promise<boolean>((resolve) => (turnOn = resolve));
    const extensions = setup();
    extensions.remove('default', id);
    const install = extensions.install('default', id);
    await vi.waitFor(() => expect(engine.deadlines.length).toBe(1));
    const added = record()!;
    extensions.remove('default', id);
    expect(engine.loaded.has(id)).toBe(false);
    // Undo, as the store's change brings it to reconcile: the Add under way still has it.
    state = { ...state, extensions: { [`default:${id}`]: added } };
    extensions.reconcile();
    engine.rulesets = true;
    turnOn(true);
    await install;
    await vi.waitFor(() => expect(engine.loaded.get(id)).toBe(added.path));
    // And its install step is done by that load.
    await vi.waitFor(() => expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0' }));
  });

  it('#334 (Neon’s SF2 (1)): twins sharing the old version’s folder: the first update leaves it (the twin still runs from it); once the twin updates too, it goes', async () => {
    // A twin (its profile's id in another case) installed the same version before #319: one folder for both.
    const twin: InstalledExtension = { ...record()!, profileId: 'DEFAULT' };
    state = { ...state, extensions: { ...state.extensions, [`DEFAULT:${id}`]: twin } } as State;
    // The second download waits, from the moment the first update loads its new version.
    engine.beforeLoad = async (path) => {
      if (path.includes('2.0')) holdDownload = true;
    };
    const check = setup().checkForUpdates();
    await downloading();
    // One updated; the twin's still on 1.0, so its folder stays.
    expect(existsSync(folder('1.0'))).toBe(true);
    release!();
    expect(await check).toBe(2);
    // Both moved off: the old folder goes, and each has its own new one.
    expect(existsSync(folder('1.0'))).toBe(false);
    const paths = [state.extensions[`default:${id}`]!.path, state.extensions[`DEFAULT:${id}`]!.path];
    expect(paths[0]!.toLowerCase()).not.toBe(paths[1]!.toLowerCase());
  });
});

