/**
 * Round 1 of #292 (Neon's SF4): the toolbar's extension popup is handed its session's wait (proxyReady), as the tab's
 * page and the pop-out window are: extensions/index.ts' openPopup wires it to ExtensionPopup.
 */
import { describe, expect, it, vi } from 'vitest';

const made: Array<{ proxyReady?: (session: object) => unknown; session: object; freeIfStuck(came: () => boolean): Promise<boolean>; wasEnded(): boolean; stillStuck(): void }> = [];
vi.mock('../../src/main/extensions/popup', () => ({
  ExtensionPopup: class {
    constructor(_host: unknown, options: (typeof made)[number]) {
      made.push(options);
    }
    close() {}
  },
}));
// Electron as far as this module and what it imports touch it at load: anything else answers itself.
vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});

const { Extensions } = await import('../../src/main/extensions/index');

describe('the toolbar’s extension popup and its session’s wait (round 1 of #292)', () => {
  it('openPopup hands the popup proxyReady, asked about the popup’s own session', () => {
    const wait = Promise.resolve();
    const proxyReady = vi.fn(() => wait);
    const extensions = new Extensions({ profileSession: () => ({}), proxyReady, nodeFor: () => 'n1', dispatch: vi.fn() } as never);
    const w = { id: 'w1' };
    Object.assign(extensions, { windowForBase: () => w });
    const callbacks = (extensions as unknown as { callbacks(p: string): { openPopup(o: object): void } }).callbacks('default');
    const session = {};
    callbacks.openPopup({ extensionId: 'x', tab: { session }, window: {}, url: 'chrome-extension://x/popup.html' });
    expect(made).toHaveLength(1);
    expect(made[0]!.session).toBe(session);
    expect(made[0]!.proxyReady?.(session)).toBe(wait);
    expect(proxyReady).toHaveBeenCalledWith(session);
  });
});

describe('the toolbar’s extension popup and an extension that’s stuck (#836)', () => {
  /** A popup of extension 'x', on record or not; what loading it again does. */
  function popup({ record = true, load = async () => undefined as unknown } = {}) {
    made.length = 0;
    const held: string[] = [];
    const state = { extensions: record ? { 'default:x': { id: 'x', profileId: 'default', name: 'Note Clipper', path: '/x' } } : {} };
    const changed = vi.fn();
    const toast = vi.fn();
    const extensions = new Extensions({ profileSession: () => ({}), nodeFor: () => 'n1', dispatch: vi.fn(), state: () => state, changed, toast } as never);
    const loads = { count: 0, here: true, quitting: false };
    const host = { get: () => (loads.here ? {} : null), get quitting() { return loads.quitting; }, loadOver: () => { const at = loads.count; return () => loads.count !== at; }, againOnceBack: vi.fn(), loadedFrom: () => (state.extensions as Record<string, { path: string }>)['default:x']?.path ?? null, isAgain: () => false, load: vi.fn(load), unload: vi.fn(), wasEnded: () => true, freeIfStuck: vi.fn((_id: string, _came: () => boolean, loadAgain: () => Promise<boolean>) => loadAgain()) };
    const inner = { reconcile: vi.fn(), windowForBase: () => ({ id: 'w1' }), host: () => host, sync: vi.fn(), finishInstall: vi.fn(async () => undefined), holdForScripts: vi.fn((_host: unknown, there: Promise<void>) => void there.then(() => held.push('over'))) };
    Object.assign(extensions, inner);
    (extensions as unknown as { callbacks(p: string): { openPopup(o: object): void } }).callbacks('default').openPopup({ extensionId: 'x', tab: { session: {} }, window: {}, url: 'chrome-extension://x/popup.html' });
    return { extensions, state, loads, options: made[0]!, host, changed, toast, sync: inner.sync, hold: inner.holdForScripts, held };
  }

  it('loaded again: it says so, and what’s shown of extensions follows', async () => {
    const t = popup();
    expect(await t.options.freeIfStuck(() => false)).toBe(true);
    // Pages that load meanwhile wait for its scripts, from before it's taken out until it's there.
    expect(t.hold.mock.invocationCallOrder[0]).toBeLessThan(t.host.unload.mock.invocationCallOrder[0]!);
    expect(t.held).toEqual(['over']);
    expect(t.host.unload).toHaveBeenCalledOnce();
    expect(t.host.load).toHaveBeenCalledWith('/x', 'x');
    expect(t.sync).toHaveBeenCalled();
    expect(t.changed).toHaveBeenCalled();
    expect(t.options.wasEnded()).toBe(true);
  });

  it.each([
    ['it’s removed', { record: false }],
    ['it won’t load', { load: () => Promise.reject(new Error('no')) }],
  ])('not loaded again as %s: it says so, and what’s shown follows all the same', async (_why, how) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const t = popup(how);
    expect(await t.options.freeIfStuck(() => false)).toBe(false);
    expect(t.sync).toHaveBeenCalled();
    expect(t.changed).toHaveBeenCalled();
    error.mockRestore();
  });

  /** A turn of the extension's under way, as an update's is; `then` is what it does as it ends. */
  function turnUnderWay(t: ReturnType<typeof popup>, then: () => void = () => undefined) {
    const turns = (t.extensions as unknown as { turns: { run(key: string, turn: () => Promise<unknown>): Promise<unknown> } }).turns;
    let over: () => void = () => undefined;
    const turn = turns.run('default:x', () => new Promise<void>((resolve) => (over = resolve)).then(then));
    return async () => {
      over();
      await turn;
    };
  }
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  type Entry = { path: string };

  it('as it’s being updated: loaded again in its turn, from where the update put it (#879)', async () => {
    const t = popup();
    const end = turnUnderWay(t, () => void ((t.state.extensions as Record<string, Entry>)['default:x']!.path = '/x-2'));
    const freed = t.options.freeIfStuck(() => false);
    await flush();
    expect(t.host.unload, 'not while the update’s turn is under way').not.toHaveBeenCalled();
    expect(t.hold, 'pages aren’t held for it before its turn').not.toHaveBeenCalled();
    await end();
    expect(await freed).toBe(true);
    expect(t.host.load).toHaveBeenCalledWith('/x-2', 'x');
    expect(t.held).toEqual(['over']);
  });

  it('the update loaded it again meanwhile: that’s it, and it isn’t loaded again', async () => {
    const t = popup();
    const end = turnUnderWay(t, () => void t.loads.count++);
    const freed = t.options.freeIfStuck(() => false);
    await end();
    expect(await freed).toBe(true);
    expect(t.host.unload).not.toHaveBeenCalled();
    expect(t.host.load).not.toHaveBeenCalled();
  });

  it.each([
    ['removed in the turn before', (t: ReturnType<typeof popup>) => void delete (t.state.extensions as Record<string, unknown>)['default:x']],
    ['out by itself (loading itself again)', (t: ReturnType<typeof popup>) => void (t.loads.here = false)],
    ['Chord is quitting by its turn', (t: ReturnType<typeof popup>) => void (t.loads.quitting = true)],
  ])('%s: not loaded again, and nothing’s touched', async (_why, how) => {
    const t = popup();
    const end = turnUnderWay(t, () => how(t));
    const freed = t.options.freeIfStuck(() => false);
    await end();
    expect(await freed).toBe(false);
    expect(t.host.unload).not.toHaveBeenCalled();
    expect(t.host.load).not.toHaveBeenCalled();
    expect(t.host.againOnceBack, 'that’s for a route that changed').not.toHaveBeenCalled();
    expect(t.sync).toHaveBeenCalled();
  });

  it('the note has the extension’s name, or says what it is', () => {
    const t = popup();
    t.options.stillStuck();
    expect(t.toast).toHaveBeenCalledWith('w1', 'Note Clipper isn’t answering. Quit Chord and open it again to use it.');
    t.options.stillStuck();
    expect(t.toast, 'two presses at once').toHaveBeenCalledOnce();
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    t.options.stillStuck();
    later.mockRestore();
    expect(t.toast, 'the next press').toHaveBeenCalledTimes(2);
    const gone = popup({ record: false });
    gone.options.stillStuck();
    expect(gone.toast).toHaveBeenCalledWith('w1', 'The extension isn’t answering. Quit Chord and open it again to use it.');
  });
});
