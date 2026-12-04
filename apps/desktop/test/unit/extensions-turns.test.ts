/**
 * What the turns change for you, each by itself (#776): the real Extensions and ExtensionHost over a stand-in for Electron's
 * extensions. Any order of them all: extensions-queue.sim.test.ts.
 */
import type { InstalledExtension } from '@chord/core';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Whether a worker hears that it was installed. */
const hears = vi.hoisted(() => ({ answer: async () => true }));
vi.mock('node:fs', async (original) => ({ ...(await original<object>()), existsSync: () => true, readFileSync: () => '{}' }));
vi.mock('electron', () => ({ app: { isPackaged: true }, BaseWindow: class {}, BrowserWindow: class {}, Menu: {}, nativeImage: {}, WebContentsView: class {} }));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class extends EventEmitter { getActionState = () => ({ actions: [] }); dispatchRuntimeInstalled = () => hears.answer(); } }));
vi.mock('../../src/main/ipc', () => ({ send: () => {} }));
vi.mock('../../src/main/extensions/popup', () => ({ ExtensionPopup: class {} }));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => null } }));

const { Extensions } = await import('../../src/main/extensions/index');

interface Ext {
  id: string;
  path: string;
  name: string;
  version: string;
  manifest: object;
}

let said: { mockRestore(): void; mock: { calls: unknown[][] } };
beforeEach(() => {
  hears.answer = async () => true;
  vi.useFakeTimers();
  said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  said.mockRestore();
  vi.useRealTimers();
});

/** The extensions named, installed, each in /x/<its name>; a load takes 100 ms. */
function chord(...ids: string[]) {
  const loads: string[] = [];
  const started: string[] = [];
  const loaded = new Map<string, Ext>();
  /** Out by itself: Electron goes on answering for it (measured). */
  const out = new Map<string, Ext>();
  /** Folders with another extension in them by now, or that can't be read (''). */
  const holds = new Map<string, string>();
  const order: string[] = [];
  const electron = Object.assign(new EventEmitter(), {
    getExtension: (id: string) => loaded.get(id) ?? out.get(id) ?? null,
    getAllExtensions: () => [...loaded.values(), ...out.values()],
    loadExtension: async (path: string) => {
      loads.push(path);
      await new Promise((done) => setTimeout(done, 100));
      if (holds.get(path) === '') throw new Error('can’t be read');
      return electron.put(path);
    },
    removeExtension: (id: string) => {
      order.push(`out ${loaded.get(id)?.path}`);
      out.delete(id);
      const was = loaded.get(id);
      if (loaded.delete(id)) electron.emit('extension-unloaded', {}, was);
    },
    put: (path: string) => {
      const id = holds.get(path) ?? path.split('/')[2]!;
      order.push(`in ${path}`);
      const ext = { id, path, name: id, version: '1', manifest: { background: { service_worker: 'w.js' } } };
      out.delete(id);
      loaded.set(id, ext);
      electron.emit('extension-loaded', {}, ext);
      return ext;
    },
    /** `chrome.runtime.reload()`, its first half. */
    goes: (id: string) => {
      const was = loaded.get(id)!;
      loaded.delete(id);
      out.set(id, was);
      electron.emit('extension-unloaded', {}, was);
    },
  });
  const session = { extensions: electron, serviceWorkers: { startWorkerForScope: async (scope: string) => void started.push(new URL(scope).host) }, isPersistent: () => true };
  const record = (id: string, version = '1'): InstalledExtension => ({ id, profileId: 'default', name: id, version, source: 'store', path: `/x/${id}`, notifiedVersion: version, pinned: true, installedAt: 1, updatedAt: 1 });
  const state = { extensions: Object.fromEntries(ids.map((id) => [`default:${id}`, record(id)])), settings: {}, windows: {}, chords: {}, nodes: {} };
  /** What Settings says is loaded, as it was last told to look. */
  const settings = { loaded: undefined as string[] | undefined };
  const download = vi.fn(() => new Promise<Buffer>(() => undefined));
  const extensions: InstanceType<typeof Extensions> = new Extensions({
    state: () => state,
    dispatch: (command: { t: string; id: string; extension: InstalledExtension }) => {
      if (command.t === 'extension.forget') delete state.extensions[`default:${command.id}`];
      if (command.t === 'extension.record') state.extensions[`default:${command.extension.id}`] = command.extension;
    },
    profileSession: () => session,
    root: '/x',
    webStore: { check: async (asked: { id: string }[]) => asked.map(({ id }) => ({ id, status: 'ok', version: '2', codebase: 'x', sha256: null })), download },
    windows: () => [],
    windowById: () => undefined,
    liveTabs: () => [],
    toast: () => undefined,
    changed: () => void (settings.loaded = extensions?.infos().filter((e) => e.loaded).map((e) => e.name)),
  } as never);
  const turns = (extensions as unknown as { turns: { run(key: string, turn: () => Promise<unknown>): Promise<unknown> } }).turns;
  const running = () => [...loaded.keys()].sort();
  const launched = async () => {
    void extensions.start();
    await vi.advanceTimersByTimeAsync(150);
    expect(running()).toEqual([...ids].sort());
    loads.length = started.length = order.length = 0;
  };
  const host = (extensions as unknown as { host(profileId: string, create: boolean): { load(path: string, id: string): Promise<unknown> } }).host('default', true);
  return { electron, extensions, host, settings, session, state, loads, started, holds, download, running, order, launched, turns, record, pass: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
}

describe('a new proxy', () => {
  it('each is taken out and loaded again at once: one that’s busy holds up no other, and has its own after', async () => {
    const t = chord('busy', 'one', 'two');
    await t.launched();
    let over = () => undefined as void;
    void t.turns.run('default:busy', () => new Promise<void>((done) => (over = done)));
    void t.extensions.restartIn(t.session as never);
    expect(t.running()).toEqual(['busy']);
    await t.pass(150);
    expect(t.running()).toEqual(['busy', 'one', 'two']);
    expect(t.loads).toEqual(['/x/one', '/x/two']);
    over();
    await t.pass(150);
    expect(t.loads).toEqual(['/x/one', '/x/two', '/x/busy']);
  });

  it('only the ones of that profile: the same extension in another is left as it is, and never loaded here', async () => {
    const t = chord('one');
    await t.launched();
    // First in the list, so its turn would be too.
    const own = t.state.extensions['default:one']!;
    delete t.state.extensions['default:one'];
    Object.assign(t.state.extensions, { 'work:one': { ...own, profileId: 'work', path: '/work/one' }, 'default:one': own });
    void t.extensions.restartIn(t.session as never);
    await t.pass(300);
    expect(t.loads).toEqual(['/x/one']);
  });

  it('one whose update is being downloaded is loaded again too: it doesn’t stay on the old route until that’s in', async () => {
    const t = chord('one');
    await t.launched();
    void t.extensions.checkForUpdates();
    await t.pass(1);
    expect(t.download).toHaveBeenCalledOnce();
    void t.extensions.restartIn(t.session as never);
    expect(t.running()).toEqual([]);
    await t.pass(150);
    expect(t.loads).toEqual(['/x/one']);
  });

  it('one whose Add is still finishing is loaded again too', async () => {
    const t = chord('one');
    await t.launched();
    (t.extensions as unknown as { installing: Map<string, unknown> }).installing.set('default:one', new Promise(() => undefined));
    void t.extensions.restartIn(t.session as never);
    await t.pass(150);
    expect(t.loads).toEqual(['/x/one']);
  });

  it('one that’s being added, and is loading as the proxy changes: it isn’t installed yet, and is loaded again all the same', async () => {
    const t = chord('one');
    await t.launched();
    // Another profile's of the same is none of this.
    void t.turns.run('work:new', () => new Promise(() => undefined));
    void t.turns.run('default:new', async () => {
      await t.host.load('/x/new', 'new');
      t.state.extensions['default:new'] = t.record('new');
    });
    await t.pass(50);
    void t.extensions.restartIn(t.session as never);
    await t.pass(300);
    expect(t.loads).toEqual(['/x/new', '/x/one', '/x/new']);
    expect(t.running()).toEqual(['new', 'one']);
  });

  it('removed as it’s put back (Undo) and loading, and put back again after the proxy changed: loaded again too', async () => {
    const t = chord('one');
    await t.launched();
    const own = t.state.extensions['default:one']!;
    t.extensions.remove('default', 'one');
    t.state.extensions['default:one'] = own;
    t.extensions.reconcile();
    await t.pass(50);
    t.extensions.remove('default', 'one');
    void t.extensions.restartIn(t.session as never);
    t.state.extensions['default:one'] = own;
    await t.pass(400);
    expect([t.loads, t.running()]).toEqual([['/x/one', '/x/one'], ['one']]);
  });

  it('one that’s loading itself again as the proxy changes: it’s in by the old route, so it’s loaded again, once', async () => {
    const t = chord('one');
    await t.launched();
    t.electron.goes('one');
    await t.pass(2);
    void t.extensions.restartIn(t.session as never);
    await t.pass(2);
    expect(t.loads).toEqual([]);
    t.electron.put('/x/one');
    await t.pass(1);
    expect(t.running()).toEqual([]);
    await t.pass(150);
    expect([t.loads, t.running(), t.settings.loaded]).toEqual([['/x/one'], ['one'], ['one']]);
    // That was for this route. The next time it does so, it's left as it is.
    t.electron.goes('one');
    await t.pass(3);
    t.electron.put('/x/one');
    await t.pass(5_000);
    expect([t.loads, t.running()]).toEqual([['/x/one'], ['one']]);
  });

  it('and one Chord had to load itself, as it didn’t come back: that’s by the new route, and it isn’t loaded once more', async () => {
    const t = chord('one');
    await t.launched();
    t.electron.goes('one');
    await t.pass(2);
    void t.extensions.restartIn(t.session as never);
    await t.pass(4_000);
    expect([t.loads, t.running()]).toEqual([['/x/one'], ['one']]);
    t.electron.goes('one');
    await t.pass(3);
    t.electron.put('/x/one');
    await t.pass(5_000);
    expect(t.loads).toEqual(['/x/one']);
  });

  it('removed as it’s loaded again: out as that ends, though another turn waits', async () => {
    const t = chord('one');
    await t.launched();
    void t.extensions.restartIn(t.session as never);
    void t.turns.run('default:one', () => new Promise(() => undefined));
    await t.pass(50);
    t.extensions.remove('default', 'one');
    await t.pass(100);
    expect(t.running()).toEqual([]);
  });
});

describe('an update’s turn, with another waiting for it', () => {
  async function updating() {
    const t = chord('one');
    await t.launched();
    const update = t.turns.run('default:one', () => (t.extensions as unknown as { putUpdateIn(e: InstalledExtension, version: string, path: string): Promise<unknown> }).putUpdateIn(t.record('one'), '2', '/y/one'));
    void t.turns.run('default:one', () => new Promise(() => undefined));
    return { ...t, update };
  }

  it('removed as the new version loads: out as that ends', async () => {
    const t = await updating();
    await t.pass(50);
    t.extensions.remove('default', 'one');
    await t.pass(100);
    expect(t.loads).toEqual(['/y/one']);
    expect(t.running()).toEqual([]);
  });

  it('the new version won’t load, and it’s removed as the old one comes back: that doesn’t stay', async () => {
    const t = await updating();
    const failed = expect(t.update).rejects.toThrow('can’t be read');
    t.holds.set('/y/one', '');
    await t.pass(150);
    expect(t.loads).toEqual(['/y/one', '/x/one']);
    t.extensions.remove('default', 'one');
    await t.pass(150);
    await failed;
    expect(t.running()).toEqual([]);
  });

  it('the new version won’t load: the old one is back in the same turn', async () => {
    const t = await updating();
    const failed = expect(t.update).rejects.toThrow('can’t be read');
    t.holds.set('/y/one', '');
    await t.pass(300);
    await failed;
    expect(t.loads).toEqual(['/y/one', '/x/one']);
    expect(t.running()).toEqual(['one']);
  });
});

describe('an extension that loads itself again', () => {
  it('not in again after 3 s: loaded by Chord, once, whatever changes meanwhile', async () => {
    const t = chord('one');
    await t.launched();
    t.electron.goes('one');
    await t.pass(1);
    t.extensions.reconcile();
    await t.pass(2_900);
    expect(t.loads).toEqual([]);
    await t.pass(250);
    expect(t.loads).toEqual(['/x/one']);
    expect(t.running()).toEqual(['one']);
    await t.pass(10_000);
    expect(t.loads).toEqual(['/x/one']);
  });

  it('out, in, and out again: 3 s from the last', async () => {
    const t = chord('one');
    await t.launched();
    t.electron.goes('one');
    await t.pass(5);
    t.electron.put('/x/one');
    await t.pass(2_000);
    t.electron.goes('one');
    await t.pass(2_900);
    t.extensions.reconcile();
    await t.pass(50);
    expect(t.loads).toEqual([]);
    await t.pass(100);
    expect(t.loads).toEqual(['/x/one']);
  });

  it('in again from the folder of the version before: that’s taken out, and the installed one loaded', async () => {
    const t = chord('one');
    await t.launched();
    t.electron.goes('one');
    await t.pass(5);
    t.state.extensions['default:one'] = { ...t.record('one', '2'), path: '/y/one' };
    t.electron.put('/x/one');
    await t.pass(150);
    expect(t.order).toEqual(['in /x/one', 'out /x/one', 'in /y/one']);
  });

  it('never in again, as its install step waited: that isn’t done, and is tried at the next launch', async () => {
    const t = chord('one');
    t.state.extensions['default:one'] = { ...t.record('one'), notifiedVersion: null };
    hears.answer = () => new Promise(() => undefined);
    await t.launched();
    t.holds.set('/x/one', '');
    t.electron.goes('one');
    await t.pass(60_000);
    expect(t.running()).toEqual([]);
    expect(t.state.extensions['default:one']!.notifiedVersion).toBeNull();
  });

  it('in again: Chord loads nothing, and its worker is started', async () => {
    const t = chord('one');
    await t.launched();
    t.electron.goes('one');
    await t.pass(5);
    t.electron.put('/x/one');
    await t.pass(10_000);
    expect(t.loads).toEqual([]);
    expect(t.started).toEqual(['one']);
  });

  it('in again, or Chord quits: nobody looks for it any more', async () => {
    const t = chord('one');
    await t.launched();
    t.electron.goes('one');
    await t.pass(5);
    t.electron.put('/x/one');
    await t.pass(5);
    const { comingBack } = t.extensions as unknown as { comingBack: Map<string, unknown> };
    expect(comingBack.size).toBe(0);
    t.electron.goes('one');
    await t.pass(5);
    expect(comingBack.size).toBe(1);
    t.extensions.stop();
    await t.pass(10_000);
    expect([comingBack.size, t.loads]).toEqual([0, []]);
  });

  it('another version than the installed one is loaded as its turns end, and the installed one can’t be read: Settings is told', async () => {
    const t = chord('one');
    await t.launched();
    t.state.extensions['default:one'] = { ...t.record('one', '2'), path: '/y/one' };
    t.holds.set('/y/one', '');
    t.settings.loaded = undefined;
    void t.turns.run('default:one', async () => undefined);
    await t.pass(300);
    expect([t.running(), t.settings.loaded]).toEqual([[], []]);
  });

  it.each([true, false])('in over the one Chord has loaded meanwhile: from before that, so it’s loaded once more (Electron says the other goes: %s)', async (says) => {
    const t = chord('one');
    await t.launched();
    t.electron.goes('one');
    await t.pass(4_000);
    expect(t.loads).toEqual(['/x/one']);
    if (says) t.electron.goes('one');
    t.electron.put('/x/one');
    await t.pass(300);
    expect([t.running(), t.loads]).toEqual([['one'], ['/x/one', '/x/one']]);
    // And no more than once: the next one of its own is as ever.
    t.electron.goes('one');
    await t.pass(5);
    t.electron.put('/x/one');
    await t.pass(5_000);
    expect(t.loads).toHaveLength(2);
  });

  it('the same for two that say they go in one turn of the event loop', async () => {
    const t = chord('one', 'two');
    await t.launched();
    for (const id of ['one', 'two']) t.electron.goes(id);
    await t.pass(4_000);
    for (const id of ['one', 'two']) t.electron.goes(id);
    for (const id of ['one', 'two']) t.electron.put(`/x/${id}`);
    await t.pass(300);
    expect([t.running(), [...t.loads].sort()]).toEqual([['one', 'two'], ['/x/one', '/x/one', '/x/two', '/x/two']]);
  });

  it('the installed one won’t load, and an older one’s own reload ends after that: tried once more, and it doesn’t run, as Settings says', async () => {
    const t = chord('one');
    await t.launched();
    t.electron.goes('one');
    t.state.extensions['default:one'] = { ...t.record('one', '2'), path: '/y/one' };
    t.holds.set('/y/one', '');
    // Chord loads it after 3 s, which fails.
    await t.pass(4_000);
    t.electron.put('/x/one');
    await t.pass(50);
    expect([t.running(), t.loads]).toEqual([[], ['/y/one', '/y/one']]);
  });

  it('its install step, cut short as it went, is done for the one that’s in', async () => {
    const t = chord('one');
    await t.launched();
    t.state.extensions['default:one'] = { ...t.record('one'), notifiedVersion: null };
    t.electron.goes('one');
    await t.pass(5);
    t.electron.put('/x/one');
    await t.pass(1_000);
    expect(t.state.extensions['default:one']!.notifiedVersion).toBe('1');
  });

  it('out, then removed and Undo: loaded at once, not after the 3 s', async () => {
    const t = chord('one');
    await t.launched();
    t.electron.goes('one');
    await t.pass(1);
    const was = t.state.extensions['default:one']!;
    t.extensions.remove('default', 'one');
    expect(t.electron.getExtension('one')).toBeNull();
    t.state.extensions['default:one'] = was;
    t.extensions.reconcile();
    await t.pass(150);
    expect(t.running()).toEqual(['one']);
  });
});

describe('its folder has another extension in it by now', () => {
  it('at launch: the other is taken out again, unstarted; one more try, and no more', async () => {
    const t = chord('one');
    t.holds.set('/x/one', 'other');
    void t.extensions.start();
    await t.pass(1_000);
    t.extensions.reconcile();
    await t.pass(1_000);
    expect(t.loads).toEqual(['/x/one', '/x/one']);
    expect(t.electron.getAllExtensions()).toEqual([]);
    expect(t.started).toEqual([]);
    expect(String(said.mock.calls[0])).toContain('another ID');
  });

  it('as a new proxy loads it again: the same, and no more tries', async () => {
    const t = chord('one');
    await t.launched();
    t.holds.set('/x/one', 'other');
    void t.extensions.restartIn(t.session as never);
    await t.pass(1_000);
    t.extensions.reconcile();
    await t.pass(1_000);
    expect(t.loads).toEqual(['/x/one']);
    expect(t.electron.getAllExtensions()).toEqual([]);
  });

  it('the other is installed too: it runs from its own folder again', async () => {
    const t = chord('one', 'other');
    await t.launched();
    t.holds.set('/x/one', 'other');
    void t.extensions.restartIn(t.session as never);
    await t.pass(5_000);
    expect(t.electron.getAllExtensions().map((e) => e.path)).toEqual(['/x/other']);
  });
});

it('removed as launch loads it, with another turn waiting: out as that load ends', async () => {
  const t = chord('one', 'two');
  void t.extensions.start();
  await t.pass(50);
  void t.turns.run('default:one', () => new Promise(() => undefined));
  t.extensions.remove('default', 'one');
  await t.pass(100);
  expect(t.running()).toEqual(['two']);
});

it('removed as launch loads it: it doesn’t stay loaded', async () => {
  const t = chord('one', 'two');
  void t.extensions.start();
  await t.pass(50);
  t.extensions.remove('default', 'one');
  await t.pass(1_000);
  expect(t.running()).toEqual(['two']);
  expect(t.loads).toEqual(['/x/one', '/x/two']);
});
