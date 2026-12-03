/**
 * #564: the vendored router (packages/chrome-extensions/src/browser/router.ts) kept an extension's events waiting for a
 * listener after the extension unloaded, so a later load of the same ID heard them: an update heard its old version's
 * unheard `install` (then its own `update`), and a Remove then Add again heard `install` twice. Fable's simulations from
 * the review of #541 (round 3), as rows: the real Extensions, ExtensionHost and router, on a stand-in session and
 * worker.
 */
import type { InstalledExtension, State } from '@chord/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { on() {} },
  ipcMain: { handle() {}, on() {} },
  session: {},
  BaseWindow: class {},
  BrowserWindow: class {},
  Menu: {},
  nativeImage: {},
  WebContentsView: class {},
}));
vi.mock('../../src/main/ipc', () => ({ send: () => {} }));
vi.mock('../../src/main/extensions/popup', () => ({ ExtensionPopup: class {} }));
/** The extension's hidden page (main/extension-page.ts): the stand-in session answers it, as Chromium would. */
vi.mock('../../src/main/extension-page', () => ({
  ExtensionPages: class {
    constructor(private readonly session: { page(): Promise<Record<string, string>> }) {}
    blank() {
      return this.session.page();
    }
    close() {}
  },
}));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => null } }));
type Router = {
  addListener(event: unknown, from: unknown, extensionId: string, eventName: string): void;
  apiEvents(): (names: string[], rule: { permission: 'none' }) => void;
  queueAndSendEvent(extensionId: string, eventName: string, ...args: unknown[]): Promise<boolean>;
};
vi.mock('@chord/chrome-extensions', async () => {
  // The vendored router's own source: loaded by path at run time, outside this project's typecheck (another package).
  const router = new URL('../../../../packages/chrome-extensions/src/browser/router.ts', import.meta.url).href;
  const { ExtensionRouter } = (await import(/* @vite-ignore */ router)) as { ExtensionRouter: new (session: never, delegate: never) => Router };
  return {
    ElectronChromeExtensions: class {
      router: Router;
      constructor(opts: { session: { router?: unknown } }) {
        this.router = new ExtensionRouter(opts.session as never, { addObserver() {} } as never);
        this.router.apiEvents()(['runtime.onInstalled', 'chord.enableStaticRulesets'], { permission: 'none' });
        opts.session.router = this.router;
      }
      on() {}
      dispatchRuntimeInstalled(id: string, details: unknown) {
        return this.router.queueAndSendEvent(id, 'runtime.onInstalled', details);
      }
    },
  };
});

const { Extensions } = await import('../../src/main/extensions/index');

const ID = 'abcdefghijklmnopabcdefghijklmnop';
const KEY = `default:${ID}`;
/** Who its worker's messages are from (the library's sender.ts). */
const OWN = { context: 'extension', extensionId: ID };

/** What the extension has been through, across launches. */
interface World {
  installs: unknown[];
  rulesetSends: number;
  rulesetOn: boolean;
}

interface Behaviour {
  version: string;
  /** Does its worker call chrome.runtime.onInstalled.addListener, and how long after it boots. */
  listens: boolean;
  listenAfterMs?: number;
  /** startWorkerForScope fails until this long after the load. */
  startableAfterMs?: number;
}

function makeSession(world: World, b: Behaviour) {
  let loaded: { id: string; name: string; version: string; manifest: unknown; path: string } | null = null;
  let loadedAt = 0;
  let up = false;
  let behaviour = b;
  const unloaded: ((event: unknown, ext: unknown) => void)[] = [];
  const session = {
    page: async () => {
      if (!loaded) throw new Error('ERR_BLOCKED_BY_CLIENT');
      world.rulesetSends++;
      world.rulesetOn = true;
      return {};
    },
    router: undefined as undefined | Router,
    extensions: {
      on: (name: string, fn: (event: unknown, ext: unknown) => void) => void (name === 'extension-unloaded' && unloaded.push(fn)),
      loadExtension: async (path: string) => {
        loaded = {
          id: ID,
          name: 'Sim',
          version: behaviour.version,
          path,
          manifest: { manifest_version: 3, background: { service_worker: 'sw.js' }, declarative_net_request: { rule_resources: [{ id: 'r1', enabled: true }] } },
        };
        loadedAt = Date.now();
        up = false;
        return loaded;
      },
      getExtension: (id: string) => (id === ID ? loaded : null),
      getAllExtensions: () => (loaded ? [loaded] : []),
      removeExtension: () => {
        const was = loaded;
        loaded = null;
        up = false;
        for (const fn of unloaded) fn({}, was);
      },
    },
    serviceWorkers: {
      on() {},
      startWorkerForScope: async () => {
        if (!loaded || Date.now() - loadedAt < (behaviour.startableAfterMs ?? 0)) throw new Error('Failed to start service worker.');
        if (!up) {
          up = true;
          // The extension's own script may listen for onInstalled.
          const mine = loaded;
          if (behaviour.listens) {
            setTimeout(() => {
              if (loaded === mine) session.router!.addListener({ type: 'service-worker' }, OWN, ID, 'runtime.onInstalled');
            }, behaviour.listenAfterMs ?? 0);
          }
        }
        return {
          send: (ipc: string, _id: string, ...args: unknown[]) => {
            if (ipc === 'crx-runtime.onInstalled') world.installs.push(args[0]);
          },
        };
      },
    },
    setBehaviour: (next: Behaviour) => void (behaviour = next),
  };
  return session;
}

let state: State;
const record = () => state.extensions[KEY] as InstalledExtension | undefined;

function launch(session: ReturnType<typeof makeSession>) {
  const extensions = new Extensions({
    state: () => state,
    tabMoves: { load: vi.fn(), reload: vi.fn(), go: vi.fn() },
    dispatch: (command: { t: string; extension?: InstalledExtension; profileId?: string; id?: string }) => {
      const next = { ...state.extensions };
      if (command.t === 'extension.record') next[`${command.extension!.profileId}:${command.extension!.id}`] = command.extension!;
      else if (command.t === 'extension.forget') delete next[`${command.profileId}:${command.id}`];
      state = { ...state, extensions: next };
    },
    profileSession: () => session as never,
    root: 'unused',
    preloadPath: 'unused',
    unpackWorkerPath: 'unused',
    webStore: {} as never,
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
  } as never);
  return extensions;
}


const fresh = (version: string): InstalledExtension => ({ id: ID, profileId: 'default', name: 'Sim', version, source: 'store', path: `/ext/${version}`, notifiedVersion: null, pinned: true, installedAt: 1, updatedAt: 1 });

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  warn.mockRestore();
  vi.useRealTimers();
});

/** An Add as installFromStore does it: loaded, recorded, then the install step awaited. How long the Add waited. */
async function add(extensions: unknown, version: string): Promise<{ waitedMs: () => number | null }> {
  state = { extensions: { [KEY]: fresh(version) }, settings: {} } as unknown as State;
  (extensions as { reconcile(): void }).reconcile();
  await vi.advanceTimersByTimeAsync(0);
  const began = Date.now();
  let waited: number | null = null;
  void (extensions as { finishInstall(e: InstalledExtension): Promise<void> }).finishInstall(record()!).then(() => (waited = Date.now() - began));
  return { waitedMs: () => waited };
}

type Priv = {
  finishInstall(e: InstalledExtension): Promise<void>;
  remove(p: string, id: string): void;
  reconcile(): void;
  hosts: Map<string, { unload(id: string): void; load(path: string): Promise<unknown> }>;
};
async function update(e: unknown, s: ReturnType<typeof makeSession>, next: Behaviour) {
  const host = (e as Priv).hosts.get('default')!;
  host.unload(ID);
  s.setBehaviour(next);
  await host.load(`/ext/${next.version}`);
  state = { ...state, extensions: { [KEY]: { ...record()!, version: next.version, path: `/ext/${next.version}` } } } as State;
  void (e as Priv).finishInstall(record()!);
}

describe('an unloaded extension’s events waiting for a listener are dropped (#564)', () => {
  it('C: 1.0 never listens; an update to 2.0, which listens, in the same session: 2.0 hears only its own update', async () => {
    const world: World = { installs: [], rulesetSends: 0, rulesetOn: false };
    const s1 = makeSession(world, { version: '1.0', listens: false });
    const e1 = launch(s1);
    await add(e1, '1.0');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(record()?.notifiedVersion).toBe('1.0');
    world.rulesetOn = false; // the extension's own choice, before its update
    await update(e1, s1, { version: '2.0', listens: true });
    await vi.advanceTimersByTimeAsync(60_000);
    // On #541's head: [install, update]: 1.0's unheard install reached 2.0.
    expect(world.installs).toEqual([{ reason: 'update', previousVersion: '1.0' }]);
    expect(record()?.notifiedVersion).toBe('2.0');
    // A new version starts from its manifest (#686), as in Chrome: its ruleset is on again, though 1.0 had turned it off.
    expect(world.rulesetSends).toBe(2);
    expect(world.rulesetOn).toBe(true);
  });

  it('G: 1.0 and 2.0 never listen; 3.0 does: it hears only its own update', async () => {
    const world: World = { installs: [], rulesetSends: 0, rulesetOn: false };
    const s1 = makeSession(world, { version: '1.0', listens: false });
    const e1 = launch(s1);
    await add(e1, '1.0');
    await vi.advanceTimersByTimeAsync(60_000);
    await update(e1, s1, { version: '2.0', listens: false });
    await vi.advanceTimersByTimeAsync(60_000);
    await update(e1, s1, { version: '3.0', listens: true });
    await vi.advanceTimersByTimeAsync(60_000);
    // On #541's head: [install, update from 1.0, update from 2.0].
    expect(world.installs).toEqual([{ reason: 'update', previousVersion: '2.0' }]);
    expect(record()?.notifiedVersion).toBe('3.0');
  });

  it('J: an update inside 1.0’s wait (5 s in), 2.0 listens: install heard once, 1.0’s send never retried into 2.0', async () => {
    const world: World = { installs: [], rulesetSends: 0, rulesetOn: false };
    const s1 = makeSession(world, { version: '1.0', listens: false });
    const e1 = launch(s1);
    await add(e1, '1.0');
    await vi.advanceTimersByTimeAsync(5_000);
    await update(e1, s1, { version: '2.0', listens: true });
    await vi.advanceTimersByTimeAsync(60_000);
    // On #541's head: [install, install]. With the router's drop alone, 1.0's send, dropped inside its wait, was tried
    // again and reached 2.0 (ExtensionHost's loadOver stops it).
    expect(world.installs).toEqual([{ reason: 'install' }]);
    expect(record()?.notifiedVersion).toBe('2.0');
  });

  it('H2: never listens; Remove; added again from the store as a version that listens, same session: install heard once', async () => {
    const world: World = { installs: [], rulesetSends: 0, rulesetOn: false };
    const s1 = makeSession(world, { version: '1.0', listens: false });
    const e1 = launch(s1);
    await add(e1, '1.0');
    await vi.advanceTimersByTimeAsync(60_000);
    (e1 as unknown as Priv).remove('default', ID);
    await vi.advanceTimersByTimeAsync(60_000);
    s1.setBehaviour({ version: '1.1', listens: true });
    await add(e1, '1.1');
    await vi.advanceTimersByTimeAsync(60_000);
    // On #541's head: [install, install].
    expect(world.installs).toEqual([{ reason: 'install' }]);
    expect(record()?.notifiedVersion).toBe('1.1');
  });

  it('H3 (#541 r3, Fable’s N1): removed inside its install’s wait (5 s in), added again as a version that listens, same session: its steps run once for it, install heard once, recorded', async () => {
    const world: World = { installs: [], rulesetSends: 0, rulesetOn: false };
    // 1.0's worker would listen, but only after its wait is over: its install is still waiting when it's removed.
    const s1 = makeSession(world, { version: '1.0', listens: true, listenAfterMs: 30_000 });
    const e1 = launch(s1);
    await add(e1, '1.0');
    await vi.advanceTimersByTimeAsync(5_000);
    (e1 as unknown as Priv).remove('default', ID);
    await vi.advanceTimersByTimeAsync(1_000);
    s1.setBehaviour({ version: '1.1', listens: true });
    const sends = world.rulesetSends;
    await add(e1, '1.1');
    await vi.advanceTimersByTimeAsync(60_000);
    // Without the router's drop: 1.0's unheard install reaches 1.1 too ([install, install]).
    expect(world.installs).toEqual([{ reason: 'install' }]);
    expect(world.rulesetSends - sends).toBe(1);
    expect(record()?.notifiedVersion).toBe('1.1');
  });
});
