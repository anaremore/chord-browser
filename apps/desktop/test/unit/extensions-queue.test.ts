/** One extension's turns (main/extensions/queue.ts), and whose a load in its session was (host.ts). Any order of them: extensions-queue.sim.test.ts. */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, BaseWindow: class {}, BrowserWindow: class {}, Menu: {}, nativeImage: {}, WebContentsView: class {} }));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class extends EventEmitter {} }));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => null } }));

const { ExtensionQueue } = await import('../../src/main/extensions/queue');
const { ExtensionHost } = await import('../../src/main/extensions/host');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const after = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

describe('ExtensionQueue', () => {
  it('a turn waits for the one before it, of its own extension only, and one that fails holds up nothing', async () => {
    const did: string[] = [];
    const idle = vi.fn();
    const queue = new ExtensionQueue(() => 60_000, idle);
    const turn = (name: string, ms: number, fails = false) => async () => {
      did.push(`${name} begins`);
      await after(ms);
      did.push(`${name} ends`);
      if (fails) throw new Error(name);
      return name;
    };
    const first = queue.run('a', turn('first', 100, true)).catch((e: Error) => `failed: ${e.message}`);
    const second = queue.run('a', turn('second', 10));
    const other = queue.run('b', turn('other', 10));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(did).toEqual(['first begins', 'other begins', 'other ends', 'first ends', 'second begins', 'second ends']);
    expect(await Promise.all([first, second, other])).toEqual(['failed: first', 'second', 'other']);
    // Once each, when the last is over.
    expect(idle.mock.calls).toEqual([['b'], ['a']]);
  });

  it('one that never ends holds up the next for its time, from when it began', async () => {
    const queue = new ExtensionQueue(() => 1_000, () => undefined);
    void queue.run('a', () => after(500));
    void queue.run('a', () => new Promise(() => undefined));
    const next = vi.fn(async () => undefined);
    void queue.run('a', next);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(next).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(next).toHaveBeenCalledOnce();
  });
});

describe('ExtensionHost: what wasn’t Chord’s doing', () => {
  /** Electron's `session.extensions`: an extension is in its own folder, and says so before the load is answered. */
  function host() {
    const loaded = new Map<string, { id: string; path: string; manifest: object }>();
    const electron = Object.assign(new EventEmitter(), {
      getExtension: (id: string) => loaded.get(id) ?? null,
      loadExtension: async (path: string) => {
        await after(100);
        if (path.includes('broken')) throw new Error('would not load');
        return electron.put(path);
      },
      removeExtension: (id: string) => electron.take(id),
      put: (path: string) => {
        const ext = { id: path.split('/')[1]!, path, manifest: {} };
        loaded.set(ext.id, ext);
        electron.emit('extension-loaded', {}, ext);
        return ext;
      },
      take: (id: string) => {
        const ext = loaded.get(id);
        loaded.delete(id);
        electron.emit('extension-unloaded', {}, ext);
      },
    });
    const outside: string[] = [];
    const h = new ExtensionHost('default', { extensions: electron } as never, 'unused', { outside: (id: string, what: string) => outside.push(`${id} ${what}`) } as never);
    return { electron, outside, h };
  }

  it('Chord’s own loads and unloads aren’t said; one that loads itself again is', async () => {
    const { electron, outside, h } = host();
    void h.load('/one/1');
    await vi.advanceTimersByTimeAsync(200);
    expect(h.loadedFrom('one')).toBe('/one/1');
    h.unload('one');
    void h.load('/one/2');
    await vi.advanceTimersByTimeAsync(200);
    expect(outside).toEqual([]);
    electron.take('one');
    electron.put('/one/2');
    // Never inside the events themselves.
    expect(outside).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(outside).toEqual(['one unloaded', 'one loaded']);
  });

  it('a folder with another extension in it: that one’s load is over, and it’s none of this host’s from then on', async () => {
    const { electron, outside, h } = host();
    const over = h.loadOver('two');
    const failed = expect(h.load('/two/1', 'one')).rejects.toThrow('another ID');
    await vi.advanceTimersByTimeAsync(200);
    await failed;
    expect([over(), electron.getExtension('two')]).toEqual([true, null]);
    electron.put('/two/1');
    electron.take('two');
    await vi.advanceTimersByTimeAsync(5);
    expect(outside).toEqual([]);
  });

  it('one this host never loaded, as Chord’s own ad blocking is: nothing is said of it, whenever it comes or goes', async () => {
    const { electron, outside, h } = host();
    electron.put('/ads/1');
    void h.load('/one/1');
    await vi.advanceTimersByTimeAsync(50);
    electron.take('ads');
    electron.put('/ads/1');
    await vi.advanceTimersByTimeAsync(200);
    electron.take('ads');
    expect(outside).toEqual([]);
  });

  it('another that loads itself again while Chord loads one: said, once that’s over', async () => {
    const { electron, outside, h } = host();
    void h.load('/two/1');
    await vi.advanceTimersByTimeAsync(200);
    void h.load('/one/1');
    await vi.advanceTimersByTimeAsync(50);
    electron.take('two');
    electron.put('/two/1');
    await vi.advanceTimersByTimeAsync(1);
    expect(outside).toEqual(['two unloaded']);
    await vi.advanceTimersByTimeAsync(100);
    expect(outside).toEqual(['two unloaded', 'two loaded']);
  });

  it('the same, when Chord’s own load fails', async () => {
    const { electron, outside, h } = host();
    void h.load('/two/1');
    await vi.advanceTimersByTimeAsync(200);
    void h.load('/one/broken').catch(() => undefined);
    await vi.advanceTimersByTimeAsync(50);
    electron.take('two');
    electron.put('/two/1');
    await vi.advanceTimersByTimeAsync(100);
    expect(outside).toEqual(['two unloaded', 'two loaded']);
  });

  it('in again, and taken out by Chord in the same moment: not said to be in', async () => {
    const { electron, outside, h } = host();
    void h.load('/one/1');
    await vi.advanceTimersByTimeAsync(200);
    electron.take('one');
    electron.put('/one/1');
    h.unload('one');
    await vi.advanceTimersByTimeAsync(1);
    expect(outside).toEqual(['one unloaded']);
  });
});
