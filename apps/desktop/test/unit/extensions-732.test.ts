/**
 * An extension that loads itself again (`chrome.runtime.reload()`) as Chord loads it (#732): what came in by itself read its files
 * before Chord's load, and can have more than it's been given, so it's loaded once more, or goes. The real Extensions and
 * ExtensionHost over a stand-in for Electron's extensions; what it's given and taken back: extensions-given.test.ts.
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
    // One at a time in a session (#958), each 100 ms.
    await vi.advanceTimersByTimeAsync(100 * ids.length + 50);
    expect(running()).toEqual([...ids].sort());
    loads.length = started.length = order.length = 0;
  };
  const host = (extensions as unknown as { host(profileId: string, create: boolean): { load(path: string, id: string): Promise<unknown> } }).host('default', true);
  return { electron, extensions, host, settings, session, state, loads, started, holds, download, running, order, launched, turns, record, pass: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
}


describe('an extension that loads itself again as Chord loads it (#732)', () => {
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

  it('the installed one won’t load, and an older one’s own reload came in as Chord’s load was failing: it goes', async () => {
    const t = chord('one');
    await t.launched();
    t.electron.goes('one');
    t.state.extensions['default:one'] = { ...t.record('one', '2'), path: '/y/one' };
    t.holds.set('/y/one', '');
    // Chord's load starts after 3 s and takes 100 ms; its own is in halfway through.
    await t.pass(3_050);
    expect(t.loads).toEqual(['/y/one']);
    t.electron.put('/x/one');
    await t.pass(200);
    expect(t.running()).toEqual([]);
    expect(t.settings.loaded).toEqual([]);
  });
});
