/**
 * Updating Web Store extensions (main/extensions/index.ts) while the
 * unpacking happens in a worker: update checks don't overlap, and an
 * extension removed partway through its update stays removed. The packages
 * go through the real worker; Electron's extension engine is a stand-in.
 */
import { accessOf, agreedTo } from '@chord/core/extension-access';
import type { InstalledExtension, State } from '@chord/core';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  /** What each onInstalled said. */
  details: [] as unknown[],
  /** The rulesets' answer (held, if a promise), and how long they take to go in (round 2 of #541). */
  rulesets: true as boolean | Promise<boolean>,
  rulesetsMs: 0,
  /** Loads and unloads, counted as the real host does (#564, #571). */
  loads: 0,
  /** The rulesets asked for, each time. */
  asked: [] as { enable: string[]; how: string; others?: string[] }[],
  /** Before a load: the stand-in each time (its manifest and files), what was asked of it, and which Chromium refuses; what the old version has on. */
  presets: [] as { manifest: Record<string, unknown>; files: string[]; enable: string[]; others: string[]; before: string[]; loaded: boolean }[],
  refuses: [] as string[] | null,
  on: [] as string[] | null,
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
    loadedFrom = (id: string) => engine.loaded.get(id) ?? null;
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
      if (!path) return null;
      // Its own rulesets, if it has any on disk.
      const own = existsSync(join(path, 'manifest.json')) ? (JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8')) as Record<string, unknown>)['declarative_net_request'] : undefined;
      return { id, manifest: { manifest_version: 3, ...engine.manifest, ...(engine.worker ? { ...RULES, background: { service_worker: 'sw.js' } } : {}), ...(own ? { declarative_net_request: own } : {}) } };
    }
    async notifyInstalled(_id: string, details: unknown, deadline?: number) {
      engine.details.push(details);
      engine.deadlines.push(['told', deadline]);
      return await engine.told;
    }
    async workerRan() {
      return engine.ran;
    }
    readonly profileId = 'default';
    async enabledRulesets() {
      return engine.on;
    }
    async presetRulesets(id: string, folder: string, ask: { enable: string[]; others: string[]; before: string[] }) {
      engine.presets.push({ manifest: JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as Record<string, unknown>, files: (readdirSync(folder, { recursive: true }) as string[]).sort(), ...ask, loaded: engine.loaded.has(id) });
      return engine.refuses;
    }
    async setRulesets(_id: string, ask: { enable: string[]; how: string; others?: string[]; deadline?: number; set(refused: string[]): void }) {
      engine.deadlines.push(['rulesets', ask.deadline]);
      engine.asked.push({ enable: ask.enable, how: ask.how, ...(ask.others ? { others: ask.others } : {}) });
      if (engine.rulesetsMs) await new Promise((resolve) => setTimeout(resolve, engine.rulesetsMs));
      const on = await engine.rulesets;
      ask.set(on ? [] : ask.enable);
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
/** Whether what's recorded is on the disk yet (persistence.ts). */
let saved: () => Promise<boolean>;
let announced: string;
/** What the store serves as 2.0. */
let served: Buffer;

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
    onceMayDo: (_commands, work) => Promise.resolve(work()),
    profileSession: () => ({}) as never,
    popupMade: vi.fn(),
    ownWindowMade: vi.fn(),
    cardHasKeys: () => false,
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
        return Buffer.from(served);
      },
    } as never,
    windows: () => [],
    windowById: () => undefined,
    lastWindow: () => undefined,
    windowOfNode: () => undefined,
    nodeFor: () => undefined,
    liveTabs: () => [],
    ensureTab: () => undefined,
    toast: () => true,
    cardsChanged: () => {},
    showCard: () => {},
    openSettings: () => {},
    saved: () => saved(),
    changed: () => {},
  });
  // Added with a yes: the card is extensions-adding.test.ts's.
  vi.spyOn(extensions.adding, 'ask').mockResolvedValue(true);
  // The profile's engine, with version 1.0 loaded, as after launch.
  extensions.reconcile();
  return extensions;
}

/** All that any of the versions here asks for: what one asks beyond it is extensions-held.test.ts's. */
const agreed = accessOf({ patterns: ['<all_urls>'], permissions: ['declarativeNetRequest', 'tabs'] });
const record = () => state.extensions[`default:${id}`];
/** The install step's finish for the record as it is now, as a launch runs it (private: finishInstall). */
const finish = (extensions: ReturnType<typeof setup>) => (extensions as unknown as { finishInstall(r: InstalledExtension): Promise<void> }).finishInstall(record()!);
const folder = (version: string) => join(root, 'default', id, `${version}_0`);

beforeEach(async () => {
  root = join(dir, `root-${n++}`);
  downloads = 0;
  release = null;
  holdDownload = false;
  saved = async () => true;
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
  engine.presets = [];
  engine.refuses = [];
  engine.on = [];
  served = v2;
  // Version 1.0, installed and loaded, as the installer leaves it.
  const { unpackInWorker } = await import('../../src/main/extensions/unpack');
  await unpackInWorker(workerPath, { crx: Buffer.from(v1), id, version: '1.0', dest: folder('1.0'), publisherKeyHash });
  engine.loaded.set(id, folder('1.0'));
  const installed: InstalledExtension = { id, profileId: 'default', name: 'Fixture', version: '1.0', source: 'store', path: folder('1.0'), notifiedVersion: '1.0', access: agreedTo(agreed), pinned: true, installedAt: 1, updatedAt: 1 };
  state = { extensions: { [`default:${id}`]: installed }, settings: {} } as unknown as State;
});

/** Wait until the update has asked for its download. */
const downloading = () => vi.waitFor(() => expect(release).not.toBeNull());

describe('updating extensions with the unpacking in a worker', () => {
  it('the old version’s folder goes only once the new one is written down: Chord killed before that starts with the old one', async () => {
    const at: [string | undefined, boolean, boolean][] = [];
    saved = async () => {
      at.push([record()?.version, existsSync(folder('1.0')), existsSync(folder('2.0'))]);
      return true;
    };
    expect(await setup().checkForUpdates()).toBe(1);
    expect([at, existsSync(folder('1.0'))]).toEqual([[['2.0', true, true]], false]);
  });

  it('it can’t be written down now (a full disk): the old folder stays, until Chord starts', async () => {
    saved = async () => false;
    expect(await setup().checkForUpdates()).toBe(1);
    expect([record()!.version, existsSync(folder('1.0')), existsSync(folder('2.0'))]).toEqual(['2.0', true, true]);
  });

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

  it('#541 r3 (Fable’s S1): a first install whose rulesets were refused, its worker run and told: recorded as told (#690 r1, S1), and the refused ones remembered', async () => {
    engine.worker = true;
    engine.rulesets = false;
    engine.told = true;
    engine.ran = true;
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, notifiedVersion: null } } } as unknown as State;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await setup().checkForUpdates();
      expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0', rulesets: { version: '2.0', owed: ['ads'] } });
      expect(warn.mock.calls.flat().map(String).join(' ')).not.toContain('not done');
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
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, notifiedVersion: null, rulesets: undefined } } };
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

  /** 2.0 with rules: `ads` and `fresh` on, `extra` off, and much else of its own. */
  const withRules = (more: Record<string, unknown> = {}) => {
    const manifest = {
      manifest_version: 3,
      name: 'Fixture',
      version: '2.0',
      permissions: ['storage', 'declarativeNetRequest', 'tabs'],
      host_permissions: ['https://*/*'],
      background: { service_worker: 'sw.js' },
      content_scripts: [{ matches: ['https://*/*'], js: ['a.js'] }],
      declarative_net_request: { rule_resources: [{ id: 'ads', enabled: true, path: 'rules/ads.json' }, { id: 'extra', enabled: false, path: '/rules/extra.json' }, { id: 'fresh', enabled: true, path: 'rules/ads.json' }] },
      ...more,
    };
    served = crx3(zip({ 'manifest.json': JSON.stringify(manifest), 'sw.js': '/* */', 'a.js': '/* */', 'rules/ads.json': '[]', 'rules/extra.json': '[]' }), developer, [developer, publisher]);
    announced = sha256Hex(served);
  };

  it('#686: a new version’s rulesets are set before any of it loads, from a stand-in with only its rules: as it’s added, and as it’s updated', async () => {
    withRules();
    engine.on = ['ads', 'extra', 'gone'];
    engine.manifest = RULES;
    const extensions = setup();
    expect(await extensions.checkForUpdates()).toBe(1);
    const [preset] = engine.presets;
    // The old version out, the new one not in yet. Exactly what its manifest enables; and the ones on before that it still has.
    expect(preset).toMatchObject({ enable: ['ads', 'fresh'], others: ['extra'], before: ['ads', 'extra'], loaded: false });
    expect(Object.keys(preset!.manifest).sort()).toEqual(['declarative_net_request', 'host_permissions', 'key', 'manifest_version', 'name', 'permissions', 'version']);
    expect(preset!.manifest['permissions']).toEqual(['storage', 'declarativeNetRequest', 'tabs']);
    expect(preset!.files.filter((f) => f.includes('.')).map((f) => f.replaceAll('\\', '/'))).toEqual(['manifest.json', 'rules/ads.json', 'rules/extra.json']);
    expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0', rulesets: { version: '2.0', owed: [] } });
    // Its folder is gone, and nothing more is asked of the one loaded.
    expect(readdirSync(join(root, 'default', id))).toEqual(['2.0_0']);
    expect(engine.asked).toEqual([]);
    // Within a version they're its own: a launch changes nothing.
    await finish(setup());
    expect(engine.asked).toEqual([]);

    extensions.remove('default', id);
    expect(await extensions.install('default', id)).toEqual({ ok: true, name: 'Fixture' });
    expect(engine.presets[1]).toMatchObject({ enable: ['ads', 'fresh'], before: [], loaded: false });
    expect(record()).toMatchObject({ rulesets: { version: '2.0', owed: [] } });
  });

  it('#686: one refused for good: it’s told it was installed once, not at every launch, and the ruleset gets one try a launch', async () => {
    withRules();
    engine.worker = true;
    engine.rulesets = false;
    engine.refuses = ['ads'];
    const { extensions } = await addAgain();
    await vi.waitFor(() => expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0', rulesets: { version: '2.0', owed: ['ads'] } }));
    // As it's added: tried again until the deadline, by itself.
    expect(engine.asked).toEqual([{ enable: ['ads'], how: 'add' }]);
    expect(engine.deadlines.map(([step, deadline]) => [step, deadline !== undefined])).toEqual([['rulesets', true], ['told', true]]);
    await finish(extensions);
    expect(engine.asked.length).toBe(1);
    // Each launch: one try, with no deadline, and no onInstalled.
    for (let launches = 1; launches <= 2; launches++) {
      const next = setup();
      await finish(next);
      await finish(next);
      expect(engine.asked.length).toBe(1 + launches);
      expect(engine.deadlines.at(-1)).toEqual(['rulesets', undefined]);
    }
    expect(engine.deadlines.filter(([step]) => step === 'told').length).toBe(1);
    // Taken at last: never asked for again.
    engine.rulesets = true;
    await finish(setup());
    expect(record()).toMatchObject({ rulesets: { version: '2.0', owed: [] } });
    const asked = engine.asked.length;
    await finish(setup());
    expect(engine.asked.length).toBe(asked);
  });

  it('#686: one from before, whose rulesets nobody remembers setting: its manifest’s go on once if it has none on, with a worker or without, and it’s told nothing', async () => {
    const launch = async (manifest: Record<string, unknown>, worker = false) => {
      engine.manifest = manifest;
      engine.worker = worker;
      engine.asked = [];
      await finish(setup());
      return engine.asked;
    };
    expect(await launch({}), 'no rules').toEqual([]);
    expect(await launch({ ...RULES, manifest_version: 2 }), 'Manifest V2').toEqual([]);
    for (const worker of [false, true]) {
      state = { ...state, extensions: { [`default:${id}`]: { ...record()!, rulesets: undefined } } };
      expect(await launch(RULES, worker)).toEqual([{ enable: ['ads'], how: 'ifNone' }]);
      expect(record()).toMatchObject({ notifiedVersion: '1.0', rulesets: { version: '1.0', owed: [] } });
      expect(await launch(RULES, worker), 'once').toEqual([]);
    }
    expect(engine.deadlines.filter(([step]) => step === 'told')).toEqual([]);
  });

  /** As 1.0 is here: its manifest has `ads` on and `extra` off, and Chord has set them. */
  const settled = (on: string[] | null) => {
    engine.manifest = RULES;
    engine.on = on;
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, rulesets: { version: '1.0', owed: [] } } } };
  };

  it('#690 r2, S1: setting them didn’t finish: the new version’s are owed, and go on after it loads, but for one the old version had and you’d turned off', async () => {
    for (const [on, owed] of [
      [['extra'], ['fresh']],
      [[], ['fresh']],
      [['ads'], ['ads', 'fresh']],
    ] as const) {
      withRules();
      settled([...on]);
      engine.refuses = null;
      engine.asked = [];
      engine.loaded.set(id, folder('1.0'));
      expect(await setup().checkForUpdates()).toBe(1);
      expect(engine.asked, `on before: ${on.join()}`).toEqual([{ enable: owed, how: 'add' }]);
      expect(record()).toMatchObject({ version: '2.0', rulesets: { version: '2.0', owed: [] } });
      // Back to 1.0 for the next.
      mkdirSync(folder('1.0'), { recursive: true });
      state = { ...state, extensions: { [`default:${id}`]: { ...record()!, version: '1.0', notifiedVersion: '1.0', path: folder('1.0') } } };
      rmSync(folder('2.0'), { recursive: true, force: true });
    }
    // One from before #686 with none on: not a choice, so all of them.
    withRules();
    settled([]);
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, rulesets: undefined } } };
    engine.asked = [];
    engine.loaded.set(id, folder('1.0'));
    expect(await setup().checkForUpdates()).toBe(1);
    expect(engine.asked).toEqual([{ enable: ['ads', 'fresh'], how: 'add' }]);
  });

  it('#690 r2, S2: an update that doesn’t finish (the new version won’t load, or Chord is killed): the old one has exactly what it had on, none of them too', async () => {
    for (const on of [['extra'], []]) {
      withRules();
      settled(on);
      engine.asked = [];
      engine.deadlines = [];
      const during: unknown[] = [];
      const extensions = setup();
      engine.beforeLoad = async (path) => {
        during.push(record()!.rulesets);
        if (path === folder('2.0')) throw new Error('Chromium won’t have it');
      };
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      expect(await extensions.checkForUpdates()).toBe(0);
      error.mockRestore();
      // What a launch after a kill would find, from before the old version was taken out.
      expect(during[0]).toEqual({ version: '1.0', owed: [], restore: on });
      expect(engine.loaded.get(id)).toBe(folder('1.0'));
      await vi.waitFor(() => expect(engine.asked).toEqual([{ enable: on, how: 'exactly', others: ['ads', 'extra'].filter((r) => !on.includes(r)) }]));
      expect(record()).toMatchObject({ version: '1.0', notifiedVersion: '1.0' });
      expect(record()!.rulesets).toEqual({ version: '1.0', owed: [] });
      // Nor is anything told it again.
      expect(engine.deadlines.map(([step]) => step)).toEqual(['rulesets']);
      engine.beforeLoad = null;
    }
  });

  it('#690 r2, S3: removed as it updates, then Undo: the old version is back with exactly what it had on, with no relaunch; and the new one’s worker never started (N2)', async () => {
    withRules();
    settled(['extra']);
    const extensions = setup();
    // Its rulesets tried this session already: that doesn't stop what it had being put back.
    (extensions as unknown as { rulesetsTried: Set<string> }).rulesetsTried.add(`default:${id}@1.0`);
    const was = engine.refuses;
    let removed: InstalledExtension | undefined;
    const loads: string[] = [];
    engine.beforeLoad = async (path) => void loads.push(path);
    Object.defineProperty(engine, 'refuses', {
      configurable: true,
      get: () => {
        // While its stand-in is in.
        if (!removed) {
          removed = record();
          extensions.remove('default', id);
        }
        return was;
      },
    });
    expect(await extensions.checkForUpdates()).toBe(0);
    Object.defineProperty(engine, 'refuses', { configurable: true, writable: true, value: was });
    expect(loads).toEqual([]);
    expect(engine.loaded.has(id)).toBe(false);
    state = { ...state, extensions: { [`default:${id}`]: removed! } };
    extensions.reconcile();
    await vi.waitFor(() => expect(engine.asked).toEqual([{ enable: ['extra'], how: 'exactly', others: ['ads'] }]));
    expect(loads).toEqual([folder('1.0')]);
    expect(record()!.rulesets).toEqual({ version: '1.0', owed: [] });
  });

  it('#690 r2, S4: removed, then Undo, while its update is still going, which then fails: it’s loaded again', async () => {
    holdDownload = true;
    const extensions = setup();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const check = extensions.checkForUpdates();
    await downloading();
    const removed = record()!;
    extensions.remove('default', id);
    state = { ...state, extensions: { [`default:${id}`]: removed } };
    // The store's change brings it to reconcile, which leaves it to the update.
    extensions.reconcile();
    expect(engine.loaded.has(id)).toBe(false);
    served = Buffer.from('not a package');
    release!();
    expect(await check).toBe(0);
    error.mockRestore();
    await vi.waitFor(() => expect(engine.loaded.get(id)).toBe(folder('1.0')));
  });

  it('#690 r2: it can’t be asked what it has on: the update waits for the next check, three times at most', async () => {
    withRules();
    settled(null);
    for (let checks = 1; checks <= 3; checks++) {
      // Each a launch of its own: the count is kept.
      expect(await setup().checkForUpdates()).toBe(0);
      expect(record()).toMatchObject({ version: '1.0', rulesets: { version: '1.0', owed: [], unasked: checks } });
      expect(engine.loaded.get(id)).toBe(folder('1.0'));
      expect(readdirSync(join(root, 'default', id))).toEqual(['1.0_0']);
    }
    engine.refuses = null;
    expect(await setup().checkForUpdates()).toBe(1);
    // Not known isn't none: all the new version's, if setting them doesn't finish.
    expect(engine.asked).toEqual([{ enable: ['ads', 'fresh'], how: 'add' }]);
    expect(record()!.rulesets).toEqual({ version: '2.0', owed: [] });
  });

  it('#690 r3, S1: one refused as the new version’s were set isn’t owed if the old version had it and you’d turned it off', async () => {
    withRules();
    settled(['extra']);
    engine.refuses = ['ads', 'fresh'];
    expect(await setup().checkForUpdates()).toBe(1);
    expect(engine.asked).toEqual([{ enable: ['fresh'], how: 'add' }]);
  });

  /** Removed, then Undo, during its update's download: not loaded as the update goes on. */
  const undoneInDownload = async (extensions: ReturnType<typeof setup>) => {
    holdDownload = true;
    // This one's download, not the one of a round before.
    downloads = 0;
    release = null;
    const check = extensions.checkForUpdates();
    await downloading();
    const removed = record()!;
    extensions.remove('default', id);
    state = { ...state, extensions: { [`default:${id}`]: removed } };
    extensions.reconcile();
    expect(engine.loaded.has(id)).toBe(false);
    release!();
    return await check;
  };

  it('#690 r3, S2: removed, then Undo, during the download: the old version is loaded and asked what it has on before it’s updated; if it won’t load, it’s updated all the same', async () => {
    withRules();
    settled(['extra']);
    writeFileSync(join(folder('1.0'), 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Fixture', version: '1.0', ...RULES }));
    const before = record()!;
    for (const loads of [true, false]) {
      engine.refuses = null;
      engine.asked = [];
      engine.presets = [];
      const during: unknown[] = [];
      engine.beforeLoad = async (path) => {
        during.push([path, record()!.rulesets]);
        if (!loads && path === folder('1.0')) throw new Error('Chromium won’t have it');
      };
      expect(await undoneInDownload(setup())).toBe(1);
      const was = { version: '1.0', owed: [] };
      expect(during).toEqual([[folder('1.0'), was], [folder('2.0'), loads ? { ...was, restore: ['extra'] } : was]]);
      expect(engine.presets).toMatchObject([{ before: loads ? ['extra'] : [], loaded: false }]);
      expect(engine.asked).toEqual([{ enable: loads ? ['fresh'] : ['ads', 'fresh'], how: 'add' }]);
      // Back to 1.0 for the next.
      mkdirSync(folder('1.0'), { recursive: true });
      writeFileSync(join(folder('1.0'), 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Fixture', version: '1.0', ...RULES }));
      state = { ...state, extensions: { [`default:${id}`]: before } };
      rmSync(folder('2.0'), { recursive: true, force: true });
      engine.loaded.set(id, folder('1.0'));
    }
    // Loaded, but it can't be asked: the update waits, and the old version's install step is this load's.
    engine.beforeLoad = null;
    engine.on = null;
    engine.asked = [];
    state = { ...state, extensions: { [`default:${id}`]: { ...before, rulesets: { version: '1.0', owed: ['ads'] } } } };
    expect(await undoneInDownload(setup())).toBe(0);
    expect(engine.loaded.get(id)).toBe(folder('1.0'));
    await vi.waitFor(() => expect(engine.asked).toEqual([{ enable: ['ads'], how: 'add' }]));
  });

  it('#690 r3, S2: removed, then Undo, during the download, with no rulesets: nothing to ask, so the old version isn’t loaded for it', async () => {
    const loads: string[] = [];
    engine.beforeLoad = async (path) => void loads.push(path);
    expect(await undoneInDownload(setup())).toBe(1);
    expect(loads).toEqual([folder('2.0')]);
  });

  it('#690 r3, S2: removed again while the old version loads to be asked: it doesn’t stay loaded', async () => {
    withRules();
    settled(['extra']);
    writeFileSync(join(folder('1.0'), 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Fixture', version: '1.0', ...RULES }));
    const extensions = setup();
    engine.beforeLoad = async () => extensions.remove('default', id);
    expect(await undoneInDownload(extensions)).toBe(0);
    expect(engine.loaded.has(id)).toBe(false);
    expect(engine.presets).toEqual([]);
    expect(existsSync(folder('2.0'))).toBe(false);
  });

  it('#690 r3, N1: what’s still owed or to be put back is kept through an update that waits, or doesn’t finish, and owed isn’t taken as turned off', async () => {
    const rulesets = (r: NonNullable<InstalledExtension['rulesets']>) => void (state = { ...state, extensions: { [`default:${id}`]: { ...record()!, rulesets: r } } });
    withRules();
    settled(null);
    // It can't be asked: both are kept, with the count.
    rulesets({ version: '1.0', owed: ['ads'], restore: ['extra'] });
    expect(await setup().checkForUpdates()).toBe(0);
    expect(record()!.rulesets).toEqual({ version: '1.0', owed: ['ads'], restore: ['extra'], unasked: 1 });
    // The new version won't load: what's to be put back stays what it had, not what's on now, and the old version gets both.
    engine.on = [];
    const during: unknown[] = [];
    engine.beforeLoad = async (path) => {
      during.push(record()!.rulesets);
      if (path === folder('2.0')) throw new Error('Chromium won’t have it');
    };
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await setup().checkForUpdates()).toBe(0);
    error.mockRestore();
    expect(during[0]).toEqual({ version: '1.0', owed: ['ads'], restore: ['extra'] });
    expect(engine.presets.at(-1)).toMatchObject({ before: ['extra'] });
    await vi.waitFor(() => expect(engine.asked).toEqual([{ enable: ['extra', 'ads'], how: 'exactly', others: [] }]));
    // It updates, and setting them doesn't finish: one the old version was still owed was off, but nobody's choice.
    engine.beforeLoad = null;
    engine.refuses = null;
    engine.asked = [];
    engine.on = ['extra'];
    rulesets({ version: '1.0', owed: ['ads'] });
    expect(await setup().checkForUpdates()).toBe(1);
    expect(engine.asked).toEqual([{ enable: ['ads', 'fresh'], how: 'add' }]);
  });

  it('#690 r3, N1: what was owed goes on while it’s asked what it has on: asked again, and never written back as owed', async () => {
    withRules();
    settled([]);
    state = { ...state, extensions: { [`default:${id}`]: { ...record()!, rulesets: { version: '1.0', owed: ['ads'] } } } };
    let asks = 0;
    const on = vi.spyOn(engine, 'on', 'get').mockImplementation(() => {
      if (asks++ > 0) return ['ads'];
      // Its own step, done just after Chromium answered.
      state = { ...state, extensions: { [`default:${id}`]: { ...record()!, rulesets: { version: '1.0', owed: [] } } } };
      return [];
    });
    const during: unknown[] = [];
    engine.beforeLoad = async () => void during.push(record()!.rulesets);
    expect(await setup().checkForUpdates()).toBe(1);
    on.mockRestore();
    expect(asks).toBe(2);
    expect(during).toEqual([{ version: '1.0', owed: [], restore: ['ads'] }]);
  });

  it('#690 r2, N3: while it updates, Settings lists it as it was: its own name and icon, loaded', async () => {
    withRules();
    settled(['ads']);
    const extensions = setup();
    let during: unknown;
    engine.beforeLoad = async () => {
      engine.loaded.delete(id);
      during ??= extensions.infos().map((e) => ({ name: e.name, version: e.version, loaded: e.loaded }));
    };
    expect(await extensions.checkForUpdates()).toBe(1);
    expect(during).toEqual([{ name: 'Fixture', version: '1.0', loaded: true }]);
  });

  it.each([
    ['pinned', true],
    ['unpinned', false],
  ])('#694: its button %s while it updates, up to the new version’s load: kept', async (_, pinned) => {
    const change = (c: Partial<InstalledExtension>) => void (state = { ...state, extensions: { [`default:${id}`]: { ...record()!, ...c } } });
    change({ pinned: !pinned });
    engine.beforeLoad = async () => change({ pinned });
    expect(await setup().checkForUpdates()).toBe(1);
    expect(record()).toMatchObject({ version: '2.0', pinned });
  });

  it('#694: the old version hears it was installed while it updates: the new one is told it’s an update, not an install', async () => {
    const change = (c: Partial<InstalledExtension>) => void (state = { ...state, extensions: { [`default:${id}`]: { ...record()!, ...c } } });
    engine.worker = true;
    engine.details = [];
    change({ notifiedVersion: null });
    engine.beforeLoad = async () => change({ notifiedVersion: '1.0' });
    expect(await setup().checkForUpdates()).toBe(1);
    expect(engine.details).toEqual([{ reason: 'update', previousVersion: '1.0' }]);
    expect(record()).toMatchObject({ version: '2.0', notifiedVersion: '2.0' });
  });

  it('#686: an extension with no rulesets updates as it did: no stand-in, and no page asked for what’s on', async () => {
    const asked = vi.spyOn(engine, 'on', 'get');
    expect(await setup().checkForUpdates()).toBe(1);
    expect(engine.presets).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
    asked.mockRestore();
    expect(record()!.rulesets).toBeUndefined();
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

