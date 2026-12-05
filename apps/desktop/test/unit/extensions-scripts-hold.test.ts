/** Which sessions' pages wait for their extensions' content scripts (#714, main/extensions/index.ts): the engine and the asking stood in for. */
import type { State } from '@chord/core';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({ manifests: {} as Record<string, unknown>, loaded: [] as string[], held: [] as [unknown, string[]][], loadedAgain: [] as number[], beforeLoad: null as null | (() => Promise<void>) }));
vi.mock('electron', () => ({ BaseWindow: class {}, BrowserWindow: class {}, Menu: {}, nativeImage: {}, WebContentsView: class {} }));
vi.mock('../../src/main/ipc', () => ({ send: () => {} }));
vi.mock('../../src/main/extensions/popup', () => ({ ExtensionPopup: class {} }));
vi.mock('../../src/main/extensions/scripts-ready', async (original) => ({
  ...(await original<object>()),
  ScriptsReady: class {
    hold(session: unknown, loaded: Promise<unknown> = Promise.resolve()) {
      engine.held.push([session, [...engine.loaded]]);
      return loaded.then(() => void engine.loadedAgain.push(engine.loaded.length));
    }
    pending(session: unknown) {
      return engine.held.some(([s]) => s === session) ? Promise.resolve() : null;
    }
  },
}));
vi.mock('../../src/main/extensions/host', () => ({
  WORKER_WAIT_MS: 10,
  within: (promise: Promise<unknown>) => promise,
  ExtensionHost: class {
    readonly mine = new Set<string>();
    constructor(
      readonly profileId: string,
      readonly session: unknown,
    ) {}
    async load(path: string) {
      const id = path.split(/[\\/]/).at(-2)!;
      await engine.beforeLoad?.();
      if (!engine.manifests[id]) throw new Error('no manifest');
      this.mine.add(id);
      engine.loaded.push(id);
      return { id, name: id, version: '1', manifest: engine.manifests[id] };
    }
    loadedFrom = () => null;
    unload(id: string) {
      this.mine.delete(id);
    }
    loadOver = () => () => false;
    ready = () => null;
    get = (id: string) => (this.mine.has(id) ? { id, manifest: engine.manifests[id] } : null);
    notifyInstalled = async () => true;
    workerRan = async () => true;
    enableStaticRulesets = async () => true;
  },
}));
const { Extensions } = await import('../../src/main/extensions/index');

const SCRIPTS = { content_scripts: [{ matches: ['http://*/*'], js: ['a.js'] }] };
let root: string;
const sessions: Record<string, object> = {};
function setup(installed: [profile: string, id: string][]) {
  for (const [profileId, id] of installed) {
    mkdirSync(join(root, profileId, id, '1'), { recursive: true });
    writeFileSync(join(root, profileId, id, '1', 'manifest.json'), '{}');
  }
  const extensions = Object.fromEntries(
    installed.map(([profileId, id]) => [`${profileId}:${id}`, { id, profileId, name: id, version: '1', path: `${root}/${profileId}/${id}/1`, source: 'store', enabled: true, pinned: true, installedAt: 1 }]),
  );
  const state = { extensions, profiles: {}, spaces: {}, removedExtensions: [] } as unknown as State;
  return new Extensions({
    state: () => state,
    tabMoves: { load: vi.fn(), reload: vi.fn(), go: vi.fn() },
    dispatch: vi.fn(),
    profileSession: (id: string) => (sessions[id] ??= { id }),
    root,
    preloadPath: 'unused',
    unpackWorkerPath: 'unused',
    webStore: { check: async () => [] },
    changed: vi.fn(),
    windows: () => [],
    liveTabs: () => [],
  } as never);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'chord-hold-'));
  Object.assign(engine, { manifests: {}, loaded: [], held: [], loadedAgain: [], beforeLoad: null });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

it('each session with an extension that has scripts, once all of them are loaded; no other', async () => {
  engine.manifests = { scripts: SCRIPTS, registers: { permissions: ['scripting'] }, plain: {} };
  const extensions = setup([
    ['work', 'scripts'],
    ['work', 'plain'],
    ['home', 'registers'],
    ['play', 'plain'],
  ]);
  await extensions.start();
  expect(engine.held.map(([session]) => (session as { id: string }).id).sort()).toEqual(['home', 'work']);
  for (const [, loaded] of engine.held) expect(loaded).toHaveLength(4);
  expect(extensions.scriptsPending(sessions['work'] as never)).not.toBeNull();
  expect(extensions.scriptsPending(sessions['play'] as never)).toBeNull();
});

it('none with scripts, or the one that has some won’t load: nothing is asked', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  engine.manifests = { plain: {} };
  const extensions = setup([
    ['work', 'plain'],
    ['work', 'broken'],
  ]);
  await extensions.start();
  expect(engine.loaded).toEqual(['plain']);
  expect(engine.held).toEqual([]);
  expect(extensions.scriptsPending(sessions['work'] as never)).toBeNull();
});

it('taken out and loaded again for its session’s route: that session’s pages wait from that moment, until it’s loaded again', async () => {
  engine.manifests = { scripts: SCRIPTS };
  const extensions = setup([
    ['work', 'scripts'],
    ['home', 'scripts'],
  ]);
  await extensions.start();
  Object.assign(engine, { held: [], loaded: [], loadedAgain: [] });
  let go: () => void = () => undefined;
  engine.beforeLoad = () => new Promise((resolve) => (go = resolve));
  const restarted = extensions.restartIn(sessions['work'] as never);
  // At once, before it has awaited anything: the caller opens that session's pages again next (#721 r1, B2).
  expect(engine.held.map(([session]) => (session as { id: string }).id)).toEqual(['work']);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(engine.loadedAgain).toEqual([]);
  go();
  await restarted;
  await vi.waitFor(() => expect(engine.loadedAgain).toEqual([1]));
  expect(engine.held).toHaveLength(1);
});

it('that comes while Chord starts: waited for once more, after the second load', async () => {
  engine.manifests = { scripts: SCRIPTS };
  const extensions = setup([['work', 'scripts']]);
  const started = extensions.start();
  void extensions.restartIn((sessions['work'] ??= { id: 'work' }) as never);
  await started;
  expect(engine.loaded).toHaveLength(2);
  await vi.waitFor(() => expect(engine.loadedAgain).toEqual([2]));
});
