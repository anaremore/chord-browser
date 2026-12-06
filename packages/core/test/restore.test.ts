import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, restoreState, nodeOf, nodeList, nodeIds, tabsInOrder, type Chord, type FolderNode, type PersistedState, type SeedOptions, type SplitNode, type TabNode, type WindowModel } from '../src';

let n = 0;
const seed: SeedOptions = {
  now: 1000,
  newId: () => `new-${++n}`,
  theme: { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' },
  homeUrl: 'https://home.test/',
};

const chord = (id: string, rank: string): Chord => ({
  id,
  profileId: 'default',
  name: id,
  icon: '✦',
  theme: seed.theme,
  rank,
  createdAt: 0,
});

const tab = (id: string, chordId: string, parentId: string | null = null): TabNode => ({
  kind: 'tab',
  id,
  chordId,
  section: 'today',
  parentId,
  rank: 'a0',
  url: `https://${id}.test/`,
  title: id,
  pinnedUrl: null,
  customTitle: null,
  favicon: null,
  lastActiveAt: 0,
  createdAt: 0,
});

const folder = (id: string, parentId: string | null = null): FolderNode => ({ kind: 'folder', id, chordId: 'c1', section: 'pinned', parentId, rank: 'a0', title: id, collapsed: false, createdAt: 0 });
const split = (id: string, parentId: string | null = null, section: SplitNode['section'] = 'today'): SplitNode => ({ kind: 'split', id, chordId: 'c1', section, parentId, rank: 'a0', sizes: [0.5, 0.5], direction: 'row', createdAt: 0 });
/** A pinned tab, as a folder holds. */
const pinned = (id: string, parentId: string | null): TabNode => ({ ...tab(id, 'c1', parentId), section: 'pinned', pinnedUrl: `https://${id}.test/` });

const win = (id: string, activeChordId: string, activeTab: WindowModel['activeTab']): WindowModel => ({
  id,
  activeChordId,
  activeTab,
  sidebar: 'collapsed',
  sidebarWidth: 300,
  bounds: { x: 10, y: 20, width: 900, height: 700, maximized: false },
});

describe('restoreState', () => {
  it('seeds a fresh profile when nothing was saved', () => {
    const state = restoreState(null, seed);
    expect(Object.values(state.chords)).toHaveLength(1);
    expect(nodeList(state).map((t) => (t as TabNode).url)).toEqual(['https://home.test/']);
    expect(state.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('auto picture-in-picture: off for a new profile; a profile from before is marked for its one-time switch-off; a choice made after stays', () => {
    expect(restoreState(null, seed).settings).toMatchObject({ autoPip: false, autoPipDefaultOff: true });
    const before: PersistedState = { chords: [], nodes: [], windows: [], settings: { autoPip: true } };
    // Main sees the mark missing and switches it off once, through the store, so it's saved (index.ts).
    expect(restoreState(before, seed).settings).toMatchObject({ autoPip: true, autoPipDefaultOff: false });
    const after: PersistedState = { chords: [], nodes: [], windows: [], settings: { autoPip: true, autoPipDefaultOff: true } };
    expect(restoreState(after, seed).settings).toMatchObject({ autoPip: true, autoPipDefaultOff: true });
  });

  it('what the assistant can read: Nothing and every scope come back as saved; anything else is the default', () => {
    const assistant = (saved: Record<string, unknown>) => restoreState({ chords: [], nodes: [], windows: [], settings: { assistant: saved } }, seed).settings.assistant;
    expect(assistant({ readsNothing: true, scope: 'every' })).toMatchObject({ readsNothing: true, scope: 'every' });
    expect([assistant({}), assistant({ tidyDictation: false }), assistant({ tidyDictation: 'no' })].map(({ tidyDictation }) => tidyDictation)).toEqual([true, false, true]);
    expect(assistant({ scope: 'all' })).toMatchObject({ readsNothing: false, scope: 'all' });
    expect(assistant({ readsNothing: 'yes', scope: 'nothing' })).toMatchObject({ readsNothing: false, scope: DEFAULT_SETTINGS.assistant.scope });
  });

  it('models on this computer are off unless saved as on: a new profile, one from before them, and a local model with no switch', () => {
    const assistant = (saved: Record<string, unknown>) => restoreState({ chords: [], nodes: [], windows: [], settings: { assistant: saved } }, seed).settings.assistant;
    expect(DEFAULT_SETTINGS.assistant.localModels).toBe(false);
    expect(restoreState({ chords: [], nodes: [], windows: [], settings: {} }, seed).settings.assistant).toMatchObject({ localModels: false, provider: null });
    // As 0.17.0 saved it, with an app in use.
    expect(assistant({ enabled: true, provider: 'claude', model: 'opus', acting: true })).toMatchObject({ localModels: false, provider: 'claude', model: 'opus' });
    expect(assistant({ provider: 'ollama', model: 'm:1b' })).toMatchObject({ localModels: false, provider: null, model: null });
    expect(assistant({ localModels: 'yes', provider: 'ollama', model: 'm:1b' })).toMatchObject({ localModels: false, provider: null });
    expect(assistant({ localModels: true, provider: 'ollama', model: 'm:1b' })).toMatchObject({ localModels: true, provider: 'ollama', model: 'm:1b' });
  });

  it('brings back chords, tabs, windows and settings as saved, with idle engine state', () => {
    const saved: PersistedState = {
      chords: [chord('c1', 'a0')],
      nodes: [tab('t1', 'c1'), tab('t2', 'c1')],
      windows: [win('w1', 'c1', { c1: 't2' })],
      settings: { searchEngine: 'kagi', motion: { sidebar: false }, searchSuggestions: false, checkForUpdates: false },
    };
    const state = restoreState(saved, seed);
    expect(nodeIds(state).sort()).toEqual(['t1', 't2']);
    expect(state.settings).toMatchObject({ searchSuggestions: false, checkForUpdates: false });
    expect(state.windows['w1']).toMatchObject({ activeChordId: 'c1', activeTab: { c1: 't2' }, sidebar: 'collapsed', bounds: { x: 10 } });
    expect(state.live).toEqual({}); // every tab starts unloaded
    expect(state.settings.searchEngine).toBe('kagi');
    expect(state.settings.motion).toEqual({ ...DEFAULT_SETTINGS.motion, sidebar: false });
    expect(state.version).toBe(0);
    expect(state.closed).toEqual([]);
  });

  // #27: damaged or adversarial saved state (a sync, a merge, a hand-edited file) whose parents form a cycle. Restore
  // breaks it (each node in one moves to its section's root), never leaves a node its own ancestor, and keeps every tab.
  it.each<[string, PersistedState['nodes']]>([
    ['a node its own parent', [folder('f1', 'f1'), pinned('t1', 'f1')]],
    ['two splits, each in the other', [split('s1', 's2'), split('s2', 's1'), tab('t1', 'c1', 's1'), tab('t2', 'c1', 's1'), tab('t3', 'c1', 's2'), tab('t4', 'c1', 's2')]],
    ['three folders in a ring', [folder('f1', 'f3'), folder('f2', 'f1'), folder('f3', 'f2'), pinned('t1', 'f2')]],
    ['a folder and a split in each other', [folder('f1', 's1'), split('s1', 'f1', 'pinned'), pinned('t1', 's1'), pinned('t2', 's1')]],
  ])('parents in a cycle (%s): broken, no node its own ancestor, every tab kept and listed (#27)', (_name, nodes) => {
    const saved: PersistedState = { chords: [chord('c1', 'a1')], nodes, windows: [], settings: {} };
    const state = restoreState(saved, seed);
    const all = nodeList(state);
    for (const node of all) {
      const seen = new Set<string>([node.id]);
      for (let up = node.parentId; up !== null; up = nodeOf(state, up)?.parentId ?? null) {
        expect(seen.has(up), `${node.id} is its own ancestor through ${up}`).toBe(false);
        seen.add(up);
      }
    }
    const tabs = nodes.filter((n) => n.kind === 'tab').map((n) => n.id).sort();
    expect(all.filter((n) => n.kind === 'tab').map((n) => n.id).sort()).toEqual(tabs);
    expect(tabsInOrder(state, 'c1').map((t) => t.id).sort()).toEqual(tabs);
  });

  // #473 r1 (Fable's B1): only a cycle's own members move, never what hangs below one, whatever order the nodes come
  // in. Ids as the app makes them (UUIDs), so the nodes' buckets order them as in a real profile; many tries, as which
  // node the walk meets first depends on that order.
  describe('parents in a cycle: only one member of each cycle is cut (#473 r1)', () => {
    const uuid = () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
    const restore = (nodes: PersistedState['nodes']) => restoreState({ chords: [chord('c1', 'a1')], nodes, windows: [], settings: {} }, seed);

    it('a folder its own parent: its tabs stay in it', () => {
      for (let trial = 0; trial < 50; trial++) {
        const f = uuid();
        const tabs = Array.from({ length: 20 }, () => uuid());
        const state = restore([folder(f, f), ...tabs.map((t) => pinned(t, f))]);
        expect(nodeOf(state, f)!.parentId).toBeNull();
        for (const t of tabs) expect(nodeOf(state, t)!.parentId, `trial ${trial}`).toBe(f);
      }
    });

    it('three folders in a ring, a clean folder inside one: one ring member cut, the clean folder and its tab stay', () => {
      for (let trial = 0; trial < 50; trial++) {
        const [a, b, c, g, t] = [uuid(), uuid(), uuid(), uuid(), uuid()];
        const state = restore([folder(a, c), folder(b, a), folder(c, b), folder(g, b), pinned(t, g)]);
        expect(nodeOf(state, g)!.parentId, `trial ${trial}`).toBe(b);
        expect(nodeOf(state, t)!.parentId, `trial ${trial}`).toBe(g);
        const cut = [a, b, c].filter((id) => nodeOf(state, id)!.parentId === null);
        expect(cut, `trial ${trial}`).toEqual([[a, b, c].sort()[0]]);
      }
    });

    it('two splits, each in the other: both kept, each with its own two panes', () => {
      for (let trial = 0; trial < 50; trial++) {
        const [s1, s2, t1, t2, t3, t4] = [uuid(), uuid(), uuid(), uuid(), uuid(), uuid()];
        const state = restore([split(s1, s2), split(s2, s1), tab(t1, 'c1', s1), tab(t2, 'c1', s1), tab(t3, 'c1', s2), tab(t4, 'c1', s2)]);
        expect(nodeOf(state, s1)?.kind, `trial ${trial}`).toBe('split');
        expect(nodeOf(state, s2)?.kind, `trial ${trial}`).toBe('split');
        expect([t1, t2].map((t) => nodeOf(state, t)!.parentId), `trial ${trial}`).toEqual([s1, s1]);
        expect([t3, t4].map((t) => nodeOf(state, t)!.parentId), `trial ${trial}`).toEqual([s2, s2]);
      }
    });
  });

  it('parents in a cycle, saved again and restored again, three rounds: the same nodes, the same tabs in the same order, nothing new (#27)', () => {
    const nodes = [folder('f1', 'f3'), folder('f2', 'f1'), folder('f3', 'f2'), pinned('t1', 'f2'), split('s1', 's2'), split('s2', 's1'), tab('t2', 'c1', 's1'), tab('t3', 'c1', 's1'), tab('t4', 'c1', 's2'), tab('t5', 'c1', 's2')];
    /** What chord-data keeps of a state: its chords, nodes, windows and settings. */
    const save = (state: ReturnType<typeof restoreState>): PersistedState => ({
      chords: Object.values(state.chords),
      nodes: nodeList(state).map((node) => ({ ...node })),
      windows: Object.values(state.windows),
      settings: { ...state.settings },
    });
    let state = restoreState({ chords: [chord('c1', 'a1')], nodes, windows: [win('w1', 'c1', { c1: 't2' })], settings: {} }, seed);
    const ids = nodeIds(state).sort();
    const order = tabsInOrder(state, 'c1').map((t) => t.id);
    expect(order.sort()).toEqual(['t1', 't2', 't3', 't4', 't5']);
    const firstOrder = tabsInOrder(state, 'c1').map((t) => t.id);
    for (let round = 0; round < 3; round++) {
      state = restoreState(save(state), seed);
      expect(nodeIds(state).sort(), `round ${round}: nodes`).toEqual(ids);
      expect(tabsInOrder(state, 'c1').map((t) => t.id), `round ${round}: order`).toEqual(firstOrder);
    }
  });

  it('per-chord lists keep only chords that are there: a deleted chord can’t come back after a relaunch (#39)', () => {
    const saved: PersistedState = {
      chords: [chord('c1', 'a1'), chord('c2', 'a2')],
      nodes: [],
      windows: [],
      settings: { passwords: { enabled: true, lockAfter: 30, onChords: ['c1', 'gone1'], offChords: ['gone2', 'c2'] }, assistant: { offChords: ['gone3', 'c1'] } },
    };
    const repaired = { nodes: [], settings: [] };
    const state = restoreState(saved, seed, repaired);
    expect(state.settings.passwords.onChords).toEqual(['c1']);
    expect(state.settings.passwords.offChords).toEqual(['c2']);
    expect(state.settings.assistant.offChords).toEqual(['c1']);
    // Said, so main writes them back at launch, as tidying (#496 r1).
    expect(repaired.settings.sort()).toEqual(['assistant', 'passwords']);
  });

  it('an id that names something every object has (constructor): pruned like any other (#496 r2)', () => {
    const saved: PersistedState = { chords: [chord('c1', 'a1')], nodes: [], windows: [], settings: { passwords: { enabled: true, lockAfter: 30, onChords: [], offChords: ['constructor', 'c1'] } } };
    expect(restoreState(saved, seed).settings.passwords.offChords).toEqual(['c1']);
  });

  it('per-chord lists with nothing to prune: nothing said to write back (#496 r1)', () => {
    const saved: PersistedState = { chords: [chord('c1', 'a1')], nodes: [], windows: [], settings: { passwords: { enabled: true, lockAfter: 30, onChords: ['c1'], offChords: [] } } };
    const repaired = { nodes: [], settings: [] };
    restoreState(saved, seed, repaired);
    expect(repaired.settings).toEqual([]);
  });

  it('repairs dangling references instead of trusting them', () => {
    const saved: PersistedState = {
      chords: [chord('c1', 'a1'), chord('c0', 'a0')],
      nodes: [tab('orphan', 'gone'), tab('child', 'c1', 'missing-folder'), tab('t1', 'c1')],
      windows: [win('w1', 'gone', { gone: 't1', c1: 'orphan' })],
      settings: { searchEngine: 'evil', motion: { sidebar: 'yes' }, searchSuggestions: 'no', unknown: 1 },
    };
    const state = restoreState(saved, seed);
    expect(nodeOf(state, 'orphan')).toBeUndefined();
    expect(nodeOf(state, 'child')!.parentId).toBeNull();
    // The active chord falls back to the first by rank; tabs from other chords don't stay active.
    expect(state.windows['w1']).toMatchObject({ activeChordId: 'c0', activeTab: { c1: null, c0: null } });
    // A saved profile without the mark gets auto picture-in-picture's one-time switch-off (index.ts).
    expect(state.settings).toEqual({ ...DEFAULT_SETTINGS, autoPipDefaultOff: false });
  });

  it('restores Google-free mode, and never with Google as its engine', () => {
    const restored = (settings: Record<string, unknown>) => restoreState({ chords: [chord('c1', 'a0')], nodes: [], windows: [], settings }, seed).settings;
    expect(restored({ googleFree: true, searchEngine: 'brave' })).toMatchObject({ googleFree: true, searchEngine: 'brave' });
    expect(restored({ googleFree: true, searchEngine: 'google' })).toMatchObject({ googleFree: true, searchEngine: 'duckduckgo' });
    expect(restored({ googleFree: 'yes' })).toMatchObject({ googleFree: false, searchEngine: 'google' });
  });

  it('restores Safe Browsing only as it was answered, and never in Google-free mode', () => {
    const restored = (settings: Record<string, unknown>) => restoreState({ chords: [chord('c1', 'a0')], nodes: [], windows: [], settings }, seed).settings;
    // A profile from before Safe Browsing never saw its notice: off, and still to be offered.
    expect(restored({})).toMatchObject({ safeBrowsing: false, safeBrowsingAsked: false });
    expect(restored({ safeBrowsing: true, safeBrowsingAsked: true })).toMatchObject({ safeBrowsing: true, safeBrowsingAsked: true });
    expect(restored({ safeBrowsing: false, safeBrowsingAsked: true })).toMatchObject({ safeBrowsing: false, safeBrowsingAsked: true });
    // On without its notice answered can't be: it stays off.
    expect(restored({ safeBrowsing: true })).toMatchObject({ safeBrowsing: false, safeBrowsingAsked: false });
    expect(restored({ safeBrowsing: true, safeBrowsingAsked: true, googleFree: true })).toMatchObject({ safeBrowsing: false, googleFree: true });
  });

  it('restores ad blocking, on for profiles from before it existed, with only real sites off', () => {
    const restored = (settings: Record<string, unknown>) => restoreState({ chords: [chord('c1', 'a0')], nodes: [], windows: [], settings }, seed).settings;
    expect(restored({}).adBlocking).toEqual({ enabled: true, offSites: [] });
    expect(restored({ adBlocking: { enabled: false, offSites: ['example.com', 'www.example.org', 42, '%%%'] } }).adBlocking).toEqual({ enabled: false, offSites: ['example.com', 'example.org'] });
    expect(restored({ adBlocking: { enabled: 'no' } }).adBlocking.enabled).toBe(true);
  });

  it.each<[string, Record<string, unknown>, boolean]>([
    ['off for a new profile, and for one saved before the setting', {}, false],
    ['off as saved', { sidebarPeek: false }, false],
    ['on as saved', { sidebarPeek: true }, true],
    ['anything but a boolean: off', { sidebarPeek: 'yes' }, false],
  ])('restores minimal mode’s peek on pointing: %s', (_name, settings, expected) => {
    expect(restoreState({ chords: [chord('c1', 'a0')], nodes: [], windows: [], settings }, seed).settings.sidebarPeek).toBe(expected);
  });

  it('restores the interface size only as one of its sizes', () => {
    const restored = (settings: Record<string, unknown>) => restoreState({ chords: [chord('c1', 'a0')], nodes: [], windows: [], settings }, seed).settings;
    expect(restored({ uiScale: 1.5 }).uiScale).toBe(1.5);
    expect(restored({ uiScale: 4 }).uiScale).toBe(1);
    expect(restored({}).uiScale).toBe(1);
  });

  it('always has a window to open', () => {
    const state = restoreState({ chords: [chord('c1', 'a0')], nodes: [], windows: [], settings: {} }, seed);
    const [only] = Object.values(state.windows);
    expect(only).toMatchObject({ activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked' });
  });

  it('keeps a site’s Always that’s whole, and drops the rest (#899)', () => {
    const zoom = { program: 'Zoom', path: '/Applications/zoom.us.app', at: 5 };
    const saved = {
      chords: [chord('c1', 'a0')],
      nodes: [],
      windows: [],
      settings: {},
      appLinksAlways: {
        'https://zoom.test': { zoommtg: zoom, 'Not A Kind!': zoom, mailto: { ...zoom, path: '' } },
        'https://zoom.test/path': { zoommtg: zoom },
        'file://': { zoommtg: zoom },
        'http://local.test:8080': { msteams: zoom },
        'https://teams.test': { msteams: { ...zoom, at: 'now' }, ssh: zoom, 'ms-word': zoom },
        'http://localhost:3000': { zoommtg: zoom },
      },
    } as unknown as PersistedState;
    const whole = { 'https://zoom.test': { zoommtg: zoom }, 'http://localhost:3000': { zoommtg: zoom } };
    expect(restoreState(saved, seed).appLinksAlways).toEqual(whole);
    expect(restoreState({ ...saved, chords: [] }, seed).appLinksAlways).toEqual(whole);
  });

  it('keeps page zoom per site and spelling settings that make sense, and drops the rest', () => {
    const saved: PersistedState = {
      chords: [chord('c1', 'a0')],
      nodes: [],
      windows: [],
      settings: { spellcheck: { enabled: false, language: 'pt-BR' } },
      siteZoom: { 'a.test': 1.25, 'b.test': 9, 'c.test': 1, '': 1.5, 'd.test:8080': 0.5 },
    };
    const state = restoreState(saved, seed);
    expect(state.siteZoom).toEqual({ 'a.test': 1.25, 'd.test:8080': 0.5 });
    expect(state.settings.spellcheck).toEqual({ enabled: false, language: 'pt-BR' });
    const bad = restoreState({ ...saved, settings: { spellcheck: { enabled: 'yes', language: 'not a language!' } } }, seed);
    expect(bad.settings.spellcheck).toEqual(DEFAULT_SETTINGS.spellcheck);
  });
});
