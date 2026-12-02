/**
 * Sharing a tab with an outside agent (S18 M1e): when it can be shared, when
 * sharing ends (you stop it, the tab closes, leaves the site it was shared on
 * or goes to one you keep private, moves to other sign-ins (#546; every way, in
 * agent-shares-signins.test.ts), the agent goes), its bar, and what the
 * agent's scope makes of it (an `s` ref, read-only, refused in its own words
 * once sharing ends).
 */
import { ACT_REFUSALS, emptyState, nodeOf, type State } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { agentScope, NOT_SHARED, NOT_YOURS } from '../../src/main/agents/scope';
import { AgentShares, shareable, siteOfUrl } from '../../src/main/agents/shares';
import { ControlAgent } from '../../src/main/control/gate';
import { Store } from '../../src/main/store';

const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const CODEX = { agentId: 'agent:1', name: 'Codex', chordId: '' };

/** Your Personal chord with a docs tab on screen, a private window with a tab, and an agent's chord with a tab. */
function setup() {
  const state: State = emptyState();
  state.chords['c1'] = { id: 'c1', profileId: 'default', name: 'Personal', icon: '✦', theme, rank: 'a0', createdAt: 0 };
  state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
  const store = new Store(state);
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://docs.example.com/a' });
  const mine = store.state.windows['w1']!.activeTab['c1']!;
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://other.test/' });
  const other = store.state.windows['w1']!.activeTab['c1']!;
  store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: mine });
  const never: string[] = [];
  const shares = new AgentShares({ store, neverSites: () => never });
  return { store, shares, mine, other, never };
}

const bar = (store: Store, nodeId: string) => store.state.live[nodeId]?.agent ?? null;

/** Another chord (Work) with these sign-ins, and the shared tab moved to it. */
function moveTo(t: ReturnType<typeof setup>, profileId: string): void {
  t.store.dispatch({ t: 'chord.create', windowId: 'w1', name: 'Work', icon: '✦', theme });
  const work = Object.values(t.store.state.chords).find((c) => c.name === 'Work')!;
  if (work.profileId !== profileId) t.store.dispatch({ t: 'chord.profile', chordId: work.id, profileId });
  t.store.dispatch({ t: 'node.moveToChord', nodeId: t.mine, chordId: work.id });
  expect(nodeOf(t.store.state, t.mine)?.chordId).toBe(work.id);
}

describe('Sharing a tab', () => {
  it('shares a web page of yours, with its bar; never a private window’s, an agent’s, a Chord page or a site you keep private', () => {
    const t = setup();
    expect(t.shares.share(t.mine, CODEX)).toBe(true);
    expect(t.shares.sharedWith(t.mine)).toEqual(CODEX);
    expect(bar(t.store, t.mine)).toEqual({ name: 'Codex', chordId: '', state: 'shared' });
    expect(t.shares.tabsOf('agent:1')).toEqual([t.mine]);

    t.store.dispatch({ t: 'tab.updated', nodeId: t.other, url: 'chord://settings/' });
    expect(shareable(t.store.state, t.other, [])).toBe(false);
    t.store.dispatch({ t: 'tab.updated', nodeId: t.other, url: 'https://bank.test/' });
    expect(shareable(t.store.state, t.other, ['bank.test'])).toBe(false);
    expect(shareable(t.store.state, t.other, [])).toBe(true);
    expect(shareable(t.store.state, 'no-such-tab', [])).toBe(false);
    const priv = { ...t.store.state, chords: { ...t.store.state.chords, c1: { ...t.store.state.chords['c1']!, private: true } } } as State;
    expect(shareable(priv, t.mine, [])).toBe(false);
  });

  it('ends when you stop it, the tab closes, leaves its site, goes somewhere you keep private, moves to other sign-ins, or the agent goes', () => {
    // [what happens, still shared after]
    const table: [string, (t: ReturnType<typeof setup>) => void, boolean][] = [
      ['another page on the same site', (t) => t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, url: 'https://www.example.com/b' }), true],
      ['its title changes', (t) => t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, title: 'Docs' }), true],
      ['you switch tabs', (t) => t.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: t.other }), true],
      ['Stop sharing', (t) => t.shares.unshare(t.mine), false],
      ['the tab closes', (t) => t.store.dispatch({ t: 'tab.close', windowId: 'w1', nodeId: t.mine }), false],
      ['it leaves the site', (t) => t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, url: 'https://elsewhere.test/' }), false],
      ['it goes to a Chord page', (t) => t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, url: 'chord://settings/' }), false],
      [
        'its site goes on the Never list',
        (t) => {
          t.never.push('example.com');
          t.store.dispatch({ t: 'settings.set', settings: { assistant: { neverSites: ['example.com'] } } });
        },
        false,
      ],
      ['the agent goes', (t) => t.shares.agentGone('agent:1'), false],
      // #546: a share is made with its chord's sign-ins; other sign-ins end it.
      ['it moves to a chord with the same sign-ins', (t) => moveTo(t, 'default'), true],
      ['it moves to a chord with its own sign-ins', (t) => moveTo(t, 'p2'), false],
      ['its chord gets sign-ins of its own', (t) => t.store.dispatch({ t: 'chord.profile', chordId: 'c1', profileId: 'p2' }), false],
    ];
    for (const [what, act, stays] of table) {
      const t = setup();
      t.shares.share(t.mine, CODEX);
      act(t);
      expect(t.shares.sharedWith(t.mine) !== null, what).toBe(stays);
      if (!stays && nodeOf(t.store.state, t.mine)) expect(bar(t.store, t.mine), what).toBeNull();
    }
  });

  it('the assistant acting in a shared tab keeps its own bar until it clears it; then the shared bar comes back (the reviews of #147)', () => {
    const t = setup();
    t.shares.share(t.mine, CODEX);
    const working = { state: 'working' as const, name: 'The assistant', chordId: 'c1', doing: 'clicking “Raise”' };
    t.store.dispatch({ t: 'tab.live', nodeId: t.mine, live: { agent: working } });
    // Any change after (its title, another tab): the assistant's bar stays.
    t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, title: 'Table' });
    expect(bar(t.store, t.mine)).toEqual(working);
    t.store.dispatch({ t: 'tab.live', nodeId: t.mine, live: { agent: null } });
    expect(bar(t.store, t.mine)).toEqual({ name: 'Codex', chordId: '', state: 'shared' });
  });

  it('sharing with another agent takes the place of the first; its chord, once made, goes on the bar', () => {
    const t = setup();
    t.shares.share(t.mine, CODEX);
    t.shares.share(t.mine, { agentId: 'agent:2', name: 'Claude Code', chordId: '' });
    expect(t.shares.tabsOf('agent:1')).toEqual([]);
    expect(t.shares.sharedWith(t.mine)?.name).toBe('Claude Code');
    t.shares.chordMade('agent:2', 'chord-x');
    expect(bar(t.store, t.mine)).toEqual({ name: 'Claude Code', chordId: 'chord-x', state: 'shared' });
  });
});

describe('A shared tab in the agent’s scope', () => {
  it('is listed as s1, readable and inspectable; its own tabs number apart; once unshared it says so', () => {
    const t = setup();
    const agent = new ControlAgent('agent:1', async () => 'once');
    const scope = agentScope(agent, { state: () => t.store.state, chordId: () => null, neverSites: () => t.never, shared: () => t.shares.tabsOf('agent:1') });
    const node = () => nodeOf(t.store.state, t.mine) as Parameters<typeof scope.readable>[0];
    // Not shared: not listed, not readable, not its own.
    expect(scope.tabs()).toEqual([]);
    expect(scope.readable(node())).toBe(false);
    expect(scope.mayInspect(node(), 'read_form')).toBe(NOT_YOURS);
    t.shares.share(t.mine, CODEX);
    const listed = scope.tabs();
    expect(listed.map((x) => [x.node.id, x.given])).toEqual([[t.mine, true]]);
    expect(scope.refs.refFor(t.mine)).toBe('s1');
    expect(scope.refs.refFor('an-own-tab')).toBe('a1');
    expect(scope.readable(node())).toBe(true);
    expect(scope.mayInspect(node(), 'page_diagnostics')).toBeNull();
    t.shares.unshare(t.mine);
    expect(scope.tabs()).toEqual([]);
    expect(scope.readable(node())).toBe(false);
    expect(scope.whyNot?.(node())).toBe(NOT_SHARED);
    expect(scope.mayInspect(node(), 'read_form')).toBe(NOT_SHARED);
    // Its ref still names it: shared again, the same s1.
    t.shares.share(t.mine, CODEX);
    expect(scope.refs.refFor(t.mine)).toBe('s1');
  });

  it('a ref closed by hand (a tab handed to you) resolves as closed', () => {
    const t = setup();
    const scope = agentScope(new ControlAgent('agent:1', async () => 'once'), { state: () => t.store.state, chordId: () => 'c1', neverSites: () => [] });
    const ref = scope.refs.refFor(t.mine);
    expect(scope.refs.resolve(ref, () => true)).toEqual({ ok: true, id: t.mine });
    scope.refs.close(t.mine);
    expect(scope.refs.resolve(ref, () => true)).toEqual({ ok: false, why: 'closed' });
    // A new ref for it would be a new one, never the old.
    expect(scope.refs.refFor(t.mine)).toBe('a2');
  });
});

describe('Where an outside agent may act (the M2 coverage audit: its scope’s own gate, never a stand-in)', () => {
  it('its own tabs only: a tab you share stays read only, even once unshared; your other tabs and another agent’s are never its', () => {
    // Your chord with two tabs, and two agents' chords with a tab each.
    const state: State = emptyState();
    state.chords['c1'] = { id: 'c1', profileId: 'default', name: 'Personal', icon: '✦', theme, rank: 'a0', createdAt: 0 };
    state.chords['ag'] = { id: 'ag', profileId: 'default', name: 'Codex', icon: '✳', theme, rank: 'a1', createdAt: 1, agent: { name: 'Codex' } };
    state.chords['ag2'] = { id: 'ag2', profileId: 'default', name: 'Claude Code', icon: '✳', theme, rank: 'a2', createdAt: 2, agent: { name: 'Claude Code' } };
    state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
    const store = new Store(state);
    store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://docs.example.com/a' });
    const mine = store.state.windows['w1']!.activeTab['c1']!;
    store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://other.test/' });
    const other = store.state.windows['w1']!.activeTab['c1']!;
    const t = { store, mine, other, shares: new AgentShares({ store, neverSites: () => [] }) };
    t.store.dispatch({ t: 'agent.tab.add', chordId: 'ag', nodeId: 'own', url: 'https://shop.example/' });
    t.store.dispatch({ t: 'agent.tab.add', chordId: 'ag2', nodeId: 'theirs', url: 'https://shop.example/' });
    const act = { siteAllowed: () => false, keepSite: () => undefined, doing: () => undefined };
    const scope = agentScope(new ControlAgent('agent:1', async () => 'once'), { actions: true, act, state: () => t.store.state, chordId: () => 'ag', neverSites: () => [], shared: () => t.shares.tabsOf('agent:1') });
    const mayAct = (id: string) => scope.act!.mayAct(nodeOf(t.store.state, id) as Parameters<NonNullable<typeof scope.act>['mayAct']>[0]);
    // [what, the tab, the refusal or null]
    const rows: [string, () => string, string | null][] = [
      ['its own tab', () => 'own', null],
      ['another agent’s tab', () => 'theirs', NOT_YOURS],
      ['a tab of yours, never shared', () => t.other, NOT_YOURS],
    ];
    for (const [what, id, expected] of rows) expect(mayAct(id()), what).toBe(expected);
    // Shared, and given its ref: read only. Unshared after: still read only, in those words.
    t.shares.share(t.mine, CODEX);
    expect(scope.refs.refFor(t.mine)).toBe('s1');
    expect(mayAct(t.mine), 'a tab you share').toBe(ACT_REFUSALS.sharedReadOnly);
    t.shares.unshare(t.mine);
    expect(mayAct(t.mine), 'a tab you shared, then stopped sharing').toBe(ACT_REFUSALS.sharedReadOnly);
    // With M2's tools off (agentActions), no acting at all.
    expect(agentScope(new ControlAgent('agent:1', async () => 'once'), { actions: false, act, state: () => t.store.state, chordId: () => 'ag', neverSites: () => [] }).act).toBeUndefined();
  });
});

describe('S20 slice 0 with SHARED_ACTING_RELEASED off (#578)', () => {
  it('nothing changes: no right to act, no pause, a shared tab read only', () => {
    const t = setup();
    t.shares.share(t.mine, CODEX);
    expect(t.shares.letAct(t.mine, true)).toBe(false);
    expect(t.shares.pauseActing(t.mine)).toBe(false);
    expect(t.shares.continueActing(t.mine)).toBe(false);
    expect(t.shares.acting(t.mine)).toBe('read');
  });
});

describe('Share polish (#89’s review)', () => {
  it('a shared tab is read only on the site it was shared on; the agent’s own tabs anywhere readable', () => {
    const t = setup();
    const sharedSite = (id: string) => t.shares.siteOf(id);
    const scope = agentScope(new ControlAgent('agent:1', async () => 'once'), { state: () => t.store.state, chordId: () => 'agent-chord', neverSites: () => [], shared: () => t.shares.tabsOf('agent:1'), sharedSite });
    t.shares.share(t.mine, CODEX);
    // Listed, as the agent sees it: s1.
    expect(scope.refs.refFor(t.mine)).toBe('s1');
    const node = nodeOf(t.store.state, t.mine) as Parameters<typeof scope.readable>[0];
    // [address the page or the read is at, may be read]
    const table: [string, boolean][] = [
      ['https://docs.example.com/a', true],
      ['https://www.example.com/other', true],
      ['https://elsewhere.test/', false],
      ['https://example.com.evil.test/', false],
      ['http://127.0.0.1/', false],
    ];
    for (const [url, ok] of table) expect(scope.siteOk!(node, url), url).toBe(ok);
    expect(scope.whyNot?.(node)).toBe(NOT_SHARED);
    // Its own tab (in its chord): any site.
    const own = { ...node, chordId: 'agent-chord' };
    expect(scope.siteOk!(own, 'https://elsewhere.test/')).toBe(true);
    expect(t.shares.count).toBe(1);
  });
});

describe('The site a tab is shared on, by the Public Suffix List (#97)', () => {
  it('private suffixes count: alice.github.io and bob.github.io are two sites; co.uk is no site of its own', () => {
    // [shared on, now at, the same site]
    const table: [string, string, boolean][] = [
      ['https://alice.github.io/notes', 'https://alice.github.io/other', true],
      ['https://alice.github.io/notes', 'https://bob.github.io/', false],
      ['https://www.example.co.uk/', 'https://shop.example.co.uk/', true],
      ['https://www.example.co.uk/', 'https://other.co.uk/', false],
      ['https://app.vercel.app/', 'https://evil.vercel.app/', false],
      ['https://docs.example.com/', 'https://example.com/', true],
      ['http://127.0.0.1:8080/', 'http://127.0.0.1:9090/', false],
      ['http://localhost:3000/a', 'http://localhost:3000/b', true],
    ];
    for (const [from, to, same] of table) expect(siteOfUrl(from) === siteOfUrl(to), `${from} → ${to}`).toBe(same);
    expect(siteOfUrl('chord://settings/')).toBeNull();
  });

  it('a tab shared on alice.github.io stops being shared when it goes to bob.github.io', () => {
    const t = setup();
    t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, url: 'https://alice.github.io/notes' });
    t.shares.share(t.mine, CODEX);
    t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, url: 'https://alice.github.io/more' });
    expect(t.shares.sharedWith(t.mine)).not.toBeNull();
    t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, url: 'https://bob.github.io/' });
    expect(t.shares.sharedWith(t.mine)).toBeNull();
  });
});
