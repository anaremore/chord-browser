/**
 * The assistant and an outside agent's tabs (S18 M2e-1): read only when you point at one (it's attached: on screen
 * when you sent the message, or added to it), never filled; your own tabs as before.
 */
import { emptyState, nodeOf, TabRefs, type NodeId, type State, type TabNode } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { AGENT_TAB_REFUSALS, duetScope, type DuetChat, type DuetHost } from '../../src/main/assistant/scope';
import { ControlAgent } from '../../src/main/control/gate';
import { Store } from '../../src/main/store';

const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };

function setup() {
  const state: State = emptyState();
  state.chords['c1'] = { id: 'c1', profileId: 'default', name: 'Personal', icon: '✦', theme, rank: 'a0', createdAt: 0 };
  state.chords['ag'] = { id: 'ag', profileId: 'default', name: 'Claude Code', icon: '✳', theme, rank: 'a1', createdAt: 1, agent: { name: 'Claude Code' } };
  state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
  const store = new Store(state);
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://mine.test/' });
  const mine = store.state.windows['w1']!.activeTab['c1']!;
  store.dispatch({ t: 'agent.tab.add', chordId: 'ag', nodeId: 'a1', url: 'https://shop.test/checkout' });
  const chat: DuetChat = {
    chordId: 'c1',
    thread: { id: 't1', chordId: 'c1', title: '', scope: 'all', provider: 'claude', model: null, createdAt: 0, lastUsedAt: 0 } as unknown as DuetChat['thread'],
    refs: new TabRefs<NodeId>('t'),
    attached: new Set(),
    pointed: new Set(),
    actTab: null,
    actEnded: null,
    elsewhere: false,
    windowId: 'w1',
    control: new ControlAgent('chat:1', async () => 'once'),
    pdfs: new Map(),
    form: null,
    nextField: 1,
    read: new Set(),
  };
  const host = {
    browser: { store } as unknown as DuetHost['browser'],
    settings: () => ({ readsNothing: false, neverSites: [] }),
    readable: () => true,
    agentOf: (node: TabNode) => store.state.chords[node.chordId]?.agent?.name ?? null,
    activeTab: () => null,
    activity: async (..._row: unknown[]) => undefined,
    search: async () => [],
    fills: () => ({ refuse: () => null, show: async () => undefined }),
  } satisfies DuetHost;
  const tab = (id: string) => nodeOf(store.state, id) as TabNode;
  return { chat, host, scope: duetScope(chat, host), mine, tab };
}

describe('navigate’s snapshot: true, behind its own flag (S18 M2g-2 slice 3a; round 1 of #232, SF3)', () => {
  it('the scope says it only when the build’s flag is on', () => {
    const t = setup();
    expect(t.scope.outlineOnGo).toBeUndefined();
    expect(duetScope(t.chat, t.host, true).outlineOnGo).toBeUndefined();
    expect(duetScope(t.chat, t.host, true, false).outlineOnGo).toBeUndefined();
    expect(duetScope(t.chat, t.host, true, true).outlineOnGo).toBe(true);
  });

  it('the flat find, behind its own flag (#208)', () => {
    const t = setup();
    expect(t.scope.findFlat).toBeUndefined();
    expect(duetScope(t.chat, t.host, true, false, true).findFlat).toBe(true);
  });
});

describe('read_tab’s range for the assistant (S18 M2g-2, #206)', () => {
  it('no default of its own: it reads the most at a time (ASSISTANT_READ_MAX), as before', () => {
    expect(setup().scope.readDefault).toBeUndefined();
  });
});

describe('A long page’s row in the chat (#819)', () => {
  it('the parts Chord reads on by itself add none; what the model asks for, another address and a failed part do', async () => {
    const t = setup();
    const rows: string[] = [];
    t.host.activity = async (...[, , summary, detail]: unknown[]) => void rows.push(`${summary} ${detail}`);
    const read = (detail: string, ok = true) => t.scope.activity('read_tab', ok ? 'Read' : 'Couldn’t read', detail, ok);
    const on = { nodeId: t.mine, url: 'https://mine.test/' };
    await read('https://mine.test/');
    t.chat.readingOn = on;
    await read('https://mine.test/');
    await read('https://mine.test/');
    expect(rows).toEqual(['Read https://mine.test/']);
    // Another PDF with as many pages came in its place.
    await t.scope.activity('read_tab', 'Read “One”', 'PDF, 10 pages', true);
    await t.scope.activity('read_tab', 'Read “Two”', 'PDF, 10 pages', true);
    expect(rows.splice(1)).toEqual(['Read “One” PDF, 10 pages', 'Read “Two” PDF, 10 pages']);
    // It went somewhere else as a part was read, and a part that failed.
    await read('https://mine.test/next');
    await read('crashed', false);
    expect(rows.splice(0)).toEqual(['Read https://mine.test/', 'Read https://mine.test/next', 'Couldn’t read crashed']);
    // The model asks for the same page again, or for its next part.
    t.chat.readingOn = null;
    await read('https://mine.test/next');
    await read('https://mine.test/next');
    expect(rows).toHaveLength(2);
    // Another tool is never part of that read.
    t.chat.readingOn = on;
    await t.scope.activity('read_selection', 'Read your selection', 'https://mine.test/next', true);
    expect(rows).toHaveLength(3);
  });
});

describe('An outside agent’s tab, for the assistant (S18 M2e-1)', () => {
  it('left out of everything until you point at it, even with All your tabs', () => {
    const t = setup();
    expect(t.scope.tabs().map(({ node }) => node.id)).toEqual([t.mine]);
    expect(t.scope.readable(t.tab('a1'))).toBe(false);
    expect(t.scope.whyNot?.(t.tab('a1'))).toBe(AGENT_TAB_REFUSALS.read('Claude Code'));
    // Your own tab: as before.
    expect(t.scope.readable(t.tab(t.mine))).toBe(true);
    expect(t.scope.whyNot?.(t.tab(t.mine))).toBeNull();
  });

  it('attached (on screen when you sent it, or added): read, but never filled', () => {
    const t = setup();
    t.chat.attached.add('a1');
    t.chat.pointed.add('a1');
    expect(t.scope.tabs().map(({ node }) => node.id).sort()).toEqual([t.mine, 'a1'].sort());
    expect(t.scope.readable(t.tab('a1'))).toBe(true);
    expect(t.scope.whyNot?.(t.tab('a1'))).toBeNull();
    expect(t.scope.mayInspect(t.tab('a1'), 'propose_fill')).toBe(AGENT_TAB_REFUSALS.act('Claude Code'));
    expect(AGENT_TAB_REFUSALS.act('Claude Code')).toBe('That tab is Claude Code’s. Keep it first to make it yours, then I can act in it.');
  });

  it('pointing is per message: an agent’s tab attached to an earlier message isn’t read for the next one', () => {
    const t = setup();
    t.chat.attached.add('a1');
    // The next message points at nothing of the agent's.
    expect(t.scope.readable(t.tab('a1'))).toBe(false);
    expect(t.scope.tabs().map(({ node }) => node.id)).toEqual([t.mine]);
    expect(t.scope.defaultTab()).toBeNull();
  });

  it('under any scope, the tab the message points at is listed; a never-readable one gets the usual refusal, not a hint', () => {
    const t = setup();
    (t.chat.thread as { scope: string }).scope = 'ask';
    t.chat.pointed.add('a1');
    expect(t.scope.tabs().map(({ node }) => node.id).sort()).toEqual([t.mine, 'a1'].sort());
    t.chat.pointed.clear();
    const never = setup();
    const scope = duetScope(never.chat, { ...never.host, readable: () => false });
    expect(scope.whyNot?.(never.tab('a1'))).toBeNull();
  });
});
