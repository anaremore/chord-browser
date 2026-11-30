/**
 * S20 slice 0 (#578; docs/decisions/S20-share-and-act/plan.md): a shared tab's right to act and its pause, kept by
 * AgentShares, and what the agent's scope makes of them, with SHARED_ACTING_RELEASED on (mocked here; it ships off).
 * Acting itself on a shared tab is #218's: until then a tab it may act in still answers read-only, and only the pause
 * answers in its own words.
 */
import { ACT_REFUSALS, emptyState, nodeOf, type State } from '@chord/core';
import type * as Core from '@chord/core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@chord/core', async (original) => ({ ...(await original<typeof Core>()), SHARED_ACTING_RELEASED: true }));

const { agentScope, NOT_YOURS } = await import('../../src/main/agents/scope');
const { AgentShares } = await import('../../src/main/agents/shares');
const { ControlAgent } = await import('../../src/main/control/gate');
const { Store } = await import('../../src/main/store');

const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const CODEX = { agentId: 'agent:1', name: 'Codex', chordId: '' };

function setup() {
  const state: State = emptyState();
  state.chords['c1'] = { id: 'c1', profileId: 'default', name: 'Personal', icon: '✦', theme, rank: 'a0', createdAt: 0 };
  state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
  const store = new Store(state);
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://docs.example.com/a' });
  const mine = store.state.windows['w1']!.activeTab['c1']!;
  const calls: string[] = [];
  const shares = new AgentShares({
    store,
    neverSites: () => [],
    actEnded: (nodeId, agentId) => void calls.push(`ended ${nodeId} ${agentId}`),
    actPaused: (nodeId, agentId) => void calls.push(`paused ${nodeId} ${agentId}`),
  });
  const scope = agentScope(new ControlAgent('agent:1', async () => 'once'), {
    actions: true,
    state: () => store.state,
    chordId: () => 'agent-chord',
    neverSites: () => [],
    shared: () => shares.tabsOf('agent:1'),
    sharedActing: (id) => shares.acting(id),
    act: { siteAllowed: () => false, keepSite: () => undefined, doing: () => undefined },
  });
  const node = () => nodeOf(store.state, mine) as Parameters<NonNullable<typeof scope.act>['mayAct']>[0];
  const mayAct = () => scope.act!.mayAct(node());
  // Another agent, the tab not shared with it.
  const other = agentScope(new ControlAgent('agent:2', async () => 'once'), {
    actions: true,
    state: () => store.state,
    chordId: () => 'other-chord',
    neverSites: () => [],
    shared: () => shares.tabsOf('agent:2'),
    sharedActing: (id) => shares.acting(id),
    act: { siteAllowed: () => false, keepSite: () => undefined, doing: () => undefined },
  });
  return { store, shares, mine, calls, mayAct, readable: () => scope.readable(node()), otherMayAct: () => other.act!.mayAct(node()) };
}

describe('A shared tab’s right to act and its pause (#578)', () => {
  it('never by default; let in, paused by your hand (acting refused in its own words, at once), lifted only by continue', () => {
    const t = setup();
    t.shares.share(t.mine, CODEX);
    expect(t.shares.acting(t.mine)).toBe('read');
    expect(t.mayAct()).toBe(ACT_REFUSALS.sharedReadOnly);
    expect(t.shares.letAct(t.mine, true)).toBe(true);
    expect(t.shares.acting(t.mine)).toBe('act');
    // Acting there is #218's: still read-only until then.
    expect(t.mayAct()).toBe(ACT_REFUSALS.sharedReadOnly);
    expect(t.shares.pauseActing(t.mine)).toBe(true);
    expect(t.shares.acting(t.mine)).toBe('paused');
    expect(t.mayAct()).toBe(ACT_REFUSALS.sharedPaused);
    // Reads go on; another agent, the tab not shared with it, hears it isn't its (round 1, S6).
    expect(t.readable()).toBe(true);
    expect(t.otherMayAct()).toBe(NOT_YOURS);
    // Let in again while paused: still paused (round 1, nit).
    expect(t.shares.letAct(t.mine, true)).toBe(true);
    expect(t.shares.acting(t.mine)).toBe('paused');
    // Paused twice: said once.
    expect(t.shares.pauseActing(t.mine)).toBe(false);
    // Shared again with the same agent (the share renewed): still paused.
    t.shares.share(t.mine, CODEX);
    expect(t.shares.acting(t.mine)).toBe('paused');
    expect(t.shares.continueActing(t.mine)).toBe(true);
    expect(t.shares.acting(t.mine)).toBe('act');
    expect(t.shares.continueActing(t.mine)).toBe(false);
    // Allow until done ended as it paused (gate 7), the agent's own.
    expect(t.calls).toEqual([`paused ${t.mine} agent:1`]);
  });

  it('a read-only share has nothing to pause: false, and Allow until done left alone (round 2, Fable)', () => {
    const t = setup();
    t.shares.share(t.mine, CODEX);
    expect(t.shares.pauseActing(t.mine)).toBe(false);
    expect(t.shares.acting(t.mine)).toBe('read');
    expect(t.calls).toEqual([]);
  });

  it('Read only, or the share ending, ends acting in the same change: its lease drains and Allow until done ends', () => {
    const t = setup();
    t.shares.share(t.mine, CODEX);
    t.shares.letAct(t.mine, true);
    t.shares.pauseActing(t.mine);
    t.shares.letAct(t.mine, false);
    expect(t.shares.acting(t.mine)).toBe('read');
    expect(t.calls).toEqual([`paused ${t.mine} agent:1`, `ended ${t.mine} agent:1`]);
    // Read only again: nothing more.
    t.shares.letAct(t.mine, false);
    expect(t.calls).toHaveLength(2);
    // Let in again, then the share ends.
    t.shares.letAct(t.mine, true);
    t.shares.unshare(t.mine);
    expect(t.calls).toEqual([`paused ${t.mine} agent:1`, `ended ${t.mine} agent:1`, `ended ${t.mine} agent:1`]);
    expect(t.shares.acting(t.mine)).toBe('read');
    // A share made anew starts read only.
    t.shares.share(t.mine, CODEX);
    expect(t.shares.acting(t.mine)).toBe('read');
    // A tab not shared: nothing to let in, pause or continue.
    t.shares.unshare(t.mine);
    expect(t.shares.letAct(t.mine, true)).toBe(false);
    expect(t.shares.pauseActing(t.mine)).toBe(false);
    expect(t.shares.continueActing(t.mine)).toBe(false);
  });
});
