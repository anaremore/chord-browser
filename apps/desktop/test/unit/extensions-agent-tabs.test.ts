/**
 * #646: an agent's pages are never tabs extensions see. An extension that saw one could read it or act in it (S18). Two
 * places leave them out: the pages already open when a profile's extension host starts, and each page made after.
 */
import type { Command, InstalledExtension, State } from '@chord/core';
import type { Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BaseWindow: class {}, BrowserWindow: class {}, Menu: {}, nativeImage: {}, WebContentsView: class {} }));
vi.mock('../../src/main/ipc', () => ({ send: () => {} }));
vi.mock('../../src/main/extensions/popup', () => ({ ExtensionPopup: class {} }));

/** Every page made a tab, and every tab selected, by the stand-in engine. */
const seen = vi.hoisted(() => ({ added: [] as string[], selected: [] as string[] }));
vi.mock('../../src/main/extensions/host', () => ({
  within: <T>(promise: Promise<T>) => promise,
  ExtensionHost: class {
    constructor(
      readonly profileId: string,
      readonly session: unknown,
    ) {}
    private ext: object | null = null;
    async load() {
      return (this.ext = { id: 'a'.repeat(32), name: 'Fixture', version: '1.0', manifest: {} });
    }
    addTab(contents: { name: string }) {
      seen.added.push(contents.name);
    }
    selectTab(contents: { name: string }) {
      seen.selected.push(contents.name);
    }
    unload() {}
    loadedFrom = () => null;
    get() {
      return this.ext;
    }
    actions() {
      return [];
    }
  },
}));

const { Extensions } = await import('../../src/main/extensions/index');

const session = { name: 'default' } as unknown as Session;
const page = (name: string) => ({ name, session, isDestroyed: () => false }) as unknown as WebContents & { name: string };
const yours = page('yours');
const agents = page('agent’s');
const window = { id: 'w1', window: {}, shell: { webContents: {} }, activeTabContents: agents };

function setup(live: [string, WebContents][], front: string | null = null) {
  seen.added.length = 0;
  seen.selected.length = 0;
  const extension: InstalledExtension = { id: 'a'.repeat(32), profileId: 'default', name: 'Fixture', version: '1.0', source: 'store', path: '/ext/1.0_0', notifiedVersion: '1.0', pinned: true, installedAt: 1, updatedAt: 1 };
  const state = { extensions: { [`default:${extension.id}`]: extension }, settings: {}, windows: front ? { w1: { activeChordId: 'c1', activeTab: { c1: front } } } : {}, chords: {}, nodes: {} } as unknown as State;
  return new Extensions({
    state: () => state,
    dispatch: (_command: Command) => {},
    profileSession: () => session,
    root: '/ext',
    preloadPath: 'unused',
    unpackWorkerPath: 'unused',
    webStore: {} as never,
    windows: () => [window],
    windowById: () => window,
    lastWindow: () => window,
    windowOfNode: () => 'w1',
    nodeFor: () => undefined,
    liveTabs: () => live,
    ensureTab: () => undefined,
    toast: () => {},
    openSettings: () => {},
    changed: () => {},
    agentPage: (contents: WebContents) => contents === agents,
  } as never);
}

describe('an agent’s pages are never tabs extensions see (#646)', () => {
  it('open when the profile’s extensions start: yours is a tab, the agent’s isn’t, nor selected though on screen', () => {
    const extensions = setup([
      ['n1', yours],
      ['n2', agents],
    ]);
    // An extension to load: the profile's host starts, and the pages open now become tabs.
    extensions.reconcile();
    expect(seen.added).toEqual(['yours']);
    expect(seen.selected).toEqual([]);
  });

  it('made after: yours becomes a tab, the agent’s never does', () => {
    const extensions = setup([]);
    extensions.reconcile();
    extensions.tabCreated(agents, 'n2' as never);
    extensions.tabCreated(yours, 'n1' as never);
    expect(seen.added).toEqual(['yours']);
  });
});

describe('what the library asks of a page (#920)', () => {
  it('an agent’s is no tab to it; yours is', () => {
    const extensions = setup([]);
    const callbacks = (extensions as unknown as { callbacks(profileId: string): { agentTab(contents: WebContents): boolean } }).callbacks('default');
    expect([callbacks.agentTab(agents), callbacks.agentTab(yours)]).toEqual([true, false]);
  });
});

describe('a page that becomes a tab (#745)', () => {
  it.each([
    ['in front (its window showed it before extensions knew it, as one kept from Peek): told as the one shown', 'n1', ['yours']],
    ['behind: never taken for the one shown', 'n9', []],
  ])('%s', (_name, front, selected) => {
    const extensions = setup([], front);
    extensions.reconcile();
    extensions.tabCreated(yours, 'n1' as never);
    expect(seen.added).toEqual(['yours']);
    expect(seen.selected).toEqual(selected);
  });
});

describe('which extensions are the user’s (frames held for them, extensions/fresh-frames.ts)', () => {
  it.each([
    ['one Chord loaded from a folder of theirs', { session, loadedFrom: (id: string) => (id === 'a'.repeat(32) ? '/ext/1.0_0' : undefined) }, true],
    ['one it didn’t load (Chromium’s PDF viewer)', { session, loadedFrom: () => undefined }, false],
    ['another session’s', { session: { name: 'other' }, loadedFrom: () => '/ext/1.0_0' }, false],
  ])('%s', (_name, host, expected) => {
    const extensions = Object.assign(Object.create(Extensions.prototype), { hosts: new Map([['default', host]]) }) as InstanceType<typeof Extensions>;
    expect(extensions.installed(session, 'a'.repeat(32))).toBe(expected);
  });

  it('no extensions there yet: none', () => {
    const extensions = Object.assign(Object.create(Extensions.prototype), { hosts: new Map() }) as InstanceType<typeof Extensions>;
    expect(extensions.installed(session, 'a'.repeat(32))).toBe(false);
  });
});
