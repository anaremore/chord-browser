/**
 * #548 r2 (Fable's probe rows, kept): every way a shared tab's sign-ins can change, at the store, each with whether the
 * share stays. A share is for the sign-ins it was made with: other sign-ins end it, however they come (#546).
 */
import { emptyState, nodeOf, type State, type TabNode } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { agentScope, NOT_SHARED } from '../../src/main/agents/scope';
import { AgentShares, noLongerShared, sharesEnded } from '../../src/main/agents/shares';
import { ControlAgent } from '../../src/main/control/gate';
import { Store } from '../../src/main/store';

const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const CODEX = { agentId: 'agent:1', name: 'Codex', chordId: '' };

function setup(profileId = 'default') {
  const state: State = emptyState();
  state.chords['c1'] = { id: 'c1', profileId, name: 'Personal', icon: '✦', theme, rank: 'a0', createdAt: 0 };
  state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
  const store = new Store(state);
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://docs.example.com/a' });
  const mine = store.state.windows['w1']!.activeTab['c1']!;
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://other.test/' });
  const other = store.state.windows['w1']!.activeTab['c1']!;
  store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: mine });
  const shares = new AgentShares({ store, neverSites: () => [] });
  return { store, shares, mine, other };
}
type T = ReturnType<typeof setup>;

/** Another chord with these sign-ins; the window goes back to c1. */
function chord(t: T, name: string, profileId: string): string {
  t.store.dispatch({ t: 'chord.create', windowId: 'w1', name, icon: '✦', theme });
  const made = Object.values(t.store.state.chords).find((c) => c.name === name)!;
  if (made.profileId !== profileId) t.store.dispatch({ t: 'chord.profile', chordId: made.id, profileId });
  t.store.dispatch({ t: 'chord.activate', windowId: 'w1', chordId: 'c1' });
  return made.id;
}
const asleep = (t: T) => {
  t.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: t.other });
  t.store.dispatch({ t: 'tab.sleep', nodeId: t.mine });
  expect(t.store.state.live[t.mine]).toBeUndefined();
};
const tab = (t: T) => nodeOf(t.store.state, t.mine) as TabNode;

describe('A shared tab and its sign-ins (#546; #548 r2)', () => {
  // [what, the chord's sign-ins when shared, before the share, what happens, still shared after]
  const table: [string, string, (t: T) => unknown, (t: T, x: unknown) => void, boolean][] = [
    ['asleep, its chord gets its own sign-ins', 'default', asleep, (t) => t.store.dispatch({ t: 'chord.profile', chordId: 'c1', profileId: 'p2' }), false],
    ['asleep, moved to a chord with its own', 'default', (t) => (asleep(t), chord(t, 'Work', 'p2')), (t, w) => t.store.dispatch({ t: 'node.moveToChord', nodeId: t.mine, chordId: w as string }), false],
    ['asleep, moved to a chord with the same', 'default', (t) => (asleep(t), chord(t, 'Work', 'default')), (t, w) => t.store.dispatch({ t: 'node.moveToChord', nodeId: t.mine, chordId: w as string }), true],
    [
      'asleep in a chord no window shows, which gets its own sign-ins (a chords-only change)',
      'default',
      (t) => {
        asleep(t);
        t.store.dispatch({ t: 'chord.create', windowId: 'w1', name: 'Work', icon: '✦', theme });
        expect(t.store.state.windows['w1']!.activeChordId).not.toBe('c1');
        t.store.dispatch({ t: 'tab.sleep', nodeId: t.other });
        expect(Object.keys(t.store.state.live).filter((id) => id === t.mine || id === t.other)).toEqual([]);
      },
      (t) => {
        const seen: string[] = [];
        const off = t.store.subscribe((c) => seen.push(...c.patches.map((p) => String(p.path[0]))));
        t.store.dispatch({ t: 'chord.profile', chordId: 'c1', profileId: 'p2' });
        off();
        expect(seen.filter((x) => x === 'nodes' || x === 'live' || x === 'settings'), 'only the chord changed').toEqual([]);
      },
      false,
    ],
    ['shared with its own sign-ins, its chord loses them', 'p2', () => null, (t) => t.store.dispatch({ t: 'chord.profile', chordId: 'c1', profileId: 'default' }), false],
    ['shared with its own sign-ins, moved to the shared ones', 'p2', (t) => chord(t, 'Work', 'default'), (t, w) => t.store.dispatch({ t: 'node.moveToChord', nodeId: t.mine, chordId: w as string }), false],
    ['shared with its own sign-ins, moved to another chord’s own', 'p2', (t) => chord(t, 'Work', 'p3'), (t, w) => t.store.dispatch({ t: 'node.moveToChord', nodeId: t.mine, chordId: w as string }), false],
    [
      'moved to other sign-ins, then Undo',
      'default',
      (t) => chord(t, 'Work', 'p2'),
      (t, w) => {
        const place = { section: tab(t).section, parentId: tab(t).parentId, rank: tab(t).rank };
        t.store.dispatch({ t: 'node.moveToChord', nodeId: t.mine, chordId: w as string });
        t.store.dispatch({ t: 'node.moveToChord', nodeId: t.mine, chordId: 'c1', place });
        expect(tab(t).chordId).toBe('c1');
      },
      false,
    ],
    [
      'its chord gets its own sign-ins, then Undo',
      'default',
      () => null,
      (t) => {
        t.store.dispatch({ t: 'chord.profile', chordId: 'c1', profileId: 'p2' });
        t.store.dispatch({ t: 'chord.profile', chordId: 'c1', profileId: 'default' });
      },
      false,
    ],
    [
      'its chord gets a proxy of its own (and so its own sign-ins)',
      'default',
      () => null,
      (t) => {
        t.store.dispatch({ t: 'chord.proxy', chordId: 'c1', proxy: { mode: 'server', server: { scheme: 'socks5', host: '127.0.0.1', port: 1080 }, pac: null } as never, profileId: 'p9' });
        expect(t.store.state.chords['c1']!.profileId, 'the proxy command took').toBe('p9');
      },
      false,
    ],
    [
      'its chord is deleted, then restored',
      'default',
      (t) => chord(t, 'Work', 'p2'),
      (t) => {
        t.store.dispatch({ t: 'chord.delete', chordId: 'c1' });
        t.store.dispatch({ t: 'chord.restore', windowId: 'w1', chordId: 'c1' });
        expect(tab(t)?.chordId).toBe('c1');
      },
      false,
    ],
    [
      'cleared to the archive, then reopened',
      'default',
      () => null,
      (t) => {
        t.store.dispatch({ t: 'tab.archive', nodeIds: [t.mine], reason: 'cleared' });
        expect(nodeOf(t.store.state, t.mine)).toBeUndefined();
        t.store.dispatch({ t: 'tab.reopenClosed', windowId: 'w1' });
        expect(tab(t)?.kind).toBe('tab');
      },
      false,
    ],
    ['put in a split with another tab of the chord', 'default', () => null, (t) => t.store.dispatch({ t: 'split.add', windowId: 'w1', withId: t.mine, nodeId: t.other }), true],
    ['put in a new folder', 'default', () => null, (t) => t.store.dispatch({ t: 'folder.create', folderId: 'f1', chordId: 'c1', title: 'Docs', tabId: t.mine }), true],
    ['pinned', 'default', () => null, (t) => t.store.dispatch({ t: 'node.move', nodeId: t.mine, section: 'pinned', index: 0 }), true],
    [
      'sync moves it (pinned) to a chord with its own sign-ins',
      'default',
      (t) => {
        t.store.dispatch({ t: 'node.move', nodeId: t.mine, section: 'pinned', index: 0 });
        return chord(t, 'Work', 'p2');
      },
      (t, w) => {
        t.store.dispatch({ t: 'sync.apply', nodes: [{ ...tab(t), chordId: w as string }] });
        expect(tab(t).chordId, 'sync moved it').toBe(w);
      },
      false,
    ],
    [
      'sync moves it (pinned) to a chord with the same sign-ins',
      'default',
      (t) => {
        t.store.dispatch({ t: 'node.move', nodeId: t.mine, section: 'pinned', index: 0 });
        return chord(t, 'Work', 'default');
      },
      (t, w) => {
        t.store.dispatch({ t: 'sync.apply', nodes: [{ ...tab(t), chordId: w as string }] });
        expect(tab(t).chordId, 'sync moved it').toBe(w);
      },
      true,
    ],
    [
      'its chord makes way for the synced setup (sync.replace) with other sign-ins',
      'default',
      (t) => chord(t, 'Work', 'p2'),
      (t, w) => {
        t.store.dispatch({ t: 'sync.replace', chordIds: ['c1'], to: w as string });
        expect(tab(t)?.chordId, 'carried').toBe(w);
      },
      false,
    ],
    [
      'a file’s import moves it to a chord with its own sign-ins (data.merge)',
      'default',
      (t) => chord(t, 'Work', 'p2'),
      (t, w) => {
        t.store.dispatch({ t: 'data.merge', importId: 'i1', nodes: [{ ...tab(t), chordId: w as string }] } as never);
        expect(tab(t).chordId, 'the import moved it').toBe(w);
      },
      false,
    ],
  ];
  for (const [what, profileId, before, act, stays] of table) {
    it(`${what}: ${stays ? 'the share stays' : 'the share ends'}`, () => {
      const t = setup(profileId);
      const x = before(t);
      expect(t.shares.share(t.mine, CODEX), 'shared').toBe(true);
      expect(t.shares.sharedWith(t.mine), 'still shared before anything happens').not.toBeNull();
      act(t, x);
      expect(t.shares.sharedWith(t.mine) !== null).toBe(stays);
      if (!stays && t.store.state.live[t.mine]) expect(t.store.state.live[t.mine]!.agent ?? null).toBeNull();
    });
  }

  it('Duplicate (a new tab of the same address) is not shared', () => {
    const t = setup();
    t.shares.share(t.mine, CODEX);
    t.store.dispatch({ t: 'tab.open', windowId: 'w1', url: tab(t).url });
    const copy = t.store.state.windows['w1']!.activeTab['c1']!;
    expect(copy).not.toBe(t.mine);
    expect(t.shares.sharedWith(copy)).toBeNull();
    expect(t.shares.tabsOf('agent:1')).toEqual([t.mine]);
  });

  it('the agent’s scope: after the move the tab isn’t listed or readable, in the same dispatch', () => {
    const t = setup();
    const work = chord(t, 'Work', 'p2');
    t.shares.share(t.mine, CODEX);
    const scope = agentScope(new ControlAgent('agent:1', () => undefined as never), {
      state: () => t.store.state,
      chordId: () => null,
      neverSites: () => [],
      shared: () => t.shares.tabsOf('agent:1'),
      sharedSite: (id) => t.shares.siteOf(id),
    });
    expect(scope.refs.refFor(t.mine)).toBe('s1');
    expect(scope.readable(tab(t))).toBe(true);
    // What a listener set after the shares sees, inside the move's own dispatch.
    const seen: boolean[] = [];
    t.store.subscribe(() => seen.push(scope.readable(tab(t))));
    t.store.dispatch({ t: 'node.moveToChord', nodeId: t.mine, chordId: work });
    expect(scope.readable(tab(t))).toBe(false);
    expect(scope.tabs()).toEqual([]);
    expect(scope.whyNot!(tab(t))).toBe(NOT_SHARED);
    expect(scope.siteOk!(tab(t), tab(t).url)).toBe(false);
    expect(seen.at(-1)).toBe(false);
  });
});

describe('What a sign-ins change’s toast says about the shares it ended (#548 r2)', () => {
  it('only the agents whose shares ended, once each, in order; nothing when none did', () => {
    const before = new Map([['a', 'Codex'], ['b', 'Claude Code'], ['c', 'Codex']]);
    expect(sharesEnded(before, new Map([['b', 'Claude Code']]))).toEqual(['Codex']);
    expect(sharesEnded(before, new Map())).toEqual(['Codex', 'Claude Code']);
    expect(sharesEnded(before, before)).toEqual([]);
    expect(noLongerShared([])).toBe('');
    expect(noLongerShared(['Codex'])).toBe('no longer shared with Codex');
    expect(noLongerShared(['Codex', 'Claude Code', 'Antigravity'])).toBe('no longer shared with Codex, Claude Code and Antigravity');
  });

  it('a chord’s own sign-ins: the share’s list after it lacks the tab (what Browser compares)', () => {
    const t = setup();
    t.shares.share(t.mine, CODEX);
    const before = t.shares.sharedNames();
    t.store.dispatch({ t: 'chord.profile', chordId: 'c1', profileId: 'p2' });
    expect(noLongerShared(sharesEnded(before, t.shares.sharedNames()))).toBe('no longer shared with Codex');
  });
});
