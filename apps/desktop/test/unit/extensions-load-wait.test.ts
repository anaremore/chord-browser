/**
 * #471 r1 (Fable's N1, N2): what waits for a session's proxy around an extension's load (#468). An extension removed
 * while its load waited doesn't stay loaded; an update waits for the proxy before it takes the old version out, so the
 * extension isn't off for the whole wait.
 */
import { describe, expect, it, vi } from 'vitest';
import { ExtensionQueue } from '../../src/main/extensions/queue';

vi.mock('electron', () => ({ BaseWindow: class {}, BrowserWindow: class {}, Menu: {}, nativeImage: {}, WebContentsView: class {} }));
vi.mock('../../src/main/ipc', () => ({ send: () => {} }));
vi.mock('../../src/main/extensions/popup', () => ({ ExtensionPopup: class {} }));
vi.mock('../../src/main/extensions/host', () => ({ within: <T>(p: Promise<T>) => p, WORKER_WAIT_MS: 15_000, ExtensionHost: class {} }));

const { Extensions } = await import('../../src/main/extensions/index');

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('around an extension’s load (#471 r1)', () => {
  it('N1: removed while its load waited for the proxy (Undo, then Remove): not left loaded with no record', async () => {
    const gate = deferred();
    const loaded = new Set<string>();
    const host = {
      session: {},
      get: (id: string) => (loaded.has(id) ? {} : undefined),
      loadedFrom: () => null,
      unload: vi.fn((id: string) => void loaded.delete(id)),
      load: vi.fn(async () => {
        await gate.promise;
        loaded.add('ext');
        return { id: 'ext' };
      }),
    };
    const state = { extensions: { 'p1:ext': { profileId: 'p1', id: 'ext', name: 'Ext', path: '/x/ext/1_0' } } as Record<string, unknown> };
    const self = Object.assign(Object.create(Extensions.prototype) as object, {
      hosts: new Map([['p1', host]]),
      deps: { state: () => state, changed: vi.fn() },
      installing: new Set(),
      updating: new Set(),
      loading: new Set(),
      unloadable: new Set(),
      turns: new ExtensionQueue(() => 60_000, () => undefined),
      starting: false,
      sync: vi.fn(),
      host: () => host,
    }) as unknown as InstanceType<typeof Extensions>;
    self.reconcile();
    // Removed while it waits.
    delete state.extensions['p1:ext'];
    gate.resolve();
    await flush();
    expect(host.load).toHaveBeenCalledTimes(1);
    expect(loaded.has('ext')).toBe(false);
  });

  it('its folder has another extension in it by now: one load, and not again for ever', async () => {
    const load = vi.fn(async () => ({ id: 'another' }));
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const state = { extensions: { 'p1:ext': { profileId: 'p1', id: 'ext', name: 'Ext', path: '/x/ext/1_0' } } };
    const host = { session: {}, get: () => null, loadedFrom: () => null, unload: vi.fn(), load };
    const self = new Extensions({ state: () => state, changed: () => undefined, windows: () => [] } as never);
    Object.assign(self, { host: () => host });
    self.reconcile();
    await flush();
    self.reconcile();
    await flush();
    expect(load).toHaveBeenCalledOnce();
    expect(said).toHaveBeenCalledOnce();
    said.mockRestore();
  });

  it('N2: an update waits for the proxy before taking the old version out', async () => {
    const gate = deferred();
    const host = {
      session: {},
      ready: vi.fn(() => gate.promise),
      get: () => null,
      unload: vi.fn(),
      load: vi.fn(async () => ({ id: 'ext' })),
    };
    const e = { profileId: 'p1', id: 'ext', name: 'Ext', version: '1.0', path: '/x/ext/1_0' };
    const self = Object.assign(Object.create(Extensions.prototype) as object, {
      deps: { state: () => ({ extensions: { 'p1:ext': e } }), dispatch: vi.fn(), changed: vi.fn() },
      host: () => host,
      unpackFromStore: vi.fn(async () => '/x/ext/2_0'),
      removeFolder: vi.fn(async () => {}),
      usedBy: () => null,
      rulesetsTried: new Set(),
      turns: new ExtensionQueue(() => 60_000, () => undefined),
      finishInstall: vi.fn(async () => {}),
    }) as unknown as { updateFromStore(e: object, v: string, crx: Buffer, sha: string | null): Promise<boolean> };
    const updating = self.updateFromStore(e, '2.0', Buffer.from(''), null);
    await flush();
    expect(host.unload).not.toHaveBeenCalled();
    gate.resolve();
    await updating;
    expect(host.unload).toHaveBeenCalledWith('ext');
    expect(host.load).toHaveBeenCalledWith('/x/ext/2_0');
  });
});
