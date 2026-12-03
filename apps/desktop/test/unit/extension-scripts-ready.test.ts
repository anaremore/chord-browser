/** #714: asking whether a session's extensions have their content scripts (extensions/scripts-ready.ts), Electron stood in for. */
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({ views: [] as unknown[], readyAt: 3 as number, loadFails: false }));
type Contents = EventEmitter & { loads: [string, object][]; closed: boolean; preferences: Record<string, unknown>; open: () => unknown };
vi.mock('electron', () => ({
  WebContentsView: class {
    webContents: Contents;
    constructor({ webPreferences }: { webPreferences: Record<string, unknown> }) {
      const contents: Contents = Object.assign(new EventEmitter(), {
        loads: [] as [string, object][],
        closed: false,
        preferences: webPreferences,
        open: () => undefined as unknown,
        isDestroyed: () => contents.closed,
        close: () => void (contents.closed = true),
        setWindowOpenHandler: (f: () => unknown) => void (contents.open = f),
        loadURL: async (url: string, options: object) => {
          if (world.loadFails) throw new Error('ERR_ABORTED');
          contents.loads.push([url, options]);
          contents.emit('console-message', { message: 'something else' });
          if (contents.loads.length >= world.readyAt) contents.emit('console-message', { message: 'chord: content scripts are in' });
        },
      });
      this.webContents = contents;
      world.views.push(contents);
    }
  },
}));
const { putsScriptsInPages, ScriptsReady } = await import('../../src/main/extensions/scripts-ready');

let folder: string;
let warn: ReturnType<typeof vi.spyOn>;
const views = () => world.views as Contents[];
const sessionOf = (load: () => Promise<void> = async () => undefined) => {
  const loaded = new Set<string>();
  const order: string[] = [];
  return {
    loaded,
    order,
    session: {
      extensions: {
        loadExtension: async (path: string, options: object) => {
          order.push(JSON.stringify(options));
          await load();
          expect(existsSync(join(path, 'manifest.json'))).toBe(true);
          loaded.add('own');
          return { id: 'own' };
        },
        getExtension: (id: string) => (loaded.has(id) ? { id } : null),
        removeExtension: (id: string) => void loaded.delete(id),
      },
    } as never,
  };
};

beforeEach(() => {
  folder = join(mkdtempSync(join(tmpdir(), 'chord-scripts-')), '.content-scripts');
  world.views = [];
  world.readyAt = 3;
  world.loadFails = false;
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  warn.mockRestore();
  rmSync(join(folder, '..'), { recursive: true, force: true });
});

describe('asking', () => {
  it('an empty page is loaded until the script has run in it, and then it’s all gone', async () => {
    const ready = new ScriptsReady(folder);
    const { session, loaded, order } = sessionOf();
    expect(ready.pending(session)).toBeNull();
    const wait = ready.hold(session);
    expect(ready.pending(session)).toBe(wait);
    await wait;
    expect(ready.pending(session)).toBeNull();
    const [page] = views();
    expect(views()).toHaveLength(1);
    expect(page!.loads).toHaveLength(3);
    // A file's address, where no other extension's script is put; with no script of its own, and nowhere to go.
    for (const [url, options] of page!.loads) {
      expect(url.startsWith('data:text/html,')).toBe(true);
      expect(options).toEqual({ baseURLForDataURL: 'file:///chord-content-scripts/page' });
    }
    expect(page!.preferences).toMatchObject({ session, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false });
    expect(page!.open()).toEqual({ action: 'deny' });
    const navigate = { preventDefault: vi.fn() };
    page!.emit('will-navigate', navigate);
    expect(navigate.preventDefault).toHaveBeenCalledOnce();
    expect(order).toEqual(['{"allowFileAccess":true}']);
    expect(page!.closed).toBe(true);
    expect([...loaded]).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('its extension matches that address alone, and has nothing anyone could reach', async () => {
    await new ScriptsReady(folder).hold(sessionOf().session);
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    expect(Object.keys(manifest).sort()).toEqual(['content_scripts', 'description', 'externally_connectable', 'manifest_version', 'name', 'version']);
    expect(manifest['content_scripts']).toEqual([{ matches: ['file:///chord-content-scripts/*'], js: ['ready.js'], run_at: 'document_start' }]);
    expect(manifest['externally_connectable']).toEqual({ ids: [] });
  });

  it('a file of it that was changed is written again', async () => {
    await new ScriptsReady(folder).hold(sessionOf().session);
    const script = readFileSync(join(folder, 'ready.js'), 'utf8');
    writeFileSync(join(folder, 'ready.js'), 'other');
    await new ScriptsReady(folder).hold(sessionOf().session);
    expect(readFileSync(join(folder, 'ready.js'), 'utf8')).toBe(script);
  });

  it('never in time: the pages go after a second, said once, and it ends by itself', async () => {
    world.readyAt = Infinity;
    const { session, loaded } = sessionOf();
    await new ScriptsReady(folder).hold(session);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]![0])).toMatch(/weren’t ready after (99\d|\d{4,}) ms/);
    await vi.waitFor(() => expect(views()[0]!.closed).toBe(true));
    expect([...loaded]).toEqual([]);
  });

  it('its own extension slow to load, past the limit: the pages go, and it’s taken out once it’s in', async () => {
    let loadIt: () => void = () => undefined;
    const { session, loaded } = sessionOf(() => new Promise((r) => (loadIt = r)));
    await new ScriptsReady(folder).hold(session);
    expect(warn).toHaveBeenCalledOnce();
    loadIt();
    await new Promise((r) => setTimeout(r, 20));
    expect([...loaded]).toEqual([]);
    expect(views()).toEqual([]);
  });

  it.each<[string, () => ReturnType<typeof sessionOf>]>([
    ['its own extension won’t load', () => sessionOf(() => Promise.reject(new Error('no')))],
    ['its page won’t', () => ((world.loadFails = true), sessionOf())],
  ])('%s: the pages go at once, and it’s said', async (_, make) => {
    const { session, loaded } = make();
    const ready = new ScriptsReady(folder);
    await ready.hold(session);
    // Not the limit running out: that's said in other words.
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]![0])).toMatch(/couldn’t be asked/);
    expect(ready.pending(session)).toBeNull();
    expect([...loaded]).toEqual([]);
    for (const view of views()) expect(view.closed).toBe(true);
  });

  it('Chord quitting: its page is closed, and nothing is said', async () => {
    world.readyAt = Infinity;
    const ready = new ScriptsReady(folder);
    const wait = ready.hold(sessionOf().session);
    await vi.waitFor(() => expect(views()[0]?.loads.length).toBeGreaterThan(1));
    ready.stop();
    expect(views()[0]!.closed).toBe(true);
    await wait;
    expect(warn).not.toHaveBeenCalled();
  });

  it('asked again while it’s asking (its extensions loaded again): one at a time, and the first’s pages wait for the newer', async () => {
    world.readyAt = Infinity;
    const ready = new ScriptsReady(folder);
    const { session, loaded } = sessionOf();
    let firstOver = false;
    const first = ready.hold(session).then(() => (firstOver = true));
    await vi.waitFor(() => expect(views()[0]?.loads.length).toBeGreaterThan(1));
    const second = ready.hold(session);
    expect(ready.pending(session)).toBe(second);
    await vi.waitFor(() => expect(views()[1]?.loads.length).toBeGreaterThan(1));
    // The first’s things were gone before the second’s came, and it took none of them away.
    expect(views()[0]!.closed).toBe(true);
    expect([...loaded]).toEqual(['own']);
    expect(firstOver).toBe(false);
    world.readyAt = 0;
    await Promise.all([first, second]);
    expect(ready.pending(session)).toBeNull();
    expect([...loaded]).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});

it.each<[unknown, boolean]>([
  [{ content_scripts: [{ matches: ['<all_urls>'], js: ['a.js'] }] }, true],
  [{ permissions: ['scripting'] }, true],
  [{ permissions: ['storage', 'userScripts'] }, true],
  [{ content_scripts: [] }, false],
  [{ permissions: ['declarativeNetRequest'] }, false],
  [{}, false],
  [undefined, false],
  [null, false],
])('%j puts scripts in pages: %s', (manifest, puts) => {
  expect(putsScriptsInPages(manifest)).toBe(puts);
});
